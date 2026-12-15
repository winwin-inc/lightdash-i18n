/**
 * funnel chartConfig → ECharts option（基础版，工作区 0 张，按调研结论 §1 的要点映射）。
 * 对应前端 fe/hooks/useFunnelChartConfig.ts（数据 / 默认色）+
 * fe/hooks/echarts/useEchartsFunnelConfig.ts（系列 / 标签 / 图例）。
 */
import {
    formatItemValue,
    FunnelChartDataInput,
    FunnelChartLabelPosition,
    FunnelChartLegendPosition,
    type ItemsMap,
    type Item,
    type ResultRow,
    type FunnelChart,
} from '../common';
import { buildItemsMap, readMetricQuery } from './format';
import { resolvePalette } from './colors';
import { ChartBuildError } from './series';
import { escapeHtml } from '../utils/html';
import type { ChartDefinition, Results, Context } from '../contract';
import type { OptionBuildOptions, OptionBuildResult } from './cartesian';

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

/** lodash `round(v, 2)` 的等价：按精度四舍五入（避免 toFixed 的二进制误差） */
const round = (value: number, precision: number): number => {
    const factor = 10 ** precision;
    return Math.round((value + Number.EPSILON) * factor) / factor;
};

// ---------------------------------------------------------------------------
// funnel
// ---------------------------------------------------------------------------

