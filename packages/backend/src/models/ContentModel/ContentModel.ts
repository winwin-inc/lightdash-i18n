import {
    assertUnreachable,
    ContentType,
    DeletedContentFilters,
    DeletedContentItem,
    DeletedContentSummary,
    KnexPaginateArgs,
    KnexPaginatedData,
    NotFoundError,
    ParameterError,
    SummaryContent,
} from '@lightdash/common';
import { Knex } from 'knex';
import KnexPaginate from '../../database/pagination';
import { DashboardsTableName } from '../../database/entities/dashboards';
import { OrganizationTableName } from '../../database/entities/organizations';
import { ProjectTableName } from '../../database/entities/projects';
import {
    SavedChartsTableName,
} from '../../database/entities/savedCharts';
import { SavedSqlTableName } from '../../database/entities/savedSql';
import { SpaceTableName } from '../../database/entities/spaces';
import { UserTableName } from '../../database/entities/users';
import { dashboardContentConfiguration } from './ContentConfigurations/DashboardContentConfiguration';
import { dataAppContentConfiguration } from './ContentConfigurations/DataAppContentConfiguration';
import { dbtExploreChartContentConfiguration } from './ContentConfigurations/DbtExploreChartContentConfiguration';
import { spaceContentConfiguration } from './ContentConfigurations/SpaceContentConfiguration';
import { sqlChartContentConfiguration } from './ContentConfigurations/SqlChartContentConfiguration';

import {
    DeletedContentRow,
    ContentArgs,
    ContentFilters,
    SummaryContentRow,
} from './ContentModelTypes';

/**
 * Convert a recycle-bin row into the contract shape of @lightdash/common.
 */
const convertDeletedContentRow = (
    row: DeletedContentRow,
): DeletedContentSummary => {
    const base = {
        uuid: row.uuid,
        name: row.name,
        description: row.description,
        deletedAt: row.deleted_at,
        deletedBy: row.deleted_by_user_uuid
            ? {
                  userUuid: row.deleted_by_user_uuid,
                  firstName: row.deleted_by_user_first_name ?? '',
                  lastName: row.deleted_by_user_last_name ?? '',
              }
            : null,
        spaceUuid: row.space_uuid,
        spaceName: row.space_name,
        projectUuid: row.project_uuid,
        organizationUuid: row.organization_uuid,
    };

    switch (row.content_type) {
        case ContentType.CHART:
            return {
                ...base,
                contentType: ContentType.CHART,
                chartKind: row.chart_kind,
            };
        case ContentType.DASHBOARD:
            return {
                ...base,
                contentType: ContentType.DASHBOARD,
            };
        case ContentType.SPACE:
            return {
                ...base,
                contentType: ContentType.SPACE,
            };
        default:
            return assertUnreachable(
                row.content_type,
                'Unknown deleted content type',
            );
    }
};

/**
 * Tables that can hold a soft-deleted chart. Charts of source
 * `dbt_explore` live in `saved_queries`, SQL charts in `saved_sql`.
 */
type ChartTable = typeof SavedChartsTableName | typeof SavedSqlTableName;

/**
 Content model is responsible for fetching all content types in a single query, leveraging UNION ALL clauses.
 It uses content configurations to determine which queries to run and how to convert the results.
 The queries need to have the exact same columns! Any additional data needs to be inside the metadata jsonb column.

 If you want to add a new content type, you need to create a new content configuration and add it to the contentConfigurations array.
 */
export class ContentModel {
    private database: Knex;

    private contentConfigurations = [
        sqlChartContentConfiguration,
        dbtExploreChartContentConfiguration,
        dashboardContentConfiguration,
        dataAppContentConfiguration,
        spaceContentConfiguration,
    ];

    constructor(args: { database: Knex }) {
        this.database = args.database;
    }

    getDatabase() {
        return this.database;
    }

