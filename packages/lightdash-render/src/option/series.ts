/**
 * cartesian 系列构建：配置系列 → 数据列 + 显示名 + ECharts 系列项。
 * 对应前端 fe/hooks/echarts/useEchartsCartesianConfig.ts：
 *   - getSimpleSeries :1062 / getPivotSeries :924（显示名、encode、标签、符号、基准线覆盖）
 *   - dedupePivotOnlyDisplayNames :520
 *   - getBaselineSeriesOverrides :585 / collapseBaselineSeries :1157（离线版：按字段合并）
 *   - getValidStack :4047、getStackTotalSeries :4131（堆叠合计标签）
 *   - sortStackedBarSeriesByValue / reverseStackedBarSeriesForPaint / sortLineSeriesByValue
 *     :2116-2335（按合计排序系列与图例）、mergeValueSortLegendData :2044
 *   - mergeLegendSettings :603
 * 以及 fe/hooks/cartesianChartConfig/utils.ts `applyStackFromLayout`（layout.stack → series.stack）。
 */
import {
    CartesianSeriesType,
    StackType,
    formatItemValue,
    type ItemsMap,
    type Item,
    type PivotReference,
    type Series,
    type EchartsLegend,
} from '../common';
import {
    getLabelFromField,
    getPivotLabel,
    seriesValueFormatter,
} from './format';
import { getSeriesMetadataKey } from './colors';
import {
    BASELINE_MERGED_PIVOT_VALUE,
    getSeriesDataColumnKey,
    hasPivotValues,
    isBaselineMergedPivotValues,
    rowMatchesPivot,
} from './pivot';

const BASELINE_SERIES_DEFAULT_LINE_WIDTH = 3;
const BASELINE_SERIES_Z = 4;
const DEFAULT_ECHARTS_LEGEND_MARKER_WIDTH = 10;

export type EchartsCartesianType = 'line' | 'bar' | 'scatter';

export type SeriesLabel = {
    show: boolean;
    position?: 'left' | 'top' | 'right' | 'bottom' | 'inside';
    formatter?: (params: { value?: unknown; data?: unknown }) => string;
};

/** 渲染层系列：配置 + 数据列 + 运行时附加项 */
export type BuiltSeries = {
    /** 数据集列名 */
    columnKey: string;
    type: EchartsCartesianType;
    /** 图例 / tooltip 名称 */
    name: string;
    /** 应用 layout.stack 之后的配置系列 */
    spec: Series;
    yField: string;
    pivotReference?: PivotReference;
    yAxisIndex: number;
    /** 柱状 / 面积系列保留的堆叠组（`getValidStack`） */
    validStack?: string;
    isBaseline: boolean;
    mergedBaseline: boolean;
    color?: string;
    lineStyle?: { width?: number; type?: 'solid' | 'dashed' | 'dotted' };
    z?: number;
    symbolSize?: number;
    symbol?: 'circle';
    areaStyle?: Record<string, unknown>;
    smooth?: boolean;
    showSymbol?: boolean;
    label?: SeriesLabel;
    markLine?: Record<string, unknown>;
    barMaxWidth?: number;
    labelLayout?: Record<string, unknown>;
};

/** fe/hooks/cartesianChartConfig/utils.ts `isStackEnabled` */
export const isStackEnabled = (stack: unknown): boolean =>
    stack === StackType.NORMAL ||
    stack === StackType.PERCENT ||
    stack === true;

export type SeriesLayout = {
    xField?: string;
    yField?: string[];
    stack?: boolean | string;
    flipAxes?: boolean;
    barMaxWidth?: number;
    showGridX?: boolean;
    showGridY?: boolean;
    showXAxis?: boolean;
    showYAxis?: boolean;
    baselineFieldIds?: string[];
    baselineStyle?: { width?: number; lineType?: 'solid' | 'dashed' };
};

