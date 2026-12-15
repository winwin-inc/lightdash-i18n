/**
 * 渲染行为：空渲染检测、未知系列类型、degraded 标记、console 截获、透视取数、取色、轴类型、
 * 表格 / 大数字 / markdown 的关键规则。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderRequest, mergeContext } from '../src/render';
import {
    CHART_ERROR_CODES,
    type RenderRequest,
    type RenderChart,
    type ChartDefinition,
    type Results,
} from '../src/contract';
import { FIXTURES, ERROR_FIXTURES, REAL_FIXTURES } from './fixtures';
import { buildCartesianOption, resolveXField } from '../src/option/cartesian';
import { ChartBuildError } from '../src/option/series';
import { normalizeResultRows } from '../src/option/rows';
import { buildItemsMap } from '../src/option/format';
import {
    renderEchartsOption,
    captureConsole,
    RenderError,
    normalizeSvg,
} from '../src/ssr/echarts';
import { rowMatchesPivot, buildWideDataset, cellValue } from '../src/option/pivot';
import {
    calculateSeriesLikeIdentifier,
    createSeriesColorResolver,
} from '../src/option/colors';
import { getColorFromPalette } from '../src/utils/color';
import {
    alignDualAxisZero,
    calculateAlignedAxisRange,
    getAxisTypeFromField,
    getSinglePointTimeAxisConfig,
} from '../src/option/axis';
import { formatPieSliceLabel, applyPieLabelTemplate } from '../src/option/pie';
import { calculateFontSize, calculateComparisonValue } from '../src/html/bignum';
import { renderInline } from '../src/html/markdown';
import { getColorFromRange, resultsTotalText } from '../src/html/table';
import { DimensionType, TimeFrames, ECHARTS_DEFAULT_COLORS } from '../src/common';

const render = (request: RenderRequest) => renderRequest(request, { timezone: 'UTC' });
const months = ['2024-01-01', '2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01'];
const CTX = { isDashboard: false, minimal: false, titleHidden: false, fontFamily: '', locale: 'zh-CN' } as const;
/** 直接调 option 构建器时，先把（可能扁平的）rows 归一成 ResultRow */
const normalize = (results: Results): Results => {
    const metricQuery = results.metricQuery as Record<string, unknown> | undefined;
    return { ...results, rows: normalizeResultRows(results.rows, buildItemsMap(results.fields, metricQuery)) as unknown as Record<string, unknown>[] };
};
const cell = (raw: unknown, formatted?: string) => ({
    value: { raw, formatted: formatted ?? String(raw ?? '') },
});
const row = (entries: Record<string, unknown>) =>
    Object.fromEntries(
        Object.entries(entries).map(([k, v]) => [k, cell(v)]),
    ) as never;

test('mergeContext: defaults → chart.context 逐层覆盖，缺省值补齐', () => {
    assert.deepEqual(
        mergeContext({ minimal: true }, { isDashboard: true, minimal: false }),
        {
            isDashboard: true,
            minimal: false,
            titleHidden: false,
            fontFamily: '',
            locale: 'zh-CN',
        },
    );
    assert.equal(mergeContext(undefined, undefined).minimal, false);
    // undefined 不覆盖已有值
    assert.equal(mergeContext({ locale: 'en' }, { locale: undefined }).locale, 'en');
});

test('结果分类：没有行 → NO_DATA（不是渲染错误）；rows 非空但值全是 null → EMPTY_RENDER 并说明原因', () => {
    const empty = render(ERROR_FIXTURES['cartesian-empty']!).charts[0]!;
    assert.equal(empty.error?.code, 'EMPTY_RENDER');
    assert.equal(empty.body, '');
    assert.match(empty.error?.message ?? '', /orders_amount.*全是 null/);
    const noRows = render(ERROR_FIXTURES['cartesian-no-rows']!).charts[0]!;
    assert.equal(noRows.error?.code, 'NO_DATA');
    assert.match(noRows.error?.message ?? '', /结果为空/);
    // 真实 fixture（匿名化）里的空结果：cartesian / pie / table 都是 NO_DATA
    for (const name of ['real-cartesian-empty-rows', 'real-pie-empty-rows', 'real-table-empty-rows']) {
        const chart = render(ERROR_FIXTURES[name]!).charts[0]!;
        assert.equal(chart.error?.code, 'NO_DATA', `${name}: ${JSON.stringify(chart.error)}`);
        assert.equal(chart.body, '');
    }
    // 按自定义范围过滤后为空也是 NO_DATA
    const filtered = render(ERROR_FIXTURES['cartesian-filtered-empty']!).charts[0]!;
    assert.equal(filtered.error?.code, 'NO_DATA');
    assert.match(filtered.error?.message ?? '', /过滤后为 0 行/);
    // 没有行时各类型都不再先报 MISSING_FIELD / INVALID_CHART
    assert.ok(CHART_ERROR_CODES.includes('NO_DATA'));
});