    async findSummaryContents(
        filters: ContentFilters,
        queryArgs: ContentArgs,
        paginateArgs?: KnexPaginateArgs,
    ): Promise<KnexPaginatedData<SummaryContent[]>> {
        const matchingConfigurations = this.contentConfigurations.filter(
            (config) => config.shouldQueryBeIncluded(filters),
        );

        if (matchingConfigurations.length === 0) {
            return {
                data: [],
            };
        }

        const unionQuery = this.database.select<SummaryContentRow[]>('*');

        matchingConfigurations.forEach((config) => {
            void unionQuery.unionAll(config.getSummaryQuery(this.database, filters));
        });

        // Wrap the UNION ALL in a subquery so the soft-delete filter applies
        // to the combined result (a WHERE on a UNION ALL builder would only
        // apply to the last branch). Soft-deleted content (recycle bin) must
        // not show up in the regular content listing; the recycle bin is read
        // through `findDeletedContents` instead.
        const query = this.database
            .select<SummaryContentRow[]>('*')
            .from(unionQuery.as('content'));

        if (!filters.deleted) {
            void query.whereNull('deleted_at');
        }

        if (queryArgs.sortBy) {
            void query.orderBy([
                {
                    column: 'content_type_rank',
                    order: 'ASC',
                },
                {
                    column: queryArgs.sortBy,
                    order: queryArgs.sortDirection ?? 'DESC',
                },
            ]);
        } else {
            void query.orderBy([
                {
                    column: 'content_type_rank',
                    order: 'ASC',
                },
                {
                    column: 'last_updated_at',
                    order: 'DESC',
                },
            ]);
        }

        const { pagination, data } = await KnexPaginate.paginate(
            query,
            paginateArgs,
        );

        return {
            pagination,
            data: data.map((result) => {
                const matchingConfig = matchingConfigurations.find((config) =>
                    config.shouldRowBeConverted(result),
                );

                if (!matchingConfig) {
                    throw new Error(
                        `No matching configuration found to convert content row with uuid ${result.uuid}`,
                    );
                }

                return matchingConfig.convertSummaryRow(result);
            }),
        };
    }

    /**
     * List the recycle bin of the given projects: all rows with a
     * `deleted_at` in `saved_queries`, `saved_sql`, `dashboards` and
     * `spaces`, combined with a UNION ALL (same approach as
     * `findSummaryContents`, but with dedicated lean selects so the
     * content configurations do not need to know about the recycle bin).
     *
     * Fork adaptation: data apps are not part of the recycle bin, and
     * charts embedded in a dashboard (no space) are not listed either.
     */
    async findDeletedContents(
        filters: DeletedContentFilters,
        paginateArgs: KnexPaginateArgs,
    ): Promise<KnexPaginatedData<DeletedContentSummary[]>> {
        const wantsContentType = (contentType: ContentType): boolean =>
            !filters.contentTypes || filters.contentTypes.includes(contentType);

        const queries: Knex.QueryBuilder[] = [];
        if (wantsContentType(ContentType.CHART)) {
            queries.push(this.getDeletedSavedQueriesQuery(filters));
            queries.push(this.getDeletedSavedSqlQuery(filters));
        }
        if (wantsContentType(ContentType.DASHBOARD)) {
            queries.push(this.getDeletedDashboardsQuery(filters));
        }
        if (wantsContentType(ContentType.SPACE)) {
            queries.push(this.getDeletedSpacesQuery(filters));
        }

        if (queries.length === 0) {
            return { data: [] };
        }

        const query = this.database.select<DeletedContentRow[]>('*');
        queries.forEach((subQuery) => {
            void query.unionAll(subQuery);
        });
        void query.orderBy([{ column: 'deleted_at', order: 'DESC' }]);

        const { pagination, data } = await KnexPaginate.paginate(
            query,
            paginateArgs,
        );

        return {
            pagination,
            data: data.map(convertDeletedContentRow),
        };
    }

    /**
     * The space a recycle-bin item belongs to. Spaces resolve to themselves;
     * charts and dashboards resolve to their owning space. Throws
     * `ParameterError` for charts that are embedded in a dashboard (they have
     * no space) - they are not supported by the recycle bin in this fork.
     */
    async getContentSpaceUuid(item: DeletedContentItem): Promise<string> {
        const trx = this.database;

        switch (item.contentType) {
            case ContentType.SPACE:
                return item.uuid;

            case ContentType.DASHBOARD: {
                const row = await trx(DashboardsTableName)
                    .innerJoin(
                        SpaceTableName,
                        `${SpaceTableName}.space_id`,
                        `${DashboardsTableName}.space_id`,
                    )
                    .where('dashboard_uuid', item.uuid)
                    .select(`${SpaceTableName}.space_uuid`)
                    .first();
                if (!row) {
                    throw new NotFoundError(
                        `Dashboard with uuid ${item.uuid} does not exist`,
                    );
                }
                return row.space_uuid;
            }

            case ContentType.CHART: {
                const chartTable = await ContentModel.resolveChartTable(
                    item.uuid,
                    trx,
                );
                const query =
                    chartTable === SavedChartsTableName
                        ? trx(SavedChartsTableName)
                              .innerJoin(
                                  SpaceTableName,
                                  `${SpaceTableName}.space_id`,
                                  `${SavedChartsTableName}.space_id`,
                              )
                              .where(
                                  'saved_query_uuid',
                                  item.uuid,
                              )
                              .whereNotNull(`${SavedChartsTableName}.space_id`)
                              .select(`${SpaceTableName}.space_uuid`)
                              .first()
                        : trx(SavedSqlTableName)
                              .where('saved_sql_uuid', item.uuid)
                              .whereNotNull(`${SavedSqlTableName}.space_uuid`)
                              .select(`${SavedSqlTableName}.space_uuid`)
                              .first();
                const row = await query;
                if (!row) {
                    // The chart exists (resolveChartTable found it), so it
                    // must live in a dashboard instead of a space.
                    throw new ParameterError(
                        `Chart with uuid ${item.uuid} is embedded in a dashboard and has no space; delete the dashboard instead`,
                    );
                }
                return row.space_uuid;
            }

            default:
                return assertUnreachable(
                    item,
                    'Unknown deleted content type',
                );
        }
    }

