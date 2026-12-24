import {
    type CompilationLogStatus,
    type CompilationSource,
    type ProjectCompileLogReport,
} from '@lightdash/common';
import { Knex } from 'knex';

export const ProjectCompileLogTableName = 'project_compile_log';

export type DbProjectCompileLog = {
    project_compile_log_id: string;
    project_uuid: string;
    job_uuid: string | null;
    user_uuid: string | null;
    organization_uuid: string;
    created_at: Date;
    compilation_source: CompilationSource;
    status: CompilationLogStatus;
    dbt_connection_type: string | null;
    request_method: string | null;
    warehouse_type: string | null;
    report: ProjectCompileLogReport | null;
};

export type DbProjectCompileLogInsert = Omit<
    DbProjectCompileLog,
    'project_compile_log_id' | 'created_at'
> & {
    project_compile_log_id?: string;
    created_at?: Date;
};

export type ProjectCompileLogTable = Knex.CompositeTableType<
    DbProjectCompileLog,
    DbProjectCompileLogInsert
>;
