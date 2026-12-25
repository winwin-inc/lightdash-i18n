import {
    Account,
    DownloadFileType,
    MergeQuery,
    MergeQueryChart,
    MergeQueryExecutionMode,
    MetricQuery,
    PivotConfig,
    PivotConfiguration,
    QueryHistory,
    QueryHistoryStatus,
    type CacheMetadata,
    type DashboardFilters,
    type DateZoom,
    type DownloadAsyncQueryResultsPayload,
    type ExportFilterColumn,
    type Filters,
    type ItemsMap,
    type KnexPaginateArgs,
    type ParametersValuesMap,
    type QueryExecutionContext,
    type ResultColumns,
    type ResultsPaginationArgs,
    type RunQueryTags,
    type SortField,
    type UserAttributeValueMap,
} from '@lightdash/common';

export type CommonAsyncQueryArgs = {
    account: Account;
    projectUuid: string;
    invalidateCache?: boolean;
    context: QueryExecutionContext;
    parameters?: ParametersValuesMap;
};

export type GetAsyncQueryResultsArgs = Omit<
    CommonAsyncQueryArgs,
    'context' | 'invalidateCache' | 'parameters'
> &
    ResultsPaginationArgs & {
        queryUuid: string;
    };

export type DownloadAsyncQueryResultsArgs = Omit<
    CommonAsyncQueryArgs,
    'invalidateCache' | 'context' | 'parameters'
> & {
    queryUuid: string;
    type?: DownloadFileType;
    onlyRaw?: boolean;
    showTableNames?: boolean;
    customLabels?: Record<string, string>;
    columnOrder?: string[];
    hiddenFields?: string[];
    pivotConfig?: PivotConfig;
    attachmentDownloadName?: string;
    /**
     * XLSX 专用：保留生成的本地文件并返回路径，供同进程内后续合并使用（省一次 S3 往返）。
     * 调用方负责删除。
     */
    keepTempFile?: boolean;
    /** 导出文件左侧前置的「筛选器常量列」（看板导出用） */
    leadingColumns?: ExportFilterColumn[];
};

export type ScheduleDownloadAsyncQueryResultsArgs = Omit<
    CommonAsyncQueryArgs,
    'invalidateCache' | 'context' | 'parameters'
> &
    Omit<DownloadAsyncQueryResultsPayload, 'userUuid' | 'organizationUuid'>;

export type ExecuteAsyncMetricQueryArgs = CommonAsyncQueryArgs & {
    metricQuery: MetricQuery;
    dateZoom?: DateZoom;
    pivotConfiguration?: PivotConfiguration;
    /** 从看板跳转到探索页时传入，用于保持看板上下文（dashboardSlug/dashboardName 等内置用户属性） */
    dashboardUuid?: string;
};

export type ExecuteAsyncMergeQueryArgs = CommonAsyncQueryArgs & {
    mergeQuery: MergeQuery;
    mode: MergeQueryExecutionMode;
    chart?: MergeQueryChart;
    userAttributeOverrides?: UserAttributeValueMap;
};

export type ExecuteAsyncSavedChartQueryArgs = CommonAsyncQueryArgs & {
    chartUuid: string;
    versionUuid?: string;
    limit?: number | null | undefined;
    offset?: number;
    pivotResults?: boolean;
};

export type ExecuteAsyncDashboardChartQueryArgs = CommonAsyncQueryArgs & {
    chartUuid: string;
    dashboardUuid: string;
    dashboardFilters: DashboardFilters;
    dashboardSorts: SortField[];
    dateZoom?: DateZoom;
    limit?: number | null | undefined;
    offset?: number;
    pivotResults?: boolean;
};

export type ExecuteAsyncUnderlyingDataQueryArgs = CommonAsyncQueryArgs & {
    underlyingDataSourceQueryUuid: string;
    filters: Filters;
    underlyingDataItemId?: string;
    dateZoom?: DateZoom;
    limit?: number;
};