/** fe/hooks/cartesianChartConfig/utils.ts `applyStackFromLayout` */
export const applyStackFromLayout = (
    series: Series[],
    layout: SeriesLayout | undefined,
    pivotKeys: string[] | undefined,
): Series[] => {
    if (!isStackEnabled(layout?.stack)) {
        return series.map((serie) =>
            serie.stack === undefined ? serie : { ...serie, stack: undefined },
        );
    }
    const isPivoted = Boolean(pivotKeys && pivotKeys.length > 0);
    const yFields = layout?.yField ?? [];
    const baselineFieldIds = layout?.baselineFieldIds ?? [];

    return series.map((serie) => {
        const { field } = serie.encode.yRef;
        if (!yFields.includes(field)) return serie;
        if (baselineFieldIds.includes(field)) {
            return serie.stack === undefined
                ? serie
                : { ...serie, stack: undefined };
        }
        return { ...serie, stack: isPivoted ? field : 'stack-all-series' };
    });
};

export const isBaselineLayoutField = (
    layout: SeriesLayout | undefined,
    fieldId: string | undefined,
): boolean => !!fieldId && !!layout?.baselineFieldIds?.includes(fieldId);

/** 基准线系列覆盖：更粗的线、更高的 z（`getBaselineSeriesOverrides`） */
export const getBaselineSeriesOverrides = (
    baselineStyle: SeriesLayout['baselineStyle'],
    showSymbol?: boolean,
): {
    lineStyle: { width: number; type: 'solid' | 'dashed' };
    z: number;
    symbolSize: number;
} => {
    const width = baselineStyle?.width ?? BASELINE_SERIES_DEFAULT_LINE_WIDTH;
    const lineType = baselineStyle?.lineType ?? 'solid';
    return {
        lineStyle: { width, type: lineType },
        z: BASELINE_SERIES_Z,
        symbolSize: showSymbol ? Math.max(6, width * 2) : 0,
    };
};

/** 系列显示名（`getSimpleSeries` / `getPivotSeries` 的 dimensions[1].displayName） */
export const getSeriesDisplayName = ({
    spec,
    itemsMap,
    yFieldCount,
}: {
    spec: Series;
    itemsMap: ItemsMap;
    yFieldCount: number;
}): string => {
    const pivot = spec.encode.yRef.pivotValues;
    if (pivot && pivot.length > 0 && !isBaselineMergedPivotValues(pivot)) {
        const pivotLabel = getPivotLabel(pivot, itemsMap);
        if (spec.hideMetricName === true) return pivotLabel;
        if (yFieldCount > 1) {
            return `[${pivotLabel}] ${getLabelFromField(itemsMap, spec.encode.yRef.field)}`;
        }
        return pivotLabel;
    }
    return getLabelFromField(itemsMap, spec.encode.yRef.field);
};

/** `dedupePivotOnlyDisplayNames`：hideMetricName 的多条透视系列重名时退回 `[pivot] metric` */
export const dedupePivotOnlyDisplayNames = (
    series: BuiltSeries[],
    itemsMap: ItemsMap,
): BuiltSeries[] => {
    const seen = new Set<string>();
    return series.map((serie) => {
        if (!seen.has(serie.name)) {
            seen.add(serie.name);
            return serie;
        }
        if (
            serie.spec.hideMetricName === true &&
            serie.pivotReference &&
            !serie.mergedBaseline
        ) {
            const pivotLabel = getPivotLabel(
                serie.pivotReference.pivotValues,
                itemsMap,
            );
            const metricLabel = getLabelFromField(itemsMap, serie.yField);
            const fallback = pivotLabel
                ? `[${pivotLabel}] ${metricLabel}`
                : metricLabel;
            seen.add(fallback);
            return { ...serie, name: fallback };
        }
        return serie;
    });
};

export const toEchartsType = (type: string | undefined): EchartsCartesianType => {
    switch (type) {
        case CartesianSeriesType.BAR:
            return 'bar';
        case CartesianSeriesType.SCATTER:
            return 'scatter';
        default:
            return 'line';
    }
};

export const isKnownCartesianType = (type: unknown): type is CartesianSeriesType =>
    type === CartesianSeriesType.LINE ||
    type === CartesianSeriesType.BAR ||
    type === CartesianSeriesType.SCATTER ||
    type === CartesianSeriesType.AREA;

