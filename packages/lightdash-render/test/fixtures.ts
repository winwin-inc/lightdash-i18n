/**
 * Golden / 行为测试用的输入数据。每个 fixture 是一份完整的 RenderRequest（单 chart），
 * test/golden.test.ts 会把输入落成 test/golden/<name>.input.json，输出与 test/golden/<name>.expected.*
 * 逐字节比对。
 *
 * 两类来源：
 *   - 手造（下面的字面量）：规则最小化复现；
 *   - 真实 fixture（test/fixtures/real/*.json，来自 capture 的匿名化样例，行数裁到 ≤ 50）：chart.yml 定义 +
 *     REST 扁平行（{fieldId: raw}，值可能为 null / 数值字符串），请求口径同 scripts/smoke.ts。
 */
import type { RenderRequest, ChartDefinition } from '../src/contract';
import realFlipBarTotals from './fixtures/real/cartesian-flip-bar-totals.json';
import realBarTotalsVertical from './fixtures/real/cartesian-bar-totals-vertical.json';
import realDualAxisNumericStrings from './fixtures/real/cartesian-dual-axis-numeric-strings.json';
import realBaselinePivot from './fixtures/real/cartesian-baseline-pivot.json';
import realPieGroupValueOverrides from './fixtures/real/pie-group-value-overrides.json';
import realTablePivotBasic from './fixtures/real/table-pivot-basic.json';
import realTablePivotTwoDims from './fixtures/real/table-pivot-two-dims.json';
import realTablePagination from './fixtures/real/table-pagination.json';
import realTableColumnTotals from './fixtures/real/table-column-totals.json';
import realCartesianEmptyRows from './fixtures/real/cartesian-empty-rows.json';
import realPieEmptyRows from './fixtures/real/pie-empty-rows.json';
import realTableEmptyRows from './fixtures/real/table-empty-rows.json';
import realCartesianStringYField from './fixtures/real/cartesian-string-yfield.json';
import realCartesianNonNumeric from './fixtures/real/cartesian-non-numeric-values.json';
import realCustom02026 from './fixtures/real/custom-02026.json';

/** 真实 fixture（匿名化）→ golden */
export const REAL_FIXTURES: Record<string, RenderRequest> = {
    // flipAxes + bar_totals（类目在系列里）：横向柱按合计升序、最大在最上
    'cartesian-flip-bar-totals': realFlipBarTotals as unknown as RenderRequest,
    // bar_totals 竖图（inverse=true → 从左到右降序），每个柱系列一个点 + xAxis.data 注入
    'cartesian-bar-totals-vertical': realBarTotalsVertical as unknown as RenderRequest,
    // 双轴（手动 min / max）+ 数值型指标的字符串值 + x 轴是表计算 `_`（另一表计算 `__1` 全 null）
    'cartesian-dual-axis-numeric-strings': realDualAxisNumericStrings as unknown as RenderRequest,
    // 透视 + baselineFieldIds（75 条系列：37 条指标线 + 合并成 1 条的基准线）
    'cartesian-baseline-pivot': realBaselinePivot as unknown as RenderRequest,
    // pie groupValueOptionOverrides（单个分组 valueLabel=hidden）
    'pie-group-value-overrides': realPieGroupValueOverrides as unknown as RenderRequest,
    // 透视表：单透视维度 + 两指标 + 表计算
    'table-pivot-basic': realTablePivotBasic as unknown as RenderRequest,
    // 透视表：两个透视维度（多级表头）+ 四指标
    'table-pivot-two-dims': realTablePivotTwoDims as unknown as RenderRequest,
    // 分页表：离线渲染全部行，不再降级
    'table-pagination': realTablePagination as unknown as RenderRequest,
    // 列合计（showColumnCalculation）：表尾 Total 行，行数被截断时给出 warning
    'table-column-totals': realTableColumnTotals as unknown as RenderRequest,
    // custom（Vega-Lite）：vconcat 复合图，lightdash.responsive.mobile + height {signal} + 作者 padding（差异评估缺口 1/5/6）
    'custom-02026': realCustom02026 as unknown as RenderRequest,
};

/** 真实 fixture（匿名化）→ 期望出错 / 无数据（不进 golden） */
export const REAL_ERROR_FIXTURES: Record<string, RenderRequest> = {
    // 空结果：rows 为 0 行 → NO_DATA
    'real-cartesian-empty-rows': realCartesianEmptyRows as unknown as RenderRequest,
    'real-pie-empty-rows': realPieEmptyRows as unknown as RenderRequest,
    'real-table-empty-rows': realTableEmptyRows as unknown as RenderRequest,
    // yField 是字符串维度 → EMPTY_RENDER（原因：不是数值字段）
    'real-cartesian-string-yfield': realCartesianStringYField as unknown as RenderRequest,
    // 数值指标的值全是非数值字符串（匿名化样例）→ EMPTY_RENDER（原因：值都不是数值）
    'real-cartesian-non-numeric': realCartesianNonNumeric as unknown as RenderRequest,
};

const cell = (raw: unknown, formatted?: string) => ({
    value: { raw, formatted: formatted ?? String(raw ?? '') },
});

const row = (entries: Record<string, [unknown, string?]>) =>
    Object.fromEntries(
        Object.entries(entries).map(([key, [raw, formatted]]) => [
            key,
            cell(raw, formatted),
        ]),
    );

const months = ['2024-01-01', '2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01'];

const CARTESIAN_FIELDS = {
    orders_created_month: {
        fieldType: 'dimension',
        type: 'date',
        name: 'created_month',
        table: 'orders',
        tableLabel: 'Orders',
        label: 'Created month',
        timeInterval: 'MONTH',
        hidden: false,
    },
    orders_amount: {
        fieldType: 'metric',
        type: 'sum',
        name: 'amount',
        table: 'orders',
        tableLabel: 'Orders',
        label: 'Amount',
        round: 2,
        hidden: false,
    },
    orders_count: {
        fieldType: 'metric',
        type: 'count',
        name: 'count',
        table: 'orders',
        tableLabel: 'Orders',
        label: 'Order count',
        hidden: false,
    },
    orders_category: {
        fieldType: 'dimension',
        type: 'string',
        name: 'category',
        table: 'orders',
        tableLabel: 'Orders',
        label: 'Category',
        hidden: false,
        colors: { 乳品: '#ff0000' },
    },
    orders_margin: {
        fieldType: 'metric',
        type: 'average',
        name: 'margin',
        table: 'orders',
        tableLabel: 'Orders',
        label: 'Margin',
        format: 'percent',
        hidden: false,
    },
} as const;

