import {
    convertFormattedValue,
    getItemLabel,
    isCustomDimension,
    isDimension,
    isField,
    isMetric,
    isNumericItem,
    isTableCalculation,
    itemsInMetricQuery,
    type ColumnProperties,
    type ConditionalFormattingConfig,
    type ConditionalFormattingMinMaxMap,
    type DashboardFilters,
    type ItemsMap,
    type MetricQuery,
    type ParametersValuesMap,
    type PivotConfig,
    type PivotData,
    type PivotMetricHeaderPosition,
    type TableCellAlignment,
    type TableChart,
} from '@lightdash/common';
import { createWorkerFactory, useWorker } from '@shopify/react-web-worker';
import isEqual from 'lodash/isEqual';
import uniq from 'lodash/uniq';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useEmbed from '../../ee/providers/Embed/useEmbed';
import { useMergeSafe } from '../../features/mergeQuery/context/useMerge';
import { useCalculateSubtotals } from '../useCalculateSubtotals';
import { useCalculateTotal } from '../useCalculateTotal';
import { type InfiniteQueryResults } from '../useQueryResults';
import getDataAndColumns from './getDataAndColumns';
import { useLocalColumnWidths } from './useLocalColumnWidths';

const createWorker = createWorkerFactory(
    () => import('@lightdash/common/src/pivot/pivotQueryResults'),
);

