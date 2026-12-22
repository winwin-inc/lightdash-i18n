import {
    CartesianSeriesType,
    DimensionType,
    getDimensionsFromItemsMap,
    getItemId,
    getSeriesId,
    isDimension,
    StackType,
    type CartesianChart,
    type ItemsMap,
    type Series,
} from '@lightdash/common';
import {
    getPivotedData,
    getPivotedDataFromPivotDetails,
    isBaselineMergedPivotValues,
} from '../plottedData/getPlottedData';
import type { InfiniteQueryResults } from '../useQueryResults';

export const isStackEnabled = (stack: unknown): boolean =>
    stack === StackType.NORMAL || stack === StackType.PERCENT || stack === true;

export const applyStackFromLayout = (
    series: Series[],
    layout: Partial<CartesianChart['layout']> | undefined,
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
        if (!yFields.includes(field)) {
            return serie;
        }

        // Baselines are reference lines: they never join the stack.
        if (baselineFieldIds.includes(field)) {
            return serie.stack === undefined
                ? serie
                : { ...serie, stack: undefined };
        }

        return {
            ...serie,
            stack: isPivoted ? field : 'stack-all-series',
        };
    });
};

export type GetExpectedSeriesMapArgs = {
    defaultSmooth?: boolean;
    defaultShowSymbol?: boolean;
    defaultFilledSymbol?: boolean;
    defaultCartesianType: CartesianSeriesType;
    defaultAreaStyle: Series['areaStyle'];
    isStacked: boolean;
    resultsData: InfiniteQueryResults;
    pivotKeys: string[] | undefined;
    yFields: string[];
    xField: string;
    availableDimensions: string[];
    defaultLabel?: Series['label'];
    itemsMap: ItemsMap | undefined;
    /** Metrics declared as baselines: collapse their pivot series into one. */
    baselineFieldIds?: string[];
};

export const getExpectedSeriesMap = ({
    defaultSmooth,
    defaultShowSymbol,
    defaultFilledSymbol,
    defaultCartesianType,
    defaultAreaStyle,
    isStacked,
    resultsData,
    pivotKeys,
    yFields,
    xField,
    availableDimensions,
    defaultLabel,
    itemsMap,
    baselineFieldIds,
}: GetExpectedSeriesMapArgs) => {
    let expectedSeriesMap: Record<string, Series>;

    const defaultProperties = {
        smooth: defaultSmooth,
        showSymbol: defaultShowSymbol,
        ...(defaultFilledSymbol !== undefined && {
            filledSymbol: defaultFilledSymbol,
        }),
        type: defaultCartesianType,
        areaStyle: defaultAreaStyle,
        yAxisIndex: 0,
        label: defaultLabel,
    };
    if (pivotKeys && pivotKeys.length > 0) {
        // Use new pivoted data format if available
        const { rowKeyMap } = resultsData.pivotDetails
            ? getPivotedDataFromPivotDetails(
                  resultsData,
                  itemsMap,
                  baselineFieldIds,
              )
            : getPivotedData(
                  resultsData.rows,
                  pivotKeys,
                  yFields.filter(
                      (yField) => !availableDimensions.includes(yField),
                  ),
                  yFields.filter((yField) =>
                      availableDimensions.includes(yField),
                  ),
                  baselineFieldIds,
              );

        expectedSeriesMap = Object.values(rowKeyMap).reduce<
            Record<string, Series>
        >((acc, rowKey) => {
            // Baseline metrics collapse into their single merged series;
            // skip the per-pivot-value baseline entries.
            const rowKeyField =
                typeof rowKey === 'string' ? rowKey : rowKey.field;
            const rowKeyPivotValues =
                typeof rowKey === 'string' ? undefined : rowKey.pivotValues;
            if (
                baselineFieldIds?.includes(rowKeyField) &&
                !isBaselineMergedPivotValues(rowKeyPivotValues)
            ) {
                return acc;
            }
            let series: Series;
            if (typeof rowKey === 'string') {
                series = {
                    ...defaultProperties,
                    encode: {
                        xRef: { field: xField },
                        yRef: {
                            field: rowKey,
                        },
                    },
                };
            } else {
                series = {
                    ...defaultProperties,
                    encode: {
                        xRef: { field: xField },
                        yRef: rowKey,
                    },
                    stack:
                        defaultAreaStyle || isStacked
                            ? rowKey.field
                            : undefined,
                };
            }
            return { ...acc, [getSeriesId(series)]: series };
        }, {});
    } else {
        expectedSeriesMap = (yFields || []).reduce<Record<string, Series>>(
            (sum, yField) => {
                const series = {
                    ...defaultProperties,
                    encode: {
                        xRef: { field: xField },
                        yRef: {
                            field: yField,
                        },
                    },
                    stack:
                        isStacked || !!defaultAreaStyle
                            ? 'stack-all-series'
                            : undefined,
                };
                return { ...sum, [getSeriesId(series)]: series };
            },
            {},
        );
    }
    return expectedSeriesMap;
};

