import {
    AnyType,
    ContentType,
    ResourceViewChartItem,
    ResourceViewDashboardItem,
    ResourceViewDataAppItem,
    ResourceViewItemType,
} from '@lightdash/common';
import { type Knex } from 'knex';
import { AppsTableName, AppVersionsTableName } from '../database/entities/apps';
import {
    DashboardsTableName,
    DashboardVersionsTableName,
} from '../database/entities/dashboards';
import { PinnedAppTableName } from '../database/entities/pinnedList';
import { SavedChartsTableName } from '../database/entities/savedCharts';
import { SpaceTableName } from '../database/entities/spaces';
import {
    UserFavoritesTableName,
    type CreateDbUserFavorite,
} from '../database/entities/userFavorites';
import { UserTableName } from '../database/entities/users';

type UserFavoritesModelArguments = {
    database: Knex;
};

export class UserFavoritesModel {
    database: Knex;

    constructor(args: UserFavoritesModelArguments) {
        this.database = args.database;
    }

    async addFavorite(
        userUuid: string,
        projectUuid: string,
        contentType: ContentType,
        contentUuid: string,
    ): Promise<void> {
        const row: CreateDbUserFavorite = {
            user_uuid: userUuid,
            project_uuid: projectUuid,
            content_type: contentType,
            content_uuid: contentUuid,
        };
        await this.database(UserFavoritesTableName)
            .insert(row)
            .onConflict(['user_uuid', 'content_type', 'content_uuid'])
            .ignore();
    }

    async removeFavorite(
        userUuid: string,
        contentType: ContentType,
        contentUuid: string,
    ): Promise<void> {
        await this.database(UserFavoritesTableName)
            .where({
                user_uuid: userUuid,
                content_type: contentType,
                content_uuid: contentUuid,
            })
            .delete();
    }

    async isFavorite(
        userUuid: string,
        contentType: ContentType,
        contentUuid: string,
    ): Promise<boolean> {
        const row = await this.database(UserFavoritesTableName)
            .where({
                user_uuid: userUuid,
                content_type: contentType,
                content_uuid: contentUuid,
            })
            .first();
        return !!row;
    }

    async getFavoriteUuids(
        userUuid: string,
        projectUuid: string,
    ): Promise<{ contentType: ContentType; contentUuid: string }[]> {
        const rows = await this.database(UserFavoritesTableName)
            .where({
                user_uuid: userUuid,
                project_uuid: projectUuid,
            })
            .select('content_type', 'content_uuid');
        return rows.map((row) => ({
            contentType: row.content_type as ContentType,
            contentUuid: row.content_uuid,
        }));
    }

    async getFavoriteCharts(
        chartUuids: string[],
        allowedSpaceUuids: string[],
    ): Promise<ResourceViewChartItem[]> {
        if (chartUuids.length === 0 || allowedSpaceUuids.length === 0) {
            return [];
        }
        const rows = (await this.database(SavedChartsTableName)
            .innerJoin(
                SpaceTableName,
                `${SavedChartsTableName}.space_id`,
                `${SpaceTableName}.space_id`,
            )
            .leftJoin(
                UserTableName,
                `${SavedChartsTableName}.last_version_updated_by_user_uuid`,
                `${UserTableName}.user_uuid`,
            )
            .whereIn(`${SavedChartsTableName}.saved_query_uuid`, chartUuids)
            .whereIn(`${SpaceTableName}.space_uuid`, allowedSpaceUuids)
            .select({
                saved_chart_uuid: `${SavedChartsTableName}.saved_query_uuid`,
                name: `${SavedChartsTableName}.name`,
                description: `${SavedChartsTableName}.description`,
                space_uuid: `${SpaceTableName}.space_uuid`,
                updated_at: `${SavedChartsTableName}.last_version_updated_at`,
                views: `${SavedChartsTableName}.views_count`,
                first_viewed_at: `${SavedChartsTableName}.first_viewed_at`,
                chart_kind: `${SavedChartsTableName}.last_version_chart_kind`,
                slug: `${SavedChartsTableName}.slug`,
                updated_by_user_uuid: `${UserTableName}.user_uuid`,
                updated_by_user_first_name: `${UserTableName}.first_name`,
                updated_by_user_last_name: `${UserTableName}.last_name`,
            })) as Record<string, AnyType>[];

        const chartType: ResourceViewItemType.CHART =
            ResourceViewItemType.CHART;
        return rows.map((row) => ({
            type: chartType,
            data: {
                uuid: row.saved_chart_uuid,
                name: row.name,
                description: row.description,
                spaceUuid: row.space_uuid,
                updatedAt: row.updated_at,
                views: row.views,
                firstViewedAt: row.first_viewed_at,
                chartKind: row.chart_kind,
                pinnedListUuid: null,
                pinnedListOrder: null,
                updatedByUser: row.updated_by_user_uuid
                    ? {
                          userUuid: row.updated_by_user_uuid,
                          firstName: row.updated_by_user_first_name,
                          lastName: row.updated_by_user_last_name,
                      }
                    : undefined,
                slug: row.slug,
            },
        }));
    }

