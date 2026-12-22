import { subject } from '@casl/ability';
import {
    addDashboardFiltersToMetricQuery,
    AnyType,
    ApiSqlQueryResults,
    applyDimensionOverrides,
    CustomSqlQueryForbiddenError,
    DashboardFilterRule,
    DashboardFilters,
    DateGranularity,
    DimensionType,
    DownloadCsvPayload,
    DownloadFileType,
    DownloadMetricCsv,
    ExportCsvDashboardPayload,
    ForbiddenError,
    formatItemValue,
    friendlyName,
    getCustomLabelsFromTableConfig,
    getDashboardFiltersForTab,
    getDashboardFiltersForTile,
    getDashboardFiltersForTileAndTables,
    getErrorMessage,
    getExportFilterColumns,
    getExportItemLabel,
    getHiddenTableFields,
    getItemMap,
    getPivotConfig,
    isCustomSqlDimension,
    isDashboardChartTileType,
    isDashboardSqlChartTile,
    isField,
    isTableChartConfig,
    isTileInSelectedTabs,
    isVizCartesianChartConfig,
    ItemsMap,
    MetricQuery,
    MissingConfigError,
    NO_CHARTS_TO_EXPORT_MESSAGE,
    normalizeExportCustomLabels,
    ParametersValuesMap,
    QueryExecutionContext,
    SCHEDULER_TASKS,
    SchedulerCsvOptions,
    SchedulerFormat,
    SessionUser,
    UnexpectedServerError,
    validateSelectedTabs,
    type DashboardQueryContextAttributes,
    type ExportFilterColumn,
    type ExportJobProgress,
    type RunQueryTags,
} from '@lightdash/common';
import archiver from 'archiver';
import { stringify } from 'csv-stringify';
import * as fs from 'fs';
import * as fsPromise from 'fs/promises';

import { warehouseSqlBuilderFromType } from '@lightdash/warehouses';
import isNil from 'lodash/isNil';
import moment from 'moment';
import { nanoid } from 'nanoid';
import { createInterface } from 'readline';
import {
    pipeline,
    Readable,
    Transform,
    TransformCallback,
    Writable,
} from 'stream';
import { pipeline as pipelineAsync } from 'stream/promises';
import { Worker } from 'worker_threads';
import {
    DownloadCsv,
    LightdashAnalytics,
    parseAnalyticsLimit,
} from '../../analytics/LightdashAnalytics';
import * as Account from '../../auth/account';
import { S3Client } from '../../clients/Aws/S3Client';
import { AttachmentUrl } from '../../clients/EmailClient/EmailClient';
import { LightdashConfig } from '../../config/parseConfig';
import Logger from '../../logging/logger';
import { DashboardModel } from '../../models/DashboardModel/DashboardModel';
import { DownloadFileModel } from '../../models/DownloadFileModel';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { SavedChartModel } from '../../models/SavedChartModel';
import { SavedSqlModel } from '../../models/SavedSqlModel';
import { UserModel } from '../../models/UserModel';
import { SchedulerClient } from '../../scheduler/SchedulerClient';
import { runWorkerThread } from '../../utils';
import { getCsvZipEntryNames } from '../../utils/FileDownloadUtils/csvEntryNames';
import { ExportRowBudget } from '../../utils/FileDownloadUtils/exportBudget';
import {
    dedupeZipEntryNames,
    generateGenericFileId,
    isRowValueDate,
    isRowValueTimestamp,
    resolveExportTileName,
    sanitizeGenericFileName,
} from '../../utils/FileDownloadUtils/FileDownloadUtils';
import { formatMomentByTimezone } from '../../utils/FileDownloadUtils/formatMomentByTimezone';
import { mapWithConcurrencyLimit } from '../../utils/mapWithConcurrencyLimit';
import { PivotQueryBuilder } from '../../utils/QueryBuilder/PivotQueryBuilder';
import { BaseService } from '../BaseService';
import { PivotTableService } from '../PivotTableService/PivotTableService';
import { ProjectService } from '../ProjectService/ProjectService';

type CsvServiceArguments = {
    lightdashConfig: LightdashConfig;
    analytics: LightdashAnalytics;
    projectService: ProjectService;
    s3Client: S3Client;
    savedChartModel: SavedChartModel;
    savedSqlModel: SavedSqlModel;
    dashboardModel: DashboardModel;
    userModel: UserModel;
    downloadFileModel: DownloadFileModel;
    schedulerClient: SchedulerClient;
    projectModel: ProjectModel;
    pivotTableService: PivotTableService;
};

export const convertSqlToCsv = (
    results: Pick<ApiSqlQueryResults, 'rows' | 'fields'>,
    customLabels: Record<string, string> = {},
): Promise<string> => {
    const csvHeader = Object.keys(results.rows[0]).map(
        (id) => customLabels[id] || friendlyName(id),
    );
    const csvBody = results?.rows.map((row) =>
        Object.values(results?.fields).map((field, fieldIndex) => {
            const rowValue = Object.values(row)[fieldIndex];

            if (isRowValueTimestamp(rowValue, field)) {
                return moment(rowValue).format('YYYY-MM-DD HH:mm:ss.SSS');
            }
            if (isRowValueDate(rowValue, field)) {
                return moment(rowValue).format('YYYY-MM-DD');
            }

            return Object.values(row)[fieldIndex];
        }),
    );
    return new Promise((resolve, reject) => {
        stringify(
            [csvHeader, ...csvBody],
            {
                delimiter: ',',
            },
            (err, output) => {
                if (err) {
                    reject(new Error(getErrorMessage(err)));
                }
                resolve(output);
            },
        );
    });
};

/** 看板导出的单个 CSV 产物（含 Tab 上下文，供 zip 条目命名） */
export type CsvDashboardFile = AttachmentUrl & {
    tabUuid?: string | null;
    tabName?: string;
};

export type CsvTileExportFailure = {
    kind: 'chart' | 'sqlChart';
    chartUuid: string;
    reason: string;
    /** Dashboard tile title, so the failure list uses what the user sees. */
    tileName?: string;
};

export const getSchedulerCsvLimit = (
    options: SchedulerCsvOptions | undefined,
): number | null | undefined => {
    switch (options?.limit) {
        case 'table':
        case undefined:
            return undefined;
        case 'all':
            return null;
        default:
            // Custom
            return options?.limit;
    }
};

export class CsvService extends BaseService {
    // Helper method to escape CSV values
    private static escapeCsvValue(value: AnyType): string {
        if (value === null || value === undefined) return '';
        return `"${String(value).replace(/"/g, '""')}"`;
    }

    // Helper method to process a single JSON line to CSV
    private static processJsonLineToCsv(
        line: string,
        itemMap: ItemsMap,
        onlyRaw: boolean,
        sortedFieldIds: string[],
    ): string | null {
        if (!line.trim()) return null;

        try {
            const jsonRow = JSON.parse(line.trim());
            const csvRow = CsvService.convertRowToCsv(
                jsonRow,
                itemMap,
                onlyRaw,
                sortedFieldIds,
            );

            return csvRow.map(CsvService.escapeCsvValue).join(',');
        } catch (error) {
            Logger.debug(`Skipping invalid JSON line: ${error}`);
            return null;
        }
    }

