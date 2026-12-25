import { subject } from '@casl/ability';
import {
    ForbiddenError,
    NotFoundError,
    type Account,
    type CompilationSource,
    type KnexPaginateArgs,
    type KnexPaginatedData,
    type ProjectCompileLog,
    type ProjectCompileLogSort,
} from '@lightdash/common';
import { ProjectCompileLogModel } from '../../models/ProjectCompileLogModel';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { BaseService } from '../BaseService';

type ProjectCompileLogServiceArguments = {
    projectCompileLogModel: ProjectCompileLogModel;
    projectModel: ProjectModel;
};

export class ProjectCompileLogService extends BaseService {
    private readonly projectCompileLogModel: ProjectCompileLogModel;

    private readonly projectModel: ProjectModel;

    constructor({
        projectCompileLogModel,
        projectModel,
    }: ProjectCompileLogServiceArguments) {
        super({ serviceName: 'ProjectCompileLogService' });
        this.projectCompileLogModel = projectCompileLogModel;
        this.projectModel = projectModel;
    }

    /**
     * Anyone that can view the project can see its compilation logs.
     */
    private async assertCanViewProject(
        account: Account,
        projectUuid: string,
    ): Promise<{ organizationUuid: string }> {
        const project = await this.projectModel.getSummary(projectUuid);
        const ability = this.createAuditedAbility(account);
        if (ability.cannot('view', subject('Project', project))) {
            throw new ForbiddenError();
        }
        return { organizationUuid: project.organizationUuid };
    }

    async getProjectCompileLogs(
        account: Account,
        projectUuid: string,
        paginateArgs?: KnexPaginateArgs,
        sort?: ProjectCompileLogSort,
        filters?: {
            triggeredByUserUuids: string[];
            source: CompilationSource | null;
        },
    ): Promise<KnexPaginatedData<ProjectCompileLog[]>> {
        const { organizationUuid } = await this.assertCanViewProject(
            account,
            projectUuid,
        );

        return this.projectCompileLogModel.getLogs({
            organizationUuid,
            projectUuid,
            paginateArgs,
            sort,
            filters,
        });
    }

    async getProjectCompileLogByJob(
        account: Account,
        projectUuid: string,
        jobUuid: string,
    ): Promise<ProjectCompileLog> {
        await this.assertCanViewProject(account, projectUuid);

        const log = await this.projectCompileLogModel.getByJob(
            projectUuid,
            jobUuid,
        );
        if (!log) {
            throw new NotFoundError('Compilation log not found');
        }
        return log;
    }
}
