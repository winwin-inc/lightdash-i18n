import { subject } from '@casl/ability';
import {
    ApiContentActionBody,
    ApiContentBulkActionBody,
    assertUnreachable,
    ChartSourceType,
    ContentActionDelete,
    ContentType,
    DeletedContentFilters,
    DeletedContentItem,
    DeletedContentSummary,
    ContentActionMove,
    ForbiddenError,
    isUserWithOrg,
    KnexPaginateArgs,
    KnexPaginatedData,
    NotExistsError,
    ParameterError,
    SessionUser,
    SummaryContent,
    type ViewerContentScope,
} from '@lightdash/common';
import { intersection } from 'lodash';
import { LightdashAnalytics } from '../../analytics/LightdashAnalytics';
import { ContentModel } from '../../models/ContentModel/ContentModel';
import {
    ContentArgs,
    ContentFilters,
} from '../../models/ContentModel/ContentModelTypes';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { SpaceModel } from '../../models/SpaceModel';
import { BaseService } from '../BaseService';
import { DashboardService } from '../DashboardService/DashboardService';
import { SavedChartService } from '../SavedChartsService/SavedChartService';
import { SavedSqlService } from '../SavedSqlService/SavedSqlService';
import {
    hasViewAccessToSpace,
    SpaceService,
} from '../SpaceService/SpaceService';

type ContentServiceArguments = {
    analytics: LightdashAnalytics;
    projectModel: ProjectModel;
    contentModel: ContentModel;
    spaceModel: SpaceModel;
    spaceService: SpaceService;
    dashboardService: DashboardService;
    savedChartService: SavedChartService;
    savedSqlService: SavedSqlService;
};

/**
 * Fork addition: result of the bulk soft-delete endpoint. Upstream 2.57 has
 * `ContentBulkDeleteResults` in @lightdash/common, but the common package is
 * frozen in this fork round, so the shape is declared here.
 */
export type ContentBulkSoftDeleteSkippedItem = {
    uuid: string;
    contentType: ContentType;
    reason: string;
};

export type ContentBulkSoftDeleteResults = {
    deletedCount: number;
    skipped: ContentBulkSoftDeleteSkippedItem[];
};

export class ContentService extends BaseService {
    analytics: LightdashAnalytics;

    projectModel: ProjectModel;

    contentModel: ContentModel;

    spaceModel: SpaceModel;

    spaceService: SpaceService;

    dashboardService: DashboardService;

    savedChartService: SavedChartService;

    savedSqlService: SavedSqlService;

    constructor(args: ContentServiceArguments) {
        super();
        this.analytics = args.analytics;
        this.projectModel = args.projectModel;
        this.contentModel = args.contentModel;

        this.spaceModel = args.spaceModel;

        this.spaceService = args.spaceService;
        this.dashboardService = args.dashboardService;
        this.savedChartService = args.savedChartService;
        this.savedSqlService = args.savedSqlService;
    }

