import {
    ChartContent,
    ContentSortByColumns,
    ContentType,
    SummaryContent,
} from '@lightdash/common';
import { Knex } from 'knex';

/**
 * Priority ranking for content types (lower number = higher priority)
 */
export enum ContentTypePriority {
    SPACE = 1,
    DASHBOARD = 2,
    CHART = 3,
    DATA_APP = 4,
}

export type ContentFilters = {
    ownerUserUuids?: string[];
    deleted?: boolean;
    deletedByUserUuids?: string[];
    sharedWithMe?: boolean;
    uuids?: string[];

    projectUuids?: string[];
    spaceUuids?: string[];
    contentTypes?: ContentType[];
    chart?: {
        sources?: ChartContent['source'][];
    };
    search?: string;
    space?: {
        rootSpaces: boolean;
    };
    // Client opt-in (set by the "All data apps" browse) to surface personal
    // (space-less) apps. The service resolves it into `dataApps` below.
    includePersonalDataApps?: boolean;
    // Split the app listing surfaces: 'exclude' hides data app vizs (the
    // "All data apps" browse), 'only' returns just them (the "Custom chart
    // types" listing; vizs are spaceless and project-global, so space and
    // personal-draft scoping don't apply).
    dataAppVizsFilter?: 'exclude' | 'only';
    // Resolved by the service: which personal apps the caller may see.
    // `personalForUserUuid` is always the caller (their own apps);
    // `personalAdminProjectUuids` are projects where they can see everyone's.
    dataApps?: {
        personalForUserUuid: string;
        personalAdminProjectUuids: string[];
    };
};

export type ContentArgs = {
    sortBy?: ContentSortByColumns;
    sortDirection?: 'asc' | 'desc';
};

/**
 * A content row of the recycle bin (soft-deleted content).
 *
 * The columns are produced by the `findDeletedContents` UNION ALL queries and
 * must stay aligned across the chart / SQL chart / dashboard / space selects.
 */
export type DeletedContentRow = {
    // Data apps are not part of the recycle bin in this fork
    content_type: ContentType.CHART | ContentType.DASHBOARD | ContentType.SPACE;
    uuid: string;
    name: string;
    description: string | null;
    space_uuid: string;
    space_name: string;
    project_uuid: string;
    organization_uuid: string;
    chart_kind: string | null;
    deleted_at: Date;
    deleted_by_user_uuid: string | null;
    deleted_by_user_first_name: string | null;
    deleted_by_user_last_name: string | null;
};

export type SummaryContentRow<
    T extends Record<string, unknown> = Record<string, unknown>,
> = {
    content_type: ContentType;
    content_type_rank: number;
    uuid: string;
    name: string;
    description: string | null;
    slug: string;
    space_uuid: string;
    space_name: string;
    project_uuid: string;
    project_name: string;
    organization_uuid: string;
    organization_name: string;
    pinned_list_uuid: string | null;
    created_at: Date;
    created_by_user_uuid: string | null;
    created_by_user_first_name: string | null;
    created_by_user_last_name: string | null;
    last_updated_at: Date | null;
    last_updated_by_user_uuid: string | null;
    last_updated_by_user_first_name: string | null;
    last_updated_by_user_last_name: string | null;
    views: number;
    first_viewed_at: Date | null;
    deleted_at: Date | null;
    deleted_by_user_uuid: string | null;
    deleted_by_user_first_name: string | null;
    deleted_by_user_last_name: string | null;
    verified_at: Date | null;
    verified_by_user_uuid: string | null;
    verified_by_user_first_name: string | null;
    verified_by_user_last_name: string | null;
    owner_user_uuid: string | null;
    owner_user_first_name: string | null;
    owner_user_last_name: string | null;
    owner_user_email: string | null;
    metadata: T;
};

export type ContentConfiguration<
    T extends SummaryContentRow = SummaryContentRow,
> = {
    shouldQueryBeIncluded: (filters: ContentFilters) => boolean;
    getSummaryQuery: (knex: Knex, filters: ContentFilters) => Knex.QueryBuilder;
    shouldRowBeConverted: (value: SummaryContentRow) => value is T;
    convertSummaryRow: (value: SummaryContentRow) => SummaryContent;
};
