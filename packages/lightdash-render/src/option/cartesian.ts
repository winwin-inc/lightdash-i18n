/**
 * cartesian chartConfig → ECharts option。规则来源：fe/hooks/echarts/useEchartsCartesianConfig.ts
 * （主流程 `useEchartsCartesianConfig` :4185-5479；轴 / 排序 / 合计 / 透视取数见各子模块头注释）。
 * 数据流与前端的 memo 链一一对应：
 *   配置系列 → 过滤 isFilteredOut、合并基准线、过滤 hidden → 运行时系列（series.ts）
 *   → 透视展开成宽表（pivot.ts，对应 getPlottedData）
 *   → 轴（axis.ts `getEchartAxes`，先于行排序：自定义范围过滤要读 axes.xAxis[0].min）
 *   → 行排序 `sortedResults`（已按 x 排序则保持；日期 / 自定义维度按值排序；字符串 min 的自定义范围过滤）
 *   → 按值排序系列（堆叠柱 / 折线）与图例顺序
 *   → bar_totals：类目在系列里的「Shape B」竖图按系列合计排序并注入 xAxis.data（每个柱系列一个点）；
 *     其余（Shape A / 翻转图）按堆叠合计排行 `sortedResultsByTotals`，升降由 inverse 决定
 *   → stack100 换算（按 x 分组求占比）→ 取色 → 图例 / grid → 堆叠合计系列 → 类目轴 data 注入 → option
 */
import {
    DimensionType,
    isDimension,
    isCustomDimension,
    isTableCalculation,
    isMetric,
    isCustomSqlDimension,
    type ItemsMap,
    type ResultRow,
    type Item,
    type Series,
} from '../common';
import {
    buildItemsMap,
    readMetricQuery,
    getFormattedValue,
    seriesValueFormatter,
    describeItemType,
    type MetricQueryLike,
} from './format';
import { resolvePalette, createSeriesColorResolver, readMetadata } from './colors';
import {
    buildCartesianTooltip,
    buildStack100OriginalValues,
    type Stack100OriginalValues,
} from './tooltip';
import { buildWideDataset, hasPivotValues, type SeriesSpec, type WideDataset } from './pivot';
import {
    ChartBuildError,
    prepareCartesianSeries,
    getSeriesTotals,
    getSortDirection,
    sortStackedBarSeriesByValue,
    reverseStackedBarSeriesForPaint,
    sortLineSeriesByValue,
    mergeValueSortLegendData,
    mergeLegendSettings,
    getStackTotalSeries,
    toEchartsSeries,
    toNumberOrZero,
    type BuiltSeries,
    type SeriesLayout,
    type InlineSeriesData,
} from './series';
import {
    buildAxes,
    getAxisTypeFromField,
    getDatasetMinsAndMaxes,
    getFlipAxesLeftAxisTitle,
    getFlipAxesLeftYAxisLayoutConfig,
    EMPTY_X_AXIS,
    type AxisConfig,
} from './axis';
import type { ChartDefinition, Results, Context } from '../contract';

export const DEFAULT_GRID = {
    containLabel: true,
    left: '25px',
    right: '25px',
    top: '70px',
    bottom: '30px',
} as const;

/** fe/components/VisualizationConfigs/ChartConfigPanel/Grid/constants.ts `defaultAxisLabelGap` */
const AXIS_LABEL_GAP = 20;

export type OptionBuildResult = {
    option: Record<string, unknown>;
    expectedPoints: number;
    /** 有效数据点为 0 的原因（EMPTY_RENDER 文案用），只在 expectedPoints 为 0 时调用 */
    explainEmpty?: () => string | undefined;
    degraded: string[];
    warnings: string[];
};

/**
 * 浏览器交互路径的构建选项（设计文档 v2 §3.1 / §3.4）：
 *   - false（默认）：输出与静态 SSR 路径逐字节一致（golden 不变，不产出 tooltip）；
 *   - true：补 tooltip（formatter 为函数，只能在浏览器侧调用构建器时生成）。
 */
export type OptionBuildOptions = { interactive?: boolean };

export type BuildContext = {
    chart: ChartDefinition;
    results: Results;
    context: Required<Context>;
    fontFamily: string;
};

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

const removeEmptyProperties = (
    obj: Record<string, unknown> | undefined,
): Record<string, unknown> =>
    Object.fromEntries(
        Object.entries(obj ?? {}).filter(([, value]) => value !== undefined && value !== ''),
    );

/** lodash `toNumber`：数值字符串转数字，'' 视为 0，null / 非数值串为 NaN */
const toNumber = (value: unknown): number => {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed === '') return 0;
        const parsed = Number(trimmed);
        return parsed;
    }
    if (typeof value === 'boolean') return value ? 1 : 0;
    return NaN;
};

const sampleList = (values: string[], limit = 3): string =>
    values.slice(0, limit).join(', ') + (values.length > limit ? ', …' : '');


// ---------------------------------------------------------------------------
// layout.xField 兜底（fe/hooks/cartesianChartConfig/useCartesianChartConfig.ts:865-1028「Set fallout layout values」）
// ---------------------------------------------------------------------------