const useTableConfig = (
    tableChartConfig: TableChart | undefined,
    resultsData:
        | (InfiniteQueryResults & {
              metricQuery?: MetricQuery;
              fields?: ItemsMap;
          })
        | undefined,
    itemsMap: ItemsMap | undefined,
    columnOrder: string[],
    pivotDimensions: string[] | undefined,
    pivotTableMaxColumnLimit: number,
    savedChartUuid?: string,
    dashboardFilters?: DashboardFilters,
    invalidateCache?: boolean,
    parameters?: ParametersValuesMap,
    dashboardSlug?: string,
    dashboardName?: string,
    /** Dashboard uuid 全局唯一，slug 只在项目内唯一 */
    dashboardUuid?: string,
    /** Explore 编辑模式：宽度写回 chart 配置，忽略本地覆盖 */
    isEditMode?: boolean,
    /** 看板 tile（本地宽度按 tile 隔离；图表页无此值） */
    tileUuid?: string,
) => {
    const { embedToken } = useEmbed();
    const { localColumnWidths, setLocalColumnWidth } = useLocalColumnWidths(
        savedChartUuid,
        tileUuid,
    );

    const [showColumnCalculation, setShowColumnCalculation] = useState<boolean>(
        !!tableChartConfig?.showColumnCalculation,
    );

    const [showRowCalculation, setShowRowCalculation] = useState<boolean>(
        !!tableChartConfig?.showRowCalculation,
    );

    const [conditionalFormattings, setConditionalFormattings] = useState<
        ConditionalFormattingConfig[]
    >(tableChartConfig?.conditionalFormattings ?? []);

    const [showTableNames, setShowTableNames] = useState<boolean>(
        tableChartConfig?.showTableNames === undefined
            ? true
            : tableChartConfig.showTableNames,
    );
    const hasUserSetShowTableNames = useRef(false);
    const hasAutoDetectedShowTableNames = useRef(false);

    const handleSetShowTableNames = useCallback(
        (value: boolean | ((prev: boolean) => boolean)) => {
            hasUserSetShowTableNames.current = true;
            setShowTableNames(value);
        },
        [],
    );
    const [showResultsTotal, setShowResultsTotal] = useState<boolean>(
        tableChartConfig?.showResultsTotal ?? false,
    );
    const [enablePagination, setEnablePagination] = useState<boolean>(
        tableChartConfig?.enablePagination ?? false,
    );
    const [pageSize, setPageSize] = useState<number>(
        tableChartConfig?.pageSize ?? 10,
    );
    const [showSubtotals, setShowSubtotals] = useState<boolean>(
        tableChartConfig?.showSubtotals ?? false,
    );
    const [showRowGrouping, setShowRowGrouping] = useState<boolean>(
        tableChartConfig?.showRowGrouping ?? false,
    );
    const [hideRowNumbers, setHideRowNumbers] = useState<boolean>(
        tableChartConfig?.hideRowNumbers === undefined
            ? false
            : tableChartConfig.hideRowNumbers,
    );

    const [metricsAsRows, setMetricsAsRows] = useState<boolean>(
        tableChartConfig?.metricsAsRows || false,
    );

    const [pivotMetricHeaderPosition, setPivotMetricHeaderPosition] =
        useState<PivotMetricHeaderPosition>(
            tableChartConfig?.pivotMetricHeaderPosition ?? 'bottom',
        );
    const [cellAlignment, setCellAlignment] = useState<TableCellAlignment>(
        tableChartConfig?.cellAlignment ?? 'left',
    );
    const [pivotRowDimensionAlignment, setPivotRowDimensionAlignment] =
        useState<TableCellAlignment>(
            tableChartConfig?.pivotRowDimensionAlignment ?? 'left',
        );
    const [pivotAutoFillWidth, setPivotAutoFillWidth] = useState<boolean>(
        tableChartConfig?.pivotAutoFillWidth ?? false,
    );
    const [showFieldDescriptionTooltip, setShowFieldDescriptionTooltip] =
        useState<boolean>(
            tableChartConfig?.showFieldDescriptionTooltip ?? true,
        );
    const [pivotColumnMaxWidth, setPivotColumnMaxWidth] = useState<
        number | undefined
    >(tableChartConfig?.pivotColumnMaxWidth);
    const [pivotDimensionColumnMaxWidth, setPivotDimensionColumnMaxWidth] =
        useState<number | undefined>(
            tableChartConfig?.pivotDimensionColumnMaxWidth,
        );

    useEffect(() => {
        hasUserSetShowTableNames.current = false;
        hasAutoDetectedShowTableNames.current = false;
    }, [savedChartUuid]);

    useEffect(() => {
        if (tableChartConfig?.showTableNames !== undefined) {
            const configuredShowTableNames = tableChartConfig.showTableNames;

            setShowTableNames((current) =>
                current === configuredShowTableNames
                    ? current
                    : configuredShowTableNames,
            );
            hasAutoDetectedShowTableNames.current = true;
        }
    }, [tableChartConfig?.showTableNames]);

    useEffect(() => {
        if (
            hasUserSetShowTableNames.current ||
            hasAutoDetectedShowTableNames.current
        ) {
            return;
        }
        if (tableChartConfig?.showTableNames !== undefined) {
            return;
        }
        if (itemsMap === undefined) {
            return;
        }

        const uniqueTableCount = Object.values(itemsMap).reduce<string[]>(
            (acc, item) => {
                if (isField(item)) {
                    acc.push(item.table);
                }
                return uniq(acc);
            },
            [],
        ).length;

        hasAutoDetectedShowTableNames.current = true;

        if (uniqueTableCount > 1) {
            setShowTableNames(true);
        }
    }, [itemsMap, tableChartConfig?.showTableNames]);

    const [columnProperties, setColumnProperties] = useState<
        Record<string, ColumnProperties>
    >(tableChartConfig?.columns === undefined ? {} : tableChartConfig?.columns);

    const selectedItemIds = useMemo(() => {
        return resultsData?.metricQuery
            ? itemsInMetricQuery(resultsData.metricQuery)
            : undefined;
    }, [resultsData?.metricQuery]);
    const knownFieldIdsRef = useRef<Set<string>>(new Set());

    const getFieldLabelDefault = useCallback(
        (fieldId: string | null | undefined) => {
            if (!fieldId || !itemsMap || !(fieldId in itemsMap))
                return undefined;

            const item = itemsMap[fieldId];

            if (isField(item) && !showTableNames) {
                return item.label;
            } else {
                return getItemLabel(item);
            }
        },
        [itemsMap, showTableNames],
    );

    const getFieldLabelOverride = useCallback(
        (fieldId: string | null | undefined) => {
            return fieldId ? columnProperties[fieldId]?.name : undefined;
        },
        [columnProperties],
    );

    const getField = useCallback(
        (fieldId: string) => itemsMap && itemsMap[fieldId],
        [itemsMap],
    );

    const getFieldLabel = useCallback(
        (fieldId: string | null | undefined) => {
            const labelOverride = getFieldLabelOverride(fieldId);

            if (!labelOverride) {
                return getFieldLabelDefault(fieldId);
            }

            const item = fieldId && itemsMap ? itemsMap[fieldId] : undefined;

            // 与 getDataAndColumns 的表格表头规则一致：自定义列名里固化的
            // 「表名 」前缀先剥掉，仅在显示表名时加回（透视表也走这里）
            if (isField(item)) {
                const tableNamePrefix = `${item.tableLabel} `;
                const labelWithoutTableName = labelOverride.startsWith(
                    tableNamePrefix,
                )
                    ? labelOverride.slice(tableNamePrefix.length)
                    : labelOverride;

                return showTableNames
                    ? `${item.tableLabel} ${labelWithoutTableName}`
                    : labelWithoutTableName;
            }

            return labelOverride;
        },
        [getFieldLabelOverride, getFieldLabelDefault, itemsMap, showTableNames],
    );

    // This is controlled by the state in this component.
    // User configures the names and visibilty of these in the config panel
    const isColumnVisible = useCallback(
        (fieldId: string) => {
            // Pivot *column* dimensions must stay visible (they define the pivot
            // header groups). Index/row dimensions may be hidden for display
            // while remaining in the query sort and pivot grouping keys.
            if (pivotDimensions?.includes(fieldId)) {
                return true;
            }

            return columnProperties[fieldId]?.visible ?? true;
        },
        [pivotDimensions, columnProperties],
    );
    const isColumnFrozen = useCallback(
        (fieldId: string) => columnProperties[fieldId]?.frozen === true,
        [columnProperties],
    );

    /**
     * 行维度 = 查询维度里、未被透视到「列」的维度（含自定义维度）。
     * 透视表必须保留至少一个可见行维度，否则 pivot 无法渲染
     * （后端抛 ParameterError: Cannot hide every row dimension），
     * 因此当某行维度是最后一个可见行维度时，UI 要禁用其隐藏操作。
     * 非透视表没有此限制（隐藏维度只影响前端展示列）。
     */
    const isLastVisibleRowDimension = useCallback(
        (fieldId: string) => {
            if (!pivotDimensions || pivotDimensions.length === 0) return false;
            // 透视「列」维度的禁用逻辑与这里无关（它们不能被隐藏，另有一套禁用）
            if (pivotDimensions.includes(fieldId)) return false;
            // 已隐藏的列走的是「显示」操作，不受此限制
            if (!isColumnVisible(fieldId)) return false;

            const field = getField(fieldId);
            if (!field || !(isDimension(field) || isCustomDimension(field))) {
                return false;
            }

            // 没有其他可见行维度时，自己就是最后一个
            return !(selectedItemIds ?? []).some((otherId) => {
                if (otherId === fieldId) return false;
                if (pivotDimensions.includes(otherId)) return false;
                if (!isColumnVisible(otherId)) return false;
                const other = getField(otherId);
                return (
                    !!other && (isDimension(other) || isCustomDimension(other))
                );
            });
        },
        [pivotDimensions, isColumnVisible, getField, selectedItemIds],
    );

    /** 列宽优先级：本地覆盖（仅非编辑模式）> 图表配置 > undefined（自动） */
    const getColumnWidth = useCallback(
        (fieldId: string) =>
            (isEditMode ? undefined : localColumnWidths[fieldId]) ??
            columnProperties[fieldId]?.width,
        [columnProperties, isEditMode, localColumnWidths],
    );

    const isPivotTableEnabled =
        resultsData?.metricQuery &&
        resultsData.metricQuery.metrics.length > 0 &&
        resultsData.rows.length &&
        pivotDimensions &&
        pivotDimensions.length > 0;

    const dimensions = useMemo(() => {
        if (!itemsMap) return [];

        return columnOrder.filter((fieldId) => {
            const item = itemsMap[fieldId];
            return item && (isDimension(item) || isCustomDimension(item));
        });
    }, [columnOrder, itemsMap]);

    const numUnpivotedDimensions =
        dimensions.length - (pivotDimensions?.length || 0);

    // Subtotals re-derive from the metric query behind the source query. A
    // merge has no such query — its metric query describes the merged result
    // rather than anything the warehouse can be asked to group again.
    const isMerged = !!useMergeSafe()?.mergeResults;
    const canUseSubtotals = useMemo(() => {
        return !metricsAsRows && numUnpivotedDimensions > 1 && !isMerged;
    }, [metricsAsRows, numUnpivotedDimensions, isMerged]);

    // Once dimensions are loaded, if there are not enough dimensions to use subtotals then
    // turn off "Show subtotals" so that "Show metrics as rows" can be enabled.
    useEffect(() => {
        if (dimensions.length > 0 && numUnpivotedDimensions < 2) {
            setShowSubtotals(false);
            setShowRowGrouping(false);
        }
    }, [dimensions.length, numUnpivotedDimensions]);

    const dashboardContext =
        dashboardSlug || dashboardName || dashboardUuid
            ? { dashboardSlug, dashboardName, dashboardUuid }
            : undefined;

    const { data: totalCalculations } = useCalculateTotal(
        savedChartUuid
            ? {
                  savedChartUuid,
                  fieldIds: selectedItemIds,
                  dashboardFilters,
                  invalidateCache,
                  itemsMap,
                  showColumnCalculation:
                      tableChartConfig?.showColumnCalculation,
                  embedToken,
                  parameters,
                  dashboardContext,
              }
            : {
                  metricQuery: resultsData?.metricQuery,
                  explore: resultsData?.metricQuery?.exploreName,
                  fieldIds: selectedItemIds,
                  itemsMap,
                  showColumnCalculation:
                      tableChartConfig?.showColumnCalculation,
                  // embed token is not necessary here because embeds don't use metricQuery for table calculations
                  embedToken: undefined,
                  parameters,
                  dashboardContext,
              },
    );

    const { data: groupedSubtotals } = useCalculateSubtotals(
        embedToken && savedChartUuid
            ? {
                  savedChartUuid,
                  dashboardFilters,
                  invalidateCache,
                  showSubtotals,
                  columnOrder,
                  pivotDimensions,
                  embedToken,
                  dashboardContext,
              }
            : {
                  metricQuery: resultsData?.metricQuery,
                  explore: resultsData?.metricQuery?.exploreName,
                  showSubtotals,
                  columnOrder,
                  pivotDimensions,
                  embedToken: undefined,
                  parameters,
                  dashboardContext,
              },
    );

    const columns = useMemo(() => {
        if (!selectedItemIds || !itemsMap) {
            return [];
        }

        if (pivotDimensions && pivotDimensions.length > 0) {
            return [];
        }

        return getDataAndColumns({
            itemsMap,
            selectedItemIds,
            isColumnVisible,
            showTableNames,
            getFieldLabelOverride,
            columnProperties,
            cellAlignment,
            isColumnFrozen,
            getColumnWidth,
            columnOrder,
            totals: totalCalculations,
            groupedSubtotals,
        });
    }, [
        columnOrder,
        selectedItemIds,
        pivotDimensions,
        itemsMap,
        columnProperties,
        isColumnVisible,
        showTableNames,
        cellAlignment,
        isColumnFrozen,
        getColumnWidth,
        getFieldLabelOverride,
        totalCalculations,
        groupedSubtotals,
    ]);
    const worker = useWorker(createWorker);
    const [pivotTableData, setPivotTableData] = useState<{
        loading: boolean;
        data: PivotData | undefined;
        error: undefined | string;
    }>({
        loading: false,
        data: undefined,
        error: undefined,
    });

    useEffect(() => {
        if (
            !pivotDimensions ||
            pivotDimensions.length === 0 ||
            !resultsData?.metricQuery ||
            resultsData.rows.length === 0
        ) {
            setPivotTableData((prevState) => {
                // Only update if values are different
                if (
                    prevState.loading !== false ||
                    prevState.data !== undefined ||
                    prevState.error !== undefined
                ) {
                    return {
                        loading: false,
                        data: undefined,
                        error: undefined,
                    };
                }
                // Return previous state if no changes needed
                return prevState;
            });

            return;
        }

        setPivotTableData((prevState) => ({
            ...prevState,
            loading: true,
            error: undefined,
        }));

        const hiddenMetricFieldIds = selectedItemIds?.filter((fieldId) => {
            const field = getField(fieldId);

            return (
                !isColumnVisible(fieldId) &&
                field &&
                ((isField(field) && isMetric(field)) ||
                    isTableCalculation(field))
            );
        });

        const hiddenDimensionFieldIds = selectedItemIds?.filter((fieldId) => {
            const field = getField(fieldId);
            if (!field || isColumnVisible(fieldId)) return false;
            // Never treat the pivoted column dims as hideable index dims
            if (pivotDimensions?.includes(fieldId)) return false;
            return isDimension(field) || isCustomDimension(field);
        });

        const pivotConfig: PivotConfig = {
            pivotDimensions,
            metricsAsRows,
            columnOrder,
            hiddenMetricFieldIds,
            hiddenDimensionFieldIds,
            columnTotals: tableChartConfig?.showColumnCalculation,
            rowTotals: tableChartConfig?.showRowCalculation,
        };

        if (resultsData.pivotDetails) {
            worker
                .convertSqlPivotedRowsToPivotData({
                    rows: resultsData.rows,
                    pivotDetails: resultsData.pivotDetails,
                    pivotConfig,
                    getField,
                    getFieldLabel,
                    groupedSubtotals,
                })
                .then((data) => {
                    setPivotTableData({
                        loading: false,
                        data: data,
                        error: undefined,
                    });
                })
                .catch((e) => {
                    setPivotTableData({
                        loading: false,
                        data: undefined,
                        error: e.message,
                    });
                });
        } else {
            worker
                .pivotQueryResults({
                    pivotConfig,
                    metricQuery: resultsData.metricQuery,
                    rows: resultsData.rows,
                    groupedSubtotals,
                    options: {
                        maxColumns: pivotTableMaxColumnLimit,
                    },
                    getField,
                    getFieldLabel,
                })
                .then((data) => {
                    setPivotTableData({
                        loading: false,
                        data: data,
                        error: undefined,
                    });
                })
                .catch((e) => {
                    setPivotTableData({
                        loading: false,
                        data: undefined,
                        error: e.message,
                    });
                });
        }
    }, [
        resultsData,
        pivotDimensions,
        columnOrder,
        metricsAsRows,
        selectedItemIds,
        isColumnVisible,
        getField,
        getFieldLabel,
        tableChartConfig?.showColumnCalculation,
        tableChartConfig?.showRowCalculation,
        worker,
        pivotTableMaxColumnLimit,
        groupedSubtotals,
    ]);

    // 外部替换配置时回灌列属性（重置 / 切换历史版本 / 换图表）。
    // 三种情况必须区分开，否则会打架：
    // 1. 首次挂载：已由 useState 初值处理
    // 2. 自己改动的回流（我们 -> 父级 -> 再传回来）：与当前 state 相同，跳过
    // 3. prune（删掉不在查询里的列）：父级配置没变化，跳过，否则「采纳 -> prune」死循环
    const columnPropertiesRef = useRef(columnProperties);
    columnPropertiesRef.current = columnProperties;
    const lastIncomingColumnsRef = useRef<
        Record<string, ColumnProperties> | undefined
    >(undefined);
    useEffect(() => {
        const incoming = tableChartConfig?.columns ?? {};
        const previousIncoming = lastIncomingColumnsRef.current;
        lastIncomingColumnsRef.current = incoming;

        if (previousIncoming === undefined) return;
        if (isEqual(incoming, previousIncoming)) return;
        if (isEqual(incoming, columnPropertiesRef.current)) return;

        setColumnProperties(incoming);
    }, [tableChartConfig?.columns]);

    // 只删「本次会话里出现过、现在从查询中消失」的列属性。
    // 首帧的 resultsData.metricQuery 可能是上一页残留或上一份查询（explorerStore 是模块级单例、
    // useQueryResults 开了 keepPreviousData），按它判断会把已保存的列配置整体删掉并回写落库。
    useEffect(() => {
        // 没有可用字段集时不判断（避免用空集合清空全部配置）
        if (!selectedItemIds || selectedItemIds.length === 0) return;

        const knownFieldIds = knownFieldIdsRef.current;
        selectedItemIds.forEach((fieldId) => knownFieldIds.add(fieldId));

        setColumnProperties((previous) => {
            const removedFieldIds = Object.keys(previous).filter(
                (fieldId) =>
                    !selectedItemIds.includes(fieldId) &&
                    knownFieldIds.has(fieldId),
            );
            if (removedFieldIds.length === 0) return previous;

            // 一帧就要删掉全部列属性时，更可能是结果来源变了（merge/分页表/跨图表残留），
            // 而不是用户逐个移除了字段。此时保守保留：孤儿配置不渲染、不报错，
            // 但一次误删会永久丢失用户设置。
            const wouldRemoveAll =
                removedFieldIds.length === Object.keys(previous).length &&
                removedFieldIds.length > 1;
            if (wouldRemoveAll) return previous;

            const next = { ...previous };
            removedFieldIds.forEach((fieldId) => delete next[fieldId]);
            return next;
        });
    }, [selectedItemIds]);

    const updateColumnProperty = useCallback(
        (field: string, properties: Partial<ColumnProperties>) => {
            setColumnProperties((prevColumnProperties) => {
                const newProperties =
                    field in prevColumnProperties
                        ? {
                              ...prevColumnProperties[field],
                              ...properties,
                          }
                        : {
                              ...properties,
                          };

                return {
                    ...prevColumnProperties,
                    [field]: newProperties,
                };
            });
        },
        [],
    );

    const handleSetConditionalFormattings = useCallback(
        (configs: ConditionalFormattingConfig[]) => {
            setConditionalFormattings(configs);
        },
        [],
    );

    const minMaxMap = useMemo(() => {
        if (!itemsMap || !resultsData || resultsData.rows.length === 0) {
            return undefined;
        }

        // Build set of fieldIds that need min/max calculation
        const fieldsNeedingMinMax = new Set<string>();

        // Add fields with conditional formatting
        conditionalFormattings?.forEach((config) => {
            if (config.target) {
                fieldsNeedingMinMax.add(config.target.fieldId);
            }
        });

        // Add fields with bar chart display style
        Object.entries(columnProperties).forEach(([fieldId, props]) => {
            if (props.displayStyle === 'bar') {
                fieldsNeedingMinMax.add(fieldId);
            }
        });

        // If no fields need min/max, return undefined
        if (fieldsNeedingMinMax.size === 0) {
            return undefined;
        }

        return Object.entries(itemsMap)
            .filter(([_, field]) => isNumericItem(field))
            .filter(([fieldId]) => fieldsNeedingMinMax.has(fieldId))
            .filter(([fieldId]) => isColumnVisible(fieldId))
            .filter(([fieldId]) => fieldId in resultsData.rows[0])
            .reduce<ConditionalFormattingMinMaxMap>((acc, [fieldId, field]) => {
                const columnValues = resultsData.rows
                    .map((row) => row[fieldId].value.raw)
                    .filter(
                        (value) =>
                            value !== undefined &&
                            value !== null &&
                            value !== '',
                    )
                    .map((value) => Number(value))
                    .filter((value) => !Number.isNaN(value))
                    .map((value) => convertFormattedValue(value, field))
                    .filter((value) => typeof value === 'number');

                if (columnValues.length === 0) {
                    return acc;
                }

                return {
                    ...acc,
                    [fieldId]: {
                        min: Math.min(...(columnValues as number[])),
                        max: Math.max(...(columnValues as number[])),
                    },
                };
            }, {});
    }, [
        conditionalFormattings,
        columnProperties,
        isColumnVisible,
        itemsMap,
        resultsData,
    ]);

    const validConfig: TableChart = useMemo(
        () => ({
            showColumnCalculation,
            showRowCalculation,
            showTableNames,
            showFieldDescriptionTooltip,
            showResultsTotal,
            enablePagination,
            pageSize,
            showSubtotals,
            showRowGrouping,
            columns: columnProperties,
            hideRowNumbers,
            conditionalFormattings,
            metricsAsRows,
            pivotMetricHeaderPosition,
            pivotAutoFillWidth,
            pivotDimensionColumnMaxWidth,
            pivotColumnMaxWidth,
            cellAlignment,
            pivotRowDimensionAlignment,
        }),
        [
            showColumnCalculation,
            showRowCalculation,
            hideRowNumbers,
            showTableNames,
            showFieldDescriptionTooltip,
            showResultsTotal,
            enablePagination,
            pageSize,
            showSubtotals,
            showRowGrouping,
            columnProperties,
            conditionalFormattings,
            metricsAsRows,
            pivotMetricHeaderPosition,
            pivotAutoFillWidth,
            pivotDimensionColumnMaxWidth,
            pivotColumnMaxWidth,
            cellAlignment,
            pivotRowDimensionAlignment,
        ],
    );

    return useMemo(
        () => ({
            selectedItemIds,
            columnOrder,
            validConfig,
            showColumnCalculation,
            setShowColumnCalculation,
            showRowCalculation,
            setShowRowCalculation,
            showTableNames,
            setShowTableNames: handleSetShowTableNames,
            hideRowNumbers,
            setHideRowNumbers,
            showResultsTotal,
            setShowResultsTotal,
            enablePagination,
            setEnablePagination,
            pageSize,
            setPageSize,
            showSubtotals,
            setShowSubtotals,
            showRowGrouping,
            setShowRowGrouping,
            columnProperties,
            setColumnProperties,
            updateColumnProperty,
            columns,
            getFieldLabelOverride,
            getFieldLabelDefault,
            getFieldLabel,
            getField,
            isColumnVisible,
            isColumnFrozen,
            isLastVisibleRowDimension,
            getColumnWidth,
            localColumnWidths,
            setLocalColumnWidth,
            minMaxMap,
            conditionalFormattings,
            onSetConditionalFormattings: handleSetConditionalFormattings,
            pivotTableData,
            metricsAsRows,
            setMetricsAsRows,
            pivotMetricHeaderPosition,
            setPivotMetricHeaderPosition,
            pivotAutoFillWidth,
            setPivotAutoFillWidth,
            showFieldDescriptionTooltip,
            setShowFieldDescriptionTooltip,
            pivotDimensionColumnMaxWidth,
            setPivotDimensionColumnMaxWidth,
            pivotColumnMaxWidth,
            setPivotColumnMaxWidth,
            cellAlignment,
            setCellAlignment,
            pivotRowDimensionAlignment,
            setPivotRowDimensionAlignment,
            isPivotTableEnabled,
            canUseSubtotals,
            groupedSubtotals,
        }),
        [
            selectedItemIds,
            columnOrder,
            validConfig,
            showColumnCalculation,
            setShowColumnCalculation,
            showRowCalculation,
            setShowRowCalculation,
            showTableNames,
            handleSetShowTableNames,
            hideRowNumbers,
            setHideRowNumbers,
            showResultsTotal,
            setShowResultsTotal,
            enablePagination,
            setEnablePagination,
            pageSize,
            setPageSize,
            showSubtotals,
            setShowSubtotals,
            showRowGrouping,
            setShowRowGrouping,
            columnProperties,
            setColumnProperties,
            updateColumnProperty,
            columns,
            getFieldLabelOverride,
            getFieldLabelDefault,
            getFieldLabel,
            getField,
            isColumnVisible,
            isColumnFrozen,
            isLastVisibleRowDimension,
            getColumnWidth,
            localColumnWidths,
            setLocalColumnWidth,
            minMaxMap,
            conditionalFormattings,
            handleSetConditionalFormattings,
            pivotTableData,
            metricsAsRows,
            setMetricsAsRows,
            pivotMetricHeaderPosition,
            setPivotMetricHeaderPosition,
            pivotAutoFillWidth,
            setPivotAutoFillWidth,
            showFieldDescriptionTooltip,
            setShowFieldDescriptionTooltip,
            pivotDimensionColumnMaxWidth,
            setPivotDimensionColumnMaxWidth,
            pivotColumnMaxWidth,
            setPivotColumnMaxWidth,
            cellAlignment,
            setCellAlignment,
            pivotRowDimensionAlignment,
            setPivotRowDimensionAlignment,
            isPivotTableEnabled,
            canUseSubtotals,
            groupedSubtotals,
        ],
    );
};

export default useTableConfig;