/**
 * 用户在配置面板按「组」写入的系列属性（如 hideMetricName、图表类型，
 * updateAllGroupedSeries 一次写进组内全部系列）。
 * 看板上 expected 系列 id 与存量不一致时（过滤器收窄/放开后出现新分组值、
 * 存量系列未按分组展开、或基准线合并哨兵替换逐值系列）会由 defaultProperties
 * 重建，这些用户属性必须从同 field 的存量系列携带过去，否则看板与编辑页表现不一致。
 *
 * 图表类型尤其关键：defaultProperties.type 取自 series[0]，不携带的话
 * 柱线混合图重建后会整体回落成 series[0] 的类型（如全变折线）。
 *
 * 返回类型里 type 为可选：Series.type 本身必选，但无同 field 存量系列时
 * 返回 {}，由调用方的 expectedSeries 提供默认 type。
 */
const getGroupUserPropertiesFromExistingSeries = (
    expectedSeries: Series,
    existingSeries: Series[],
    { isSoleExpectedForField }: { isSoleExpectedForField: boolean },
): Partial<Pick<Series, 'type'>> &
    Pick<
        Series,
        | 'hideMetricName'
        | 'color'
        | 'name'
        | 'label'
        | 'smooth'
        | 'showSymbol'
        | 'filledSymbol'
        | 'areaStyle'
        | 'yAxisIndex'
    > => {
    const fieldSeries = existingSeries.filter(
        (serie) => serie.encode.yRef.field === expectedSeries.encode.yRef.field,
    );
    if (fieldSeries.length === 0) return {};

    // 组级属性（hideMetricName / type / label …）按下面的 carryDonor 统一携带；
    // 系列级自定义色 / 改名则另受条件限制（仅基准线身份，或携带源是无
    // pivotValues 的简单系列且该 field 只展开出一条）。carryDonor 优先哨兵残留、
    // 再第一个非隐藏系列（与渲染层 collapseBaselineSeries 的取色规则一致，
    // 用户隐藏的系列不捐色）；全部隐藏时才落到 fieldSeries[0]。
    const firstVisibleSeries = fieldSeries.find(
        (serie) => serie.hidden !== true,
    );

    // 逐值自定义颜色是系列级意图，不随新分组值继承；仅当合并基准线哨兵
    // 替换同 field 的逐值系列（同一条参考线）时携带用户色。改名同理：
    // 哨兵重建后逐值系列会被坍缩丢弃，用户改过的那条参考线上的改名
    // 必须随哨兵存活，否则看板与编辑页表现不一致。
    const replacesMergedBaseline = isBaselineMergedPivotValues(
        expectedSeries.encode.yRef.pivotValues,
    );

    // 哨兵残留 = 该 field 是基准线，且面板上只有它一行可见（改名/颜色
    // 都在它上面）。看板重建时 pivot 形态可能与编辑页不一致（如 pivot
    // 维度丢失后会生成无 pivotValues 的简单系列），此时 expected 不再是
    // 哨兵，但仍属同一条基准线：用户属性照样必须从哨兵携带，否则
    // tooltip 回落原始指标名。
    const sentinelSeries = fieldSeries.find(
        (serie) =>
            isBaselineMergedPivotValues(serie.encode.yRef.pivotValues) &&
            serie.hidden !== true,
    );
    const carriesBaselineIdentity = replacesMergedBaseline || !!sentinelSeries;

    // 携带源与渲染层 collapseBaselineSeries 的 donor 规则对齐：哨兵残留优先
    const carryDonor = sentinelSeries || firstVisibleSeries || fieldSeries[0];

    // 改名是「针对整个指标」的意图，两种 1:1 形态任一成立即携带：
    // 1) 存量是无 pivotValues 的简单系列、且该 field 在 expected 里只展开出一条
    //    （简单 → pivot：看板按分组重建）
    // 2) expected 是无 pivotValues 的简单系列、且该 field 的存量只有一条
    //    （pivot → 简单：编辑页非透视视图，或看板首帧 pivotKeys 尚未就绪时的重建）
    // 展开出多条时不携带（同名会让 ECharts 图例合并成一个开关），
    // 此时维持逐值意图不继承的既有规则。
    const carryDonorIsSimple =
        !carryDonor.encode.yRef.pivotValues ||
        carryDonor.encode.yRef.pivotValues.length === 0;
    const expectedIsSimple =
        !expectedSeries.encode.yRef.pivotValues ||
        expectedSeries.encode.yRef.pivotValues.length === 0;
    const carriesFieldLevelName =
        (carryDonorIsSimple && isSoleExpectedForField) ||
        (expectedIsSimple && fieldSeries.length === 1);

    return {
        ...(carryDonor.hideMetricName !== undefined && {
            hideMetricName: carryDonor.hideMetricName,
        }),
        // 图表类型 / 面积样式 / 坐标轴同属组级配置，按 field 携带，不随分组值变化。
        // areaStyle 必须与 type 成对覆盖（含 undefined）：否则 BAR 系列会继承
        // series[0] 的面积样式，LINE 系列则会丢掉面积。
        ...(carryDonor.type !== undefined && {
            type: carryDonor.type,
            areaStyle: carryDonor.areaStyle,
        }),
        ...(carryDonor.yAxisIndex !== undefined && {
            yAxisIndex: carryDonor.yAxisIndex,
        }),
        // 组级视觉属性（面板上 updateAllGroupedSeries 一次写给整组）：值标签、
        // 平滑、符号。重建时若从 defaultProperties 取模板系列的值，基准线
        // 开了值标签也会在看板丢失（编辑页能看到、看板看不到）。
        ...(carryDonor.label !== undefined && { label: carryDonor.label }),
        ...(carryDonor.smooth !== undefined && { smooth: carryDonor.smooth }),
        ...(carryDonor.showSymbol !== undefined && {
            showSymbol: carryDonor.showSymbol,
        }),
        ...(carryDonor.filledSymbol !== undefined && {
            filledSymbol: carryDonor.filledSymbol,
        }),
        ...(carriesBaselineIdentity &&
            carryDonor.color !== undefined && {
                color: carryDonor.color,
            }),
        ...((carriesBaselineIdentity || carriesFieldLevelName) &&
            carryDonor.name !== undefined && {
                name: carryDonor.name,
            }),
    };
};

