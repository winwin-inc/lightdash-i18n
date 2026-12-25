import {
    type KnexPaginateArgs,
    type KnexPaginatedData,
    type ProjectCompileLog,
    type ProjectCompileLogFilters,
    type ProjectCompileLogInsert,
    type ProjectCompileLogSort,
} from '@lightdash/common';
import { type Knex } from 'knex';
import {
    type DbProjectCompileLog,
    ProjectCompileLogTableName,
} from '../database/entities/projectCompileLog';
import KnexPaginate from '../database/pagination';

type DbProjectCompileLogRow = DbProjectCompileLog & {
    user_first_name: string | null;
    user_last_name: string | null;
};

export class ProjectCompileLogModel {
    private database: Knex;

    constructor(args: { database: Knex }) {
        this.database = args.database;
    }

    async insert(data: ProjectCompileLogInsert): Promise<string> {
        const [row] = await this.database(ProjectCompileLogTableName)
            .insert({
                organization_uuid: data.organizationUuid,
                project_uuid: data.projectUuid,
                job_uuid: data.jobUuid,
                user_uuid: data.userUuid,
                compilation_source: data.compilationSource,
                status: data.status,
                dbt_connection_type: data.dbtConnectionType,
                request_method: data.requestMethod,
                warehouse_type: data.warehouseType,
                report: data.report,
            })
            .returning('project_compile_log_id');

        return row.project_compile_log_id;
    }

    async getLogs({
        organizationUuid,
        projectUuid,
        paginateArgs,
        sort,
        filters,
    }: {
        organizationUuid: string;
        projectUuid: string;
        paginateArgs?: KnexPaginateArgs;
        sort?: ProjectCompileLogSort;
        filters?: ProjectCompileLogFilters;
    }): Promise<KnexPaginatedData<ProjectCompileLog[]>> {
        let baseQuery = this.database(ProjectCompileLogTableName)
            .leftJoin(
                'users',
                'project_compile_log.user_uuid',
                'users.user_uuid',
            )
            .where('project_compile_log.organization_uuid', organizationUuid)
            .where('project_compile_log.project_uuid', projectUuid)
            .select(
                'project_compile_log.project_compile_log_id',
                'project_compile_log.project_uuid',
                'project_compile_log.job_uuid',
                'project_compile_log.user_uuid',
                'project_compile_log.organization_uuid',
                'project_compile_log.created_at',
                'project_compile_log.compilation_source',
                'project_compile_log.status',
                'project_compile_log.dbt_connection_type',
                'project_compile_log.request_method',
                'project_compile_log.warehouse_type',
                'project_compile_log.report',
                'users.first_name as user_first_name',
                'users.last_name as user_last_name',
            );

        if (filters) {
            if (filters.triggeredByUserUuids.length > 0) {
                baseQuery = baseQuery.whereIn(
                    'project_compile_log.user_uuid',
                    filters.triggeredByUserUuids,
                );
            }
            if (filters.source !== null) {
                baseQuery = baseQuery.where(
                    'project_compile_log.compilation_source',
                    filters.source,
                );
            }
        }

        baseQuery = baseQuery.orderBy(
            `project_compile_log.${sort?.column ?? 'created_at'}`,
            sort?.direction ?? 'desc',
        );

        const { pagination, data } = await KnexPaginate.paginate(
            baseQuery,
            paginateArgs,
        );

        return {
            pagination,
            data: (data as unknown as DbProjectCompileLogRow[]).map(
                this.mapRow,
            ),
        };
    }

    async getByJob(
        projectUuid: string,
        jobUuid: string,
    ): Promise<ProjectCompileLog | undefined> {
        const row = await this.database(ProjectCompileLogTableName)
            .leftJoin(
                'users',
                'project_compile_log.user_uuid',
                'users.user_uuid',
            )
            .where('project_compile_log.project_uuid', projectUuid)
            .where('project_compile_log.job_uuid', jobUuid)
            .select(
                'project_compile_log.project_compile_log_id',
                'project_compile_log.project_uuid',
                'project_compile_log.job_uuid',
                'project_compile_log.user_uuid',
                'project_compile_log.organization_uuid',
                'project_compile_log.created_at',
                'project_compile_log.compilation_source',
                'project_compile_log.status',
                'project_compile_log.dbt_connection_type',
                'project_compile_log.request_method',
                'project_compile_log.warehouse_type',
                'project_compile_log.report',
                'users.first_name as user_first_name',
                'users.last_name as user_last_name',
            )
            .first();

        return row
            ? this.mapRow(row as unknown as DbProjectCompileLogRow)
            : undefined;
    }

    // eslint-disable-next-line class-methods-use-this
    private mapRow(row: DbProjectCompileLogRow): ProjectCompileLog {
        const userName = [row.user_first_name, row.user_last_name]
            .filter((part) => !!part)
            .join(' ');

        return {
            projectCompileLogId: row.project_compile_log_id,
            projectUuid: row.project_uuid,
            jobUuid: row.job_uuid,
            userUuid: row.user_uuid,
            userName: userName.length > 0 ? userName : null,
            organizationUuid: row.organization_uuid,
            createdAt: row.created_at,
            compilationSource: row.compilation_source,
            status: row.status,
            dbtConnectionType: row.dbt_connection_type,
            requestMethod: row.request_method,
            warehouseType: row.warehouse_type,
            report: row.report,
        };
    }
}
