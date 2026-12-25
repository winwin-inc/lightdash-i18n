import { type KnexPaginatedData } from './knex-paginate';

/**
 * Sources of a server side dbt compilation.
 *
 * Only sources that actually exist in this codebase are listed. Each value
 * maps to a real call path (see `packages/backend/src/services/ProjectService/ProjectService.ts`):
 *
 * - `refresh_dbt`: `POST /api/v1/projects/{projectUuid}/refresh`
 *   (`projectController.refresh`) -> `ProjectService.scheduleCompileProject`
 *   -> `SchedulerClient.compileProject` -> `SchedulerTask.compileProject`
 *   -> `ProjectService.compileProject`. Triggered by the web app refresh
 *   button and by the CLI (`lightdash refresh`, request method `CLI`).
 * - `project_connection_form`: saving the project settings / warehouse
 *   connection form -> `ProjectService.updateProjectInProject`
 *   -> `SchedulerClient.testAndCompileProject`
 *   -> `SchedulerTask.testAndCompileProject`
 *   -> `ProjectService.testAndCompileProject`.
 * - `create_project`: creating a project (or a developer preview) that is
 *   compiled right after creation ->
 *   `ProjectService.createProjectWithCompile` / `ProjectService.createPreview`.
 * - `initial_setup`: the first compile of a project during instance setup
 *   (`InstanceConfigurationService.setupInstance`).
 */
export type CompilationSource =
    | 'refresh_dbt'
    | 'project_connection_form'
    | 'create_project'
    | 'initial_setup';

export type CompilationLogStatus = 'success' | 'error';

/**
 * Minimal summary of a compilation. Fields are nullable because not every
 * compilation path exposes the same information (eg: a project that does not
 * exist yet cannot be reported).
 */
export type ProjectCompileLogReport = {
    errorMessage: string | null;
    modelsCount: number | null;
    modelsWithErrorsCount: number | null;
};

export type ProjectCompileLog = {
    projectCompileLogId: string;
    projectUuid: string;
    jobUuid: string | null;
    userUuid: string | null;
    userName: string | null;
    organizationUuid: string;
    createdAt: Date;
    compilationSource: CompilationSource;
    status: CompilationLogStatus;
    dbtConnectionType: string | null;
    requestMethod: string | null;
    warehouseType: string | null;
    report: ProjectCompileLogReport | null;
};

export type ProjectCompileLogInsert = {
    organizationUuid: string;
    projectUuid: string;
    jobUuid: string | null;
    userUuid: string | null;
    compilationSource: CompilationSource;
    status: CompilationLogStatus;
    dbtConnectionType: string | null;
    requestMethod: string | null;
    warehouseType: string | null;
    report: ProjectCompileLogReport | null;
};

export type ProjectCompileLogFilters = {
    triggeredByUserUuids: string[];
    source: CompilationSource | null;
};

export type ProjectCompileLogSortColumn = 'created_at' | 'compilation_source';

export type ProjectCompileLogSort = {
    column: ProjectCompileLogSortColumn;
    direction: 'asc' | 'desc';
};

export type ApiProjectCompileLogsResults = KnexPaginatedData<
    ProjectCompileLog[]
>;

export type ApiProjectCompileLogsResponse = {
    status: 'ok';
    results: ApiProjectCompileLogsResults;
};

export type ApiProjectCompileLogResponse = {
    status: 'ok';
    results: {
        log: ProjectCompileLog;
    };
};
