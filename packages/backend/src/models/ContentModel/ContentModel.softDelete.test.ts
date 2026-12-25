import { ContentType } from '@lightdash/common';
import knex from 'knex';
import { MockClient, getTracker, Tracker } from 'knex-mock-client';
import { ContentModel } from './ContentModel';

const PROJECT_UUID = 'project-uuid';
const ORGANIZATION_UUID = 'organization-uuid';
const SPACE_UUID = 'space-uuid';
const USER_UUID = 'user-uuid';

const deletedAt = new Date('2026-12-24T00:00:00.000Z');

const chartRow = {
    content_type: ContentType.CHART,
    uuid: 'chart-uuid',
    name: 'My chart',
    description: 'chart description',
    space_uuid: SPACE_UUID,
    space_name: 'My space',
    project_uuid: PROJECT_UUID,
    organization_uuid: ORGANIZATION_UUID,
    chart_kind: 'vertical_bar',
    deleted_at: deletedAt,
    deleted_by_user_uuid: USER_UUID,
    deleted_by_user_first_name: 'Jane',
    deleted_by_user_last_name: 'Doe',
};

const spaceRow = {
    ...chartRow,
    content_type: ContentType.SPACE,
    uuid: 'space-row-uuid',
    name: 'Deleted space',
    description: null,
    chart_kind: null,
    deleted_by_user_uuid: null,
    deleted_by_user_first_name: null,
    deleted_by_user_last_name: null,
};