    lightdashConfig: LightdashConfig;

    analytics: LightdashAnalytics;

    projectService: ProjectService;

    s3Client: S3Client;

    savedChartModel: SavedChartModel;

    savedSqlModel: SavedSqlModel;

    dashboardModel: DashboardModel;

    userModel: UserModel;

    downloadFileModel: DownloadFileModel;

    schedulerClient: SchedulerClient;

    projectModel: ProjectModel;

    pivotTableService: PivotTableService;

    constructor({
        lightdashConfig,
        analytics,
        userModel,
        projectService,
        s3Client,
        savedChartModel,
        savedSqlModel,
        dashboardModel,
        downloadFileModel,
        schedulerClient,
        projectModel,
        pivotTableService,
    }: CsvServiceArguments) {
        super();
        this.lightdashConfig = lightdashConfig;
        this.analytics = analytics;
        this.userModel = userModel;
        this.projectService = projectService;
        this.s3Client = s3Client;
        this.savedChartModel = savedChartModel;
        this.savedSqlModel = savedSqlModel;
        this.dashboardModel = dashboardModel;
        this.downloadFileModel = downloadFileModel;
        this.schedulerClient = schedulerClient;
        this.projectModel = projectModel;
        this.pivotTableService = pivotTableService;
    }

    static convertRowToCsv(
        row: Record<string, AnyType>,
        itemMap: ItemsMap,
        onlyRaw: boolean,
        sortedFieldIds: string[],
        displayTimezone?: string,
    ) {
        return sortedFieldIds.map((id: string) => {
            const item = itemMap[id];

            let data = row[id];

            if (data === null || data === undefined) {
                return data;
            }

            const itemIsField = isField(item);
            if (itemIsField && item.type === DimensionType.TIMESTAMP) {
                data = formatMomentByTimezone(
                    data,
                    'YYYY-MM-DD HH:mm:ss.SSS',
                    displayTimezone,
                );
            }
            if (itemIsField && item.type === DimensionType.DATE) {
                data = formatMomentByTimezone(
                    data,
                    'YYYY-MM-DD',
                    displayTimezone,
                );
            }

            // Return raw value and let csv-stringify handle the rest
            if (onlyRaw) return data;

            // Use standard Lightdash formatting based on the item formatting configuration
            return formatItemValue(item, data);
        });
    }

    static generateFileId(
        fileName: string,
        truncated: boolean = false,
        time: moment.Moment = moment(),
    ): string {
        return generateGenericFileId({
            fileName,
            fileExtension: DownloadFileType.CSV,
            truncated,
            time,
        });
    }

    static isValidCsvFileId(fileId: string): boolean {
        // Updated regex to allow Unicode characters, spaces, mixed case, and common punctuation
        // This matches our new sanitizeGenericFileName approach
        return /^csv-(incomplete_results-)?[^/\\:*?"<>|]+-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-\d{4}\.csv$/.test(
            fileId,
        );
    }

    static async streamObjectRowsToFile(
        onlyRaw: boolean,
        itemMap: ItemsMap,
        sortedFieldIds: string[],
        csvHeader: string[],
        {
            readStream,
            writeStream,
        }: {
            readStream: Readable;
            writeStream: Writable;
        },
        /** 行首前置的常量值（看板导出的筛选器列） */
        leadingValues: string[] = [],
    ): Promise<void> {
        // Create csv-stringify stringifier with clean configuration
        const stringifier = stringify({
            delimiter: ',',
            header: true,
            columns: csvHeader,
        });

        const rowTransformer = new Transform({
            objectMode: true,
            transform(
                chunk: AnyType,
                encoding: BufferEncoding,
                callback: TransformCallback,
            ) {
                const csvRow = CsvService.convertRowToCsv(
                    chunk,
                    itemMap,
                    onlyRaw,
                    sortedFieldIds,
                );

                // Pass data to next stream in pipeline (csv-stringify)
                callback(
                    null,
                    leadingValues.length > 0
                        ? [...leadingValues, ...csvRow]
                        : csvRow,
                );
            },
        });

        // Full pipeline - all streams connected with automatic backpressure
        return new Promise((resolve, reject) => {
            // Write BOM before starting the pipeline
            const bomBuffer = Buffer.from('\uFEFF', 'utf8');
            writeStream.write(bomBuffer);

            pipeline(
                readStream,
                rowTransformer,
                stringifier,
                writeStream,
                (err) => {
                    if (err) {
                        Logger.error(
                            `streamObjectRowsToFile: Pipeline error: ${getErrorMessage(
                                err,
                            )}`,
                        );
                        reject(err);
                        return;
                    }
                    resolve();
                },
            );
        });
    }