    /**
     * Soft-delete one recycle-bin item: stamp `deleted_at` and
     * `deleted_by_user_uuid` on the backing row. Only rows that are not
     * already deleted are updated, so double deletes are a no-op that
     * surfaces as a `NotFoundError`.
     */
    async softDeleteContent(
        item: DeletedContentItem,
        deletedByUserUuid: string,
        { trx = this.database }: { trx?: Knex } = {},
    ): Promise<void> {
        const now = new Date();

        switch (item.contentType) {
            case ContentType.CHART: {
                const chartTable = await ContentModel.resolveChartTable(
                    item.uuid,
                    trx,
                );
                if (chartTable === SavedChartsTableName) {
                    await ContentModel.softDeleteInTable(
                        trx(SavedChartsTableName),
                        'saved_query_uuid',
                        item.uuid,
                        { deleted_at: now, deleted_by_user_uuid: deletedByUserUuid },
                    );
                } else {
                    await ContentModel.softDeleteInTable(
                        trx(SavedSqlTableName),
                        'saved_sql_uuid',
                        item.uuid,
                        { deleted_at: now, deleted_by_user_uuid: deletedByUserUuid },
                    );
                }
                break;
            }

            case ContentType.DASHBOARD:
                await ContentModel.softDeleteInTable(
                    trx(DashboardsTableName),
                    'dashboard_uuid',
                    item.uuid,
                    { deleted_at: now, deleted_by_user_uuid: deletedByUserUuid },
                );
                break;

            case ContentType.SPACE:
                await ContentModel.softDeleteInTable(
                    trx(SpaceTableName),
                    'space_uuid',
                    item.uuid,
                    { deleted_at: now, deleted_by_user_uuid: deletedByUserUuid },
                );
                break;

            default:
                assertUnreachable(item, 'Unknown deleted content type');
        }
    }

    /**
     * Restore one recycle-bin item: clear `deleted_at` and
     * `deleted_by_user_uuid` on the backing row.
     */
    async restoreContent(
        item: DeletedContentItem,
        { trx = this.database }: { trx?: Knex } = {},
    ): Promise<void> {
        switch (item.contentType) {
            case ContentType.CHART: {
                const chartTable = await ContentModel.resolveChartTable(
                    item.uuid,
                    trx,
                );
                if (chartTable === SavedChartsTableName) {
                    await ContentModel.restoreInTable(
                        trx(SavedChartsTableName),
                        'saved_query_uuid',
                        item.uuid,
                    );
                } else {
                    await ContentModel.restoreInTable(
                        trx(SavedSqlTableName),
                        'saved_sql_uuid',
                        item.uuid,
                    );
                }
                break;
            }

            case ContentType.DASHBOARD:
                await ContentModel.restoreInTable(
                    trx(DashboardsTableName),
                    'dashboard_uuid',
                    item.uuid,
                );
                break;

            case ContentType.SPACE:
                await ContentModel.restoreInTable(
                    trx(SpaceTableName),
                    'space_uuid',
                    item.uuid,
                );
                break;

            default:
                assertUnreachable(item, 'Unknown deleted content type');
        }
    }