type MergeExistingAndExpectedSeriesArgs = {
    expectedSeriesMap: Record<string, Series>;
    existingSeries: Series[];
};

export const mergeExistingAndExpectedSeries = ({
    expectedSeriesMap,
    existingSeries,
}: MergeExistingAndExpectedSeriesArgs) => {
    // 每个 yField 在 expected 里展开出几条系列：简单系列改名的携带只在
    // 「只展开出一条」时成立（见 getGroupUserPropertiesFromExistingSeries）
    const expectedCountByField = new Map<string, number>();
    Object.values(expectedSeriesMap).forEach((serie) => {
        const { field } = serie.encode.yRef;
        expectedCountByField.set(
            field,
            (expectedCountByField.get(field) ?? 0) + 1,
        );
    });
    const isSoleExpectedForField = (serie: Series): boolean =>
        expectedCountByField.get(serie.encode.yRef.field) === 1;

    const { existingValidSeries, existingValidSeriesIds } =
        existingSeries.reduce<{
            existingValidSeries: Series[];
            existingValidSeriesIds: string[];
        }>(
            (sum, series) => {
                const id = getSeriesId(series);

                // this results in a string without the pivot values
                //e.g. 'orders_order_date_month|orders_average_order_size.orders_is_completed.true' -> 'orders_order_date_month|orders_average_order_size.orders_is_completed'
                // used to check if the series is not expected but part of the same pivot of expected series
                const idWithoutPivotValues = id.replace(/\.[^.]+$/, '');

                const isSeriesExpected =
                    Object.keys(expectedSeriesMap).includes(id);

                const isSeriesFilteredOut =
                    Object.keys(expectedSeriesMap).some((expectedId) =>
                        expectedId.startsWith(idWithoutPivotValues),
                    ) && !isSeriesExpected;

                if (!isSeriesExpected && !isSeriesFilteredOut) {
                    return { ...sum };
                }

                return {
                    ...sum,
                    existingValidSeries: [
                        ...sum.existingValidSeries,
                        {
                            ...series,
                            isFilteredOut: isSeriesFilteredOut,
                        },
                    ],
                    existingValidSeriesIds: [...sum.existingValidSeriesIds, id],
                };
            },
            { existingValidSeries: [], existingValidSeriesIds: [] },
        );

    if (existingValidSeries.length <= 0) {
        return Object.values(expectedSeriesMap).map((expectedSeries) => ({
            ...expectedSeries,
            ...getGroupUserPropertiesFromExistingSeries(
                expectedSeries,
                existingSeries,
                {
                    isSoleExpectedForField:
                        isSoleExpectedForField(expectedSeries),
                },
            ),
        }));
    }

    // add missing series in the correct order (next to series of the same group)
    return Object.entries(expectedSeriesMap).reduce<Series[]>(
        (acc, [expectedSeriesId, expectedSeries]) => {
            // Don't add the expected series if there is a valid one already
            if (existingValidSeriesIds.includes(expectedSeriesId)) {
                return acc.map((series) =>
                    getSeriesId(series) === expectedSeriesId
                        ? {
                              ...series,
                              stack: expectedSeries.stack ?? series.stack,
                          }
                        : series,
                );
            }
            // Rebuilt series lose user-tuned group properties (hideMetricName,
            // merged-baseline color) — carry them over from the same field
            const expectedSeriesWithUserProperties: Series = {
                ...expectedSeries,
                ...getGroupUserPropertiesFromExistingSeries(
                    expectedSeries,
                    existingSeries,
                    {
                        isSoleExpectedForField:
                            isSoleExpectedForField(expectedSeries),
                    },
                ),
            };
            // Add series to the end of its group
            if (
                expectedSeries.encode.yRef.pivotValues &&
                expectedSeries.encode.yRef.pivotValues.length > 0
            ) {
                const lastSeriesInGroupIndex = acc
                    .reverse()
                    .findIndex(
                        (series) =>
                            expectedSeries.encode.yRef.field ===
                            series.encode.yRef.field,
                    );
                if (lastSeriesInGroupIndex >= 0) {
                    return [
                        // part of the array before the specified index
                        ...acc.slice(0, lastSeriesInGroupIndex),
                        // inserted item
                        expectedSeriesWithUserProperties,
                        // part of the array after the specified index
                        ...acc.slice(lastSeriesInGroupIndex),
                    ].reverse();
                }
                return [...acc.reverse(), expectedSeriesWithUserProperties];
            }
            // Add series to the end
            return [...acc, expectedSeriesWithUserProperties];
        },
        existingValidSeries,
    );
};

