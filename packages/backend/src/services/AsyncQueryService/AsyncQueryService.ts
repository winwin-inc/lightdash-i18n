import { subject } from '@casl/ability';
import {
    Account,
    addDashboardFiltersToMetricQuery,
    type AndFilterGroup,
    type ApiDownloadAsyncQueryResults,
    type ApiDownloadAsyncQueryResultsAsCsv,
    type ApiDownloadAsyncQueryResultsAsXlsx,
    ApiExecuteAsyncDashboardChartQueryResults,
    ApiExecuteAsyncDashboardSqlChartQueryResults,
    type ApiExecuteAsyncFieldValueSearchResults,
    type ApiExecuteAsyncMergeQueryResults,
    type ApiExecuteAsyncMetricQueryResults,
    ApiExecuteAsyncSqlQueryResults,
    type ApiGetAsyncQueryResults,
    applyMetricQueryLimitOffset,
    assertIsAccountWithOrg,
    assertUnreachable,
    CompiledDimension,
    convertCustomFormatToFormatExpression,
    convertFieldRefToFieldId,
    createVirtualView as createVirtualViewObject,
    CreateWarehouseCredentials,
    type CustomDimension,
    CustomSqlQueryForbiddenError,
    type DashboardDAO,
    DashboardFilters,
    DashboardQueryContextAttributes,
    DEFAULT_RESULTS_PAGE_SIZE,
    derivePivotConfigurationFromChart,
    Dimension,
    DimensionType,
    DownloadFileType,
    type ExecuteAsyncDashboardChartRequestParams,
    type ExecuteAsyncMergeQueryRequestParams,
    type ExecuteAsyncMetricQueryRequestParams,
    type ExecuteAsyncQueryRequestParams,
    type ExecuteAsyncSavedChartRequestParams,
    type ExecuteAsyncUnderlyingDataRequestParams,
    ExpiredError,
    Explore,
    type ExportFilterColumn,
    FieldType,
    ForbiddenError,
    formatItemValue,
    formatRawValue,
    formatRow,
    getColumnTimezone,
    getDashboardFilterRulesForTables,
    getDashboardFilterRulesForTileAndReferences,
    getDimensions,
    getErrorMessage,
    getFieldsFromMetricQuery,
    getItemId,
    getItemMap,
    getMetrics,
    isCartesianChartConfig,
    isCustomBinDimension,
    isCustomDimension,
    isCustomSqlDimension,
    isDateItem,
    isField,
    isJwtUser,
    isMetric,
    isMetricSourcedMergeQuery,
    isVizTableConfig,
    ItemsMap,
    MAX_SAFE_INTEGER,
    mergeDashboardSorts,
    MergeQueryErrorKind,
    type MetricOverrides,
    MetricQuery,
    normalizeExportCustomLabels,
    normalizeIndexColumns,
    NotFoundError,
    type Organization,
    ParameterError,
    type ParametersValuesMap,
    PivotConfig,
    PivotConfiguration,
    type PivotValuesColumn,
    type Project,
    QueryExecutionContext,
    type QueryHistory,
    QueryHistoryStatus,
    type ReadyQueryResultsPage,
    type ResultColumns,
    ResultRow,
    type RunQueryTags,
    S3Error,
    SchedulerFormat,
    sleep,
    type SpaceShare,
    type SpaceSummary,
    SqlChart,
    UnexpectedServerError,
    WarehouseClient,
    type WarehouseExecuteAsyncQuery,
    type WarehouseResults,
    type WarehouseSqlBuilder,
} from '@lightdash/common';
import { SshTunnel, warehouseSqlBuilderFromType } from '@lightdash/warehouses';
import { createInterface } from 'readline';
import { Readable, Writable } from 'stream';
import { v4 as uuidv4 } from 'uuid';
import { DownloadCsv } from '../../analytics/LightdashAnalytics';
import { S3ResultsFileStorageClient } from '../../clients/ResultsFileStorageClients/S3ResultsFileStorageClient';
import { measureTime } from '../../logging/measureTime';
import { FeatureFlagModel } from '../../models/FeatureFlagModel/FeatureFlagModel';
import { QueryHistoryModel } from '../../models/QueryHistoryModel/QueryHistoryModel';
import type { SavedSqlModel } from '../../models/SavedSqlModel';
import PrometheusMetrics from '../../prometheus';
import { compileMetricQuery } from '../../queryCompiler';
import type { SchedulerClient } from '../../scheduler/SchedulerClient';
import { wrapSentryTransaction } from '../../utils';
import { processFieldsForExport } from '../../utils/FileDownloadUtils/FileDownloadUtils';
import { safeReplaceParametersWithSqlBuilder } from '../../utils/QueryBuilder/parameters';
import { PivotQueryBuilder } from '../../utils/QueryBuilder/PivotQueryBuilder';
import {
    ReferenceMap,
    SqlQueryBuilder,
} from '../../utils/QueryBuilder/SqlQueryBuilder';
import {
    applyLimitToSqlQuery,
    replaceUserAttributesAsStrings,
} from '../../utils/QueryBuilder/utils';
import type { ICacheService } from '../CacheService/ICacheService';
import { CreateCacheResult } from '../CacheService/types';
import {
    assertChartInViewerContentScope,
    assertDashboardInViewerContentScope,
    toViewerContentScopeUser,
} from '../ClientUseScopeService/clientUseScope';
import { CsvService } from '../CsvService/CsvService';
import { ExcelService } from '../ExcelService/ExcelService';
import { PermissionsService } from '../PermissionsService/PermissionsService';
import { PivotTableService } from '../PivotTableService/PivotTableService';
import { getDashboardParametersValuesMap } from '../ProjectService/parameters';
import {
    ProjectService,
    type ProjectServiceArguments,
} from '../ProjectService/ProjectService';
import {
    getNextAndPreviousPage,
    validatePagination,
} from '../ProjectService/resultsPagination';
import { getFilteredExplore } from '../UserAttributesService/UserAttributeUtils';
import { getPivotedColumns } from './getPivotedColumns';
import { getUnpivotedColumns } from './getUnpivotedColumns';
import { applyMergeExportLimit } from './mergeQueryExecution';
import {
    type DownloadAsyncQueryResultsArgs,
    type ExecuteAsyncDashboardChartQueryArgs,
    type ExecuteAsyncDashboardSqlChartArgs,
    type ExecuteAsyncFieldValueSearchArgs,
    type ExecuteAsyncMergeQueryArgs,
    type ExecuteAsyncMetricQueryArgs,
    type ExecuteAsyncQueryReturn,
    type ExecuteAsyncSavedChartQueryArgs,
    type ExecuteAsyncSqlChartArgs,
    ExecuteAsyncSqlQueryArgs,
    type ExecuteAsyncUnderlyingDataQueryArgs,
    type GetAsyncQueryResultsArgs,
    type GetQueryHistoryListArgs,
    isExecuteAsyncDashboardSqlChartByUuid,
    isExecuteAsyncSqlChartByUuid,
    type QueryHistoryListResult,
    type RunAsyncWarehouseQueryArgs,
    type ScheduleDownloadAsyncQueryResultsArgs,
} from './types';

const SQL_QUERY_MOCK_EXPLORER_NAME = 'sql_query_explorer';

/**
 * The public field value search contract types the filters as `unknown`, so
 * they are validated here before they reach the metric query builder.
 */
const parseFieldValueSearchFilters = (
    filters: unknown,
): AndFilterGroup | null => {
    if (filters === undefined || filters === null) {
        return null;
    }
    if (
        typeof filters !== 'object' ||
        !Array.isArray((filters as AndFilterGroup).and)
    ) {
        throw new ParameterError('filters must be an "and" filter group');
    }
    return filters as AndFilterGroup;
};

type AsyncQueryServiceArguments = ProjectServiceArguments & {
    queryHistoryModel: QueryHistoryModel;
    cacheService?: ICacheService;
    savedSqlModel: SavedSqlModel;
    featureFlagModel: FeatureFlagModel;
    storageClient: S3ResultsFileStorageClient;
    pivotTableService: PivotTableService;
    prometheusMetrics?: PrometheusMetrics;
    schedulerClient: SchedulerClient;
    permissionsService: PermissionsService;
};

export class AsyncQueryService extends ProjectService {
    queryHistoryModel: QueryHistoryModel;

    cacheService?: ICacheService;

    savedSqlModel: SavedSqlModel;

    featureFlagModel: FeatureFlagModel;

    storageClient: S3ResultsFileStorageClient;

    pivotTableService: PivotTableService;

    prometheusMetrics?: PrometheusMetrics;

    schedulerClient: SchedulerClient;

    permissionsService: PermissionsService;

    constructor(args: AsyncQueryServiceArguments) {
        super(args);
        this.queryHistoryModel = args.queryHistoryModel;
        this.cacheService = args.cacheService;
        this.savedSqlModel = args.savedSqlModel;
        this.featureFlagModel = args.featureFlagModel;
        this.storageClient = args.storageClient;
        this.pivotTableService = args.pivotTableService;
        this.prometheusMetrics = args.prometheusMetrics;
        this.schedulerClient = args.schedulerClient;
        this.permissionsService = args.permissionsService;
    }

    // ! Duplicate of SavedSqlService.hasAccess
    private async hasAccess(
        account: Account,
        action: 'view' | 'create' | 'update' | 'delete' | 'manage',
        {
            spaceUuid,
            projectUuid,
            organizationUuid,
        }: { spaceUuid: string; projectUuid: string; organizationUuid: string },
    ): Promise<{ hasAccess: boolean; userAccess: SpaceShare | undefined }> {
        const space = await this.spaceModel.getSpaceSummary(spaceUuid);
        const access = await this.spaceModel.getUserSpaceAccess(
            account.user.id,
            spaceUuid,
        );

        const hasPermission = account.user.ability.can(
            action,
            subject('SavedChart', {
                organizationUuid,
                projectUuid,
                isPrivate: space.isPrivate,
                access,
            }),
        );

        return {
            hasAccess: hasPermission,
            userAccess: access[0],
        };
    }

    // ! Duplicate of SavedSqlService.hasSavedChartAccess
    private async hasSavedChartAccess(
        account: Account,
        action: 'view' | 'create' | 'update' | 'delete' | 'manage',
        savedChart: {
            project: Pick<Project, 'projectUuid'>;
            organization: Pick<Organization, 'organizationUuid'>;
            space: Pick<SpaceSummary, 'uuid'>;
        },
    ) {
        return this.hasAccess(account, action, {
            spaceUuid: savedChart.space.uuid,
            projectUuid: savedChart.project.projectUuid,
            organizationUuid: savedChart.organization.organizationUuid,
        });
    }

    public async getCacheExpiresAt(projectUuid: string, baseDate: Date) {
        const ttlSeconds =
            await this.projectModel.getEffectiveResultsCacheTtlSeconds(
                projectUuid,
            );
        return new Date(baseDate.getTime() + ttlSeconds * 1000);
    }

    async findResultsCache(
        projectUuid: string,
        cacheKey: string,
        account: Account,
        invalidateCache: boolean = false,
    ): Promise<CreateCacheResult> {
        if (!invalidateCache) {
            const existingCache =
                await this.cacheService?.findCachedResultsFile(
                    projectUuid,
                    cacheKey,
                    {
                        userUuid: account.user.id,
                        organizationUuid: account.organization.organizationUuid,
                        organizationName: account.organization.name,
                    },
                );
            if (existingCache) {
                return existingCache;
            }
        }

        return {
            cacheHit: false,
            updatedAt: undefined,
            expiresAt: undefined,
        };
    }

    async getResultsPageFromS3(
        queryUuid: string,
        fileName: string | null,
        page: number,
        pageSize: number,
        formatter: (row: ResultRow) => ResultRow,
    ) {
        if (!this.storageClient.isEnabled) {
            throw new S3Error('S3 is not enabled');
        }

        if (!fileName) {
            throw new NotFoundError(
                `Result file not found for query ${queryUuid}`,
            );
        }

        const cacheStream = await this.storageClient.getDowloadStream(fileName);

        const rows: ResultRow[] = [];
        const rl = createInterface({
            input: cacheStream,
            crlfDelay: Infinity,
        });

        const startLine = (page - 1) * pageSize;
        const endLine = startLine + pageSize;
        let nonEmptyLineCount = 0;

        // Handle stream errors to prevent unhandled promise rejections
        const streamErrorHandler = (error: Error) => {
            this.logger.error(
                `Stream error while reading results from S3 for query ${queryUuid}: ${getErrorMessage(
                    error,
                )}`,
            );
        };

        cacheStream.on('error', streamErrorHandler);

        try {
            for await (const line of rl) {
                if (line.trim()) {
                    // If we've already read past the target range, stop reading immediately
                    // This avoids downloading and parsing the entire file when we only need one page
                    if (nonEmptyLineCount >= endLine) {
                        break;
                    }

                    if (
                        nonEmptyLineCount >= startLine &&
                        nonEmptyLineCount < endLine
                    ) {
                        rows.push(formatter(JSON.parse(line)));
                    }
                    nonEmptyLineCount += 1;
                }
            }
        } catch (error) {
            this.logger.error(
                `Error reading results page from S3 for query ${queryUuid}: ${getErrorMessage(
                    error,
                )}`,
            );
            throw error;
        } finally {
            // Remove error handler to prevent memory leaks
            cacheStream.removeListener('error', streamErrorHandler);

            // Ensure resources are properly cleaned up
            // Close the readline interface
            rl.close();
            // Destroy the stream to stop downloading from OSS
            if (!cacheStream.destroyed) {
                cacheStream.destroy();
            }
        }

        return {
            rows,
        };
    }

