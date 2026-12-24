/**
 * Project wide default settings.
 *
 * Fork adaptation of the upstream 2.57 `ProjectDefaults`: the shape is kept,
 * but this round only stores and exposes the values — the query pipeline does
 * not read them yet, so the fields are inert until the frontend / query
 * builder adopt them. See `docs/features/project-defaults-api.md`.
 */
export type ProjectDefaults = {
    /**
     * Default case sensitivity for string filters across the project.
     * When false, string filters are case insensitive by default.
     */
    case_sensitive?: boolean;
    /**
     * Default behaviour for column totals in results tables.
     * When false, the extra warehouse query that calculates column totals is
     * not run by default for new queries.
     */
    column_totals?: boolean;
};