    /**
     * Stream S3 JSONL data to CSV file
     * This method is specifically designed to handle JSONL data from S3 storage
     * and convert it to CSV format.
     * Uses the proven ExcelService streaming pattern with shared streamJsonlData utility.
     */
    static async streamJsonlRowsToFile(
        onlyRaw: boolean,
        itemMap: ItemsMap,
        sortedFieldIds: string[],
        csvHeader: string[],
        {
            readStream,
            writeStream,
        }: { readStream: Readable; writeStream: Writable },
        displayTimezone?: string,
        maxLines?: number,
        /** 行首前置的筛选器常量列（看板导出） */
        leadingColumns: ExportFilterColumn[] = [],
    ): Promise<{ truncated: boolean }> {
        const leadingHeaders = leadingColumns.map((column) => column.header);
        const leadingValues = leadingColumns.map((column) => column.value);
        const stringifier = stringify({
            delimiter: ',',
            header: true,
            columns:
                leadingHeaders.length > 0
                    ? [...leadingHeaders, ...csvHeader]
                    : csvHeader,
            bom: true,
        });

        /*
         * Backpressure (this is what used to OOM the pod on ~1M row exports):
         * `pipeline` propagates a slow sink (the S3 upload) back into the stringifier, and
         * we `await drain` before pulling the next line, which in turn pauses the read
         * stream. The previous hand-rolled readable/pause loop ignored the return value of
         * `stringifier.write()`, so a slow upload let the buffered output grow with the
         * row count instead of staying flat.
         */
        const sink = pipelineAsync(stringifier, writeStream);
        const lineReader = createInterface({
            input: readStream,
            crlfDelay: Infinity,
        });

        let lineCount = 0;
        let truncated = false;
        let loopError: unknown;

        // Single rejection channel for the sink and the stringifier: registered once (not
        // per backpressure cycle) so a 1M row export cannot pile up listeners.
        let failExport: (error: unknown) => void = () => undefined;
        const failure = new Promise<never>((_resolve, reject) => {
            failExport = reject;
        });
        void failure.catch(() => undefined);
        stringifier.on('error', (error: Error) => failExport(error));
        void sink.catch((error: unknown) => failExport(error));

        try {
            // `for await` pauses the read stream while the body is awaiting, so a slow
            // sink never accumulates more than one row of work here.
            for await (const line of lineReader) {
                if (line.trim()) {
                    lineCount += 1;
                    if (maxLines !== undefined && lineCount > maxLines) {
                        truncated = true;
                        break;
                    }

                    // A single malformed line must not fail the whole export (unchanged
                    // behaviour compared to the previous streamJsonlData based loop).
                    let csvRow: AnyType[] | undefined;
                    try {
                        csvRow = CsvService.convertRowToCsv(
                            JSON.parse(line),
                            itemMap,
                            onlyRaw,
                            sortedFieldIds,
                            displayTimezone,
                        );
                    } catch (error) {
                        Logger.error(
                            `Error parsing line ${lineCount}: ${getErrorMessage(
                                error,
                            )}`,
                        );
                    }

                    if (csvRow) {
                        const rowWithLeadingValues =
                            leadingValues.length > 0
                                ? [...leadingValues, ...csvRow]
                                : csvRow;
                        if (!stringifier.write(rowWithLeadingValues)) {
                            // Stop pulling lines while the sink is full. `readline` keeps its
                            // own queue, so pausing the underlying read stream is what actually
                            // applies backpressure to the S3 response (pausing the interface
                            // itself throws ERR_USE_AFTER_CLOSE once the input hit EOF).
                            readStream.pause();
                            // eslint-disable-next-line no-await-in-loop
                            await Promise.race([
                                new Promise<void>((resolve) => {
                                    stringifier.once('drain', resolve);
                                }),
                                // A failing sink destroys the stringifier without ever
                                // emitting `drain`; racing against the shared failure promise
                                // reports the upload error instead of hanging.
                                failure,
                            ]);
                            if (!readStream.destroyed) {
                                readStream.resume();
                            }
                        }
                    }
                }
            }
        } catch (error) {
            loopError = error;
        } finally {
            lineReader.close();
            // Release the results file (an S3 body, possibly gzip wrapped) as soon as we
            // stop reading: truncation or a parse/stream error must not keep the download
            // open until the S3 request timeout.
            if (!readStream.destroyed) {
                readStream.destroy();
            }
            if (!stringifier.destroyed) {
                stringifier.end();
            }
        }

        // Surfaces sink failures (S3 upload aborted, disk full, …) without masking a
        // reader-side error that happened first.
        let sinkError: unknown;
        try {
            await sink;
        } catch (error) {
            sinkError = error;
        }

        const asError = (error: unknown): Error =>
            error instanceof Error ? error : new Error(String(error));

        if (loopError) {
            throw asError(loopError);
        }
        if (sinkError) {
            throw asError(sinkError);
        }

        return { truncated };
    }

    static async writeRowsToFile(
        rows: Record<string, AnyType>[],
        onlyRaw: boolean,
        metricQuery: MetricQuery,
        itemMap: ItemsMap,
        showTableNames: boolean,
        fileName: string,
        truncated: boolean,
        customLabels: Record<string, string> = {},
        columnOrder: string[] = [],
        hiddenFields: string[] = [],
        /** 行首前置的常量列（看板导出的筛选器列） */
        leadingColumns: ExportFilterColumn[] = [],
    ): Promise<string> {
        // Ignore fields from results that are not selected in metrics or dimensions
        const selectedFieldIds = [
            ...metricQuery.metrics,
            ...metricQuery.dimensions,
            ...metricQuery.tableCalculations.map((tc: AnyType) => tc.name),
        ].filter((id) => !hiddenFields.includes(id));

        Logger.debug(
            `writeRowsToFile with ${rows.length} rows and ${selectedFieldIds.length} columns`,
        );

        const fileId = CsvService.generateFileId(fileName, truncated);
        const writeStream = fs.createWriteStream(`/tmp/${fileId}`);

        const sortedFieldIds = isNil(rows[0])
            ? []
            : Object.keys(rows[0])
                  .filter((id) => selectedFieldIds.includes(id))
                  .sort(
                      (a, b) => columnOrder.indexOf(a) - columnOrder.indexOf(b),
                  );

        const csvHeader = sortedFieldIds.map(
            (id) =>
                getExportItemLabel(
                    itemMap[id],
                    customLabels[id],
                    showTableNames,
                ) ?? id,
        );

        // Increasing CHUNK_SIZE increases memory usage, but increases speed of CSV generation
        const CHUNK_SIZE = 50000;
        const readStream = Readable.from(rows, {
            objectMode: true,
            highWaterMark: CHUNK_SIZE,
        });

        await CsvService.streamObjectRowsToFile(
            onlyRaw,
            itemMap,
            sortedFieldIds,
            [...leadingColumns.map((column) => column.header), ...csvHeader],
            {
                readStream,
                writeStream,
            },
            leadingColumns.map((column) => column.value),
        );

        return fileId;
    }

    static async convertSqlQueryResultsToCsv(
        results: ApiSqlQueryResults,
        customLabels: Record<string, string> | undefined,
    ): Promise<string> {
        if (results.rows.length > 500) {
            Logger.debug(
                `Using worker to format csv with ${results.rows.length} lines`,
            );
            return runWorkerThread<string>(
                new Worker('./dist/services/CsvService/convertSqlToCsv.js', {
                    workerData: {
                        results,
                        customLabels,
                    },
                }),
            );
        }
        return convertSqlToCsv(results, customLabels);
    }

    couldBeTruncated(rows: Record<string, AnyType>[]) {
        if (rows.length === 0) return false;

        const numberRows = rows.length;
        const numberColumns = Object.keys(rows[0]).length;

        // we use floor when limiting the rows, so the  need to make sure we got the last row valid
        const cellsLimit = this.lightdashConfig.query?.csvCellsLimit || 100000;

        return numberRows * numberColumns >= cellsLimit - numberColumns;
    }

    public async downloadCsvFile({
        csvContent,
        fileName,
        projectUuid,
        truncated = false,
    }: {
        csvContent: string;
        fileName: string;
        projectUuid: string;
        truncated?: boolean;
    }): Promise<AttachmentUrl> {
        const fileId = CsvService.generateFileId(fileName, truncated);
        const filePath = `/tmp/${fileId}`;
        const csvWithBOM = Buffer.concat([
            Buffer.from('\uFEFF', 'utf8'),
            Buffer.from(csvContent, 'utf8'),
        ]);
        await fsPromise.writeFile(filePath, csvWithBOM);

        if (this.s3Client.isEnabled()) {
            const s3Url = await this.s3Client.uploadCsv(csvWithBOM, fileId);

            // Delete local file in 10 minutes, we could still read from the local file to upload to google sheets
            // 必须 catch：文件可能已被其它清理路径删掉（看板导出收尾会主动清理），
            // 未被处理的话就是 unhandled rejection，Node 默认直接结束进程
            setTimeout(() => {
                fsPromise.unlink(filePath).catch((error) => {
                    this.logger.warn(
                        `Could not delete CSV temp file ${filePath}: ${getErrorMessage(
                            error,
                        )}`,
                    );
                });
            }, 60 * 10 * 1000).unref();

            return {
                filename: fileName,
                path: s3Url,
                localPath: filePath,
                truncated,
            };
        }

        // storing locally
        const downloadFileId = nanoid();
        await this.downloadFileModel.createDownloadFile(
            downloadFileId,
            filePath,
            DownloadFileType.CSV,
        );

        const localUrl = new URL(
            `/api/v1/projects/${projectUuid}/csv/${downloadFileId}`,
            this.lightdashConfig.siteUrl,
        ).href;

        return {
            filename: fileName,
            path: localUrl,
            localPath: filePath,
            truncated,
        };
    }

