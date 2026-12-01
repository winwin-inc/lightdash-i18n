import {
    ChartType,
    defineUserAbility,
    OrganizationMemberRole,
    type SavedChartDAO,
    type SessionAccount,
} from '@lightdash/common';
import { analyticsMock } from '../../analytics/LightdashAnalytics.mock';
import { buildAccount } from '../../auth/account/account.mock';
import { AnalyticsModel } from '../../models/AnalyticsModel';
import type { CatalogModel } from '../../models/CatalogModel/CatalogModel';
import { DashboardModel } from '../../models/DashboardModel/DashboardModel';
import { PinnedListModel } from '../../models/PinnedListModel';
import type { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { SavedChartModel } from '../../models/SavedChartModel';
import { SchedulerModel } from '../../models/SchedulerModel';
import { SpaceModel } from '../../models/SpaceModel';
import { SchedulerClient } from '../../scheduler/SchedulerClient';
import { SlackClient } from '../../clients/Slack/SlackClient';
import { PermissionsService } from '../PermissionsService/PermissionsService';
import { SavedChartService } from './SavedChartService';

const savedChart = {
    uuid: 'chart_uuid',
    projectUuid: 'projectUuid',
    organizationUuid: 'organizationUuid',
    name: 'chart name',
    slug: 'chart-name',
    tableName: 'table_name',
    metricQuery: {
        exploreName: 'table_name',
        dimensions: [],
        metrics: [],
        filters: {},
        sorts: [],
        limit: 0,
        tableCalculations: [],
    },
    chartConfig: {
        type: ChartType.TABLE,
    },
    tableConfig: {
        columnOrder: [],
    },
    updatedAt: new Date(),
    spaceUuid: 'spaceUuid',
    pinnedListUuid: null,
    pinnedListOrder: null,
    color: null,
} as unknown as SavedChartDAO;

const space = {
    uuid: 'spaceUuid',
    name: 'space name',
    isPrivate: false,
};

const savedChartModel = {
    get: jest.fn(async () => savedChart),
};
const spaceModel = {
    getSpaceSummary: jest.fn(async () => space),
    getUserSpaceAccess: jest.fn(async () => []),
};
const analyticsModel = {
    addChartViewEvent: jest.fn(async () => null),
};

// `saved_chart.view` is tracked via `analytics.trackAccount`
jest.spyOn(analyticsMock, 'trackAccount');

describe('SavedChartService.get - saved_chart.view tracking', () => {
    const service = new SavedChartService({
        analytics: analyticsMock,
        projectModel: {} as ProjectModel,
        savedChartModel: savedChartModel as unknown as SavedChartModel,
        spaceModel: spaceModel as unknown as SpaceModel,
        analyticsModel: analyticsModel as unknown as AnalyticsModel,
        pinnedListModel: {} as PinnedListModel,
        schedulerModel: {} as SchedulerModel,
        schedulerClient: {} as SchedulerClient,
        slackClient: {} as SlackClient,
        dashboardModel: {} as DashboardModel,
        catalogModel: {} as CatalogModel,
        permissionsService: {} as PermissionsService,
        // no viewerContentScopeResolver: the client-use scope check is skipped
    });

    const account = buildAccount({ accountType: 'session' }) as SessionAccount;
    // Grant view on SavedChart so checkPermissions passes the CASL check
    // (built the same way production builds abilities from the user role)
    account.user.ability = defineUserAbility(
        {
            userUuid: account.user.userUuid,
            organizationUuid: 'organizationUuid',
            role: OrganizationMemberRole.DEVELOPER,
        },
        [],
    );

    afterEach(() => {
        jest.clearAllMocks();
    });

    test('should NOT track saved_chart.view by default (no options)', async () => {
        await service.get('chart_uuid', account);

        expect(analyticsMock.trackAccount).not.toHaveBeenCalled();
        // The UI "chart views" counter is a product feature and stays on
        expect(analyticsModel.addChartViewEvent).toHaveBeenCalledTimes(1);
    });

    test('should NOT track saved_chart.view when trackView is false', async () => {
        await service.get('chart_uuid', account, { trackView: false });

        expect(analyticsMock.trackAccount).not.toHaveBeenCalled();
        expect(analyticsModel.addChartViewEvent).toHaveBeenCalledTimes(1);
    });

    test('should NOT track saved_chart.view when only projectUuid is given', async () => {
        await service.get('chart_uuid', account, {
            projectUuid: 'projectUuid',
        });

        expect(analyticsMock.trackAccount).not.toHaveBeenCalled();
    });

    test('should track saved_chart.view when trackView is true', async () => {
        await service.get('chart_uuid', account, { trackView: true });

        expect(analyticsMock.trackAccount).toHaveBeenCalledTimes(1);
        // NOTE: trackAccount overrides properties.organizationId with the
        // account's organization uuid (centralized account properties)
        expect(analyticsMock.trackAccount).toHaveBeenCalledWith(
            account,
            expect.objectContaining({
                event: 'saved_chart.view',
                properties: expect.objectContaining({
                    savedChartId: 'chart_uuid',
                    projectId: 'projectUuid',
                    chartSlug: 'chart-name',
                    chartName: 'chart name',
                }),
            }),
        );
        expect(analyticsModel.addChartViewEvent).toHaveBeenCalledTimes(1);
    });
});
