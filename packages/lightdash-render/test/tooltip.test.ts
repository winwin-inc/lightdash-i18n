/**
 * interactive tooltip 纯函数：stack100（百分比 + 原始值）、空单元格 `∅`、header `<br/>`、
 * 以及进 innerHTML 前的转义（`seriesName` / 格式化值 / pie 的 name；`marker` 保持原 markup）。
 * 浏览器端到端断言在 lightdash-hub 的 `tests/render/e2e/test_browser_probe.py`（真实 ECharts / innerHTML）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCartesianOption } from '../src/option/cartesian';
import { buildPieOption } from '../src/option/pie';
import { buildFunnelOption } from '../src/option/funnel';
import { normalizeResultRows } from '../src/option/rows';
import { buildItemsMap } from '../src/option/format';
import { FIXTURES } from './fixtures';
import type { Results } from '../src/contract';

const CTX = {
    isDashboard: false,
    minimal: false,
    titleHidden: false,
    fontFamily: '',
    locale: 'zh-CN',
} as const;

const normalize = (results: Results): Results => {
    const metricQuery = results.metricQuery as Record<string, unknown> | undefined;
    return {
        ...results,
        rows: normalizeResultRows(
            results.rows,
            buildItemsMap(results.fields, metricQuery),
        ) as unknown as Record<string, unknown>[],
    };
};

const entry = (name: keyof typeof FIXTURES) => FIXTURES[name]!.charts[0]!;

const cartesianArgs = (name: keyof typeof FIXTURES) => ({
    chart: entry(name).chart!,
    results: normalize(entry(name).results!),
    context: CTX,
    fontFamily: '',
});

const formatterOf = (option: Record<string, unknown>) =>
    (option.tooltip as { formatter: (params: unknown) => string }).formatter;

/** ECharts dataset 系列的 param 形态（浏览器实测：data / value 都是行对象，encode 是下标） */
const param = (
overrides: Record<string, unknown> = {},
) => ({
    marker: '<span style="display:inline-block;width:10px;height:10px"></span>',
    seriesName: 'Amount',
    axisValueLabel: '2024-01',
    dimensionNames: ['orders_created_month', 'orders_amount'],
    encode: { x: [0], y: [1] },
    value: { orders_created_month: '2024-01-01', orders_amount: 1200.5 },
    data: { orders_created_month: '2024-01-01', orders_amount: 1200.5 },
    ...overrides,
});

test('cartesian tooltip：stack100 输出「百分比 + 原始值」（common createStack100TooltipFormatter 口径）', () => {
    const built = buildCartesianOption(cartesianArgs('cartesian-stack100'), {
        interactive: true,
    });
    assert.ok(built.option.tooltip, 'interactive 时应有 tooltip');
    assert.deepEqual(built.degraded, []);
    const formatter = formatterOf(built.option);
    // 换算后的行：2024-01 的 amount 100 / count 10（合计 110 → 90.9% / 9.1%）
    const rows = entry('cartesian-stack100').results!.rows as unknown[];
    assert.equal(rows.length, 5);
    const out = formatter([
        param({
            seriesName: 'Amount',
            value: { orders_created_month: '2024-01-01', orders_amount: 90.9090909090909 },
            data: { orders_created_month: '2024-01-01', orders_amount: 90.9090909090909 },
        }),
        param({
            seriesName: 'Order count',
            encode: { x: [0], y: [2] },
            dimensionNames: ['orders_created_month', 'orders_amount', 'orders_count'],
            value: { orders_created_month: '2024-01-01', orders_count: 9.090909090909092 },
            data: { orders_created_month: '2024-01-01', orders_count: 9.090909090909092 },
        }),
    ]);
    assert.match(out, /<strong>2024-01<\/strong><br\/>/, 'header 用轴标签口径（2024-01）+ 换行');
    assert.match(out, /Amount: 90\.9%, count: 100/, '百分比 + 换算前原始值（不是裸百分比）');
    assert.match(out, /Order count: 9\.1%, count: 10/);
    assert.match(out, /%, count: \d+/);
});

test('cartesian tooltip：header 与表格之间有 <br/>，null 单元格走 formatItemValue 得 ∅（不跳过整行）', () => {
    const formatter = formatterOf(
        buildCartesianOption(cartesianArgs('cartesian-line'), {
            interactive: true,
        }).option,
    );
    const out = formatter([param({ value: { orders_created_month: '2024-01-01', orders_amount: null }, data: undefined })]);
    assert.match(out, /^2024-01.*<br\/><table>/, 'header 后补 <br/>（前端 :5124/5148/5151）');
    assert.match(out, /<td style="text-align: right;"><b>∅<\/b><\/td>/, 'null 渲染成 ∅');
    assert.equal((out.match(/<tr>/g) ?? []).length, 1, 'null 行仍然渲染');
});

test('cartesian tooltip：seriesName / 格式化值转义，marker 保持 ECharts markup', () => {
    const fixture = entry('cartesian-line');
    const injected = '<img src=x onerror="alert(1)">';
    const fields = structuredClone(fixture.results!.fields as Record<string, Record<string, unknown>>);
    fields.orders_amount!.label = injected;
    const built = buildCartesianOption(
        {
            chart: fixture.chart!,
            results: { ...normalize(fixture.results!), fields: fields as unknown as Results['fields'] },
            context: CTX,
            fontFamily: '',
        },
        { interactive: true },
    );
    const formatter = formatterOf(built.option);
    const out = formatter([param({ seriesName: injected })]);
    assert.doesNotMatch(out, /<img/, 'label 不得产生元素');
    assert.match(out, /&lt;img src=x onerror="alert\(1\)"&gt;/, '按文本转义输出');
    assert.match(out, /<td><span style="display:inline-block;width:10px;height:10px"><\/span><\/td>/, 'marker 原样保留');
});

test('pie / funnel tooltip：name 转义（marker 保持原样）', () => {
    const pie = buildPieOption(
        {
            chart: entry('pie-donut').chart!,
            results: normalize(entry('pie-donut').results!),
            context: CTX,
            fontFamily: '',
        },
        { interactive: true },
    );
    const series = (pie.option.series as Array<Record<string, unknown>>)[0]!;
    const pieFormatter = (
        series.tooltip as { formatter: (params: unknown) => string }
    ).formatter;
    const out = pieFormatter({
        marker: '<span class="m"></span>',
        name: '<img src=x onerror="alert(1)">',
        value: 300,
        percent: 66.666,
    });
    assert.doesNotMatch(out, /<img/);
    assert.match(out, /&lt;img src=x onerror="alert\(1\)"&gt;/);
    assert.match(out, /66\.67% - 300\.00/, '格式化值不受影响');

    const funnel = buildFunnelOption(
        {
            chart: entry('funnel-row').chart!,
            results: normalize(entry('funnel-row').results!),
            context: CTX,
            fontFamily: '',
        },
        { interactive: true },
    );
    const funnelSeries = (funnel.option.series as Array<Record<string, unknown>>)[0]!;
    const funnelFormatter = (
        funnelSeries.tooltip as { formatter: (params: unknown) => string }
    ).formatter;
    const funnelOut = funnelFormatter({
        marker: '<span class="m"></span>',
        name: '<b>曝光</b>',
        value: 1000,
    });
    assert.doesNotMatch(funnelOut, /<b>曝光<\/b>/, 'name 不得带出 HTML');
    assert.match(funnelOut, /&lt;b&gt;曝光&lt;\/b&gt;/);
    assert.match(funnelOut, /Percent: 100%/);
});
