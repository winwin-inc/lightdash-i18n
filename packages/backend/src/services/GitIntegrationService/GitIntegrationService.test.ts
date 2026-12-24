import { Ability } from '@casl/ability';
import {
    DbtProjectType,
    OrganizationMemberRole,
    PossibleAbilities,
    SessionUser,
} from '@lightdash/common';
import { analyticsMock } from '../../analytics/LightdashAnalytics.mock';
import {
    deleteFile,
    getFileOrDirectory,
    listPullRequests,
    updateFile,
} from '../../clients/github/Github';
import { lightdashConfigMock } from '../../config/lightdashConfig.mock';
import { GithubAppInstallationsModel } from '../../models/GithubAppInstallations/GithubAppInstallationsModel';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { SavedChartModel } from '../../models/SavedChartModel';
import { SpaceModel } from '../../models/SpaceModel';
import { GitIntegrationService } from './GitIntegrationService';
import {
    CUSTOM_DIMENSION,
    CUSTOM_METRIC,
    EXPECTED_SCHEMA_YML_WITH_CUSTOM_DIMENSION,
    EXPECTED_SCHEMA_YML_WITH_CUSTOM_METRIC,
    GITHUB_APP_MODEL,
    GIT_DIRECTORY_RESPONSE,
    GIT_FILE_RESPONSE,
    GIT_PULL_REQUESTS,
    PROJECT_MODEL,
    SAVED_CHART_MODEL,
    SCHEMA_YML,
    SPACE_MODEL,
} from './GitIntegrationService.mock';

jest.mock('../../clients/github/Github.ts', () => ({
    getFileContent: jest.fn().mockImplementation(() => ({
        content: SCHEMA_YML,
        sha: 'sha',
    })),
    updateFile: jest.fn().mockImplementation(() => undefined),
    getOrRefreshToken: jest
        .fn()
        .mockImplementation(() =>
            Promise.resolve({ token: 'token', refreshToken: 'refresh' }),
        ),
    getFileOrDirectory: jest.fn().mockImplementation(() => GIT_FILE_RESPONSE),
    deleteFile: jest.fn().mockImplementation(() => undefined),
    listPullRequests: jest
        .fn()
        .mockImplementation(() => Promise.resolve(GIT_PULL_REQUESTS)),
}));

const buildUser = (
    canViewProject: boolean,
    canManageCustomSql: boolean,
): SessionUser =>
    ({
        userUuid: 'userUuid',
        email: 'email',
        firstName: 'John',
        lastName: 'Doe',
        isTrackingAnonymized: false,
        isMarketingOptedIn: false,
        isSetupComplete: true,
        userId: 0,
        role: OrganizationMemberRole.DEVELOPER,
        organizationUuid: 'organizationUuid',
        ability: new Ability<PossibleAbilities>([
            ...(canViewProject
                ? [{ subject: 'Project' as const, action: 'view' as const }]
                : []),
            ...(canManageCustomSql
                ? [{ subject: 'CustomSql' as const, action: 'manage' as const }]
                : []),
        ]),
        isActive: true,
        isTrialAccount: false,
        abilityRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
    } as SessionUser);

