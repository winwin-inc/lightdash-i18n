import type { ContentType } from './content';
import type { KnexPaginatedData } from './knex-paginate';

/**
 * Soft deleted content (recycle bin).
 *
 * Fork adaptation of the upstream 2.57 soft delete feature: the upstream
 * shapes are kept for charts, dashboards and spaces, but the data-app branch
 * and the descendant counters are not part of this round.
 *
 * A deleted content row is a content row that carries `deleted_at` and
 * `deleted_by_user_uuid`; the row still exists in its own table and can be
 * restored or permanently deleted.
 */
export type DeletedContentUser = {
    userUuid: string;
    firstName: string;
    lastName: string;
} | null;

type DeletedContentBase = {
    uuid: string;
    name: string;
    description: string | null;
    deletedAt: Date;
    deletedBy: DeletedContentUser;
    spaceUuid: string;
    spaceName: string;
    projectUuid: string;
    organizationUuid: string;
};

export type DeletedChartContentSummary = DeletedContentBase & {
    contentType: ContentType.CHART;
    chartKind: string | null;
};

export type DeletedDashboardContentSummary = DeletedContentBase & {
    contentType: ContentType.DASHBOARD;
};

export type DeletedSpaceContentSummary = DeletedContentBase & {
    contentType: ContentType.SPACE;
};

export type DeletedContentSummary =
    | DeletedChartContentSummary
    | DeletedDashboardContentSummary
    | DeletedSpaceContentSummary;

export type DeletedContentFilters = {
    projectUuids: string[];
    search?: string;
    contentTypes?: ContentType[];
    deletedByUserUuids?: string[];
};

/**
 * Identifies a deleted content row for restore / permanent delete.
 * Data apps are not part of the recycle bin in this round.
 */
export type DeletedContentItem =
    | {
          uuid: string;
          contentType: ContentType.CHART;
      }
    | {
          uuid: string;
          contentType: ContentType.DASHBOARD;
      }
    | {
          uuid: string;
          contentType: ContentType.SPACE;
      };

export type ApiRestoreContentBody = {
    item: DeletedContentItem;
};

export type ApiPermanentlyDeleteContentBody = {
    item: DeletedContentItem;
};

export type ApiDeletedContentResponse = {
    status: 'ok';
    results: KnexPaginatedData<DeletedContentSummary[]>;
};