/** 前端 `sortDimensions`：有日期维度时把日期维度排到最前（多个日期按表格列序） */
export const sortDimensions = (
    dimensionIds: string[],
    itemsMap: ItemsMap | undefined,
    columnOrder: string[],
): string[] => {
    if (!itemsMap || dimensionIds.length <= 1) return dimensionIds;
    const dateDimensionIds = dimensionIds.filter((dimensionId) => {
        const dimension = itemsMap[dimensionId];
        return (
            dimension &&
            isDimension(dimension) &&
            [DimensionType.DATE, DimensionType.TIMESTAMP].includes(dimension.type)
        );
    });
    if (dateDimensionIds.length === 0) return dimensionIds;
    const byColumnOrder = [...dateDimensionIds].sort(
        (a, b) => columnOrder.indexOf(a) - columnOrder.indexOf(b),
    );
    return [
        ...byColumnOrder,
        ...dimensionIds.filter((id) => !dateDimensionIds.includes(id)),
    ];
};

export type ResolvedXField = {
    xField: string;
    /** 实际来源：layout.xField / fallout（前端兜底规则）/ series（离线额外兜底） */
    source: 'layout.xField' | 'fallback' | 'series';
    /** 被替换掉的 layout.xField（兜底生效时） */
    replaced?: string;
};

/**
 * layout.xField 的兜底顺序：
 *   1. layout.xField 可用（在 metricQuery 声明的字段里、在 rows 里、在 fields 里，或 EMPTY_X_AXIS 占位）→ 直接用；
 *   2. 前端 `useCartesianChartConfig` 的 fallout：yField 有效时取
 *      `[...sortDimensions(metricQuery.dimensions), ...metricQuery.metrics, ...tableCalculations]`
 *      里第一个没被 yField 占用的字段；yField 也无效时按「维度 ≥ 1 取 dimensions[0]」「只有指标取 metrics[0]」；
 *   3. 离线额外兜底（前端没有这步，前端此时会直接改写保存的配置）：series[0].encode.xRef.field。
 * 三步都拿不到 → INVALID_CHART。
 */
export const resolveXField = ({
    layout,
    configSeries,
    metricQuery,
    itemsMap,
    rows,
    columnOrder,
}: {
    layout: SeriesLayout;
    configSeries: Series[];
    metricQuery: MetricQueryLike;
    itemsMap: ItemsMap;
    rows: ResultRow[];
    columnOrder: string[];
}): ResolvedXField => {
    const present = (id: string): boolean => rows.some((row) => row[id] !== undefined);
    const declared = new Set<string>([
        ...metricQuery.dimensions,
        ...metricQuery.metrics,
        ...(metricQuery.tableCalculations || []).map((tc) => tc.name),
    ]);
    const usable = (id: string | undefined): id is string =>
        !!id &&
        (id === EMPTY_X_AXIS ||
            declared.has(id) ||
            itemsMap[id] !== undefined ||
            present(id));

    if (usable(layout.xField)) return { xField: layout.xField, source: 'layout.xField' };

    const tableCalculations = (metricQuery.tableCalculations || []).map((tc) => tc.name);
    const availableFields = [
        ...sortDimensions(metricQuery.dimensions, itemsMap, columnOrder),
        ...metricQuery.metrics,
        ...tableCalculations,
    ];
    const yFields = layout.yField ?? [];
    const yFieldsValid = yFields.length > 0;
    const pick = (candidates: string[]): string | undefined =>
        candidates.find((id) => present(id)) ?? candidates.find((id) => usable(id));

    let fallback: string | undefined;
    if (yFieldsValid) {
        const usedFields = yFields.filter((id) => usable(id));
        fallback = pick(availableFields.filter((f) => !usedFields.includes(f)));
    } else {
        const dimensions = metricQuery.dimensions;
        const metrics = metricQuery.metrics;
        if (metrics.length >= 2 && dimensions.length === 0) {
            fallback = pick([metrics[0]!]);
        } else if (metrics.length === 0 && dimensions.length >= 2) {
            fallback = pick([dimensions[0]!]);
        } else if (metrics.length >= 1 && dimensions.length >= 1) {
            fallback = pick([dimensions[0]!]);
        } else {
            fallback = pick(availableFields);
        }
    }
    if (fallback) {
        return {
            xField: fallback,
            source: 'fallback',
            replaced: layout.xField,
        };
    }

    const fromSeries = configSeries.find((serie) => usable(serie.encode?.xRef?.field))
        ?.encode.xRef.field;
    if (fromSeries) {
        return { xField: fromSeries, source: 'series', replaced: layout.xField };
    }
    throw new ChartBuildError(
        'INVALID_CHART',
        layout.xField
            ? `layout.xField=${layout.xField} 不在结果里，且兜底（metricQuery.dimensions / metrics / series xRef）找不到可用的 X 轴字段`
            : 'layout.xField 缺失，且 eChartsConfig.series / metricQuery 里也没有可兜底的 X 轴字段',
    );
};

/** 透视维度：pivotConfig.columns 里在 metricQuery.dimensions 中的（前端 `usePivotDimensions`） */
export const resolvePivotKeys = (
    pivotConfig: Record<string, unknown> | undefined,
    metricQuery: MetricQueryLike | undefined,
    itemsMap: ItemsMap,
): string[] => {
    const columns = Array.isArray(pivotConfig?.columns)
        ? (pivotConfig!.columns as unknown[]).filter((c): c is string => typeof c === 'string')
        : [];
    if (columns.length === 0) return [];
    if (metricQuery && metricQuery.dimensions.length >= 0) {
        const inQuery = columns.filter((key) => metricQuery.dimensions.includes(key));
        return inQuery.length > 0 ? inQuery : [];
    }
    return columns.filter((key) => itemsMap[key] !== undefined);
};