/**
 * 渲染期继承「指标级改名」——只影响图例 / 提示框显示的名字，不写回配置、不落库。
 *
 * 现象：看板默认筛选下图例是用户起的名字，切换筛选（换一个分组值）后回落成
 * 默认的「[分组值] 指标名」。
 *
 * 成因：改名写在那一条系列上（系列 = 指标 × 分组值）。换分组值后是另一条系列，
 * mergeExistingAndExpectedSeries 只在 简单 ↔ 单条分组 之间携带改名，
 * 逐值 pivot → 新分组值不继承。
 *
 * 规则：某指标当前只渲染一条系列，且该指标下所有带改名的系列名字一致时，
 * 这条系列显示该改名。以下情况不处理，保持原样：
 * - 该指标展开出多条系列（同名会让 ECharts 把图例合并成一个开关）；
 * - 该指标下改名不一致（逐值起了不同的名字，无法判断继承哪个）；
 * - 基准线指标（按 x 轴合并成一条参考线，有自己的携带规则）。
 *
 * allSeries 需传入含 isFilteredOut 系列的完整列表：改名通常在「被筛掉的那个
 * 分组值」的系列上。纯函数，无需继承时原样返回入参引用（保持 memo 稳定）。
 */
export const withInheritedSeriesNames = <T extends CartesianChart>(
    chart: T,
    allSeries: Series[] | undefined,
): T => {
    const series = chart.eChartsConfig?.series;
    if (!series || series.length === 0 || !allSeries) return chart;

    const baselineFieldIds = chart.layout.baselineFieldIds ?? [];
    const isInheritable = (serie: Series) =>
        !baselineFieldIds.includes(serie.encode.yRef.field) &&
        !isBaselineMergedPivotValues(serie.encode.yRef.pivotValues);

    // 每个指标实际渲染几条系列（hidden 的系列不会进 ECharts，不计）
    const renderedCountByField = series.reduce<Map<string, number>>(
        (acc, serie) => {
            if (!serie.hidden) {
                const { field } = serie.encode.yRef;
                acc.set(field, (acc.get(field) ?? 0) + 1);
            }
            return acc;
        },
        new Map(),
    );

    // 指标 → 该指标下一致的改名；undefined = 没有改名，或改名不一致
    const inheritedNameByField = allSeries.reduce<
        Map<string, string | undefined>
    >((acc, serie) => {
        const { field } = serie.encode.yRef;
        if (serie.name === undefined || !isInheritable(serie)) return acc;
        if (!acc.has(field)) {
            acc.set(field, serie.name);
        } else if (acc.get(field) !== serie.name) {
            acc.set(field, undefined);
        }
        return acc;
    }, new Map());

    let inherited = false;
    const seriesWithNames = series.map((serie) => {
        const { field } = serie.encode.yRef;
        if (
            serie.name !== undefined ||
            serie.hidden ||
            !isInheritable(serie) ||
            renderedCountByField.get(field) !== 1
        ) {
            return serie;
        }
        const name = inheritedNameByField.get(field);
        if (name === undefined) return serie;
        inherited = true;
        return { ...serie, name };
    });

    if (!inherited) return chart;
    return {
        ...chart,
        eChartsConfig: { ...chart.eChartsConfig, series: seriesWithNames },
    };
};