const cartesianBase = {
    chartConfig: {
        type: 'cartesian',
        config: {
            layout: { xField: 'orders_created_month', yField: ['orders_amount'] },
            eChartsConfig: {
                series: [
                    {
                        encode: {
                            xRef: { field: 'orders_created_month' },
                            yRef: { field: 'orders_amount' },
                        },
                        type: 'line',
                        showSymbol: true,
                    },
                ],
            },
        },
    },
    metricQuery: {
        dimensions: ['orders_created_month'],
        metrics: ['orders_amount'],
        sorts: [{ fieldId: 'orders_created_month', descending: false }],
    },
};

/** 真实 REST fixture（匿名化）里的字段元数据 */
const FLAT_FIELDS = {
    month_2: {
        fieldType: 'dimension',
        type: 'timestamp',
        name: '2',
        table: 'month',
        tableLabel: 'Month',
        label: 'Month',
        timeInterval: 'MONTH',
        hidden: false,
    },
    brand_name: {
        fieldType: 'dimension',
        type: 'string',
        name: 'name',
        table: 'brand',
        tableLabel: 'Brand',
        label: '品牌',
        hidden: false,
    },
    _: {
        fieldType: 'metric',
        type: 'number',
        name: 'share',
        table: 'brand',
        tableLabel: 'Brand',
        label: '市占率',
        format: 'percent',
        round: 2,
        hidden: false,
    },
} as const;

// ---------------------------------------------------------------------------
// custom（Vega-Lite）：结果行用 REST 扁平形态；fields 只给 rewrite / itemsMap 用得到的元数据
// ---------------------------------------------------------------------------

const CUSTOM_FIELDS = {
    cat: { name: 'cat', fieldType: 'dimension', type: 'string', label: '品类', table: 'orders', tableLabel: '订单' },
    region: { name: 'region', fieldType: 'dimension', type: 'string', label: '大区', table: 'orders', tableLabel: '订单' },
    amount: { name: 'amount', fieldType: 'metric', type: 'sum', label: '销售额', table: 'orders', tableLabel: '订单' },
    share: { name: 'share', fieldType: 'metric', type: 'average', label: '占比', table: 'orders', tableLabel: '订单' },
};

const CUSTOM_ROWS = [
    { cat: '乳品', region: '华东', amount: 120, share: 0.4 },
    { cat: '饮料', region: '华东', amount: 90, share: 0.3 },
    { cat: '零食', region: '华北', amount: 60, share: 0.2 },
    { cat: '乳品', region: '华南', amount: 30, share: 0.1 },
];

const CUSTOM_CONTEXT = { isDashboard: false, minimal: false, titleHidden: false, fontFamily: '', locale: 'zh-CN' } as const;

/** 单 chart 的 custom 请求（口径同 Python vega.normalized_spec：default_context(is_dashboard=False)） */
const customRequest = (
    id: string,
    spec: unknown,
    overrides: Partial<RenderRequest['charts'][number]> = {},
): RenderRequest => ({
    version: 1,
    charts: [
        {
            id,
            type: 'custom',
            chart: {
                chartConfig: { type: 'custom', config: { spec } },
                metricQuery: { dimensions: ['cat', 'region'], metrics: ['amount', 'share'] },
                tableConfig: undefined,
                pivotConfig: undefined,
            },
            results: {
                rows: CUSTOM_ROWS as unknown as Record<string, unknown>[],
                fields: CUSTOM_FIELDS as unknown as Record<string, unknown>,
                totalResults: 4,
            },
            size: { width: 640, height: 360 },
            context: { ...CUSTOM_CONTEXT },
            ...overrides,
        },
    ],
});

/** 单视图：width "container"、height {signal}、根级 data.format（随根级 data 被替换而丢弃） */
const SPEC_SINGLE_VIEW = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    data: { name: 'values', format: { parse: { amount: 'number' } } },
    width: 'container',
    height: { signal: 'chartAutoHeight' },
    transform: [{ sort: [{ field: 'amount', order: 'descending' }] }],
    mark: { type: 'bar', tooltip: true },
    encoding: {
        x: { field: 'cat', type: 'nominal', axis: { labels: false } },
        y: { field: 'amount', type: 'quantitative', axis: { title: '销售额' } },
        color: { field: 'region', type: 'nominal' },
    },
};

/** 复合视图（vconcat）：作者 padding / spacing，顶层 autosize fit（复合不支持 fit → pad） */
const SPEC_COMPOSITE = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    data: { name: 'values' },
    spacing: 0,
    padding: { top: 0, left: 10, right: 140, bottom: 0 },
    autosize: { type: 'fit', contains: 'padding' },
    vconcat: [
        {
            layer: [
                {
                    mark: { type: 'bar', width: { band: 0.5 } },
                    encoding: {
                        x: { field: 'cat', type: 'ordinal', axis: null },
                        y: { field: 'amount', type: 'quantitative' },
                    },
                },
                {
                    mark: { type: 'line', point: true },
                    encoding: {
                        x: { field: 'cat', type: 'ordinal', axis: null },
                        y: { field: 'share', type: 'quantitative' },
                        color: { datum: '占比', type: 'nominal' },
                    },
                },
            ],
            width: 'container',
            height: { signal: 'chartAutoHeight' },
            resolve: { scale: { y: 'independent' } },
        },
        {
            mark: { type: 'text', align: 'center' },
            encoding: {
                text: { field: 'cat', type: 'nominal' },
                x: { field: 'cat', type: 'ordinal', axis: null },
            },
            width: 'container',
            height: 110,
        },
    ],
};