test('EMPTY_RENDER 要说清原因：字段不是数值 / 字段缺失 / 值全是 null 或非数值 / 透视值无匹配', () => {
    const expects: Array<[string, RegExp]> = [
        // yField 是字符串维度（真实 fixture 11111-1）
        ['real-cartesian-string-yfield', /cls_2（维度 type=string）不是数值字段/],
        // 数值型指标的值是非数值字符串（匿名化样例）
        ['real-cartesian-non-numeric', /都不是数值（示例："s_/],
        // x / y 字段不在 rows 里：列出缺的 fieldId
        ['cartesian-missing-fields', /字段 nope_y 不在 results\.rows 里/],
        // 透视值在 rows 里没有匹配行
        ['cartesian-pivot-unmatched', /2 个透视系列的透视值在 results\.rows 里没有匹配行（示例：不存在的类目/],
        // 值全是 null
        ['pie-all-null', /metricId=orders_amount.*的 2 个值全是 null/],
    ];
    expects.forEach(([name, pattern]) => {
        const chart = render(ERROR_FIXTURES[name]!).charts[0]!;
        assert.equal(chart.error?.code, 'EMPTY_RENDER', `${name}: ${JSON.stringify(chart.error)}`);
        assert.match(chart.error?.message ?? '', pattern, `${name} 的 message 应说明原因`);
        assert.equal(chart.body, '');
    });
    // 坏图（layout={}、无系列、无指标）保持 INVALID_CHART
    const base = ERROR_FIXTURES['real-cartesian-empty-rows']!.charts[0]!;
    const broken = render({
        version: 1,
        charts: [
            {
                ...base,
                type: 'cartesian',
                chart: { chartConfig: { type: 'cartesian', config: { layout: {}, eChartsConfig: {} } }, metricQuery: { dimensions: ['x'], metrics: [] } },
                results: { rows: [{ x: 'a' }] },
            },
        ],
    }).charts[0]!;
    assert.equal(broken.error?.code, 'INVALID_CHART');
});

test('数值型字段的字符串值当数值用：与数字输入渲染结果逐字节一致（ECharts value 轴口径，前端不做 Number() 转换）', () => {
    const base = FIXTURES['cartesian-line']!.charts[0]! as RenderChart;
    const withValues = (values: Array<number | string | null>) =>
        render({
            version: 1,
            charts: [
                {
                    ...base,
                    results: {
                        ...base.results!,
                        rows: values.map((v, i) => ({ orders_created_month: months[i], orders_amount: v })),
                    },
                },
            ],
        }).charts[0]!;
    const numbers = withValues([18831, 25000.5, null, 3, 7.25]);
    const strings = withValues(['18831', '25000.5', null, '3', '7.25']);
    assert.equal(numbers.error, null);
    assert.equal(strings.error, null);
    assert.equal(strings.body, numbers.body);
    assert.ok(strings.body.includes('30,000'), '数值字符串应落在数值轴的刻度上');
});

test('表计算 id（_ / __1）做 X 轴字段可渲染；双轴 + 数值字符串 + 手动范围（真实 fixture 6eabd）', () => {
    const chart = render(FIXTURES['cartesian-dual-axis-numeric-strings']!).charts[0]!;
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    assert.deepEqual(chart.degraded, []);
    // 右轴按配置的 -0.04 / 0.06 百分比范围
    assert.match(chart.body, /-4\.00%/);
    assert.match(chart.body, /6\.00%/);
    // 指标 raw 是 "18831" 这类字符串，柱子照常画出
    assert.match(chart.body, /活跃用户数/);
});

test('未知系列类型不得静默出空图：INVALID_CHART', () => {
    const unknown = render(ERROR_FIXTURES['cartesian-unknown-type']!).charts[0]!;
    assert.equal(unknown.error?.code, 'INVALID_CHART');
    assert.match(unknown.error?.message ?? '', /candlestick/);
    // 底层同样拒绝
    assert.throws(
        () =>
            renderEchartsOption({
                option: { series: [{ type: 'candlestick', data: [1] }] },
                width: 100,
                height: 100,
                expectedPoints: 1,
            }),
        (error: unknown) => error instanceof RenderError && error.code === 'INVALID_CHART',
    );
    assert.throws(
        () =>
            renderEchartsOption({
                option: { series: [] },
                width: 100,
                height: 100,
                expectedPoints: 0,
            }),
        (error: unknown) => error instanceof RenderError && error.code === 'INVALID_CHART',
    );
});

test('缺少字段 → MISSING_FIELD；饼图缺 metricId → INVALID_CHART', () => {
    const missing = render(ERROR_FIXTURES['pie-missing-metric']!).charts[0]!;
    assert.equal(missing.error?.code, 'MISSING_FIELD');
    const base = FIXTURES['pie-donut']!.charts[0]! as RenderChart;
    const noMetric = render({
        version: 1,
        charts: [
            {
                ...base,
                chart: {
                    chartConfig: {
                        type: 'pie',
                        config: { groupFieldIds: ['orders_category'] },
                    },
                    metricQuery: { dimensions: ['orders_category'], metrics: [] },
                },
            },
        ],
    }).charts[0]!;
    assert.equal(noMetric.error?.code, 'INVALID_CHART');
});

test('degraded：已实现的特性不再标记（flipAxes / yAxisIndex / bar_totals / baseline / stack100 / markLine）', () => {
    const chart = render(FIXTURES['cartesian-degraded']!).charts[0]!;
    assert.equal(chart.error, null);
    assert.ok(chart.body.includes('<path'));
    // tooltip 模板只影响交互（interactive 时实际展示通用表格，前端会渲染模板 + DOMPurify），
    // 所以如实记 tooltipTemplate；stackLabel 遇到折线系列前端也不出合计
    assert.deepEqual(chart.degraded, ['tooltipTemplate']);
    // 参考线照常画出（markLine label "24"）
    assert.match(chart.body, />24</);
    const stack100 = render(FIXTURES['cartesian-stack100']!).charts[0]!;
    assert.deepEqual(stack100.degraded, []);
    assert.match(stack100.body, /fill="none"/, 'minimal 时背景透明');
    assert.match(stack100.body, /100(?:\.00)?%</, '100% 堆叠轴标签带 %');
    const pivot = render(FIXTURES['cartesian-pivot-stack']!).charts[0]!;
    assert.deepEqual(pivot.degraded, []);
});

test('flipAxes：类目落在左轴、系列 encode 对调；bar_totals 横向图按合计升序（最大在最上）', () => {
    const flipped = render(FIXTURES['cartesian-flip-axes']!).charts[0]!;
    assert.equal(flipped.error, null, JSON.stringify(flipped.error));
    assert.deepEqual(flipped.degraded, []);
    assert.match(flipped.body, /乳品/);
    assert.match(flipped.body, /1,800\.00/, '底部数值轴按指标格式化（堆叠合计 1600 + 22）');
    const built = buildCartesianOption({
        chart: FIXTURES['cartesian-flip-axes']!.charts[0]!.chart!,
        results: normalize(FIXTURES['cartesian-flip-axes']!.charts[0]!.results!),
        context: { isDashboard: false, minimal: false, titleHidden: false, fontFamily: '', locale: 'zh-CN' },
        fontFamily: '',
    });
    const yAxis = built.option.yAxis as Array<Record<string, unknown>>;
    const xAxis = built.option.xAxis as Array<Record<string, unknown>>;
    assert.equal(yAxis[0]!.type, 'category');
    assert.equal(xAxis[0]!.type, 'value');
    // 左侧类目轴 data 按 dataset 行顺序注入；留白改为手动（containLabel 关闭）
    assert.deepEqual(yAxis[0]!.data, ['乳品', '饮料', '零食']);
    assert.equal((yAxis[0]!.axisLabel as { interval: number }).interval, 0, '类目标签全部显示');
    const grid = built.option.grid as Record<string, unknown>;
    assert.equal(grid.containLabel, false);
    const series = built.option.series as Array<Record<string, unknown>>;
    assert.equal(series[0]!.xAxisIndex, 0);
    assert.equal(series[0]!.yAxisIndex, undefined);
    assert.equal((series[0]!.encode as Record<string, unknown>).x, 'orders_amount');
    assert.equal((series[0]!.encode as Record<string, unknown>).y, 'orders_category');
    // 合计系列没有 name：ECharts 自动图例里不出现
    assert.equal((built.option.legend as { data?: string[] }).data, undefined);
    assert.match(flipped.body, />Amount<\/text>/);
    assert.match(flipped.body, />Order count<\/text>/);
    assert.doesNotMatch(flipped.body, />Total<\/text>/);
    // 真实 fixture：类目在系列里（一个系列一根柱），yAxis.data 按合计升序
    const real = buildCartesianOption({
        chart: FIXTURES['cartesian-flip-bar-totals']!.charts[0]!.chart!,
        results: normalize(FIXTURES['cartesian-flip-bar-totals']!.charts[0]!.results!),
        context: CTX,
        fontFamily: '',
    });
    const realY = real.option.yAxis as Array<{ data?: string[] }>;
    const rows = FIXTURES['cartesian-flip-bar-totals']!.charts[0]!.results!.rows as Array<Record<string, number>>;
    const metric = 'mengniu_category_total_amt';
    const expectedOrder = [...rows].sort((a, b) => a[metric]! - b[metric]!).map((r) => String(r.mengniu_category_pack));
    assert.deepEqual(realY[0]!.data, expectedOrder);
});

test('yAxisIndex 双轴：右轴名称 / 范围与前端一致，零轴对齐把全正的左轴扩展到 0 以下', () => {
    const built = buildCartesianOption({
        chart: FIXTURES['cartesian-dual-axis']!.charts[0]!.chart!,
        results: normalize(FIXTURES['cartesian-dual-axis']!.charts[0]!.results!),
        context: CTX,
        fontFamily: '',
    });
    const yAxis = built.option.yAxis as Array<Record<string, unknown>>;
    assert.equal(yAxis[0]!.name, '金额');
    assert.equal(yAxis[1]!.name, '环比');
    // 左轴数据全正（100..220），右轴有负数：左轴 min 被对齐到负数（字符串形式，同前端）
    assert.equal(typeof yAxis[0]!.min, 'string');
    assert.ok(Number(yAxis[0]!.min) < 0, `左轴 min 应为负数，实际 ${String(yAxis[0]!.min)}`);
    assert.ok(Number(yAxis[1]!.min) <= -0.2);
    const series = built.option.series as Array<Record<string, unknown>>;
    assert.equal(series[0]!.yAxisIndex, 0);
    assert.equal(series[1]!.yAxisIndex, 1);
    const chart = render(FIXTURES['cartesian-dual-axis']!).charts[0]!;
    assert.equal(chart.error, null);
    assert.deepEqual(chart.degraded, []);
    // 单元：calculateAlignedAxisRange 的三个分支
    // currentMax / (1 - 0.5) = 220 → 范围扩到 [-110, 110]
    assert.deepEqual(calculateAlignedAxisRange(10, 110, 0.5), { min: -110, max: 110 });
    assert.deepEqual(calculateAlignedAxisRange(0, 100, 0.5), { min: -100, max: 100 });
    assert.deepEqual(calculateAlignedAxisRange(10, 110, 0), { min: 0, max: 110 });
    assert.deepEqual(calculateAlignedAxisRange(-10, 10, 1), { min: -10, max: 10 });
    // 用户手动配了 min / max 的轴不被调整
    const manual = alignDualAxisZero({
        leftAxisType: 'value',
        rightAxisType: 'value',
        rightAxisYFieldIds: ['b'],
        leftAxisDataMin: 100,
        leftAxisDataMax: 220,
        rightAxisDataMin: -0.2,
        rightAxisDataMax: 0.5,
        yAxisConfiguration: [{ min: '0' }, {}],
    });
    assert.equal(manual.alignedLeftMin, undefined);
});

test('bar_totals 竖图（类目在系列里）：按合计降序（inverse=true），柱系列各留一个 [类目, 值] 点并注入 xAxis.data', () => {
    const built = buildCartesianOption({
        chart: FIXTURES['cartesian-bar-totals-vertical']!.charts[0]!.chart!,
        results: normalize(FIXTURES['cartesian-bar-totals-vertical']!.charts[0]!.results!),
        context: CTX,
        fontFamily: '',
    });
    const xAxis = built.option.xAxis as Array<Record<string, unknown>>;
    const rows = FIXTURES['cartesian-bar-totals-vertical']!.charts[0]!.results!.rows as Array<Record<string, number>>;
    const metric = 'btsl_huashang_group_sales_total_rate';
    const expected = [...rows].sort((a, b) => b[metric]! - a[metric]!).map((r) => String(r.btsl_huashang_group_sales_merchant_name));
    assert.deepEqual(xAxis[0]!.data, expected);
    assert.equal(xAxis[0]!.inverse, false, '降序已烘进类目顺序，清掉 inverse');
    const series = built.option.series as Array<{ type: string; data?: unknown[][]; encode: Record<string, unknown>; label?: { show?: boolean } }>;
    const bars = series.filter((s) => s.type === 'bar');
    assert.equal(bars.length, 5);
    bars.forEach((bar) => {
        assert.equal(bar.data?.length, 1);
        assert.equal(bar.encode.x, 0);
        assert.equal(bar.encode.y, 1);
    });
    assert.deepEqual(bars[0]!.data![0]!.slice(0, 1), [expected[0]]);
    const chart = render(FIXTURES['cartesian-bar-totals-vertical']!).charts[0]!;
    assert.equal(chart.error, null);
    assert.deepEqual(chart.degraded, []);
    assert.match(chart.body, /97,061\.00%/);
});

test('baselineFieldIds：基准线合并成一条、取同 x 首个非空值（数值字符串也算）、不进图例', () => {
    const rows = [
        row({ x: 'a', cat: 'A', m: 1, base: null }),
        row({ x: 'a', cat: 'B', m: 2, base: '7.5' }),
        row({ x: 'b', cat: 'A', m: 3, base: 9 }),
        row({ x: 'b', cat: 'B', m: 4, base: null }),
    ] as never;
    const dataset = buildWideDataset({
        rows,
        xField: 'x',
        specs: [
            { series: { type: 'line', encode: { xRef: { field: 'x' }, yRef: { field: 'm' } } } as never, columnKey: 'm.cat.A', yField: 'm', pivotValues: [{ field: 'cat', value: 'A' }], mergedBaseline: false },
            { series: { type: 'line', encode: { xRef: { field: 'x' }, yRef: { field: 'base' } } } as never, columnKey: '__baseline_merged__:base', yField: 'base', pivotValues: undefined, mergedBaseline: true },
        ],
    });
    assert.deepEqual(dataset.rows, [
        { x: 'a', 'm.cat.A': 1, '__baseline_merged__:base': '7.5' },
        { x: 'b', 'm.cat.A': 3, '__baseline_merged__:base': 9 },
    ]);
    assert.deepEqual(dataset.stats['__baseline_merged__:base'], { matched: 2, nulls: 0 });
    const chart = render(FIXTURES['cartesian-baseline-pivot']!).charts[0]!;
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    assert.deepEqual(chart.degraded, []);
    const built = buildCartesianOption({
        chart: FIXTURES['cartesian-baseline-pivot']!.charts[0]!.chart!,
        results: normalize(FIXTURES['cartesian-baseline-pivot']!.charts[0]!.results!),
        context: CTX,
        fontFamily: '',
    });
    const series = built.option.series as Array<Record<string, unknown>>;
    // 配置里已经是「逐值指标系列 + 1 条合并哨兵系列」的形态：基准线只有 1 条（线宽 4、z=4），其余 74 条照常
    const baselines = series.filter((s) => s.z === 4);
    assert.equal(baselines.length, 1);
    assert.equal((baselines[0]!.lineStyle as { width: number }).width, 4);
    assert.equal(series.length, 75);
    const legendData = (built.option.legend as { data?: string[] }).data ?? [];
    assert.equal(legendData.length, 74, '基准线不进图例：74 个透视系列名');
    assert.ok(!legendData.includes(String(baselines[0]!.name)), '合并基准线的名字不在图例里');
});

test('堆叠合计 stackLabel：透视系列按指标格式化合计（前端对非透视堆叠出空标签）', () => {
    const chart = render(FIXTURES['cartesian-stack-totals']!).charts[0]!;
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    assert.deepEqual(chart.degraded, []);
    // 300.75 / 330.75 / 360.75
    assert.match(chart.body, /300\.75/);
    assert.match(chart.body, /360\.75/);
    const built = buildCartesianOption({
        chart: FIXTURES['cartesian-stack-totals']!.charts[0]!.chart!,
        results: normalize(FIXTURES['cartesian-stack-totals']!.charts[0]!.results!),
        context: CTX,
        fontFamily: '',
    });
    const totals = (built.option.series as Array<Record<string, unknown>>).filter((s) => Object.hasOwn(s, '__stackTotal'));
    assert.equal(totals.length, 1);
    assert.deepEqual((totals[0]!.data as unknown[][]).map((d) => d[2]), [300.75, 330.75, 360.75]);
});

test('layout 缺 xField 的兜底顺序：layout.xField → 前端 fallout（dimensions / metrics / 表计算）→ series xRef', () => {
    const metricQuery = { dimensions: ['orders_created_month'], metrics: ['orders_amount'], tableCalculations: [], sorts: [] };
    const itemsMap = { orders_created_month: {}, orders_amount: {}, orders_count: {} } as never;
    const rows = [row({ orders_created_month: 'a', orders_amount: 1 })] as never;
    const columnOrder: string[] = [];
    // 1) layout.xField 可用 → 直接用
    assert.deepEqual(
        resolveXField({ layout: { xField: 'orders_created_month', yField: ['orders_amount'] }, configSeries: [], metricQuery, itemsMap, rows, columnOrder }),
        { xField: 'orders_created_month', source: 'layout.xField' },
    );
    // 2) 缺失：yField 有效 → 第一个没被 yField 占用的可用字段（维度优先）
    assert.deepEqual(
        resolveXField({ layout: { yField: ['orders_amount'] }, configSeries: [], metricQuery, itemsMap, rows, columnOrder }),
        { xField: 'orders_created_month', source: 'fallback', replaced: undefined },
    );
    // 3) yField 也无效：有维度取 dimensions[0]
    assert.equal(
        resolveXField({ layout: {}, configSeries: [], metricQuery, itemsMap, rows, columnOrder }).xField,
        'orders_created_month',
    );
    // 4) 只有指标：取 metrics[0]
    assert.equal(
        resolveXField({ layout: {}, configSeries: [], metricQuery: { ...metricQuery, dimensions: [] }, itemsMap, rows, columnOrder }).xField,
        'orders_amount',
    );
    // 5) metricQuery 里也没有：离线额外兜底 series[0].encode.xRef.field；再没有 → INVALID_CHART
    const empty = { dimensions: [], metrics: [], tableCalculations: [], sorts: [] };
    assert.equal(
        resolveXField({ layout: {}, configSeries: [{ encode: { xRef: { field: 'orders_count' } } } as never], metricQuery: empty, itemsMap, rows: [row({ orders_count: 1 })] as never, columnOrder }).source,
        'series',
    );
    assert.throws(
        () => resolveXField({ layout: { xField: 'gone' }, configSeries: [], metricQuery: empty, itemsMap: {}, rows, columnOrder }),
        (error: unknown) => error instanceof ChartBuildError && error.code === 'INVALID_CHART' && /layout\.xField=gone/.test(error.message),
    );
    // 渲染：兜底后有 warning，图照常出
    const chart = render(FIXTURES['cartesian-xfield-fallback']!).charts[0]!;
    assert.equal(chart.error, null);
    assert.ok(chart.warnings.some((w) => /改用 orders_created_month/.test(w)), JSON.stringify(chart.warnings));
});

test('console 截获：渲染期间的 console.* 进 warnings，stdout 不受影响', () => {
    const { result, warnings } = captureConsole(() => {
        console.warn('from chart', { a: 1 });
        console.error(new Error('boom'));
        console.log('x');
        return 42;
    });
    assert.equal(result, 42);
    assert.deepEqual(warnings, [
        '[console.warn] from chart {"a":1}',
        '[console.error] Error: boom',
        '[console.log] x',
    ]);
    // 还原后 console.warn 正常工作（不再被截获）
    const again = captureConsole(() => {
        console.info('second');
    });
    assert.deepEqual(again.warnings, ['[console.info] second']);
    // 异常时也还原 console
    assert.throws(() =>
        captureConsole(() => {
            throw new Error('x');
        }),
    );
    assert.equal(typeof console.warn, 'function');
});

test('svg 归一化：zrender 实例 id 与类序号不影响输出', () => {
    const a = '<g clip-path="url(#zr3-c0)"></g><path class="zr3-cls-12"/><path class="zr3-cls-13"/><style>.zr3-cls-12{}</style>';
    const b = '<g clip-path="url(#zr9-c2)"></g><path class="zr9-cls-40"/><path class="zr9-cls-41"/><style>.zr9-cls-40{}</style>';
    assert.equal(normalizeSvg(a), normalizeSvg(b));
    assert.equal(normalizeSvg(a), '<g clip-path="url(#zr-c-0)"></g><path class="zr-cls-0"/><path class="zr-cls-1"/><style>.zr-cls-0{}</style>');
});

test('透视取数：按 pivotValues 过滤（raw 严格相等或字符串相等），缺失值为空', () => {
    const rows = [
        row({ x: 'a', cat: 'A', m: 1 }),
        row({ x: 'a', cat: 'B', m: 2 }),
        row({ x: 'b', cat: 'A', m: 3 }),
    ];
    assert.equal(
        rowMatchesPivot(rows[1] as never, [{ field: 'cat', value: 'A' }]),
        false,
    );
    assert.equal(
        rowMatchesPivot(rows[0] as never, [{ field: 'cat', value: 'A' }]),
        true,
    );
    // 数值 1 与字符串 '1' 视为相等（与前端 rowMatchesPivot 一致）
    assert.equal(
        rowMatchesPivot(row({ n: 1 }) as never, [{ field: 'n', value: '1' }]),
        true,
    );
    const dataset = buildWideDataset({
        rows: rows as never,
        xField: 'x',
        specs: [
            {
                series: { type: 'bar', encode: { xRef: { field: 'x' }, yRef: { field: 'm' } } } as never,
                columnKey: 'm.cat.A',
                yField: 'm',
                pivotValues: [{ field: 'cat', value: 'A' }],
                mergedBaseline: false,
            },
            {
                series: { type: 'bar', encode: { xRef: { field: 'x' }, yRef: { field: 'm' } } } as never,
                columnKey: 'm.cat.B',
                yField: 'm',
                pivotValues: [{ field: 'cat', value: 'B' }],
                mergedBaseline: false,
            },
        ],
    });
    // 没有匹配行的格子是 null（空点）：ECharts 的 dataset 行必须每行同构，缺键会整列错位
    assert.deepEqual(dataset.rows, [
        { x: 'a', 'm.cat.A': 1, 'm.cat.B': 2 },
        { x: 'b', 'm.cat.A': 3, 'm.cat.B': null },
    ]);
    assert.deepEqual(dataset.validPoints, { 'm.cat.A': 2, 'm.cat.B': 1 });
    assert.deepEqual(dataset.stats, { 'm.cat.A': { matched: 2, nulls: 0 }, 'm.cat.B': { matched: 1, nulls: 0 } });
    // 同一 (x, 透视值) 多行：后出现的覆盖先出现的（前端 pivotedRowMap 合并口径），不是求和
    const dup = buildWideDataset({
        rows: [
            ...rows,
            row({ x: 'a', cat: 'A', m: 10 }),
        ] as never,
        xField: 'x',
        specs: [
            { series: { type: 'bar' } as never, columnKey: 'm.cat.A', yField: 'm', pivotValues: [{ field: 'cat', value: 'A' }], mergedBaseline: false },
        ],
    });
    assert.equal(dup.rows[0]!['m.cat.A'], 10);
    assert.equal(cellValue(row({ v: null }) as never, 'v'), null);
    assert.equal(cellValue(row({ v: undefined }) as never, 'v'), '');
});

test('系列标识符与默认取色：按标识符降序分配调色板，series.color / metadata / 维度色优先', () => {
    const pivotSerie = {
        encode: {
            yRef: {
                field: 'm',
                pivotValues: [{ field: 'cat', value: 'B' }],
            },
        },
    };
    assert.deepEqual(calculateSeriesLikeIdentifier(pivotSerie), ['m', 'B']);
    assert.deepEqual(
        calculateSeriesLikeIdentifier({ encode: { yRef: { field: 'm' } } }),
        ['m_n0', 'm'],
    );
    const allSeries = [
        { encode: { yRef: { field: 'm', pivotValues: [{ field: 'cat', value: 'B' }] } } },
        { encode: { yRef: { field: 'm', pivotValues: [{ field: 'cat', value: 'A' }] } } },
        { encode: { yRef: { field: 'n' } } },
    ];
    const itemsMap = {
        cat: { fieldType: 'dimension', type: 'string', colors: { A: '#ff0000' } },
    } as never;
    const resolve = createSeriesColorResolver({
        itemsMap,
        metadata: { 'm.A': { color: '#00ff00' } },
        colorPalette: [...ECHARTS_DEFAULT_COLORS],
        allSeries,
    });
    // 降序：n | m.B | m.A → 0,1,2
    assert.equal(resolve(allSeries[2]!), ECHARTS_DEFAULT_COLORS[0]);
    assert.equal(resolve(allSeries[0]!), ECHARTS_DEFAULT_COLORS[1]);
    // metadata[serieId].color 高于维度色
    assert.equal(resolve(allSeries[1]!), '#00ff00');
    // 没有维度色 / metadata 时用调色板
    const plain = createSeriesColorResolver({
        itemsMap: {},
        metadata: undefined,
        colorPalette: [...ECHARTS_DEFAULT_COLORS],
        allSeries,
    });
    assert.equal(plain(allSeries[1]!), ECHARTS_DEFAULT_COLORS[2]);
    // series.color 最高
    assert.equal(plain({ ...allSeries[0]!, color: '#123456' }), '#123456');
    // 超出调色板：按色相 +30° 扩展
    assert.notEqual(getColorFromPalette(9, ECHARTS_DEFAULT_COLORS), ECHARTS_DEFAULT_COLORS[0]);
    assert.equal(getColorFromPalette(0, []), '#868e96');
});

test('轴类型：数值 → value，周 → category（无参考线），月 / 日 → time，字符串 → category', () => {
    assert.equal(getAxisTypeFromField({ fieldType: 'metric', type: 'sum' } as never), 'value');
    assert.equal(
        getAxisTypeFromField({ fieldType: 'dimension', type: 'date', timeInterval: TimeFrames.WEEK } as never),
        'category',
    );
    assert.equal(
        getAxisTypeFromField(
            { fieldType: 'dimension', type: 'date', timeInterval: TimeFrames.WEEK } as never,
            true,
        ),
        'time',
    );
    assert.equal(
        getAxisTypeFromField({ fieldType: 'dimension', type: 'date', timeInterval: TimeFrames.MONTH } as never),
        'time',
    );
    assert.equal(
        getAxisTypeFromField({ fieldType: 'dimension', type: DimensionType.STRING } as never),
        'category',
    );
    assert.equal(getAxisTypeFromField(undefined), 'value');
    // 单点时间轴 → 类目轴
    const single = getSinglePointTimeAxisConfig({
        axisId: 'd',
        rows: [row({ d: '2024-01-01' }), row({ d: '2024-01-01' })] as never,
        axisType: 'time',
    });
    assert.equal(single.axisType, 'category');
    assert.deepEqual(single.data, ['2024-01-01']);
    assert.deepEqual(
        getSinglePointTimeAxisConfig({
            axisId: 'd',
            rows: [row({ d: '2024-01-01' }), row({ d: '2024-02-01' })] as never,
            axisType: 'time',
        }),
        {},
    );
});

test('pie 标签：模板占位符与默认文案', () => {
    assert.equal(
        applyPieLabelTemplate('{name} {value} {rawValue:0} {percent:1}', {
            name: 'A',
            percentValue: 12.3456,
            formattedValue: '1,234.50',
            rawValue: 1234.5,
        }),
        'A 1,234.50 1235 12.3',
    );
    assert.equal(
        applyPieLabelTemplate('{value:2}', {
            name: 'A',
            percentValue: 1,
            formattedValue: '1200',
            rawValue: 1200,
        }),
        '1200.00',
    );
    assert.equal(
        formatPieSliceLabel({
            name: 'A',
            percentValue: 25,
            formattedValue: '10',
            rawValue: 10,
            valueLabel: 'hidden',
            showValue: true,
            showPercentage: true,
            useCustomFormat: false,
        }),
        '',
    );
    const base = {
        name: 'A',
        percentValue: 25,
        formattedValue: '10',
        rawValue: 10,
        valueLabel: 'inside' as const,
        useCustomFormat: false,
    };
    assert.equal(formatPieSliceLabel({ ...base, showValue: true, showPercentage: true }), '25.00% - 10');
    assert.equal(formatPieSliceLabel({ ...base, showValue: false, showPercentage: false }), 'A');
    assert.equal(
        formatPieSliceLabel({ ...base, showValue: true, showPercentage: false, useCustomFormat: true, labelTemplate: '   ' }),
        '10',
    );
});

test('big number：字号按内容盒插值；比较值口径', () => {
    assert.equal(calculateFontSize(24, 64, 150, 25), 24);
    assert.equal(calculateFontSize(24, 64, 1000, 1000), 64);
    assert.equal(calculateFontSize(24, 64, 575, 512), 43);
    assert.equal(calculateFontSize(14, 32, 150, 25), 14);
    assert.equal(calculateComparisonValue(130, 100, 'percentage'), 0.3);
    assert.equal(calculateComparisonValue(130, 100, 'raw'), 30);
    const chart = render(FIXTURES['big-number']!).charts[0]!;
    assert.equal(chart.kind, 'html');
    assert.match(chart.body, /font-size:3[0-9]px/);
    assert.match(chart.body, />1,234,567\.89</);
    assert.match(chart.body, /color:#37b24d[^>]*>\+23%/);
    assert.match(chart.body, /本月销售额/);
    assert.match(chart.body, /padding-bottom:34px/);
    assert.deepEqual(chart.degraded, ['comparison']);
});

test('markdown：GFM 子集 + 原始 HTML 清洗', () => {
    assert.equal(renderInline('**a** _b_ ~~c~~ `d`'), '<strong>a</strong> <em>b</em> <del>c</del> <code>d</code>');
    assert.equal(
        renderInline('[x](https://e.com "t") ![img](https://e.com/i.png)'),
        '<a href="https://e.com" target="_blank" rel="noopener noreferrer" title="t">x</a> <img src="https://e.com/i.png" alt="img" />',
    );
    assert.equal(
        renderInline('<a href="javascript:alert(1)">x</a>'),
        '<a>x</a>',
    );
    assert.equal(renderInline('<b onclick="x()">t</b>'), '<b>t</b>');
    assert.equal(renderInline('<script>alert(1)</script>'), '');
    assert.equal(renderInline('a & b < c'), 'a &amp; b &lt; c');
    assert.equal(renderInline("it's <b title='x'>"), 'it\'s <b title="x">');
    assert.equal(
        renderInline('<a href="java&#115;cript:alert(1)">x</a>'),
        '<a>x</a>',
    );
    const chart = render(FIXTURES['markdown-basic']!).charts[0]!;
    const body = chart.body;
    assert.doesNotMatch(body, /<script|onclick|onerror|javascript:/);
    assert.match(body, /第一行 <strong>加粗<\/strong> <em>斜体<\/em> <del>删除<\/del> <code>code<\/code>/);
    assert.match(body, /与 <a href="https:\/\/example\.com" target="_blank"[^>]*>链接<\/a>。<br>\n第二行成为 <br>。<\/p>/);
    assert.match(body, /<ul><li>项目 A\n<ul><li>子项 <em>em<\/em><\/li><\/ul><\/li><li>项目 B<\/li><\/ul>/);
    assert.match(body, /<ol><li>一<\/li><li>二<\/li><\/ol>/);
    assert.match(body, /<table><thead><tr><th style="text-align:left">列1<\/th><th style="text-align:right">列2<\/th><\/tr><\/thead><tbody><tr><td style="text-align:left">a<\/td><td style="text-align:right">b<\/td><\/tr><\/tbody><\/table>/);
    assert.match(body, /<blockquote><p>引用 <strong>粗<\/strong><\/p><\/blockquote>/);
    assert.match(body, /<pre><code class="language-js">const x = '&lt;b&gt;';\n<\/code><\/pre>/);
    assert.match(body, /<div class="raw">原始 <b>HTML<\/b><a>x<\/a><img src="https:\/\/example\.com\/a\.png" alt="图"><\/div>/);
    // 属性值里的引号被转义，文本里的引号保留
    assert.equal(renderInline('<i title=\'a"b\'>x</i>'), '<i title="a&quot;b">x</i>');
    assert.match(
        body,
        /自动链接 <a href="https:\/\/example\.com\/x\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/x\?a=1&amp;b=2<\/a> 与 <a href="mailto:mail@example\.com">mail@example\.com<\/a>。/,
    );
    assert.match(body, /font-size:14px/);
});

test('table：表头 / 隐藏列 / 条件格式 / 结果总计 / 对齐', () => {
    const chart = render(FIXTURES['table-basic']!).charts[0]!;
    const body = chart.body;
    assert.equal(chart.kind, 'html');
    assert.match(body, /<span class="ldr-th-regular">Orders <\/span><span class="ldr-th-bold">Created month<\/span>/);
    assert.match(body, /<span class="ldr-th-bold">销售额<\/span>/);
    assert.doesNotMatch(body, /Margin/); // visible=false 隐藏
    assert.match(body, /Order count/);
    assert.match(body, /共 1,234 条/);
    // 行号列 1..5
    assert.match(body, />1<\/td><td/);
    assert.match(body, />5<\/td><td/);
    // 条件格式：font 色应用于 > 1500 的单元格（1800 / 2000），背景色用于 count 列（auto 范围）
    assert.match(body, /color:#ffe3e3!important">1,800\.00</);
    assert.doesNotMatch(body, /color:#ffe3e3!important">1,000\.00</);
    assert.match(body, /style="text-align:left!important">1,000\.00</);
    const backgrounds = body.match(/background-color:#[0-9a-f]{6}!important/g) ?? [];
    assert.equal(backgrounds.length, 5);
    assert.ok(body.includes('font-feature-settings:\'tnum\''));
    assert.ok(body.includes('height:34px'));
    assert.ok(chart.height >= 5 * 34 + 30);
    assert.equal(resultsTotalText(1234, 'en'), 'Total 1,234 rows');
    // 区间插值
    assert.equal(getColorFromRange(50, { start: '#000000', end: '#ffffff' }, { min: 0, max: 100 }), '#808080');
    assert.equal(getColorFromRange(150, { start: '#000000', end: '#ffffff' }, { min: 0, max: 100 }), undefined);
    assert.equal(getColorFromRange(5, { start: '#000000', end: '#ffffff' }, { min: 5, max: 5 }), '#ffffff');
});

test('扁平行（REST 形态）：用 fields 元数据自己算 formatted；null 单元格为 ∅；可选对象给 null 也接受', () => {
    const pie = render(FIXTURES['pie-flat-rows']!).charts[0]!;
    assert.equal(pie.error, null, JSON.stringify(pie.error));
    // percent + round 2 → formatItemValue 口径
    assert.match(pie.body, /1\.00% - 1\.00%/);
    assert.match(pie.body, /58\.50%/);
    assert.match(pie.body, /40\.50%/);
    assert.match(pie.body, /示例品牌A/);
    const table = render(FIXTURES['table-flat-rows']!).charts[0]!;
    assert.equal(table.error, null);
    // TIMESTAMP 字段走 common 的 formatTimestamp 口径（带 timeInterval 也只有 HOUR/MINUTE/SECOND 有短格式）；
    // 墙钟时间按字符串自带的 +08:00 原样输出，不在 UTC 下换成上个月
    assert.match(table.body, /2025-10-01, 00:00:00:000 \(\+08:00\)/);
    assert.match(table.body, /2025-08-01, 00:00:00:000 \(\+08:00\)/);
    assert.doesNotMatch(table.body, /2025-07-31|2025-09-30/);
    assert.match(table.body, /1\.20%/);
    assert.match(table.body, />∅</);
    assert.match(table.body, /共 5 条/);
    // 包装形态：DATE / TIMESTAMP 直接用包装里的 formatted（前端口径，不重新解析）；
    // 数字列前端会用 formatItemValue(raw) 重算，所以与扁平行一致
    const flat = FIXTURES['table-flat-rows']!.charts[0]!;
    const wrapped = render({
        version: 1,
        charts: [
            {
                ...flat,
                chart: { ...(flat.chart as ChartDefinition), pivotConfig: undefined },
                results: {
                    ...flat.results!,
                    rows: (flat.results!.rows as Record<string, unknown>[]).map((r) =>
                        Object.fromEntries(
                            Object.entries(r).map(([k, v]) => [
                                k,
                                {
                                    value: {
                                        raw: v,
                                        formatted:
                                            k === 'month_2' ? 'WRAPPED-FORMATTED' : String(v),
                                    },
                                },
                            ]),
                        ),
                    ),
                },
            },
        ],
    }).charts[0]!;
    assert.equal(wrapped.error, null);
    assert.ok((wrapped.body.match(/WRAPPED-FORMATTED/g) ?? []).length === 5);
    assert.match(wrapped.body, /1\.20%/); // 不是包装里给的 '0.012'
    assert.match(wrapped.body, />∅</);
});

test('扁平行 cartesian 时间轴：时间戳带偏移时轴标签取决于渲染时区（TZ），默认 UTC', () => {
    const request: RenderRequest = {
        version: 1,
        charts: [
            {
                id: 'flat-cartesian',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: { xField: 'month_2', yField: ['_'] },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: {
                                            xRef: { field: 'month_2' },
                                            yRef: { field: '_' },
                                        },
                                        type: 'bar',
                                    },
                                ],
                            },
                        },
                    },
                    metricQuery: { dimensions: ['month_2'], metrics: ['_'] },
                    pivotConfig: null,
                } as unknown as ChartDefinition,
                results: {
                    rows: [
                        { month_2: '2025-08-01T00:00:00+08:00', _: 0.012 },
                        { month_2: '2025-09-01T00:00:00+08:00', _: 0.0115 },
                        { month_2: '2025-10-01T00:00:00+08:00', _: 0.01 },
                    ],
                    fields: FIXTURES['pie-flat-rows']!.charts[0]!.results!.fields,
                },
                size: { width: 480, height: 240 },
                context: {},
            },
        ],
    };
    const utc = renderRequest(request, { timezone: 'UTC' }).charts[0]!;
    assert.equal(utc.error, null, JSON.stringify(utc.error));
    const shanghai = renderRequest(request, { timezone: 'Asia/Shanghai' }).charts[0]!;
    assert.equal(shanghai.error, null);
    const zoneOf = (svg: string) => Array.from(svg.matchAll(/>([^<]*\(\+[0-9:]+\))</g)).map((m) => m[1]!);
    // 轴标签里所有时间戳都带渲染时区偏移：UTC → (+00:00)，上海 → (+08:00)；两者输出不同
    assert.ok(zoneOf(utc.body).length > 0);
    assert.ok(zoneOf(utc.body).every((label) => label.endsWith('(+00:00)')));
    assert.ok(zoneOf(shanghai.body).length > 0);
    assert.ok(zoneOf(shanghai.body).every((label) => label.endsWith('(+08:00)')));
    assert.notEqual(utc.body, shanghai.body);
    // 2025-08-01T00:00+08:00 在 UTC 下是 7 月 31 日 16:00，轴刻度随之整体偏 8 小时
    const firstUtcLabel = zoneOf(utc.body)[0]!;
    const firstShanghaiLabel = zoneOf(shanghai.body)[0]!;
    const toEpoch = (label: string) =>
        Date.parse(`${label.replace(' (', 'GMT').replace(')', '')}Z`.replace(/GMT([+-])/, '$1'));
    assert.equal(toEpoch(firstShanghaiLabel) - toEpoch(firstUtcLabel), 8 * 3600 * 1000);
});

