import {
    assertUnreachable,
    ChartType,
    FeatureFlags,
    isDimension,
    type ApiErrorDetail,
    type ChartConfig,
    type DashboardFilters,
    type Explore,
    type ItemsMap,
    type MetricQuery,
    type ParametersValuesMap,
    type PivotValue,
    type Series,
    type StackType,
    type TableCalculationMetadata,
} from '@lightdash/common';
import type EChartsReact from 'echarts-for-react';
import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type FC,
    type RefObject,
} from 'react';
import { type CartesianTypeOptions } from '../../hooks/cartesianChartConfig/useCartesianChartConfig';
import { type EChartSeries } from '../../hooks/echarts/useEchartsCartesianConfig';
import { lookupSyncedColor } from '../../hooks/useChartColorConfig/colorSyncKeys';
import {
    assignVisibleChartColors,
    createChartColorAllocator,
    resolveSyncedHashColor,
} from '../../hooks/useChartColorConfig/hashColorAssignment';
import { type SeriesLike } from '../../hooks/useChartColorConfig/types';
import { useChartColorConfig } from '../../hooks/useChartColorConfig/useChartColorConfig';
import {
    calculateSeriesLikeIdentifier,
    getBaselineUserColor,
    getFallbackSeriesColors,
    getSortedSeriesIdentifiersForColor,
    isGroupedSeries,
} from '../../hooks/useChartColorConfig/utils';
import {
    useFeatureFlag,
    useFeatureFlagEnabled,
} from '../../hooks/useFeatureFlagEnabled';
import usePivotDimensions, {
    resolvePivotDimensionsPropagation,
} from '../../hooks/usePivotDimensions';
import { type InfiniteQueryResults } from '../../hooks/useQueryResults';
import { useRegisterDashboardVisibleColorKeys } from '../../providers/DashboardChartColorSync/useDashboardChartColorSync';
import { type EchartSeriesClickEvent } from '../SimpleChart';
import VisualizationBigNumberConfig from './VisualizationBigNumberConfig';
import VisualizationCartesianConfig from './VisualizationConfigCartesian';
import VisualizationConfigFunnel from './VisualizationConfigFunnel';
import VisualizationPieConfig from './VisualizationConfigPie';
import VisualizationTableConfig from './VisualizationConfigTable';
import VisualizationTreemapConfig from './VisualizationConfigTreemap';
import VisualizationCustomConfig from './VisualizationCustomConfig';
import { collectVisibleColorKeys } from './collectVisibleColorKeys';
import Context, { type TablePaginationState } from './context';
import { type VisualizationConfig } from './types';
import { type useVisualizationContext } from './useVisualizationContext';

const EMPTY_COLOR_MAP: Record<string, string> = {};

/* ------------------------------------------------------------------------
 * 开发期颜色同步诊断（仅 import.meta.env.DEV 生效，生产构建会被 tree-shake）
 *
 * 用浏览器控制台检查 `window.__msyColorSync`：
 * - useHashBased：本图是否真的参与了看板颜色同步
 * - paletteSize / visibleKeys / assignments：本图色表实际覆盖了哪些系列名
 * - renderedSeriesCount / skippedFilteredOutCount：CARTESIAN 容量口径自检——
 *   visibleKeys 明显多于渲染系列数说明 stale key 又混进来了
 * - misses：取色时在色表里找不到、已回退到无避让哈希（会造成同图撞色）的系列名
 * --------------------------------------------------------------------- */
type ColorSyncDebugPayload = {
    useHashBased: boolean;
    paletteSize: number;
    visibleKeys: string[];
    /** 过滤 isFilteredOut 后真正渲染的系列数（CARTESIAN；其他图为 null） */
    renderedSeriesCount: number | null;
    /** 被 isFilteredOut 跳过的历史 pivot 系列数（CARTESIAN；其他图为 null） */
    skippedFilteredOutCount: number | null;
    assignments: Record<string, string>;
    misses: string[];
};

const colorSyncMisses = new Set<string>();

const recordColorSyncMiss = (identifier: string): void => {
    if (colorSyncMisses.size < 200) colorSyncMisses.add(identifier);
};

const publishColorSyncDebug = (
    payload: Omit<ColorSyncDebugPayload, 'misses'>,
): void => {
    (globalThis as unknown as Record<string, unknown>).__msyColorSync = {
        ...payload,
        misses: [...colorSyncMisses],
    };
};

