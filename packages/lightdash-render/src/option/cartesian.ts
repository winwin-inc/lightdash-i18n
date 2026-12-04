/**
 * cartesian chartConfig → ECharts option。规则来源：调研结论 §1 + fe/hooks/echarts/useEchartsCartesianConfig.ts
 * （主流程 :4185-5479）。数据流：
 *   配置系列 → applyStackFromLayout / 过滤 hidden / 合并基准线 → 数据列（长表按 x + pivotValues 展开）
 *   → 行排序（已按 x 排序则保持；日期维度按字符串排序）→ stack100 换算 → 值排序（系列 + 图例）
 *   → bar_totals 行排序 → 取色 → 轴 / 图例 / grid → option
 */
import {
    DimensionType,
    isDimension,
    isCustomDimension,
    type ItemsMap,
    type ResultRow,
    type Series,
} from '../common';
import { buildItemsMap, readMetricQuery, type MetricQueryLike } from './format';
import {
    resolvePalette,
    createSeriesColorResolver,
    readMetadata,
} from './colors';
import {
    buildWideDataset,
    hasPivotValues,
    type SeriesSpec,
} from './pivot';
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
} from './series';
import {
    buildAxes,
    getAxisTypeFromField,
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

export type OptionBuildResult = {
    option: Record<string, unknown>;
    expectedPoints: number;
    degraded: string[];
    warnings: string[];
};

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
        Object.entries(obj ?? {}).filter(
            ([, value]) => value !== undefined && value !== '',
        ),
    );