const toMarkLineValue = (value: string): string | number => {
    const num = Number(value);
    return Number.isFinite(num) ? num : value;
};

/** series.markLine → ECharts markLine（数值字符串转数字；dynamicValue 'average' 交给 ECharts） */
export const toEchartsMarkLine = (
    markLine: NonNullable<Series['markLine']>,
): Record<string, unknown> => ({
    silent: true,
    symbol: markLine.symbol,
    lineStyle: markLine.lineStyle,
    label: markLine.label,
    data: (markLine.data ?? []).map((data) => ({
        name: data.name,
        ...(data.yAxis !== undefined ? { yAxis: toMarkLineValue(data.yAxis) } : {}),
        ...(data.xAxis !== undefined ? { xAxis: toMarkLineValue(data.xAxis) } : {}),
        ...(data.lineStyle ? { lineStyle: data.lineStyle } : {}),
        ...(data.label ? { label: data.label } : {}),
        ...(data.type ? { type: data.type } : {}),
        ...(data.dynamicValue === 'average' ? { type: 'average' } : {}),
    })),
});

export type PrepareInput = {
    configSeries: Series[];
    layout: SeriesLayout;
    pivotKeys: string[] | undefined;
    itemsMap: ItemsMap;
    /** 数据里按透视展开过的基准字段（只有这些字段的逐值系列才会被合并） */
    baselinePivotedFields: Set<string>;
};

/** 图表级错误（带 code），由 render 层转成 charts[].error */
export class ChartBuildError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = 'ChartBuildError';
        this.code = code;
    }
}

/**
 * 配置系列 → 渲染系列：应用 layout.stack、过滤 hidden / isFilteredOut、合并基准线、
 * 计算显示名 / 数据列 / ECharts 类型 / 基准线覆盖。
 */
