import {
    AdditionalMetric,
    ApiErrorPayload,
    ApiGitFileDeletedResponse,
    ApiGitFileOrDirectoryResponse,
    ApiGitPullRequestsResponse,
    CustomDimension,
    PullRequestCreated,
} from '@lightdash/common';
import {
    Body,
    Delete,
    Get,
    Hidden,
    Middlewares,
    OperationId,
    Path,
    Post,
    Query,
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
} from './authentication';
import { BaseController } from './baseController';

@Route('/api/v1/projects/{projectUuid}/git-integration')
@Response<ApiErrorPayload>('default', 'Error')
@Tags('Git Integration')
export class GitIntegrationController extends BaseController {
    @Middlewares([
        allowApiKeyAuthentication,
        isAuthenticated,
        unauthorisedInDemo,
    ])
    @Middlewares([
        allowApiKeyAuthentication,
        isAuthenticated,
        unauthorisedInDemo,
    ])
    @SuccessResponse('200', 'Success')
    @Post('/pull-requests/custom-metrics')
    @OperationId('CreatePullRequestForCustomMetrics')
    async CreatePullRequestForCustomMetrics(
        @Path() projectUuid: string,
        @Body()
        body: {
            customMetrics: AdditionalMetric[];
            quoteChar?: `"` | `'`; // to be used in the yml dump options
        },
        @Request() req: express.Request,
    ): Promise<{ status: 'ok'; results: PullRequestCreated }> {
        this.setStatus(200);
        return {
            status: 'ok',
            results: await this.services
                .getGitIntegrationService()
                .createPullRequest(
                    req.user!,
                    projectUuid,
                    body.quoteChar || '"',
                    {
                        type: 'customMetrics',
                        fields: body.customMetrics,
                    },
                ),
        };
    }

    @Middlewares([
        allowApiKeyAuthentication,
        isAuthenticated,
        unauthorisedInDemo,
    ])
    @SuccessResponse('200', 'Success')
    @Post('/pull-requests/custom-dimensions')
    @OperationId('CreatePullRequestForCustomDimensions')
    async CreatePullRequestForCustomDimensions(
        @Path() projectUuid: string,
        @Body()
        body: {
            customDimensions: CustomDimension[];
            quoteChar?: `"` | `'`; // to be used in the yml dump options
        },
        @Request() req: express.Request,
    ): Promise<{ status: 'ok'; results: PullRequestCreated }> {
        this.setStatus(200);
        return {
            status: 'ok',
            results: await this.services
                .getGitIntegrationService()
                .createPullRequest(
                    req.user!,
                    projectUuid,
                    body.quoteChar || '"',
                    {
                        type: 'customDimensions',
                        fields: body.customDimensions,
                    },
                ),
        };
    }

    @Middlewares([isAuthenticated, unauthorisedInDemo])
    @SuccessResponse('200')
    @Get('/branches')
    @Hidden()
    @OperationId('listBranches')
    async listBranches(
        @Request() req: express.Request,
        @Path() projectUuid: string,
    ): Promise<{
        status: 'ok';
        results: Array<string>;
    }> {
        this.setStatus(200);

        return {
            status: 'ok',
            results: await this.services
                .getGitIntegrationService()
                .getBranches(req.user!, projectUuid),
        };
    }

    /**
     * Read a path of the connected repository on a branch. Returns the file
     * content when the path points to a file, or the directory entries when
     * it points to a directory (an empty path lists the repository root).
     * @summary List repo files
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Get('/branches/{branch}/files')
    @OperationId('listGitFiles')
    async listGitFiles(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Path() branch: string,
        @Query() path?: string,
    ): Promise<ApiGitFileOrDirectoryResponse> {
        this.setStatus(200);
        return {
            status: 'ok',
            results: await this.services
                .getGitIntegrationService()
                .listFiles(req.user!, projectUuid, branch, path),
        };
    }

    /**
     * Delete a file of the connected repository on a branch. Deletes on the
     * branch the project is deployed from are refused; use a feature branch
     * and land the change through a pull request.
     * @summary Delete repo file
     */
    @Middlewares([
        allowApiKeyAuthentication,
        isAuthenticated,
        unauthorisedInDemo,
    ])
    @SuccessResponse('200', 'Success')
    @Delete('/branches/{branch}/files')
    @OperationId('deleteGitFile')
    async deleteGitFile(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Path() branch: string,
        @Body()
        body: {
            path: string;
            sha: string;
            message?: string;
        },
    ): Promise<ApiGitFileDeletedResponse> {
        this.setStatus(200);
        return {
            status: 'ok',
            results: await this.services
                .getGitIntegrationService()
                .deleteFile(req.user!, projectUuid, branch, body),
        };
    }

    /**
     * List the pull requests opened by Lightdash write-backs for the
     * connected repository.
     * @summary List pull requests
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Get('/pull-requests')
    @OperationId('listPullRequests')
    async listPullRequests(
        @Request() req: express.Request,
        @Path() projectUuid: string,
    ): Promise<ApiGitPullRequestsResponse> {
        this.setStatus(200);
        return {
            status: 'ok',
            results: await this.services
                .getGitIntegrationService()
                .listPullRequests(req.user!, projectUuid),
        };
    }
}