/** facet：没有作者 padding → 复合图轴预留 padding，子视图按 region 唯一值数分像素 */
const SPEC_FACET = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    data: { name: 'values' },
    facet: { field: 'region', type: 'nominal', header: { title: '大区' } },
    spec: {
        mark: 'bar',
        encoding: {
            x: { field: 'cat', type: 'nominal' },
            y: { field: 'amount', type: 'quantitative' },
        },
    },
};

/** 嵌套 {name:"values"}：layer[].data 与 lookup.from.data 都要内联；作者 autosize none 保留 */
const SPEC_NESTED = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    data: { name: 'values' },
    width: 'container',
    height: 'container',
    autosize: 'none',
    layer: [
        {
            data: { name: 'values', format: { type: 'json' } },
            mark: { type: 'circle', size: 200 },
            encoding: {
                x: { field: 'cat', type: 'nominal' },
                y: { field: 'amount', type: 'quantitative' },
            },
        },
        {
            transform: [
                {
                    lookup: 'cat',
                    from: { data: { name: 'values' }, key: 'cat', fields: ['share'] },
                    as: 'looked_up_share',
                },
            ],
            mark: { type: 'text', dy: -10 },
            encoding: {
                x: { field: 'cat', type: 'nominal' },
                y: { field: 'amount', type: 'quantitative' },
                text: { field: 'looked_up_share', type: 'quantitative', format: '.0%' },
            },
        },
    ],
};

/** 外部资源：layer[].data.url、lookup from.data.url、image mark、href 字面量——保留并逐处 warning */
const SPEC_EXTERNAL = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    width: 'container',
    height: 'container',
    layer: [
        {
            data: {
                url: 'https://example.invalid/regions.topo.json',
                format: { type: 'topojson', feature: 'regions' },
            },
            mark: 'geoshape',
            encoding: { color: { field: 'properties.name', type: 'nominal' } },
        },
        {
            transform: [
                {
                    lookup: 'cat',
                    from: { data: { url: 'https://example.invalid/lookup.json' }, key: 'id' },
                    fields: ['name'],
                },
            ],
            mark: 'point',
            encoding: {
                x: { field: 'cat', type: 'nominal' },
                y: { field: 'amount', type: 'quantitative' },
                href: { value: 'https://example.invalid/detail' },
            },
        },
        {
            mark: { type: 'image' },
            encoding: {
                x: { field: 'cat', type: 'nominal' },
                url: { field: 'logo_url' },
            },
        },
    ],
};

/** rewrite：encoding 用字段 label（含表名），应改成 fieldId；rewrite / lightdash 键删掉，mobile spec 忽略 */
const SPEC_REWRITE = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    rewrite: true,
    lightdash: {
        responsive: {
            mobile: { mark: 'point', encoding: { x: { field: '销售额', type: 'quantitative' } } },
        },
    },
    width: 'container',
    height: 'container',
    layer: [
        {
            data: { name: 'values' },
            mark: 'bar',
            encoding: {
                x: { field: '品类', type: 'nominal' },
                y: { field: '订单 销售额', type: 'quantitative' },
            },
        },
    ],
};

