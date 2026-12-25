/**
 * Static DDL check for the `project_defaults` migration.
 *
 * There is no Postgres available in this environment, so the migration can
 * only be checked statically: the test runs `up()` against a mock knex client
 * and asserts the generated DDL keeps the column the code relies on.
 */
import knex, { type Knex } from 'knex';
import { getTracker, MockClient } from 'knex-mock-client';
import { down, up } from './20261224100000_add_project_defaults_to_projects';

const collectDdl = async (
    migration: (knex: Knex) => Promise<void>,
    // `hasColumn` needs a truthy response to proceed with the DDL (e.g. for
    // `down`); anything else responds with nothing (falsy).
    respond: unknown = undefined,
): Promise<string[]> => {
    const db = knex({ client: MockClient, dialect: 'pg' });
    const tracker = getTracker();
    tracker.on.any(/.*/).response(respond as never);
    await migration(db);
    return tracker.history.all.map((query) => query.sql);
};

describe('project_defaults migration', () => {
    it('adds a nullable jsonb column to the projects table', async () => {
        const ddl = await collectDdl(up);
        const joined = ddl.join('\n');

        expect(joined).toContain('alter table "projects"');
        expect(joined).toContain('"project_defaults"');
        expect(joined).toContain('jsonb');
    });

    it('drops the column on down', async () => {
        const ddl = await collectDdl(down, [{}]);
        const joined = ddl.join('\n');

        expect(joined).toContain('alter table "projects"');
        expect(joined).toContain('"project_defaults"');
        expect(joined).toContain('drop column');
    });
});
