import {
    ContentType,
    ForbiddenError,
    ResourceViewItemType,
    type ResourceViewChartItem,
    type ResourceViewDashboardItem,
    type ResourceViewDataAppItem,
    type ResourceViewSpaceItem,
    type SessionUser,
} from '@lightdash/common';
import { LightdashAnalytics } from '../../analytics/LightdashAnalytics';
import { AppModel } from '../../models/AppModel';
import { DashboardModel } from '../../models/DashboardModel/DashboardModel';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { SavedChartModel } from '../../models/SavedChartModel';
import { SpaceModel } from '../../models/SpaceModel';
import { UserFavoritesModel } from '../../models/UserFavoritesModel';
import { FavoritesService } from './FavoritesService';

const PROJECT_UUID = 'project-uuid';
const ORGANIZATION_UUID = 'organization-uuid';

const PUBLIC_SPACE_UUID = 'public-space-uuid';
const PRIVATE_SPACE_UUID = 'private-space-uuid';

const spaces = [
    {
        uuid: PUBLIC_SPACE_UUID,
        projectUuid: PROJECT_UUID,
        organizationUuid: ORGANIZATION_UUID,
        isPrivate: false,
        name: 'Public space',
        pinnedListUuid: null,
        pinnedListOrder: null,
        parentSpaceUuid: null,
        path: 'public-space-uuid',
        slug: 'public-space-uuid',
        access: [],
        chartCount: 0,
        dashboardCount: 0,
    },
    {
        uuid: PRIVATE_SPACE_UUID,
        projectUuid: PROJECT_UUID,
        organizationUuid: ORGANIZATION_UUID,
        isPrivate: true,
        name: 'Private space',
        pinnedListUuid: null,
        pinnedListOrder: null,
        parentSpaceUuid: null,
        path: 'private-space-uuid',
        slug: 'private-space-uuid',
        access: [],
        chartCount: 0,
        dashboardCount: 0,
    },
];

const chartItem = (uuid: string): ResourceViewChartItem => ({
    type: ResourceViewItemType.CHART,
    data: {
        uuid,
        name: uuid,
        spaceUuid: PUBLIC_SPACE_UUID,
        slug: uuid,
        views: 0,
        firstViewedAt: null,
        pinnedListUuid: null,
        pinnedListOrder: null,
        updatedAt: new Date(),
    },
});

const dashboardItem = (uuid: string): ResourceViewDashboardItem => ({
    type: ResourceViewItemType.DASHBOARD,
    data: {
        uuid,
        name: uuid,
        spaceUuid: PUBLIC_SPACE_UUID,
        views: 0,
        firstViewedAt: null,
        pinnedListUuid: null,
        pinnedListOrder: null,
        updatedAt: new Date(),
    },
});

const appItem = (
    uuid: string,
    spaceUuid: string | null,
): ResourceViewDataAppItem => ({
    type: ResourceViewItemType.DATA_APP,
    data: {
        uuid,
        name: uuid,
        description: undefined,
        spaceUuid,
        createdByUserUuid: 'user-uuid',
        updatedAt: new Date(),
        updatedByUser: null,
        views: 0,
        firstViewedAt: null,
        latestVersionNumber: 1,
        latestVersionStatus: 'ready',
        latestReadyVersionNumber: 1,
        pinnedListUuid: null,
        pinnedListOrder: null,
    },
});

const makeUser = ({
    canViewProject = true,
}: {
    canViewProject?: boolean;
} = {}): SessionUser =>
    ({
        userUuid: 'user-uuid',
        organizationUuid: ORGANIZATION_UUID,
        ability: {
            can: (
                _action: string,
                subj?: {
                    __caslSubjectType__?: string;
                    isPrivate?: boolean;
                },
            ) => {
                if (subj?.__caslSubjectType__ === 'Space') {
                    return !subj.isPrivate;
                }
                return true;
            },
            cannot: jest.fn().mockReturnValue(!canViewProject),
        },
    } as unknown as SessionUser);

const makeService = (user: SessionUser) => {
    const analytics = {
        track: jest.fn(),
    } as unknown as LightdashAnalytics;
    const userFavoritesModel = {
        addFavorite: jest.fn().mockResolvedValue(undefined),
        removeFavorite: jest.fn().mockResolvedValue(undefined),
        isFavorite: jest.fn().mockResolvedValue(false),
        getFavoriteUuids: jest.fn().mockResolvedValue([]),
        getFavoriteCharts: jest.fn().mockResolvedValue([]),
        getFavoriteDashboards: jest.fn().mockResolvedValue([]),
        getFavoriteApps: jest.fn().mockResolvedValue([]),
    } as unknown as UserFavoritesModel;
    const projectModel = {
        getSummary: jest.fn().mockResolvedValue({
            projectUuid: PROJECT_UUID,
            organizationUuid: ORGANIZATION_UUID,
            name: 'Project',
        }),
    } as unknown as ProjectModel;
    const spaceModel = {
        find: jest.fn().mockResolvedValue(spaces),
        getUserSpacesAccess: jest.fn().mockResolvedValue({}),
    } as unknown as SpaceModel;
    const savedChartModel = {
        get: jest.fn(),
    } as unknown as SavedChartModel;
    const dashboardModel = {
        getByIdOrSlug: jest.fn(),
    } as unknown as DashboardModel;
    const appModel = {
        getApp: jest.fn(),
    } as unknown as AppModel;

    const service = new FavoritesService({
        analytics,
        userFavoritesModel,
        projectModel,
        spaceModel,
        savedChartModel,
        dashboardModel,
        appModel,
    });

    return {
        service,
        analytics,
        userFavoritesModel,
        projectModel,
        spaceModel,
        savedChartModel,
        dashboardModel,
        appModel,
        user,
    };
};