export const prepareCartesianSeries = ({
    configSeries,
    layout,
    pivotKeys,
    itemsMap,
    baselinePivotedFields,
}: PrepareInput): BuiltSeries[] => {
    const yFieldCount = (layout.yField ?? []).length;

    const withStack = applyStackFromLayout(configSeries, layout, pivotKeys)
        .filter((serie) => !serie.hidden && !serie.isFilteredOut)
        .map((serie) => {
            if (!isKnownCartesianType(serie.type)) {
                throw new ChartBuildError(
                    'INVALID_CHART',
                    `不支持的 cartesian 系列类型: ${String(serie.type)}`,
                );
            }
            if (!serie.encode?.yRef?.field) {
                throw new ChartBuildError(
                    'INVALID_CHART',
                    '系列缺少 encode.yRef.field',
                );
            }
            return serie;
        });

    // 合并基准线：每个基准字段只保留第一条透视系列，读合并列（同 x 的首个非空值）
    const collapsedFields = new Set<string>();
    const withBaseline = withStack.reduce<Series[]>((acc, serie) => {
        const field = serie.encode.yRef.field;
        const isBaselineField = isBaselineLayoutField(layout, field);
        const pivoted = hasPivotValues(serie.encode.yRef);
        if (!isBaselineField || !pivoted || !baselinePivotedFields.has(field)) {
            return [...acc, serie];
        }
        if (collapsedFields.has(field)) return acc;
        collapsedFields.add(field);
        return [
            ...acc,
            {
                ...serie,
                stack: undefined,
                encode: {
                    ...serie.encode,
                    yRef: {
                        field,
                        pivotValues: [
                            {
                                field: serie.encode.yRef.pivotValues![0]!.field,
                                value: BASELINE_MERGED_PIVOT_VALUE,
                            },
                        ],
                    },
                },
            },
        ];
    }, []);

    const result: BuiltSeries[] = withBaseline.map((serie) => {
        const yRef = serie.encode.yRef;
        const mergedBaseline = isBaselineMergedPivotValues(yRef.pivotValues);
        const isBaseline =
            isBaselineLayoutField(layout, yRef.field) &&
            (serie.type === CartesianSeriesType.LINE ||
                serie.type === CartesianSeriesType.AREA);

        const displayName = mergedBaseline
            ? getLabelFromField(itemsMap, yRef.field)
            : getSeriesDisplayName({ spec: serie, itemsMap, yFieldCount });

        const built: BuiltSeries = {
            columnKey: getSeriesDataColumnKey(yRef),
            type: toEchartsType(serie.type),
            name: serie.name ?? displayName,
            spec: serie,
            yField: yRef.field,
            pivotReference: hasPivotValues(yRef) ? yRef : undefined,
            yAxisIndex: serie.yAxisIndex ?? 0,
            validStack:
                serie.type === 'bar' || !!serie.areaStyle
                    ? serie.stack
                    : undefined,
            isBaseline,
            mergedBaseline,
        };

        // 面积图：line + areaStyle（AREA 与「line 且带 areaStyle」等价）
        if (serie.type === CartesianSeriesType.AREA) {
            built.areaStyle = (serie.areaStyle as Record<string, unknown>) ?? {};
        } else if (
            serie.type === CartesianSeriesType.LINE &&
            serie.areaStyle
        ) {
            built.areaStyle = serie.areaStyle as Record<string, unknown>;
        }
        if (serie.smooth !== undefined) built.smooth = serie.smooth;

        // 符号：`getSimpleSeriesSymbolConfig`
        if (built.type === 'line') {
            built.showSymbol = true;
            built.symbolSize = serie.showSymbol ? 4 : 0;
        } else {
            built.showSymbol = serie.showSymbol ?? true;
        }
        if (serie.filledSymbol === true) built.symbol = 'circle';

        if (serie.label?.show && itemsMap[yRef.field]) {
            built.label = {
                position: serie.label.position,
                show: true,
                formatter: (params: { value?: unknown }) => {
                    const rawValue = (
                        params.value as Record<string, unknown> | undefined
                    )?.[built.columnKey];
                    return seriesValueFormatter(itemsMap[yRef.field]!, rawValue);
                },
            };
            built.labelLayout = { hideOverlap: true };
        }

        if (isBaseline) {
            const overrides = getBaselineSeriesOverrides(
                layout.baselineStyle,
                built.showSymbol,
            );
            built.lineStyle = overrides.lineStyle;
            built.z = overrides.z;
            built.symbolSize = overrides.symbolSize;
        }

        if (built.type === 'bar' && layout.barMaxWidth != null) {
            built.barMaxWidth = layout.barMaxWidth;
        }

        if ((serie.markLine?.data?.length ?? 0) > 0 && serie.markLine) {
            built.markLine = toEchartsMarkLine(serie.markLine);
        }

        return built;
    });

    return dedupePivotOnlyDisplayNames(result, itemsMap);
};

export const toNumberOrZero = (value: unknown): number => {
    if (value === null || value === undefined || value === '') return 0;
    const num = Number(value);
    return Number.isNaN(num) ? 0 : num;
};

/** 每个系列列在数据集里的合计，用于按值排序 */
export const getSeriesTotals = (
    rows: Record<string, unknown>[],
    series: BuiltSeries[],
): Map<string, number> => {
    const totals = new Map<string, number>();
    series.forEach((serie) => {
        totals.set(
            serie.columnKey,
            rows.reduce((sum, row) => sum + toNumberOrZero(row[serie.columnKey]), 0),
        );
    });
    return totals;
};

/**
 * 堆叠合计行：`getStackTotalRows`（混合 line / scatter 时不出合计）。
 * 每行 [轴类目, 0, 合计]：翻转图里类目在 y，所以 0 和类目要换位置。
 */
export const getStackTotalRows = (
    rows: Record<string, unknown>[],
    series: BuiltSeries[],
    xField: string,
    flipAxes = false,
): [unknown, unknown, number][] => {
    const isNonStackable = series.some(
        (s) => s.type === 'line' || s.type === 'scatter',
    );
    if (isNonStackable) return [];
    return rows.map((row) => {
        const total = series.reduce(
            (acc, s) => acc + toNumberOrZero(row[s.columnKey]),
            0,
        );
        return flipAxes ? [0, row[xField], total] : [row[xField], 0, total];
    });
};