    /**
     * Permanently delete one recycle-bin item: physically remove the row.
     * Only rows that are soft-deleted can be removed, so the recycle bin
     * cannot be bypassed to hard-delete live content.
     */
    async permanentlyDeleteContent(
        item: DeletedContentItem,
        { trx = this.database }: { trx?: Knex } = {},
    ): Promise<void> {
        switch (item.contentType) {
            case ContentType.CHART: {
                const chartTable = await ContentModel.resolveChartTable(
                    item.uuid,
                    trx,
                );
                if (chartTable === SavedChartsTableName) {
                    await ContentModel.permanentlyDeleteInTable(
                        trx(SavedChartsTableName),
                        'saved_query_uuid',
                        item.uuid,
                    );
                } else {
                    await ContentModel.permanentlyDeleteInTable(
                        trx(SavedSqlTableName),
                        'saved_sql_uuid',
                        item.uuid,
                    );
                }
                break;
            }

            case ContentType.DASHBOARD:
                await ContentModel.permanentlyDeleteInTable(
                    trx(DashboardsTableName),
                    'dashboard_uuid',
                    item.uuid,
                );
                break;

            case ContentType.SPACE:
                await ContentModel.permanentlyDeleteInTable(
                    trx(SpaceTableName),
                    'space_uuid',
                    item.uuid,
                );
                break;

            default:
                assertUnreachable(item, 'Unknown deleted content type');
        }
    }

    private static async resolveChartTable(
        uuid: string,
        trx: Knex,
    ): Promise<ChartTable> {
        const savedQuery = await trx(SavedChartsTableName)
            .select('saved_query_uuid')
            .where('saved_query_uuid', uuid)
            .first();
        if (savedQuery) {
            return SavedChartsTableName;
        }
        const savedSql = await trx(SavedSqlTableName)
            .select('saved_sql_uuid')
            .where('saved_sql_uuid', uuid)
            .first();
        if (savedSql) {
            return SavedSqlTableName;
        }
        throw new NotFoundError(`Chart with uuid ${uuid} does not exist`);
    }

    private static async softDeleteInTable(
        query: Knex.QueryBuilder,
        uuidColumn: string,
        uuid: string,
        update: { deleted_at: Date; deleted_by_user_uuid: string },
    ): Promise<void> {
        const updated = await query
            .where(uuidColumn, uuid)
            .whereNull('deleted_at')
            .update(update);
        if (updated === 0) {
            throw new NotFoundError(
                `Content with uuid ${uuid} not found or already deleted`,
            );
        }
    }

    private static async restoreInTable(
        query: Knex.QueryBuilder,
        uuidColumn: string,
        uuid: string,
    ): Promise<void> {
        const updated = await query
            .where(uuidColumn, uuid)
            .whereNotNull('deleted_at')
            .update({ deleted_at: null, deleted_by_user_uuid: null });
        if (updated === 0) {
            throw new NotFoundError(
                `Content with uuid ${uuid} is not in the recycle bin`,
            );
        }
    }

    private static async permanentlyDeleteInTable(
        query: Knex.QueryBuilder,
        uuidColumn: string,
        uuid: string,
    ): Promise<void> {
        const deleted = await query
            .where(uuidColumn, uuid)
            .whereNotNull('deleted_at')
            .delete();
        if (deleted === 0) {
            throw new NotFoundError(
                `Content with uuid ${uuid} is not in the recycle bin`,
            );
        }
    }

    private static getDeletedContentFiltersBuilder(
        filters: DeletedContentFilters,
        projectColumn: string,
        nameColumn: string,
        deletedByUserUuidColumn: string,
    ): (builder: Knex.QueryBuilder) => Knex.QueryBuilder {
        return (builder) => {
            void builder.whereIn(projectColumn, filters.projectUuids);
            if (filters.search) {
                void builder.whereRaw(`LOWER(${nameColumn}) LIKE ?`, [
                    `%${filters.search.toLowerCase()}%`,
                ]);
            }
            if (filters.deletedByUserUuids) {
                void builder.whereIn(
                    deletedByUserUuidColumn,
                    filters.deletedByUserUuids,
                );
            }
            return builder;
        };
    }

