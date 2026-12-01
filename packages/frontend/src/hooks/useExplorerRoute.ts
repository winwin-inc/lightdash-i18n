import {
    ChartType,
    CustomDimensionType,
    DateGranularity,
    getItemId,
    isCartesianChartConfig,
    type ChartConfig,
    type CreateSavedChartVersion,
    type CustomBinDimension,
    type CustomDimension,
    type Metric,
    type MetricQuery,
} from '@lightdash/common';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
    useLocation,
    useNavigate,
    useParams,
    useSearchParams,
} from 'react-router';
import {
    explorerActions,
    selectFromDashboard,
    selectMetricQuery,
    selectTableName,
    useExplorerDispatch,
    useExplorerSelector,
} from '../features/explorer/store';
import {
    defaultQueryExecution,
    defaultState,
} from '../providers/Explorer/defaultState';
import {
    ExplorerSection,
    type ExplorerReduceState,
} from '../providers/Explorer/types';
import useExplorerContext from '../providers/Explorer/useExplorerContext';
import useToaster from './toaster/useToaster';

export const DEFAULT_EMPTY_EXPLORE_CONFIG: CreateSavedChartVersion = {
    tableName: '',
    metricQuery: {
        exploreName: '',
        dimensions: [],
        metrics: [],
        tableCalculations: [],
        filters: {},
        sorts: [],
        limit: 500,
    },
    chartConfig: {
        type: ChartType.CARTESIAN,
        config: {
            layout: {},
            eChartsConfig: {},
        },
    },
    tableConfig: {
        columnOrder: [],
    },
};

export const getExplorerUrlFromCreateSavedChartVersion = (
    projectUuid: string | undefined,
    createSavedChart: CreateSavedChartVersion,
    // Pass true to preserve long url. This is sometimes desireable when we want
    // all of the information in the URL, but don't use it for navigation.
    // For example, the explore from here button uses the entire URL to create
    // shareable, shortened links.
    preserveLongUrl?: boolean,
    fromDashboard?: string | null,
): { pathname: string; search: string } => {
    if (!projectUuid) {
        return { pathname: '', search: '' };
    }
    const newParams = new URLSearchParams();

    let stringifiedChart = JSON.stringify(createSavedChart);
    const stringifiedChartSize = stringifiedChart.length;
    if (
        stringifiedChartSize > 3000 &&
        !preserveLongUrl &&
        isCartesianChartConfig(createSavedChart.chartConfig.config)
    ) {
        console.warn(
            `Chart config is too large to store in url "${stringifiedChartSize}", removing series to reduce size`,
        );
        const reducedCreateSavedChart = {
            ...createSavedChart,
            chartConfig: {
                ...createSavedChart.chartConfig,
                config: {
                    ...createSavedChart.chartConfig.config,
                    eChartsConfig: {},
                },
            },
        };
        stringifiedChart = JSON.stringify(reducedCreateSavedChart);
        console.info(
            `Reduced chart config size from "${stringifiedChartSize}" to "${stringifiedChart.length}"`,
        );
    }
    newParams.set('create_saved_chart_version', stringifiedChart);

    if (fromDashboard) {
        newParams.set('fromDashboard', fromDashboard);
    }

    return {
        pathname: `/projects/${projectUuid}/tables/${createSavedChart.tableName}`,
        search: newParams.toString(),
    };
};

export const useDateZoomGranularitySearch = (): DateGranularity | undefined => {
    const { search } = useLocation();

    const searchParams = new URLSearchParams(search);
    const dateZoomParam = searchParams.get('dateZoom');
    const dateZoom = Object.values(DateGranularity).find(
        (granularity) =>
            granularity.toLowerCase() === dateZoomParam?.toLowerCase(),
    );
    return dateZoom;
};

// To handle older url params where exploreName wasn't required
type BackwardsCompatibleCreateSavedChartVersionUrlParam = Omit<
    CreateSavedChartVersion,
    'metricQuery'
> & {
    metricQuery: Omit<MetricQuery, 'exploreName'> & { exploreName?: string };
};