describe('GitIntegrationService', () => {
    const service = new GitIntegrationService({
        lightdashConfig: lightdashConfigMock,
        analytics: analyticsMock,
        savedChartModel: SAVED_CHART_MODEL as unknown as SavedChartModel,
        projectModel: PROJECT_MODEL as unknown as ProjectModel,
        spaceModel: SPACE_MODEL as unknown as SpaceModel,
        githubAppInstallationsModel:
            GITHUB_APP_MODEL as unknown as GithubAppInstallationsModel,
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    describe('updateFile', () => {
        it('should update the file for custom metrics', async () => {
            await service.updateFile({
                owner: 'owner',
                repo: 'repo',
                path: 'path',
                projectUuid: 'projectUuid',
                fieldType: 'customMetrics',
                fields: [CUSTOM_METRIC],
                branch: 'branch',
                token: 'token',
                quoteChar: `'`,
                mainBranch: 'main',
                type: DbtProjectType.GITHUB,
            });
            expect(updateFile).toHaveBeenCalledTimes(1);
            expect(updateFile).toHaveBeenCalledWith(
                expect.objectContaining({
                    content: EXPECTED_SCHEMA_YML_WITH_CUSTOM_METRIC,
                }),
            );
        });
        it('should update the file for custom dimensions', async () => {
            await service.updateFile({
                owner: 'owner',
                repo: 'repo',
                path: 'path',
                projectUuid: 'projectUuid',
                fieldType: 'customDimensions',
                fields: [CUSTOM_DIMENSION],
                branch: 'branch',
                token: 'token',
                quoteChar: `'`,
                mainBranch: 'main',
                type: DbtProjectType.GITHUB,
            });
            expect(updateFile).toHaveBeenCalledTimes(1);
            // @ts-expect-error
            expect(updateFile.mock.calls[0][0].content).toEqual(
                EXPECTED_SCHEMA_YML_WITH_CUSTOM_DIMENSION,
            );
        });
    });

    describe('listFiles', () => {
        it('should return the file content when the path points to a file', async () => {
            const result = await service.listFiles(
                buildUser(true, false),
                'projectUuid',
                'feature-branch',
                GIT_FILE_RESPONSE.path,
            );
            expect(result).toEqual(GIT_FILE_RESPONSE);
            expect(getFileOrDirectory).toHaveBeenCalledWith({
                owner: 'owner',
                repo: 'repo',
                branch: 'feature-branch',
                path: GIT_FILE_RESPONSE.path,
                token: 'token',
                hostDomain: undefined,
            });
        });

        it('should return the directory entries when the path points to a directory', async () => {
            (getFileOrDirectory as jest.Mock).mockImplementationOnce(
                () => GIT_DIRECTORY_RESPONSE,
            );
            const result = await service.listFiles(
                buildUser(true, false),
                'projectUuid',
                'feature-branch',
                'models/lightdash',
            );
            expect(result).toEqual(GIT_DIRECTORY_RESPONSE);
        });

        it('should forbid users that cannot view the project', async () => {
            await expect(
                service.listFiles(
                    buildUser(false, true),
                    'projectUuid',
                    'feature-branch',
                ),
            ).rejects.toThrow(
                expect.objectContaining({ name: 'ForbiddenError' }),
            );
        });
    });

    describe('deleteFile', () => {
        it('should delete the file on a feature branch', async () => {
            const result = await service.deleteFile(
                buildUser(true, true),
                'projectUuid',
                'feature-branch',
                {
                    path: GIT_FILE_RESPONSE.path,
                    sha: GIT_FILE_RESPONSE.sha,
                },
            );
            expect(result).toEqual({ deleted: true });
            expect(deleteFile).toHaveBeenCalledWith({
                owner: 'owner',
                repo: 'repo',
                path: GIT_FILE_RESPONSE.path,
                sha: GIT_FILE_RESPONSE.sha,
                branch: 'feature-branch',
                message: `Delete ${GIT_FILE_RESPONSE.path}`,
                token: 'token',
                hostDomain: undefined,
            });
        });

        it('should refuse to delete from the branch the project is deployed from', async () => {
            await expect(
                service.deleteFile(
                    buildUser(true, true),
                    'projectUuid',
                    'main',
                    {
                        path: GIT_FILE_RESPONSE.path,
                        sha: GIT_FILE_RESPONSE.sha,
                    },
                ),
            ).rejects.toThrow(
                expect.objectContaining({ name: 'ForbiddenError' }),
            );
            expect(deleteFile).not.toHaveBeenCalled();
        });

        it('should forbid users that cannot manage custom sql', async () => {
            await expect(
                service.deleteFile(
                    buildUser(true, false),
                    'projectUuid',
                    'feature-branch',
                    {
                        path: GIT_FILE_RESPONSE.path,
                        sha: GIT_FILE_RESPONSE.sha,
                    },
                ),
            ).rejects.toThrow(
                expect.objectContaining({ name: 'ForbiddenError' }),
            );
            expect(deleteFile).not.toHaveBeenCalled();
        });
    });

    describe('listPullRequests', () => {
        it('should list only the write-back pull requests, newest first', async () => {
            const result = await service.listPullRequests(
                buildUser(true, false),
                'projectUuid',
            );
            expect(listPullRequests).toHaveBeenCalledTimes(1);
            expect(result).toEqual([
                GIT_PULL_REQUESTS[1],
                GIT_PULL_REQUESTS[0],
            ]);
        });

        it('should forbid users that cannot view the project', async () => {
            await expect(
                service.listPullRequests(buildUser(false, true), 'projectUuid'),
            ).rejects.toThrow(
                expect.objectContaining({ name: 'ForbiddenError' }),
            );
        });
    });
});