/** 字段本身是否按数值型声明（维度 number / 指标 / 数值表计算） */
const isNumericField = (item: Item): boolean => {
    const type = 'type' in item ? item.type : undefined;
    return (
        (isDimension(item) && type === DimensionType.NUMBER) ||
        (isMetric(item) && type !== undefined) ||
        (isTableCalculation(item) && type === 'number') ||
        (isCustomSqlDimension(item) && type === DimensionType.NUMBER)
    );
};

/**
 * 空渲染诊断：rows 非空但一个有效点都没有时，指出原因——
 * 字段不在 rows 里 / 字段不是数值 / 值全是 null 或非数值 / 透视值没有匹配行。同类原因合并，最多列 3 个系列。
 */
export const explainEmptyCartesian = ({
    rows,
    xField,
    dataset,
    series,
    itemsMap,
}: {
    rows: ResultRow[];
    xField: string;
    dataset: WideDataset;
    series: BuiltSeries[];
    itemsMap: ItemsMap;
}): string => {
    const reasons: string[] = [];
    const datasetRows = dataset.rows;
    const present = (id: string): boolean => rows.some((row) => row[id] !== undefined);
    const missing = [xField, ...series.map((s) => s.yField)].filter(
        (id, index, all) => !present(id) && all.indexOf(id) === index,
    );
    if (missing.length > 0) {
        reasons.push(
            `字段 ${missing.join(', ')} 不在 results.rows 里（rows 的键：${sampleList(Object.keys(rows[0] ?? {}), 6)}）`,
        );
    }

    // 按原因归类：同类原因只列前 3 个系列
    type Group = { count: number; samples: string[]; detail: (group: Group) => string };
    const groups = new Map<string, Group>();
    const add = (key: string, sample: string, count: number, detail: (group: Group) => string) => {
        const group = groups.get(key) ?? { count: 0, samples: [], detail };
        group.count += count;
        if (group.samples.length < 3) group.samples.push(sample);
        groups.set(key, group);
    };
    series.forEach((serie) => {
        const values = datasetRows.map((row) => row[serie.columnKey]);
        if (values.some((value) => typeof value === 'number' && Number.isFinite(value))) return;
        const item: Item | undefined = itemsMap[serie.yField];
        const stat = dataset.stats[serie.columnKey] ?? { matched: 0, nulls: 0 };
        const nullCount = stat.nulls;
        const missingCount = values.length - stat.matched;
        const nonNumeric = values.filter(
            (v) => v !== undefined && v !== null && !(typeof v === 'number' && Number.isFinite(v)),
        );
        if (values.length === 0) {
            add('no-rows', serie.name, 1, () => '结果里没有可用的行');
            return;
        }
        if (stat.matched === 0) {
            if (serie.pivotReference) {
                const label = (serie.pivotReference.pivotValues ?? [])
                    .map((pv) => String(pv.value))
                    .join(' - ');
                add(
                    'pivot-unmatched',
                    label,
                    1,
                    (g) =>
                        `${g.count} 个透视系列的透视值在 results.rows 里没有匹配行（示例：${g.samples.join('；')}）`,
                );
            } else {
                add(
                    'no-value',
                    serie.name,
                    1,
                    (g) => `${g.count} 个系列的数据列在结果里没有值（示例：${g.samples.join('，')}）`,
                );
            }
            return;
        }
        const itemDesc = `字段 ${serie.yField}（${describeItemType(item)}）`;
        if (
            item &&
            !isNumericField(item) &&
            getAxisTypeFromField(item) !== 'value' &&
            nonNumeric.length > 0
        ) {
            add(
                `not-numeric-field:${serie.yField}`,
                sampleList(nonNumeric.map((v) => JSON.stringify(v))),
                1,
                (g) =>
                    `${itemDesc}不是数值字段，值是 ${g.samples[0]} 这类非数值（${g.count} 个系列）`,
            );
            return;
        }
        if (nullCount > 0 && nonNumeric.length === 0) {
            add(
                `all-null:${serie.yField}`,
                '',
                1,
                () => `${itemDesc}的 ${values.length} 个值全是 null`,
            );
            return;
        }
        if (nonNumeric.length > 0 && nullCount === 0 && missingCount === 0) {
            add(
                `all-non-numeric:${serie.yField}`,
                sampleList(nonNumeric.map((v) => JSON.stringify(v))),
                1,
                (g) =>
                    `${itemDesc}的 ${nonNumeric.length} 个值都不是数值（示例：${g.samples[0]}）`,
            );
            return;
        }
        add(
            `mixed:${serie.yField}`,
            '',
            1,
            () =>
                `${itemDesc}没有可用的数值（null ${nullCount} 个、非数值 ${nonNumeric.length} 个、缺失 ${missingCount} 个）`,
        );
    });
    groups.forEach((group) => reasons.push(group.detail(group)));
    return reasons.length > 0 ? reasons.join('；') : '所有系列的值都不是可用数值';
};