export const getSeriesGroupedByField = (series: Series[]) => {
    const seriesGroupMap = series.reduce<
        Record<string, { index: number; value: Series[] }>
    >((acc, obj, index) => {
        if (
            acc[obj.encode.yRef.field] &&
            !!obj.encode.yRef.pivotValues &&
            obj.encode.yRef.pivotValues.length > 0
        ) {
            return {
                ...acc,
                [obj.encode.yRef.field]: {
                    ...acc[obj.encode.yRef.field],
                    value: [...acc[obj.encode.yRef.field].value, obj],
                },
            };
        }
        return {
            ...acc,
            [obj.encode.yRef.field]: { index, value: [obj] },
        };
    }, {});
    return Object.values(seriesGroupMap).sort((a, b) => a.index - b.index);
};

export const sortDimensions = (
    dimensionIds: string[],
    itemsMap: ItemsMap | undefined,
    columnOrder: string[],
) => {
    if (!itemsMap) return dimensionIds;

    if (dimensionIds.length <= 1) return dimensionIds;

    const dimensions = Object.values(getDimensionsFromItemsMap(itemsMap));

    const dateDimensions = dimensions.filter(
        (dimension) =>
            isDimension(dimension) &&
            dimensionIds.includes(getItemId(dimension)) &&
            [DimensionType.DATE, DimensionType.TIMESTAMP].includes(
                dimension.type,
            ),
    );
    switch (dateDimensions.length) {
        case 0:
            return dimensionIds; // No dates, we return the same order
        case 1: // Only 1 date, we return this date first
            const dateDimensionId = getItemId(dateDimensions[0]);
            return [
                dateDimensionId,
                ...dimensionIds.filter(
                    (dimensionId) => dimensionId !== dateDimensionId,
                ),
            ];
        default:
            // 2 or more dates, we return first the date further left in the results table
            const sortedDateDimensions = dateDimensions.sort(
                (a, b) =>
                    columnOrder.indexOf(getItemId(a)) -
                    columnOrder.indexOf(getItemId(b)),
            );
            const sortedDateDimensionIds = sortedDateDimensions.map(getItemId);
            return [
                ...sortedDateDimensionIds,
                ...dimensionIds.filter(
                    (dimensionId) =>
                        !sortedDateDimensionIds.includes(dimensionId),
                ),
            ];
    }
};

