/**
 * DDL snapshot tests for the two migrations added in the 2026-12-23 batch.
 *
 * There is no Postgres available in this environment, so the migrations could
 * only be checked statically. These tests at least execute `up()` against a
 * mock knex client and assert the generated SQL keeps the table, columns,
 * constraints and indexes the code relies on. They catch renamed/removed
 * columns and broken references, not real Postgres behaviour (defaults,
 * extension availability, lock behaviour).
 */
import knex, { type Knex } from 'knex';
import { getTracker, MockClient } from 'knex-mock-client';
import { up as upProjectCompileLogs } from './20261224090000_add_project_compile_logs_table';
import { up as upUserFavorites } from './20261223100000_add_user_favorites_table';

const collectDdl = async (
    up: (knex: Knex) => Promise<void>,
): Promise<string[]> => {
    const db = knex({ client: MockClient, dialect: 'pg' });
    const tracker = getTracker();
    tracker.on.any(/.*/).response(undefined as never);
    await up(db);
    return tracker.history.all.map((query) => query.sql);
};

const expectIdentifier = (ddl: string[], ...identifiers: string[]) => {
    identifiers.forEach((identifier) => {
        expect(ddl).toEqual(
            expect.arrayContaining([expect.stringContaining(identifier)]),
        );
    });
};

describe('user_favorites migration', () => {
    it('creates the table with the columns, constraints and indexes used by the model', async () => {
        const ddl = await collectDdl(upUserFavorites);
        const joined = ddl.join('\n');

        expect(joined).toContain('create table "user_favorites"');
        expectIdentifier(ddl, '"user_favorite_uuid"', '"user_uuid"');
        expect(joined).toContain('"project_uuid"');
        expect(joined).toContain('"content_type"');
        expect(joined).toContain('"content_uuid"');
        expect(joined).toContain('uuid_generate_v4()');

        // unique(user_uuid, content_type, content_uuid) backs the onConflict
        // clause of the upsert in UserFavoritesModel.addFavorite
        expect(joined).toContain(
            'unique ("user_uuid", "content_type", "content_uuid")',
        );
        // index(user_uuid, project_uuid) is used by getFavoriteUuids
        expect(joined).toContain('create index "user_favorites_user_uuid_project_uuid');
        // FK cascade: deleting a user or a project clears their favorites
        expect(joined).toContain('references "users" ("user_uuid")');
        expect(joined).toContain('references "projects" ("project_uuid")');
    });
});

describe('project_compile_log migration', () => {
    it('creates the table with the columns, constraints and indexes used by the model', async () => {
        const ddl = await collectDdl(upProjectCompileLogs);
        const joined = ddl.join('\n');

        expect(joined).toContain('create table "project_compile_log"');
        [
            '"project_compile_log_id"',
            '"organization_uuid"',
            '"project_uuid"',
            '"user_uuid"',
            '"job_uuid"',
            '"compilation_source"',
            '"status"',
            '"dbt_connection_type"',
            '"request_method"',
            '"warehouse_type"',
            '"report"',
            '"created_at"',
        ].forEach((column) => expect(joined).toContain(column));

        // the list query filters by project and org, the single log lookup by job
        expect(joined).toContain('create index "project_compile_log_project_uuid');
        expect(joined).toContain('create index "project_compile_log_job_uuid');
        expect(joined).toContain('references "projects" ("project_uuid")');
        expect(joined).toContain('references "organizations" ("organization_uuid")');
    });
});
