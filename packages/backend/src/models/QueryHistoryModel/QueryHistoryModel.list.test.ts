import { QueryExecutionContext, QueryHistoryStatus } from '@lightdash/common';
import knex from 'knex';
import { getTracker, MockClient, Tracker } from 'knex-mock-client';
import { QueryHistoryTableName } from '../../database/entities/queryHistory';
import { QueryHistoryModel } from './QueryHistoryModel';

const dbQueryHistoryRow = {
    query_uuid: 'query-uuid-1',
    created_at: new Date('2024-01-01T00:00:00Z'),
    created_by_user_uuid: 'user-uuid',
    created_by_account: null,
    project_uuid: 'project-uuid',
    organization_uuid: 'organization-uuid',
    context: QueryExecutionContext.EXPLORE,
    default_page_size: null,
    compiled_sql: 'SELECT * FROM test',
    warehouse_query_id: null,
    warehouse_query_metadata: null,
    metric_query: { exploreName: 'valid_explore' },
    fields: {},
    request_parameters: {},
    used_parameters: null,
    total_row_count: 10,
    warehouse_execution_time_ms: 100,
    error: null,
    status: QueryHistoryStatus.READY,
    cache_key: 'cache-key',
    pivot_configuration: null,
    pivot_values_columns: null,
    pivot_total_column_count: null,
    results_file_name: null,
    results_created_at: null,
    results_updated_at: null,
    results_expires_at: null,
    columns: null,
    original_columns: null,
};

describe('QueryHistoryModel.listByProjectUuid', () => {
    const model = new QueryHistoryModel({
        database: knex({ client: MockClient, dialect: 'pg' }),
    });

    let tracker: Tracker;
    beforeAll(() => {
        tracker = getTracker();
    });
    afterEach(() => {
        tracker.reset();
    });

    test('lists the project history newest first with pagination metadata', async () => {
        tracker.on
            .select((raw: { sql: string }) => raw.sql.includes('count(*)'))
            .response([{ count: 2 }]);
        tracker.on
            .select(
                (raw: { sql: string }) =>
                    raw.sql.includes('select *') && raw.sql.includes('limit'),
            )
            .response([dbQueryHistoryRow]);

        const results = await model.listByProjectUuid({
            projectUuid: 'project-uuid',
            createdByUserUuid: 'user-uuid',
            createdByAccountUuid: null,
            statuses: [QueryHistoryStatus.READY],
            contexts: [QueryExecutionContext.EXPLORE],
            search: null,
            createdAfter: null,
            createdBefore: null,
            page: 2,
            pageSize: 25,
        });

        expect(results.pagination).toEqual({
            page: 2,
            pageSize: 25,
            totalPageCount: 1,
            totalResults: 2,
        });
        expect(results.data).toHaveLength(1);
        expect(results.data[0]).toMatchObject({
            queryUuid: 'query-uuid-1',
            projectUuid: 'project-uuid',
            status: QueryHistoryStatus.READY,
        });

        // One count query + one page query
        expect(tracker.history.select).toHaveLength(2);

        const dataQuery = tracker.history.select.find(
            (raw) => raw.sql.includes('select *') && raw.sql.includes('limit'),
        );
        expect(dataQuery?.sql).toContain('order by');
        expect(dataQuery?.bindings).toEqual(
            expect.arrayContaining([
                'project-uuid',
                'user-uuid',
                QueryHistoryStatus.READY,
                QueryExecutionContext.EXPLORE,
                25,
                25,
            ]),
        );
    });

    test('matches the actor on either column when requested', async () => {
        tracker.on
            .select((raw: { sql: string }) => raw.sql.includes('count(*)'))
            .response([{ count: 0 }]);
        tracker.on
            .select((raw: { sql: string }) => raw.sql.includes('limit'))
            .response([]);

        await model.listByProjectUuid({
            projectUuid: 'project-uuid',
            createdByUserUuid: null,
            createdByAccountUuid: 'account-uuid',
            statuses: null,
            contexts: null,
            search: null,
            createdAfter: null,
            createdBefore: null,
            page: 1,
            pageSize: 25,
        });

        expect(
            tracker.history.select.every(
                (raw) =>
                    raw.sql.includes('created_by_user_uuid') === false &&
                    raw.sql.includes('created_by_account'),
            ),
        ).toBe(true);
    });

    test('searches the compiled SQL and the explore name', async () => {
        tracker.on
            .select((raw: { sql: string }) => raw.sql.includes('count(*)'))
            .response([{ count: 0 }]);
        tracker.on
            .select((raw: { sql: string }) => raw.sql.includes('limit'))
            .response([]);

        await model.listByProjectUuid({
            projectUuid: 'project-uuid',
            createdByUserUuid: null,
            createdByAccountUuid: null,
            statuses: null,
            contexts: null,
            search: 'orders',
            createdAfter: null,
            createdBefore: null,
            page: 1,
            pageSize: 25,
        });

        expect(
            tracker.history.select.every(
                (raw) =>
                    raw.sql.includes('compiled_sql') &&
                    raw.sql.includes("metric_query->>'exploreName'"),
            ),
        ).toBe(true);
    });
});