describe('ContentModel recycle bin', () => {
    const model = new ContentModel({
        database: knex({ client: MockClient, dialect: 'pg' }),
    });

    let tracker: Tracker;

    beforeAll(() => {
        tracker = getTracker();
    });

    afterEach(() => {
        tracker.reset();
    });

    describe('findDeletedContents', () => {
        test('returns the soft-deleted content of all supported tables', async () => {
            tracker.on.select(/union all/i).response([chartRow, spaceRow]);
            tracker.on
                .any(/count_cte/i)
                .response({ rows: [{ count: '2' }] } as never);

            const result = await model.findDeletedContents(
                { projectUuids: [PROJECT_UUID] },
                { page: 1, pageSize: 10 },
            );

            expect(result.data).toEqual([
                {
                    contentType: ContentType.CHART,
                    uuid: 'chart-uuid',
                    name: 'My chart',
                    description: 'chart description',
                    deletedAt,
                    deletedBy: {
                        userUuid: USER_UUID,
                        firstName: 'Jane',
                        lastName: 'Doe',
                    },
                    spaceUuid: SPACE_UUID,
                    spaceName: 'My space',
                    projectUuid: PROJECT_UUID,
                    organizationUuid: ORGANIZATION_UUID,
                    chartKind: 'vertical_bar',
                },
                {
                    contentType: ContentType.SPACE,
                    uuid: 'space-row-uuid',
                    name: 'Deleted space',
                    description: null,
                    deletedAt,
                    deletedBy: null,
                    spaceUuid: SPACE_UUID,
                    spaceName: 'My space',
                    projectUuid: PROJECT_UUID,
                    organizationUuid: ORGANIZATION_UUID,
                },
            ]);
            expect(result.pagination?.totalResults).toBe(2);

            const { sql } = tracker.history.select[0];
            // charts (dbt explore + sql), dashboards and spaces
            expect(sql).toContain('saved_queries');
            expect(sql).toContain('saved_sql');
            expect(sql).toContain('dashboards');
            expect(sql).toContain('spaces');
            // only soft-deleted rows are returned
            expect(sql).toContain('"deleted_at" is not null');
            // ordered by deletion date, newest first
            expect(sql.toLowerCase()).toContain('order by "deleted_at" desc');
            expect(tracker.history.select[0].bindings).toContain(
                PROJECT_UUID,
            );
        });

        test('only queries the tables of the requested content types', async () => {
            tracker.on.select(/from "spaces"/i).response([]);
            tracker.on.any(/count_cte/i).response({ rows: [] } as never);

            await model.findDeletedContents(
                {
                    projectUuids: [PROJECT_UUID],
                    contentTypes: [ContentType.SPACE],
                },
                { page: 1, pageSize: 10 },
            );

            const { sql } = tracker.history.select[0];
            expect(sql).toContain('spaces');
            expect(sql).not.toContain('saved_queries');
            expect(sql).not.toContain('dashboards');
        });

        test('applies the search and deletedBy filters', async () => {
            tracker.on.select(/union all/i).response([]);
            tracker.on.any(/count_cte/i).response({ rows: [] } as never);

            await model.findDeletedContents(
                {
                    projectUuids: [PROJECT_UUID],
                    search: 'sales',
                    deletedByUserUuids: [USER_UUID],
                },
                { page: 1, pageSize: 10 },
            );

            const query = tracker.history.select[0];
            expect(query.sql).toContain('LOWER(');
            expect(query.bindings).toContain('%sales%');
            expect(query.bindings).toContain(USER_UUID);
        });
    });

    describe('softDeleteContent', () => {
        test('stamps deleted_at and deleted_by_user_uuid on a dbt explore chart', async () => {
            tracker.on
                .select(/select "saved_query_uuid" from "saved_queries"/i)
                .response([{ saved_query_uuid: 'chart-uuid' }]);
            tracker.on.update(/saved_queries/i).response(1);

            await model.softDeleteContent(
                { uuid: 'chart-uuid', contentType: ContentType.CHART },
                USER_UUID,
            );

            const update = tracker.history.update[0];
            expect(update.sql).toContain('update "saved_queries"');
            expect(update.sql).toContain('"deleted_at" is null');
            expect(update.bindings).toContain(USER_UUID);
        });

        test('stamps deleted_at on a space', async () => {
            tracker.on.update(/spaces/i).response(1);

            await model.softDeleteContent(
                { uuid: 'space-uuid', contentType: ContentType.SPACE },
                USER_UUID,
            );

            const update = tracker.history.update[0];
            expect(update.sql).toContain('update "spaces"');
            expect(update.bindings).toContain(USER_UUID);
        });

        test('throws when the content does not exist or is already deleted', async () => {
            tracker.on
                .select(/select "dashboard_uuid" from "dashboards"/i)
                .response([{ dashboard_uuid: 'dashboard-uuid' }]);
            tracker.on.update(/dashboards/i).response(0);

            await expect(
                model.softDeleteContent(
                    {
                        uuid: 'dashboard-uuid',
                        contentType: ContentType.DASHBOARD,
                    },
                    USER_UUID,
                ),
            ).rejects.toThrow('not found or already deleted');
        });
    });

    describe('restoreContent', () => {
        test('clears deleted_at and deleted_by_user_uuid', async () => {
            tracker.on.update(/spaces/i).response(1);

            await model.restoreContent({
                uuid: 'space-uuid',
                contentType: ContentType.SPACE,
            });

            const update = tracker.history.update[0];
            expect(update.sql).toContain('update "spaces"');
            expect(update.sql).toContain('"deleted_at" is not null');
            expect(update.bindings).toEqual(
                expect.arrayContaining([null, null]),
            );
        });

        test('throws when the content is not in the recycle bin', async () => {
            tracker.on.update(/spaces/i).response(0);

            await expect(
                model.restoreContent({
                    uuid: 'space-uuid',
                    contentType: ContentType.SPACE,
                }),
            ).rejects.toThrow('is not in the recycle bin');
        });
    });

    describe('permanentlyDeleteContent', () => {
        test('physically deletes the row', async () => {
            tracker.on.update(/spaces/i).response(1);
            tracker.on.delete(/spaces/i).response(1);

            await model.permanentlyDeleteContent({
                uuid: 'space-uuid',
                contentType: ContentType.SPACE,
            });

            const deletion = tracker.history.delete[0];
            expect(deletion.sql).toContain('delete from "spaces"');
            // only soft-deleted rows can be removed permanently
            expect(deletion.sql).toContain('"deleted_at" is not null');
        });

        test('throws when the content is not in the recycle bin', async () => {
            tracker.on.delete(/spaces/i).response(0);

            await expect(
                model.permanentlyDeleteContent({
                    uuid: 'space-uuid',
                    contentType: ContentType.SPACE,
                }),
            ).rejects.toThrow('is not in the recycle bin');
        });
    });

    describe('getContentSpaceUuid', () => {
        test('a space resolves to itself', async () => {
            await expect(
                model.getContentSpaceUuid({
                    uuid: 'space-uuid',
                    contentType: ContentType.SPACE,
                }),
            ).resolves.toBe('space-uuid');
        });

        test('a dashboard resolves to its space', async () => {
            tracker.on
                .select(/select "spaces"."space_uuid" from "dashboards"/i)
                .response([{ space_uuid: SPACE_UUID }]);

            await expect(
                model.getContentSpaceUuid({
                    uuid: 'dashboard-uuid',
                    contentType: ContentType.DASHBOARD,
                }),
            ).resolves.toBe(SPACE_UUID);
        });

        test('a chart without a space is rejected', async () => {
            tracker.on
                .select(/select "saved_query_uuid" from "saved_queries"/i)
                .response([{ saved_query_uuid: 'chart-uuid' }]);
            tracker.on
                .select(/select "spaces"."space_uuid" from "saved_queries"/i)
                .response([]);

            await expect(
                model.getContentSpaceUuid({
                    uuid: 'chart-uuid',
                    contentType: ContentType.CHART,
                }),
            ).rejects.toThrow('embedded in a dashboard');
        });
    });
});