    async getCsvForChart({
        user,
        chartUuid,
        options,
        jobId,
        tileUuid,
        dashboardFilters,
        dashboardContext,
        dateZoomGranularity,
        invalidateCache,
        schedulerParameters,
        locale,
        fileName,
        onTileStart,
    }: {
        user: SessionUser;
        chartUuid: string;
        options: SchedulerCsvOptions | undefined;
        jobId?: string;
        tileUuid?: string;
        /** 看板 tile 标题优先的导出可见名（缺省回退图表名） */
        fileName?: string;
        dashboardFilters?: DashboardFilters;
        /** 行级权限（sql_filter）里引用 dashboard 属性时需要，必须与页面上查询时一致 */
        dashboardContext?: DashboardQueryContextAttributes;
        dateZoomGranularity?: DateGranularity;
        invalidateCache?: boolean;
        schedulerParameters?: ParametersValuesMap;
        /** UI 语言：筛选器列名与取值用词（缺省中文） */
        locale?: string;
        /** 真正开始导出这张图（拿得到图表名）时回调，用于进度展示 */
        onTileStart?: (chartName: string) => void;
    }): Promise<AttachmentUrl & { rowCount?: number }> {
        const chart = await this.savedChartModel.get(chartUuid);
        // 看板标题优先：CSV 文件名 / 透视名 / 进度都用这个名
        const displayName = resolveExportTileName(fileName, chart.name);
        onTileStart?.(displayName);
        const {
            metricQuery,
            chartConfig: { config },
        } = chart;
        const exploreId = chart.tableName;
        const onlyRaw = options?.formatted === false;

        const analyticProperties: DownloadCsv['properties'] | undefined = jobId
            ? {
                  jobId,
                  userId: user.userUuid,
                  organizationId: user.organizationUuid,
                  projectId: chart.projectUuid,
                  fileType: SchedulerFormat.CSV,
                  values: onlyRaw ? 'raw' : 'formatted',
                  limit: parseAnalyticsLimit(options?.limit),
                  storage: this.s3Client.isEnabled() ? 's3' : 'local',
                  context: QueryExecutionContext.SCHEDULED_DELIVERY,
                  numColumns:
                      metricQuery.dimensions.length +
                      metricQuery.metrics.length +
                      metricQuery.tableCalculations.length,
              }
            : undefined;

        if (analyticProperties) {
            this.analytics.track({
                event: 'download_results.started',
                userId: user.userUuid,
                properties: analyticProperties,
            });
        }

        const account = Account.fromSession(user);
        const explore = await this.projectService.getExplore(
            account,
            chart.projectUuid,
            exploreId,
        );

        const dashboardFiltersForTile =
            tileUuid && dashboardFilters
                ? getDashboardFiltersForTileAndTables(
                      tileUuid,
                      Object.keys(explore.tables),
                      dashboardFilters,
                  )
                : undefined;

        const metricQueryWithDashboardFilters = dashboardFiltersForTile
            ? addDashboardFiltersToMetricQuery(
                  metricQuery,
                  dashboardFiltersForTile,
                  explore,
              )
            : metricQuery;

        const queryTags: RunQueryTags = {
            project_uuid: chart.projectUuid,
            user_uuid: user.userUuid,
            organization_uuid: user.organizationUuid,
            chart_uuid: chartUuid,
            explore_name: exploreId,
            query_context: QueryExecutionContext.CSV,
        };

        const { rows, fields } = await this.projectService.runMetricQuery({
            account,
            metricQuery: metricQueryWithDashboardFilters,
            projectUuid: chart.projectUuid,
            exploreName: exploreId,
            csvLimit: getSchedulerCsvLimit(options),
            context: QueryExecutionContext.CSV,
            dateZoom: {
                granularity: dateZoomGranularity,
            },
            chartUuid,
            queryTags,
            invalidateCache,
            parameters: schedulerParameters,
            dashboardContext,
        });
        const numberRows = rows.length;

        if (numberRows === 0)
            return {
                path: '#no-results',
                filename: `${displayName} (empty)`,
                localPath: '',
                truncated: false,
                rowCount: 0,
            };

        const truncated = this.couldBeTruncated(rows);

        const itemMap = getItemMap(
            explore,
            metricQuery.additionalMetrics,
            metricQuery.tableCalculations,
            metricQuery.customDimensions,
        );
        // 行首常量列：这行数据属于哪个时间/类目，靠生效的筛选器写出来
        const leadingColumns = getExportFilterColumns({
            filters: dashboardFiltersForTile,
            itemMap,
            timezone: this.lightdashConfig.query.timezone,
            locale,
            // 图表自己已经导出的列：命中同字段的筛选器不再重复加列
            exportedFieldIds: [
                ...metricQuery.dimensions,
                ...metricQuery.metrics,
                ...metricQuery.tableCalculations.map(
                    (calculation: AnyType) => calculation.name,
                ),
                ...(metricQuery.customDimensions ?? []).map(
                    (customDimension: AnyType) => customDimension.id,
                ),
            ].filter(
                (fieldId) =>
                    !getHiddenTableFields(chart.chartConfig).includes(fieldId),
            ),
        });

        const pivotConfig = getPivotConfig(chart);
        if (pivotConfig && isTableChartConfig(config)) {
            const customLabels = normalizeExportCustomLabels(
                getCustomLabelsFromTableConfig(config),
                itemMap,
                config.showTableNames ?? false,
            );

            const downloadUrl = this.pivotTableService.downloadPivotTableCsv({
                pivotConfig,
                name: displayName,
                projectUuid: chart.projectUuid,
                customLabels,
                rows,
                itemMap,
                metricQuery,
                pivotDetails: null, // TODO: this is using old way of running queries + pivoting, therefore pivotDetails is not available
                exploreId,
                onlyRaw,
                truncated,
                leadingColumns,
            });

            if (analyticProperties) {
                this.analytics.track({
                    event: 'download_results.completed',
                    userId: user.userUuid,
                    properties: {
                        ...analyticProperties,
                        numPivotDimensions: pivotConfig.pivotDimensions.length,
                        numRows: numberRows,
                    },
                });
            }

            return { ...(await downloadUrl), rowCount: numberRows };
        }

        const fileId = await CsvService.writeRowsToFile(
            rows,
            onlyRaw,
            metricQueryWithDashboardFilters,
            fields,
            isTableChartConfig(config) ? config.showTableNames ?? false : true,
            displayName,
            truncated,
            getCustomLabelsFromTableConfig(config),
            chart.tableConfig.columnOrder,
            getHiddenTableFields(chart.chartConfig),
            leadingColumns,
        );

        if (analyticProperties) {
            this.analytics.track({
                event: 'download_results.completed',
                userId: user.userUuid,
                properties: { ...analyticProperties, numRows: numberRows },
            });
        }

        const csvContent = await fsPromise.readFile(`/tmp/${fileId}`, {
            encoding: 'utf-8',
        });

        const csvAttachment = await this.downloadCsvFile({
            csvContent,
            fileName: displayName,
            projectUuid: chart.projectUuid,
            truncated,
        });
        // 行数用于看板导出的累计预算与截断提示
        return { ...csvAttachment, rowCount: numberRows };
    }

