import {
    ForbiddenError,
    NotFoundError,
    type Account,
    type ProjectCompileLog,
} from '@lightdash/common';

import { ProjectCompileLogModel } from '../../models/ProjectCompileLogModel';
import { ProjectCompileLogService } from './ProjectCompileLogService';

const PROJECT_UUID = 'project-uuid';
const ORGANIZATION_UUID = 'organization-uuid';
const JOB_UUID = 'job-uuid';

const compileLog: ProjectCompileLog = {
    projectCompileLogId: 'compile-log-uuid',
    projectUuid: PROJECT_UUID,
    jobUuid: JOB_UUID,
    userUuid: 'user-uuid',
    userName: 'Test User',
    organizationUuid: ORGANIZATION_UUID,
    createdAt: new Date('2026-12-24T09:00:00.000Z'),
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
};

const buildAccount = (canView: boolean): Account =>
    ({
        authentication: { type: 'session' },
        organization: {
            organizationUuid: ORGANIZATION_UUID,
            name: 'org',
            createdAt: new Date(),
        },
        user: {
            userUuid: 'user-uuid',
            email: 'test@example.com',
            firstName: 'Test',
            lastName: 'User',
            organizationUuid: ORGANIZATION_UUID,
            role: 'member',
            ability: {
                can: jest.fn().mockReturnValue(canView),
                cannot: jest.fn().mockReturnValue(!canView),
                relevantRuleFor: jest.fn().mockReturnValue(undefined),
            },
        },
    } as unknown as Account);

const projectModel = {
    getSummary: jest.fn(async () => ({
        organizationUuid: ORGANIZATION_UUID,
        projectUuid: PROJECT_UUID,
        name: 'project',
        type: 'default',
    })),
};

const projectCompileLogModel = {
    getLogs: jest.fn(async () => ({
        data: [compileLog],
        pagination: {
            page: 1,
            pageSize: 25,
            totalPageCount: 1,
            totalResults: 1,
        },
    })),
    getByJob: jest.fn(async () => compileLog),
};

const service = new ProjectCompileLogService({
    projectCompileLogModel:
        projectCompileLogModel as unknown as ProjectCompileLogModel,
    projectModel: projectModel as never,
});

beforeEach(() => {
    jest.clearAllMocks();
    projectModel.getSummary.mockResolvedValue({
        organizationUuid: ORGANIZATION_UUID,
        projectUuid: PROJECT_UUID,
        name: 'project',
        type: 'default',
    } as never);
    projectCompileLogModel.getLogs.mockResolvedValue({
        data: [compileLog],
        pagination: {
            page: 1,
            pageSize: 25,
            totalPageCount: 1,
            totalResults: 1,
        },
    } as never);
    projectCompileLogModel.getByJob.mockResolvedValue(compileLog as never);
});

describe('ProjectCompileLogService', () => {
    describe('getProjectCompileLogs', () => {
        it('returns the logs of the project', async () => {
            const result = await service.getProjectCompileLogs(
                buildAccount(true),
                PROJECT_UUID,
                { page: 1, pageSize: 25 },
                { column: 'created_at', direction: 'desc' },
                { triggeredByUserUuids: [], source: null },
            );

            expect(result.data).toEqual([compileLog]);
            expect(projectCompileLogModel.getLogs).toHaveBeenCalledWith({
                organizationUuid: ORGANIZATION_UUID,
                projectUuid: PROJECT_UUID,
                paginateArgs: { page: 1, pageSize: 25 },
                sort: { column: 'created_at', direction: 'desc' },
                filters: { triggeredByUserUuids: [], source: null },
            });
        });

        it('throws a forbidden error when the user cannot view the project', async () => {
            await expect(
                service.getProjectCompileLogs(
                    buildAccount(false),
                    PROJECT_UUID,
                ),
            ).rejects.toThrowError(ForbiddenError);

            expect(projectCompileLogModel.getLogs).not.toHaveBeenCalled();
        });
    });

    describe('getProjectCompileLogByJob', () => {
        it('returns the log of the job', async () => {
            const result = await service.getProjectCompileLogByJob(
                buildAccount(true),
                PROJECT_UUID,
                JOB_UUID,
            );

            expect(result).toEqual(compileLog);
            expect(projectCompileLogModel.getByJob).toHaveBeenCalledWith(
                PROJECT_UUID,
                JOB_UUID,
            );
        });

        it('throws a not found error when the job has no log', async () => {
            projectCompileLogModel.getByJob.mockResolvedValue(
                undefined as never,
            );

            await expect(
                service.getProjectCompileLogByJob(
                    buildAccount(true),
                    PROJECT_UUID,
                    JOB_UUID,
                ),
            ).rejects.toThrowError(NotFoundError);
        });

        it('throws a forbidden error when the user cannot view the project', async () => {
            await expect(
                service.getProjectCompileLogByJob(
                    buildAccount(false),
                    PROJECT_UUID,
                    JOB_UUID,
                ),
            ).rejects.toThrowError(ForbiddenError);

            expect(projectCompileLogModel.getByJob).not.toHaveBeenCalled();
        });
    });
});