test('table：透视表按 HTML 透视渲染（两行表头 / 行列去重 / 合计），条形图列仍标 degraded；分页不再降级', () => {
    const base = FIXTURES['table-basic']!.charts[0]! as RenderChart;
    const chart = render({
        version: 1,
        charts: [
            {
                ...base,
                chart: {
                    ...(base.chart as ChartDefinition),
                    pivotConfig: { columns: ['orders_created_month'] },
                    chartConfig: {
                        type: 'table',
                        config: {
                            enablePagination: true,
                            showColumnCalculation: true,
                            columns: { orders_amount: { displayStyle: 'bar' } },
                        },
                    },
                },
            },
        ],
    }).charts[0]!;
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    // pivotTable / pagination / columnCalculation 都已实现；只有条形图列（Canvas 自绘）没有
    assert.deepEqual(chart.degraded, ['displayBar']);
    assert.ok(!chart.warnings.some((w) => w.includes('透视表')));
});

const tableText = (html: string): string[][] => {
    const rows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((m) =>
        [...m[1]!.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((c) => c[1]!.replace(/<[^>]+>/g, '')),
    );
    return rows;
};

test('透视表：行 = 行维度去重按出现顺序、列 = 透视维度去重、值取最后一行；两行表头给列维度名 + 列值', () => {
    const basic = render(FIXTURES['table-pivot-basic']!).charts[0]!;
    assert.equal(basic.error, null, JSON.stringify(basic.error));
    assert.deepEqual(basic.degraded, []);
    const text = tableText(basic.body);
    // 表头两行：[月份, 列值…] / [#, 行维度名…, 指标名…]
    assert.equal(text[0]![0], '月份');
    assert.equal(text[0]!.length, text[1]!.length);
    assert.ok(text[1]!.every((headerCell) => headerCell === '品类店均销售额' || headerCell === '' || headerCell === '#'));
    assert.ok(text.length >= 3, '表头 + 数据行');
    assert.match(basic.body, /<th class="ldr-th-col"/);
    // 多级表头：两个透视维度时上一级按 colSpan 合并
    const two = render(FIXTURES['table-pivot-two-dims']!).charts[0]!;
    assert.equal(two.error, null, JSON.stringify(two.error));
    assert.match(two.body, /colspan="5"/);
    const twoText = tableText(two.body);
    assert.equal(twoText.length, 3 + 1, '3 行表头 + 1 数据行');
    // 列维度名 = 字段 label + 时间粒度
    assert.equal(twoText[0]![1], '月份_2 month');
    assert.deepEqual(twoText[1], ['', '业态', '示例7158', '示例3e25', '示例4d6a', '示例c48c', '示例ca5e'], 'titleFields + 5 个业态列');
    // 上一级表头只有一个值 2002-06，colSpan 覆盖 5 个业态列；列维度名在下一行右侧
    assert.match(two.body, /<th[^>]*colspan="5"[^>]*>(?:<[^>]+>)*2002-06/);
    assert.doesNotMatch(two.body, /colspan="(?:[1-46-9]|\d\d)"/);
    assert.equal(twoText[2]![0], '集团');
    // 值取最后一行（同 (行, 列) 多行不求和）+ 行 / 列总计
    const totals = render(FIXTURES['table-pivot-totals']!).charts[0]!;
    assert.equal(totals.error, null, JSON.stringify(totals.error));
    assert.deepEqual(totals.degraded, []);
    const t = tableText(totals.body);
    // 表头两行：['', 列维度名, 列值…, ''] / ['#', 行维度名, 指标名（每列重复）…, '总计 指标名']
    assert.deepEqual(t[0], ['', 'Created month', '2024-01-01', '2024-02-01', '2024-03-01', '']);
    assert.deepEqual(t[1], ['#', 'Category', 'Amount', 'Amount', 'Amount', '总计 Amount']);
    // 行：乳品 100/101/102 合计 303；饮料取最后一行 250/251/252 合计 753；零食全 null → ∅，合计 0
    assert.deepEqual(t[2], ['1', '乳品', '100.00', '101.00', '102.00', '303.00']);
    assert.deepEqual(t[3], ['2', '饮料', '250.00', '251.00', '252.00', '753.00']);
    assert.deepEqual(t[4], ['3', '零食', '∅', '∅', '∅', '0.00']);
    // 列总计在 tfoot（首格空、次格「总计」，行总计的列总计为空）
    assert.match(totals.body, /<tfoot>/);
    assert.deepEqual(t[5], ['', '总计', '350.00', '352.00', '354.00', '']);
    assert.equal(t.length, 6);
    // 条件格式：饮料列 > 150 的格子字体着色（compareTarget 规则用行维度值匹配）；乳品列不着色
    const colored = totals.body.match(/color:#ffe3e3!important">25[0-9]\.00</g) ?? [];
    assert.equal(colored.length, 3);
    assert.doesNotMatch(totals.body, /color:#ffe3e3!important">10[0-9]\.00/);
});

test('透视表：metricsAsRows 把指标放到行上；columnsLimit 超限时按图表级错误报出', () => {
    const chart = render(FIXTURES['table-pivot-metrics-as-rows']!).charts[0]!;
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    assert.deepEqual(chart.degraded, []);
    const t = tableText(chart.body);
    // 表头：[#, Orders Category, 乳品, 饮料]；行：行号 + 指标名 + 两列值；饮料的 count 是 null → 空格
    assert.deepEqual(t[0], ['#', 'Orders Category', '乳品', '饮料']);
    assert.deepEqual(t[1], ['1', 'Orders Amount', '100.00', '300.00']);
    assert.deepEqual(t[2], ['2', 'Orders Order count', '1', '∅'], 'null 显示为 ∅');
    assert.ok(chart.body.includes('font-weight:600">Orders Amount<'), '指标 label 列加粗');
    const base = FIXTURES['table-pivot-basic']!.charts[0]!;
    const limited = render({
        version: 1,
        charts: [{ ...base, chart: { ...(base.chart as ChartDefinition), pivotConfig: { columns: ['nanfu_dhj_cls_branch_count_month_2_month'], columnsLimit: 2 } } }],
    }).charts[0]!;
    assert.equal(limited.error?.code, 'INVALID_CHART');
    assert.match(limited.error?.message ?? '', /more than 2 columns/);
});

test('表格列合计：只对指标字段求和，行号列写 Total；行数被截断时给 warning', () => {
    const chart = render(FIXTURES['table-totals-basic']!).charts[0]!;
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    assert.deepEqual(chart.degraded, []);
    const t = tableText(chart.body);
    // 1000.5 + 1001.5 + 1002.5；count 全 null 合计 0 → 前端对 0 不显示；月份维度不出合计
    assert.deepEqual(t[t.length - 1], ['Total', '3,004.50', '', '']);
    // 真实 fixture：行数 12 / 总 5000 → warning
    const realTotals = render(REAL_FIXTURES['table-column-totals']!).charts[0]!;
    assert.equal(realTotals.error, null);
    assert.ok(realTotals.warnings.some((w) => /只累加了返回的 12 行（共 5000 行）/.test(w)), JSON.stringify(realTotals.warnings));
    assert.ok(realTotals.body.includes('<tfoot><tr><th class="ldr-footer-cell" style="text-align:left!important">Total</th>'));
});

test('table pagination：离线渲染全部行，不再降级（真实 fixture）', () => {
    const chart = render(FIXTURES['table-pagination']!).charts[0]!;
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    assert.deepEqual(chart.degraded, []);
    assert.equal((tableText(chart.body)).length, 1 + 5, '表头 + 5 行全部渲染');
});
