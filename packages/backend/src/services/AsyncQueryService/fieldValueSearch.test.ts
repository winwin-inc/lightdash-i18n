import {
    type AndFilterGroup,
    FilterOperator,
    NotExistsError,
    ParameterError,
    QueryExecutionContext,
    QueryHistoryStatus,
} from '@lightdash/common';
import { analyticsMock } from '../../analytics/LightdashAnalytics.mock';
import type { S3CacheClient } from '../../clients/Aws/S3CacheClient';
import { S3Client } from '../../clients/Aws/S3Client';
import EmailClient from '../../clients/EmailClient/EmailClient';
import { type S3ResultsFileStorageClient } from '../../clients/ResultsFileStorageClients/S3ResultsFileStorageClient';
import { lightdashConfigMock } from '../../config/lightdashConfig.mock';
import type { AnalyticsModel } from '../../models/AnalyticsModel';
import type { CatalogModel } from '../../models/CatalogModel/CatalogModel';
import type { ContentModel } from '../../models/ContentModel/ContentModel';
import type { DashboardModel } from '../../models/DashboardModel/DashboardModel';
import type { DownloadFileModel } from '../../models/DownloadFileModel';
import type { EmailModel } from '../../models/EmailModel';
import { FeatureFlagModel } from '../../models/FeatureFlagModel/FeatureFlagModel';
import type { GroupsModel } from '../../models/GroupsModel';
import type { JobModel } from '../../models/JobModel/JobModel';
import type { OnboardingModel } from '../../models/OnboardingModel/OnboardingModel';
import type { OrganizationWarehouseCredentialsModel } from '../../models/OrganizationWarehouseCredentialsModel';
import type { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { ProjectParametersModel } from '../../models/ProjectParametersModel';
import type { QueryHistoryModel } from '../../models/QueryHistoryModel/QueryHistoryModel';
import type { SavedChartModel } from '../../models/SavedChartModel';
import type { SavedSqlModel } from '../../models/SavedSqlModel';
import type { SpaceModel } from '../../models/SpaceModel';
import type { SshKeyPairModel } from '../../models/SshKeyPairModel';
import type { TagsModel } from '../../models/TagsModel';
import type { UserAttributesModel } from '../../models/UserAttributesModel';
import type { UserModel } from '../../models/UserModel';
import type { UserWarehouseCredentialsModel } from '../../models/UserWarehouseCredentials/UserWarehouseCredentialsModel';
import type { WarehouseAvailableTablesModel } from '../../models/WarehouseAvailableTablesModel/WarehouseAvailableTablesModel';
import type { SchedulerClient } from '../../scheduler/SchedulerClient';
import type { EncryptionUtil } from '../../utils/EncryptionUtil/EncryptionUtil';
import { PermissionsService } from '../PermissionsService/PermissionsService';
import { PivotTableService } from '../PivotTableService/PivotTableService';
import {
    lightdashConfigWithNoSMTP,
    projectSummary,
    sessionAccount,
    validExplore,
} from '../ProjectService/ProjectService.mock';
import { AsyncQueryService } from './AsyncQueryService';

// The warehouses package loads native modules (databricks/lz4) that are not
// available in every environment; these tests never run a warehouse query.
jest.mock('@lightdash/warehouses', () => ({
    SshTunnel: jest.fn(),
    warehouseSqlBuilderFromType: jest.fn(),
}));

const projectModel = {
    getSummary: jest.fn(async () => projectSummary),
    findExploreByTableName: jest.fn(async () => validExplore),
};

const queryHistoryModel = {
    create: jest.fn(async () => ({ queryUuid: 'queryUuid' })),
    get: jest.fn(async () => undefined),
    update: jest.fn(),
    listByProjectUuid: jest.fn(async () => ({
        data: [],
        pagination: {
            page: 1,
            pageSize: 25,
            totalPageCount: 0,
            totalResults: 0,
        },
    })),
};

const getMockedAsyncQueryService = () =>
    new AsyncQueryService({
        lightdashConfig: lightdashConfigMock,
        analytics: analyticsMock,
        projectModel: projectModel as unknown as ProjectModel,
        onboardingModel: {} as OnboardingModel,
        savedChartModel: {} as SavedChartModel,
        jobModel: {} as JobModel,
        emailClient: new EmailClient({
            lightdashConfig: lightdashConfigWithNoSMTP,
        }),
        spaceModel: {} as SpaceModel,
        sshKeyPairModel: {} as SshKeyPairModel,
        userAttributesModel: {} as UserAttributesModel,
        s3CacheClient: {} as S3CacheClient,
        analyticsModel: {} as AnalyticsModel,
        dashboardModel: {} as DashboardModel,
        userWarehouseCredentialsModel: {} as UserWarehouseCredentialsModel,
        warehouseAvailableTablesModel: {} as WarehouseAvailableTablesModel,
        emailModel: {} as EmailModel,
        schedulerClient: {} as SchedulerClient,
        downloadFileModel: {} as DownloadFileModel,
        s3Client: {} as S3Client,
        groupsModel: {} as GroupsModel,
        tagsModel: {} as TagsModel,
        catalogModel: {} as CatalogModel,
        contentModel: {} as ContentModel,
        encryptionUtil: {} as EncryptionUtil,
        queryHistoryModel: queryHistoryModel as unknown as QueryHistoryModel,
        userModel: {} as UserModel,
        savedSqlModel: {} as SavedSqlModel,
        storageClient: {} as S3ResultsFileStorageClient,
        featureFlagModel: {} as FeatureFlagModel,
        projectParametersModel: {} as ProjectParametersModel,
        organizationWarehouseCredentialsModel:
            {} as OrganizationWarehouseCredentialsModel,
        pivotTableService: new PivotTableService({
            lightdashConfig: lightdashConfigMock,
            s3Client: {} as S3Client,
            downloadFileModel: {} as DownloadFileModel,
        }),
        permissionsService: {} as PermissionsService,
        projectOperationLogService: {
            record: jest.fn(async () => undefined),
        } as never,
        projectCompileLogModel: {} as never,
        dashboardService: {
            getAllowedDashboardUuidsForViewer: jest.fn(async () => undefined),
            getAllowedExploreNamesForViewer: jest.fn(async () => undefined),
            getViewerContentScope: jest.fn(async () => undefined),
            getVisibleDashboardCountBySpaceUuid: jest.fn(async () => new Map()),
        } as never,
    });

describe('AsyncQueryService.executeAsyncFieldValueSearch', () => {
    const service = getMockedAsyncQueryService();

    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('starts a metric query that searches the dimension and returns the query uuid', async () => {
        const executeAsyncMetricQuery = jest
            .spyOn(service, 'executeAsyncMetricQuery')
            .mockResolvedValue({
                queryUuid: 'field-values-query-uuid',
                cacheMetadata: { cacheHit: false },
                metricQuery: {} as never,
                fields: {},
                warnings: [],
                parameterReferences: [],
                usedParametersValues: {},
                resolvedTimezone: null,
            });

        const results = await service.executeAsyncFieldValueSearch({
            account: sessionAccount,
            projectUuid: projectSummary.projectUuid,
            context: QueryExecutionContext.FILTER_AUTOCOMPLETE,
            table: 'a',
            fieldId: 'a_dim1',
            search: 'foo',
            limit: 10,
            filters: null,
            forceRefresh: false,
        });

        expect(results).toEqual({
            queryUuid: 'field-values-query-uuid',
            valueFieldId: 'a_dim1',
            labelFieldId: null,
        });

        expect(executeAsyncMetricQuery).toHaveBeenCalledTimes(1);
        const args = executeAsyncMetricQuery.mock.calls[0][0];
        expect(args.context).toEqual(QueryExecutionContext.FILTER_AUTOCOMPLETE);
        expect(args.metricQuery.exploreName).toEqual(validExplore.name);
        expect(args.metricQuery.dimensions).toEqual(['a_dim1']);
        expect(args.metricQuery.metrics).toEqual([]);
        expect(args.metricQuery.limit).toEqual(10);
        expect(args.metricQuery.sorts).toEqual([
            { fieldId: 'a_dim1', descending: false },
        ]);
        const dimensionFilters = args.metricQuery.filters
            .dimensions as AndFilterGroup;
        expect(dimensionFilters.and).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    target: { fieldId: 'a_dim1' },
                    operator: FilterOperator.INCLUDE,
                    values: ['foo'],
                }),
                expect.objectContaining({
                    target: { fieldId: 'a_dim1' },
                    operator: FilterOperator.NOT_NULL,
                    values: [],
                }),
            ]),
        );
    });

    test('passes the caller filters through to the metric query', async () => {
        const executeAsyncMetricQuery = jest
            .spyOn(service, 'executeAsyncMetricQuery')
            .mockResolvedValue({
                queryUuid: 'field-values-query-uuid',
                cacheMetadata: { cacheHit: false },
                metricQuery: {} as never,
                fields: {},
                warnings: [],
                parameterReferences: [],
                usedParametersValues: {},
                resolvedTimezone: null,
            });

        await service.executeAsyncFieldValueSearch({
            account: sessionAccount,
            projectUuid: projectSummary.projectUuid,
            context: QueryExecutionContext.FILTER_AUTOCOMPLETE,
            table: 'a',
            fieldId: 'a_dim1',
            search: 'foo',
            limit: 10,
            filters: {
                and: [
                    {
                        id: 'filter-id',
                        target: { fieldId: 'a_dim1' },
                        operator: FilterOperator.EQUALS,
                        values: ['bar'],
                    },
                ],
            },
            forceRefresh: false,
        });

        const args = executeAsyncMetricQuery.mock.calls[0][0];
        const dimensionFilters = args.metricQuery.filters
            .dimensions as AndFilterGroup;
        expect(dimensionFilters.and).toHaveLength(3);
    });

    test('forceRefresh invalidates the cache of the underlying query', async () => {
        const executeAsyncMetricQuery = jest
            .spyOn(service, 'executeAsyncMetricQuery')
            .mockResolvedValue({
                queryUuid: 'field-values-query-uuid',
                cacheMetadata: { cacheHit: false },
                metricQuery: {} as never,
                fields: {},
                warnings: [],
                parameterReferences: [],
                usedParametersValues: {},
                resolvedTimezone: null,
            });

        await service.executeAsyncFieldValueSearch({
            account: sessionAccount,
            projectUuid: projectSummary.projectUuid,
            context: QueryExecutionContext.FILTER_AUTOCOMPLETE,
            table: 'a',
            fieldId: 'a_dim1',
            search: 'foo',
            limit: 10,
            filters: null,
            forceRefresh: true,
        });

        expect(executeAsyncMetricQuery.mock.calls[0][0].invalidateCache).toBe(
            true,
        );
    });

    test('rejects a limit that is not a positive integer', async () => {
        await expect(
            service.executeAsyncFieldValueSearch({
                account: sessionAccount,
                projectUuid: projectSummary.projectUuid,
                context: QueryExecutionContext.FILTER_AUTOCOMPLETE,
                table: 'a',
                fieldId: 'a_dim1',
                search: 'foo',
                limit: 0,
                filters: null,
                forceRefresh: false,
            }),
        ).rejects.toThrowError(ParameterError);
    });

    test('rejects filters that are not an "and" filter group', async () => {
        await expect(
            service.executeAsyncFieldValueSearch({
                account: sessionAccount,
                projectUuid: projectSummary.projectUuid,
                context: QueryExecutionContext.FILTER_AUTOCOMPLETE,
                table: 'a',
                fieldId: 'a_dim1',
                search: 'foo',
                limit: 10,
                filters: { or: [] },
                forceRefresh: false,
            }),
        ).rejects.toThrowError(ParameterError);
    });

    test('rejects a field that is not a dimension of the explore', async () => {
        await expect(
            service.executeAsyncFieldValueSearch({
                account: sessionAccount,
                projectUuid: projectSummary.projectUuid,
                context: QueryExecutionContext.FILTER_AUTOCOMPLETE,
                table: 'a',
                fieldId: 'a_unknown_dim',
                search: 'foo',
                limit: 10,
                filters: null,
                forceRefresh: false,
            }),
        ).rejects.toThrowError(NotExistsError);
    });
});