    private getDeletedSavedQueriesQuery(
        filters: DeletedContentFilters,
    ): Knex.QueryBuilder {
        const applyFilters =
            ContentModel.getDeletedContentFiltersBuilder(
            filters,
            `${ProjectTableName}.project_uuid`,
            `${SavedChartsTableName}.name`,
            `${SavedChartsTableName}.deleted_by_user_uuid`,
        );
        return applyFilters(
            this.database
                .from(SavedChartsTableName)
                .innerJoin(
                    SpaceTableName,
                    `${SpaceTableName}.space_id`,
                    `${SavedChartsTableName}.space_id`,
                )
                .innerJoin(
                    ProjectTableName,
                    `${ProjectTableName}.project_id`,
                    `${SpaceTableName}.project_id`,
                )
                .innerJoin(
                    OrganizationTableName,
                    `${OrganizationTableName}.organization_id`,
                    `${ProjectTableName}.organization_id`,
                )
                .leftJoin(
                    `${UserTableName} as deleted_by_user`,
                    'deleted_by_user.user_uuid',
                    `${SavedChartsTableName}.deleted_by_user_uuid`,
                )
                .whereNotNull(`${SavedChartsTableName}.deleted_at`)
                // Charts embedded in a dashboard have no space and are not
                // part of the recycle bin in this fork
                .whereNotNull(`${SavedChartsTableName}.space_id`)
                .select<DeletedContentRow[]>([
                    this.database.raw(`'${ContentType.CHART}' as content_type`),
                    this.database.raw(
                        `${SavedChartsTableName}.saved_query_uuid::text as uuid`,
                    ),
                    `${SavedChartsTableName}.name`,
                    this.database.raw(
                        `${SavedChartsTableName}.description::text as description`,
                    ),
                    this.database.raw(
                        `${SpaceTableName}.space_uuid::text as space_uuid`,
                    ),
                    this.database.raw(`${SpaceTableName}.name as space_name`),
                    `${ProjectTableName}.project_uuid`,
                    `${OrganizationTableName}.organization_uuid`,
                    this.database.raw(
                        `${SavedChartsTableName}.last_version_chart_kind::text as chart_kind`,
                    ),
                    this.database.raw(
                        `${SavedChartsTableName}.deleted_at::timestamp as deleted_at`,
                    ),
                    `${SavedChartsTableName}.deleted_by_user_uuid as deleted_by_user_uuid`,
                    'deleted_by_user.first_name as deleted_by_user_first_name',
                    'deleted_by_user.last_name as deleted_by_user_last_name',
                ]),
        );
    }

    private getDeletedSavedSqlQuery(
        filters: DeletedContentFilters,
    ): Knex.QueryBuilder {
        const applyFilters =
            ContentModel.getDeletedContentFiltersBuilder(
            filters,
            `${ProjectTableName}.project_uuid`,
            `${SavedSqlTableName}.name`,
            `${SavedSqlTableName}.deleted_by_user_uuid`,
        );
        return applyFilters(
            this.database
                .from(SavedSqlTableName)
                .innerJoin(
                    ProjectTableName,
                    `${ProjectTableName}.project_uuid`,
                    `${SavedSqlTableName}.project_uuid`,
                )
                .innerJoin(
                    OrganizationTableName,
                    `${OrganizationTableName}.organization_id`,
                    `${ProjectTableName}.organization_id`,
                )
                .leftJoin(
                    SpaceTableName,
                    `${SpaceTableName}.space_uuid`,
                    `${SavedSqlTableName}.space_uuid`,
                )
                .leftJoin(
                    `${UserTableName} as deleted_by_user`,
                    'deleted_by_user.user_uuid',
                    `${SavedSqlTableName}.deleted_by_user_uuid`,
                )
                .whereNotNull(`${SavedSqlTableName}.deleted_at`)
                // SQL charts embedded in a dashboard have no space and are
                // not part of the recycle bin in this fork
                .whereNotNull(`${SavedSqlTableName}.space_uuid`)
                .select<DeletedContentRow[]>([
                    this.database.raw(`'${ContentType.CHART}' as content_type`),
                    this.database.raw(
                        `${SavedSqlTableName}.saved_sql_uuid::text as uuid`,
                    ),
                    `${SavedSqlTableName}.name`,
                    this.database.raw(
                        `${SavedSqlTableName}.description::text as description`,
                    ),
                    this.database.raw(
                        `${SavedSqlTableName}.space_uuid::text as space_uuid`,
                    ),
                    this.database.raw(`${SpaceTableName}.name as space_name`),
                    `${ProjectTableName}.project_uuid`,
                    `${OrganizationTableName}.organization_uuid`,
                    this.database.raw(
                        `${SavedSqlTableName}.last_version_chart_kind::text as chart_kind`,
                    ),
                    this.database.raw(
                        `${SavedSqlTableName}.deleted_at::timestamp as deleted_at`,
                    ),
                    `${SavedSqlTableName}.deleted_by_user_uuid as deleted_by_user_uuid`,
                    'deleted_by_user.first_name as deleted_by_user_first_name',
                    'deleted_by_user.last_name as deleted_by_user_last_name',
                ]),
        );
    }