    async getFavoriteDashboards(
        dashboardUuids: string[],
        allowedSpaceUuids: string[],
    ): Promise<ResourceViewDashboardItem[]> {
        if (dashboardUuids.length === 0 || allowedSpaceUuids.length === 0) {
            return [];
        }
        const rows = (await this.database(DashboardsTableName)
            .innerJoin(
                SpaceTableName,
                `${DashboardsTableName}.space_id`,
                `${SpaceTableName}.space_id`,
            )
            .innerJoin(
                this.database(DashboardVersionsTableName)
                    .distinctOn('dashboard_id')
                    .orderBy('dashboard_id')
                    .orderBy('created_at', 'desc')
                    .select(
                        'dashboard_id',
                        'created_at as updated_at',
                        'updated_by_user_uuid',
                    )
                    .as('dv'),
                `${DashboardsTableName}.dashboard_id`,
                'dv.dashboard_id',
            )
            .leftJoin(
                UserTableName,
                'dv.updated_by_user_uuid',
                `${UserTableName}.user_uuid`,
            )
            .whereIn(`${DashboardsTableName}.dashboard_uuid`, dashboardUuids)
            .whereIn(`${SpaceTableName}.space_uuid`, allowedSpaceUuids)
            .select(
                `${SpaceTableName}.space_uuid`,
                `${DashboardsTableName}.dashboard_uuid`,
                `${UserTableName}.user_uuid as updated_by_user_uuid`,
            )
            .max({
                name: `${DashboardsTableName}.name`,
                views: `${DashboardsTableName}.views_count`,
                first_viewed_at: `${DashboardsTableName}.first_viewed_at`,
                description: `${DashboardsTableName}.description`,
                updated_at: 'dv.updated_at',
                updated_by_user_first_name: `${UserTableName}.first_name`,
                updated_by_user_last_name: `${UserTableName}.last_name`,
            })
            .groupBy(
                `${SpaceTableName}.space_uuid`,
                `${DashboardsTableName}.dashboard_uuid`,
                `${UserTableName}.user_uuid`,
            )) as Record<string, AnyType>[];

        const dashboardType: ResourceViewItemType.DASHBOARD =
            ResourceViewItemType.DASHBOARD;
        return rows.map((row) => ({
            type: dashboardType,
            data: {
                uuid: row.dashboard_uuid,
                spaceUuid: row.space_uuid,
                description: row.description,
                name: row.name,
                views: row.views,
                firstViewedAt: row.first_viewed_at,
                pinnedListUuid: null,
                pinnedListOrder: null,
                updatedAt: row.updated_at,
                updatedByUser: row.updated_by_user_uuid
                    ? {
                          userUuid: row.updated_by_user_uuid,
                          firstName: row.updated_by_user_first_name,
                          lastName: row.updated_by_user_last_name,
                      }
                    : undefined,
            },
        }));
    }

