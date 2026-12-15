/**
 * treemap chartConfig → ECharts option（基础版，工作区 0 张，按调研结论 §1 的要点映射）。
 * 对应前端 fe/hooks/useTreemapChartConfig.ts（树形数据 / 默认色）+
 * fe/hooks/echarts/useEchartsTreemapConfig.ts（系列 / levels / visualDimension）。
 * 父节点取值用子节点求和近似（前端走后端 calculate-subtotal），多层分组时标 degraded。
 */
import {
    formatItemValue,
    getItemLabelWithoutTableName,
    isNumericItem,
    type ItemsMap,
    type Item,
    type ResultRow,
    type TreemapChart,
} from '../common';
import { buildItemsMap, readMetricQuery } from './format';
import { resolvePalette } from './colors';
import { ChartBuildError } from './series';
import type { ChartDefinition, Results, Context } from '../contract';
import type { OptionBuildOptions, OptionBuildResult } from './cartesian';

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

const FINITE = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

// ---------------------------------------------------------------------------
// treemap
// ---------------------------------------------------------------------------

type MutableTreemapNode = {
    name: string;
    value: number[];
    children: Record<string, MutableTreemapNode>;
};

type TreemapNode = {
    name: string;
    value: number[];
    children?: TreemapNode[];
};

const MANTINE_GRAY = [
    '#f8f9fa',
    '#f1f3f5',
    '#e9ecef',
    '#dee2e6',
    '#ced4da',
    '#adb5bd',
    '#868e96',
    '#495057',
    '#343a40',
    '#212529',
];