/** 竖图 bar_totals：Shape B（X 轴字段就是透视维度，一个系列 ≈ 一根柱） */
const shouldInjectSeriesCategoryAxis = ({
    flipAxes,
    xField,
    pivotKeys,
    series,
}: {
    flipAxes: boolean;
    xField: string;
    pivotKeys: string[];
    series: BuiltSeries[];
}): boolean => {
    if (flipAxes) return false;
    if (pivotKeys.includes(xField)) return true;
    const pivotFieldsFromSeries = new Set(
        series.flatMap((serie) =>
            (serie.pivotReference?.pivotValues ?? []).map(({ field }) => field),
        ),
    );
    return pivotFieldsFromSeries.has(xField);
};

/** 系列的类目标签：透视值格式化后用 ' - ' 连接；否则系列显示名 / 列名 */
const getPivotSeriesCategoryLabel = (
    serie: BuiltSeries,
    itemsMap: ItemsMap,
): string => {
    if (serie.pivotReference?.pivotValues?.length) {
        return serie.pivotReference.pivotValues
            .map(({ field, value }) => getFormattedValue(value, field, itemsMap, true))
            .join(' - ');
    }
    return serie.name || serie.columnKey;
};

type SortedCategoryBars = {
    series: BuiltSeries[];
    categoryLabels: unknown[];
};

/**
 * 前端 `sortVerticalBarSeriesByBarTotals`：柱系列按合计排序（descending 时高→低），
 * 整体放在原来第一根柱系列的位置上，其余系列相对顺序不变。合计全为 0 视为键没解析到，返回 undefined。
 */
export const sortVerticalBarSeriesByBarTotals = ({
    series,
    dataRows,
    itemsMap,
    descending = false,
}: {
    series: BuiltSeries[];
    dataRows: Record<string, unknown>[];
    itemsMap: ItemsMap;
    descending?: boolean;
}): SortedCategoryBars | undefined => {
    if (dataRows.length === 0) return undefined;
    const barSeries = series.filter((serie) => serie.type === 'bar');
    if (barSeries.length === 0) return undefined;
    const sortedEntries = barSeries
        .map((serie, originalIndex) => ({
            serie,
            originalIndex,
            value: dataRows.reduce((acc, row) => {
                const num = toNumber(row[serie.columnKey]);
                return acc + (Number.isFinite(num) ? num : 0);
            }, 0),
            categoryLabel: getPivotSeriesCategoryLabel(serie, itemsMap),
        }))
        .sort((a, b) => {
            const diff = descending ? b.value - a.value : a.value - b.value;
            return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
        });
    if (!sortedEntries.some((entry) => entry.value !== 0)) return undefined;

    const sortedBarSeries = sortedEntries.map((entry) => entry.serie);
    const sortedBarKeys = new Set(sortedBarSeries.map((s) => s.columnKey));
    let barBlockInserted = false;
    const sortedSeries = series.reduce<BuiltSeries[]>((acc, serie) => {
        if (serie.type === 'bar' && sortedBarKeys.has(serie.columnKey)) {
            if (!barBlockInserted) {
                acc.push(...sortedBarSeries);
                barBlockInserted = true;
            }
            return acc;
        }
        acc.push(serie);
        return acc;
    }, []);
    return {
        series: sortedSeries,
        categoryLabels: sortedEntries.map((entry) => entry.categoryLabel),
    };
};

/**
 * 前端 `applyVerticalBarAxisSortSeriesData`：类目标签写进 xAxis.data 后，每个柱系列只留一个
 * `[类目, 值]` 点（值 = 单行宽表直接取列，否则为该系列合计），encode 改成下标 0 / 1。
 */
export const applyVerticalBarAxisSortSeriesData = ({
    series,
    dataRows,
    orderedCategoryLabels,
}: {
    series: BuiltSeries[];
    dataRows: Record<string, unknown>[];
    orderedCategoryLabels: unknown[];
}): Array<{ serie: BuiltSeries; inline: InlineSeriesData }> => {
    let orderedBarIndex = 0;
    return series.map((serie) => {
        if (serie.type !== 'bar') return { serie, inline: { data: [], encode: {} } };
        const categoryLabel =
            orderedBarIndex < orderedCategoryLabels.length
                ? orderedCategoryLabels[orderedBarIndex]
                : serie.name || serie.columnKey;
        orderedBarIndex += 1;
        const isSingleRowWide =
            dataRows.length === 1 && dataRows[0]?.[serie.columnKey] !== undefined;
        const value = isSingleRowWide
            ? dataRows[0]![serie.columnKey]
            : dataRows.reduce((acc, row) => acc + toNumberOrZero(row[serie.columnKey]), 0);
        return {
            serie,
            inline: {
                data: [[categoryLabel, value]],
                encode: { x: 0, y: 1, tooltip: [1], seriesName: serie.columnKey },
            },
        };
    });
};

/**
 * common `transformToPercentageStacking`：各堆叠列按所在 x（按字符串比较）的合计换算成占比（%），
 * 合计为 0 时按 1。合计按 x 覆盖写入（同一 x 多行时取最后一行），与前端一致。
 */
