import { subject } from '@casl/ability';
import {
    assertUnreachable,
    ContentType,
    ForbiddenError,
    ResourceViewItemType,
    type FavoriteItems,
    type ResourceViewSpaceItem,
    type SessionUser,
    type ToggleFavoriteResponse,
} from '@lightdash/common';
import { LightdashAnalytics } from '../../analytics/LightdashAnalytics';
import { AppModel } from '../../models/AppModel';
import { DashboardModel } from '../../models/DashboardModel/DashboardModel';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { SavedChartModel } from '../../models/SavedChartModel';
import { SpaceModel } from '../../models/SpaceModel';
import { UserFavoritesModel } from '../../models/UserFavoritesModel';
import { BaseService } from '../BaseService';
import { hasViewAccessToSpace } from '../SpaceService/SpaceService';

type FavoritesServiceArguments = {
    analytics: LightdashAnalytics;
    userFavoritesModel: UserFavoritesModel;
    projectModel: ProjectModel;
    spaceModel: SpaceModel;
    savedChartModel: SavedChartModel;
    dashboardModel: DashboardModel;
    appModel: AppModel;
};

export class FavoritesService extends BaseService {
    private readonly analytics: LightdashAnalytics;

    private readonly userFavoritesModel: UserFavoritesModel;

    private readonly projectModel: ProjectModel;

    private readonly spaceModel: SpaceModel;

    private readonly savedChartModel: SavedChartModel;

    private readonly dashboardModel: DashboardModel;

    private readonly appModel: AppModel;

    constructor({
        analytics,
        userFavoritesModel,
        projectModel,
        spaceModel,
        savedChartModel,
        dashboardModel,
        appModel,
    }: FavoritesServiceArguments) {
        super();
        this.analytics = analytics;
        this.userFavoritesModel = userFavoritesModel;
        this.projectModel = projectModel;
        this.spaceModel = spaceModel;
        this.savedChartModel = savedChartModel;
        this.dashboardModel = dashboardModel;
        this.appModel = appModel;
    }

    async toggleFavorite(
        user: SessionUser,
        projectUuid: string,
        contentType: ContentType,
        contentUuid: string,
    ): Promise<ToggleFavoriteResponse> {
        await this.assertProjectViewAccess(user, projectUuid);

        // Resolve the canonical uuid from the entity, since callers may pass a
        // slug, and the content uuid column only accepts uuids.
        let resolvedContentUuid: string;
        switch (contentType) {
            case ContentType.SPACE:
                resolvedContentUuid = contentUuid;
                break;
            case ContentType.CHART: {
                const chart = await this.savedChartModel.get(contentUuid);
                resolvedContentUuid = chart.uuid;
                break;
            }
            case ContentType.DASHBOARD: {
                const dashboard = await this.dashboardModel.getByIdOrSlug(
                    contentUuid,
                    projectUuid,
                );
                resolvedContentUuid = dashboard.uuid;
                break;
            }
            case ContentType.DATA_APP: {
                const app = await this.appModel.getApp(
                    contentUuid,
                    projectUuid,
                );
                resolvedContentUuid = app.app_id;
                break;
            }
            default:
                return assertUnreachable(
                    contentType,
                    `Unknown content type: ${contentType}`,
                );
        }

        const canViewContent = await this.canViewContent(
            user,
            projectUuid,
            contentType,
            resolvedContentUuid,
        );
        if (!canViewContent) {
            throw new ForbiddenError();
        }

        const alreadyFavorited = await this.userFavoritesModel.isFavorite(
            user.userUuid,
            contentType,
            resolvedContentUuid,
        );

        if (alreadyFavorited) {
            await this.userFavoritesModel.removeFavorite(
                user.userUuid,
                contentType,
                resolvedContentUuid,
            );
        } else {
            await this.userFavoritesModel.addFavorite(
                user.userUuid,
                projectUuid,
                contentType,
                resolvedContentUuid,
            );
        }

        const isFavorite = !alreadyFavorited;

        this.analytics.track({
            event: 'favorite.toggled',
            userId: user.userUuid,
            properties: {
                projectId: projectUuid,
                organizationId: user.organizationUuid ?? '',
                contentType,
                isFavorite,
            },
        });

        return {
            isFavorite,
            contentType,
            contentUuid: resolvedContentUuid,
        };
    }