export type VisualizationProviderProps = {
    minimal?: boolean;
    isDashboard?: boolean;
    /** Explore 编辑模式；未传视为查看模式 */
    isEditMode?: boolean;
    /** 看板 tile uuid：本地列宽按 tile 隔离 */
    tileUuid?: string;
    chartConfig: ChartConfig;
    initialPivotDimensions: string[] | undefined;
    unsavedMetricQuery?: MetricQuery;
    /** 图表错误诊断用：当前 explore（编译后的字段宇宙） */
    explore?: Explore | null;
    resultsData: InfiniteQueryResults & {
        metricQuery?: MetricQuery;
        fields?: ItemsMap;
    };
    parameters?: ParametersValuesMap;
    isLoading: boolean;
    columnOrder: string[];
    onSeriesContextMenu?: (
        e: EchartSeriesClickEvent,
        series: EChartSeries[],
    ) => void;
    onChartTypeChange?: (value: ChartType) => void;
    onChartConfigChange?: (value: ChartConfig) => void;
    onPivotDimensionsChange?: (value: string[] | undefined) => void;
    pivotTableMaxColumnLimit: number;
    savedChartUuid?: string;
    dashboardFilters?: DashboardFilters;
    invalidateCache?: boolean;
    colorPalette: string[];
    tableCalculationsMetadata?: TableCalculationMetadata[];
    setEchartsRef?: (ref: RefObject<EChartsReact | null>) => void;
    computedSeries?: Series[];
    apiErrorDetail?: ApiErrorDetail | null;
    dashboardSlug?: string;
    dashboardName?: string;
    /** Dashboard uuid 全局唯一，slug 只在项目内唯一 */
    dashboardUuid?: string;
    /** 当为 true 时，使用哈希分配颜色，相同 identifier 获得相同颜色 */
    useHashBased?: boolean;
    /** 看板级系列手配色，跨 Tab 预取后传入 */
    manualColorMap?: Record<string, string>;
    /** 看板已知系列分配到的颜色（不含运行时追加的未知名） */
    knownHashAssignments?: Record<string, string>;
    /** 看板已知系列 + 筛选后追加未知名的合并色表 */
    hashAssignments?: Record<string, string>;
    tablePagination?: TablePaginationState;
};

const VisualizationProvider: FC<
    React.PropsWithChildren<VisualizationProviderProps>