describe('FavoritesService', () => {
    describe('getFavorites', () => {
        it('returns only favorite items the user can access', async () => {
            const { service, user, userFavoritesModel } = makeService(
                makeUser(),
            );
            (
                userFavoritesModel.getFavoriteUuids as jest.Mock
            ).mockResolvedValue([
                {
                    contentType: ContentType.CHART,
                    contentUuid: 'public-chart-uuid',
                },
                {
                    contentType: ContentType.DASHBOARD,
                    contentUuid: 'public-dashboard-uuid',
                },
                {
                    contentType: ContentType.SPACE,
                    contentUuid: PUBLIC_SPACE_UUID,
                },
                {
                    contentType: ContentType.SPACE,
                    contentUuid: PRIVATE_SPACE_UUID,
                },
                {
                    contentType: ContentType.DATA_APP,
                    contentUuid: 'app-uuid',
                },
            ]);
            (
                userFavoritesModel.getFavoriteCharts as jest.Mock
            ).mockResolvedValue([chartItem('public-chart-uuid')]);
            (
                userFavoritesModel.getFavoriteDashboards as jest.Mock
            ).mockResolvedValue([dashboardItem('public-dashboard-uuid')]);
            (userFavoritesModel.getFavoriteApps as jest.Mock).mockResolvedValue(
                [
                    appItem('personal-app-uuid', null),
                    appItem('public-app-uuid', PUBLIC_SPACE_UUID),
                    appItem('hidden-app-uuid', PRIVATE_SPACE_UUID),
                ],
            );

            const items = await service.getFavorites(user, PROJECT_UUID);

            const itemUuids = items.map((item) => item.data.uuid);
            expect(itemUuids).toContain('public-chart-uuid');
            expect(itemUuids).toContain('public-dashboard-uuid');
            expect(itemUuids).toContain(PUBLIC_SPACE_UUID);
            expect(itemUuids).not.toContain(PRIVATE_SPACE_UUID);
            // Personal apps (no space) are visible to project viewers
            expect(itemUuids).toContain('personal-app-uuid');
            // Apps in an accessible space are visible
            expect(itemUuids).toContain('public-app-uuid');
            // Apps in a space the user cannot view are hidden
            expect(itemUuids).not.toContain('hidden-app-uuid');

            const spaceItem = items.find(
                (item) => item.type === ResourceViewItemType.SPACE,
            ) as ResourceViewSpaceItem;
            expect(spaceItem.data.uuid).toBe(PUBLIC_SPACE_UUID);
            expect(spaceItem.data.access).toEqual([]);
            expect(spaceItem.data.accessListLength).toBe(0);
            expect(spaceItem.data.chartCount).toBe(0);
            expect(spaceItem.data.dashboardCount).toBe(0);
        });

        it('returns an empty list when the user has no favorites', async () => {
            const { service, user } = makeService(makeUser());
            const items = await service.getFavorites(user, PROJECT_UUID);
            expect(items).toEqual([]);
        });

        it('throws ForbiddenError when the user cannot view the project', async () => {
            const { service, user } = makeService(
                makeUser({ canViewProject: false }),
            );
            await expect(
                service.getFavorites(user, PROJECT_UUID),
            ).rejects.toThrow(ForbiddenError);
        });
    });

    describe('toggleFavorite', () => {
        it('adds a favorite with the canonical chart uuid', async () => {
            const { service, user, userFavoritesModel, savedChartModel } =
                makeService(makeUser());
            (savedChartModel.get as jest.Mock).mockResolvedValue({
                uuid: 'chart-uuid',
                slug: 'chart-slug',
                projectUuid: PROJECT_UUID,
                spaceUuid: PUBLIC_SPACE_UUID,
                dashboardUuid: null,
            });

            const result = await service.toggleFavorite(
                user,
                PROJECT_UUID,
                ContentType.CHART,
                'chart-slug',
            );

            expect(result).toEqual({
                isFavorite: true,
                contentType: ContentType.CHART,
                contentUuid: 'chart-uuid',
            });
            expect(userFavoritesModel.addFavorite).toHaveBeenCalledWith(
                'user-uuid',
                PROJECT_UUID,
                ContentType.CHART,
                'chart-uuid',
            );
            expect(userFavoritesModel.removeFavorite).not.toHaveBeenCalled();
        });

        it('removes an existing favorite', async () => {
            const { service, user, userFavoritesModel, dashboardModel } =
                makeService(makeUser());
            (userFavoritesModel.isFavorite as jest.Mock).mockResolvedValue(
                true,
            );
            (dashboardModel.getByIdOrSlug as jest.Mock).mockResolvedValue({
                uuid: 'dashboard-uuid',
                projectUuid: PROJECT_UUID,
                spaceUuid: PUBLIC_SPACE_UUID,
            });

            const result = await service.toggleFavorite(
                user,
                PROJECT_UUID,
                ContentType.DASHBOARD,
                'dashboard-uuid',
            );

            expect(result).toEqual({
                isFavorite: false,
                contentType: ContentType.DASHBOARD,
                contentUuid: 'dashboard-uuid',
            });
            expect(userFavoritesModel.removeFavorite).toHaveBeenCalledWith(
                'user-uuid',
                ContentType.DASHBOARD,
                'dashboard-uuid',
            );
            expect(userFavoritesModel.addFavorite).not.toHaveBeenCalled();
        });

        it('adds a favorite space when the user can view it', async () => {
            const { service, user, userFavoritesModel } = makeService(
                makeUser(),
            );

            const result = await service.toggleFavorite(
                user,
                PROJECT_UUID,
                ContentType.SPACE,
                PUBLIC_SPACE_UUID,
            );

            expect(result).toEqual({
                isFavorite: true,
                contentType: ContentType.SPACE,
                contentUuid: PUBLIC_SPACE_UUID,
            });
            expect(userFavoritesModel.addFavorite).toHaveBeenCalledWith(
                'user-uuid',
                PROJECT_UUID,
                ContentType.SPACE,
                PUBLIC_SPACE_UUID,
            );
        });

        it('throws ForbiddenError for content in a space the user cannot view', async () => {
            const { service, user, userFavoritesModel } = makeService(
                makeUser(),
            );
            (userFavoritesModel.isFavorite as jest.Mock).mockClear();
            (userFavoritesModel.addFavorite as jest.Mock).mockClear();

            await expect(
                service.toggleFavorite(
                    user,
                    PROJECT_UUID,
                    ContentType.SPACE,
                    PRIVATE_SPACE_UUID,
                ),
            ).rejects.toThrow(ForbiddenError);
            expect(userFavoritesModel.addFavorite).not.toHaveBeenCalled();
        });

        it('throws ForbiddenError for a chart in a private space', async () => {
            const { service, user, userFavoritesModel, savedChartModel } =
                makeService(makeUser());
            // chart lives in the private space
            (savedChartModel.get as jest.Mock).mockResolvedValue({
                uuid: 'hidden-chart-uuid',
                slug: 'hidden-chart-slug',
                projectUuid: PROJECT_UUID,
                spaceUuid: PRIVATE_SPACE_UUID,
                dashboardUuid: null,
            });

            await expect(
                service.toggleFavorite(
                    user,
                    PROJECT_UUID,
                    ContentType.CHART,
                    'hidden-chart-slug',
                ),
            ).rejects.toThrow(ForbiddenError);
            expect(userFavoritesModel.addFavorite).not.toHaveBeenCalled();
        });

        it('adds a favorite personal data app', async () => {
            const { service, user, userFavoritesModel, appModel } = makeService(
                makeUser(),
            );
            (appModel.getApp as jest.Mock).mockResolvedValue({
                app_id: 'app-uuid',
                project_uuid: PROJECT_UUID,
                space_uuid: null,
                created_by_user_uuid: 'user-uuid',
            });

            const result = await service.toggleFavorite(
                user,
                PROJECT_UUID,
                ContentType.DATA_APP,
                'app-uuid',
            );

            expect(result).toEqual({
                isFavorite: true,
                contentType: ContentType.DATA_APP,
                contentUuid: 'app-uuid',
            });
            expect(userFavoritesModel.addFavorite).toHaveBeenCalledWith(
                'user-uuid',
                PROJECT_UUID,
                ContentType.DATA_APP,
                'app-uuid',
            );
        });

        it('throws ForbiddenError for a data app in a space the user cannot view', async () => {
            const { service, user, userFavoritesModel, appModel } = makeService(
                makeUser(),
            );
            (appModel.getApp as jest.Mock).mockResolvedValue({
                app_id: 'hidden-app-uuid',
                project_uuid: PROJECT_UUID,
                space_uuid: PRIVATE_SPACE_UUID,
                created_by_user_uuid: 'other-user-uuid',
            });

            await expect(
                service.toggleFavorite(
                    user,
                    PROJECT_UUID,
                    ContentType.DATA_APP,
                    'hidden-app-uuid',
                ),
            ).rejects.toThrow(ForbiddenError);
            expect(userFavoritesModel.addFavorite).not.toHaveBeenCalled();
        });
    });
});