export const FIXTURES: Record<string, RenderRequest> = {
    // 单折线 + 时间轴 + 数据标签
    'cartesian-line': {
        version: 1,
        charts: [
            {
                id: 'line',
                type: 'cartesian',
                chart: {
                    ...cartesianBase,
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            ...(cartesianBase.chartConfig.config as object),
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_amount' },
                                        },
                                        type: 'line',
                                        showSymbol: true,
                                        label: { show: true, position: 'top' },
                                        smooth: true,
                                    },
                                ],
                                legend: { show: false },
                            },
                        },
                    },
                },
                results: {
                    rows: months.map((m, i) =>
                        row({
                            orders_created_month: [m, m],
                            orders_amount: [1200.5 + i * 310.25, ''],
                        }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                    totalResults: 5,
                },
                size: { width: 640, height: 360 },
                context: { fontFamily: 'AlibabaPuHuiTi_3_55_Regular', locale: 'zh-CN' },
            },
        ],
    },

    // 透视多系列 + 堆叠柱 + 自定义色 + 维度色 + 图例
    'cartesian-pivot-stack': {
        version: 1,
        charts: [
            {
                id: 'pivot',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: {
                                xField: 'orders_created_month',
                                yField: ['orders_amount'],
                                stack: 'stack',
                            },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: {
                                                field: 'orders_amount',
                                                pivotValues: [
                                                    { field: 'orders_category', value: '乳品' },
                                                ],
                                            },
                                        },
                                        type: 'bar',
                                    },
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: {
                                                field: 'orders_amount',
                                                pivotValues: [
                                                    { field: 'orders_category', value: '饮料' },
                                                ],
                                            },
                                        },
                                        type: 'bar',
                                        color: '#00aa00',
                                    },
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: {
                                                field: 'orders_amount',
                                                pivotValues: [
                                                    { field: 'orders_category', value: '零食' },
                                                ],
                                            },
                                        },
                                        type: 'bar',
                                        hidden: true,
                                    },
                                ],
                                xAxis: [{ name: '月份' }],
                                yAxis: [{ name: '金额', min: '0' }],
                                grid: { top: '90px' },
                                legend: { show: true, top: 'top' },
                            },
                            metadata: {
                                'orders_amount.乳品': { color: '#0000ff' },
                            },
                        },
                    },
                    pivotConfig: { columns: ['orders_category'] },
                    metricQuery: {
                        dimensions: ['orders_created_month', 'orders_category'],
                        metrics: ['orders_amount'],
                        sorts: [{ fieldId: 'orders_created_month', descending: false }],
                    },
                    colorPalette: ['#5470c6', '#fc8452', '#91cc75', '#fac858', '#ee6666'],
                },
                results: {
                    rows: months.flatMap((m, i) => [
                        row({
                            orders_created_month: [m, m],
                            orders_category: ['乳品', '乳品'],
                            orders_amount: [100 + i * 10, ''],
                        }),
                        row({
                            orders_created_month: [m, m],
                            orders_category: ['饮料', '饮料'],
                            orders_amount: [200 + i * 20, ''],
                        }),
                        row({
                            orders_created_month: [m, m],
                            orders_category: ['零食', '零食'],
                            orders_amount: [50 + i * 5, ''],
                        }),
                    ]),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 800, height: 450 },
                context: { fontFamily: 'Noto Sans CJK SC' },
            },
        ],
    },

    // 双指标 + 按值排序 + 第二轴 + 参考线 + 堆叠合计 + 翻转（degraded 标记）
    'cartesian-degraded': {
        version: 1,
        charts: [
            {
                id: 'degraded',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: {
                                xField: 'orders_created_month',
                                yField: ['orders_amount', 'orders_count'],
                                stack: 'stack',
                            },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_amount' },
                                        },
                                        type: 'bar',
                                        yAxisIndex: 0,
                                        stack: 'x',
                                        stackLabel: { show: true },
                                        seriesSortByValue: 'desc',
                                    },
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_count' },
                                        },
                                        type: 'line',
                                        yAxisIndex: 1,
                                        markLine: {
                                            data: [{ yAxis: '24', name: '目标' }],
                                        },
                                    },
                                ],
                                tooltip: `<b>\${orders_created_month}</b>`,
                                xAxis: [{ inverse: true, rotate: 30 }],
                            },
                        },
                    },
                    metricQuery: {
                        dimensions: ['orders_created_month'],
                        metrics: ['orders_amount', 'orders_count'],
                    },
                },
                results: {
                    rows: months.map((m, i) =>
                        row({
                            orders_created_month: [m, m],
                            orders_amount: [100 + i * 50, ''],
                            orders_count: [10 + i * 4, ''],
                        }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 600, height: 400 },
                context: {},
            },
        ],
    },

    // 100% 堆叠（stack100）
    'cartesian-stack100': {
        version: 1,
        charts: [
            {
                id: 'stack100',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: {
                                xField: 'orders_created_month',
                                yField: ['orders_amount', 'orders_count'],
                                stack: 'stack100',
                            },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_amount' },
                                        },
                                        type: 'bar',
                                    },
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_count' },
                                        },
                                        type: 'bar',
                                    },
                                ],
                            },
                        },
                    },
                    metricQuery: {
                        dimensions: ['orders_created_month'],
                        metrics: ['orders_amount', 'orders_count'],
                        sorts: [{ fieldId: 'orders_created_month', descending: false }],
                    },
                },
                results: {
                    rows: months.map((m, i) =>
                        row({
                            orders_created_month: [m, m],
                            orders_amount: [100 + i * 50, ''],
                            orders_count: [10 + i * 4, ''],
                        }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 500, height: 300 },
                context: { minimal: true },
            },
        ],
    },

    'pie-donut': {
        version: 1,
        charts: [
            {
                id: 'pie',
                type: 'pie',
                chart: {
                    chartConfig: {
                        type: 'pie',
                        config: {
                            metricId: 'orders_amount',
                            groupFieldIds: ['orders_category'],
                            isDonut: true,
                            valueLabel: 'outside',
                            showPercentage: true,
                            groupColorOverrides: { 饮料: '#123456' },
                            legendPosition: 'vertical',
                            legendMaxItemLength: 4,
                        },
                    },
                    metricQuery: { dimensions: ['orders_category'], metrics: ['orders_amount'] },
                },
                results: {
                    rows: [
                        row({
                            orders_category: ['乳品', '乳品'],
                            orders_amount: [100, '100.00'],
                        }),
                        row({
                            orders_category: ['饮料', '饮料'],
                            orders_amount: [300, '300.00'],
                        }),
                        row({
                            orders_category: ['非常长的分类名称用于截断', '非常长的分类名称用于截断'],
                            orders_amount: [50, '50.00'],
                        }),
                    ],
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 480, height: 320 },
                context: {},
            },
        ],
    },

    'pie-template': {
        version: 1,
        charts: [
            {
                id: 'pie-tpl',
                type: 'pie',
                chart: {
                    chartConfig: {
                        type: 'pie',
                        config: {
                            metricId: 'orders_count',
                            groupFieldIds: ['orders_created_month', 'orders_category'],
                            isDonut: false,
                            valueLabel: 'inside',
                            useCustomFormat: true,
                            valueLabelTemplate: '{name}: {percent:1}% ({rawValue:0})',
                            showLegend: false,
                            groupSortOverrides: ['2024-02-01 - 饮料'],
                        },
                    },
                    metricQuery: {
                        dimensions: ['orders_created_month', 'orders_category'],
                        metrics: ['orders_count'],
                    },
                },
                results: {
                    rows: [
                        row({
                            orders_created_month: ['2024-01-01', '2024-01-01'],
                            orders_category: ['乳品', '乳品'],
                            orders_count: [10, '10'],
                        }),
                        row({
                            orders_created_month: ['2024-02-01', '2024-02-01'],
                            orders_category: ['饮料', '饮料'],
                            orders_count: [30, '30'],
                        }),
                    ],
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },

    'funnel-row': {
        version: 1,
        charts: [
            {
                id: 'funnel',
                type: 'funnel',
                chart: {
                    chartConfig: {
                        type: 'funnel',
                        config: {
                            fieldId: 'orders_count',
                            dataInput: 'row',
                            labels: { position: 'inside', showValue: true, showPercentage: true },
                            colorOverrides: { 曝光: '#111111' },
                            showLegend: true,
                        },
                    },
                    metricQuery: { dimensions: ['stage'], metrics: ['orders_count'] },
                },
                results: {
                    rows: [
                        row({ stage: ['曝光', '曝光'], orders_count: [1000, '1,000'] }),
                        row({ stage: ['加购', '加购'], orders_count: [400, '400'] }),
                        row({ stage: ['支付', '支付'], orders_count: [120, '120'] }),
                    ],
                    fields: {
                        stage: {
                            fieldType: 'dimension',
                            type: 'string',
                            label: 'Stage',
                            tableLabel: 'Orders',
                            table: 'orders',
                            name: 'stage',
                            hidden: false,
                        },
                        orders_count: CARTESIAN_FIELDS.orders_count,
                    } as unknown as Record<string, unknown>,
                },
                size: { width: 500, height: 320 },
                context: {},
            },
        ],
    },

    'treemap-two-level': {
        version: 1,
        charts: [
            {
                id: 'treemap',
                type: 'treemap',
                chart: {
                    chartConfig: {
                        type: 'treemap',
                        config: {
                            groupFieldIds: ['region', 'city'],
                            sizeMetricId: 'orders_amount',
                            leafDepth: 2,
                        },
                    },
                    metricQuery: { dimensions: ['region', 'city'], metrics: ['orders_amount'] },
                },
                results: {
                    rows: [
                        row({ region: ['华东', '华东'], city: ['上海', '上海'], orders_amount: [120, '120'] }),
                        row({ region: ['华东', '华东'], city: ['杭州', '杭州'], orders_amount: [80, '80'] }),
                        row({ region: ['华北', '华北'], city: ['北京', '北京'], orders_amount: [200, '200'] }),
                    ],
                    fields: {
                        region: {
                            fieldType: 'dimension',
                            type: 'string',
                            label: 'Region',
                            tableLabel: 'Orders',
                            table: 'orders',
                            name: 'region',
                            hidden: false,
                        },
                        city: {
                            fieldType: 'dimension',
                            type: 'string',
                            label: 'City',
                            tableLabel: 'Orders',
                            table: 'orders',
                            name: 'city',
                            hidden: false,
                        },
                        orders_amount: CARTESIAN_FIELDS.orders_amount,
                    } as unknown as Record<string, unknown>,
                },
                size: { width: 500, height: 320 },
                context: {},
            },
        ],
    },

    'table-basic': {
        version: 1,
        charts: [
            {
                id: 'table',
                type: 'table',
                chart: {
                    chartConfig: {
                        type: 'table',
                        config: {
                            showTableNames: true,
                            showResultsTotal: true,
                            columns: {
                                orders_margin: { visible: false },
                                orders_amount: { name: '销售额' },
                            },
                            conditionalFormattings: [
                                {
                                    target: { fieldId: 'orders_amount', tableName: 'orders' },
                                    color: '#ffe3e3',
                                    colorApplyTo: 'font',
                                    rules: [{ operator: 'greaterThan', values: [1500] }],
                                },
                                {
                                    target: { fieldId: 'orders_count', tableName: 'orders' },
                                    color: { start: '#ffffff', end: '#228be6' },
                                    rule: { min: 'auto', max: 'auto' },
                                    colorApplyTo: 'background',
                                },
                            ],
                            cellAlignment: 'left',
                        },
                    },
                    tableConfig: { columnOrder: ['orders_created_month', 'orders_amount', 'orders_count', 'orders_margin'] },
                    metricQuery: {
                        dimensions: ['orders_created_month'],
                        metrics: ['orders_amount', 'orders_count', 'orders_margin'],
                    },
                },
                results: {
                    rows: months.map((m, i) =>
                        row({
                            orders_created_month: [m, m],
                            orders_amount: [1000 + i * 200, ''],
                            orders_count: [10 + i * 5, ''],
                            orders_margin: [0.1 + i * 0.05, ''],
                        }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                    totalResults: 1234,
                },
                size: { width: 640, height: 300 },
                context: { fontFamily: 'Noto Sans CJK SC', minimal: true },
            },
        ],
    },

    'big-number': {
        version: 1,
        charts: [
            {
                id: 'bignum',
                type: 'big_number',
                chart: {
                    chartConfig: {
                        type: 'big_number',
                        config: {
                            selectedField: 'orders_amount',
                            showBigNumberLabel: true,
                            label: '本月销售额',
                            showComparison: true,
                            comparisonFormat: 'percentage',
                            flipColors: false,
                            layoutDirection: 'column-reverse',
                        },
                    },
                    metricQuery: { dimensions: [], metrics: ['orders_amount'] },
                },
                results: {
                    rows: [
                        row({ orders_amount: [1234567.891, ''] }),
                        row({ orders_amount: [1000000, ''] }),
                    ],
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 400, height: 220 },
                context: { isDashboard: true, fontFamily: 'AlibabaPuHuiTi_3_55_Regular' },
            },
        ],
    },

    // 真实 REST（dashboard-chart / metric-query）返回的扁平行：Record<fieldId, raw>，没有 formatted；
    // chart 下可选对象按镜像 YAML 原样给 null
    'pie-flat-rows': {
        version: 1,
        charts: [
            {
                id: 'pie-flat',
                type: 'pie',
                chart: {
                    chartConfig: {
                        type: 'pie',
                        config: {
                            metricId: '_',
                            groupFieldIds: ['brand_name'],
                            isDonut: false,
                            valueLabel: 'outside',
                            showValue: true,
                            showPercentage: true,
                        },
                    },
                    metricQuery: { dimensions: ['brand_name'], metrics: ['_'] },
                    pivotConfig: null,
                    tableConfig: null,
                    metadata: null,
                } as unknown as ChartDefinition,
                results: {
                    rows: [
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '示例品牌A', _: 0.01 },
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '三只松鼠', _: 0.585 },
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '良品铺子', _: 0.405 },
                    ],
                    fields: FLAT_FIELDS as unknown as Record<string, unknown>,
                    totalResults: 3,
                },
                size: { width: 480, height: 320 },
                context: { fontFamily: 'Noto Sans CJK SC' },
            },
        ],
    },

    'table-flat-rows': {
        version: 1,
        charts: [
            {
                id: 'table-flat',
                type: 'table',
                chart: {
                    chartConfig: {
                        type: 'table',
                        config: { showResultsTotal: true, showTableNames: false },
                    },
                    metricQuery: { dimensions: ['month_2', 'brand_name'], metrics: ['_'] },
                    tableConfig: { columnOrder: ['month_2', 'brand_name', '_'] },
                    pivotConfig: null,
                } as unknown as ChartDefinition,
                results: {
                    rows: [
                        { month_2: '2025-08-01T00:00:00+08:00', brand_name: '示例品牌A', _: 0.012 },
                        { month_2: '2025-09-01T00:00:00+08:00', brand_name: '示例品牌A', _: 0.0115 },
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '示例品牌A', _: 0.01 },
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '三只松鼠', _: null },
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '良品铺子', _: 0.405 },
                    ],
                    fields: FLAT_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 560, height: 240 },
                context: {},
            },
        ],
    },

    'markdown-basic': {
        version: 1,
        defaults: { locale: 'zh-CN' },
        charts: [
            {
                id: 'md',
                type: 'markdown',
                markdown: [
                    '# 标题一',
                    '',
                    '第一行 **加粗** _斜体_ ~~删除~~ `code` 与 [链接](https://example.com "t")。',
                    '第二行成为 <br>。',
                    '',
                    '- 项目 A',
                    '  - 子项 *em*',
                    '- 项目 B',
                    '',
                    '1. 一',
                    '2. 二',
                    '',
                    '| 列1 | 列2 |',
                    '|:---|---:|',
                    '| a | b |',
                    '',
                    '> 引用 **粗**',
                    '',
                    '```js',
                    "const x = '<b>';",
                    '```',
                    '',
                    '<div class="raw" onclick="alert(1)">原始 <b>HTML</b><script>alert(1)</script><a href="javascript:alert(1)">x</a><img src="https://example.com/a.png" alt="图" onerror="x()"></div>',
                    '',
                    '自动链接 <https://example.com/x?a=1&b=2> 与 <mail@example.com>。',
                ].join('\n'),
                size: { width: 480, height: 600 },
                context: {},
            },
        ],
    },
    // ---------- 以下为真实数据冒烟（/tmp/smoke-anon）暴露的特性补齐后的手造 fixture ----------

    // 双轴（无手动范围）：柱全正、折线有负数 → 零轴对齐会把左轴向下扩展到 0 以下
    'cartesian-dual-axis': {
        version: 1,
        charts: [
            {
                id: 'dual-axis',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: { xField: 'orders_created_month', yField: ['orders_amount', 'orders_margin'] },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: { xRef: { field: 'orders_created_month' }, yRef: { field: 'orders_amount' } },
                                        type: 'bar',
                                        yAxisIndex: 0,
                                    },
                                    {
                                        encode: { xRef: { field: 'orders_created_month' }, yRef: { field: 'orders_margin' } },
                                        type: 'line',
                                        yAxisIndex: 1,
                                    },
                                ],
                                yAxis: [{ name: '金额' }, { name: '环比' }],
                            },
                        },
                    },
                    metricQuery: { dimensions: ['orders_created_month'], metrics: ['orders_amount', 'orders_margin'] },
                },
                results: {
                    rows: months.slice(0, 4).map((m, i) =>
                        row({
                            orders_created_month: [m, m],
                            orders_amount: [100 + i * 40, ''],
                            // 0.3, -0.2, 0.5, -0.1（有负数）
                            orders_margin: [[0.3, -0.2, 0.5, -0.1][i]!, ''],
                        }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 600, height: 360 },
                context: {},
            },
        ],
    },

    // 透视堆叠柱 + stackLabel：合计标签（透视系列按指标格式化）
    'cartesian-stack-totals': {
        version: 1,
        charts: [
            {
                id: 'stack-totals',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: {
                                xField: 'orders_created_month',
                                yField: ['orders_amount'],
                                stack: 'stack',
                            },
                            eChartsConfig: {
                                series: (['乳品', '饮料'] as const).map((category) => ({
                                    encode: {
                                        xRef: { field: 'orders_created_month' },
                                        yRef: {
                                            field: 'orders_amount',
                                            pivotValues: [{ field: 'orders_category', value: category }],
                                        },
                                    },
                                    type: 'bar',
                                    stackLabel: { show: true },
                                })),
                            },
                        },
                    },
                    pivotConfig: { columns: ['orders_category'] },
                    metricQuery: {
                        dimensions: ['orders_created_month', 'orders_category'],
                        metrics: ['orders_amount'],
                        sorts: [{ fieldId: 'orders_created_month', descending: false }],
                    },
                },
                results: {
                    rows: months.slice(0, 3).flatMap((m, i) => [
                        row({ orders_created_month: [m, m], orders_category: ['乳品', '乳品'], orders_amount: [100.5 + i * 10, ''] }),
                        row({ orders_created_month: [m, m], orders_category: ['饮料', '饮料'], orders_amount: [200.25 + i * 20, ''] }),
                    ]),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 560, height: 320 },
                context: {},
            },
        ],
    },

    // layout 缺 xField：按前端兜底顺序改用 metricQuery.dimensions[0]
    'cartesian-xfield-fallback': {
        version: 1,
        charts: [
            {
                id: 'xfield-fallback',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: { yField: ['orders_amount'] },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: { xRef: { field: 'orders_created_month' }, yRef: { field: 'orders_amount' } },
                                        type: 'bar',
                                    },
                                ],
                            },
                        },
                    },
                    metricQuery: {
                        dimensions: ['orders_created_month'],
                        metrics: ['orders_amount'],
                        sorts: [{ fieldId: 'orders_created_month', descending: false }],
                    },
                },
                results: {
                    rows: months.slice(0, 3).map((m, i) =>
                        row({ orders_created_month: [m, m], orders_amount: [10 + i, ''] }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 480, height: 280 },
                context: {},
            },
        ],
    },

    // 翻转坐标轴（非透视）：类目在左轴、两个指标横向堆叠
    'cartesian-flip-axes': {
        version: 1,
        charts: [
            {
                id: 'flip',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: {
                                xField: 'orders_category',
                                yField: ['orders_amount', 'orders_count'],
                                flipAxes: true,
                                stack: 'stack',
                                showGridY: true,
                            },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: { xRef: { field: 'orders_category' }, yRef: { field: 'orders_amount' } },
                                        type: 'bar',
                                    },
                                    {
                                        encode: { xRef: { field: 'orders_category' }, yRef: { field: 'orders_count' } },
                                        type: 'bar',
                                    },
                                ],
                                xAxis: [{ name: '指标' }],
                                legend: { show: true },
                            },
                        },
                    },
                    metricQuery: {
                        dimensions: ['orders_category'],
                        metrics: ['orders_amount', 'orders_count'],
                        sorts: [{ fieldId: 'orders_category', descending: false }],
                    },
                },
                results: {
                    rows: (['乳品', '饮料', '零食'] as const).map((category, i) =>
                        row({
                            orders_category: [category, category],
                            orders_amount: [1000 + i * 300, ''],
                            orders_count: [10 + i * 4, ''],
                        }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 560, height: 320 },
                context: {},
            },
        ],
    },

    // 透视表 + 行 / 列总计 + 条件格式（compareTarget 匹配列维度值）
    'table-pivot-totals': {
        version: 1,
        charts: [
            {
                id: 'pivot-totals',
                type: 'table',
                chart: {
                    chartConfig: {
                        type: 'table',
                        config: {
                            showTableNames: false,
                            showColumnCalculation: true,
                            showRowCalculation: true,
                            showResultsTotal: true,
                            conditionalFormattings: [
                                {
                                    target: { fieldId: 'orders_amount', tableName: 'orders' },
                                    color: '#ffe3e3',
                                    colorApplyTo: 'font',
                                    rules: [
                                        { operator: 'greaterThan', values: [150] },
                                        { operator: 'equals', values: ['饮料'], compareTarget: { fieldId: 'orders_category' } },
                                    ],
                                },
                            ],
                        },
                    },
                    pivotConfig: { columns: ['orders_created_month'] },
                    tableConfig: { columnOrder: ['orders_category', 'orders_created_month', 'orders_amount'] },
                    metricQuery: {
                        dimensions: ['orders_category', 'orders_created_month'],
                        metrics: ['orders_amount'],
                    },
                },
                results: {
                    rows: months.slice(0, 3).flatMap((m, i) => [
                        row({ orders_category: ['乳品', '乳品'], orders_created_month: [m, m], orders_amount: [100 + i, ''] }),
                        row({ orders_category: ['饮料', '饮料'], orders_created_month: [m, m], orders_amount: [200 + i, ''] }),
                        // 同一 (行, 列) 多行：取最后一行（前端合并口径），不是求和
                        row({ orders_category: ['饮料', '饮料'], orders_created_month: [m, m], orders_amount: [250 + i, ''] }),
                        row({ orders_category: ['零食', '零食'], orders_created_month: [m, m], orders_amount: [null, '∅'] }),
                    ]),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 720, height: 300 },
                context: {},
            },
        ],
    },

    // 透视表 metricsAsRows：指标放到行上（label 列），列 = 透视维度值
    'table-pivot-metrics-as-rows': {
        version: 1,
        charts: [
            {
                id: 'pivot-metrics-as-rows',
                type: 'table',
                chart: {
                    chartConfig: {
                        type: 'table',
                        config: { showTableNames: true, metricsAsRows: true },
                    },
                    pivotConfig: { columns: ['orders_category'] },
                    metricQuery: {
                        dimensions: ['orders_category'],
                        metrics: ['orders_amount', 'orders_count'],
                    },
                },
                results: {
                    rows: [
                        row({ orders_category: ['乳品', '乳品'], orders_amount: [100, ''], orders_count: [1, ''] }),
                        row({ orders_category: ['饮料', '饮料'], orders_amount: [300, ''], orders_count: [null, '∅'] }),
                    ],
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 640, height: 260 },
                context: {},
            },
        ],
    },

    // 列合计（手造，行数完整）：只对指标字段求和，表计算 / 维度不出合计
    'table-totals-basic': {
        version: 1,
        charts: [
            {
                id: 'totals',
                type: 'table',
                chart: {
                    chartConfig: {
                        type: 'table',
                        config: { showColumnCalculation: true, showTableNames: false },
                    },
                    metricQuery: { dimensions: ['orders_created_month'], metrics: ['orders_amount', 'orders_count'] },
                },
                results: {
                    rows: months.slice(0, 3).map((m, i) =>
                        row({
                            orders_created_month: [m, m],
                            orders_amount: [1000.5 + i, ''],
                            orders_count: [null, '∅'],
                        }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 560, height: 240 },
                context: {},
            },
        ],
    },

    // custom（Vega-Lite）：预处理后输出归一化 spec（kind vega-spec），见 test/vega.test.ts 的逐条断言
    'custom-single-view': customRequest('single', SPEC_SINGLE_VIEW),
    'custom-composite': customRequest('composite', SPEC_COMPOSITE),
    'custom-facet': customRequest('facet', SPEC_FACET, { size: { width: 720, height: 460 } }),
    'custom-nested-values': customRequest('nested', SPEC_NESTED),
    'custom-external-url': customRequest('external', SPEC_EXTERNAL),
    'custom-rewrite': customRequest('rewrite', SPEC_REWRITE),

    // 真实 fixture（匿名化）
    ...REAL_FIXTURES,
};

/** 期望出错的输入（不进 golden） */
export const ERROR_FIXTURES: Record<string, RenderRequest> = {
    'cartesian-empty': {
        version: 1,
        charts: [
            {
                id: 'empty',
                type: 'cartesian',
                chart: cartesianBase as never,
                results: {
                    rows: months.map((m) =>
                        row({ orders_created_month: [m, m], orders_amount: [null, '∅'] }),
                    ),
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },
    'cartesian-no-rows': {
        version: 1,
        charts: [
            {
                id: 'norows',
                type: 'cartesian',
                chart: cartesianBase as never,
                results: { rows: [] },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },
    'cartesian-unknown-type': {
        version: 1,
        charts: [
            {
                id: 'unknown',
                type: 'cartesian',
                chart: {
                    ...(cartesianBase as object),
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: { xField: 'orders_created_month', yField: ['orders_amount'] },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_amount' },
                                        },
                                        type: 'candlestick',
                                    },
                                ],
                            },
                        },
                    },
                } as never,
                results: {
                    rows: [row({ orders_created_month: ['2024-01-01', '2024-01-01'], orders_amount: [1, '1'] })],
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },
    'pie-missing-metric': {
        version: 1,
        charts: [
            {
                id: 'pie-missing',
                type: 'pie',
                chart: {
                    chartConfig: {
                        type: 'pie',
                        config: { metricId: 'nope', groupFieldIds: ['orders_category'] },
                    },
                    metricQuery: { dimensions: ['orders_category'], metrics: ['orders_amount'] },
                },
                results: {
                    rows: [row({ orders_category: ['a', 'a'], orders_amount: [1, '1'] })],
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },

    // ---------- 结果分类 ----------

    // x / y 字段都不在 rows 里：xField 按前端兜底换成月份，yField 缺失 → EMPTY_RENDER 并列出缺的字段
    'cartesian-missing-fields': {
        version: 1,
        charts: [
            {
                id: 'missing',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: { xField: 'nope_x', yField: ['nope_y'] },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: { xRef: { field: 'orders_created_month' }, yRef: { field: 'nope_y' } },
                                        type: 'bar',
                                    },
                                ],
                            },
                        },
                    },
                    metricQuery: {
                        dimensions: ['orders_created_month'],
                        metrics: ['orders_amount'],
                    },
                },
                results: {
                    rows: [row({ orders_created_month: ['2024-01-01', '2024-01-01'], orders_amount: [1, ''] })],
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },

    // 透视值在 rows 里没有匹配行 → EMPTY_RENDER（原因：透视值没有匹配行）
    'cartesian-pivot-unmatched': {
        version: 1,
        charts: [
            {
                id: 'pivot-unmatched',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: { xField: 'orders_created_month', yField: ['orders_amount'] },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_amount', pivotValues: [{ field: 'orders_category', value: '不存在的类目' }] },
                                        },
                                        type: 'bar',
                                    },
                                    {
                                        encode: {
                                            xRef: { field: 'orders_created_month' },
                                            yRef: { field: 'orders_amount', pivotValues: [{ field: 'orders_category', value: '也没这个' }] },
                                        },
                                        type: 'bar',
                                    },
                                ],
                            },
                        },
                    },
                    pivotConfig: { columns: ['orders_category'] },
                    metricQuery: { dimensions: ['orders_created_month', 'orders_category'], metrics: ['orders_amount'] },
                },
                results: {
                    rows: [row({ orders_created_month: ['2024-01-01', '2024-01-01'], orders_category: ['乳品', '乳品'], orders_amount: [1, ''] })],
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },

    // 自定义范围（数值 X 轴上的字符串 min）过滤后为 0 行 → NO_DATA
    // （前端的 hasCustomRange 只认 axes.xAxis[0].min 为字符串，而 min / max 只在 value 轴上给出）
    'cartesian-filtered-empty': {
        version: 1,
        charts: [
            {
                id: 'filtered',
                type: 'cartesian',
                chart: {
                    chartConfig: {
                        type: 'cartesian',
                        config: {
                            layout: { xField: 'orders_size', yField: ['orders_amount'] },
                            eChartsConfig: {
                                series: [
                                    {
                                        encode: { xRef: { field: 'orders_size' }, yRef: { field: 'orders_amount' } },
                                        type: 'line',
                                    },
                                ],
                                xAxis: [{ min: '2025' }],
                            },
                        },
                    },
                    metricQuery: { dimensions: ['orders_size'], metrics: ['orders_amount'] },
                },
                results: {
                    rows: months.map((m, i) => row({ orders_size: [2020 + i, `${2020 + i}`], orders_amount: [1, ''] })),
                    fields: {
                        ...CARTESIAN_FIELDS,
                        orders_size: {
                            fieldType: 'dimension',
                            type: 'number',
                            name: 'size',
                            table: 'orders',
                            tableLabel: 'Orders',
                            label: 'Size',
                            hidden: false,
                        },
                    } as unknown as Record<string, unknown>,
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },

    // pie：指标全是 null → EMPTY_RENDER（原因：值全是 null）
    'pie-all-null': {
        version: 1,
        charts: [
            {
                id: 'pie-null',
                type: 'pie',
                chart: {
                    chartConfig: {
                        type: 'pie',
                        config: { metricId: 'orders_amount', groupFieldIds: ['orders_category'] },
                    },
                    metricQuery: { dimensions: ['orders_category'], metrics: ['orders_amount'] },
                },
                results: {
                    rows: [
                        row({ orders_category: ['乳品', '乳品'], orders_amount: [null, '∅'] }),
                        row({ orders_category: ['饮料', '饮料'], orders_amount: [null, '∅'] }),
                    ],
                    fields: CARTESIAN_FIELDS as unknown as Record<string, unknown>,
                },
                size: { width: 400, height: 300 },
                context: {},
            },
        ],
    },

    // custom：结果为空 → NO_DATA（与其它类型统一）
    'custom-empty-rows': customRequest('empty', SPEC_SINGLE_VIEW, {
        results: { rows: [], fields: CUSTOM_FIELDS as unknown as Record<string, unknown>, totalResults: 0 },
    }),
    // custom：spec 是非法 JSON 字符串 → INVALID_CHART
    'custom-invalid-json': customRequest('bad-json', '{"mark": '),
    // custom：spec 是合法 JSON 但不是对象 → INVALID_CHART
    'custom-spec-not-object': customRequest('not-object', '[1, 2]'),
    // custom：$schema 是 Vega（非 Vega-Lite）→ INVALID_CHART
    'custom-not-vega-lite': customRequest('vega', { $schema: 'https://vega.github.io/schema/vega/v5.json', marks: [] }),
    // custom：没有 spec → INVALID_CHART
    'custom-missing-spec': customRequest('missing', undefined),

    // 真实 fixture（匿名化）
    ...REAL_ERROR_FIXTURES,
};