    async find(
        user: SessionUser,
        filters: ContentFilters,
        queryArgs: ContentArgs,
        paginateArgs: KnexPaginateArgs,
    ): Promise<KnexPaginatedData<SummaryContent[]>> {
        const { organizationUuid } = user;
        if (organizationUuid === undefined) {
            throw new NotExistsError('Organization not found');
        }
        const projectUuids = (
            await this.projectModel.getAllByOrganizationUuid(organizationUuid)
        )
            .filter((project) =>
                user.ability.can(
                    'view',
                    subject('Project', {
                        organizationUuid,
                        projectUuid: project.projectUuid,
                    }),
                ),
            )
            .map((p) => p.projectUuid);
        const allowedProjectUuids = filters.projectUuids
            ? intersection(filters.projectUuids, projectUuids)
            : projectUuids; // todo: move this filter to project model query

        const spaces = await this.spaceModel.find({
            projectUuids: allowedProjectUuids,
            spaceUuids: filters.spaceUuids,
        });
        const spacesAccess = await this.spaceModel.getUserSpacesAccess(
            user.userUuid,
            spaces.map((p) => p.uuid),
        );
        const visibleSpaces = spaces.filter((space) =>
            hasViewAccessToSpace(user, space, spacesAccess[space.uuid] ?? []),
        );

        // Client-use projects: the dashboard allow-list is the only source of
        // truth. Spaces, saved charts and explores are derived from it, so a
        // customer can only reach the content of the dashboards they are
        // allowed to open.
        const contentScopes = new Map<string, ViewerContentScope>();
        await Promise.all(
            allowedProjectUuids.map(async (projectUuid) => {
                const scope = await this.dashboardService.getViewerContentScope(
                    user,
                    projectUuid,
                );
                if (scope !== undefined) {
                    contentScopes.set(projectUuid, scope);
                }
            }),
        );

        // The `spaceUuids` filter is shared by the space, dashboard and chart
        // queries, so it must only contain the spaces the user has access to.
        // The client-use scope is applied to the content items themselves
        // (see below): narrowing this list would also drop allow-listed
        // dashboards and their charts from the results.
        const allowedSpaceUuids = visibleSpaces.map((space) => space.uuid);

        const shouldApplyDashboardAllowList =
            !filters.contentTypes ||
            filters.contentTypes.includes(ContentType.DASHBOARD) ||
            filters.contentTypes.includes(ContentType.SPACE);

        const allowedDashboardUuidsMap = new Map<string, Set<string>>();
        if (shouldApplyDashboardAllowList) {
            const allowedDashboardEntries = await Promise.all(
                allowedProjectUuids.map(async (projectUuid) => {
                    const allowedUuids =
                        await this.dashboardService.getAllowedDashboardUuidsForViewer(
                            user,
                            projectUuid,
                        );
                    if (allowedUuids !== undefined) {
                        return { projectUuid, allowedUuids };
                    }
                    return undefined;
                }),
            );
            allowedDashboardEntries.forEach((entry) => {
                if (entry) {
                    allowedDashboardUuidsMap.set(
                        entry.projectUuid,
                        entry.allowedUuids,
                    );
                }
            });
        }

        // undefined allow-list: keep DB pagination. Set (including empty):
        // load the full match set, filter, then slice so totalResults is
        // the post-filter count. Only when the viewer allow-list applies.
        const shouldFilterInMemory =
            (allowedDashboardUuidsMap.size > 0 || contentScopes.size > 0) &&
            (isUserWithOrg(user) || contentScopes.size > 0);

        const result = await this.contentModel.findSummaryContents(
            {
                ...filters,
                projectUuids: allowedProjectUuids,
                spaceUuids: allowedSpaceUuids,
                space: {
                    rootSpaces:
                        !filters.spaceUuids || filters.spaceUuids.length === 0,
                },
            },
            queryArgs,
            shouldFilterInMemory ? undefined : paginateArgs,
        );

        if (!shouldFilterInMemory) {
            return result;
        }

        const filtered = result.data.filter((content) => {
            if (content.contentType === ContentType.SPACE) {
                // Client-use: only the spaces that hold an allow-listed
                // dashboard are visible
                const scope = contentScopes.get(content.project.uuid);
                if (scope === undefined) {
                    return true;
                }
                return scope.spaceUuids.includes(content.uuid);
            }

            if (content.contentType === ContentType.CHART) {
                // Client-use: only the charts mounted on an allow-listed
                // dashboard are visible
                const scope = contentScopes.get(content.project.uuid);
                if (scope === undefined) {
                    return true;
                }
                return scope.chartUuids.includes(content.uuid);
            }

            if (content.contentType !== ContentType.DASHBOARD) {
                return true;
            }

            const allowedUuids = allowedDashboardUuidsMap.get(
                content.project.uuid,
            );
            if (allowedUuids === undefined) {
                return true;
            }

            return allowedUuids.has(content.uuid);
        });

        // Recount SPACE dashboardCount from the same allow-list; count may be 0.
        const spaceUuidsByProject = new Map<string, string[]>();
        filtered.forEach((content) => {
            if (content.contentType !== ContentType.SPACE) {
                return;
            }
            const projectUuid = content.project.uuid;
            const spaceUuids = spaceUuidsByProject.get(projectUuid) ?? [];
            spaceUuids.push(content.uuid);
            spaceUuidsByProject.set(projectUuid, spaceUuids);
        });

        const spaceCountsByUuid = new Map<string, number>();
        const spaceChartCountsByUuid = new Map<string, number>();
        await Promise.all(
            [...spaceUuidsByProject.entries()].map(
                async ([projectUuid, spaceUuids]) => {
                    const allowedUuids =
                        allowedDashboardUuidsMap.get(projectUuid);
                    if (allowedUuids !== undefined) {
                        const counts =
                            await this.dashboardService.getVisibleDashboardCountBySpaceUuid(
                                spaceUuids,
                                allowedUuids,
                            );
                        counts.forEach((count, spaceUuid) => {
                            spaceCountsByUuid.set(spaceUuid, count);
                        });
                    }

                    // Recount chartCount from the same scope, so hidden charts
                    // are not leaked through the space counters
                    const scope = contentScopes.get(projectUuid);
                    if (scope !== undefined) {
                        const chartCounts =
                            await this.spaceModel.getVisibleChartCountsBySpaceUuids(
                                spaceUuids,
                                scope.chartUuids,
                            );
                        chartCounts.forEach((count, spaceUuid) => {
                            spaceChartCountsByUuid.set(spaceUuid, count);
                        });
                    }
                },
            ),
        );

        const recounted = filtered.map((content) => {
            if (content.contentType !== ContentType.SPACE) {
                return content;
            }
            const hasDashboardCount = spaceCountsByUuid.has(content.uuid);
            const hasChartCount = spaceChartCountsByUuid.has(content.uuid);
            if (!hasDashboardCount && !hasChartCount) {
                return content;
            }
            return {
                ...content,
                dashboardCount: spaceCountsByUuid.get(content.uuid) ?? 0,
                chartCount: spaceChartCountsByUuid.get(content.uuid) ?? 0,
            };
        });

        const { page, pageSize } = paginateArgs;
        const totalResults = recounted.length;
        const start = (page - 1) * pageSize;

        return {
            data: recounted.slice(start, start + pageSize),
            pagination: {
                page,
                pageSize,
                totalResults,
                totalPageCount: Math.ceil(totalResults / pageSize),
            },
        };
    }