export const transformToPercentageStacking = <T extends Record<string, unknown>>(
    rows: T[],
    xAxisField: string,
    yFieldRefs: string[],
): T[] => {
    const totals = new Map<string, number>();
    rows.forEach((row) => {
        const xValue = String(row[xAxisField]);
        let total = 0;
        yFieldRefs.forEach((yField) => {
            const value = toNumber(row[yField]) || 0;
            total += value;
        });
        totals.set(xValue, total);
    });
    return rows.map((row) => {
        const xValue = String(row[xAxisField]);
        const total = totals.get(xValue) || 1;
        const newRow: Record<string, unknown> = { ...row };
        yFieldRefs.forEach((yField) => {
            const value = toNumber(row[yField]) || 0;
            newRow[yField] = (value / total) * 100;
        });
        return newRow as T;
    });
};

export const buildCartesianOption = (
    { chart, results, context, fontFamily }: BuildContext,
    { interactive = false }: OptionBuildOptions = {},
): OptionBuildResult => {
    const warnings: string[] = [];
    const degraded: string[] = [];

    const chartConfig = asObject(chart.chartConfig);
    if (chartConfig.type !== 'cartesian') {
        throw new ChartBuildError(
            'INVALID_CHART',
            `chartConfig.type 应为 cartesian，实际为 ${String(chartConfig.type)}`,
        );
    }
    const config = asObject(chartConfig.config);
    const layout = asObject(config.layout) as SeriesLayout;
    const eChartsConfig = asObject(config.eChartsConfig);
    const rows = results.rows as ResultRow[];
    if (rows.length === 0) {
        throw new ChartBuildError('NO_DATA', '结果为空：results.rows 为 0 行');
    }
    const rawConfigSeries = eChartsConfig.series;
    if (!Array.isArray(rawConfigSeries) || rawConfigSeries.length === 0) {
        throw new ChartBuildError(
            'INVALID_CHART',
            'eChartsConfig.series 缺失或为空',
        );
    }
    const configSeries = rawConfigSeries.filter(
        (serie): serie is Series => !!serie && typeof serie === 'object' && !(serie as Series).isFilteredOut,
    );

    const metricQueryRaw = results.metricQuery ?? chart.metricQuery;
    const metricQuery: MetricQueryLike = readMetricQuery(metricQueryRaw);
    const itemsMap: ItemsMap = buildItemsMap(results.fields, metricQueryRaw);
    const columnOrder = Array.isArray(asObject(chart.tableConfig).columnOrder)
        ? (asObject(chart.tableConfig).columnOrder as string[])
        : [];

    // ---------- X 轴字段（含前端兜底顺序）----------
    const resolved = resolveXField({
        layout,
        configSeries,
        metricQuery,
        itemsMap,
        rows,
        columnOrder,
    });
    const xField = resolved.xField;
    if (resolved.source !== 'layout.xField') {
        warnings.push(
            `layout.xField=${String(resolved.replaced)} 不可用，按前端兜底规则改用 ${xField}（来源：${resolved.source}）`,
        );
    }

    // 透视维度：pivotConfig.columns 里在 metricQuery.dimensions 中的（usePivotDimensions）
    const pivotKeys = resolvePivotKeys(
        chart.pivotConfig as Record<string, unknown> | undefined,
        metricQueryRaw ? metricQuery : undefined,
        itemsMap,
    );

    const baselineFieldIds = layout.baselineFieldIds ?? [];
    const baselinePivotedFields = new Set<string>(
        baselineFieldIds.filter((field) =>
            configSeries.some(
                (serie) =>
                    serie.encode?.yRef?.field === field &&
                    hasPivotValues(serie.encode.yRef),
            ),
        ),
    );

    // ---------- 运行时系列（getEchartsSeries：合并基准线 → 过滤 hidden）----------
    let series: BuiltSeries[] = prepareCartesianSeries({
        configSeries,
        layout,
        pivotKeys,
        itemsMap,
        baselinePivotedFields,
    });
    if (series.length === 0) {
        throw new ChartBuildError('INVALID_CHART', '所有系列都是 hidden 或 isFilteredOut');
    }

    series.forEach((serie) => {
        if (!itemsMap[serie.yField]) {
            warnings.push(`字段 ${serie.yField} 不在 results.fields 中，按默认数字格式化`);
        }
    });

    // ---------- 数据集（getPlottedData → getResultValueArray）----------
    const specs: SeriesSpec[] = series.map((serie) => ({
        series: serie.spec,
        columnKey: serie.columnKey,
        yField: serie.yField,
        pivotValues: serie.mergedBaseline
            ? undefined
            : (serie.pivotReference?.pivotValues ?? undefined),
        mergedBaseline: serie.mergedBaseline,
    }));
    const dataset = buildWideDataset({ rows, xField, specs });
    const isEmptyXAxis = xField === EMPTY_X_AXIS;
    const datasetRows: Record<string, unknown>[] = isEmptyXAxis
        ? dataset.rows.map((row) => ({ ...row, [EMPTY_X_AXIS]: ' ' }))
        : dataset.rows;
    const minsAndMaxes = getDatasetMinsAndMaxes(datasetRows);

    // ---------- 轴（getEchartAxes；行排序的自定义范围要读 axes.xAxis[0]）----------
    const flipAxes = !!layout.flipAxes;
    const xAxisConfig = eChartsConfig.xAxis as AxisConfig[] | undefined;
    const yAxisConfig = eChartsConfig.yAxis as AxisConfig[] | undefined;
    // 翻转图左侧类目轴的取值顺序：dataset 行按首次出现去重（resolveFlipAxesCategoryAxisData）
    const flipAxesCategoryValues: unknown[] = [];
    if (flipAxes && !isEmptyXAxis) {
        const seen = new Set<string>();
        datasetRows.forEach((row) => {
            const value = row[xField];
            if (value === undefined || value === null) return;
            const key = String(value);
            if (seen.has(key)) return;
            seen.add(key);
            flipAxesCategoryValues.push(value);
        });
    }
    const axes = buildAxes({
        itemsMap,
        layout: {
            flipAxes,
            xField,
            yField: layout.yField,
            showGridX: layout.showGridX,
            showGridY: layout.showGridY,
            showXAxis: layout.showXAxis,
            showYAxis: layout.showYAxis,
        },
        configSeries,
        visibleSeries: series.map((serie) => ({
            yAxisIndex: serie.spec.yAxisIndex,
            type: serie.spec.type ?? '',
            yField: serie.yField,
        })),
        rows,
        minsAndMaxes,
        xAxisConfig,
        yAxisConfig,
        stack100: layout.stack === 'stack100',
        flipAxesCategoryData: flipAxesCategoryValues,
    });

    // ---------- 行排序 `sortedResults` ----------
    const xFieldId = flipAxes ? layout.yField?.[0] : xField;
    let dataRows = datasetRows;
    const xItem = xFieldId ? itemsMap[xFieldId] : undefined;
    const xAxis0 = axes.xAxis[0] as { min?: unknown; max?: unknown };
    const hasCustomRange =
        (xAxis0.min !== undefined || xAxis0.max !== undefined) &&
        (typeof xAxis0.min === 'string' || typeof xAxis0.max === 'string');
    if (hasCustomRange && xFieldId) {
        dataRows = dataRows.filter((row) => {
            const value = row[xFieldId];
            if (!value) return true;
            return typeof xAxis0.min !== 'string' || (value as string | number) > xAxis0.min;
        });
        if (dataRows.length === 0) {
            throw new ChartBuildError(
                'NO_DATA',
                `结果为空：按 X 轴自定义范围（min=${String(xAxis0.min)}）过滤后为 0 行`,
            );
        }
    }
    const sortedByXFirst = metricQuery.sorts?.[0]?.fieldId === xFieldId;
    const hasStackTotal = configSeries.some((s) => s.stackLabel?.show);
    if (xFieldId && !sortedByXFirst && !hasStackTotal) {
        if (xItem && isCustomDimension(xItem)) {
            dataRows = [...dataRows].sort((a, b) => {
                if (typeof a[xFieldId] === 'string' && typeof b[xFieldId] === 'string') {
                    return (
                        parseInt(String(a[xFieldId]).split('-')[0] ?? '') -
                        parseInt(String(b[xFieldId]).split('-')[0] ?? '')
                    );
                }
                return 0;
            });
        } else if (
            xItem &&
            isDimension(xItem) &&
            [DimensionType.DATE, DimensionType.TIMESTAMP].includes(xItem.type)
        ) {
            dataRows = [...dataRows].sort((a, b) => {
                if (typeof a[xFieldId] === 'string' && typeof b[xFieldId] === 'string') {
                    return a[xFieldId] < b[xFieldId] ? -1 : a[xFieldId] > b[xFieldId] ? 1 : 0;
                }
                return 0;
            });
        }
    }

    // ---------- 按值排序系列（堆叠柱 / 折线）与图例顺序 ----------
    const totals = getSeriesTotals(dataRows, series);
    let stackSortLegendData: string[] | undefined;
    let seriesSortLegendData: string[] | undefined;

    const stackDirection = getSortDirection(configSeries, 'stackSeriesSortByValue');
    if (stackDirection && dataRows.length > 0) {
        const sorted = sortStackedBarSeriesByValue(series, totals, stackDirection);
        stackSortLegendData = sorted
            .filter((s) => !s.isBaseline)
            .map((s) => s.name)
            .filter((name) => name.length > 0);
        series = reverseStackedBarSeriesForPaint(sorted);
    }
    const lineDirection = getSortDirection(configSeries, 'seriesSortByValue');
    if (lineDirection && dataRows.length > 0) {
        seriesSortLegendData = sortLineSeriesByValue(series, totals, lineDirection)
            .filter((s) => s.type === 'line' && !s.isBaseline)
            .map((s) => s.name)
            .filter((name) => name.length > 0);
        series = sortLineSeriesByValue(series, totals, lineDirection);
    }
    const valueSortLegendData = mergeValueSortLegendData(
        series,
        stackSortLegendData,
        seriesSortLegendData,
    );

    // ---------- bar_totals ----------
    const xAxis0Config = xAxisConfig?.[0];
    const isBarTotals = xAxis0Config?.sortType === 'bar_totals';
    let barTotalsSeries: SortedCategoryBars | undefined;
    if (
        isBarTotals &&
        !flipAxes &&
        shouldInjectSeriesCategoryAxis({ flipAxes, xField, pivotKeys, series })
    ) {
        // 竖图 Shape B：升降序直接烘进系列 / 类目顺序（不再依赖 xAxis.inverse）
        const descending = !!xAxis0Config?.inverse;
        barTotalsSeries = sortVerticalBarSeriesByBarTotals({
            series,
            dataRows,
            itemsMap,
            descending,
        });
        if (barTotalsSeries) series = barTotalsSeries.series;
    }
    if (isBarTotals && xField) {
        // `sortedResultsByTotals`：按堆叠合计排类目（升序；升降序由 inverse 配置决定）
        const axis = flipAxes ? axes.yAxis[0] : axes.xAxis[0];
        if (axis && axis.type === 'category') {
            const stackTotals = new Map<unknown, number>();
            dataRows.forEach((row) => {
                const key = row[xField];
                const total = series.reduce(
                    (acc, s) => acc + toNumberOrZero(row[s.columnKey]),
                    0,
                );
                stackTotals.set(key, (stackTotals.get(key) ?? 0) + total);
            });
            dataRows = [...dataRows].sort(
                (a, b) =>
                    (stackTotals.get(a[xField]) ?? 0) - (stackTotals.get(b[xField]) ?? 0),
            );
        } else {
            warnings.push('bar_totals 只支持类目轴，当前图表按默认顺序渲染');
        }
    }

    // ---------- stack100 换算（`transformToPercentageStacking`）----------
    // 换算前先采集原始值：interactive 的 tooltip 要显示「百分比 + 实际值」
    // （common `createStack100TooltipFormatter`，见 tooltip.ts）。
    const stack100 = layout.stack === 'stack100';
    let stack100OriginalValues: Stack100OriginalValues | undefined;
    if (stack100 && xField) {
        const stackedColumns = series.filter((s) => s.validStack).map((s) => s.columnKey);
        stack100OriginalValues = buildStack100OriginalValues({
            rows: dataRows,
            xField,
            stackedColumns,
            itemsMap,
        });
        dataRows = transformToPercentageStacking(dataRows, xField, stackedColumns);
    }

    // 模板 tooltip（`eChartsConfig.tooltip`）只影响交互：离线静态路径不产出 tooltip，
    // 但 interactive 分支实际展示的是通用表格（前端会渲染模板 + DOMPurify —— 见 tooltip.ts 头注释），
    // 所以这里如实记 degraded（不影响 golden：golden 只比 body）。
    const tooltipTemplate = eChartsConfig.tooltip;
    const hasTooltipTemplate =
        typeof tooltipTemplate === 'string'
            ? tooltipTemplate.length > 0
            : tooltipTemplate !== undefined && tooltipTemplate !== null;
    if (hasTooltipTemplate) degraded.push('tooltipTemplate');

    // ---------- 取色 ----------
    const colorPalette = resolvePalette(chart.colorPalette);
    const metadata = readMetadata(chart.metadata, config.metadata);
    const resolveColor = createSeriesColorResolver({
        itemsMap,
        metadata,
        colorPalette,
        allSeries: configSeries.map((serie) => ({
            encode: { yRef: serie.encode?.yRef },
        })),
    });
    series = series.map((serie) => ({
        ...serie,
        color: resolveColor({
            color: serie.spec.color,
            pivotReference: serie.pivotReference,
            encode: { yRef: serie.spec.encode.yRef },
        }),
    }));

    // ---------- 图例（mergeLegendSettings）----------
    const legend = mergeLegendSettings(
        eChartsConfig.legend as Parameters<typeof mergeLegendSettings>[0] | undefined,
        series,
        valueSortLegendData,
    );

    // ---------- grid（currentGrid：翻转图按类目标签宽度手动留白）----------
    const gridConfig = removeEmptyProperties(
        eChartsConfig.grid as Record<string, unknown> | undefined,
    );
    const grid: Record<string, unknown> = { ...DEFAULT_GRID, ...gridConfig };
    const gridLeft = String(grid.left ?? '');
    const gridRight = String(grid.right ?? '');
    const baseLeftPadding = parseInt(gridLeft.replace('px', ''), 10) || 25;
    const defaultLeftPadding = baseLeftPadding + AXIS_LABEL_GAP;
    const showYAxis = layout.showYAxis !== undefined ? layout.showYAxis : true;
    const flipAxesLeftYAxisLayout = getFlipAxesLeftYAxisLayoutConfig({
        categoryValues: flipAxesCategoryValues,
        axisTitle: getFlipAxesLeftAxisTitle({
            showYAxis,
            flipAxes,
            yAxisConfiguration: flipAxes ? xAxisConfig : yAxisConfig,
        }),
        showYAxis,
    });
    const useManualFlipAxesLeftPadding = flipAxes && flipAxesCategoryValues.length > 0;
    const resolvedLeftPadding = useManualFlipAxesLeftPadding
        ? Math.max(defaultLeftPadding, flipAxesLeftYAxisLayout.gridLeft)
        : defaultLeftPadding;
    const finalGrid: Record<string, unknown> = {
        ...grid,
        containLabel: useManualFlipAxesLeftPadding
            ? false
            : flipAxes && layout.xField
              ? true
              : grid.containLabel,
        left: gridLeft.includes('px') ? `${resolvedLeftPadding}px` : grid.left,
        right: gridRight.includes('px')
            ? `${parseInt(gridRight.replace('px', ''), 10) + AXIS_LABEL_GAP}px`
            : grid.right,
    };

    // ---------- 堆叠合计系列 ----------
    const stackTotals = getStackTotalSeries(dataRows, series, xField, itemsMap, flipAxes);

    // ---------- 系列项 ----------
    const inlineBySerie = new Map<string, InlineSeriesData>();
    if (barTotalsSeries) {
        applyVerticalBarAxisSortSeriesData({
            series,
            dataRows,
            orderedCategoryLabels: barTotalsSeries.categoryLabels,
        }).forEach(({ serie, inline }) => {
            if (inline.data.length > 0) inlineBySerie.set(serie.columnKey, inline);
        });
    }
    const metricItemForInline = layout.yField?.[0] ? itemsMap[layout.yField[0]] : undefined;
    const echartsSeries = series.map((serie) => {
        const inline = inlineBySerie.get(serie.columnKey);
        const item = toEchartsSeries(serie, { xField, flipAxes }, inline);
        if (inline && serie.label && metricItemForInline) {
            const metricItem = metricItemForInline;
            item.label = {
                ...(serie.spec.label ?? {}),
                show: true,
                position: serie.label.position,
                formatter: (params: { value?: unknown }) => {
                    const rawValue = Array.isArray(params.value)
                        ? params.value[1]
                        : (params.value as { value?: unknown[] } | undefined)?.value?.[1];
                    return seriesValueFormatter(metricItem, rawValue);
                },
            };
        }
        return item;
    });

    // ---------- 类目轴 data 注入 ----------
    const xAxis = axes.xAxis.map((axis, index) => {
        const canInject =
            index === 0 &&
            !flipAxes &&
            axis.type === 'category' &&
            !!barTotalsSeries &&
            barTotalsSeries.categoryLabels.length > 0;
        if (!canInject) return axis;
        return {
            ...axis,
            data: barTotalsSeries!.categoryLabels,
            // 类目顺序已经是视觉上的从左到右（含降序），清掉 inverse 以免 ECharts 再翻一次
            inverse: false,
            axisLabel: {
                ...(typeof axis.axisLabel === 'object' && axis.axisLabel ? axis.axisLabel : {}),
                show: true,
                hideOverlap: false,
                interval: 0,
            },
            axisTick: { show: true, alignWithLabel: true },
        };
    });
    // 翻转图类目轴 data 的顺序 = 最终数据行的顺序（bar_totals 按合计排过序；留白只看最长标签，与顺序无关）
    const flipAxesSortedCategoryValues: unknown[] = [];
    if (flipAxes && flipAxesCategoryValues.length > 0 && xField in (dataRows[0] ?? {})) {
        const seen = new Set<string>();
        dataRows.forEach((row) => {
            const value = row[xField];
            if (value === undefined || value === null) return;
            const key = String(value);
            if (seen.has(key)) return;
            seen.add(key);
            flipAxesSortedCategoryValues.push(value);
        });
    }
    const yAxis = axes.yAxis.map((axis, index) => {
        const canInject =
            index === 0 &&
            flipAxes &&
            axis.type === 'category' &&
            flipAxesSortedCategoryValues.length > 0;
        if (!canInject) return axis;
        return {
            ...axis,
            data: flipAxesSortedCategoryValues,
            axisLabel: {
                ...(typeof axis.axisLabel === 'object' && axis.axisLabel ? axis.axisLabel : {}),
                show: true,
                hideOverlap: false,
                interval: 0,
            },
            axisTick: { show: true, alignWithLabel: true },
        };
    });

    const option: Record<string, unknown> = {
        xAxis,
        yAxis,
        useUTC: true,
        series: [...echartsSeries, ...stackTotals],
        animation: false,
        legend,
        dataset: { id: 'lightdashResults', source: dataRows },
        grid: finalGrid,
        textStyle: fontFamily ? { fontFamily } : {},
        // 颜色逐系列显式给出，这里给空表避免 ECharts 默认配色
        color: [],
        // 浏览器交互才补 tooltip（静态路径保持没有该键，逐字节不变）
        ...(interactive
            ? {
                  tooltip: buildCartesianTooltip({
                      itemsMap,
                      series,
                      valueSortLegendData,
                      flipAxes,
                      stack100OriginalValues,
                      stack100XField: stack100 ? xField : undefined,
                      stack100Fallback: stack100 && !stack100OriginalValues,
                  }),
              }
            : {}),
    };

    if (
        interactive &&
        stack100 &&
        !stack100OriginalValues &&
        !degraded.includes('tooltipStack100')
    ) {
        // 退路：拿不到换算前的原始行，tooltip 只能给百分比（带 `%` 后缀）
        degraded.push('tooltipStack100');
    }

    const expectedPoints = series.reduce(
        (acc, serie) => acc + (dataset.validPoints[serie.columnKey] ?? 0),
        0);

    if (context.minimal) {
        option.backgroundColor = 'transparent';
    }

    return {
        option,
        expectedPoints,
        explainEmpty:
            expectedPoints > 0
                ? undefined
                : () =>
                      explainEmptyCartesian({
                          rows,
                          xField,
                          dataset,
                          series,
                          itemsMap,
                      }),
        degraded,
        warnings,
    };
};