    async getCsvForSqlChart({
        user,
        sqlChartUuid,
        projectUuid,
        jobId,
        fileName,
        onTileStart,
    }: {
        user: SessionUser;
        sqlChartUuid: string;
        projectUuid: string;
        jobId?: string;
        /** 看板 tile 标题优先的导出可见名（缺省回退图表名） */
        fileName?: string;
        /** 真正开始导出这张图时回调，用于进度展示 */
        onTileStart?: (chartName: string) => void;
    }): Promise<AttachmentUrl & { rowCount?: number }> {
        const [sqlChart] = await this.savedSqlModel.find({
            uuid: sqlChartUuid,
            projectUuid,
        });
        if (!sqlChart) {
            throw new UnexpectedServerError(
                `SQL chart ${sqlChartUuid} not found in project ${projectUuid}`,
            );
        }
        const displayName = resolveExportTileName(fileName, sqlChart.name);
        onTileStart?.(displayName);

        const analyticProperties: DownloadCsv['properties'] | undefined = jobId
            ? {
                  jobId,
                  userId: user.userUuid,
                  organizationId: user.organizationUuid,
                  projectId: projectUuid,
                  fileType: SchedulerFormat.CSV,
                  values: 'raw',
                  storage: this.s3Client.isEnabled() ? 's3' : 'local',
                  context: QueryExecutionContext.SCHEDULED_DELIVERY,
              }
            : undefined;

        if (analyticProperties) {
            this.analytics.track({
                event: 'download_results.started',
                userId: user.userUuid,
                properties: analyticProperties,
            });
        }

        const { type: warehouseType, startOfWeek } =
            await this.projectModel.getWarehouseCredentialsForProject(
                projectUuid,
            );

        let { sql } = sqlChart;

        // Checks if the chart is pivoted and applies the pivot to the sql query
        if (
            isVizCartesianChartConfig(sqlChart.config) &&
            sqlChart.config.fieldConfig
        ) {
            const warehouseSqlBuilder = warehouseSqlBuilderFromType(
                warehouseType,
                startOfWeek,
            );

            const pivotQueryBuilder = new PivotQueryBuilder(
                sql,
                {
                    indexColumn: sqlChart.config.fieldConfig.x,
                    valuesColumns: sqlChart.config.fieldConfig.y.filter(
                        (col): col is Required<typeof col> => !!col.aggregation,
                    ),
                    groupByColumns: sqlChart.config.fieldConfig.groupBy,
                    sortBy: undefined,
                },
                warehouseSqlBuilder,
                sqlChart.limit,
            );

            sql = pivotQueryBuilder.toSql();
        }

        const resultsFileUrl = await this.projectService.runSqlQuery(
            user,
            projectUuid,
            sql,
        );

        // Convert SQL results to CSV content
        const csvContent = await CsvService.convertSqlQueryResultsToCsv(
            resultsFileUrl,
            {},
        );

        if (analyticProperties) {
            this.analytics.track({
                event: 'download_results.completed',
                userId: user.userUuid,
                properties: {
                    ...analyticProperties,
                    numRows: resultsFileUrl.rows.length,
                    numColumns: Object.keys(resultsFileUrl.fields).length,
                },
            });
        }

        const csvAttachment = await this.downloadCsvFile({
            csvContent,
            fileName: displayName,
            projectUuid,
        });
        return { ...csvAttachment, rowCount: resultsFileUrl.rows.length };
    }