const parseChartFromExplorerSearchParams = (
    search: string,
): CreateSavedChartVersion | undefined => {
    const searchParams = new URLSearchParams(search);
    const chartConfigSearchParam = searchParams.get(
        'create_saved_chart_version',
    );
    if (chartConfigSearchParam) {
        const parsedValue: BackwardsCompatibleCreateSavedChartVersionUrlParam =
            JSON.parse(chartConfigSearchParam);
        return {
            ...parsedValue,
            metricQuery: {
                ...parsedValue.metricQuery,
                exploreName:
                    parsedValue.metricQuery.exploreName ||
                    parsedValue.tableName,
                customDimensions:
                    parsedValue.metricQuery.customDimensions?.map<CustomDimension>(
                        (customDimension) => {
                            if (customDimension.type === undefined) {
                                return {
                                    ...(customDimension as CustomBinDimension),
                                    type: CustomDimensionType.BIN, // add type for backwards compatibility
                                };
                            } else {
                                return customDimension;
                            }
                        },
                    ),
            },
        };
    }
};

export const useExplorerRoute = () => {
    const navigate = useNavigate();
    const pathParams = useParams<{
        projectUuid: string;
        tableId: string | undefined;
    }>();

    const reduxDispatch = useExplorerDispatch();
    const setTableNameContext = useExplorerContext(
        (context) => context.actions.setTableName,
    );
    const clearExplore = useExplorerContext(
        (context) => context.actions.clearExplore,
    );
    const mergedUnsavedChartVersion = useExplorerContext(
        (context) => context.state.mergedUnsavedChartVersion,
    );
    const metricQuery = useExplorerSelector(selectMetricQuery);
    const tableName = useExplorerSelector(selectTableName);
    const fromDashboardFromRedux = useExplorerSelector(selectFromDashboard);
    const [searchParams] = useSearchParams();
    // 当前 location 只在 effect 内经 ref 读取，**不能**进下方 effect 的 deps：
    // 该 effect 从零重建 URL（只保留 focus/search），若任何外部 search 写入
    // （如 merge query 的 ?merge=）都能触发重跑，就会把外部参数抹掉。
    const location = useLocation();
    const locationRef = useRef(location);
    locationRef.current = location;
    const fromDashboard =
        fromDashboardFromRedux ?? searchParams.get('fromDashboard');
    // Primitive deps so chart-version URL sync does not loop on searchParams identity
    const focusParam = searchParams.get('focus');
    const tablesSearchParam = searchParams.get('search');
    // Last URL this effect navigated to. Only *consecutive* navigations to the
    // identical URL are suppressed: the first navigation to a distinct target is
    // always issued, because right after mount / a table switch this effect runs
    // on stale redux state (before ExplorerProvider resets it) and the follow-up
    // navigation to the real target has to supersede that stale one.
    const lastNavigatedUrlRef = useRef<string | null>(null);

    // Update url params based on pristine state
    // Only sync URL when we're actually on a table page (pathParams.tableId exists)
    useEffect(() => {
        if (pathParams.tableId && metricQuery && tableName) {
            const nextUrl = getExplorerUrlFromCreateSavedChartVersion(
                pathParams.projectUuid,
                {
                    ...mergedUnsavedChartVersion,
                    metricQuery,
                },
                false,
                fromDashboard,
            );
            // Preserve tables-list restore params that getExplorerUrl* does not know about
            const nextParams = new URLSearchParams(nextUrl.search);
            if (focusParam) {
                nextParams.set('focus', focusParam);
            }
            if (tablesSearchParam) {
                nextParams.set('search', tablesSearchParam);
            }
            // Navigate only when the URL is not already the target, or when the
            // target differs from the previous navigation (see lastNavigatedUrlRef).
            // An unconditional replace bumps location.key and re-runs every
            // location-keyed consumer on each metricQuery/tableName change. Both
            // sides go through URLSearchParams so a leading '?' / encoding
            // differences don't produce a false "changed".
            const nextSearch = nextParams.toString();
            const targetUrl = `${nextUrl.pathname}?${nextSearch}`;
            const { pathname: currentPathname, search: currentSearch } =
                locationRef.current;
            const currentUrl = `${currentPathname}?${new URLSearchParams(
                currentSearch,
            ).toString()}`;
            if (
                targetUrl === currentUrl &&
                lastNavigatedUrlRef.current === targetUrl
            ) {
                return;
            }
            lastNavigatedUrlRef.current = targetUrl;
            void navigate(
                {
                    pathname: nextUrl.pathname,
                    search: nextSearch,
                },
                { replace: true },
            );
        }
    }, [
        metricQuery,
        navigate,
        pathParams.projectUuid,
        pathParams.tableId,
        mergedUnsavedChartVersion,
        tableName,
        fromDashboard,
        focusParam,
        tablesSearchParam,
    ]);

    useEffect(() => {
        if (!pathParams.tableId) {
            reduxDispatch(explorerActions.reset(defaultState));
            reduxDispatch(explorerActions.resetQueryExecution());
            clearExplore();
        } else {
            setTableNameContext(pathParams.tableId);
        }
    }, [pathParams.tableId, reduxDispatch, setTableNameContext, clearExplore]);
};