    /**
     * Returns the data apps of the project that the user favorited. Apps that
     * live in a space are filtered by the caller, since the visibility of an
     * app depends on the access the user has on the space holding it. Personal
     * apps (apps without a space) are returned too, the caller decides if the
     * user is allowed to see them.
     */
    async getFavoriteApps(
        projectUuid: string,
        appUuids: string[],
    ): Promise<ResourceViewDataAppItem[]> {
        if (appUuids.length === 0) {
            return [];
        }
        const latestVersions = this.database(AppVersionsTableName)
            .select('app_id')
            .max('version as version')
            .groupBy('app_id')
            .as('lv');

        const rows = (await this.database(AppsTableName)
            .innerJoin(latestVersions, 'lv.app_id', `${AppsTableName}.app_id`)
            .innerJoin(AppVersionsTableName, function latestVersionJoin() {
                this.on(
                    `${AppVersionsTableName}.app_id`,
                    '=',
                    `${AppsTableName}.app_id`,
                ).andOn(`${AppVersionsTableName}.version`, '=', 'lv.version');
            })
            .leftJoin(
                UserTableName,
                `${AppVersionsTableName}.created_by_user_uuid`,
                `${UserTableName}.user_uuid`,
            )
            .leftJoin(
                PinnedAppTableName,
                `${PinnedAppTableName}.app_uuid`,
                `${AppsTableName}.app_id`,
            )
            .whereIn(`${AppsTableName}.app_id`, appUuids)
            .where(`${AppsTableName}.project_uuid`, projectUuid)
            .whereNull(`${AppsTableName}.deleted_at`)
            .select({
                app_id: `${AppsTableName}.app_id`,
                name: `${AppsTableName}.name`,
                description: `${AppsTableName}.description`,
                space_uuid: `${AppsTableName}.space_uuid`,
                created_at: `${AppsTableName}.created_at`,
                created_by_user_uuid: `${AppsTableName}.created_by_user_uuid`,
                views: `${AppsTableName}.views_count`,
                latest_version_number: `${AppVersionsTableName}.version`,
                latest_version_status: `${AppVersionsTableName}.status`,
                latest_ready_version_number: this.database.raw(
                    `(select ready_version.version
                      from ${AppVersionsTableName} as ready_version
                      where ready_version.app_id = ${AppsTableName}.app_id
                        and ready_version.status = 'ready'
                      order by ready_version.version desc
                      limit 1)`,
                ),
                latest_version_created_at: `${AppVersionsTableName}.created_at`,
                updated_by_user_uuid: `${UserTableName}.user_uuid`,
                updated_by_user_first_name: `${UserTableName}.first_name`,
                updated_by_user_last_name: `${UserTableName}.last_name`,
                pinned_list_uuid: `${PinnedAppTableName}.pinned_list_uuid`,
                pinned_list_order: `${PinnedAppTableName}.order`,
            })) as Record<string, AnyType>[];

        const appType: ResourceViewItemType.DATA_APP =
            ResourceViewItemType.DATA_APP;
        return rows.map<ResourceViewDataAppItem>((row) => ({
            type: appType,
            data: {
                uuid: row.app_id,
                name: row.name,
                description: row.description ?? undefined,
                spaceUuid: row.space_uuid,
                createdByUserUuid: row.created_by_user_uuid ?? null,
                updatedAt: row.latest_version_created_at ?? row.created_at,
                updatedByUser: row.updated_by_user_uuid
                    ? {
                          userUuid: row.updated_by_user_uuid,
                          firstName: row.updated_by_user_first_name ?? '',
                          lastName: row.updated_by_user_last_name ?? '',
                      }
                    : null,
                views: row.views,
                firstViewedAt: null,
                latestVersionNumber: row.latest_version_number ?? null,
                latestVersionStatus: row.latest_version_status ?? null,
                latestReadyVersionNumber:
                    row.latest_ready_version_number ?? null,
                pinnedListUuid: row.pinned_list_uuid ?? null,
                pinnedListOrder: row.pinned_list_order ?? null,
            },
        }));
    }
}