    async getCsvsForDashboard({
        user,
        dashboardUuid,
        options,
        jobId,
        schedulerFilters,
        selectedTabs,
        overrideDashboardFilters,
        dateZoomGranularity,
        invalidateCache,
        schedulerParameters,
        tabFilters,
        onProgress,
        onTileFailed,
        enforceRowBudget = false,
    }: {
        user: SessionUser;
        dashboardUuid: string;
        options: SchedulerCsvOptions | undefined;
        jobId?: string;
        schedulerFilters?: DashboardFilterRule[];
        selectedTabs: string[] | null;
        overrideDashboardFilters?: DashboardFilters;
        dateZoomGranularity?: DateGranularity;
        invalidateCache?: boolean;
        schedulerParameters?: ParametersValuesMap;
        /** 每 Tab 实际生效的筛选器（一次性导出由前端带上；缺省按看板保存值合并） */
        tabFilters?: Record<string, DashboardFilters>;
        /** 进度回调（一次性导出写进 job details；定时交付不传） */
        onProgress?: (progress: ExportJobProgress) => void;
        /** 单张图导出失败（不再静默丢弃，调用方聚合成失败清单） */
        onTileFailed?: (failure: CsvTileExportFailure) => void;
        /**
         * 是否启用「整次导出累计行数」预算：只有用户主动点击的一键导出开启，
         * 定时交付沿用旧的截断语义。
         */
        enforceRowBudget?: boolean;
    }): Promise<CsvDashboardFile[]> {
        const dashboard = await this.dashboardModel.getByIdOrSlug(
            dashboardUuid,
        );

        const dashboardFilters = overrideDashboardFilters || dashboard.filters;

        validateSelectedTabs(selectedTabs, dashboard.tiles);

        if (schedulerFilters) {
            dashboardFilters.dimensions = applyDimensionOverrides(
                dashboard.filters,
                schedulerFilters,
            );
        }

        /** 某个 Tab 实际生效的筛选器（与页面查询口径一致） */
        const getFiltersForTab = (tabUuid: string | null): DashboardFilters => {
            if (!tabUuid) return dashboardFilters;
            const provided = tabFilters?.[tabUuid];
            if (provided) return provided;
            return getDashboardFiltersForTab({
                dashboard,
                tabUuid,
                globalFilters: dashboardFilters,
            });
        };

        const chartTileUuidsWithChartUuids = dashboard.tiles
            .filter(isDashboardChartTileType)
            .filter((tile) => tile.properties.savedChartUuid)
            .filter((tile) => isTileInSelectedTabs(tile, selectedTabs))
            .map((tile) => ({
                tileUuid: tile.uuid,
                chartUuid: tile.properties.savedChartUuid!,
                tabUuid: tile.tabUuid ?? null,
                // 看板上的 tile 标题优先于图表名（导出可见名）
                tileName: tile.properties.title,
            }));
        const sqlChartTileUuids = dashboard.tiles
            .filter(isDashboardSqlChartTile)
            .filter((tile) => !!tile.properties.savedSqlUuid)
            // 与 chart tile 一致：只导出选中 Tab 下的图
            .filter((tile) => isTileInSelectedTabs(tile, selectedTabs))
            .map((tile) => ({
                tileUuid: tile.uuid,
                chartUuid: tile.properties.savedSqlUuid!,
                tabUuid: tile.tabUuid ?? null,
                // 看板上的 tile 标题优先于图表名（导出可见名）
                tileName: tile.properties.title,
            }));

        this.logger.info(
            `Downloading ${chartTileUuidsWithChartUuids.length} chart CSVs for dashboard ${dashboardUuid}`,
        );
        // 行级权限里的 dashboard 属性（slug/name/uuid）要和页面查询保持一致
        const dashboardContext =
            await this.projectService.resolveDashboardContextForQuery(
                Account.fromSession(user),
                dashboard.projectUuid,
                dashboard.uuid,
            );

        this.logger.info(
            `Downloading ${sqlChartTileUuids.length} sql chart CSVs for dashboard ${dashboardUuid}`,
        );

        // 与 XLSX 导出同一套保护：并发限流（一次几十张图不能同时打满数仓）
        // + 整次导出的累计行数预算 + 带 Tab/图表名的进度
        const totalTiles =
            chartTileUuidsWithChartUuids.length + sqlChartTileUuids.length;
        const rowBudget = enforceRowBudget
            ? new ExportRowBudget(
                  this.lightdashConfig.query.dashboardExportMaxTotalRows,
              )
            : undefined;
        let settledTiles = 0;
        const reportProgress = (
            currentTabName: string | undefined,
            currentChartName?: string,
        ) => {
            // 最后一条也照常上报；SchedulerTask 的节流在收尾时用 force 落库
            onProgress?.({
                done: settledTiles,
                total: totalTiles,
                ...(currentTabName ? { currentTabName } : {}),
                ...(currentChartName ? { currentChartName } : {}),
            });
        };

        const work: Array<{
            kind: 'chart' | 'sqlChart';
            chartUuid: string;
            tileUuid: string;
            tabUuid: string | null;
            /** Dashboard tile title: exported as the CSV file name when set. */
            tileName?: string;
        }> = [
            ...chartTileUuidsWithChartUuids.map((tile) => ({
                kind: 'chart' as const,
                ...tile,
            })),
            ...sqlChartTileUuids.map((tile) => ({
                kind: 'sqlChart' as const,
                ...tile,
            })),
        ];

        const settledResults = await mapWithConcurrencyLimit(
            work,
            Math.min(3, Math.max(1, totalTiles)),
            async (tile) => {
                rowBudget?.assertWithinLimit();
                const tabName = tile.tabUuid
                    ? dashboard.tabs?.find((tab) => tab.uuid === tile.tabUuid)
                          ?.name
                    : undefined;

                const csv =
                    tile.kind === 'chart'
                        ? await this.getCsvForChart({
                              user,
                              chartUuid: tile.chartUuid,
                              options,
                              jobId,
                              tileUuid: tile.tileUuid,
                              fileName: tile.tileName,
                              dashboardFilters: getDashboardFiltersForTile({
                                  filters: getFiltersForTab(tile.tabUuid),
                                  tileUuid: tile.tileUuid,
                              }),
                              dashboardContext,
                              dateZoomGranularity,
                              invalidateCache,
                              schedulerParameters,
                              locale: options?.locale,
                              onTileStart: (chartName) =>
                                  reportProgress(tabName, chartName),
                          })
                        : await this.getCsvForSqlChart({
                              user,
                              sqlChartUuid: tile.chartUuid,
                              projectUuid: dashboard.projectUuid,
                              jobId,
                              fileName: tile.tileName,
                              onTileStart: (chartName) =>
                                  reportProgress(tabName, chartName),
                          });

                return { csv, tabName, tabUuid: tile.tabUuid };
            },
            (result) => {
                settledTiles += 1;
                if (result.status === 'rejected') {
                    onTileFailed?.({
                        kind: result.item.kind,
                        chartUuid: result.item.chartUuid,
                        reason: getErrorMessage(result.reason),
                        tileName: result.item.tileName,
                    });
                }
                if (result.status === 'fulfilled') {
                    // onSettled 的异常会被限流器吞掉，超预算在整批结束后统一抛
                    try {
                        rowBudget?.add(result.value.csv.rowCount ?? 0);
                    } catch {
                        // 记录在 budget.used 里，稍后 assertWithinLimit 抛
                    }
                }
                reportProgress(
                    result.status === 'fulfilled'
                        ? result.value.tabName
                        : undefined,
                );
            },
        );

        rowBudget?.assertWithinLimit();

        // 带上 Tab 上下文：多 Tab 导出的 zip 条目名要加 Tab 前缀
        return settledResults.flatMap((result) =>
            result.status === 'fulfilled'
                ? [
                      {
                          ...result.value.csv,
                          tabUuid: result.value.tabUuid,
                          tabName: result.value.tabName,
                      },
                  ]
                : [],
        );
    }

    /**
     * This method is used to schedule a CSV download for a chart.
     * It will unfold all the arguments required to schedule a CSV download from a chartUuid
     * This will allow users to download CSVs with custom dimensions
     * We check permissions on scheduleDownloadCsv call
     */
    async scheduleDownloadCsvForChart(
        user: SessionUser,
        chartUuid: string,
        onlyRaw: boolean,
        csvLimit: number | null | undefined,
        tileUuid?: string,
        dashboardFilters?: DashboardFilters,
    ) {
        const chart = await this.savedChartModel.get(chartUuid);
        const {
            projectUuid,
            name,
            tableName,
            metricQuery,
            tableConfig,
            chartConfig,
        } = chart;

        const account = Account.fromSession(user);
        const explore = await this.projectService.getExplore(
            account,
            projectUuid,
            tableName,
        );

        const showTableNames = isTableChartConfig(chartConfig.config)
            ? chartConfig.config.showTableNames ?? false
            : true;
        const customLabels = getCustomLabelsFromTableConfig(chartConfig.config);
        const hiddenFields = getHiddenTableFields(chartConfig);

        const dashboardFiltersForTile =
            tileUuid && dashboardFilters
                ? getDashboardFiltersForTileAndTables(
                      tileUuid,
                      Object.keys(explore.tables),
                      dashboardFilters,
                  )
                : undefined;

        const metricQueryWithDashboardFilters = dashboardFiltersForTile
            ? addDashboardFiltersToMetricQuery(
                  metricQuery,
                  dashboardFiltersForTile,
                  explore,
              )
            : metricQuery;

        return this.scheduleDownloadCsv(user, {
            userUuid: user.userUuid,
            projectUuid,
            exploreId: tableName,
            metricQuery: metricQueryWithDashboardFilters,
            onlyRaw,
            csvLimit,
            showTableNames,
            customLabels,
            chartName: name,
            fromSavedChart: true,
            hiddenFields,
            columnOrder: tableConfig.columnOrder,
            pivotConfig: getPivotConfig(chart),
        });
    }