    async bulkMove(
        user: SessionUser,
        projectUuid: string,
        content: ApiContentBulkActionBody<ContentActionMove>['content'],
        targetSpaceUuid: string | null,
    ) {
        if (user.organizationUuid === undefined) {
            throw new NotExistsError('Organization not found');
        }

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );
        if (
            user.ability.cannot(
                'view',
                subject('Project', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const database = this.contentModel.getDatabase();

        await database.transaction(async (tx) => {
            const updates = content.map((c) => {
                const moveToSpaceArgs = {
                    projectUuid,
                    itemUuid: c.uuid,
                    targetSpaceUuid,
                };

                const moveToSpaceOptions = {
                    tx,
                    checkForAccess: true,
                    trackEvent: false,
                };

                switch (c.contentType) {
                    case ContentType.CHART:
                        switch (c.source) {
                            case ChartSourceType.DBT_EXPLORE:
                                return this.savedChartService.moveToSpace(
                                    user,
                                    moveToSpaceArgs,
                                    moveToSpaceOptions,
                                );
                            case ChartSourceType.SQL:
                                return this.savedSqlService.moveToSpace(
                                    user,
                                    moveToSpaceArgs,
                                    moveToSpaceOptions,
                                );
                            default:
                                return assertUnreachable(
                                    c.source,
                                    `Unknown chart source in bulk move: ${c.source}`,
                                );
                        }

                    case ContentType.DASHBOARD:
                        return this.dashboardService.moveToSpace(
                            user,
                            moveToSpaceArgs,
                            moveToSpaceOptions,
                        );
                    case ContentType.SPACE:
                        return this.spaceService.moveToSpace(
                            user,
                            moveToSpaceArgs,
                            moveToSpaceOptions,
                        );
                    case ContentType.DATA_APP:
                        // STUB: wire AppGenerateService.moveToSpace when EE DI is complete
                        throw new NotExistsError(
                            'Moving data apps is not available in this build',
                        );
                    default:
                        return assertUnreachable(c, 'Unknown content type');
                }
            });

            await Promise.all(updates);
        });

        this.analytics.track({
            event: 'content.bulk_move',
            userId: user.userUuid,
            properties: {
                projectId: projectUuid,
                targetSpaceId: targetSpaceUuid,
                contentCount: content.length,
            },
        });
    }

    async move(
        user: SessionUser,
        projectUuid: string,
        item: ApiContentActionBody<ContentActionMove>['item'],
        targetSpaceUuid: string | null,
    ) {
        if (user.organizationUuid === undefined) {
            throw new NotExistsError('Organization not found');
        }

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );
        if (
            user.ability.cannot(
                'view',
                subject('Project', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const moveToSpaceArgs = {
            projectUuid,
            itemUuid: item.uuid,
            targetSpaceUuid,
        };

        const moveToSpaceOptions = {
            checkForAccess: true,
            trackEvent: true,
        };

        switch (item.contentType) {
            case ContentType.CHART:
                switch (item.source) {
                    case ChartSourceType.DBT_EXPLORE:
                        return this.savedChartService.moveToSpace(
                            user,
                            moveToSpaceArgs,
                            moveToSpaceOptions,
                        );
                    case ChartSourceType.SQL:
                        return this.savedSqlService.moveToSpace(
                            user,
                            moveToSpaceArgs,
                            moveToSpaceOptions,
                        );
                    default:
                        return assertUnreachable(
                            item.source,
                            `Unknown chart source in bulk move: ${item.source}`,
                        );
                }

            case ContentType.DASHBOARD:
                return this.dashboardService.moveToSpace(
                    user,
                    moveToSpaceArgs,
                    moveToSpaceOptions,
                );
            case ContentType.SPACE:
                return this.spaceService.moveToSpace(
                    user,
                    moveToSpaceArgs,
                    moveToSpaceOptions,
                );
            case ContentType.DATA_APP:
                // STUB: wire AppGenerateService.moveToSpace when EE DI is complete
                throw new NotExistsError(
                    'Moving data apps is not available in this build',
                );
            default:
                return assertUnreachable(item, 'Unknown content type');
        }
    }

    /**
     * Recycle-bin access gate: the caller must be able to view the project
     * and have view access to the space that holds the content (same space
     * visibility口径 as `find`: `spaceModel.getUserSpacesAccess` +
     * `hasViewAccessToSpace`).
     */
    private async assertRecycleBinAccess(
        user: SessionUser,
        projectUuid: string,
        spaceUuid: string,
    ): Promise<void> {
        if (user.organizationUuid === undefined) {
            throw new NotExistsError('Organization not found');
        }

        const { organizationUuid } = await this.projectModel.getSummary(
            projectUuid,
        );
        if (
            user.ability.cannot(
                'view',
                subject('Project', { organizationUuid, projectUuid }),
            )
        ) {
            throw new ForbiddenError();
        }

        const space = await this.spaceModel.getSpaceSummary(spaceUuid);
        const spacesAccess = await this.spaceModel.getUserSpacesAccess(
            user.userUuid,
            [spaceUuid],
        );
        if (
            !hasViewAccessToSpace(user, space, spacesAccess[spaceUuid] ?? [])
        ) {
            throw new ForbiddenError();
        }
    }

    /**
     * Narrow a content action item into a recycle-bin item. Data apps are
     * rejected (not supported by the recycle bin in this fork).
     */
    private static toRecycleBinItem(
        item: ApiContentActionBody<ContentActionDelete>['item'],
    ): DeletedContentItem {
        switch (item.contentType) {
            case ContentType.CHART:
                return { uuid: item.uuid, contentType: ContentType.CHART };
            case ContentType.DASHBOARD:
                return { uuid: item.uuid, contentType: ContentType.DASHBOARD };
            case ContentType.SPACE:
                return { uuid: item.uuid, contentType: ContentType.SPACE };
            case ContentType.DATA_APP:
                throw new ParameterError(
                    'Data apps are not supported by the recycle bin in this build',
                );
            default:
                return assertUnreachable(item, 'Unknown content type');
        }
    }

    /**
     * Soft-delete a single content item (chart, dashboard or space).
     *
     * Cascading policy (fork adaptation): deleting a space only soft-deletes
     * the space row itself; its charts and dashboards are left untouched and
     * can still be deleted/restored individually. This is more conservative
     * than the upstream 2.57 cascading counters, which this fork does not
     * have.
     */
    async delete(
        user: SessionUser,
        projectUuid: string,
        item: ApiContentActionBody<ContentActionDelete>['item'],
    ): Promise<void> {
        const recycleBinItem = ContentService.toRecycleBinItem(item);

        const spaceUuid =
            await this.contentModel.getContentSpaceUuid(recycleBinItem);
        await this.assertRecycleBinAccess(user, projectUuid, spaceUuid);

        await this.contentModel.softDeleteContent(
            recycleBinItem,
            user.userUuid,
        );

        this.analytics.track({
            event: 'content.soft_delete',
            userId: user.userUuid,
            properties: {
                projectId: projectUuid,
                contentId: item.uuid,
                contentType: item.contentType,
            },
        });
    }

    /**
     * Soft-delete multiple content items. Items the caller has no access to
     * (or that do not exist) are skipped and reported in the response.
     */
    async bulkDelete(
        user: SessionUser,
        projectUuid: string,
        content: ApiContentBulkActionBody<ContentActionDelete>['content'],
    ): Promise<ContentBulkSoftDeleteResults> {
        const skipped: ContentBulkSoftDeleteResults['skipped'] = [];
        let deletedCount = 0;

        for (const item of content) {
            try {
                // eslint-disable-next-line no-await-in-loop
                await this.delete(user, projectUuid, item);
                deletedCount += 1;
            } catch (error: unknown) {
                skipped.push({
                    uuid: item.uuid,
                    contentType: item.contentType,
                    reason:
                        error instanceof Error
                            ? error.message
                            : 'Unknown error',
                });
            }
        }

        this.analytics.track({
            event: 'content.bulk_soft_delete',
            userId: user.userUuid,
            properties: {
                projectId: projectUuid,
                contentCount: content.length,
                deletedCount,
                skippedCount: skipped.length,
            },
        });

        return { deletedCount, skipped };
    }

    /**
     * List the recycle bin of the requested projects. Only projects the
     * caller can view (same口径 as `find`) are queried; the recycle bin of
     * other projects is silently filtered out.
     */
    async findDeleted(
        user: SessionUser,
        filters: DeletedContentFilters,
        paginateArgs: KnexPaginateArgs,
    ): Promise<KnexPaginatedData<DeletedContentSummary[]>> {
        const { organizationUuid } = user;
        if (organizationUuid === undefined) {
            throw new NotExistsError('Organization not found');
        }
        const projectUuids = (
            await this.projectModel.getAllByOrganizationUuid(organizationUuid)
        )
            .filter((project) =>
                user.ability.can(
                    'view',
                    subject('Project', {
                        organizationUuid,
                        projectUuid: project.projectUuid,
                    }),
                ),
            )
            .map((p) => p.projectUuid);

        return this.contentModel.findDeletedContents(
            {
                ...filters,
                projectUuids: intersection(
                    filters.projectUuids,
                    projectUuids,
                ),
            },
            paginateArgs,
        );
    }

    /**
     * Restore a soft-deleted item: clears `deleted_at` and
     * `deleted_by_user_uuid`. Restoring a space does not restore any child
     * content (children were never soft-deleted - see the cascading policy
     * on `delete`).
     */
    async restoreContent(
        user: SessionUser,
        projectUuid: string,
        item: DeletedContentItem,
    ): Promise<void> {
        const spaceUuid = await this.contentModel.getContentSpaceUuid(item);
        await this.assertRecycleBinAccess(user, projectUuid, spaceUuid);
        await this.contentModel.restoreContent(item);

        this.analytics.track({
            event: 'content.restore',
            userId: user.userUuid,
            properties: {
                projectId: projectUuid,
                contentId: item.uuid,
                contentType: item.contentType,
            },
        });
    }

    /**
     * Permanently delete a soft-deleted item: physically remove the row.
     * The model only removes rows that carry a `deleted_at`, so live content
     * cannot be hard-deleted through this endpoint.
     */
    async permanentlyDeleteContent(
        user: SessionUser,
        projectUuid: string,
        item: DeletedContentItem,
    ): Promise<void> {
        const spaceUuid = await this.contentModel.getContentSpaceUuid(item);
        await this.assertRecycleBinAccess(user, projectUuid, spaceUuid);
        await this.contentModel.permanentlyDeleteContent(item);

        this.analytics.track({
            event: 'content.permanent_delete',
            userId: user.userUuid,
            properties: {
                projectId: projectUuid,
                contentId: item.uuid,
                contentType: item.contentType,
            },
        });
    }
}