export type ExecuteAsyncFieldValueSearchArgs = CommonAsyncQueryArgs & {
    table: string;
    fieldId: string;
    search: string;
    limit: number;
    /**
     * Raw filters as received from the API (`unknown` in the public contract).
     * Validated to an "and" filter group inside the service before use.
     */
    filters: unknown;
    forceRefresh: boolean;
};

/**
 * Filters of the paginated query history list. `null` means "no filter" for
 * every dimension; `triggeredBy` is the user uuid of the person who triggered
 * the run (registered users only) — when omitted the list is scoped to the
 * runs of the requesting account.
 */
export type QueryHistoryListFilters = {
    statuses: QueryHistoryStatus[] | null;
    contexts: QueryExecutionContext[] | null;
    triggeredBy: string | null;
    search: string | null;
    createdAfter: Date | null;
    createdBefore: Date | null;
};

export type GetQueryHistoryListArgs = {
    account: Account;
    projectUuid: string;
    filters: QueryHistoryListFilters;
    paginateArgs: KnexPaginateArgs;
};

export type QueryHistoryListResult = {
    data: QueryHistory[];
    pagination: {
        page: number;
        pageSize: number;
        totalPageCount: number;
        totalResults: number;
    };
};

export type ExecuteAsyncQueryReturn = {
    queryUuid: string;
    cacheMetadata: CacheMetadata;
};

export type ExecuteAsyncSqlQueryArgs = CommonAsyncQueryArgs & {
    sql: string;
    limit?: number;
    pivotConfiguration?: PivotConfiguration;
};

export type ExecuteAsyncDashboardSqlChartCommonArgs = CommonAsyncQueryArgs & {
    dashboardUuid: string;
    tileUuid: string;
    dashboardFilters: DashboardFilters;
    dashboardSorts: SortField[];
};

export type ExecuteAsyncDashboardSqlChartByUuidArgs =
    ExecuteAsyncDashboardSqlChartCommonArgs & {
        savedSqlUuid: string;
        limit?: number;
    };

export type ExecuteAsyncDashboardSqlChartBySlugArgs =
    ExecuteAsyncDashboardSqlChartCommonArgs & {
        slug: string;
        limit?: number;
    };

export type ExecuteAsyncDashboardSqlChartArgs =
    | ExecuteAsyncDashboardSqlChartByUuidArgs
    | ExecuteAsyncDashboardSqlChartBySlugArgs;

export const isExecuteAsyncDashboardSqlChartByUuid = (
    args: ExecuteAsyncDashboardSqlChartArgs,
): args is ExecuteAsyncDashboardSqlChartByUuidArgs => 'savedSqlUuid' in args;

export type ExecuteAsyncSqlChartByUuidArgs = CommonAsyncQueryArgs & {
    limit?: number;
    savedSqlUuid: string;
};

export type ExecuteAsyncSqlChartBySlugArgs = CommonAsyncQueryArgs & {
    limit?: number;
    slug: string;
};

export type ExecuteAsyncSqlChartArgs =
    | ExecuteAsyncSqlChartByUuidArgs
    | ExecuteAsyncSqlChartBySlugArgs;

export const isExecuteAsyncSqlChartByUuid = (
    args: ExecuteAsyncSqlChartArgs,
): args is ExecuteAsyncSqlChartByUuidArgs => 'savedSqlUuid' in args;

export type RunAsyncWarehouseQueryArgs = {
    userId: string;
    // Is the user in the database?
    isRegisteredUser: boolean;
    projectUuid: string;
    queryTags: RunQueryTags;
    query: string;
    fieldsMap: ItemsMap;
    queryHistoryUuid: string;
    cacheKey: string;
    warehouseCredentialsOverrides?: {
        snowflakeVirtualWarehouse?: string;
        databricksCompute?: string;
    };
    pivotConfiguration?: PivotConfiguration;
    originalColumns?: ResultColumns;
    usedParameters?: ParametersValuesMap | null;
};
