import knex from 'knex';
import { getTracker, MockClient, Tracker } from 'knex-mock-client';

import { ProjectCompileLogModel } from './ProjectCompileLogModel';

const PROJECT_UUID = 'project-uuid';
const ORGANIZATION_UUID = 'organization-uuid';
const JOB_UUID = 'job-uuid';

const dbRow = {
    project_compile_log_id: 'compile-log-uuid',
    project_uuid: PROJECT_UUID,
    job_uuid: JOB_UUID,
    user_uuid: 'user-uuid',
    organization_uuid: ORGANIZATION_UUID,
    created_at: new Date('2026-12-24T09:00:00.000Z'),
    compilation_source: 'refresh_dbt',
    status: 'success',
    dbt_connection_type: 'dbt_cloud',
    request_method: 'WEB_APP',
    warehouse_type: 'postgres',
    report: {
        errorMessage: null,
        modelsCount: 3,
        modelsWithErrorsCount: 0,
    },
    user_first_name: 'Test',
    user_last_name: 'User',
};

describe('ProjectCompileLogModel', () => {
    const model = new ProjectCompileLogModel({
        database: knex({ client: MockClient, dialect: 'pg' }),
    });
    let tracker: Tracker;

    beforeAll(() => {
        tracker = getTracker();
    });

    afterEach(() => {
        tracker.reset();
    });

    describe('insert', () => {
        it('inserts a compile log and returns its uuid', async () => {
            tracker.on
                .insert('project_compile_log')
                .response([{ project_compile_log_id: 'compile-log-uuid' }]);

            const logId = await model.insert({
                organizationUuid: ORGANIZATION_UUID,
                projectUuid: PROJECT_UUID,
                jobUuid: JOB_UUID,
                userUuid: 'user-uuid',
                compilationSource: 'refresh_dbt',
                status: 'success',
                dbtConnectionType: 'dbt_cloud',
                requestMethod: 'WEB_APP',
                warehouseType: 'postgres',
                report: {
                    errorMessage: null,
                    modelsCount: 3,
                    modelsWithErrorsCount: 0,
                },
            });

            expect(logId).toEqual('compile-log-uuid');
            expect(tracker.history.insert).toHaveLength(1);
            expect(tracker.history.insert[0].bindings).toEqual(
                expect.arrayContaining([
                    ORGANIZATION_UUID,
                    PROJECT_UUID,
                    JOB_UUID,
                    'user-uuid',
                    'refresh_dbt',
                    'success',
                    'dbt_cloud',
                    'WEB_APP',
                    'postgres',
                    JSON.stringify({
                        errorMessage: null,
                        modelsCount: 3,
                        modelsWithErrorsCount: 0,
                    }),
                ]),
            );
            expect(tracker.history.insert[0].bindings).toHaveLength(10);
        });
    });

    describe('getLogs', () => {
        it('maps the rows of the project', async () => {
            tracker.on.select('project_compile_log').response([dbRow]);

            const result = await model.getLogs({
                organizationUuid: ORGANIZATION_UUID,
                projectUuid: PROJECT_UUID,
            });

            expect(result.data).toEqual([
                {
                    projectCompileLogId: 'compile-log-uuid',
                    projectUuid: PROJECT_UUID,
                    jobUuid: JOB_UUID,
                    userUuid: 'user-uuid',
                    userName: 'Test User',
                    organizationUuid: ORGANIZATION_UUID,
                    createdAt: dbRow.created_at,
                    compilationSource: 'refresh_dbt',
                    status: 'success',
                    dbtConnectionType: 'dbt_cloud',
                    requestMethod: 'WEB_APP',
                    warehouseType: 'postgres',
                    report: {
                        errorMessage: null,
                        modelsCount: 3,
                        modelsWithErrorsCount: 0,
                    },
                },
            ]);
        });

        it('filters by source and triggered by user', async () => {
            tracker.on.select('project_compile_log').response([]);

            await model.getLogs({
                organizationUuid: ORGANIZATION_UUID,
                projectUuid: PROJECT_UUID,
                filters: {
                    triggeredByUserUuids: ['user-uuid'],
                    source: 'refresh_dbt',
                },
            });

            const { sql, bindings } = tracker.history.select[0];
            expect(sql).toContain('"project_compile_log"."compilation_source"');
            expect(sql).toContain('"project_compile_log"."user_uuid"');
            expect(bindings).toEqual(
                expect.arrayContaining([
                    ORGANIZATION_UUID,
                    PROJECT_UUID,
                    'user-uuid',
                    'refresh_dbt',
                ]),
            );
        });
    });

    describe('getByJob', () => {
        it('returns the log of the job', async () => {
            tracker.on.select('project_compile_log').response([dbRow]);

            const log = await model.getByJob(PROJECT_UUID, JOB_UUID);

            expect(log?.projectCompileLogId).toEqual('compile-log-uuid');
            expect(log?.userName).toEqual('Test User');
        });

        it('returns undefined when the job has no log', async () => {
            tracker.on.select('project_compile_log').response([]);

            const log = await model.getByJob(PROJECT_UUID, JOB_UUID);

            expect(log).toBeUndefined();
        });
    });
});