> = ({
    minimal = false,
    isDashboard = false,
    isEditMode = false,
    tileUuid,
    initialPivotDimensions,
    resultsData,
    isLoading,
    columnOrder,
    pivotTableMaxColumnLimit,
    chartConfig,
    onChartConfigChange,
    onSeriesContextMenu,
    onChartTypeChange,
    onPivotDimensionsChange,
    children,
    savedChartUuid,
    dashboardFilters,
    invalidateCache,
    colorPalette,
    tableCalculationsMetadata,
    setEchartsRef,
    computedSeries,
    apiErrorDetail,
    parameters,
    unsavedMetricQuery,
    explore,
    dashboardSlug,
    dashboardName,
    dashboardUuid,
    useHashBased = false,
    knownHashAssignments = EMPTY_COLOR_MAP,
    hashAssignments = EMPTY_COLOR_MAP,
    tablePagination,
}) => {
    const itemsMap = useMemo(() => {
        const metricOverrides = resultsData?.metricQuery?.metricOverrides;
        const resultItemsMap = resultsData?.fields;

        if (!metricOverrides) return resultItemsMap;

        return Object.fromEntries(
            Object.entries(resultItemsMap || {}).map(([key, value]) => {
                if (!metricOverrides?.[key]) return [key, value];
                const itemWithoutLegacyFormat = omit(value, [
                    'format',
                    'round',
                ]);
                return [
                    key,
                    {
                        ...itemWithoutLegacyFormat,
                        ...metricOverrides[key],
                    },
                ];
            }),
        );
    }, [resultsData]);

    const chartRef = useRef<EChartsReact | null>(null);
    useEffect(() => {
        if (setEchartsRef)
            setEchartsRef(chartRef as RefObject<EChartsReact | null>);
    }, [chartRef, setEchartsRef]);
    const [lastValidResultsData, setLastValidResultsData] = useState<
        InfiniteQueryResults & { metricQuery?: MetricQuery; fields?: ItemsMap }
    >();

    const { data: useSqlPivotResults } = useFeatureFlag(
        FeatureFlags.UseSqlPivotResults,
    );

    // 校验透视维度用的 metricQuery 优先取当前 resultsData 的（挂载时即已就绪），
    // 再回退到上一份有效结果：看板 tile 在结果就绪后才挂载，若只用
    // lastValidResultsData（effect 里才写入、晚一帧），首帧 pivotKeys 会是
    // undefined，重建 effect 以非透视形态跑一次，把保存的 pivot 系列整体丢弃。
    const { validPivotDimensions, dirtyPivotDimensions, setPivotDimensions } =
        usePivotDimensions(
            initialPivotDimensions,
            useSqlPivotResults?.enabled
                ? unsavedMetricQuery ??
                      resultsData?.metricQuery ??
                      lastValidResultsData?.metricQuery
                : resultsData?.metricQuery ?? lastValidResultsData?.metricQuery,
        );

    const setChartType = useCallback(
        (value: ChartType) => onChartTypeChange?.(value),
        [onChartTypeChange],
    );

    // 容量口径见 collectVisibleColorKeys：只统计真正渲染的系列 +
    // pivotDetails 去重补齐。依赖保持原有三项，不要增删。
    const {
        keys: visibleColorKeys,
        renderedSeriesCount,
        skippedFilteredOutCount,
    } = useMemo(
        () =>
            collectVisibleColorKeys({
                chartConfig,
                computedSeries,
                resultsData,
            }),
        [chartConfig, computedSeries, resultsData],
    );

    const registerVisibleColorKeys = useRegisterDashboardVisibleColorKeys();

    // 把本图可见名注册进看板级追加表；ECharts 与 Vega 通道共用同一份表。
    // 追加表只增不改已有 key；同一批次的分配在 appendDashboardUnknownHashColors
    // 内按 UTF-16 排序后进行，与注册顺序无关。
    useLayoutEffect(() => {
        if (!useHashBased) return;
        registerVisibleColorKeys(visibleColorKeys);
    }, [registerVisibleColorKeys, useHashBased, visibleColorKeys]);

    /**
     * 本图色表（ECharts 通道）= 以看板合并表为唯一取色来源（assignVisibleChartColors）：
     * 看板合并表（known + 运行时追加，见 DashboardChartColorSyncProvider 的
     * hashAssignments，且经 dedupeColorAssignments 保证全表颜色唯一）里的颜色
     * 原样继承（含超出调色板容量时分配的生成色），同名跨图/跨 Tab 同色。
     *
     * 本图分配只给「尚未注册进看板合并表」的名字兜底（只在本图内避让；
     * 注册发生在 layout effect，注册后重渲染即改为继承）。看板合并表是唯一
     * 来源，因此看板总系列名超过调色板容量时统一用生成色（不再为单图色板
     * 保真而重排看板色）；切色板时看板合并表整体重置，不会残留旧色板色。
     *
     * 注意：Vega 通道（colorSync.hashAssignments）与本通道共用同一份看板合并表。
     */
    const chartHashAssignments = useMemo(
        () =>
            useHashBased
                ? assignVisibleChartColors({
                      visibleKeys: visibleColorKeys,
                      colorPalette,
                      preferredAssignments: hashAssignments,
                      acceptPreferredOutOfPalette: true,
                  })
                : knownHashAssignments,
        [
            useHashBased,
            visibleColorKeys,
            colorPalette,
            hashAssignments,
            knownHashAssignments,
        ],
    );

    /**
     * 本图取色器：以 chartHashAssignments 为种子，遇到色表未覆盖的系列名时
     * 现场分配（仍在本图内避让），保证不会回退到无避让的纯哈希而撞色。
     */
    const chartColorAllocator = useMemo(
        () =>
            createChartColorAllocator({
                colorPalette,
                seedAssignments: chartHashAssignments,
            }),
        [colorPalette, chartHashAssignments],
    );

    const resolveChartColor = useCallback(
        (identifier: string): string | undefined =>
            chartColorAllocator.resolve(identifier),
        [chartColorAllocator],
    );

    if (import.meta.env.DEV) {
        // eslint-disable-next-line react-hooks/rules-of-hooks
        useEffect(() => {
            publishColorSyncDebug({
                useHashBased,
                paletteSize: colorPalette.length,
                visibleKeys: visibleColorKeys,
                renderedSeriesCount,
                skippedFilteredOutCount,
                assignments: chartHashAssignments,
            });
            if (
                renderedSeriesCount !== null &&
                renderedSeriesCount > 0 &&
                visibleColorKeys.length > renderedSeriesCount * 2
            ) {
                console.warn(
                    `[ColorSync] 容量口径漂移：visibleKeys(${visibleColorKeys.length}) 明显多于本图渲染系列数(${renderedSeriesCount})，stale key 在挤占调色板（检查 isFilteredOut 过滤 / pivotDetails 去重）`,
                );
            }
        }, [
            useHashBased,
            colorPalette,
            visibleColorKeys,
            renderedSeriesCount,
            skippedFilteredOutCount,
            chartHashAssignments,
        ]);
    }

    /** 看板级颜色同步信息，供自定义图表（Vega-Lite）注入 color scale 使用 */
    const colorSync = useMemo(
        () => ({
            enabled: useHashBased,
            palette: colorPalette,
            knownHashAssignments: knownHashAssignments ?? {},
            // Vega 通道与 ECharts 通道共用看板合并表（known + 看板追加）
            hashAssignments,
            registerVisibleColorKeys,
        }),
        [
            useHashBased,
            colorPalette,
            knownHashAssignments,
            hashAssignments,
            registerVisibleColorKeys,
        ],
    );

    const { calculateKeyColorAssignment, calculateSeriesColorAssignment } =
        useChartColorConfig({
            colorPalette,
            useHashBased,
            hashAssignments: chartHashAssignments,
            resolveColor: resolveChartColor,
        });

    // cartesian config related
    const [stacking, setStacking] = useState<boolean | StackType>();
    const [cartesianType, setCartesianType] = useState<CartesianTypeOptions>();
    // --

    // If we don't toggle any fields, (eg: when you `explore from here`) columnOrder on tableConfig might be empty
    // so we initialize it with the fields from resultData
    const defaultColumnOrder = useMemo(() => {
        if (columnOrder.length > 0) {
            return columnOrder;
        } else {
            const metricQuery = resultsData?.metricQuery;
            const metricQueryFields =
                metricQuery !== undefined
                    ? [
                          ...metricQuery.dimensions,
                          ...metricQuery.metrics,
                          ...metricQuery.tableCalculations.map(
                              ({ name }) => name,
                          ),
                      ]
                    : [];
            return metricQueryFields;
        }
    }, [resultsData?.metricQuery, columnOrder]);

    /**
     * Build a local set of fallback colors, used when dealing with ungrouped series.
     *
     * On dashboards, these must be passed in computedSeries prop
     * On charts, these are computed from the chartConfig
     * Colors are pre-calculated per-series, and re-calculated when series change.
     */
    const fallbackColors = useMemo<Record<string, string>>(() => {
        if (!chartConfig?.config || chartConfig.type !== ChartType.CARTESIAN) {
            return {};
        }

        const allSeries =
            computedSeries && computedSeries.length > 0
                ? computedSeries
                : chartConfig.config.eChartsConfig.series;

        // 当 useHashBased 开启时，以看板级合并色表为准
        if (useHashBased) {
            return Object.fromEntries(
                getSortedSeriesIdentifiersForColor(allSeries).map(
                    (identifier) => {
                        const parts = identifier.split('|');
                        const value = parts[parts.length - 1] ?? identifier;
                        const color =
                            resolveChartColor(value) ??
                            resolveSyncedHashColor(
                                value,
                                colorPalette,
                                chartHashAssignments,
                            );
                        return [identifier, color];
                    },
                ),
            );
        }

        // 取色口径与渲染一致：被筛掉的历史系列（isFilteredOut）不占调色板位置，
        // 否则切换筛选后当前系列整体偏色，与编辑页不一致
        return getFallbackSeriesColors({ series: allSeries, colorPalette });
    }, [
        chartConfig,
        colorPalette,
        computedSeries,
        useHashBased,
        chartHashAssignments,
        resolveChartColor,
    ]);

    const handleChartConfigChange = useCallback(
        (newChartConfig: ChartConfig) => {
            if (!onChartConfigChange) return;
            if (isEqual(newChartConfig.config, chartConfig?.config)) return;

            onChartConfigChange(newChartConfig);
        },
        [onChartConfigChange, chartConfig?.config],
    );

    useEffect(() => {
        if (!resultsData) return;
        setLastValidResultsData(resultsData);
    }, [resultsData]);

    const effectiveResultsData = resultsData ?? lastValidResultsData;

    // 只有「结果里的字段集就是当前正在编辑的查询」时才推透视维度。
    // 首帧的 resultsData.metricQuery 可能是上一份查询/上一页的残留（explorerStore 是模块级单例、
    // useQueryResults 开了 keepPreviousData），用它校验会把已保存的 pivotConfig 清空并落库。
    const resultsMatchEditingQuery = useMemo(() => {
        if (!resultsData?.metricQuery) return false;
        // 部分场景（如无编辑态查询来源）没有 unsavedMetricQuery，退回只看结果是否就绪
        if (!unsavedMetricQuery) return true;

        return (
            isEqual(
                resultsData.metricQuery.dimensions,
                unsavedMetricQuery.dimensions,
            ) &&
            isEqual(
                resultsData.metricQuery.metrics,
                unsavedMetricQuery.metrics,
            ) &&
            isEqual(
                (resultsData.metricQuery.tableCalculations ?? []).map(
                    (tableCalculation) => tableCalculation.name,
                ),
                (unsavedMetricQuery.tableCalculations ?? []).map(
                    (tableCalculation) => tableCalculation.name,
                ),
            )
        );
    }, [resultsData?.metricQuery, unsavedMetricQuery]);

    useEffect(() => {
        // 校验必须用 resultsMatchEditingQuery 已确认属于当前编辑查询的那份
        // metricQuery，不能用 usePivotDimensions 的入参：首帧 lastValidResultsData
        // 尚未写入时入参为 undefined，validPivotDimensions 随之为 undefined，
        // 直接推会把已保存的 pivotConfig 清空并落库。
        const { shouldPropagate, validPivotDimensions: validated } =
            resolvePivotDimensionsPropagation({
                resultsMatchEditingQuery,
                resultsMetricQuery: resultsData?.metricQuery,
                pivotDimensions: dirtyPivotDimensions,
            });
        if (!shouldPropagate) return;
        onPivotDimensionsChange?.(validated);
    }, [
        resultsMatchEditingQuery,
        resultsData?.metricQuery,
        dirtyPivotDimensions,
        onPivotDimensionsChange,
    ]);

    /**
     * Gets a shared color for a given group name.
     * Used in pie charts
     */
    const getGroupColor = useCallback(
        (groupPrefix: string, identifier: string) => {
            if (useHashBased) {
                const mapped = lookupSyncedColor(
                    identifier,
                    chartHashAssignments,
                );
                if (mapped) return mapped;
            }

            if (itemsMap) {
                const dimension = itemsMap[groupPrefix];
                if (dimension && isDimension(dimension)) {
                    const colors = dimension.colors;
                    if (colors && colors[identifier]) {
                        return colors[identifier];
                    }
                }
            }

            return calculateKeyColorAssignment(groupPrefix, identifier);
        },
        [
            calculateKeyColorAssignment,
            chartHashAssignments,
            itemsMap,
            useHashBased,
        ],
    );

    const getGroupColors = useCallback(
        (groupPrefix: string, identifiers: string[]) => {
            if (useHashBased) {
                return Object.fromEntries(
                    identifiers.map((identifier) => [
                        identifier,
                        resolveChartColor(identifier) ??
                            resolveSyncedHashColor(
                                identifier,
                                colorPalette,
                                chartHashAssignments,
                            ),
                    ]),
                );
            }

            return Object.fromEntries(
                identifiers.map((identifier) => [
                    identifier,
                    getGroupColor(groupPrefix, identifier),
                ]),
            );
        },
        [
            chartHashAssignments,
            colorPalette,
            getGroupColor,
            resolveChartColor,
            useHashBased,
        ],
    );

    const isCalculateSeriesColorEnabled = useFeatureFlagEnabled(
        FeatureFlags.CalculateSeriesColor,
    );

    /**
     * Gets a shared color for a given series.
     */
    const getSeriesColor = useCallback(
        (seriesLike: SeriesLike) => {
            // 哈希模式下，忽略当前图的 series/metadata 顺序色，改用看板系列色表 + 哈希避让
            if (!useHashBased && seriesLike.color) return seriesLike.color;

            // 基准线系列是用户特意配色的参考线：哈希同步模式下也保留用户自定义色
            if (useHashBased) {
                const baselineColor = getBaselineUserColor(
                    seriesLike,
                    chartConfig,
                );
                if (baselineColor) return baselineColor;
            }

            const seriesIdentifier = calculateSeriesLikeIdentifier(seriesLike);
            const completeIdentifier = seriesIdentifier[1] ?? '';

            if (useHashBased) {
                const resolved = resolveChartColor(completeIdentifier);
                if (resolved) return resolved;
                const mapped = lookupSyncedColor(
                    completeIdentifier,
                    chartHashAssignments,
                );
                if (mapped) return mapped;
                // 开发期诊断：命中不到色表时记录真实系列名，便于定位
                // 「调色板没覆盖 / 同图撞色」到底是不是 key 没对齐
                if (import.meta.env.DEV && completeIdentifier) {
                    recordColorSyncMiss(completeIdentifier);
                }
            } else {
                const serieId = seriesIdentifier.join('.');
                const metadata =
                    chartConfig.type === ChartType.CARTESIAN
                        ? chartConfig.config?.metadata
                        : undefined;
                if (metadata && metadata?.[serieId]?.color) {
                    return metadata?.[serieId].color;
                }
            }

            /** Check if color is set in the dimension metadata */

            let pivot: PivotValue | undefined;
            if ('pivotReference' in seriesLike && seriesLike.pivotReference) {
                pivot = seriesLike.pivotReference.pivotValues?.[0];
            } else if (seriesLike.encode && 'yRef' in seriesLike.encode) {
                pivot = seriesLike.encode.yRef.pivotValues?.[0];
            }
            if (itemsMap && pivot) {
                const { field, value } = pivot;
                const dimension = itemsMap[field];
                if (
                    dimension &&
                    isDimension(dimension) &&
                    typeof value === 'string'
                ) {
                    const colors = dimension.colors;
                    if (colors && colors[value]) {
                        return colors[value];
                    }
                }
            }

            /**
             * If this series is grouped, figure out a shared color assignment from the series;
             * otherwise, pick a series color from the palette based on its order.
             */
            return isGroupedSeries(seriesLike) && isCalculateSeriesColorEnabled
                ? calculateSeriesColorAssignment(seriesLike)
                : fallbackColors[
                      // Note: we don't use getSeriesId since we may not be dealing with a Series type here
                      seriesIdentifier.join('|')
                  ];
        },

        [
            calculateSeriesColorAssignment,
            fallbackColors,
            chartConfig,
            chartHashAssignments,
            itemsMap,
            isCalculateSeriesColorEnabled,
            resolveChartColor,
            useHashBased,
        ],
    );

    const value: Omit<
        ReturnType<typeof useVisualizationContext>,
        'visualizationConfig'
    > = {
        minimal,
        isDashboard,
        isEditMode,
        pivotDimensions: validPivotDimensions,
        chartRef,
        resultsData: effectiveResultsData,
        isLoading,
        apiErrorDetail,
        unsavedMetricQuery,
        explore,
        columnOrder,
        itemsMap,
        setStacking,
        setCartesianType,
        onSeriesContextMenu,
        setChartType,
        setPivotDimensions,
        colorPalette,
        getGroupColor,
        getGroupColors,
        getSeriesColor,
        chartConfig,
        useHashBased,
        colorSync,
        tablePagination,
    };

    switch (chartConfig.type) {
        case ChartType.CARTESIAN:
            return (
                <VisualizationCartesianConfig
                    itemsMap={itemsMap}
                    resultsData={effectiveResultsData}
                    validPivotDimensions={validPivotDimensions}
                    columnOrder={defaultColumnOrder}
                    initialChartConfig={chartConfig.config}
                    stacking={stacking}
                    cartesianType={cartesianType}
                    setPivotDimensions={setPivotDimensions}
                    onChartConfigChange={handleChartConfigChange}
                    colorPalette={colorPalette}
                    tableCalculationsMetadata={tableCalculationsMetadata}
                >
                    {({ visualizationConfig }) => (
                        <Context.Provider
                            value={{ ...value, visualizationConfig }}
                        >
                            {children}
                        </Context.Provider>
                    )}
                </VisualizationCartesianConfig>
            );
        case ChartType.PIE:
            return (
                <VisualizationPieConfig
                    itemsMap={itemsMap}
                    resultsData={effectiveResultsData}
                    initialChartConfig={chartConfig.config}
                    onChartConfigChange={handleChartConfigChange}
                    colorPalette={colorPalette}
                    tableCalculationsMetadata={tableCalculationsMetadata}
                >
                    {({ visualizationConfig }) => (
                        <Context.Provider
                            value={{ ...value, visualizationConfig }}
                        >
                            {children}
                        </Context.Provider>
                    )}
                </VisualizationPieConfig>
            );
        case ChartType.FUNNEL:
            return (
                <VisualizationConfigFunnel
                    itemsMap={itemsMap}
                    resultsData={effectiveResultsData}
                    initialChartConfig={chartConfig.config}
                    onChartConfigChange={handleChartConfigChange}
                    colorPalette={colorPalette}
                    tableCalculationsMetadata={tableCalculationsMetadata}
                >
                    {({ visualizationConfig }) => (
                        <Context.Provider
                            value={{ ...value, visualizationConfig }}
                        >
                            {children}
                        </Context.Provider>
                    )}
                </VisualizationConfigFunnel>
            );
        case ChartType.BIG_NUMBER:
            return (
                <VisualizationBigNumberConfig
                    itemsMap={itemsMap}
                    resultsData={effectiveResultsData}
                    initialChartConfig={chartConfig.config}
                    onChartConfigChange={handleChartConfigChange}
                    tableCalculationsMetadata={tableCalculationsMetadata}
                >
                    {({ visualizationConfig }) => (
                        <Context.Provider
                            value={{ ...value, visualizationConfig }}
                        >
                            {children}
                        </Context.Provider>
                    )}
                </VisualizationBigNumberConfig>
            );
        case ChartType.TREEMAP:
            return (
                <VisualizationTreemapConfig
                    itemsMap={itemsMap}
                    resultsData={effectiveResultsData}
                    initialChartConfig={chartConfig.config}
                    onChartConfigChange={handleChartConfigChange}
                    parameters={parameters}
                >
                    {({ visualizationConfig }) => (
                        <Context.Provider
                            value={{ ...value, visualizationConfig }}
                        >
                            {children}
                        </Context.Provider>
                    )}
                </VisualizationTreemapConfig>
            );
        case ChartType.TABLE:
            return (
                <VisualizationTableConfig
                    itemsMap={itemsMap}
                    resultsData={effectiveResultsData}
                    columnOrder={defaultColumnOrder}
                    validPivotDimensions={validPivotDimensions}
                    pivotTableMaxColumnLimit={pivotTableMaxColumnLimit}
                    initialChartConfig={chartConfig.config}
                    onChartConfigChange={handleChartConfigChange}
                    savedChartUuid={savedChartUuid}
                    dashboardFilters={dashboardFilters}
                    invalidateCache={invalidateCache}
                    parameters={parameters}
                    dashboardSlug={dashboardSlug}
                    dashboardName={dashboardName}
                    dashboardUuid={dashboardUuid}
                    isEditMode={isEditMode}
                    tileUuid={tileUuid}
                >
                    {({ visualizationConfig }) => (
                        <Context.Provider
                            value={{ ...value, visualizationConfig }}
                        >
                            {children}
                        </Context.Provider>
                    )}
                </VisualizationTableConfig>
            );
        case ChartType.CUSTOM:
            return (
                <VisualizationCustomConfig
                    resultsData={effectiveResultsData}
                    itemsMap={itemsMap}
                    initialChartConfig={chartConfig.config}
                    onChartConfigChange={handleChartConfigChange}
                >
                    {({ visualizationConfig }) => (
                        <Context.Provider
                            value={{ ...value, visualizationConfig }}
                        >
                            {children}
                        </Context.Provider>
                    )}
                </VisualizationCustomConfig>
            );
        case ChartType.DATA_APP_VIZ: {
            // Full DataAppViz config lives under features/apps; stub until wired.
            const visualizationConfig: VisualizationConfig = {
                chartType: ChartType.DATA_APP_VIZ,
                chartConfig: { validConfig: null },
            };
            return (
                <Context.Provider value={{ ...value, visualizationConfig }}>
                    {children}
                </Context.Provider>
            );
        }
        default:
            return assertUnreachable(chartConfig, 'Unknown chart type');
    }
};

export default VisualizationProvider;
