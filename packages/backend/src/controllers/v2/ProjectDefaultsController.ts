import {
    ApiErrorPayload,
    ApiSuccess,
    type ProjectDefaults,
} from '@lightdash/common';
import {
    Body,
    Get,
    Middlewares,
    OperationId,
    Path,
    Put,
    Request,
    Response,
    Route,
    SuccessResponse,
    Tags,
} from '@tsoa/runtime';
import express from 'express';
import {
    allowApiKeyAuthentication,
    isAuthenticated,
    unauthorisedInDemo,
} from '../authentication';
import { BaseController } from '../baseController';

/**
 * Project wide default settings.
 *
 * NOTE: this fork only persists and exposes these values — the query
 * pipeline does not read them yet, so they do not change any query
 * behaviour. See `docs/features/project-defaults-api.md`.
 */
@Route('/api/v2/projects/{projectUuid}/defaults')
@Response<ApiErrorPayload>('default', 'Error')
@Tags('v2', 'Projects')
export class ProjectDefaultsController extends BaseController {
    /**
     * Get the project defaults configuration.
     * @summary Get project defaults
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Get('/')
    @OperationId('getProjectDefaults')
    async getProjectDefaults(
        @Path() projectUuid: string,
        @Request() req: express.Request,
    ): Promise<ApiSuccess<ProjectDefaults | null>> {
        const defaults = await this.services
            .getProjectService()
            .getProjectDefaults(projectUuid, req.account!);

        return {
            status: 'ok',
            results: defaults,
        };
    }

    /**
     * Replace the project defaults configuration.
     * @summary Replace project defaults
     */
    @Middlewares([
        allowApiKeyAuthentication,
        isAuthenticated,
        unauthorisedInDemo,
    ])
    @SuccessResponse('200', 'Success')
    @Put('/')
    @OperationId('replaceProjectDefaults')
    async replaceProjectDefaults(
        @Path() projectUuid: string,
        @Request() req: express.Request,
        @Body() defaults: ProjectDefaults,
    ): Promise<ApiSuccess<undefined>> {
        await this.services.getProjectService().replaceProjectDefaults({
            user: req.user!,
            projectUuid,
            defaults,
        });

        return {
            status: 'ok',
            results: undefined,
        };
    }
}