/**
 * `getStackTotalSeries`（useEchartsCartesianConfig.ts:4131-4183）：用一条值恒为 0 的系列把合计画在
 * 堆叠顶部。标签文案只对**透视系列**给出（`series[0].pivotReference?.field` 有值才格式化合计，
 * 非透视堆叠前端出的是空串，离线照搬）。
 */
export const getStackTotalSeries = (
    rows: Record<string, unknown>[],
    series: BuiltSeries[],
    xField: string,
    itemsMap: ItemsMap,
    flipAxes = false,
): Array<Record<string, unknown> & { __stackTotal?: true }> => {
    const groups = new Map<string, BuiltSeries[]>();
    series.forEach((serie) => {
        if (!serie.validStack) return;
        const list = groups.get(serie.validStack);
        if (list) list.push(serie);
        else groups.set(serie.validStack, [serie]);
    });

    const totals = getStackTotalRows(rows, series, xField, flipAxes);

    return Array.from(groups.entries()).reduce<
        Array<Record<string, unknown> & { __stackTotal?: true }>
    >((acc, [stack, stackSeries]) => {
        const first = stackSeries[0];
        if (!first || !first.spec.stackLabel?.show) return acc;
        const pivotField: string | undefined = first.pivotReference?.field;
        const item: Item | undefined = pivotField ? itemsMap[pivotField] : undefined;
        return [
            ...acc,
            {
                type: first.type,
                connectNulls: true,
                stack,
                label: {
                    show: true,
                    formatter: (params: { data?: unknown }) => {
                        const data = params.data as
                            | [unknown, unknown, number]
                            | undefined;
                        if (!pivotField || !item || !data) return '';
                        return formatItemValue(item, data[2], true);
                    },
                    fontWeight: 'bold',
                    position: flipAxes ? 'right' : 'top',
                },
                labelLayout: { hideOverlap: true },
                tooltip: { show: false },
                data: totals,
                // 前端写的是 yAxisIndex: series[0].yAxisIndex；翻转图的运行时系列 yAxisIndex 为 undefined
                yAxisIndex: flipAxes ? undefined : first.yAxisIndex,
                __stackTotal: true,
            },
        ];
    }, []);
};

const groupByStack = (series: BuiltSeries[]) => {
    const seriesByStack = new Map<string, BuiltSeries[]>();
    const seriesWithoutStack: BuiltSeries[] = [];
    series.forEach((serie) => {
        if (serie.validStack && serie.type === 'bar') {
            const list = seriesByStack.get(serie.validStack);
            if (list) list.push(serie);
            else seriesByStack.set(serie.validStack, [serie]);
        } else {
            seriesWithoutStack.push(serie);
        }
    });
    return { seriesByStack, seriesWithoutStack };
};

/** `sortStackedBarSeriesByValue`：同一堆叠组内按合计排序，其余系列位置不变 */
export const sortStackedBarSeriesByValue = (
    series: BuiltSeries[],
    totals: Map<string, number>,
    sortDirection: 'asc' | 'desc',
): BuiltSeries[] => {
    const { seriesByStack, seriesWithoutStack } = groupByStack(series);
    const sortedStacks: BuiltSeries[] = [];
    seriesByStack.forEach((stackSeries) => {
        const withTotals = stackSeries.map((serie, originalIndex) => ({
            serie,
            originalIndex,
            total: totals.get(serie.columnKey) ?? 0,
        }));
        withTotals.sort((a, b) => {
            const diff =
                sortDirection === 'desc' ? b.total - a.total : a.total - b.total;
            return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
        });
        sortedStacks.push(...withTotals.map((item) => item.serie));
    });
    return [...sortedStacks, ...seriesWithoutStack];
};

/** `reverseStackedBarSeriesForPaint`：ECharts 把 series[0] 画在堆叠底部，反转使顶部与图例一致 */
export const reverseStackedBarSeriesForPaint = (
    series: BuiltSeries[],
): BuiltSeries[] => {
    const { seriesByStack, seriesWithoutStack } = groupByStack(series);
    const reversed: BuiltSeries[] = [];
    seriesByStack.forEach((stackSeries) =>
        reversed.push(...[...stackSeries].reverse()),
    );
    return [...reversed, ...seriesWithoutStack];
};