describe('AsyncQueryService.getQueryHistoryList', () => {
    const service = getMockedAsyncQueryService();

    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('scopes the list to the runs of the requesting account', async () => {
        await service.getQueryHistoryList({
            account: sessionAccount,
            projectUuid: projectSummary.projectUuid,
            filters: {
                statuses: null,
                contexts: null,
                triggeredBy: null,
                search: null,
                createdAfter: null,
                createdBefore: null,
            },
            paginateArgs: { page: 1, pageSize: 25 },
        });

        expect(queryHistoryModel.listByProjectUuid).toHaveBeenCalledWith({
            projectUuid: projectSummary.projectUuid,
            createdByUserUuid: sessionAccount.user.id,
            createdByAccountUuid: null,
            statuses: null,
            contexts: null,
            search: null,
            createdAfter: null,
            createdBefore: null,
            page: 1,
            pageSize: 25,
        });
    });

    test('widens the list to the runs of the requested user', async () => {
        await service.getQueryHistoryList({
            account: sessionAccount,
            projectUuid: projectSummary.projectUuid,
            filters: {
                statuses: [QueryHistoryStatus.ERROR],
                contexts: [QueryExecutionContext.EXPLORE],
                triggeredBy: 'other-user-uuid',
                search: 'orders',
                createdAfter: new Date('2024-01-01T00:00:00Z'),
                createdBefore: null,
            },
            paginateArgs: { page: 2, pageSize: 50 },
        });

        expect(queryHistoryModel.listByProjectUuid).toHaveBeenCalledWith({
            projectUuid: projectSummary.projectUuid,
            createdByUserUuid: 'other-user-uuid',
            createdByAccountUuid: null,
            statuses: [QueryHistoryStatus.ERROR],
            contexts: [QueryExecutionContext.EXPLORE],
            search: 'orders',
            createdAfter: new Date('2024-01-01T00:00:00Z'),
            createdBefore: null,
            page: 2,
            pageSize: 50,
        });
    });
});