    async scheduleDownloadCsv(
        user: SessionUser,
        csvOptions: DownloadMetricCsv,
    ) {
        const projectSummary = await this.projectModel.getSummary(
            csvOptions.projectUuid,
        );
        if (
            user.ability.cannot(
                'manage',
                subject('ExportCsv', {
                    organizationUuid: projectSummary.organizationUuid,
                    projectUuid: projectSummary.projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        // If the request comes from a saved chart, we allow using custom dimensions, as the metricQuery was not modified by the user
        if (
            !csvOptions.fromSavedChart &&
            csvOptions.metricQuery.customDimensions?.some(
                isCustomSqlDimension,
            ) &&
            user.ability.cannot(
                'manage',
                subject('CustomSql', {
                    organizationUuid: projectSummary.organizationUuid,
                    projectUuid: projectSummary.projectUuid,
                }),
            )
        ) {
            throw new CustomSqlQueryForbiddenError();
        }

        // If the user can't change the csv limit, default csvLimit to undefined
        // csvLimit undefined means that we will be using the limit from the metricQuery
        // csvLimit null means all rows
        const csvLimit = user.ability.cannot(
            'manage',
            subject('ChangeCsvResults', {
                organizationUuid: projectSummary.organizationUuid,
                projectUuid: projectSummary.projectUuid,
            }),
        )
            ? undefined
            : csvOptions.csvLimit;
        const payload: DownloadCsvPayload = {
            ...csvOptions,
            csvLimit,
            userUuid: user.userUuid,
            organizationUuid: projectSummary.organizationUuid,
            projectUuid: projectSummary.projectUuid,
        };
        const { jobId } = await this.schedulerClient.downloadCsvJob(payload);

        return { jobId };
    }

    async downloadCsv(
        jobId: string,
        {
            userUuid,
            projectUuid,
            exploreId,
            metricQuery,
            onlyRaw,
            csvLimit,
            showTableNames,
            customLabels,
            columnOrder,
            hiddenFields,
            chartName,
            fromSavedChart,
            pivotConfig,
        }: DownloadMetricCsv,
    ) {
        const user = await this.userModel.findSessionUserByUUID(userUuid);
        const projectSummary = await this.projectModel.getSummary(projectUuid);

        if (
            user.ability.cannot(
                'manage',
                subject('ExportCsv', {
                    organizationUuid: projectSummary.organizationUuid,
                    projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        if (
            !fromSavedChart &&
            metricQuery.customDimensions?.some(isCustomSqlDimension) &&
            user.ability.cannot(
                'manage',
                subject('CustomSql', {
                    organizationUuid: projectSummary.organizationUuid,
                    projectUuid,
                }),
            )
        ) {
            throw new CustomSqlQueryForbiddenError();
        }

        const baseAnalyticsProperties: DownloadCsv['properties'] = {
            jobId,
            userId: userUuid,
            organizationId: user.organizationUuid,
            projectId: projectUuid,
            fileType: SchedulerFormat.CSV,
            storage: this.s3Client.isEnabled() ? 's3' : 'local',
        };
        try {
            const numberColumns =
                metricQuery.dimensions.length +
                metricQuery.metrics.length +
                metricQuery.tableCalculations.length +
                (metricQuery.customDimensions || []).length;
            const analyticsProperties: DownloadCsv['properties'] = {
                ...baseAnalyticsProperties,
                tableId: exploreId,
                values: onlyRaw ? 'raw' : 'formatted',
                context: 'results',
                limit: parseAnalyticsLimit(csvLimit),

                numColumns: numberColumns,
            };
            this.analytics.track({
                event: 'download_results.started',
                userId: user.userUuid!,
                properties: analyticsProperties,
            });

            const queryTags: Omit<RunQueryTags, 'query_context'> = {
                project_uuid: projectUuid,
                user_uuid: user.userUuid,
                organization_uuid: user.organizationUuid,
                explore_name: exploreId,
            };

            const account = Account.fromSession(user);
            const { rows, fields } = await this.projectService.runMetricQuery({
                account,
                metricQuery,
                projectUuid,
                exploreName: exploreId,
                csvLimit,
                context: QueryExecutionContext.CSV,
                chartUuid: undefined,
                queryTags,
            });
            const numberRows = rows.length;
            const truncated = this.couldBeTruncated(rows);

            if (pivotConfig) {
                const downloadUrl =
                    await this.pivotTableService.downloadPivotTableCsv({
                        pivotConfig,
                        name: chartName,
                        projectUuid,
                        rows,
                        itemMap: fields,
                        metricQuery,
                        exploreId,
                        onlyRaw,
                        truncated,
                        customLabels: normalizeExportCustomLabels(
                            customLabels,
                            fields,
                            showTableNames,
                        ),
                        pivotDetails: null, // TODO: this is using old way of running queries + pivoting, therefore pivotDetails is not available
                    });

                this.analytics.track({
                    event: 'download_results.completed',
                    userId: user.userUuid,
                    properties: {
                        ...analyticsProperties,
                        numRows: numberRows,
                        numPivotDimensions: pivotConfig.pivotDimensions.length,
                    },
                });

                return { fileUrl: downloadUrl.path, truncated };
            }

            const fileId = await CsvService.writeRowsToFile(
                rows,
                onlyRaw,
                metricQuery,
                fields,
                showTableNames,
                chartName || exploreId, // fileName
                truncated,
                customLabels,
                columnOrder || [],
                hiddenFields,
            );

            let fileUrl;
            if (this.s3Client.isEnabled()) {
                const csvContent = await fsPromise.readFile(`/tmp/${fileId}`, {
                    encoding: 'utf-8',
                });
                fileUrl = await this.s3Client.uploadCsv(csvContent, fileId);

                await fsPromise.unlink(`/tmp/${fileId}`);
            } else {
                // Storing locally
                const filePath = `/tmp/${fileId}`;
                const downloadFileId = nanoid(); // Creates a new nanoid for the download file because the jobId is already exposed
                await this.downloadFileModel.createDownloadFile(
                    downloadFileId,
                    filePath,
                    DownloadFileType.CSV,
                );
                fileUrl = new URL(
                    `/api/v1/projects/${projectUuid}/csv/${downloadFileId}`,
                    this.lightdashConfig.siteUrl,
                ).href;
            }

            this.analytics.track({
                event: 'download_results.completed',
                userId: user.userUuid,
                properties: {
                    ...analyticsProperties,
                    numRows: numberRows,
                },
            });

            return { fileUrl, truncated };
        } catch (e) {
            this.analytics.track({
                event: 'download_results.error',
                userId: user.userUuid,
                properties: {
                    ...baseAnalyticsProperties,
                    error: `${e}`,
                },
            });

            throw e;
        }
    }

    /**
     * This method is used to schedule a CSV download for a dashboard.
     * Method in scheduler: `runScheduledExportCsvDashboard`
     */
    async scheduleExportCsvDashboard(
        user: SessionUser,
        dashboardUuid: string,
        dashboardFilters: DashboardFilters,
        dateZoomGranularity?: DateGranularity,
        selectedTabs?: string[] | null,
        tabFilters?: Record<string, DashboardFilters>,
        locale?: string,
    ) {
        const dashboard = await this.dashboardModel.getByIdOrSlug(
            dashboardUuid,
        );
        if (
            user.ability.cannot(
                'manage',
                subject('ExportCsv', {
                    organizationUuid: dashboard.organizationUuid,
                    projectUuid: dashboard.projectUuid,
                }),
            )
        ) {
            throw new ForbiddenError();
        }

        // 空数组与 null 同义：导出全部 Tab
        const normalizedSelectedTabs =
            selectedTabs && selectedTabs.length > 0 ? selectedTabs : null;
        const payload: ExportCsvDashboardPayload = {
            dashboardUuid,
            dashboardFilters,
            dateZoomGranularity,
            selectedTabs: normalizedSelectedTabs,
            tabFilters,
            locale,
            // TraceTaskBase
            organizationUuid: dashboard.organizationUuid,
            projectUuid: dashboard.projectUuid,
            userUuid: user.userUuid,
            schedulerUuid: undefined,
        };
        const { jobId } = await this.schedulerClient.scheduleTask(
            SCHEDULER_TASKS.EXPORT_CSV_DASHBOARD,
            payload,
        );

        return { jobId };
    }

    /**
     * This method is running on scheduler
     * Method triggered by `scheduleExportCsvDashboard`
     */
    async runScheduledExportCsvDashboard({
        dashboardUuid,
        dashboardFilters,
        dateZoomGranularity,
        selectedTabs,
        userUuid,
        organizationUuid,
        tabFilters,
        locale: payloadLocale,
    }: ExportCsvDashboardPayload) {
        if (!this.s3Client.isEnabled()) {
            throw new MissingConfigError('Cloud storage is not enabled');
        }
        const options: SchedulerCsvOptions = {
            formatted: true,
            limit: 'table',
            locale: payloadLocale,
        };
        const dashboard = await this.dashboardModel.getByIdOrSlug(
            dashboardUuid,
        );

        this.logger.info(`Exporting CSVs for dashboard ${dashboardUuid}`);
        const user = await this.userModel.findSessionUserAndOrgByUuid(
            userUuid,
            organizationUuid,
        );

        const analyticProperties: DownloadCsv['properties'] = {
            jobId: '', // not a job
            userId: user.userUuid,
            organizationId: user.organizationUuid,
            projectId: dashboard.projectUuid,
            fileType: SchedulerFormat.CSV,
            values: options.formatted ? 'formatted' : 'raw',
            limit: options.limit === 'table' ? 'results' : 'all',
            context: 'dashboard csv zip',
        };
        this.analytics.track({
            event: 'download_results.started',
            userId: user.userUuid,
            properties: {
                ...analyticProperties,
            },
        });

        const writeZipFile = async (files: AttachmentUrl[]) => {
            const zipName = `/tmp/${nanoid()}.zip`;
            const output = fs.createWriteStream(zipName);
            const archive = archiver('zip', {
                // 看板批量导出主要是 CSV 文本：6 与 9 体积接近，耗时差一倍以上
                zlib: { level: 6 },
            });
            const zipDone = new Promise<string>((resolve, reject) => {
                output.on('close', () => {
                    this.logger.info(
                        `Generated .zip file of ${archive.pointer()} bytes`,
                    );
                    resolve(zipName);
                });
                // 输出流错误也要 reject：只监听 archive 的 error 时，
                // 写盘失败会让这个 Promise 永远不 settle（任务挂到超时）
                output.on('error', reject);
                archive.on('error', reject);
            });
            // 先挂空 catch，避免迟到 rejection 变成 unhandled（Node 默认结束进程）
            void zipDone.catch(() => undefined);

            // 与一键导出同一套命名：多 Tab 时加 `<Tab名>__` 前缀并去重
            const entryNames = dedupeZipEntryNames(
                getCsvZipEntryNames(files),
                'csv',
            );
            files.forEach((file, index) => {
                archive.file(file.localPath, {
                    name: entryNames[index],
                });
            });
            archive.pipe(output);
            void archive.finalize(); // This finalize doesn't wait for the files to be written

            try {
                return await zipDone;
            } catch (error) {
                // 收口写流，避免继续往 /tmp 写半截文件
                archive.abort();
                output.destroy();
                throw error;
            }
        };

        const csvFiles = await this.getCsvsForDashboard({
            user,
            dashboardUuid,
            options,
            overrideDashboardFilters: dashboardFilters,
            dateZoomGranularity,
            selectedTabs:
                selectedTabs && selectedTabs.length > 0 ? selectedTabs : null,
            tabFilters,
        }).then((urls) => urls.filter((url) => url.path !== '#no-results'));

        this.analytics.track({
            event: 'download_results.completed',
            userId: user.userUuid,
            properties: {
                ...analyticProperties,
                numCharts: csvFiles.length,
            },
        });

        if (csvFiles.length === 0) {
            throw new UnexpectedServerError(NO_CHARTS_TO_EXPORT_MESSAGE);
        }

        // 只有一张图有数据（看板没有 Tab / 只选了 1 个 Tab）时直接给 csv，不套 zip
        if (csvFiles.length === 1) {
            const [singleFile] = csvFiles;
            this.logger.info(
                `Returning single CSV for dashboard ${dashboardUuid}: ${singleFile.path}`,
            );
            return singleFile.path;
        }

        this.logger.info(
            `Writing ${csvFiles.length} CSV files to zip file for dashboard ${dashboardUuid}`,
        );
        const zipFile = await writeZipFile(csvFiles);
        const zipFileName = `${sanitizeGenericFileName(
            dashboard.name,
        )}-${moment().format('YYYY-MM-DD-HH-mm-ss-SSSS')}.zip`;
        this.logger.info(
            `Uploading zip file to S3 for dashboard ${dashboardUuid}: ${zipFileName}`,
        );
        try {
            return await this.s3Client.uploadZip(
                fs.createReadStream(zipFile),
                zipFileName,
            );
        } finally {
            // The zip is only an upload staging file; leaving it in /tmp is what slowly
            // fills the pod's writable layer (there is no other cleanup path for it).
            await fsPromise.unlink(zipFile).catch((error) => {
                this.logger.warn(
                    `Could not delete temporary zip ${zipFile}: ${getErrorMessage(
                        error,
                    )}`,
                );
            });
        }
    }
}
