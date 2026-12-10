/**
 * pie chartConfig → ECharts option。对应前端：
 *   - fe/hooks/usePieChartConfig.ts：按 groupFieldIds 聚合求和、按值降序、groupSortOverrides、默认值
 *   - fe/hooks/echarts/useEchartsPieConfig.ts：radius / center / 标签 / 图例
 *   - fe/hooks/echarts/pieLabelFormatters.ts：标签模板 {name} {value} {rawValue} {percent}
 *   - 颜色：VisualizationProvider.tsx getGroupColor / getGroupColors（非哈希路径）
 */
import {
    formatItemValue,
    isHexCodeColor,
    PieChartLegendLabelMaxLengthDefault,
    PieChartTooltipLabelMaxLength,
    type ItemsMap,
    type Item,
    type ResultRow,
    type PieChart,
} from '../common';
import { buildItemsMap, readMetricQuery, describeItemType } from './format';
import { resolvePalette, createKeyColorAssigner } from './colors';
import { ChartBuildError } from './series';
import { escapeHtml } from '../utils/html';
import type { ChartDefinition, Results, Context } from '../contract';
import type { OptionBuildOptions, OptionBuildResult } from './cartesian';

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

type PieValueOptions = {
    valueLabel?: 'hidden' | 'inside' | 'outside';
    showValue?: boolean;
    showPercentage?: boolean;
    useCustomFormat?: boolean;
    labelTemplate?: string;
};

type PieSlice = {
    name: string;
    value: number;
    formatted: string;
    raw: number;
};

const DEFAULT_DECIMALS = 2;

const clampDecimals = (decimals: number) =>
    Math.max(0, Math.min(20, Math.floor(decimals)));

/** `formatPercentForLabel` */
export const formatPercentForLabel = (
    percent: number,
    decimals: number = DEFAULT_DECIMALS,
): string => {
    if (!Number.isFinite(percent)) return '0';
    return Number(percent).toFixed(clampDecimals(decimals));
};

/** `formatRawValueForLabel` */
export const formatRawValueForLabel = (
    raw: unknown,
    decimals: number = DEFAULT_DECIMALS,
): string => {
    const n = typeof raw === 'number' && !Number.isNaN(raw) ? raw : Number(raw);
    if (!Number.isFinite(n)) return String(raw ?? '');
    return Number(n).toFixed(clampDecimals(decimals));
};

/** `formatValueForLabel`：{value} 优先用格式化串；纯数字串易丢尾零时按 raw 定小数位 */
export const formatValueForLabel = (
    formatted: string,
    raw: unknown,
    decimals: number = DEFAULT_DECIMALS,
): string => {
    const rawNum =
        typeof raw === 'number' && !Number.isNaN(raw) ? raw : Number(raw);
    const hasValidRaw = Number.isFinite(rawNum);
    if (
        hasValidRaw &&
        (formatted === '' ||
            formatted === '0' ||
            String(Number(formatted)) === formatted)
    ) {
        return Number(rawNum).toFixed(clampDecimals(decimals));
    }
    return formatted || (hasValidRaw ? Number(rawNum).toFixed(decimals) : '');
};

const PLACEHOLDER_REGEX = /\{(\w+)(?::(\d+))?\}/g;

/** `applyPieLabelTemplate` */
export const applyPieLabelTemplate = (
    template: string,
    ctx: { name: string; percentValue: number; formattedValue: string; rawValue: unknown },
    defaultDecimals: number = DEFAULT_DECIMALS,
): string =>
    template.replace(
        PLACEHOLDER_REGEX,
        (_, key: string, decimalsStr: string | undefined) => {
            const decimals =
                decimalsStr !== undefined
                    ? clampDecimals(Number(decimalsStr) || 0)
                    : defaultDecimals;
            switch (key) {
                case 'name':
                    return ctx.name ?? '';
                case 'percent':
                    return formatPercentForLabel(ctx.percentValue, decimals);
                case 'value':
                    return formatValueForLabel(
                        ctx.formattedValue,
                        ctx.rawValue,
                        decimals,
                    );
                case 'rawValue':
                    return formatRawValueForLabel(ctx.rawValue, decimals);
                default:
                    return `{${key}${decimalsStr !== undefined ? `:${decimalsStr}` : ''}}`;
            }
        },
    );