export const buildTreemapOption = (
    {
        chart,
        results,
        context,
        fontFamily,
    }: {
        chart: ChartDefinition;
        results: Results;
        context: Required<Context>;
        fontFamily: string;
    },
    // treemap 的 tooltip 已与前端对齐（见 series 级 formatter），交互路径不需要额外处理
    options: OptionBuildOptions = {},
): OptionBuildResult => {
    // 保持与其它构建器一致的 (entry, {interactive}) 调用形状；treemap 无需分支
    void options;
    const warnings: string[] = [];
    const degraded: string[] = [];

    const chartConfig = asObject(chart.chartConfig);
    if (chartConfig.type !== 'treemap') {
        throw new ChartBuildError(
            'INVALID_CHART',
            `chartConfig.type 应为 treemap，实际为 ${String(chartConfig.type)}`,
        );
    }
    const config = asObject(chartConfig.config) as TreemapChart;
    const rows = results.rows as ResultRow[];
    if (rows.length === 0) {
        throw new ChartBuildError('NO_DATA', '结果为空：results.rows 为 0 行');
    }
    const metricQueryRaw = results.metricQuery ?? chart.metricQuery;
    const metricQuery = readMetricQuery(metricQueryRaw);
    const itemsMap: ItemsMap = buildItemsMap(results.fields, metricQueryRaw);

    const numericMetricIds = [
        ...metricQuery.metrics,
        ...metricQuery.tableCalculations.map((tc) => tc.name),
    ].filter((id) => isNumericItem(itemsMap[id]) || itemsMap[id] === undefined);

    const sizeMetricId =
        config.sizeMetricId && rows.some((row) => row[config.sizeMetricId!] !== undefined)
            ? config.sizeMetricId
            : numericMetricIds.find((id) => rows.some((row) => row[id] !== undefined));
    if (!sizeMetricId) {
        throw new ChartBuildError(
            'INVALID_CHART',
            'treemap 需要 sizeMetricId（或 metricQuery.metrics 里存在结果中的数值指标）',
        );
    }
    const colorMetricId =
        config.colorMetricId && rows.some((row) => row[config.colorMetricId!] !== undefined)
            ? config.colorMetricId
            : undefined;

    const groupFieldIds = (config.groupFieldIds?.length
        ? config.groupFieldIds
        : metricQuery.dimensions
    ).filter((id) => rows.some((row) => row[id] !== undefined));
    if (groupFieldIds.length === 0) {
        throw new ChartBuildError(
            'INVALID_CHART',
            'treemap 需要 groupFieldIds（或 metricQuery.dimensions 里存在结果中的维度）',
        );
    }

    const getEmptyNode = (name: string): MutableTreemapNode => ({
        name,
        value: [0, 0],
        children: {},
    });
    const root = rows.reduce<MutableTreemapNode>((acc, row) => {
        let parent = acc;
        const sizeValue = Number(row[sizeMetricId]?.value.raw ?? 0);
        const colorValue = colorMetricId
            ? Number(row[colorMetricId]?.value.raw ?? 0)
            : 0;
        groupFieldIds.forEach((fieldId, i) => {
            const raw = String(row[fieldId]?.value.raw);
            const formatted = String(row[fieldId]?.value.formatted);
            if (!parent.children[raw]) {
                parent.children[raw] = getEmptyNode(formatted);
            }
            if (i === groupFieldIds.length - 1) {
                parent.children[raw]!.value = [
                    Number.isFinite(sizeValue) ? sizeValue : 0,
                    Number.isFinite(colorValue) ? colorValue : 0,
                ];
            }
            parent = parent.children[raw]!;
        });
        return acc;
    }, getEmptyNode('root'));

    // 父节点取值 = 子节点求和（前端用后端 calculate-subtotal 的聚合值）
    const convertToArray = (node: MutableTreemapNode): TreemapNode[] => {
        const children = Object.values(node.children).flatMap(convertToArray);
        const value: number[] =
            children.length > 0
                ? children.reduce(
                      ([s, c], child) => [
                          s + (child.value[0] ?? 0),
                          c + (child.value[1] ?? 0),
                      ],
                      [0, 0],
                  )
                : node.value;
        return [
            {
                name: node.name,
                value,
                children: children.length > 0 ? children : undefined,
            },
        ];
    };
    const data = Object.values(root.children).flatMap(convertToArray);
    if (groupFieldIds.length > 1) {
        degraded.push('treemapSubtotals');
    }

    const colorPalette = resolvePalette(chart.colorPalette);
    const startColor = config.startColor ?? '#91cc75';
    const endColor = config.endColor ?? '#ee6666';
    const customColors =
        startColor && endColor ? [startColor, endColor] : undefined;
    const byIndex = colorMetricId === undefined;

    const levels = groupFieldIds.slice(0, -1).map((_, index) => ({
        itemStyle: {
            borderColor: MANTINE_GRAY[index % MANTINE_GRAY.length],
            borderRadius: 4,
        },
    }));

    let visualMin: number | undefined;
    let visualMax: number | undefined;
    if (
        typeof config.startColorThreshold === 'number' &&
        Number.isFinite(config.startColorThreshold) &&
        typeof config.endColorThreshold === 'number' &&
        Number.isFinite(config.endColorThreshold)
    ) {
        visualMin = config.startColorThreshold;
        visualMax = config.endColorThreshold;
    }

    const getMetricDisplayName = (metricId: string) => {
        const item: Item | undefined = itemsMap[metricId];
        return item ? getItemLabelWithoutTableName(item) : metricId;
    };

    const treemapSeries = {
        name: 'All',
        type: 'treemap',
        visibleMin: config.visibleMin ?? 100,
        leafDepth: config.leafDepth ? config.leafDepth : undefined,
        visualDimension: 1,
        visualMin,
        visualMax,
        itemStyle: { gapWidth: 4 },
        upperLabel: { show: true, height: 30, padding: 8 },
        label: { show: true, formatter: '{b}' },
        tooltip: {
            formatter: (info: { name?: string; value?: unknown }) => {
                const { name, value } = info;
                if (!value || !Array.isArray(value) || !sizeMetricId) {
                    return name ?? '';
                }
                const sizeDisplay = formatItemValue(
                    itemsMap[sizeMetricId],
                    value[0],
                );
                const colorDisplay =
                    colorMetricId && value.length > 1 && value[1] !== undefined
                        ? `<div><b>${getMetricDisplayName(
                              colorMetricId,
                          )}: </b>${formatItemValue(
                              itemsMap[colorMetricId],
                              value[1],
                          )}</div>`
                        : '';
                return `<div style="font-size: 16px; font-weight: bold;">${
                    name ?? ''
                }</div><div><b>${getMetricDisplayName(
                    sizeMetricId,
                )}: </b>${sizeDisplay}</div>${colorDisplay}`;
            },
        },
        color: byIndex ? colorPalette : customColors,
        colorMappingBy: byIndex ? 'index' : 'value',
        levels: [
            {
                upperLabel: { show: false },
                color: byIndex ? colorPalette : customColors,
                colorMappingBy: byIndex ? 'index' : 'value',
            },
            ...levels,
        ],
        data,
    };

    const option: Record<string, unknown> = {
        textStyle: fontFamily ? { fontFamily } : {},
        tooltip: { trigger: 'item' },
        series: [treemapSeries],
        animation: false,
    };
    if (context.minimal) option.backgroundColor = 'transparent';

    const countValid = (nodes: TreemapNode[]): number =>
        nodes.reduce(
            (acc, node) =>
                acc +
                (FINITE(node.value[0]) && node.value[0] > 0 ? 1 : 0) +
                (node.children ? countValid(node.children) : 0),
            0,
        );
    const expectedPoints = countValid(data);

    return { option, expectedPoints, degraded, warnings };
};