export type SeriesSortDirection = 'asc' | 'desc';

type LegacySeriesSortConfig = {
    tooltipSortByValue?: SeriesSortDirection;
};

export const isSeriesSortDirection = (
    value: unknown,
): value is SeriesSortDirection => value === 'asc' || value === 'desc';

const getLegacyTooltipSortDirection = (
    serie: Series,
): SeriesSortDirection | undefined => {
    const legacySortConfig = serie as Series & LegacySeriesSortConfig;
    return isSeriesSortDirection(legacySortConfig.tooltipSortByValue)
        ? legacySortConfig.tooltipSortByValue
        : undefined;
};

const stripLegacyTooltipSortConfig = (serie: Series): Series => {
    const stripped = { ...serie } as Series & LegacySeriesSortConfig;
    delete stripped.tooltipSortByValue;
    return stripped;
};

export const normalizeSeriesSortConfig = (serie: Series): Series => {
    const normalized = stripLegacyTooltipSortConfig({ ...serie });

    if (isSeriesSortDirection(serie.stackSeriesSortByValue)) {
        normalized.stackSeriesSortByValue = serie.stackSeriesSortByValue;
    } else {
        delete normalized.stackSeriesSortByValue;
    }

    if (isSeriesSortDirection(serie.seriesSortByValue)) {
        normalized.seriesSortByValue = serie.seriesSortByValue;
    } else {
        delete normalized.seriesSortByValue;
    }

    return normalized;
};

/**
 * Legacy charts stored sorting under `tooltipSortByValue`.
 * Only use when loading saved chart config, not during runtime series rebuilds.
 */
export const migrateLegacySeriesSortConfig = (serie: Series): Series => {
    const normalized = normalizeSeriesSortConfig(serie);
    const legacySortDirection = getLegacyTooltipSortDirection(serie);
    const withoutLegacyTooltipSort = stripLegacyTooltipSortConfig(normalized);

    if (!legacySortDirection) {
        return withoutLegacyTooltipSort;
    }

    if (
        withoutLegacyTooltipSort.seriesSortByValue !== undefined ||
        withoutLegacyTooltipSort.stackSeriesSortByValue !== undefined
    ) {
        return withoutLegacyTooltipSort;
    }

    if (
        serie.type === CartesianSeriesType.LINE ||
        serie.areaStyle !== undefined
    ) {
        return {
            ...withoutLegacyTooltipSort,
            seriesSortByValue: legacySortDirection,
        };
    }

    if (serie.stack && serie.type === CartesianSeriesType.BAR) {
        return {
            ...withoutLegacyTooltipSort,
            stackSeriesSortByValue: legacySortDirection,
        };
    }

    return withoutLegacyTooltipSort;
};

export const migrateLegacySeriesListSortConfig = (series: Series[]): Series[] =>
    series.map(migrateLegacySeriesSortConfig);

export const normalizeSeriesListSortConfig = (series: Series[]): Series[] =>
    series.map(normalizeSeriesSortConfig);

export const getStackSeriesSortDirection = (
    series: Series[] | undefined,
): SeriesSortDirection | undefined => {
    if (!series) return undefined;
    for (const serie of series) {
        if (isSeriesSortDirection(serie.stackSeriesSortByValue)) {
            return serie.stackSeriesSortByValue;
        }
    }
    return undefined;
};

export const getSeriesSortDirection = (
    series: Series[] | undefined,
): SeriesSortDirection | undefined => {
    if (!series) return undefined;
    for (const serie of series) {
        if (isSeriesSortDirection(serie.seriesSortByValue)) {
            return serie.seriesSortByValue;
        }
    }
    return undefined;
};