/** `sortLineSeriesByValue`：只重排 line 系列（含面积），其余系列原位 */
export const sortLineSeriesByValue = (
    series: BuiltSeries[],
    totals: Map<string, number>,
    sortDirection: 'asc' | 'desc',
): BuiltSeries[] => {
    const lineSeries = series.filter((s) => s.type === 'line');
    if (lineSeries.length === 0) return series;
    const withTotals = lineSeries.map((serie, originalIndex) => ({
        serie,
        originalIndex,
        total: totals.get(serie.columnKey) ?? 0,
    }));
    withTotals.sort((a, b) => {
        const diff =
            sortDirection === 'desc' ? b.total - a.total : a.total - b.total;
        return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    });
    const sorted = withTotals.map((item) => item.serie);
    let idx = 0;
    return series.map((serie) => {
        if (serie.type !== 'line') return serie;
        const picked = sorted[idx] ?? serie;
        idx += 1;
        return picked;
    });
};

/** 堆叠 / 折线值排序的方向：取配置里第一条带排序设置的系列 */
export const getSortDirection = (
    configSeries: Series[],
    key: 'stackSeriesSortByValue' | 'seriesSortByValue',
): 'asc' | 'desc' | undefined => {
    for (const serie of configSeries) {
        const value = serie[key];
        if (value === 'asc' || value === 'desc') return value;
    }
    return undefined;
};

/** `mergeValueSortLegendData`：值排序后的图例顺序 */
export const mergeValueSortLegendData = (
    series: BuiltSeries[],
    stackOrder?: string[],
    lineOrder?: string[],
): string[] | undefined => {
    if (!stackOrder?.length && !lineOrder?.length) return undefined;
    const baselineNames = new Set(
        series.filter((s) => s.isBaseline).map((s) => s.name),
    );
    const result: string[] = [];
    const seen = new Set<string>();
    const appendNames = (names: string[] | undefined) => {
        names?.forEach((name) => {
            if (name && !baselineNames.has(name) && !seen.has(name)) {
                result.push(name);
                seen.add(name);
            }
        });
    };
    const isStackedBar = (serie: BuiltSeries) =>
        serie.type === 'bar' && !!serie.validStack;
    const isLine = (serie: BuiltSeries) => serie.type === 'line';

    let index = 0;
    while (index < series.length) {
        const serie = series[index]!;
        if (isStackedBar(serie) && stackOrder?.length) {
            while (index < series.length && isStackedBar(series[index]!)) index += 1;
            appendNames(stackOrder);
        } else if (isLine(serie) && lineOrder?.length) {
            while (index < series.length && isLine(series[index]!)) index += 1;
            appendNames(lineOrder);
        } else {
            if (!serie.isBaseline && serie.name && !seen.has(serie.name)) {
                result.push(serie.name);
                seen.add(serie.name);
            }
            index += 1;
        }
    }
    appendNames(stackOrder);
    appendNames(lineOrder);
    series.forEach((serie) => {
        if (serie.isBaseline) return;
        if (serie.name && !seen.has(serie.name)) {
            result.push(serie.name);
            seen.add(serie.name);
        }
    });
    return result.length > 0 ? result : undefined;
};

