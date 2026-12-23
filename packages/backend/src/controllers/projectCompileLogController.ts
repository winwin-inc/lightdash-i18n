import {
    ApiErrorPayload,
    type ApiProjectCompileLogResponse,
    type ApiProjectCompileLogsResponse,
    type CompilationSource,
    type KnexPaginateArgs,
} from '@lightdash/common';
import {
    Get,
    Middlewares,
    OperationId,
    Path,
    Query,
    Request,
    Response,
    Route,
    SuccessResponse,
    Tags,
} from '@tsoa/runtime';
import express from 'express';
import { allowApiKeyAuthentication, isAuthenticated } from './authentication';
import { BaseController } from './baseController';

@Route('/api/v1/projects/{projectUuid}/compile-logs')
@Response<ApiErrorPayload>('default', 'Error')
@Tags('Projects')
export class ProjectCompileLogController extends BaseController {
    /**
     * Get the dbt compilation logs of a project
     * @summary Get project compilation logs
     * @param projectUuid The uuid of the project
     * @param pageSize number of items per page
     * @param page number of page
     * @param sortBy column to sort by
     * @param sortDirection sort direction (asc or desc)
     * @param triggeredByUserUuids filter by triggered user UUIDs (comma-separated)
     * @param source filter by compilation source
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Get()
    @OperationId('getProjectCompileLogs')
    async getProjectCompileLogs(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Query() pageSize?: number,
        @Query() page?: number,
        @Query() sortBy?: 'created_at' | 'compilation_source',
        @Query() sortDirection?: 'asc' | 'desc',
        @Query() triggeredByUserUuids?: string,
        @Query() source?: CompilationSource,
    ): Promise<ApiProjectCompileLogsResponse> {
        this.setStatus(200);

        let paginateArgs: KnexPaginateArgs | undefined;
        if (pageSize && page) {
            paginateArgs = {
                page,
                pageSize,
            };
        }
        const sort = sortBy
            ? { column: sortBy, direction: sortDirection ?? 'desc' }
            : undefined;
        const filters = {
            triggeredByUserUuids: triggeredByUserUuids
                ? triggeredByUserUuids
                      .split(',')
                      .map((userUuid) => userUuid.trim())
                      .filter((userUuid) => userUuid.length > 0)
                : [],
            source: source ?? null,
        };

        return {
            status: 'ok',
            results: await req.services
                .getProjectCompileLogService()
                .getProjectCompileLogs(
                    req.account!,
                    projectUuid,
                    paginateArgs,
                    sort,
                    filters,
                ),
        };
    }

    /**
     * Get a single dbt compilation log of a project
     * @summary Get project compilation log by job uuid
     * @param req express request
     * @param projectUuid The uuid of the project
     * @param jobUuid The uuid of the compilation job
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Get('{jobUuid}')
    @OperationId('getProjectCompileLogByJob')
    async getProjectCompileLogByJob(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Path() jobUuid: string,
    ): Promise<ApiProjectCompileLogResponse> {
        this.setStatus(200);

        return {
            status: 'ok',
            results: {
                log: await req.services
                    .getProjectCompileLogService()
                    .getProjectCompileLogByJob(
                        req.account!,
                        projectUuid,
                        jobUuid,
                    ),
            },
        };
    }
}
