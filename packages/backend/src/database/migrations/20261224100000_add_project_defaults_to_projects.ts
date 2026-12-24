import { Knex } from 'knex';

const ProjectsTable = 'projects';
const ColumnName = 'project_defaults';

/**
 * Stores the project wide default settings (see `ProjectDefaults` in
 * `@lightdash/common`) as a nullable jsonb column on `projects`.
 *
 * NOTE: this round only persists and exposes the values through
 * `GET/PUT /api/v2/projects/{projectUuid}/defaults`. The query pipeline does
 * NOT read them yet — see `docs/features/project-defaults-api.md`.
 */
export async function up(knex: Knex): Promise<void> {
    const hasColumn = await knex.schema.hasColumn(ProjectsTable, ColumnName);
    if (hasColumn) {
        return;
    }

    await knex.schema.alterTable(ProjectsTable, (table) => {
        table.jsonb(ColumnName).nullable();
    });
}

export async function down(knex: Knex): Promise<void> {
    const hasColumn = await knex.schema.hasColumn(ProjectsTable, ColumnName);
    if (!hasColumn) {
        return;
    }

    await knex.schema.alterTable(ProjectsTable, (table) => {
        table.dropColumn(ColumnName);
    });
}