export const buildFunnelOption = (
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
    { interactive = false }: OptionBuildOptions = {},
): OptionBuildResult => {
    const warnings: string[] = [];
    const degraded: string[] = [];

    const chartConfig = asObject(chart.chartConfig);
    if (chartConfig.type !== 'funnel') {
        throw new ChartBuildError(
            'INVALID_CHART',
            `chartConfig.type 应为 funnel，实际为 ${String(chartConfig.type)}`,
        );
    }
    const config = asObject(chartConfig.config) as FunnelChart;
    const rows = results.rows as ResultRow[];
    if (rows.length === 0) {
        throw new ChartBuildError('NO_DATA', '结果为空：results.rows 为 0 行');
    }
    const metricQueryRaw = results.metricQuery ?? chart.metricQuery;
    const metricQuery = readMetricQuery(metricQueryRaw);
    const itemsMap: ItemsMap = buildItemsMap(results.fields, metricQueryRaw);

    const numericFieldIds = metricQuery.metrics
        .concat(metricQuery.tableCalculations.map((tc) => tc.name))
        .filter((id) => rows.some((row) => row[id] !== undefined));

    const fieldId =
        config.fieldId && rows.some((row) => row[config.fieldId!] !== undefined)
            ? config.fieldId
            : numericFieldIds[0];
    if (!fieldId) {
        throw new ChartBuildError(
            'INVALID_CHART',
            'funnel 需要 fieldId（或 metricQuery.metrics 里存在结果中的数值指标）',
        );
    }
    const selectedField: Item | undefined = itemsMap[fieldId];
    if (!selectedField) {
        warnings.push(`字段 ${fieldId} 不在 results.fields 中，按默认数字格式化`);
    }

    const dataInput = config.dataInput ?? FunnelChartDataInput.ROW;
    type Stage = { name: string; value: number; raw: unknown };
    let stages: Stage[];
    let maxValue = 0;
    if (dataInput === FunnelChartDataInput.COLUMN) {
        // 每个数值指标列是一个阶段（取第一行）
        stages = numericFieldIds.map((id) => {
            const cell = rows[0]?.[id];
            const value = Number(cell?.value.raw);
            maxValue = Math.max(maxValue, value);
            return { name: id, value, raw: cell?.value.raw };
        });
    } else {
        // 每行是一个阶段，名称取第一列的格式化值
        stages = rows.map((row) => {
            const firstKey = Object.keys(row)[0];
            const cell = row[fieldId];
            const value = Number(cell?.value.raw);
            maxValue = Math.max(maxValue, value);
            return {
                name: firstKey ? (row[firstKey]?.value.formatted ?? '') : '',
                value,
                raw: cell?.value.raw,
            };
        });
    }

    const colorPalette = resolvePalette(chart.colorPalette);
    const colorDefaults: Record<string, string> = {};
    stages.forEach((stage, index) => {
        colorDefaults[stage.name] =
            colorPalette[index % colorPalette.length] ?? '#868e96';
    });

    const labels: NonNullable<FunnelChart['labels']> = config.labels ?? {
        position: FunnelChartLabelPosition.INSIDE,
        showValue: true,
        showPercentage: false,
    };
    const showLabels = labels.position !== FunnelChartLabelPosition.HIDDEN;
    const labelPosition: NonNullable<FunnelChart['labels']>['position'] =
        labels.position && labels.position !== FunnelChartLabelPosition.HIDDEN
            ? labels.position
            : FunnelChartLabelPosition.INSIDE;
    const showLegend = config.showLegend ?? true;
    const legendPosition =
        config.legendPosition ?? FunnelChartLegendPosition.HORIZONTAL;

    const formatStage = (value: unknown) => {
        const formattedValue = selectedField
            ? formatItemValue(selectedField, value)
            : String(value ?? '');
        const percentOfMax = round((Number(value) / maxValue) * 100, 2);
        return { formattedValue, percentOfMax };
    };

    const funnelSeries = {
        type: 'funnel',
        data: stages.map((stage) => ({
            name: config.labelOverrides?.[stage.name] ?? stage.name,
            value: stage.value,
            itemStyle: {
                color:
                    config.colorOverrides?.[stage.name] ??
                    colorDefaults[stage.name],
            },
        })),
        color: colorPalette,
        // 浏览器交互才补 tooltip formatter（fe/hooks/echarts/useEchartsFunnelConfig.ts:97-109）；
        // 静态路径不加该键（option 级 tooltip 保持现状，逐字节不变）
        ...(interactive
            ? {
                  tooltip: {
                      trigger: 'item',
                      formatter: (params: {
                          marker?: string;
                          name?: string;
                          value?: unknown;
                      }) => {
                          const { marker, name = '', value } = params;
                          const { formattedValue, percentOfMax } =
                              formatStage(value);
                          // name 来自 group 值 / labelOverrides（项目 YAML 可控）：进 innerHTML 前转义
                          // （marker 是 ECharts 的 span markup，保持原样）
                          return `${marker ?? ''}<b>${escapeHtml(
                              name,
                          )}</b><br /> Value: ${escapeHtml(
                              formattedValue,
                          )} <br/> Percent: ${percentOfMax}%`;
                      },
                  },
              }
            : {}),
        top:
            legendPosition === FunnelChartLegendPosition.HORIZONTAL && showLegend
                ? 50
                : 20,
        label: {
            show: showLabels,
            position: labelPosition,
            color: labelPosition !== FunnelChartLabelPosition.INSIDE ? 'black' : undefined,
            formatter: (params: { name?: string; value?: unknown }) => {
                const { formattedValue, percentOfMax } = formatStage(params.value);
                const percentString = labels.showPercentage ? `${percentOfMax}%` : '';
                const valueString = labels.showValue ? formattedValue : '';
                const numbersString = `${
                    valueString || percentString ? ':' : ''
                } ${[percentString, valueString].filter(Boolean).join(' - ')}`;
                return `${params.name ?? ''}${numbersString}`;
            },
        },
        emphasis: { label: { fontSize: 18 } },
    };

    const option: Record<string, unknown> = {
        textStyle: fontFamily ? { fontFamily } : {},
        tooltip: { trigger: 'item' },
        series: [funnelSeries],
        animation: false,
        legend: {
            show: showLegend,
            orient: legendPosition,
            type: 'scroll',
            ...(legendPosition === FunnelChartLegendPosition.VERTICAL
                ? { left: 'left', top: 'middle', align: 'left' }
                : { left: 'center', top: 'top', align: 'auto' }),
        },
    };
    if (context.minimal) option.backgroundColor = 'transparent';

    const expectedPoints = stages.filter((stage) => stage.value > 0).length;
    return { option, expectedPoints, degraded, warnings };
};