/** `mergeLegendSettings`：默认 show = 系列数 > 1、type 'scroll'；基准线不进图例 */
export const mergeLegendSettings = (
    legendConfig: EchartsLegend | undefined,
    series: BuiltSeries[],
    legendDataOrder?: string[],
): Record<string, unknown> => {
    const normalizedConfig = Object.fromEntries(
        Object.entries(legendConfig ?? {}).filter(
            ([, value]) => value !== undefined && value !== '',
        ),
    );
    const hasFilledLineSymbol = series.some(
        (s) => s.type === 'line' && s.symbol === 'circle',
    );
    const filledLegendIcon = hasFilledLineSymbol
        ? { icon: 'circle' as const }
        : {};
    const baselineNames = new Set(
        series.filter((s) => s.isBaseline).map((s) => s.name),
    );
    const hasBaselineSeries = baselineNames.size > 0;
    const nonBaselineLegendNames = series
        .filter((s) => !s.isBaseline)
        .map((s) => s.name)
        .filter((name) => name.length > 0);
    let legendDataNames: string[] | undefined;
    if (hasBaselineSeries) {
        legendDataNames = legendDataOrder?.length
            ? legendDataOrder.filter((name) => !baselineNames.has(name))
            : nonBaselineLegendNames;
    } else if (legendDataOrder?.length) {
        legendDataNames = legendDataOrder;
    }
    const legendData = legendDataNames ? { data: legendDataNames } : {};
    if (Object.keys(normalizedConfig).length === 0) {
        return {
            show: series.length > 1,
            type: 'scroll',
            itemWidth: DEFAULT_ECHARTS_LEGEND_MARKER_WIDTH,
            ...filledLegendIcon,
            ...legendData,
        };
    }
    return {
        itemWidth: DEFAULT_ECHARTS_LEGEND_MARKER_WIDTH,
        ...normalizedConfig,
        ...filledLegendIcon,
        ...legendData,
    };
};

/** 系列的内联数据（bar_totals 类目注入：每个柱系列只留一个 [类目, 值] 点） */
export type InlineSeriesData = {
    data: unknown[][];
    encode: Record<string, unknown>;
};

/**
 * 渲染系列 → ECharts series 项（`getSimpleSeries` / `getPivotSeries` 的 encode 口径）。
 * 前端不给系列设 `id`（ECharts 遇到重复 id 会直接报错），离线同样不设。
 * encode.x 取系列自己的 `encode.xRef.field`（前端 `hashFieldReference(series.encode.xRef)`）。
 */
export const toEchartsSeries = (
    serie: BuiltSeries,
    { xField, flipAxes }: { xField: string; flipAxes: boolean },
    inline?: InlineSeriesData,
): Record<string, unknown> => {
    const xHash: string = serie.spec.encode?.xRef?.field ?? xField;
    const columnKey = serie.columnKey;
    return {
    type: serie.type,
    name: serie.name,
    xAxisIndex: flipAxes ? serie.yAxisIndex : undefined,
    yAxisIndex: flipAxes ? undefined : serie.yAxisIndex,
    emphasis: { focus: 'series' },
    connectNulls: true,
    encode: inline
        ? inline.encode
        : {
              x: flipAxes ? columnKey : xHash,
              y: flipAxes ? xHash : columnKey,
              tooltip: [columnKey],
              seriesName: columnKey,
          },
    ...(inline ? { data: inline.data } : {}),
    ...(serie.color ? { color: serie.color } : {}),
    ...(serie.validStack ? { stack: serie.validStack } : {}),
    ...(serie.areaStyle ? { areaStyle: serie.areaStyle } : {}),
    ...(serie.smooth !== undefined ? { smooth: serie.smooth } : {}),
    ...(serie.showSymbol !== undefined ? { showSymbol: serie.showSymbol } : {}),
    ...(serie.symbolSize !== undefined ? { symbolSize: serie.symbolSize } : {}),
    ...(serie.symbol ? { symbol: serie.symbol } : {}),
    ...(serie.lineStyle ? { lineStyle: serie.lineStyle } : {}),
    ...(serie.z !== undefined ? { z: serie.z } : {}),
    ...(serie.barMaxWidth !== undefined ? { barMaxWidth: serie.barMaxWidth } : {}),
    ...(serie.label ? { label: serie.label } : {}),
    ...(serie.labelLayout ? { labelLayout: serie.labelLayout } : {}),
    ...(serie.markLine ? { markLine: serie.markLine } : {}),
    };
};

/** 配置系列在 metadata 里的 key（前端 `calculateSeriesLikeIdentifier(series).join('.')`） */
export const getMetadataKey = (serie: Series): string =>
    getSeriesMetadataKey({ encode: { yRef: serie.encode.yRef } });

export { getSeriesDataColumnKey, rowMatchesPivot, BASELINE_MERGED_PIVOT_VALUE };