export const useExplorerUrlState = (): ExplorerReduceState | undefined => {
    const { showToastError } = useToaster();
    const { t } = useTranslation();
    const { search } = useLocation();
    const pathParams = useParams<{
        projectUuid: string;
        tableId: string | undefined;
    }>();

    const [searchParams] = useSearchParams();
    const fromDashboard = searchParams.get('fromDashboard');

    return useMemo(() => {
        if (pathParams.tableId) {
            try {
                const unsavedChartVersion = parseChartFromExplorerSearchParams(
                    search,
                ) || {
                    tableName: pathParams.tableId,
                    metricQuery: {
                        exploreName: pathParams.tableId,
                        dimensions: [],
                        metrics: [],
                        filters: {},
                        sorts: [],
                        limit: 500,
                        tableCalculations: [],
                        additionalMetrics: [],
                    },
                    pivotConfig: undefined,
                    tableConfig: {
                        columnOrder: [],
                    },
                    chartConfig: {
                        type: ChartType.CARTESIAN,
                        config: { layout: {}, eChartsConfig: {} },
                    },
                };

                return {
                    parameterReferences: [],
                    parameterDefinitions: {},
                    expandedSections: unsavedChartVersion
                        ? [
                              ExplorerSection.VISUALIZATION,
                              ExplorerSection.RESULTS,
                          ]
                        : [ExplorerSection.RESULTS],
                    unsavedChartVersion,
                    modals: {
                        format: {
                            isOpen: false,
                        },
                        additionalMetric: {
                            isOpen: false,
                        },
                        customDimension: {
                            isOpen: false,
                        },
                        writeBack: {
                            isOpen: false,
                        },
                        itemDetail: {
                            isOpen: false,
                        },
                        periodOverPeriodComparison: {
                            isOpen: false,
                        },
                    },
                    parameters: {},
                    fromDashboard: fromDashboard ?? undefined,
                    queryExecution: defaultQueryExecution,
                    chartTablePagination: null,
                };
            } catch (e: any) {
                const errorMessage = e.message ? ` Error: "${e.message}"` : '';
                showToastError({
                    title: t('hooks_explorer_route.parse_url_error'),
                    subtitle: t(
                        'hooks_explorer_route.parse_url_error_subtitle',
                        {
                            errorMessage,
                        },
                    ),
                });
            }
        }
    }, [pathParams, search, showToastError, fromDashboard, t]);
};

export const createMetricPreviewUnsavedChartVersion = (
    metric: Pick<Metric, 'name' | 'table'>,
): CreateSavedChartVersion => {
    let chartConfig: ChartConfig = {
        type: ChartType.BIG_NUMBER,
        config: {},
    };

    return {
        ...DEFAULT_EMPTY_EXPLORE_CONFIG,
        tableName: metric.table,
        chartConfig,
        metricQuery: {
            ...DEFAULT_EMPTY_EXPLORE_CONFIG.metricQuery,
            exploreName: metric.table,
            dimensions: [],
            metrics: [
                getItemId({
                    name: metric.name,
                    table: metric.table,
                }),
            ],
        },
    };
};