    async getFavorites(
        user: SessionUser,
        projectUuid: string,
    ): Promise<FavoriteItems> {
        await this.assertProjectViewAccess(user, projectUuid);

        const spaces = await this.spaceModel.find({ projectUuid });
        const allowedSpaceUuids = await this.getAllowedSpaceUuids(user, spaces);

        const favoriteRows = await this.userFavoritesModel.getFavoriteUuids(
            user.userUuid,
            projectUuid,
        );

        if (favoriteRows.length === 0) {
            return [];
        }

        const chartUuids = favoriteRows
            .filter((row) => row.contentType === ContentType.CHART)
            .map((row) => row.contentUuid);
        const dashboardUuids = favoriteRows
            .filter((row) => row.contentType === ContentType.DASHBOARD)
            .map((row) => row.contentUuid);
        const favoriteSpaceUuids = favoriteRows
            .filter((row) => row.contentType === ContentType.SPACE)
            .map((row) => row.contentUuid);
        const appUuids = favoriteRows
            .filter((row) => row.contentType === ContentType.DATA_APP)
            .map((row) => row.contentUuid);

        const [charts, dashboards, apps] = await Promise.all([
            this.userFavoritesModel.getFavoriteCharts(
                chartUuids,
                allowedSpaceUuids,
            ),
            this.userFavoritesModel.getFavoriteDashboards(
                dashboardUuids,
                allowedSpaceUuids,
            ),
            this.userFavoritesModel.getFavoriteApps(projectUuid, appUuids),
        ]);

        const favoriteSpaces = spaces
            .filter(
                (space) =>
                    favoriteSpaceUuids.includes(space.uuid) &&
                    allowedSpaceUuids.includes(space.uuid),
            )
            .map<ResourceViewSpaceItem>((space) => ({
                type: ResourceViewItemType.SPACE,
                data: {
                    uuid: space.uuid,
                    name: space.name,
                    isPrivate: space.isPrivate,
                    projectUuid: space.projectUuid,
                    organizationUuid: space.organizationUuid,
                    pinnedListUuid: space.pinnedListUuid,
                    pinnedListOrder: space.pinnedListOrder,
                    parentSpaceUuid: space.parentSpaceUuid,
                    path: space.path,
                    access: space.access,
                    accessListLength: space.access.length,
                    dashboardCount: space.dashboardCount,
                    chartCount: space.chartCount,
                },
            }));

        // Apps in a space follow the access of the space holding them. Personal
        // apps (apps without a space) are visible to anyone that can view the
        // project, the same way the app list of the project shows them.
        const visibleApps = apps.filter(
            (app) =>
                app.data.spaceUuid === null ||
                allowedSpaceUuids.includes(app.data.spaceUuid),
        );

        return [...favoriteSpaces, ...dashboards, ...charts, ...visibleApps];
    }

    private async assertProjectViewAccess(
        user: SessionUser,
        projectUuid: string,
    ): Promise<void> {
        const project = await this.projectModel.getSummary(projectUuid);
        if (user.ability.cannot('view', subject('Project', project))) {
            throw new ForbiddenError();
        }
    }

    /**
     * Returns the uuids of the spaces of the project the user is allowed to
     * view, based on the space access of the user.
     */
    private async getAllowedSpaceUuids(
        user: SessionUser,
        spaces: Awaited<ReturnType<SpaceModel['find']>>,
    ): Promise<string[]> {
        if (spaces.length === 0) {
            return [];
        }
        const spacesAccess = await this.spaceModel.getUserSpacesAccess(
            user.userUuid,
            spaces.map((space) => space.uuid),
        );
        return spaces
            .filter((space) =>
                hasViewAccessToSpace(
                    user,
                    space,
                    spacesAccess[space.uuid] ?? [],
                ),
            )
            .map((space) => space.uuid);
    }

    /**
     * Checks that the user is allowed to view the given content, based on the
     * access the user has on the space holding it.
     */
    private async canViewContent(
        user: SessionUser,
        projectUuid: string,
        contentType: ContentType,
        contentUuid: string,
    ): Promise<boolean> {
        const spaces = await this.spaceModel.find({ projectUuid });
        const allowedSpaceUuids = await this.getAllowedSpaceUuids(user, spaces);

        switch (contentType) {
            case ContentType.SPACE:
                return allowedSpaceUuids.includes(contentUuid);
            case ContentType.CHART: {
                const chart = await this.savedChartModel.get(contentUuid);
                if (chart.projectUuid !== projectUuid) {
                    return false;
                }
                if (chart.spaceUuid) {
                    return allowedSpaceUuids.includes(chart.spaceUuid);
                }
                // Charts saved inside a dashboard have no space of their own,
                // they inherit the access of the dashboard holding them.
                if (!chart.dashboardUuid) {
                    return false;
                }
                const dashboard = await this.dashboardModel.getByIdOrSlug(
                    chart.dashboardUuid,
                    projectUuid,
                );
                return allowedSpaceUuids.includes(dashboard.spaceUuid);
            }
            case ContentType.DASHBOARD: {
                const dashboard = await this.dashboardModel.getByIdOrSlug(
                    contentUuid,
                    projectUuid,
                );
                if (dashboard.projectUuid !== projectUuid) {
                    return false;
                }
                return allowedSpaceUuids.includes(dashboard.spaceUuid);
            }
            case ContentType.DATA_APP: {
                const app = await this.appModel.getApp(
                    contentUuid,
                    projectUuid,
                );
                if (app.project_uuid !== projectUuid) {
                    return false;
                }
                if (!app.space_uuid) {
                    // Personal apps are not held by a space, they are visible to
                    // everyone that can view the project.
                    return true;
                }
                return allowedSpaceUuids.includes(app.space_uuid);
            }
            default:
                return assertUnreachable(
                    contentType,
                    `Unknown content type: ${contentType}`,
                );
        }
    }
}