    private getDeletedDashboardsQuery(
        filters: DeletedContentFilters,
    ): Knex.QueryBuilder {
        const applyFilters =
            ContentModel.getDeletedContentFiltersBuilder(
            filters,
            `${ProjectTableName}.project_uuid`,
            `${DashboardsTableName}.name`,
            `${DashboardsTableName}.deleted_by_user_uuid`,
        );
        return applyFilters(
            this.database
                .from(DashboardsTableName)
                .innerJoin(
                    SpaceTableName,
                    `${SpaceTableName}.space_id`,
                    `${DashboardsTableName}.space_id`,
                )
                .innerJoin(
                    ProjectTableName,
                    `${ProjectTableName}.project_id`,
                    `${SpaceTableName}.project_id`,
                )
                .innerJoin(
                    OrganizationTableName,
                    `${OrganizationTableName}.organization_id`,
                    `${ProjectTableName}.organization_id`,
                )
                .leftJoin(
                    `${UserTableName} as deleted_by_user`,
                    'deleted_by_user.user_uuid',
                    `${DashboardsTableName}.deleted_by_user_uuid`,
                )
                .whereNotNull(`${DashboardsTableName}.deleted_at`)
                .select<DeletedContentRow[]>([
                    this.database.raw(
                        `'${ContentType.DASHBOARD}' as content_type`,
                    ),
                    this.database.raw(
                        `${DashboardsTableName}.dashboard_uuid::text as uuid`,
                    ),
                    `${DashboardsTableName}.name`,
                    this.database.raw(
                        `${DashboardsTableName}.description::text as description`,
                    ),
                    this.database.raw(
                        `${SpaceTableName}.space_uuid::text as space_uuid`,
                    ),
                    this.database.raw(`${SpaceTableName}.name as space_name`),
                    `${ProjectTableName}.project_uuid`,
                    `${OrganizationTableName}.organization_uuid`,
                    this.database.raw(`null::text as chart_kind`),
                    this.database.raw(
                        `${DashboardsTableName}.deleted_at::timestamp as deleted_at`,
                    ),
                    `${DashboardsTableName}.deleted_by_user_uuid as deleted_by_user_uuid`,
                    'deleted_by_user.first_name as deleted_by_user_first_name',
                    'deleted_by_user.last_name as deleted_by_user_last_name',
                ]),
        );
    }

    private getDeletedSpacesQuery(
        filters: DeletedContentFilters,
    ): Knex.QueryBuilder {
        const applyFilters =
            ContentModel.getDeletedContentFiltersBuilder(
            filters,
            `${ProjectTableName}.project_uuid`,
            `${SpaceTableName}.name`,
            `${SpaceTableName}.deleted_by_user_uuid`,
        );
        return applyFilters(
            this.database
                .from(SpaceTableName)
                .innerJoin(
                    ProjectTableName,
                    `${ProjectTableName}.project_id`,
                    `${SpaceTableName}.project_id`,
                )
                .innerJoin(
                    OrganizationTableName,
                    `${OrganizationTableName}.organization_id`,
                    `${ProjectTableName}.organization_id`,
                )
                .leftJoin(
                    `${UserTableName} as deleted_by_user`,
                    'deleted_by_user.user_uuid',
                    `${SpaceTableName}.deleted_by_user_uuid`,
                )
                .whereNotNull(`${SpaceTableName}.deleted_at`)
                .select<DeletedContentRow[]>([
                    this.database.raw(`'${ContentType.SPACE}' as content_type`),
                    this.database.raw(
                        `${SpaceTableName}.space_uuid::text as uuid`,
                    ),
                    `${SpaceTableName}.name`,
                    this.database.raw(`null::text as description`),
                    this.database.raw(
                        `${SpaceTableName}.space_uuid::text as space_uuid`,
                    ),
                    this.database.raw(`${SpaceTableName}.name as space_name`),
                    `${ProjectTableName}.project_uuid`,
                    `${OrganizationTableName}.organization_uuid`,
                    this.database.raw(`null::text as chart_kind`),
                    this.database.raw(
                        `${SpaceTableName}.deleted_at::timestamp as deleted_at`,
                    ),
                    `${SpaceTableName}.deleted_by_user_uuid as deleted_by_user_uuid`,
                    'deleted_by_user.first_name as deleted_by_user_first_name',
                    'deleted_by_user.last_name as deleted_by_user_last_name',
                ]),
        );
    }
}