    async getResultsPageFromWarehouse(
        account: Account,
        queryHistory: QueryHistory,
        page: number,
        pageSize: number,
        formatter: (row: Record<string, unknown>) => ResultRow,
    ) {
        if (!queryHistory.projectUuid) {
            throw new Error('Project UUID is required');
        }

        const warehouseConnection = await this._getWarehouseClient(
            queryHistory.projectUuid,
            await this.getWarehouseCredentials({
                projectUuid: queryHistory.projectUuid,
                userId: account.user.id,
                isRegisteredUser: account.isRegisteredUser(),
            }),
        );

        return warehouseConnection.warehouseClient.getAsyncQueryResults(
            {
                sql: queryHistory.compiledSql,
                queryId: queryHistory.warehouseQueryId,
                queryMetadata: queryHistory.warehouseQueryMetadata,
                page,
                pageSize,
            },
            formatter,
        );
    }

    async cancelAsyncQuery({
        account,
        projectUuid,
        queryUuid,
    }: {
        account: Account;
        projectUuid: string;
        queryUuid: string;
    }): Promise<void> {
        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );
        if (
            account.user.ability.cannot(
                'view',
                subject('Project', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const queryHistory = await this.queryHistoryModel.get(
            queryUuid,
            projectUuid,
            account,
        );

        await this.queryHistoryModel.update(
            queryHistory.queryUuid,
            projectUuid,
            {
                status: QueryHistoryStatus.CANCELLED,
            },
            account,
        );

        // Track cancelled query in Prometheus
        this.prometheusMetrics?.incrementQueryStatus(
            QueryHistoryStatus.CANCELLED,
            queryHistory.warehouseQueryMetadata?.type || 'unknown',
            queryHistory.context,
        );
    }

    /**
     * Get the pivot details from the query history, this is a utility function to get the pivot details from the query history
     * @param queryHistory Query history
     * @returns Pivot details
     */
    private static getPivotDetailsFromQueryHistory(
        queryHistory: QueryHistory,
    ): ReadyQueryResultsPage['pivotDetails'] {
        const {
            pivotConfiguration,
            pivotValuesColumns,
            pivotTotalColumnCount,
            originalColumns,
        } = queryHistory;

        const isPivoted = pivotConfiguration && pivotValuesColumns;

        if (!isPivoted) {
            return null;
        }

        const sortedValuesColumns = Object.values(pivotValuesColumns).sort(
            (a, b) => {
                if (a.columnIndex && b.columnIndex) {
                    return a.columnIndex - b.columnIndex;
                }
                return 0;
            },
        );

        return {
            valuesColumns: sortedValuesColumns,
            totalColumnCount: pivotTotalColumnCount,
            indexColumn: pivotConfiguration.indexColumn,
            groupByColumns: pivotConfiguration.groupByColumns,
            sortBy: pivotConfiguration.sortBy,
            originalColumns: originalColumns || {},
        };
    }

    async getAsyncQueryResults({
        account,
        projectUuid,
        queryUuid,
        page = 1,
        pageSize,
    }: GetAsyncQueryResultsArgs): Promise<ApiGetAsyncQueryResults> {
        assertIsAccountWithOrg(account);

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        const queryHistory = await this.queryHistoryModel.get(
            queryUuid,
            projectUuid,
            account,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('Project', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const {
            context,
            status,
            totalRowCount,
            cacheKey,
            resultsFileName,
            resultsExpiresAt,
            columns,
            originalColumns,
        } = queryHistory;

        if (status === QueryHistoryStatus.ERROR) {
            return {
                status,
                queryUuid,
                error: queryHistory.error,
            };
        }

        switch (status) {
            case QueryHistoryStatus.CANCELLED:
                return {
                    status,
                    queryUuid,
                };
            case QueryHistoryStatus.PENDING:
                return {
                    status,
                    queryUuid,
                };
            case QueryHistoryStatus.READY:
                break;
            default:
                return assertUnreachable(status, 'Unknown query status');
        }

        if (resultsExpiresAt && resultsExpiresAt < new Date()) {
            // TODO: throw a specific error the FE will respond to
            throw new ExpiredError(
                `Results expired for file ${resultsFileName} and project ${projectUuid}`,
            );
        }

        const defaultedPageSize =
            pageSize ??
            queryHistory.defaultPageSize ??
            DEFAULT_RESULTS_PAGE_SIZE;

        validatePagination({
            pageSize: defaultedPageSize,
            page,
            queryMaxLimit: this.lightdashConfig.query.maxPageSize,
            totalRowCount,
        });

        const formatter = (row: Record<string, unknown>) =>
            formatRow(
                row,
                queryHistory.fields,
                queryHistory.pivotValuesColumns,
                {
                    displayTimezone: this.lightdashConfig.query.timezone,
                },
            );

        const {
            result: { rows },
            durationMs,
        } = await measureTime(
            () =>
                this.storageClient.isEnabled || !!resultsFileName
                    ? this.getResultsPageFromS3(
                          queryUuid,
                          resultsFileName,
                          page,
                          defaultedPageSize,
                          formatter,
                      )
                    : this.getResultsPageFromWarehouse(
                          account,
                          queryHistory,
                          page,
                          defaultedPageSize,
                          formatter,
                      ),
            'getCachedResultsPage',
            this.logger,
            context,
        );

        const pageCount = Math.ceil((totalRowCount ?? 0) / defaultedPageSize);

        const roundedDurationMs = Math.round(durationMs);

        const { nextPage, previousPage } = getNextAndPreviousPage(
            page,
            pageCount,
        );

        this.analytics.trackAccount(account, {
            event: 'results_cache.read',
            properties: {
                queryId: queryHistory.queryUuid,
                projectId: projectUuid,
                cacheKey,
                page,
                requestedPageSize: defaultedPageSize,
                rowCount: rows.length,
                resultsPageExecutionMs: roundedDurationMs,
            },
        });

        this.analytics.trackAccount(account, {
            event: 'query_page.fetched',
            properties: {
                queryId: queryHistory.queryUuid,
                projectId: projectUuid,
                warehouseType:
                    queryHistory?.warehouseQueryMetadata?.type ?? null,
                page,
                columnsCount: Object.keys(queryHistory.fields).length,
                totalRowCount: totalRowCount ?? 0,
                totalPageCount: pageCount,
                resultsPageSize: rows.length,
                resultsPageExecutionMs: roundedDurationMs,
                status,
                cacheMetadata: {
                    cacheExpiresAt: resultsExpiresAt ?? undefined,
                    cacheKey,
                },
            },
        });

        /**
         * Update the query history with non null values
         * defaultPageSize is null when user never fetched the results - we don't send pagination params to the query execution endpoint
         */
        if (queryHistory.defaultPageSize === null) {
            await this.queryHistoryModel.update(
                queryHistory.queryUuid,
                projectUuid,
                {
                    default_page_size: defaultedPageSize,
                },
                account,
            );
        }

        if (!columns) {
            throw new UnexpectedServerError(
                `No columns found for query ${queryUuid}`,
            );
        }

        return {
            rows,
            columns,
            totalPageCount: pageCount,
            totalResults: totalRowCount ?? 0,
            queryUuid: queryHistory.queryUuid,
            pageSize: rows.length,
            page,
            nextPage,
            previousPage,
            initialQueryExecutionMs:
                queryHistory.warehouseExecutionTimeMs ?? roundedDurationMs,
            resultsPageExecutionMs: roundedDurationMs,
            status,
            pivotDetails:
                AsyncQueryService.getPivotDetailsFromQueryHistory(queryHistory),
        };
    }

    async getResultsStream({
        account,
        projectUuid,
        queryUuid,
    }: {
        account: Account;
        projectUuid: string;
        queryUuid: string;
    }): Promise<Readable> {
        assertIsAccountWithOrg(account);

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        const queryHistory = await this.queryHistoryModel.get(
            queryUuid,
            projectUuid,
            account,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('Project', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const { status, resultsFileName } = queryHistory;

        if (status === QueryHistoryStatus.ERROR) {
            throw new Error(queryHistory.error ?? 'Warehouse query failed');
        }

        if (status === QueryHistoryStatus.PENDING) {
            throw new Error('Query is in pending state');
        }

        if (status === QueryHistoryStatus.READY) {
            if (!resultsFileName) {
                throw new Error('Results file name not found for query');
            }

            return this.storageClient.getDowloadStream(resultsFileName);
        }

        throw new Error('Invalid query status');
    }

    // Note: This method should only be used in scheduler worker. It may cause API timeouts.
    async downloadSyncQueryResults(args: DownloadAsyncQueryResultsArgs) {
        const { queryUuid, projectUuid, account } = args;
        // Recursive function that waits for query results to be ready
        const pollForAsyncChartResults = async (
            backoffMs: number = 500,
        ): Promise<void> => {
            const queryHistory = await this.queryHistoryModel.get(
                queryUuid,
                projectUuid,
                account,
            );
            const { status } = queryHistory;

            switch (status) {
                case QueryHistoryStatus.CANCELLED:
                    throw new Error('Query was cancelled');
                case QueryHistoryStatus.ERROR:
                    throw new Error(
                        queryHistory.error ?? 'Warehouse query failed',
                    );
                case QueryHistoryStatus.PENDING:
                    // Implement backoff: 500ms -> 1000ms -> 2000 (then stay at 2000ms)
                    const nextBackoff = Math.min(backoffMs * 2, 2000);
                    await sleep(backoffMs);
                    return pollForAsyncChartResults(nextBackoff);
                case QueryHistoryStatus.READY:
                    // Continue with execution
                    return undefined;
                default:
                    return assertUnreachable(status, 'Unknown query status');
            }
        };

        // Wait for results to be ready
        await pollForAsyncChartResults();

        return this.downloadAsyncQueryResults(args);
    }

    async download(args: DownloadAsyncQueryResultsArgs) {
        const { account, projectUuid, onlyRaw, type } = args;
        const baseAnalyticsProperties: DownloadCsv['properties'] = {
            organizationId: account.organization.organizationUuid,
            projectId: projectUuid,
            fileType:
                type === DownloadFileType.XLSX
                    ? SchedulerFormat.XLSX
                    : SchedulerFormat.CSV,
            values: onlyRaw ? 'raw' : 'formatted',
            storage: this.s3Client.isEnabled() ? 's3' : 'local',
        };
        this.analytics.trackAccount(account, {
            event: 'download_results.started',
            userId: account.user.id,
            properties: baseAnalyticsProperties,
        });
        try {
            const downloadResult = await this.downloadAsyncQueryResults(args);
            this.analytics.trackAccount(account, {
                event: 'download_results.completed',
                userId: account.user.id,
                properties: baseAnalyticsProperties,
            });
            return downloadResult;
        } catch (error) {
            this.analytics.trackAccount(account, {
                event: 'download_results.error',
                userId: account.user.id,
                properties: {
                    ...baseAnalyticsProperties,
                    error: getErrorMessage(error),
                },
            });
            throw error;
        }
    }

    async scheduleDownloadAsyncQueryResults(
        args: ScheduleDownloadAsyncQueryResultsArgs,
    ) {
        const { account, ...payload } = args;
        assertIsAccountWithOrg(account);

        const { organizationUuid } = account.organization;

        if (
            account.user.ability.cannot(
                'view',
                subject('Project', {
                    organizationUuid,
                    projectUuid: payload.projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        const userUuid = account.user.id;

        // If the account is a JWT user, we need to include the encoded JWT in the payload
        const encodedJwt = account.isJwtUser()
            ? account.authentication.source
            : undefined;

        return this.schedulerClient.downloadAsyncQueryResults({
            ...payload,
            organizationUuid,
            userUuid,
            encodedJwt,
        });
    }

    private async downloadAsyncQueryResults({
        account,
        projectUuid,
        queryUuid,
        type,
        onlyRaw = false,
        showTableNames = false,
        customLabels = {},
        columnOrder = [],
        hiddenFields = [],
        pivotConfig,
        attachmentDownloadName,
        keepTempFile = false,
        leadingColumns = [],
    }: DownloadAsyncQueryResultsArgs): Promise<
        | ApiDownloadAsyncQueryResults
        | ApiDownloadAsyncQueryResultsAsCsv
        | ApiDownloadAsyncQueryResultsAsXlsx
    > {
        assertIsAccountWithOrg(account);
        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        const queryHistory = await this.queryHistoryModel.get(
            queryUuid,
            projectUuid,
            account,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('Project', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const { status, resultsFileName, fields, columns } = queryHistory;

        // First check the query status
        switch (status) {
            case QueryHistoryStatus.CANCELLED:
                throw new Error('Query was cancelled');
            case QueryHistoryStatus.ERROR:
                throw new Error(queryHistory.error ?? 'Warehouse query failed');
            case QueryHistoryStatus.PENDING:
                throw new Error('Query is in pending state');
            case QueryHistoryStatus.READY:
                // Continue with execution
                break;
            default:
                return assertUnreachable(status, 'Unknown query status');
        }

        // At this point, we know status is READY
        if (!resultsFileName) {
            throw new Error('Results file name not found for query');
        }

        if (!columns) {
            throw new UnexpectedServerError('No columns found for query');
        }

        // TODO: We should use the columns data instead of fields. We need to: add format expression to columns type and refactor csv service, etc to use columns instead of fields
        // Note: Generate fields for SQL queries. As a workaround, we check the explore name to identify SQL queries and generate fields from columns.
        const resultFields =
            queryHistory.metricQuery.exploreName ===
            SQL_QUERY_MOCK_EXPLORER_NAME
                ? Object.fromEntries(
                      Object.entries(columns).map<[string, Dimension]>(
                          ([key, column]) => [
                              key,
                              {
                                  name: column.reference,
                                  label: column.reference,
                                  type: column.type ?? DimensionType.STRING,
                                  table: '',
                                  fieldType: FieldType.DIMENSION,
                                  sql: '',
                                  tableLabel: '',
                                  hidden: false,
                              },
                          ],
                      ),
                  )
                : fields;

        // Ensure chart metric format overrides (e.g. compact: millions) are
        // present on fields used for download, matching dashboard display.
        const fieldsForDownload =
            AsyncQueryService.applyMetricOverrideFormatsToFields(
                resultFields,
                queryHistory.metricQuery.metricOverrides,
            );

        // Pivot exporters read `customLabels[fieldId]` directly and do not know
        // `showTableNames`, so labels are normalized up-front for them. The
        // regular CSV/XLSX paths apply the same rule themselves on the raw
        // labels (processFieldsForExport) - normalizing there too would strip a
        // second, legitimate table-name prefix.
        const pivotCustomLabels = normalizeExportCustomLabels(
            customLabels,
            fieldsForDownload,
            showTableNames,
        );

        switch (type) {
            case DownloadFileType.CSV:
                // Check if this is a pivot table download
                if (pivotConfig && queryHistory.metricQuery) {
                    return this.pivotTableService.downloadAsyncPivotTableCsv({
                        resultsFileName,
                        fields: fieldsForDownload,
                        metricQuery: queryHistory.metricQuery,
                        projectUuid,
                        storageClient: this.storageClient,
                        pivotDetails:
                            AsyncQueryService.getPivotDetailsFromQueryHistory(
                                queryHistory,
                            ),
                        options: {
                            onlyRaw,
                            showTableNames,
                            customLabels: pivotCustomLabels,
                            columnOrder,
                            hiddenFields,
                            pivotConfig,
                            attachmentDownloadName,
                            leadingColumns,
                        },
                    });
                }
                return this.downloadAsyncQueryResultsAsFormattedFile(
                    resultsFileName,
                    fieldsForDownload,
                    {
                        generateFileId: CsvService.generateFileId,
                        streamJsonlRowsToFile: CsvService.streamJsonlRowsToFile,
                    },
                    {
                        onlyRaw,
                        showTableNames,
                        customLabels,
                        columnOrder,
                        hiddenFields,
                        pivotConfig,
                        leadingColumns,
                    },
                    attachmentDownloadName,
                );
            case DownloadFileType.XLSX:
                // Check if this is a pivot table download
                if (pivotConfig && queryHistory.metricQuery) {
                    return ExcelService.downloadAsyncPivotTableXlsx({
                        resultsFileName,
                        fields: fieldsForDownload,
                        metricQuery: queryHistory.metricQuery,
                        storageClient: this.storageClient,
                        lightdashConfig: this.lightdashConfig,
                        pivotDetails:
                            AsyncQueryService.getPivotDetailsFromQueryHistory(
                                queryHistory,
                            ),
                        options: {
                            onlyRaw,
                            showTableNames,
                            customLabels: pivotCustomLabels,
                            columnOrder,
                            hiddenFields,
                            pivotConfig,
                            attachmentDownloadName,
                            keepTempFile,
                            leadingColumns,
                        },
                    });
                }
                // Use direct Excel export to bypass PassThrough + Upload hanging issues
                return ExcelService.downloadAsyncExcelDirectly(
                    resultsFileName,
                    fieldsForDownload,
                    this.storageClient,
                    {
                        onlyRaw,
                        showTableNames,
                        customLabels,
                        columnOrder,
                        hiddenFields,
                        attachmentDownloadName,
                        displayTimezone: this.lightdashConfig.query.timezone,
                        keepTempFile,
                        leadingColumns,
                    },
                );
            case undefined:
            case DownloadFileType.JSONL:
                return this.downloadAsyncQueryResultsAsJson(resultsFileName);
            case DownloadFileType.S3_JSONL:
                throw new Error('S3_JSONL download not supported yet');
            case DownloadFileType.IMAGE:
                throw new Error(
                    'IMAGE download not supported for query results',
                );
            default:
                return assertUnreachable(
                    type,
                    `Unsupported file type: ${type}`,
                );
        }
    }

    private async downloadAsyncQueryResultsAsFormattedFile(
        resultsFileName: string,
        fields: ItemsMap,
        service: {
            generateFileId: (fileName: string) => string;
            streamJsonlRowsToFile: (
                onlyRaw: boolean,
                itemMap: ItemsMap,
                sortedFieldIds: string[],
                headers: string[],
                streams: { readStream: Readable; writeStream: Writable },
                displayTimezone?: string,
                maxLines?: number,
                leadingColumns?: ExportFilterColumn[],
            ) => Promise<{ truncated: boolean }>;
        },
        options?: {
            onlyRaw?: boolean;
            showTableNames?: boolean;
            customLabels?: Record<string, string>;
            columnOrder?: string[];
            hiddenFields?: string[];
            pivotConfig?: PivotConfig;
            leadingColumns?: ExportFilterColumn[];
        },
        attachmentDownloadName?: string,
    ): Promise<{ fileUrl: string; truncated: boolean }> {
        // Generate a unique filename
        const formattedFileName = service.generateFileId(resultsFileName);

        // Handle column ordering and filtering
        const {
            onlyRaw = false,
            showTableNames = false,
            customLabels = {},
            columnOrder = [],
            hiddenFields = [],
            leadingColumns = [],
        } = options || {};

        // Process fields and generate headers using shared utility
        const { sortedFieldIds, headers } = processFieldsForExport(fields, {
            showTableNames,
            customLabels,
            columnOrder,
            hiddenFields,
            onlyRaw,
        });

        // Transform and upload the results
        return this.storageClient.transformResultsIntoNewFile(
            resultsFileName,
            formattedFileName,
            async (readStream, writeStream) => {
                // Use streamJsonlRowsToFile which handles JSONL data from S3
                const { truncated } = await service.streamJsonlRowsToFile(
                    onlyRaw,
                    fields,
                    sortedFieldIds,
                    headers,
                    {
                        readStream,
                        writeStream,
                    },
                    this.lightdashConfig.query.timezone,
                    // Hard cap so a runaway "all results" export can't exhaust the pod.
                    this.lightdashConfig.query.exportMaxRows,
                    leadingColumns,
                );

                return {
                    truncated,
                };
            },
            attachmentDownloadName,
        );
    }

    /**
     * Returns a URL to the raw result file.
     *
     * Note: when `RESULTS_JSONL_GZIP=true` the stored object is gzip encoded and S3 serves it
     * with `Content-Encoding: gzip`. Browsers/axios decompress transparently, but raw clients
     * (e.g. `curl` without `--compressed`) receive compressed bytes.
     */
    private async downloadAsyncQueryResultsAsJson(
        resultsFileName: string,
    ): Promise<ApiDownloadAsyncQueryResults> {
        return {
            fileUrl: await this.storageClient.getFileUrl(resultsFileName),
        };
    }

    /**
     * Runs the query and transforms the rows if pivoting is enabled
     * Code pivot transformation taken from ProjectService.pivotQueryWorkerTask
     */
    static async runQueryAndTransformRows({
        warehouseClient,
        query,
        queryTags,
        write,
        pivotConfiguration,
        itemsMap,
        usedParameters,
    }: {
        warehouseClient: WarehouseClient;
        query: string;
        queryTags: RunQueryTags;
        write?: (rows: Record<string, unknown>[]) => void;
        pivotConfiguration?: PivotConfiguration;
        itemsMap: ItemsMap;
        usedParameters?: ParametersValuesMap | null;
    }): Promise<{
        columns: ResultColumns;
        warehouseResults: WarehouseExecuteAsyncQuery;
        pivotDetails: {
            valuesColumns: Map<string, PivotValuesColumn>;
            totalColumnCount: number | undefined;
            totalRows: number;
        } | null;
    }> {
        let currentRowIndex = 0;
        let currentTransformedRow: WarehouseResults['rows'][number] | undefined;
        const valuesColumnData = new Map<string, PivotValuesColumn>();

        // Total column count includes the unlimited number of columns that can be pivoted, so we can show a warning in the frontend
        let pivotTotalColumnCount: undefined | number;
        let pivotTotalRows = 0;
        let unpivotedColumns: ResultColumns = {};

        const writeAndTransformRowsIfPivot = pivotConfiguration
            ? (
                  rows: WarehouseResults['rows'],
                  fields: WarehouseResults['fields'],
              ) => {
                  if (!rows[0]) {
                      // skip if empty
                      return;
                  }
                  if ('total_columns' in rows[0]) {
                      const numberTotalColumns = Number(rows[0].total_columns);
                      pivotTotalColumnCount = Number.isNaN(numberTotalColumns)
                          ? undefined
                          : numberTotalColumns;
                  }

                  unpivotedColumns = getUnpivotedColumns(
                      unpivotedColumns,
                      fields,
                      itemsMap,
                      usedParameters,
                  );

                  const { indexColumn, valuesColumns, groupByColumns } =
                      pivotConfiguration;

                  if (!groupByColumns || groupByColumns.length === 0) {
                      // When there are no group by columns, we can just derive the value columns from the values columns config
                      valuesColumns.forEach((col) => {
                          const valueColumnField =
                              PivotQueryBuilder.getValueColumnFieldName(
                                  col.reference,
                                  col.aggregation,
                              );
                          const valueColumnReference = `${valueColumnField}`;
                          valuesColumnData.set(valueColumnReference, {
                              referenceField: col.reference,
                              pivotColumnName: valueColumnReference,
                              aggregation: col.aggregation,
                              pivotValues: [],
                              // columnIndex is omitted when no groupBy columns
                          });
                      });
                      write?.(rows);
                      return;
                  }

                  rows.forEach((row) => {
                      // Write rows to file in order of row_index. This is so that we can pivot the data later
                      if (currentRowIndex !== row.row_index) {
                          if (currentTransformedRow) {
                              pivotTotalRows += 1;
                              write?.([currentTransformedRow]);
                          }

                          const indexColumns =
                              normalizeIndexColumns(indexColumn);
                          if (indexColumns.length > 0) {
                              currentTransformedRow =
                                  indexColumns.reduce<ResultRow>(
                                      (acc, indexCol) => {
                                          acc[indexCol.reference] =
                                              row[indexCol.reference];
                                          return acc;
                                      },
                                      {},
                                  );
                              currentRowIndex = row.row_index;
                          }
                      }

                      const pivotValues =
                          groupByColumns?.map((c) => {
                              const field = itemsMap[c.reference];
                              const rawValue = formatRawValue(
                                  field,
                                  row[c.reference],
                              );
                              const formattedValue = field
                                  ? formatItemValue(
                                        field,
                                        row[c.reference],
                                        false,
                                    )
                                  : String(rawValue);
                              return {
                                  referenceField: c.reference,
                                  // value needs to be raw formatted so that dates match the subtotals and the formatted rows
                                  value: rawValue,
                                  // formatted value to match the display value in the frontend
                                  formatted: formattedValue,
                              };
                          }) ?? [];

                      // Suffix the value column with the group by columns to avoid collisions.
                      // E.g. if we have a row with the value 1 and the group by columns are ['a', 'b'],
                      // then the value column will be 'value_1_a_b'
                      const valueSuffix =
                          pivotValues.length > 0
                              ? pivotValues.map((p) => p.value).join('_')
                              : '';

                      valuesColumns.forEach((col) => {
                          const valueColumnField =
                              PivotQueryBuilder.getValueColumnFieldName(
                                  col.reference,
                                  col.aggregation,
                              );
                          const valueColumnReference = valueSuffix
                              ? `${valueColumnField}_${valueSuffix}`
                              : valueColumnField;

                          valuesColumnData.set(valueColumnReference, {
                              referenceField: col.reference, // The original y field name
                              pivotColumnName: valueColumnReference, // The pivoted y field name and agg eg amount_avg_false
                              aggregation: col.aggregation,
                              pivotValues,
                              columnIndex: row.column_index,
                          });

                          currentTransformedRow = currentTransformedRow ?? {};
                          currentTransformedRow[valueColumnReference] =
                              row[valueColumnField];
                      });
                  });
              }
            : (
                  rows: WarehouseResults['rows'],
                  fields: WarehouseResults['fields'],
              ) => {
                  // Capture columns from the first batch if available
                  unpivotedColumns = getUnpivotedColumns(
                      unpivotedColumns,
                      fields,
                      itemsMap,
                      usedParameters,
                  );
                  write?.(rows);
              };

        const warehouseResults = await warehouseClient.executeAsyncQuery(
            {
                sql: query,
                tags: queryTags,
            },
            writeAndTransformRowsIfPivot,
        );

        const columns = pivotConfiguration?.groupByColumns?.length
            ? getPivotedColumns(
                  unpivotedColumns,
                  pivotConfiguration,
                  Array.from(valuesColumnData.values()),
                  itemsMap,
                  usedParameters,
              )
            : unpivotedColumns;

        // Write the last row
        if (currentTransformedRow) {
            pivotTotalRows += 1;
            write?.([currentTransformedRow]);
        }

        return {
            warehouseResults,
            columns,
            pivotDetails: pivotConfiguration
                ? {
                      valuesColumns: valuesColumnData,
                      totalColumnCount: pivotTotalColumnCount,
                      totalRows: pivotTotalRows,
                  }
                : null,
        };
    }

    /**
     * Runs the query the warehouse and updates the query history and cache (if cache is enabled and cache is not hit) when complete
     * TODO: Remove once feature flag `WorkerQueryExecution` is completely removed as this is duplicated in SchedulerTask.runAsyncWarehouseQuery
     */
    public async runAsyncWarehouseQuery({
        userId,
        isRegisteredUser,
        projectUuid,
        query,
        fieldsMap,
        queryTags,
        warehouseCredentialsOverrides,
        queryHistoryUuid,
        cacheKey,
        pivotConfiguration,
        originalColumns,
        usedParameters,
    }: RunAsyncWarehouseQueryArgs) {
        let stream:
            | {
                  write: (rows: Record<string, unknown>[]) => void;
                  close: () => Promise<void>;
              }
            | undefined;

        let sshTunnel: SshTunnel<CreateWarehouseCredentials> | undefined;

        let warehouseCredentialsType:
            | CreateWarehouseCredentials['type']
            | undefined;

        const analyticsIdentity = isRegisteredUser
            ? { userId }
            : { anonymousId: 'embed' };
        const queryHistoryAccount = {
            isRegisteredUser: () => isRegisteredUser,
            user: {
                id: userId,
            },
        };

        try {
            const warehouseCredentials = await this.getWarehouseCredentials({
                projectUuid,
                userId,
                isRegisteredUser,
            });

            warehouseCredentialsType = warehouseCredentials.type;

            // Get warehouse client using the projectService
            const { warehouseClient, sshTunnel: warehouseSshTunnel } =
                await this._getWarehouseClient(
                    projectUuid,
                    warehouseCredentials,
                    warehouseCredentialsOverrides,
                );

            sshTunnel = warehouseSshTunnel;

            const fileName =
                QueryHistoryModel.createUniqueResultsFileName(cacheKey);

            // Create upload stream for storing results
            // If S3 is not configured, we don't write to S3
            stream = this.storageClient.isEnabled
                ? this.storageClient.createUploadStream(
                      S3ResultsFileStorageClient.sanitizeFileExtension(
                          fileName,
                      ),
                      {
                          contentType: 'application/jsonl',
                      },
                  )
                : undefined;

            const createdAt = new Date();
            const newExpiresAt = await this.getCacheExpiresAt(
                projectUuid,
                createdAt,
            );
            this.analytics.track({
                ...analyticsIdentity,
                event: 'results_cache.create',
                properties: {
                    projectId: projectUuid,
                    cacheKey,
                    totalRowCount: null,
                    createdAt,
                    expiresAt: newExpiresAt,
                    ...(isRegisteredUser ? undefined : { externalId: userId }),
                },
            });
            const {
                warehouseResults: {
                    durationMs,
                    totalRows,
                    queryMetadata,
                    queryId,
                },
                pivotDetails,
                columns,
            } = await AsyncQueryService.runQueryAndTransformRows({
                warehouseClient,
                query,
                queryTags,
                write: stream?.write,
                pivotConfiguration,
                itemsMap: fieldsMap,
                usedParameters,
            });

            this.analytics.track({
                ...analyticsIdentity,
                event: 'query.ready',
                properties: {
                    queryId: queryHistoryUuid,
                    projectId: projectUuid,
                    warehouseType: warehouseClient.credentials.type,
                    warehouseExecutionTimeMs: durationMs,
                    columnsCount:
                        pivotDetails?.totalColumnCount ??
                        Object.keys(fieldsMap).length,
                    totalRowCount: pivotDetails?.totalRows ?? totalRows,
                    isPivoted: pivotDetails !== null,
                    ...(isRegisteredUser ? undefined : { externalId: userId }),
                },
            });

            if (stream) {
                // Wait for the file to be written before marking the query as ready
                await stream.close();

                this.analytics.track({
                    ...analyticsIdentity,
                    event: 'results_cache.write',
                    properties: {
                        queryId: queryHistoryUuid,
                        projectId: projectUuid,
                        cacheKey,
                        totalRowCount: pivotDetails?.totalRows ?? totalRows,
                        pivotTotalColumnCount: pivotDetails?.totalColumnCount,
                        isPivoted: pivotDetails !== null,
                        ...(isRegisteredUser
                            ? undefined
                            : { externalId: userId }),
                    },
                });
            }

            await this.queryHistoryModel.update(
                queryHistoryUuid,
                projectUuid,
                {
                    warehouse_query_id: queryId,
                    warehouse_query_metadata: queryMetadata,
                    status: QueryHistoryStatus.READY,
                    error: null,
                    warehouse_execution_time_ms: Math.round(durationMs),
                    total_row_count: pivotDetails?.totalRows ?? totalRows,
                    pivot_total_column_count: pivotDetails?.totalColumnCount,
                    pivot_values_columns: pivotDetails
                        ? Object.fromEntries(
                              pivotDetails.valuesColumns.entries(),
                          )
                        : null,
                    results_file_name: stream ? fileName : null,
                    results_created_at: stream ? createdAt : null,
                    results_updated_at: stream ? new Date() : null,
                    results_expires_at: stream ? newExpiresAt : null,
                    columns,
                    original_columns: originalColumns,
                },
                queryHistoryAccount,
            );

            // Track successful query in Prometheus
            this.prometheusMetrics?.incrementQueryStatus(
                QueryHistoryStatus.READY,
                warehouseClient.credentials.type,
                queryTags.query_context,
            );
        } catch (e) {
            this.analytics.track({
                ...analyticsIdentity,
                event: 'query.error',
                properties: {
                    queryId: queryHistoryUuid,
                    projectId: projectUuid,
                    warehouseType: warehouseCredentialsType,
                    ...(isRegisteredUser ? undefined : { externalId: userId }),
                },
            });
            await this.queryHistoryModel.update(
                queryHistoryUuid,
                projectUuid,
                {
                    status: QueryHistoryStatus.ERROR,
                    error: getErrorMessage(e),
                },
                queryHistoryAccount,
            );

            // Track error query in Prometheus
            this.prometheusMetrics?.incrementQueryStatus(
                QueryHistoryStatus.ERROR,
                warehouseCredentialsType,
                queryTags.query_context,
            );
        } finally {
            // Neither call is awaited on the happy path, but both can reject (tunnel teardown
            // and `upload.done()` failures). Without a handler that becomes an
            // `unhandledRejection`, which terminates the process on Node 20 — i.e. a pod
            // restart that looks like "the service fixed itself".
            sshTunnel?.disconnect().catch((error) => {
                this.logger.warn(
                    `Failed to close warehouse SSH tunnel: ${getErrorMessage(
                        error,
                    )}`,
                );
            });
            stream?.close().catch((error) => {
                this.logger.warn(
                    `Failed to close results upload stream: ${getErrorMessage(
                        error,
                    )}`,
                );
            });
        }
    }

    private async getMetricQueryFields({
        metricQuery,
        dateZoom,
        explore,
        warehouseSqlBuilder,
        projectUuid,
    }: Pick<
        ExecuteAsyncMetricQueryArgs,
        'metricQuery' | 'dateZoom' | 'projectUuid'
    > & {
        warehouseSqlBuilder: WarehouseSqlBuilder;
        explore: Explore;
        pivotConfiguration?: PivotConfiguration;
    }) {
        const availableParameterDefinitions = await this.getAvailableParameters(
            projectUuid,
            explore,
        );
        const availableParameters = Object.keys(availableParameterDefinitions);

        const exploreWithOverride = ProjectService.updateExploreWithDateZoom(
            explore,
            metricQuery,
            warehouseSqlBuilder,
            availableParameters,
            dateZoom,
        );

        const compiledMetricQuery = compileMetricQuery({
            explore: exploreWithOverride,
            metricQuery,
            warehouseSqlBuilder,
            availableParameters,
        });

        return getFieldsFromMetricQuery(compiledMetricQuery, explore);
    }

    private async prepareMetricQueryAsyncQueryArgs({
        account,
        metricQuery,
        dateZoom,
        explore,
        warehouseSqlBuilder,
        warehouseCredentials,
        parameters,
        projectUuid,
        pivotConfiguration,
        context,
    }: Pick<
        ExecuteAsyncMetricQueryArgs,
        'account' | 'metricQuery' | 'dateZoom' | 'parameters' | 'projectUuid'
    > & {
        warehouseSqlBuilder: WarehouseSqlBuilder;
        warehouseCredentials: CreateWarehouseCredentials;
        explore: Explore;
        pivotConfiguration?: PivotConfiguration;
        context?: DashboardQueryContextAttributes;
    }) {
        assertIsAccountWithOrg(account);

        const { userAttributes, intrinsicUserAttributes } =
            await this.getUserAttributes({ account, context });

        // Filter the explore access and fields based on the user attributes
        // This ensures that only fields the user has permission to access are included in the query
        const filteredExplore = getFilteredExplore(explore, userAttributes);

        this.logger.info(
            `[SQL_DEBUG][AsyncQueryService.prepareMetricQueryAsyncQueryArgs] Filtered explore - Original tables: ${
                Object.keys(explore.tables).length
            }, Filtered tables: ${Object.keys(filteredExplore.tables).length}`,
        );

        const availableParameterDefinitions = await this.getAvailableParameters(
            projectUuid,
            filteredExplore,
        );

        const timezone = await this.resolveQueryTimezoneForAccount(
            account,
            projectUuid,
            metricQuery,
        );
        const useTimezoneAwareDateTrunc = await this.isTimezoneSupportEnabled({
            userUuid: account.user.id,
            organizationUuid: account.organization.organizationUuid,
        });

        const fullQuery = await ProjectService._compileQuery({
            metricQuery,
            explore: filteredExplore,
            warehouseSqlBuilder,
            intrinsicUserAttributes,
            userAttributes,
            timezone,
            dateZoom,
            // ! TODO: Should validate the parameters to make sure they are valid from the options
            parameters,
            availableParameterDefinitions,
            pivotConfiguration,
            useTimezoneAwareDateTrunc,
            columnTimezone: getColumnTimezone(warehouseCredentials),
        });

        // Log the compiled SQL for debugging
        this.logger.info(
            `[SQL_DEBUG][AsyncQueryService.prepareMetricQueryAsyncQueryArgs] Compiled SQL query for explore ${metricQuery.exploreName}`,
        );
        this.logger.info(
            `[SQL_DEBUG][AsyncQueryService.prepareMetricQueryAsyncQueryArgs] SQL: ${fullQuery.query}`,
        );
        this.logger.info(
            `[SQL_DEBUG][AsyncQueryService.prepareMetricQueryAsyncQueryArgs] User attributes: ${JSON.stringify(
                userAttributes,
            )}`,
        );
        this.logger.info(
            `[SQL_DEBUG][AsyncQueryService.prepareMetricQueryAsyncQueryArgs] Intrinsic user attributes: ${JSON.stringify(
                intrinsicUserAttributes,
            )}`,
        );
        this.logger.info(
            `[SQL_DEBUG][AsyncQueryService.prepareMetricQueryAsyncQueryArgs] Context: ${JSON.stringify(
                context,
            )}, Project: ${projectUuid}`,
        );

        const fieldsWithOverrides: ItemsMap = Object.fromEntries(
            Object.entries(fullQuery.fields).map(([key, value]) => {
                const metricOverrides = metricQuery.metricOverrides?.[key];
                if (metricOverrides) {
                    const { formatOptions } = metricOverrides;

                    if (formatOptions) {
                        return [
                            key,
                            {
                                ...value,
                                // Override the format expression with the metric query override instead of adding `formatOptions` to the item
                                // This ensures that legacy `formatOptions` are kept as is and we don't need to change logic over which format takes precedence
                                format: convertCustomFormatToFormatExpression(
                                    formatOptions,
                                ),
                            },
                        ];
                    }
                }
                return [key, value];
            }),
        );

        return {
            sql: fullQuery.query,
            fields: fieldsWithOverrides,
            warnings: fullQuery.warnings,
            parameterReferences: Array.from(fullQuery.parameterReferences),
            missingParameterReferences: Array.from(
                fullQuery.missingParameterReferences,
            ),
            usedParameters: fullQuery.usedParameters,
            timezone,
            useTimezoneAwareDateTrunc,
        };
    }

    /**
     * Merge chart metric format overrides onto fields for download/export.
     * Keeps formatOptions (for applyCustomFormat / UI parity) and sets format
     * expression (for Excel numFmt / formatValueWithExpression).
     *
     * Only overwrite `format` when convertCustomFormatToFormatExpression
     * returns a real expression; otherwise leave the original field format
     * alone and rely on formatOptions via getCustomFormat.
     */
    static applyMetricOverrideFormatsToFields(
        fields: ItemsMap,
        metricOverrides: MetricOverrides | undefined,
    ): ItemsMap {
        if (!metricOverrides) {
            return fields;
        }

        return Object.fromEntries(
            Object.entries(fields).map(([key, value]) => {
                const formatOptions = metricOverrides[key]?.formatOptions;
                if (!formatOptions) {
                    return [key, value];
                }

                const formatExpression =
                    convertCustomFormatToFormatExpression(formatOptions);

                return [
                    key,
                    {
                        ...value,
                        formatOptions,
                        ...(formatExpression
                            ? { format: formatExpression }
                            : {}),
                    },
                ];
            }),
        );
    }

    async executeAsyncQuery(
        // TODO: remove metric query, fields, etc from args once they are no longer needed in the database
        args: ExecuteAsyncMetricQueryArgs & {
            queryTags: RunQueryTags;
            explore: Explore;
            fields: ItemsMap;
            sql: string; // SQL generated from metric query or provided by user
            originalColumns?: ResultColumns;
            missingParameterReferences: string[];
            usedParameters?: ParametersValuesMap | null;
        },
        requestParameters: ExecuteAsyncQueryRequestParams,
    ): Promise<ExecuteAsyncQueryReturn> {
        return wrapSentryTransaction(
            'ProjectService.executeAsyncQuery',
            {},
            async (span) => {
                const {
                    account,
                    projectUuid,
                    context,
                    dateZoom,
                    queryTags,
                    explore,
                    sql: compiledQuery,
                    metricQuery,
                    fields: fieldsMap,
                    originalColumns,
                    missingParameterReferences,
                    pivotConfiguration,
                    usedParameters,
                } = args;

                try {
                    assertIsAccountWithOrg(account);

                    const { organizationUuid } =
                        await this.projectModel.getSummary(projectUuid);

                    if (
                        account.user.ability.cannot(
                            'view',
                            subject('Project', {
                                organizationUuid,
                                projectUuid,
                            }),
                        )
                    ) {
                        throw new ForbiddenError();
                    }

                    // Once we remove the feature flag we won't need to fetch the credentials here, they will only be fetched in the scheduler task
                    const warehouseCredentials =
                        await this.getWarehouseCredentials({
                            projectUuid,
                            userId: account.user.id,
                            isRegisteredUser: account.isRegisteredUser(),
                        });

                    const warehouseCredentialsType = warehouseCredentials.type;
                    const warehouseCredentialsOverrides: RunAsyncWarehouseQueryArgs['warehouseCredentialsOverrides'] =
                        {
                            snowflakeVirtualWarehouse: explore.warehouse,
                            databricksCompute: explore.databricksCompute,
                        };

                    span.setAttribute('lightdash.projectUuid', projectUuid);
                    span.setAttribute(
                        'warehouse.type',
                        warehouseCredentialsType,
                    );

                    const warehouseSqlBuilder = warehouseSqlBuilderFromType(
                        warehouseCredentialsType,
                        warehouseCredentials.startOfWeek,
                    );

                    let pivotedQuery = null;
                    if (pivotConfiguration) {
                        const pivotQueryBuilder = new PivotQueryBuilder(
                            compiledQuery,
                            pivotConfiguration,
                            warehouseSqlBuilder,
                            args.metricQuery.limit,
                        );

                        pivotedQuery = pivotQueryBuilder.toSql();
                    }

                    const query = pivotedQuery || compiledQuery;
                    span.setAttribute('generatedSql', query);

                    const onboardingRecord =
                        await this.onboardingModel.getByOrganizationUuid(
                            account.organization.organizationUuid,
                        );

                    if (!onboardingRecord.ranQueryAt) {
                        await this.onboardingModel.update(
                            account.organization.organizationUuid,
                            {
                                ranQueryAt: new Date(),
                            },
                        );
                    }

                    // Generate cache key from project and query identifiers
                    const cacheKey = QueryHistoryModel.getCacheKey(
                        projectUuid,
                        {
                            sql: query,
                            timezone: metricQuery.timezone,
                        },
                    );

                    const resultsCache = await this.findResultsCache(
                        projectUuid,
                        cacheKey,
                        account,
                        args.invalidateCache,
                    );

                    const { queryUuid: queryHistoryUuid } =
                        await this.queryHistoryModel.create(account, {
                            projectUuid,
                            organizationUuid,
                            context,
                            fields: fieldsMap,
                            compiledSql: query,
                            requestParameters,
                            metricQuery,
                            cacheKey,
                            pivotConfiguration: pivotConfiguration ?? null,
                            usedParameters: usedParameters ?? null,
                        });

                    this.analytics.trackAccount(account, {
                        event: 'query.executed',
                        properties: {
                            organizationId: organizationUuid,
                            projectId: projectUuid,
                            context,
                            queryId: queryHistoryUuid,
                            warehouseType: warehouseCredentialsType,
                            ...ProjectService.getMetricQueryExecutionProperties(
                                {
                                    metricQuery,
                                    queryTags,
                                    dateZoom,
                                    chartUuid:
                                        'chartUuid' in requestParameters
                                            ? requestParameters.chartUuid
                                            : undefined,
                                    explore,
                                    parameters: requestParameters.parameters,
                                },
                            ),
                            cacheMetadata: {
                                cacheHit: resultsCache.cacheHit || false,
                                cacheUpdatedTime: resultsCache.updatedAt,
                                cacheExpiresAt: resultsCache.expiresAt,
                            },
                        },
                    });

                    if (resultsCache.cacheHit) {
                        await this.queryHistoryModel.update(
                            queryHistoryUuid,
                            projectUuid,
                            {
                                status: QueryHistoryStatus.READY,
                                error: null,
                                total_row_count: resultsCache.totalRowCount,
                                columns: resultsCache.columns,
                                original_columns: resultsCache.originalColumns,
                                results_file_name: resultsCache.fileName,
                                results_created_at: resultsCache.createdAt,
                                results_updated_at: resultsCache.updatedAt,
                                results_expires_at: resultsCache.expiresAt,
                                pivot_values_columns:
                                    resultsCache.pivotValuesColumns,
                                pivot_total_column_count:
                                    resultsCache.pivotTotalColumnCount,
                                warehouse_execution_time_ms: 0, // When cache is hit, no query is executed
                            },
                            account,
                        );

                        // Track successful query in Prometheus
                        this.prometheusMetrics?.incrementQueryStatus(
                            QueryHistoryStatus.READY,
                            warehouseCredentialsType,
                            queryTags.query_context,
                        );

                        return {
                            queryUuid: queryHistoryUuid,
                            cacheMetadata: {
                                cacheHit: resultsCache.cacheHit,
                                cacheUpdatedTime: resultsCache.updatedAt,
                                cacheExpiresAt: resultsCache.expiresAt,
                            },
                        } satisfies ExecuteAsyncQueryReturn;
                    }

                    if (missingParameterReferences.length > 0) {
                        await this.queryHistoryModel.update(
                            queryHistoryUuid,
                            projectUuid,
                            {
                                status: QueryHistoryStatus.ERROR,
                                error: `Missing parameters: ${missingParameterReferences.join(
                                    ', ',
                                )}`,
                            },
                            account,
                        );

                        return {
                            queryUuid: queryHistoryUuid,
                            cacheMetadata: {
                                cacheHit: false,
                            },
                        } satisfies ExecuteAsyncQueryReturn;
                    }

                    this.logger.info(
                        `Executing query ${queryHistoryUuid} in the main loop`,
                    );
                    // Log the SQL that will be executed
                    this.logger.info(
                        `[SQL_DEBUG][AsyncQueryService.executeAsyncQuery] Executing SQL query ${queryHistoryUuid}`,
                    );
                    this.logger.info(
                        `[SQL_DEBUG][AsyncQueryService.executeAsyncQuery] SQL: ${query}`,
                    );
                    this.logger.info(
                        `[SQL_DEBUG][AsyncQueryService.executeAsyncQuery] Context: ${context}, Project: ${projectUuid}, Explore: ${explore.name}`,
                    );
                    void this.runAsyncWarehouseQuery({
                        userId: account.user.id,
                        isRegisteredUser: account.isRegisteredUser(),
                        projectUuid,
                        query,
                        fieldsMap,
                        queryTags,
                        warehouseCredentialsOverrides,
                        queryHistoryUuid,
                        pivotConfiguration,
                        cacheKey,
                        originalColumns,
                        usedParameters,
                    });

                    return {
                        queryUuid: queryHistoryUuid,
                        cacheMetadata: {
                            cacheHit: false,
                        },
                    } satisfies ExecuteAsyncQueryReturn;
                } catch (e) {
                    span.setStatus({
                        code: 2, // ERROR
                        message: getErrorMessage(e),
                    });
                    throw e;
                } finally {
                    span.end();
                }
            },
        );
    }

    // execute
    async executeAsyncMetricQuery({
        account,
        projectUuid,
        dateZoom,
        context,
        metricQuery,
        invalidateCache,
        parameters,
        pivotConfiguration,
        dashboardUuid,
    }: ExecuteAsyncMetricQueryArgs): Promise<ApiExecuteAsyncMetricQueryResults> {
        assertIsAccountWithOrg(account);

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('Explore', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        if (
            metricQuery.customDimensions?.some(isCustomSqlDimension) &&
            account.user.ability.cannot(
                'manage',
                subject('CustomSql', { organizationUuid, projectUuid }),
            )
        ) {
            throw new CustomSqlQueryForbiddenError();
        }

        const requestParameters: ExecuteAsyncMetricQueryRequestParams = {
            context,
            query: metricQuery,
        };

        const queryTags: RunQueryTags = {
            ...this.getUserQueryTags(account),
            organization_uuid: organizationUuid,
            project_uuid: projectUuid,
            explore_name: metricQuery.exploreName,
            query_context: context,
        };

        const adhocUser =
            ProjectService.exploreAllowListUserFromAccount(account);
        if (adhocUser) {
            await this.assertExploreAllowedForAdhocQuery(
                adhocUser,
                projectUuid,
                metricQuery.exploreName,
            );
        }

        const explore = await this.getExplore(
            account,
            projectUuid,
            metricQuery.exploreName,
            organizationUuid,
        );

        const warehouseCredentials = await this.getWarehouseCredentials({
            projectUuid,
            userId: account.user.id,
            isRegisteredUser: account.isRegisteredUser(),
        });

        const warehouseSqlBuilder = warehouseSqlBuilderFromType(
            warehouseCredentials.type,
            warehouseCredentials.startOfWeek,
        );

        // Combine default parameter values with request parameters first
        const combinedParameters = await this.combineParameters(
            projectUuid,
            explore,
            parameters,
        );

        // 从看板跳转到探索页时，通过 dashboardUuid 获取看板上下文，以便 SQL 变量替换正常工作
        // 看板上下文由服务端解析并校验（项目归属 + 空间权限 + client-use 白名单）：
        // dbt 的 `sql_filter`（行级权限）依赖看板 slug，客户端不能指向其它看板
        // （或其它项目的看板）来改变可见的行。无法校验时直接报错（fail closed），
        // 而不是静默按 NA 跳过行级过滤。
        const exploreContext = await this.resolveDashboardContextForQuery(
            account,
            projectUuid,
            dashboardUuid,
        );

        const {
            sql,
            fields,
            warnings,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
            timezone,
            useTimezoneAwareDateTrunc,
        } = await this.prepareMetricQueryAsyncQueryArgs({
            account,
            metricQuery,
            dateZoom,
            explore,
            warehouseSqlBuilder,
            warehouseCredentials,
            parameters: combinedParameters,
            projectUuid,
            pivotConfiguration,
            context: exploreContext,
        });

        const { queryUuid, cacheMetadata } = await this.executeAsyncQuery(
            {
                account,
                metricQuery,
                projectUuid,
                explore,
                context,
                queryTags,
                dateZoom,
                invalidateCache,
                fields,
                sql,
                originalColumns: undefined,
                missingParameterReferences,
                pivotConfiguration,
                usedParameters,
            },
            requestParameters,
        );

        return {
            queryUuid,
            cacheMetadata,
            metricQuery,
            fields,
            warnings,
            parameterReferences,
            usedParametersValues: usedParameters,
            resolvedTimezone: useTimezoneAwareDateTrunc ? timezone : null,
        };
    }

    /**
     * Searches the candidate values of a dimension, asynchronously.
     *
     * The values themselves are read through the async query results
     * endpoints (`GET /query/{queryUuid}`), like every other query of this
     * API family: this method only starts the query and returns its uuid.
     *
     * The metric query that fetches the values is built by the
     * `ProjectService` logic (inherited here) and then executed through
     * `executeAsyncMetricQuery`, so field value searches share the
     * permissions, the SQL compilation, the cache and the worker behaviour
     * of a regular metric query.
     */
    async executeAsyncFieldValueSearch({
        account,
        projectUuid,
        context,
        table,
        fieldId: initialFieldId,
        search,
        limit,
        filters,
        forceRefresh,
        invalidateCache,
        parameters,
    }: ExecuteAsyncFieldValueSearchArgs): Promise<ApiExecuteAsyncFieldValueSearchResults> {
        assertIsAccountWithOrg(account);

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('Project', {
                    organizationUuid,
                    projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        if (!Number.isSafeInteger(limit) || limit < 1) {
            throw new ParameterError('limit must be a positive integer');
        }

        const parsedFilters = parseFieldValueSearchFilters(filters);

        // Resolves the explore (base table or join alias), the dimension and
        // builds the metric query that reads the candidate values.
        const { metricQuery, field } = await this._getFieldValuesMetricQuery({
            projectUuid,
            table,
            initialFieldId,
            search,
            limit,
            filters: parsedFilters ?? undefined,
        });

        const { queryUuid } = await this.executeAsyncMetricQuery({
            account,
            projectUuid,
            context,
            metricQuery,
            invalidateCache: invalidateCache || forceRefresh,
            parameters,
        });

        return {
            queryUuid,
            valueFieldId: getItemId(field),
            // This fork has no filter autocomplete label dimension, so the
            // values are always served from the searched dimension itself.
            labelFieldId: null,
        };
    }

    /**
     * Lists the query history of a project, newest first.
     *
     * By default only the runs triggered by the requesting account are
     * returned. `filters.triggeredBy` (the uuid of a registered user)
     * widens the list to the runs of that user; it never crosses the
     * project boundary.
     */
    async getQueryHistoryList({
        account,
        projectUuid,
        filters,
        paginateArgs,
    }: GetQueryHistoryListArgs): Promise<QueryHistoryListResult> {
        assertIsAccountWithOrg(account);

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('Project', {
                    organizationUuid,
                    projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        let createdByUserUuid: string | null = null;
        let createdByAccountUuid: string | null = null;
        if (filters.triggeredBy !== null) {
            createdByUserUuid = filters.triggeredBy;
        } else if (account.isRegisteredUser()) {
            createdByUserUuid = account.user.id;
        } else if (account.isAnonymousUser()) {
            createdByAccountUuid = account.user.id;
        }

        return this.queryHistoryModel.listByProjectUuid({
            projectUuid,
            createdByUserUuid,
            createdByAccountUuid,
            statuses: filters.statuses,
            contexts: filters.contexts,
            search: filters.search,
            createdAfter: filters.createdAfter,
            createdBefore: filters.createdBefore,
            page: paginateArgs.page,
            pageSize: paginateArgs.pageSize,
        });
    }

    async executeAsyncSavedChartQuery({
        account,
        projectUuid,
        chartUuid,
        versionUuid,
        context,
        invalidateCache,
        limit,
        offset,
        parameters,
        pivotResults,
    }: ExecuteAsyncSavedChartQueryArgs): Promise<ApiExecuteAsyncMetricQueryResults> {
        // Check user is in organization
        assertIsAccountWithOrg(account);

        const savedChart = await this.savedChartModel.get(
            chartUuid,
            versionUuid,
        );
        const {
            uuid: savedChartUuid,
            organizationUuid: savedChartOrganizationUuid,
            projectUuid: savedChartProjectUuid,
            spaceUuid: savedChartSpaceUuid,
            tableName: savedChartTableName,
            metricQuery,
            parameters: savedChartParameters,
        } = savedChart;

        // Check chart belongs to project
        if (savedChartProjectUuid !== projectUuid) {
            throw new ForbiddenError('Chart does not belong to project');
        }

        const space = await this.spaceModel.getSpaceSummary(
            savedChartSpaceUuid,
        );

        const access = await this.spaceModel.getUserSpaceAccess(
            account.user.id,
            space.uuid,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('SavedChart', {
                    organizationUuid: savedChartOrganizationUuid,
                    projectUuid,
                    isPrivate: space.isPrivate,
                    access,
                }),
            ) ||
            account.user.ability.cannot(
                'view',
                subject('Project', {
                    organizationUuid: savedChartOrganizationUuid,
                    projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        // Client-use projects: fail closed. Only the charts mounted on an
        // allow-listed dashboard can be executed.
        await assertChartInViewerContentScope(
            this.dashboardService,
            toViewerContentScopeUser(account.user),
            projectUuid,
            savedChartUuid,
        );

        await this.analyticsModel.addChartViewEvent(
            savedChartUuid,
            account.user.id,
        );

        const requestParameters: ExecuteAsyncSavedChartRequestParams = {
            context,
            chartUuid,
            versionUuid,
            limit,
            offset,
        };

        // Warehouse pagination: when offset is set, never keep chart metricQuery.limit
        const metricQueryWithLimit = applyMetricQueryLimitOffset(
            metricQuery,
            limit,
            offset,
        );

        const queryTags: RunQueryTags = {
            ...this.getUserQueryTags(account),
            organization_uuid: savedChartOrganizationUuid,
            project_uuid: projectUuid,
            chart_uuid: chartUuid,
            explore_name: savedChartTableName,
            query_context: context,
        };

        const explore = await this.getExplore(
            account,
            projectUuid,
            savedChartTableName,
            savedChartOrganizationUuid,
        );

        const warehouseCredentials = await this.getWarehouseCredentials({
            projectUuid,
            userId: account.user.id,
            isRegisteredUser: account.isRegisteredUser(),
        });

        const warehouseSqlBuilder = warehouseSqlBuilderFromType(
            warehouseCredentials.type,
            warehouseCredentials.startOfWeek,
        );

        // Combine default parameter values, saved chart parameters, and request parameters first
        const combinedParameters = await this.combineParameters(
            projectUuid,
            explore,
            parameters,
            savedChartParameters,
        );

        const fields = await this.getMetricQueryFields({
            metricQuery: metricQueryWithLimit,
            explore,
            warehouseSqlBuilder,
            projectUuid,
        });

        const pivotConfiguration = pivotResults
            ? derivePivotConfigurationFromChart(
                  savedChart,
                  metricQueryWithLimit,
                  fields,
              )
            : undefined;

        const {
            sql,
            warnings,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
            timezone,
            useTimezoneAwareDateTrunc,
        } = await this.prepareMetricQueryAsyncQueryArgs({
            account,
            metricQuery: metricQueryWithLimit,
            explore,
            warehouseSqlBuilder,
            warehouseCredentials,
            parameters: combinedParameters,
            projectUuid,
            pivotConfiguration,
        });

        const { queryUuid, cacheMetadata } = await this.executeAsyncQuery(
            {
                account,
                projectUuid,
                explore,
                context,
                queryTags,
                invalidateCache,
                metricQuery: metricQueryWithLimit,
                fields,
                sql,
                originalColumns: undefined,
                missingParameterReferences,
                pivotConfiguration,
                usedParameters,
            },
            requestParameters,
        );

        return {
            queryUuid,
            cacheMetadata,
            metricQuery: metricQueryWithLimit,
            fields,
            warnings,
            parameterReferences,
            usedParametersValues: usedParameters,
            resolvedTimezone: useTimezoneAwareDateTrunc ? timezone : null,
        };
    }

    private async checkDashboardChartQueryPermissions(
        account: Account,
        projectUuid: string,
        savedChartUuid: string,
        space: Omit<SpaceSummary, 'userAccess'>,
    ) {
        if (isJwtUser(account)) {
            await this.permissionsService.checkEmbedPermissions(
                account,
                savedChartUuid,
            );
        } else {
            const access = await this.spaceModel.getUserSpaceAccess(
                account.user.id,
                space.uuid,
            );

            if (
                account.user.ability.cannot(
                    'view',
                    subject('SavedChart', {
                        organizationUuid: space.organizationUuid,
                        projectUuid,
                        isPrivate: space.isPrivate,
                        access,
                    }),
                )
            ) {
                throw new ForbiddenError();
            }
        }

        if (
            account.user.ability.cannot(
                'view',
                subject('Project', {
                    organizationUuid: space.organizationUuid,
                    projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        // Client-use projects: fail closed. Only the charts mounted on an
        // allow-listed dashboard can be executed.
        await assertChartInViewerContentScope(
            this.dashboardService,
            toViewerContentScopeUser(account.user),
            projectUuid,
            savedChartUuid,
        );
    }

    async executeAsyncDashboardChartQuery({
        account,
        projectUuid,
        chartUuid,
        dashboardUuid,
        dashboardFilters,
        dashboardSorts,
        dateZoom,
        context,
        invalidateCache,
        limit,
        offset,
        parameters,
        pivotResults,
    }: ExecuteAsyncDashboardChartQueryArgs): Promise<ApiExecuteAsyncDashboardChartQueryResults> {
        assertIsAccountWithOrg(account);

        const savedChart = await this.savedChartModel.get(chartUuid);
        const { organizationUuid, projectUuid: savedChartProjectUuid } =
            savedChart;

        if (savedChartProjectUuid !== projectUuid) {
            throw new ForbiddenError('Chart does not belong to project');
        }

        const [space, explore] = await Promise.all([
            this.spaceModel.getSpaceSummary(savedChart.spaceUuid),
            this.getExplore(
                account,
                projectUuid,
                savedChart.tableName,
                organizationUuid,
            ),
        ]);

        await this.checkDashboardChartQueryPermissions(
            account,
            projectUuid,
            savedChart.uuid,
            space,
        );

        // Client-use projects: fail closed. The dashboard itself has to be
        // allow-listed, not only the chart.
        // The dashboard is resolved on the server: its slug / name drives the
        // row level filters in dbt (`sql_filter`) and its parameters are
        // applied to the query, so it has to belong to the same project as
        // the chart. The lookup is scoped to the project, so a dashboard of
        // another project can never be used.
        let dashboard: DashboardDAO;
        try {
            dashboard = await this.dashboardModel.getByIdOrSlug(
                dashboardUuid,
                projectUuid,
            );
        } catch (error) {
            if (error instanceof NotFoundError) {
                throw new ForbiddenError(
                    'Dashboard does not belong to project',
                );
            }
            throw error;
        }
        if (dashboard.projectUuid !== projectUuid) {
            throw new ForbiddenError('Dashboard does not belong to project');
        }
        // The dashboard drives the row level filters, so the user has to be
        // allowed to open it. The space of a dashboard is usually the space of
        // its charts, which is already checked above (the embed users are
        // always checked, their scope comes from the JWT).
        if (
            isJwtUser(account) ||
            dashboard.spaceUuid !== savedChart.spaceUuid
        ) {
            await this.assertDashboardAccess(account, projectUuid, dashboard);
        }
        await assertDashboardInViewerContentScope(
            this.dashboardService,
            toViewerContentScopeUser(account.user),
            projectUuid,
            dashboard.uuid,
        );

        await this.analyticsModel.addChartViewEvent(
            savedChart.uuid,
            account.isRegisteredUser() ? account.user.id : null,
        );

        const tables = Object.keys(explore.tables);
        const appliedDashboardFilters: DashboardFilters = {
            dimensions: getDashboardFilterRulesForTables(
                tables,
                dashboardFilters.dimensions,
            ),
            metrics: getDashboardFilterRulesForTables(
                tables,
                dashboardFilters.metrics,
            ),
            tableCalculations: getDashboardFilterRulesForTables(
                tables,
                dashboardFilters.tableCalculations,
            ),
        };

        const metricQueryWithDashboardOverrides: MetricQuery = {
            ...addDashboardFiltersToMetricQuery(
                savedChart.metricQuery,
                appliedDashboardFilters,
                explore,
            ),
            sorts: mergeDashboardSorts(
                savedChart.metricQuery.sorts,
                dashboardSorts ?? [],
            ),
        };

        // Warehouse pagination: when offset is set, never keep chart metricQuery.limit
        const metricQueryWithLimit = applyMetricQueryLimitOffset(
            metricQueryWithDashboardOverrides,
            limit,
            offset,
        );

        const exploreDimensions = getDimensions(explore);

        const metricQueryDimensions = [
            ...metricQueryWithLimit.dimensions,
            ...(metricQueryWithLimit.customDimensions ?? []),
        ];

        const xAxisField = isCartesianChartConfig(savedChart.chartConfig.config)
            ? savedChart.chartConfig.config.layout.xField
            : undefined;

        const hasADateDimension = xAxisField
            ? exploreDimensions.find(
                  (c) => getItemId(c) === xAxisField && isDateItem(c),
              )
            : exploreDimensions.find(
                  (c) =>
                      metricQueryDimensions.includes(getItemId(c)) &&
                      isDateItem(c),
              );

        if (hasADateDimension) {
            metricQueryWithLimit.metadata = {
                hasADateDimension: {
                    name: hasADateDimension.name,
                    label: hasADateDimension.label,
                    table: hasADateDimension.table,
                },
            };
        }

        const requestParameters: ExecuteAsyncDashboardChartRequestParams = {
            context,
            chartUuid,
            dashboardUuid,
            dashboardFilters,
            dashboardSorts,
            dateZoom,
            limit,
            offset,
        };

        const queryTags: RunQueryTags = {
            ...this.getUserQueryTags(account),
            organization_uuid: organizationUuid,
            project_uuid: projectUuid,
            chart_uuid: chartUuid,
            dashboard_uuid: dashboardUuid,
            explore_name: explore.name,
            query_context: context,
        };

        const warehouseCredentials = await this.getWarehouseCredentials({
            projectUuid,
            userId: account.user.id,
            isRegisteredUser: account.isRegisteredUser(),
        });

        const warehouseSqlBuilder = warehouseSqlBuilderFromType(
            warehouseCredentials.type,
            warehouseCredentials.startOfWeek,
        );

        const dashboardParameters = getDashboardParametersValuesMap(dashboard);

        // Combine default parameter values, dashboard parameters, and request parameters first
        const combinedParameters = await this.combineParameters(
            projectUuid,
            explore,
            parameters,
            dashboardParameters,
        );

        const fields = await this.getMetricQueryFields({
            metricQuery: metricQueryWithLimit,
            explore,
            warehouseSqlBuilder,
            projectUuid,
        });

        const pivotConfiguration = pivotResults
            ? derivePivotConfigurationFromChart(
                  savedChart,
                  metricQueryWithLimit,
                  fields,
              )
            : undefined;

        const {
            sql,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
            timezone,
            useTimezoneAwareDateTrunc,
        } = await this.prepareMetricQueryAsyncQueryArgs({
            account,
            metricQuery: metricQueryWithLimit,
            explore,
            dateZoom,
            warehouseSqlBuilder,
            warehouseCredentials,
            parameters: combinedParameters,
            projectUuid,
            pivotConfiguration,
            context: {
                dashboardSlug: dashboard.slug,
                dashboardName: dashboard.name,
                dashboardUuid: dashboard.uuid,
            },
        });

        const { queryUuid, cacheMetadata } = await this.executeAsyncQuery(
            {
                account,
                projectUuid,
                explore,
                metricQuery: metricQueryWithLimit,
                context,
                queryTags,
                invalidateCache,
                dateZoom,
                fields,
                sql,
                originalColumns: undefined,
                missingParameterReferences,
                pivotConfiguration,
                usedParameters,
            },
            requestParameters,
        );

        return {
            queryUuid,
            cacheMetadata,
            appliedDashboardFilters,
            metricQuery: metricQueryWithLimit,
            fields,
            parameterReferences,
            usedParametersValues: usedParameters,
            resolvedTimezone: useTimezoneAwareDateTrunc ? timezone : null,
        };
    }

    async executeAsyncUnderlyingDataQuery({
        account,
        projectUuid,
        underlyingDataSourceQueryUuid,
        filters,
        underlyingDataItemId,
        context,
        invalidateCache,
        dateZoom,
        limit,
        parameters,
    }: ExecuteAsyncUnderlyingDataQueryArgs): Promise<ApiExecuteAsyncMetricQueryResults> {
        assertIsAccountWithOrg(account);

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        if (
            account.user.ability.cannot(
                'view',
                subject('UnderlyingData', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const queryHistory = await this.queryHistoryModel.get(
            underlyingDataSourceQueryUuid,
            projectUuid,
            account,
        );

        const {
            metricQuery,
            fields: metricQueryFields,
            requestParameters,
        } = queryHistory;

        const { exploreName } = metricQuery;

        // Check if the original query was from a dashboard context
        const isDashboardContext =
            'dashboardUuid' in requestParameters &&
            typeof requestParameters.dashboardUuid === 'string';

        // Get dashboard info if available
        // 这里的 dashboardUuid 来自查询历史（服务端记录），不是客户端输入：
        // 只需要按项目解析，保证不会用到其它项目的看板 slug；
        // 解析不到时直接报错（fail closed），避免行级过滤被静默跳过。
        let dashboardContext: DashboardQueryContextAttributes | undefined;
        if (isDashboardContext) {
            dashboardContext = await this.resolveDashboardContextForProject(
                projectUuid,
                requestParameters.dashboardUuid!,
            );
        }

        const explore = await this.getExplore(
            account,
            projectUuid,
            exploreName,
            organizationUuid,
        );

        const underlyingDataItem = underlyingDataItemId
            ? metricQueryFields[underlyingDataItemId]
            : undefined;

        const joinedTables = explore.joinedTables.map(
            (joinedTable) => joinedTable.table,
        );

        const availableTables = new Set([
            ...joinedTables,
            ...Object.values(metricQueryFields)
                .filter(isField)
                .map((field) => field.table),
        ]);

        const itemShowUnderlyingValues =
            isField(underlyingDataItem) && isMetric(underlyingDataItem)
                ? underlyingDataItem.showUnderlyingValues
                : undefined;

        const itemShowUnderlyingTable = isField(underlyingDataItem)
            ? underlyingDataItem.table
            : undefined;

        const allDimensions = [
            ...(metricQuery.customDimensions?.filter(
                (dimension) => !isCustomBinDimension(dimension),
            ) || []),
            ...getDimensions(explore),
        ];

        const isValidNonCustomDimension = (
            dimension: CustomDimension | CompiledDimension,
        ) => !isCustomDimension(dimension) && !dimension.hidden;

        const availableDimensions = allDimensions.filter(
            (dimension) =>
                availableTables.has(dimension.table) &&
                (isValidNonCustomDimension(dimension) ||
                    isCustomDimension(dimension)) &&
                (itemShowUnderlyingValues !== undefined
                    ? (itemShowUnderlyingValues.includes(dimension.name) &&
                          itemShowUnderlyingTable === dimension.table) ||
                      itemShowUnderlyingValues.includes(
                          `${dimension.table}.${dimension.name}`,
                      )
                    : true),
        );
        const availableMetrics = getMetrics(explore).filter(
            (metric) =>
                availableTables.has(metric.table) &&
                !metric.hidden &&
                ((itemShowUnderlyingValues?.includes(metric.name) &&
                    itemShowUnderlyingTable === metric.table) ||
                    itemShowUnderlyingValues?.includes(
                        `${metric.table}.${metric.name}`,
                    )),
        );

        const underlyingDataRequestParameters: ExecuteAsyncUnderlyingDataRequestParams =
            {
                context,
                underlyingDataSourceQueryUuid,
                filters,
                underlyingDataItemId,
            };

        const queryTags: RunQueryTags = {
            ...this.getUserQueryTags(account),
            organization_uuid: organizationUuid,
            project_uuid: projectUuid,
            explore_name: exploreName,
            query_context: context,
        };

        const underlyingDataMetricQuery: MetricQuery = {
            exploreName,
            dimensions: availableDimensions.map(getItemId),
            // Remove custom bin dimensions from underlying data query
            customDimensions: metricQuery.customDimensions?.filter(
                (dimension) => !isCustomBinDimension(dimension),
            ),
            filters,
            metrics: availableMetrics.map(getItemId),
            sorts: [],
            limit: limit ?? 500,
            tableCalculations: [],
            additionalMetrics: [],
        };

        const warehouseCredentials = await this.getWarehouseCredentials({
            projectUuid,
            userId: account.user.id,
            isRegisteredUser: account.isRegisteredUser(),
        });

        const warehouseSqlBuilder = warehouseSqlBuilderFromType(
            warehouseCredentials.type,
            warehouseCredentials.startOfWeek,
        );

        // Combine default parameter values with request parameters first
        const combinedParameters = await this.combineParameters(
            projectUuid,
            explore,
            parameters,
        );

        const {
            sql,
            fields,
            warnings,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
            timezone,
            useTimezoneAwareDateTrunc,
        } = await this.prepareMetricQueryAsyncQueryArgs({
            account,
            metricQuery: underlyingDataMetricQuery,
            explore,
            dateZoom,
            warehouseSqlBuilder,
            warehouseCredentials,
            parameters: combinedParameters,
            projectUuid,
            context: dashboardContext,
        });

        const { queryUuid: underlyingDataQueryUuid, cacheMetadata } =
            await this.executeAsyncQuery(
                {
                    account,
                    metricQuery: underlyingDataMetricQuery,
                    projectUuid,
                    explore,
                    context,
                    queryTags,
                    invalidateCache,
                    dateZoom,
                    fields,
                    sql,
                    originalColumns: undefined,
                    missingParameterReferences,
                    usedParameters,
                },
                underlyingDataRequestParameters,
            );

        return {
            queryUuid: underlyingDataQueryUuid,
            cacheMetadata,
            metricQuery: underlyingDataMetricQuery,
            fields,
            warnings,
            parameterReferences,
            usedParametersValues: usedParameters,
            resolvedTimezone: useTimezoneAwareDateTrunc ? timezone : null,
        };
    }

    async executeAsyncSqlQuery({
        account,
        projectUuid,
        sql,
        context,
        invalidateCache,
        pivotConfiguration,
        limit,
        parameters,
    }: ExecuteAsyncSqlQueryArgs): Promise<ApiExecuteAsyncSqlQueryResults> {
        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );

        if (
            account.user.ability.cannot(
                'manage',
                subject('SqlRunner', {
                    organizationUuid,
                    projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }
        // Combine default parameter values with request parameters first
        const combinedParameters = await this.combineParameters(
            projectUuid,
            undefined,
            parameters,
        );

        const {
            warehouseConnection,
            queryTags,
            metricQuery,
            virtualView,
            sql: sqlWithParams,
            originalColumns,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
        } = await this.prepareSqlChartAsyncQueryArgs({
            account,
            context,
            projectUuid,
            organizationUuid,
            sql,
            limit,
            parameters: combinedParameters,
        });

        // Disconnect the ssh tunnel to avoid leaking connections, another client is created in the scheduler task
        await warehouseConnection.sshTunnel.disconnect();

        const { queryUuid, cacheMetadata } = await this.executeAsyncQuery(
            {
                account,
                projectUuid,
                explore: virtualView,
                queryTags,
                metricQuery,
                context,
                fields: getItemMap(virtualView),
                sql: sqlWithParams,
                originalColumns,
                missingParameterReferences,
                pivotConfiguration,
                usedParameters,
            },
            {
                query: metricQuery,
                invalidateCache,
            },
        );

        return {
            queryUuid,
            cacheMetadata,
            parameterReferences,
            usedParametersValues: usedParameters,
            resolvedTimezone: null,
        };
    }

    private async prepareSqlChartAsyncQueryArgs({
        account,
        projectUuid,
        organizationUuid,
        sql,
        config,
        context,
        dashboardFilters,
        dashboardSorts,
        limit,
        tileUuid,
        parameters,
        dashboardSlug,
        dashboardName,
        dashboardUuid,
    }: {
        account: Account;
        projectUuid: string;
        organizationUuid: string;
        sql: string;
        config?: SqlChart['config'];
        context: QueryExecutionContext;
        dashboardFilters?: ExecuteAsyncDashboardSqlChartArgs['dashboardFilters'];
        dashboardSorts?: ExecuteAsyncDashboardSqlChartArgs['dashboardSorts'];
        limit?: number;
        tileUuid?: string;
        parameters?: ParametersValuesMap;
        dashboardSlug?: string;
        dashboardName?: string;
        dashboardUuid?: string;
    }) {
        const warehouseConnection = await this._getWarehouseClient(
            projectUuid,
            await this.getWarehouseCredentials({
                projectUuid,
                userId: account.user.id,
                isRegisteredUser: account.isRegisteredUser(),
            }),
        );

        const queryTags: RunQueryTags = {
            ...this.getUserQueryTags(account),
            organization_uuid: organizationUuid,
            project_uuid: projectUuid,
            query_context: context,
        };

        // Get one row to get the column definitions
        const columns: { name: string; type: DimensionType }[] = [];

        // Get user attributes for replacement
        const contextParam: DashboardQueryContextAttributes | undefined =
            dashboardSlug || dashboardName || dashboardUuid
                ? {
                      dashboardSlug,
                      dashboardName,
                      dashboardUuid,
                  }
                : undefined;
        if (contextParam) {
            this.logger.info(
                `[USER_ATTRIBUTES_DEBUG][AsyncQueryService.prepareSqlChartAsyncQueryArgs] Dashboard context detected ${JSON.stringify(
                    {
                        projectUuid,
                        organizationUuid,
                        userUuid: account.user.id,
                        dashboardSlug: contextParam.dashboardSlug,
                        dashboardName: contextParam.dashboardName,
                        dashboardUuid: contextParam.dashboardUuid,
                    },
                )}`,
            );
        } else {
            this.logger.warn(
                `[USER_ATTRIBUTES_DEBUG][AsyncQueryService.prepareSqlChartAsyncQueryArgs] Missing dashboard context ${JSON.stringify(
                    {
                        projectUuid,
                        organizationUuid,
                        userUuid: account.user.id,
                    },
                )}`,
            );
        }
        const { userAttributes, intrinsicUserAttributes } =
            await this.getUserAttributes({
                account,
                context: contextParam,
            });

        // Replace user attributes first
        const sqlWithUserAttributes = replaceUserAttributesAsStrings(
            sql,
            intrinsicUserAttributes,
            userAttributes,
            warehouseConnection.warehouseClient,
        );

        // Then replace parameters in SQL before running column discovery query
        const { replacedSql: columnDiscoverySql } =
            safeReplaceParametersWithSqlBuilder(
                sqlWithUserAttributes,
                parameters ?? {},
                warehouseConnection.warehouseClient,
            );

        await warehouseConnection.warehouseClient.streamQuery(
            applyLimitToSqlQuery({ sqlQuery: columnDiscoverySql, limit: 1 }),
            (chunk) => {
                // Only handle the first call
                if (columns.length === 0 && chunk.fields) {
                    Object.keys(chunk.fields).forEach((key) => {
                        columns.push({
                            name: key,
                            type: chunk.fields[key].type,
                        });
                    });
                }
            },
            {
                tags: queryTags,
            },
        );

        // Convert to ResultColumns format for storing as original columns
        const originalColumns: ResultColumns = columns.reduce((acc, col) => {
            acc[col.name] = {
                reference: col.name,
                type: col.type,
            };
            return acc;
        }, {} as ResultColumns);

        // ! VizColumns, virtualView, dimensions and query are not needed for SQL queries since we pass just sql the to `executeAsyncQuery`
        // ! We keep them here for backwards compatibility until we remove them as a required argument
        const vizColumns = columns.map((col) => ({
            reference: col.name,
            type: col.type,
        }));

        const virtualView = createVirtualViewObject(
            SQL_QUERY_MOCK_EXPLORER_NAME,
            sqlWithUserAttributes,
            vizColumns,
            warehouseConnection.warehouseClient,
        );

        const dimensions = Object.values(
            virtualView.tables[virtualView.baseTable].dimensions,
        ).map((d) => convertFieldRefToFieldId(d.name, virtualView.name));

        const pivotConfiguration =
            config && !isVizTableConfig(config) && config.fieldConfig
                ? {
                      indexColumn: config.fieldConfig.x,
                      valuesColumns: config.fieldConfig.y,
                      groupByColumns: config.fieldConfig.groupBy,
                      sortBy: config.fieldConfig.sortBy,
                  }
                : undefined;

        let metricQuery: MetricQuery = {
            exploreName: virtualView.name,
            dimensions,
            metrics: [],
            filters: {},
            tableCalculations: [],
            sorts: [],
            customDimensions: [],
            additionalMetrics: [],
            limit: limit ?? 500,
        };

        const fieldQuoteChar =
            warehouseConnection.warehouseClient.getFieldQuoteChar();

        // Create a referenceMap from vizColumns
        const referenceMap: ReferenceMap = {};
        vizColumns.forEach((col) => {
            referenceMap[col.reference] = {
                type: col.type,
                sql: `${fieldQuoteChar}${col.reference}${fieldQuoteChar}`,
            };
        });

        let appliedDashboardFilters: DashboardFilters | undefined;
        if (dashboardFilters && tileUuid) {
            appliedDashboardFilters = {
                dimensions: getDashboardFilterRulesForTileAndReferences(
                    tileUuid,
                    Object.keys(referenceMap),
                    dashboardFilters.dimensions,
                ),
                metrics: [],
                tableCalculations: [],
            };

            // This override isn't used for anything at the moment since sql charts don't support filters, but it's here for future use
            metricQuery = {
                ...addDashboardFiltersToMetricQuery(
                    metricQuery,
                    appliedDashboardFilters,
                    virtualView,
                ),
            };
        }
        if (dashboardSorts) {
            metricQuery = {
                ...metricQuery,
                sorts:
                    dashboardSorts && dashboardSorts.length > 0
                        ? dashboardSorts
                        : [],
            };
        }

        // Select all vizColumns
        const selectColumns = vizColumns.map((col) => col.reference);

        // Create and return the SqlQueryBuilder instance
        const queryBuilder = new SqlQueryBuilder(
            {
                referenceMap,
                select: selectColumns,
                from: { name: 'sql_query', sql: sqlWithUserAttributes },
                filters: appliedDashboardFilters
                    ? {
                          id: uuidv4(),
                          and: appliedDashboardFilters.dimensions,
                      }
                    : undefined,
                parameters,
                limit,
            },
            {
                fieldQuoteChar,
                stringQuoteChar:
                    warehouseConnection.warehouseClient.getStringQuoteChar(),
                escapeStringQuoteChar:
                    warehouseConnection.warehouseClient.getEscapeStringQuoteChar(),
                startOfWeek:
                    warehouseConnection.warehouseClient.getStartOfWeek(),
                adapterType:
                    warehouseConnection.warehouseClient.getAdapterType(),
                escapeString:
                    warehouseConnection.warehouseClient.escapeString.bind(
                        warehouseConnection.warehouseClient,
                    ),
            },
        );

        const {
            sql: replacedSql,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
        } = queryBuilder.getSqlAndReferences();

        return {
            metricQuery,
            pivotConfiguration,
            virtualView,
            queryTags,
            warehouseConnection,
            sql: replacedSql,
            parameterReferences: Array.from(parameterReferences),
            missingParameterReferences: Array.from(missingParameterReferences),
            appliedDashboardFilters,
            originalColumns,
            usedParameters,
        };
    }

    async executeAsyncSqlChartQuery(
        args: ExecuteAsyncSqlChartArgs,
    ): Promise<ApiExecuteAsyncSqlQueryResults> {
        const sqlChart = isExecuteAsyncSqlChartByUuid(args)
            ? await this.savedSqlModel.getByUuid(args.savedSqlUuid, {
                  projectUuid: args.projectUuid,
              })
            : await this.savedSqlModel.getBySlug(args.projectUuid, args.slug);

        if (!sqlChart) {
            throw new Error('Either chartUuid or slug must be provided');
        }

        const { account, projectUuid, context, invalidateCache, limit } = args;

        const { hasAccess: hasViewAccess } = await this.hasSavedChartAccess(
            account,
            'view',
            sqlChart,
        );

        if (!hasViewAccess) {
            throw new ForbiddenError("You don't have access to this chart");
        }

        // Combine default parameter values with request parameters first
        const combinedParameters = await this.combineParameters(
            projectUuid,
            undefined,
            args.parameters,
        );

        const {
            warehouseConnection,
            queryTags,
            metricQuery,
            virtualView,
            pivotConfiguration,
            sql,
            originalColumns,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
        } = await this.prepareSqlChartAsyncQueryArgs({
            account,
            context,
            projectUuid: sqlChart.project.projectUuid,
            organizationUuid: sqlChart.organization.organizationUuid,
            sql: sqlChart.sql,
            config: sqlChart.config,
            limit: limit ?? sqlChart.limit,
            parameters: combinedParameters,
        });

        // Disconnect the ssh tunnel to avoid leaking connections, another client is created in the scheduler task
        await warehouseConnection.sshTunnel.disconnect();

        const { queryUuid, cacheMetadata } = await this.executeAsyncQuery(
            {
                account,
                projectUuid,
                explore: virtualView,
                queryTags,
                metricQuery,
                context,
                fields: getItemMap(virtualView),
                sql,
                originalColumns,
                missingParameterReferences,
                pivotConfiguration,
                usedParameters,
            },
            {
                query: metricQuery,
                invalidateCache,
            },
        );

        return {
            queryUuid,
            cacheMetadata,
            parameterReferences,
            usedParametersValues: usedParameters,
            resolvedTimezone: null,
        };
    }

    async executeAsyncDashboardSqlChartQuery(
        args: ExecuteAsyncDashboardSqlChartArgs,
    ): Promise<ApiExecuteAsyncDashboardSqlChartQueryResults> {
        const savedChart = isExecuteAsyncDashboardSqlChartByUuid(args)
            ? await this.savedSqlModel.getByUuid(args.savedSqlUuid, {
                  projectUuid: args.projectUuid,
              })
            : await this.savedSqlModel.getBySlug(args.projectUuid, args.slug);

        if (!savedChart) {
            throw new Error('Either chartUuid or slug must be provided');
        }

        const {
            account,
            projectUuid,
            tileUuid,
            dashboardUuid,
            context,
            invalidateCache,
            dashboardFilters,
            dashboardSorts,
            limit,
        } = args;

        const { hasAccess: hasViewAccess } = await this.hasSavedChartAccess(
            account,
            'view',
            savedChart,
        );

        if (!hasViewAccess) {
            throw new ForbiddenError("You don't have access to this chart");
        }

        // Client-use projects: fail closed. The SQL chart has to be mounted on
        // an allow-listed dashboard, and the dashboard itself has to be
        // allow-listed too (same as the metric chart query path).
        // The dashboard is resolved on the server: its slug / name drives the
        // row level filters in dbt (`sql_filter`) and its parameters are
        // applied to the query, so it has to belong to the same project. The
        // lookup is scoped to the project, so a dashboard of another project
        // can never be used.
        let dashboard: DashboardDAO;
        try {
            dashboard = await this.dashboardModel.getByIdOrSlug(
                dashboardUuid,
                projectUuid,
            );
        } catch (error) {
            if (error instanceof NotFoundError) {
                throw new ForbiddenError(
                    'Dashboard does not belong to project',
                );
            }
            throw error;
        }
        if (dashboard.projectUuid !== projectUuid) {
            throw new ForbiddenError('Dashboard does not belong to project');
        }
        // The dashboard drives the row level filters, so the user has to be
        // allowed to open it. The space of a dashboard is usually the space of
        // its charts, which is already checked above (the embed users are
        // always checked, their scope comes from the JWT).
        if (
            isJwtUser(account) ||
            dashboard.spaceUuid !== savedChart.space.uuid
        ) {
            await this.assertDashboardAccess(account, projectUuid, dashboard);
        }
        await assertChartInViewerContentScope(
            this.dashboardService,
            toViewerContentScopeUser(account.user),
            projectUuid,
            savedChart.savedSqlUuid,
        );
        await assertDashboardInViewerContentScope(
            this.dashboardService,
            toViewerContentScopeUser(account.user),
            projectUuid,
            dashboard.uuid,
        );

        const dashboardParameters = getDashboardParametersValuesMap(dashboard);

        // Combine default parameter values, dashboard parameters, and request parameters first
        const combinedParameters = await this.combineParameters(
            projectUuid,
            undefined,
            args.parameters,
            dashboardParameters,
        );

        const {
            warehouseConnection,
            queryTags,
            metricQuery,
            virtualView,
            pivotConfiguration,
            sql,
            appliedDashboardFilters,
            originalColumns,
            parameterReferences,
            missingParameterReferences,
            usedParameters,
        } = await this.prepareSqlChartAsyncQueryArgs({
            account,
            context,
            projectUuid: savedChart.project.projectUuid,
            organizationUuid: savedChart.organization.organizationUuid,
            sql: savedChart.sql,
            config: savedChart.config,
            tileUuid,
            dashboardFilters,
            dashboardSorts,
            limit: limit ?? savedChart.limit,
            parameters: combinedParameters,
            dashboardSlug: dashboard.slug,
            dashboardName: dashboard.name,
            dashboardUuid: dashboard.uuid,
        });

        // Disconnect the ssh tunnel to avoid leaking connections, another client is created in the scheduler task
        await warehouseConnection.sshTunnel.disconnect();

        const { queryUuid, cacheMetadata } = await this.executeAsyncQuery(
            {
                account,
                projectUuid,
                explore: virtualView,
                queryTags,
                metricQuery,
                context,
                fields: getItemMap(virtualView),
                sql,
                originalColumns,
                missingParameterReferences,
                pivotConfiguration,
                usedParameters,
            },
            {
                query: metricQuery,
                invalidateCache,
            },
        );

        return {
            queryUuid,
            cacheMetadata,
            appliedDashboardFilters: appliedDashboardFilters || {
                metrics: [],
                dimensions: [],
                tableCalculations: [],
            },
            parameterReferences,
            usedParametersValues: usedParameters,
            resolvedTimezone: null,
        };
    }

    async executeAsyncMergeQuery(
        args: ExecuteAsyncMergeQueryArgs,
    ): Promise<ApiExecuteAsyncMergeQueryResults> {
        const { chart, ...execution } = args;
        return this.executeAsyncMergeQueryInternal({
            ...execution,
            chart,
        });
    }

    async executeLegacyAsyncMergeQuery({
        pivotConfiguration,
        ...execution
    }: Omit<ExecuteAsyncMergeQueryArgs, 'chart'> & {
        pivotConfiguration?: PivotConfiguration;
    }): Promise<ApiExecuteAsyncMergeQueryResults> {
        return this.executeAsyncMergeQueryInternal({
            ...execution,
            pivotConfiguration,
        });
    }

    private async executeAsyncMergeQueryInternal({
        account,
        projectUuid,
        mergeQuery,
        context,
        invalidateCache,
        parameters,
        mode,
        chart,
        pivotConfiguration: requestedPivotConfiguration,
        userAttributeOverrides,
    }: ExecuteAsyncMergeQueryArgs & {
        pivotConfiguration?: PivotConfiguration;
    }): Promise<ApiExecuteAsyncMergeQueryResults> {
        assertIsAccountWithOrg(account);
        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );
        const effectiveMergeQuery =
            mode.type === 'export'
                ? applyMergeExportLimit({
                      mergeQuery,
                      requestedRows: mode.limit,
                      csvCellsLimit:
                          this.lightdashConfig.query.csvCellsLimit ?? 100000,
                  })
                : mergeQuery;
        const compiledMerge = await this.compileMergeQuery({
            account,
            projectUuid,
            mergeQuery: effectiveMergeQuery,
            parameters,
            userAttributeOverrides,
        });

        if (
            compiledMerge.errors.length > 0 ||
            compiledMerge.sql === null ||
            !isMetricSourcedMergeQuery(effectiveMergeQuery)
        ) {
            return {
                outcome: 'refused',
                errors:
                    compiledMerge.errors.length > 0
                        ? compiledMerge.errors
                        : [
                              {
                                  kind: MergeQueryErrorKind.COMPOSE_REQUIRED,
                                  sourceId: null,
                                  fieldIds: [],
                                  message:
                                      'This merge cannot run as a warehouse statement.',
                              },
                          ],
                parameterReferences: compiledMerge.parameterReferences,
                fieldOrigins: compiledMerge.fieldOrigins,
            };
        }

        const firstSource = effectiveMergeQuery.sources[0];
        const explore = await this.getExplore(
            account,
            projectUuid,
            firstSource.metricQuery.exploreName,
            organizationUuid,
        );
        const fields = compiledMerge.itemsMap;
        const fieldIds = Object.keys(fields);
        const resultMetricQuery: MetricQuery = {
            exploreName: explore.name,
            dimensions: fieldIds.filter(
                (fieldId) => !isMetric(fields[fieldId]),
            ),
            metrics: fieldIds.filter((fieldId) => isMetric(fields[fieldId])),
            filters: {},
            sorts: [],
            limit: effectiveMergeQuery.limit,
            tableCalculations: [],
            additionalMetrics: [],
            customDimensions: [],
        };
        const pivotConfiguration =
            requestedPivotConfiguration ??
            (chart
                ? derivePivotConfigurationFromChart(
                      chart,
                      resultMetricQuery,
                      fields,
                  )
                : undefined);
        const queryTags: RunQueryTags = {
            ...this.getUserQueryTags(account),
            organization_uuid: organizationUuid,
            project_uuid: projectUuid,
            explore_name: explore.name,
            query_context: context,
        };
        const requestParameters: ExecuteAsyncMergeQueryRequestParams = {
            context,
            invalidateCache,
            mergeQuery: effectiveMergeQuery,
            parameters,
            pivotConfiguration,
        };
        const { queryUuid, cacheMetadata } = await this.executeAsyncQuery(
            {
                account,
                projectUuid,
                explore,
                metricQuery: resultMetricQuery,
                context,
                queryTags,
                invalidateCache,
                fields,
                sql: compiledMerge.sql,
                originalColumns: undefined,
                missingParameterReferences: [],
                pivotConfiguration,
                usedParameters: compiledMerge.usedParametersValues,
            },
            requestParameters,
        );

        return {
            outcome: 'started',
            query: {
                queryUuid,
                cacheMetadata,
                metricQuery: resultMetricQuery,
                fields,
                warnings: [],
                parameterReferences: compiledMerge.parameterReferences,
                usedParametersValues: compiledMerge.usedParametersValues,
                resolvedTimezone: null,
            },
            parameterReferences: compiledMerge.parameterReferences,
            fieldOrigins: compiledMerge.fieldOrigins,
        };
    }
}
