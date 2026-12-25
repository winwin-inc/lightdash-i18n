import {
    DashboardConfig,
    DashboardFilters,
    DashboardTileTypes,
    type DashboardParameters,
} from '@lightdash/common';
import { Knex } from 'knex';

export const DashboardsTableName = 'dashboards';
export const DashboardVersionsTableName = 'dashboard_versions';
export const DashboardViewsTableName = 'dashboard_views';
export const DashboardTilesTableName = 'dashboard_tiles';
export const DashboardTileTypesTableName = 'dashboard_tile_types';
export const DashboardTileChartTableName = 'dashboard_tile_charts';
export const DashboardTileSqlChartTableName = 'dashboard_tile_sql_charts';
export const DashboardTileMarkdownsTableName = 'dashboard_tile_markdowns';
export const DashboardTileLoomsTableName = 'dashboard_tile_looms';
export const DashboardTileDataAppsTableName = 'dashboard_tile_data_apps';
export const DashboardTabsTableName = 'dashboard_tabs';

export type DbDashboard = {
    dashboard_id: number;
    dashboard_uuid: string;
    name: string;
    description?: string;
    search_vector: string;
    space_id: number;
    created_at: Date;
    slug: string;
    views_count: number;
    first_viewed_at: Date | null;
    owner_user_uuid: string | null;
    // Soft delete (recycle bin). Nullable: a null `deleted_at` means the
    // dashboard is not deleted. Columns are added by the
    // 20260205192030_add_soft_delete_to_dashboards migration.
    deleted_at: Date | null;
    deleted_by_user_uuid: string | null;
};

type DbDashboardVersion = {
    dashboard_version_id: number;
    dashboard_id: number;
    created_at: Date;
    updated_by_user_uuid: string | undefined;
    config: DashboardConfig | undefined;
};

type DbDashboardView = {
    dashboard_view_uuid: string;
    dashboard_version_id: number;
    created_at: Date;
    name: string;
    filters: DashboardFilters;
    parameters: DashboardParameters | null;
};

type DbCreateDashboardTile = {
    dashboard_tile_uuid: string;
    dashboard_version_id: number;
    type: DashboardTileTypes;
    x_offset: number;
    y_offset: number;
    height: number;
    width: number;
    tab_uuid: string | undefined;
};

type DbDashboardTile = Required<DbCreateDashboardTile>;

type DbDashboardTileChart = {
    dashboard_version_id: number;
    dashboard_tile_uuid: string;
    saved_chart_id: number | null;
    hide_title?: boolean;
    title?: string;
};

export type DashboardTable = Knex.CompositeTableType<
    DbDashboard,
    Pick<DbDashboard, 'name' | 'description' | 'space_id' | 'slug'> &
        Partial<Pick<DbDashboard, 'owner_user_uuid'>>,
    Partial<
        Pick<
            DbDashboard,
            | 'name'
            | 'description'
            | 'views_count'
            | 'first_viewed_at'
            | 'space_id'
            | 'slug'
            | 'owner_user_uuid'
            | 'deleted_at'
            | 'deleted_by_user_uuid'
        >
    >
>;

export type DashboardVersionTable = Knex.CompositeTableType<
    DbDashboardVersion,
    Pick<DbDashboardVersion, 'dashboard_id' | 'updated_by_user_uuid' | 'config'>
>;

export type DashboardViewTable = Knex.CompositeTableType<
    DbDashboardView,
    Pick<
        DbDashboardView,
        'dashboard_version_id' | 'name' | 'filters' | 'parameters'
    >
>;

export type DashboardTileTable = Knex.CompositeTableType<
    DbDashboardTile,
    DbCreateDashboardTile
>;
export type DashboardTileChartTable =
    Knex.CompositeTableType<DbDashboardTileChart>;

type DbDashboardTileLooms = {
    dashboard_version_id: number;
    dashboard_tile_uuid: string;
    title: string;
    url: string;
    hide_title?: boolean;
};

export type DashboardTileLoomsTable =
    Knex.CompositeTableType<DbDashboardTileLooms>;

type DbDashboardTileMarkdowns = {
    dashboard_version_id: number;
    dashboard_tile_uuid: string;
    title: string;
    content: string;
};

export type DashboardTileMarkdownsTable =
    Knex.CompositeTableType<DbDashboardTileMarkdowns>;


type DbDashboardTileDataApps = {
    dashboard_version_id: number;
    dashboard_tile_uuid: string;
    app_uuid: string;
    title: string | null;
    hide_title: boolean | null;
};

export type DashboardTileDataAppsTable =
    Knex.CompositeTableType<DbDashboardTileDataApps>;

export type DbDashboardTabs = {
    name: string;
    uuid: string;
    dashboard_id: number;
    dashboard_version_id: number;
    filters: DashboardFilters;
    order: number;
    created_at: Date;
    updated_at: Date;
};

export type CreateDashboardTabs = Omit<
    DbDashboardTabs,
    'uuid' | 'created_at' | 'updated_at'
> & { uuid?: string };
export type UpdateDashboardTabs = Omit<DbDashboardTabs, 'uuid' | 'created_at'>;

export type DashboardTabsTable = Knex.CompositeTableType<
    DbDashboardTabs,
    CreateDashboardTabs,
    UpdateDashboardTabs
>;