/** `formatPieSliceLabel`（不含移动端换行） */
export const formatPieSliceLabel = ({
    name,
    percentValue,
    formattedValue,
    rawValue,
    valueLabel,
    showValue,
    showPercentage,
    useCustomFormat,
    labelTemplate,
}: {
    name: string;
    percentValue: number;
    formattedValue: string;
    rawValue: unknown;
    valueLabel: 'hidden' | 'inside' | 'outside';
    showValue: boolean;
    showPercentage: boolean;
    useCustomFormat: boolean;
    labelTemplate?: string;
}): string => {
    if (valueLabel === 'hidden') return '';
    if (useCustomFormat && labelTemplate && labelTemplate.trim() !== '') {
        const formattedLabel = applyPieLabelTemplate(
            labelTemplate,
            { name, percentValue, formattedValue, rawValue },
            2,
        ).trim();
        if (formattedLabel.length > 0) return formattedLabel;
    }
    const percentFormatted = formatPercentForLabel(percentValue, 2);
    if (showValue && showPercentage) return `${percentFormatted}% - ${formattedValue}`;
    if (showValue) return formattedValue;
    if (showPercentage) return `${percentFormatted}%`;
    return name;
};

export const buildPieOption = (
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
    if (chartConfig.type !== 'pie') {
        throw new ChartBuildError(
            'INVALID_CHART',
            `chartConfig.type 应为 pie，实际为 ${String(chartConfig.type)}`,
        );
    }
    const config = asObject(chartConfig.config) as PieChart & PieValueOptions;
    const rows = results.rows as ResultRow[];
    const metricQueryRaw = results.metricQuery ?? chart.metricQuery;
    const metricQuery = readMetricQuery(metricQueryRaw);
    const itemsMap: ItemsMap = buildItemsMap(results.fields, metricQueryRaw);

    const metricId =
        config.metricId ??
        metricQuery.metrics.find((id) => rows.some((row) => row[id] !== undefined));
    if (!metricId) {
        throw new ChartBuildError(
            'INVALID_CHART',
            'pie 需要 metricId（或 metricQuery.metrics 里存在结果中的指标）',
        );
    }
    if (!rows.some((row) => row[metricId] !== undefined)) {
        throw new ChartBuildError(
            'MISSING_FIELD',
            `metricId=${metricId} 不在 results.rows 里`,
        );
    }
    const groupFieldIds = (config.groupFieldIds?.length
        ? config.groupFieldIds
        : metricQuery.dimensions
    ).filter((id) => rows.some((row) => row[id] !== undefined));
    if (groupFieldIds.length === 0) {
        throw new ChartBuildError(
            'INVALID_CHART',
            'pie 需要 groupFieldIds（或 metricQuery.dimensions 里存在结果中的维度）',
        );
    }
    const selectedMetric: Item | undefined = itemsMap[metricId];
    if (!selectedMetric) {
        warnings.push(`指标 ${metricId} 不在 results.fields 中，按默认数字格式化`);
    }

    // ---------- 聚合 ----------
    const groups = new Map<string, { value: number }>();
    rows.forEach((row) => {
        const name = groupFieldIds
            .map((id) => row[id]?.value.formatted)
            .filter(Boolean)
            .join(' - ');
        const value = Number(row[metricId]?.value.raw);
        const prev = groups.get(name);
        groups.set(name, { value: (prev?.value ?? 0) + value });
    });
    const data: PieSlice[] = Array.from(groups.entries())
        .map(([name, { value }]) => ({
            name,
            value,
            raw: value,
            formatted: selectedMetric
                ? formatItemValue(selectedMetric, value)
                : String(value),
        }))
        .sort((a, b) => b.value - a.value);

    const groupLabels = data.map((d) => d.name);
    const sortOverrides = (config.groupSortOverrides ?? []).filter((label) =>
        groupLabels.includes(label),
    );
    const sortedGroupLabels =
        sortOverrides.length > 0 ? sortOverrides : groupLabels;
    const sortedData = [...data].sort(
        (a, b) =>
            sortedGroupLabels.indexOf(a.name) - sortedGroupLabels.indexOf(b.name),
    );

    // ---------- 取色 ----------
    const colorPalette = resolvePalette(chart.colorPalette);
    const groupPrefix = groupFieldIds.join('_');
    const assign = createKeyColorAssigner(colorPalette);
    const groupColors: Record<string, string> = {};
    sortedData.forEach(({ name }) => {
        const dimension = itemsMap[groupPrefix];
        const dimensionColors =
            dimension && 'colors' in dimension
                ? (dimension as { colors?: Record<string, string> }).colors
                : undefined;
        groupColors[name] =
            (dimensionColors && dimensionColors[name]) || assign(groupPrefix, name);
    });
    const groupColorOverrides = Object.fromEntries(
        Object.entries(config.groupColorOverrides ?? {}).filter(([, color]) =>
            isHexCodeColor(String(color)),
        ),
    );

    // ---------- 系列数据 ----------
    const valueOptions: PieValueOptions = {
        valueLabel: config.valueLabel ?? 'hidden',
        showValue: config.showValue ?? false,
        showPercentage: config.showPercentage ?? true,
        useCustomFormat: config.useCustomFormat ?? false,
        labelTemplate: config.valueLabelTemplate,
    };
    const seriesData = sortedData.map((slice) => {
        const override = config.groupValueOptionOverrides?.[slice.name] ?? {};
        const valueLabel = override.valueLabel ?? valueOptions.valueLabel ?? 'hidden';
        return {
            id: slice.name,
            groupId: slice.name,
            name: config.groupLabelOverrides?.[slice.name] ?? slice.name,
            value: slice.value,
            itemStyle: {
                color:
                    groupColorOverrides[slice.name] ?? groupColors[slice.name],
            },
            label: {
                show: valueLabel !== 'hidden',
                position: valueLabel === 'outside' ? 'outside' : 'inside',
                formatter: (params: {
                    name?: string;
                    percent?: number | string;
                    value?: unknown;
                }) => {
                    const percentValue =
                        typeof params.percent === 'number'
                            ? params.percent
                            : Number(params.percent) || 0;
                    return formatPieSliceLabel({
                        name: params.name ?? '',
                        percentValue,
                        formattedValue: slice.formatted,
                        rawValue: slice.raw,
                        valueLabel,
                        showValue: override.showValue ?? valueOptions.showValue ?? false,
                        showPercentage:
                            override.showPercentage ?? valueOptions.showPercentage ?? true,
                        useCustomFormat:
                            override.useCustomFormat ?? valueOptions.useCustomFormat ?? false,
                        labelTemplate: override.labelTemplate ?? valueOptions.labelTemplate,
                    });
                },
            },
        };
    });

    const isDonut = config.isDonut ?? true;
    const showLegend = config.showLegend ?? true;
    const legendPosition = config.legendPosition ?? 'horizontal';
    const hasOutsideLabels = seriesData.some(
        (item) =>
            typeof item.label === 'object' &&
            item.label !== null &&
            (item.label as { position?: string }).position === 'outside',
    );

    const radius = isDonut ? ['30%', '70%'] : '70%';
    let center: [string, string];
    if (legendPosition === 'horizontal') {
        center =
            showLegend &&
            valueOptions.valueLabel === 'outside' &&
            (valueOptions.showValue || valueOptions.showPercentage)
                ? ['50%', '55%']
                : showLegend
                  ? ['50%', '52%']
                  : ['50%', '50%'];
    } else {
        center = ['50%', '50%'];
    }

    const pieSeries = {
        type: 'pie',
        data: seriesData,
        radius,
        center,
        avoidLabelOverlap: true,
        ...(hasOutsideLabels ? { labelLine: { show: true } } : {}),
        // 浏览器交互才补 tooltip formatter；静态路径不加该键（逐字节不变）
        ...(interactive
            ? {
                  tooltip: {
                      trigger: 'item',
                      // fe/hooks/echarts/useEchartsPieConfig.ts:277-299
                      formatter: (params: {
                          marker?: string;
                          name?: string;
                          value?: unknown;
                          percent?: number | string;
                      }) => {
                          const { marker, name = '', value, percent } = params;
                          const formattedValue = selectedMetric
                              ? formatItemValue(selectedMetric, value)
                              : String(value ?? '');
                          const truncatedName =
                              name.length > PieChartTooltipLabelMaxLength
                                  ? `${name.slice(
                                        0,
                                        PieChartTooltipLabelMaxLength,
                                    )}...`
                                  : name;
                          const percentFormatted = formatPercentForLabel(
                              Number(percent),
                              2,
                          );
                          // name / formatted 用户可控（group 值、metric 的 format 表达式）：进 innerHTML 前转义
                          // （marker 是 ECharts 的 span markup，保持原样）
                          return `${marker ?? ''} <b>${escapeHtml(
                              truncatedName,
                          )}</b><br />${percentFormatted}% - ${escapeHtml(
                              formattedValue,
                          )}`;
                      },
                  },
              }
            : {}),
    };

    const legendMaxItemLength =
        config.legendMaxItemLength ?? PieChartLegendLabelMaxLengthDefault;
    const legend = {
        show: showLegend,
        type: 'scroll',
        formatter: (name: string) =>
            name.length > legendMaxItemLength
                ? `${name.slice(0, legendMaxItemLength)}...`
                : name,
        ...(legendPosition === 'vertical'
            ? { left: 'left', top: 'middle', orient: 'vertical', align: 'left' }
            : { left: 'center', top: 'top', orient: 'horizontal', align: 'auto' }),
    };

    const option: Record<string, unknown> = {
        textStyle: fontFamily ? { fontFamily } : {},
        legend,
        tooltip: { trigger: 'item' },
        series: [pieSeries],
        animation: false,
        color: colorPalette,
    };
    if (context.minimal) option.backgroundColor = 'transparent';

    const expectedPoints = seriesData.filter(
        (item) => typeof item.value === 'number' && item.value > 0,
    ).length;

    // groupValueOptionOverrides 的键就是 PieChartValueOptions 的子集（valueLabel / showValue / showPercentage /
    // useCustomFormat / labelTemplate，见 fe/hooks/usePieChartConfig.ts:170-280），上面已逐扇区应用，不再降级。

    return {
        option,
        expectedPoints,
        explainEmpty:
            expectedPoints > 0
                ? undefined
                : () => {
                      // 诊断：metricId 的值全为 null / 全是非数值 / 全为 0
                      const values = rows.map((row) => row[metricId]?.value.raw);
                      const nonNumeric: string[] = [];
                      let numericCount = 0;
                      let negativeCount = 0;
                      values.forEach((value) => {
                          if (value === null || value === undefined) return;
                          const num = Number(value);
                          if (Number.isNaN(num)) {
                              if (nonNumeric.length < 3) nonNumeric.push(JSON.stringify(value));
                          } else {
                              numericCount += 1;
                              if (num < 0) negativeCount += 1;
                          }
                      });
                      const fieldDesc = `metricId=${metricId}（${describeItemType(selectedMetric)}）`;
                      if (numericCount === 0 && nonNumeric.length === 0) {
                          return `${fieldDesc} 的 ${values.length} 个值全是 null`;
                      }
                      if (numericCount === 0) {
                          return `${fieldDesc} 的值都不是数值（示例：${nonNumeric.join(', ')}）`;
                      }
                      if (negativeCount === numericCount) {
                          return `${fieldDesc} 的值全是负数，饼图不绘制负值扇区`;
                      }
                      return `${fieldDesc} 的 ${numericCount} 个数值全是 0，没有可绘制的扇区`;
                  },
        degraded,
        warnings,
    };
};
