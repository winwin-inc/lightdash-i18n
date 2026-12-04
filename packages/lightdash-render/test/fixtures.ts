/**
 * Golden / 行为测试用的输入数据。每个 fixture 是一份完整的 RenderRequest（单 chart），
 * test/golden.test.ts 会把输入落成 test/golden/<name>.input.json，输出与 test/golden/<name>.expected.*
 * 逐字节比对。
 */
import type { RenderRequest, ChartDefinition } from '../src/contract';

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
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '李子柒', _: 0.01 },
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
                        { month_2: '2025-08-01T00:00:00+08:00', brand_name: '李子柒', _: 0.012 },
                        { month_2: '2025-09-01T00:00:00+08:00', brand_name: '李子柒', _: 0.0115 },
                        { month_2: '2025-10-01T00:00:00+08:00', brand_name: '李子柒', _: 0.01 },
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
};