export const buildCartesianOption = ({
    chart,
    results,
    context,
    fontFamily,
}: BuildContext): OptionBuildResult => {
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
    const xField = layout.xField;

    const rows = results.rows as ResultRow[];
    if (!xField) {
        throw new ChartBuildError('INVALID_CHART', 'layout.xField 缺失');
    }
    if (rows.length === 0) {
        throw new ChartBuildError('EMPTY_RENDER', 'results.rows 为空');
    }
    if (!(xField in rows[0]!)) {
        throw new ChartBuildError(
            'MISSING_FIELD',
            `layout.xField=${xField} 不在 results.rows 里`,
        );
    }
    const rawConfigSeries = eChartsConfig.series;
    if (!Array.isArray(rawConfigSeries) || rawConfigSeries.length === 0) {
        throw new ChartBuildError(
            'INVALID_CHART',
            'eChartsConfig.series 缺失或为空',
        );
    }
    const configSeries = rawConfigSeries as Series[];

    const metricQueryRaw = results.metricQuery ?? chart.metricQuery;
    const metricQuery: MetricQueryLike = readMetricQuery(metricQueryRaw);
    const itemsMap: ItemsMap = buildItemsMap(results.fields, metricQueryRaw);

    // 透视维度：pivotConfig.columns 里在 fields 中存在的
    const pivotColumns = Array.isArray(
        (chart.pivotConfig as Record<string, unknown> | undefined)?.columns,
    )
        ? ((chart.pivotConfig as { columns: unknown[] }).columns as string[])
        : [];
    const pivotKeys = pivotColumns.filter((id) => itemsMap[id] !== undefined);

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

    let series: BuiltSeries[] = prepareCartesianSeries({
        configSeries,
        layout,
        pivotKeys,
        itemsMap,
        baselinePivotedFields,
    });
    if (series.length === 0) {
        throw new ChartBuildError('INVALID_CHART', '所有系列都是 hidden');
    }

    series.forEach((serie) => {
        if (!itemsMap[serie.yField]) {
            warnings.push(
                `字段 ${serie.yField} 不在 results.fields 中，按默认数字格式化`,
            );
        }
    });

    // ---------- 数据集 ----------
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
    let dataRows = dataset.rows;

    // ---------- 行排序（`sortedResults`）----------
    const xItem = itemsMap[xField];
    const xAxisConfig = eChartsConfig.xAxis as AxisConfig[] | undefined;
    const sortedByXFirst = metricQuery.sorts?.[0]?.fieldId === xField;
    const hasStackTotal = configSeries.some((s) => s.stackLabel?.show);
    if (!sortedByXFirst && !hasStackTotal) {
        if (xItem && isCustomDimension(xItem)) {
            dataRows = [...dataRows].sort((a, b) => {
                if (typeof a[xField] === 'string' && typeof b[xField] === 'string') {
                    return (
                        parseInt(String(a[xField]).split('-')[0] ?? '') -
                        parseInt(String(b[xField]).split('-')[0] ?? '')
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
                if (typeof a[xField] === 'string' && typeof b[xField] === 'string') {
                    return a[xField] < b[xField] ? -1 : a[xField] > b[xField] ? 1 : 0;
                }
                return 0;
            });
        }
    }
    // 自定义范围（字符串 min）时只保留大于 min 的行（前端 `hasCustomRange`）
    const xAxis0 = xAxisConfig?.[0];
    if (
        (xAxis0?.min !== undefined || xAxis0?.max !== undefined) &&
        (typeof xAxis0?.min === 'string' || typeof xAxis0?.max === 'string') &&
        typeof xAxis0?.min === 'string'
    ) {
        dataRows = dataRows.filter((row) => {
            const value = row[xField];
            if (value === undefined || value === null) return true;
            return (
                typeof value === 'string' || typeof value === 'number'
                    ? value
                    : String(value)
            ) > xAxis0.min!;
        });
    }

    // ---------- 值排序（系列 + 图例）----------
    const totals = getSeriesTotals(dataRows, series);
    let stackSortLegendData: string[] | undefined;
    let seriesSortLegendData: string[] | undefined;

    const stackDirection = getSortDirection(configSeries, 'stackSeriesSortByValue');
    if (stackDirection) {
        const sorted = sortStackedBarSeriesByValue(series, totals, stackDirection);
        stackSortLegendData = sorted
            .filter((s) => !s.isBaseline)
            .map((s) => s.name)
            .filter((name) => name.length > 0);
        series = reverseStackedBarSeriesForPaint(sorted);
    }
    const lineDirection = getSortDirection(configSeries, 'seriesSortByValue');
    if (lineDirection) {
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

    // ---------- bar_totals：按堆叠合计排类目（`sortedResultsByTotals`）----------
    const stack100 = layout.stack === 'stack100';
    if (xAxis0?.sortType === 'bar_totals') {
        degraded.push('bar_totals');
        const categoryField = layout.flipAxes ? layout.yField?.[0] : xField;
        const categoryItem = categoryField ? itemsMap[categoryField] : undefined;
        if (
            categoryItem &&
            getAxisTypeFromField(categoryItem) === 'category' &&
            !layout.flipAxes
        ) {
            const totalsByCategory = new Map<unknown, number>();
            dataRows.forEach((row) => {
                const key = row[xField];
                const total = series.reduce(
                    (acc, s) => acc + toNumberOrZero(row[s.columnKey]),
                    0,
                );
                totalsByCategory.set(key, (totalsByCategory.get(key) ?? 0) + total);
            });
            dataRows = [...dataRows].sort(
                (a, b) =>
                    (totalsByCategory.get(a[xField]) ?? 0) -
                    (totalsByCategory.get(b[xField]) ?? 0),
            );
        } else {
            warnings.push(
                'bar_totals 只支持类目 X 轴，当前图表按默认顺序渲染',
            );
        }
    }

    // ---------- stack100 换算（`transformToPercentageStacking`）----------
    if (stack100) {
        degraded.push('stack100');
        const stackedColumns = series
            .filter((s) => s.validStack)
            .map((s) => s.columnKey);
        dataRows = dataRows.map((row) => {
            const total = stackedColumns.reduce(
                (acc, key) => acc + toNumberOrZero(row[key]),
                0,
            );
            const safeTotal = total || 1;
            const out: Record<string, unknown> = { ...row };
            stackedColumns.forEach((key) => {
                out[key] = (toNumberOrZero(row[key]) / safeTotal) * 100;
            });
            return out;
        });
    }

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

    // ---------- 轴 / 图例 / grid ----------
    const yAxisConfig = eChartsConfig.yAxis as AxisConfig[] | undefined;
    const axes = buildAxes({
        itemsMap,
        layout: {
            flipAxes: layout.flipAxes,
            xField,
            yField: layout.yField,
            showGridX: layout.showGridX,
            showGridY: layout.showGridY,
            showXAxis: layout.showXAxis,
            showYAxis: layout.showYAxis,
        },
        configSeries,
        rows,
        xAxisConfig,
        yAxisConfig,
        stack100,
    });

    const legend = mergeLegendSettings(
        eChartsConfig.legend as
            | Parameters<typeof mergeLegendSettings>[0]
            | undefined,
        series,
        valueSortLegendData,
    );

    const gridConfig = removeEmptyProperties(
        eChartsConfig.grid as Record<string, unknown> | undefined,
    );
    const grid: Record<string, unknown> = { ...DEFAULT_GRID, ...gridConfig };
    const addGap = (value: unknown): unknown => {
        if (typeof value === 'string' && value.includes('px')) {
            return `${(parseInt(value.replace('px', ''), 10) || 0) + 20}px`;
        }
        return value;
    };
    grid.left = addGap(grid.left);
    grid.right = addGap(grid.right);

    // ---------- 堆叠合计系列 ----------
    const stackTotals = getStackTotalSeries(dataRows, series, xField, itemsMap);
    if (stackTotals.length > 0) degraded.push('stackLabel');

    // ---------- degraded 标记（用到的 P1 配置）----------
    if (layout.flipAxes) degraded.push('flipAxes');
    if (series.some((s) => s.yAxisIndex === 1)) degraded.push('yAxisIndex');
    if (baselineFieldIds.length > 0) degraded.push('baselineFieldIds');
    if (series.some((s) => s.markLine)) degraded.push('markLine');
    if (typeof eChartsConfig.tooltip === 'string' && eChartsConfig.tooltip) {
        degraded.push('tooltipTemplate');
    }

    const flipAxes = !!layout.flipAxes;
    const option: Record<string, unknown> = {
        xAxis: axes.xAxis,
        yAxis: axes.yAxis,
        useUTC: true,
        series: [
            ...series.map((serie) => toEchartsSeries(serie, { xField, flipAxes })),
            ...stackTotals,
        ],
        animation: false,
        legend,
        dataset: { id: 'lightdashResults', source: dataRows },
        grid,
        textStyle: fontFamily ? { fontFamily } : {},
        // 颜色逐系列显式给出，这里给空表避免 ECharts 默认配色
        color: [],
    };

    const expectedPoints = series.reduce(
        (acc, serie) => acc + (dataset.validPoints[serie.columnKey] ?? 0),
        0,
    );

    if (context.minimal) {
        option.backgroundColor = 'transparent';
    }

    return { option, expectedPoints, degraded, warnings };
};
