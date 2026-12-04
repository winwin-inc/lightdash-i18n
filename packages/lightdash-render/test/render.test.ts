/**
 * 渲染行为：空渲染检测、未知系列类型、degraded 标记、console 截获、透视取数、取色、轴类型、
 * 表格 / 大数字 / markdown 的关键规则。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderRequest, mergeContext } from '../src/render';
import type { RenderRequest, RenderChart, ChartDefinition } from '../src/contract';
import { FIXTURES, ERROR_FIXTURES } from './fixtures';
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
import { getAxisTypeFromField, getSinglePointTimeAxisConfig } from '../src/option/axis';
import { formatPieSliceLabel, applyPieLabelTemplate } from '../src/option/pie';
import { calculateFontSize, calculateComparisonValue } from '../src/html/bignum';
import { renderInline } from '../src/html/markdown';
import { getColorFromRange, resultsTotalText } from '../src/html/table';
import { DimensionType, TimeFrames, ECHARTS_DEFAULT_COLORS } from '../src/common';

const render = (request: RenderRequest) => renderRequest(request, { timezone: 'UTC' });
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

test('空渲染检测：全空数据 → EMPTY_RENDER；没有行 → EMPTY_RENDER', () => {
    const empty = render(ERROR_FIXTURES['cartesian-empty']!).charts[0]!;
    assert.equal(empty.error?.code, 'EMPTY_RENDER');
    assert.equal(empty.body, '');
    const noRows = render(ERROR_FIXTURES['cartesian-no-rows']!).charts[0]!;
    assert.equal(noRows.error?.code, 'EMPTY_RENDER');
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

test('degraded：用到 P1 配置时逐项标记，但仍渲染出图', () => {
    const chart = render(FIXTURES['cartesian-degraded']!).charts[0]!;
    assert.equal(chart.error, null);
    assert.ok(chart.body.includes('<path'));
    for (const flag of ['stackLabel', 'yAxisIndex', 'markLine', 'tooltipTemplate']) {
        assert.ok(chart.degraded.includes(flag), `缺少 degraded: ${flag}`);
    }
    assert.ok(!chart.degraded.includes('flipAxes'));
    const stack100 = render(FIXTURES['cartesian-stack100']!).charts[0]!;
    assert.deepEqual(stack100.degraded, ['stack100']);
    assert.match(stack100.body, /fill="none"/, 'minimal 时背景透明');
    const pivot = render(FIXTURES['cartesian-pivot-stack']!).charts[0]!;
    assert.deepEqual(pivot.degraded, []);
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
    assert.deepEqual(dataset.rows, [
        { x: 'a', 'm.cat.A': 1, 'm.cat.B': 2 },
        { x: 'b', 'm.cat.A': 3, 'm.cat.B': undefined },
    ]);
    assert.deepEqual(dataset.validPoints, { 'm.cat.A': 2, 'm.cat.B': 1 });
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
    assert.match(pie.body, /李子柒/);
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

test('table：透视 / 条形显示 / 分页等标 degraded；cellAlignment 默认 left', () => {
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
    assert.equal(chart.error, null);
    for (const flag of ['pivotTable', 'displayBar', 'pagination', 'columnCalculation']) {
        assert.ok(chart.degraded.includes(flag), flag);
    }
    assert.ok(chart.warnings.some((w) => w.includes('透视表')));
});
