import { Ability } from '@casl/ability';
import {
    ForbiddenError,
    type PossibleAbilities,
    type ProjectDefaults,
    type SessionUser,
} from '@lightdash/common';
import { analyticsMock } from '../../analytics/LightdashAnalytics.mock';
import { lightdashConfigMock } from '../../config/lightdashConfig.mock';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { ProjectService } from './ProjectService';
import {
    buildAccount,
    defaultProject,
    projectSummary,
    user,
} from './ProjectService.mock';

// Avoid loading the real warehouses package (it pulls in native modules that
// fail to load in this environment).
jest.mock('@lightdash/warehouses', () => ({
    SshTunnel: jest.fn(() => ({
        connect: jest.fn(),
        disconnect: jest.fn(),
    })),
}));

const { projectUuid } = defaultProject;

const projectModel = {
    getSummary: jest.fn(async () => projectSummary),
    findProjectDefaults: jest.fn(async (): Promise<ProjectDefaults | null> => null),
    updateProjectDefaults: jest.fn(async () => undefined),
};

const getMockedProjectService = () =>
    new ProjectService({
        lightdashConfig: lightdashConfigMock,
        analytics: analyticsMock,
        projectModel: projectModel as unknown as ProjectModel,
    } as unknown as ConstructorParameters<typeof ProjectService>[0]);

const userWithoutProjectAbilities: SessionUser = {
    ...user,
    ability: new Ability<PossibleAbilities>([]),
};

describe('ProjectService project defaults', () => {
    const service = getMockedProjectService();

    beforeEach(() => {
        jest.clearAllMocks();
        projectModel.getSummary.mockResolvedValue(projectSummary);
        projectModel.findProjectDefaults.mockResolvedValue(null);
        projectModel.updateProjectDefaults.mockResolvedValue(undefined);
    });

    describe('getProjectDefaults', () => {
        test('should return null when no defaults are stored', async () => {
            const result = await service.getProjectDefaults(
                projectUuid,
                buildAccount(),
            );

            expect(result).toBeNull();
            expect(projectModel.findProjectDefaults).toHaveBeenCalledWith(
                projectUuid,
            );
        });

        test('should return the stored defaults', async () => {
            const defaults: ProjectDefaults = {
                case_sensitive: false,
                column_totals: false,
            };
            projectModel.findProjectDefaults.mockResolvedValue(defaults);

            const result = await service.getProjectDefaults(
                projectUuid,
                buildAccount(),
            );

            expect(result).toEqual(defaults);
        });

        test('should throw ForbiddenError when the user cannot view the project', async () => {
            const account = buildAccount();
            account.user.ability = new Ability<PossibleAbilities>([]);

            await expect(
                service.getProjectDefaults(projectUuid, account),
            ).rejects.toThrowError(ForbiddenError);
            expect(projectModel.findProjectDefaults).not.toHaveBeenCalled();
        });    });

    describe('replaceProjectDefaults', () => {
        test('should replace the defaults for a user with project update rights', async () => {
            const defaults: ProjectDefaults = {
                case_sensitive: true,
                column_totals: false,
            };

            await service.replaceProjectDefaults({
                user,
                projectUuid,
                defaults,
            });

            expect(projectModel.updateProjectDefaults).toHaveBeenCalledWith(
                projectUuid,
                defaults,
            );
        });

        test('should throw ForbiddenError when the user cannot update the project', async () => {
            await expect(
                service.replaceProjectDefaults({
                    user: userWithoutProjectAbilities,
                    projectUuid,
                    defaults: { case_sensitive: true },
                }),
            ).rejects.toThrowError(ForbiddenError);
            expect(projectModel.updateProjectDefaults).not.toHaveBeenCalled();
        });
    });
});
