import {
    ApiContentActionBody,
    ApiContentBulkActionBody,
    ApiContentResponse,
    ApiDeletedContentResponse,
    ApiErrorPayload,
    ApiPermanentlyDeleteContentBody,
    ApiRestoreContentBody,
    ApiSuccessEmpty,
    ContentActionDelete,
    ContentActionMove,
    ContentType,
    ParameterError,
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
import { ContentArgs } from '../../models/ContentModel/ContentModelTypes';
import { ContentBulkSoftDeleteResults } from '../../services/ContentService/ContentService';
import { allowApiKeyAuthentication, isAuthenticated } from '../authentication';
import { BaseController } from '../baseController';

@Route('/api/v2/content')
@Response<ApiErrorPayload>('default', 'Error')
@Tags('v2', 'Content')
export class ContentController extends BaseController {
    /**
     * Get content (charts, dashboards, spaces)
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Get('/')
    @OperationId('List content')
    async listContent(
        @Request() req: express.Request,
        @Query() projectUuids?: string[],
        @Query() spaceUuids?: string[],
        @Query() parentSpaceUuid?: string,
        @Query() contentTypes?: ContentType[],
        @Query() pageSize?: number,
        @Query() page?: number,
        @Query() search?: string,
        @Query() sortBy?: ContentArgs['sortBy'],
        @Query() sortDirection?: ContentArgs['sortDirection'],
    ): Promise<ApiContentResponse> {
        this.setStatus(200);
        return {
            status: 'ok',
            results: await this.services.getContentService().find(
                req.user!,
                {
                    projectUuids,
                    spaceUuids,
                    contentTypes,
                    search,
                },
                {
                    sortBy,
                    sortDirection,
                },
                {
                    page: page || 1,
                    pageSize: pageSize || 10,
                },
            ),
        };
    }

    /**
     * Move a single item (Chart, Dashboard, Space) to another space
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Post('/:projectUuid/move')
    @OperationId('Move content')
    @Tags('Content', 'Move content')
    async moveContent(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Body() body: ApiContentActionBody<ContentActionMove>,
    ): Promise<ApiSuccessEmpty> {
        this.setStatus(200);

        if (body.action.type !== 'move') {
            throw new ParameterError('Invalid action type');
        }

        await this.services
            .getContentService()
            .move(
                req.user!,
                projectUuid,
                body.item,
                body.action.targetSpaceUuid,
            );

        return { status: 'ok', results: undefined };
    }

    /**
     * Move multiple items (Charts, Dashboards, Spaces) to another space
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Post('/bulk-action/:projectUuid/move')
    @OperationId('Bulk move content')
    @Tags('Content', 'Bulk action', 'Move content')
    async bulkMoveContent(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Body() body: ApiContentBulkActionBody<ContentActionMove>,
    ): Promise<ApiSuccessEmpty> {
        this.setStatus(200);

        if (body.action.type !== 'move') {
            throw new ParameterError('Invalid action type');
        }

        await this.services
            .getContentService()
            .bulkMove(
                req.user!,
                projectUuid,
                body.content,
                body.action.targetSpaceUuid,
            );

        return { status: 'ok', results: undefined };
    }

    /**
     * Soft-delete a single item (Chart, Dashboard, Space) and move it to the
     * recycle bin. Data apps are not supported by the recycle bin in this
     * build.
     * @summary Delete content
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Post('/:projectUuid/delete')
    @OperationId('Delete content')
    @Tags('Content', 'Delete content')
    async deleteContent(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Body() body: ApiContentActionBody<ContentActionDelete>,
    ): Promise<ApiSuccessEmpty> {
        this.setStatus(200);

        if (body.action.type !== 'delete') {
            throw new ParameterError('Invalid action type');
        }

        await this.services
            .getContentService()
            .delete(req.user!, projectUuid, body.item);

        return { status: 'ok', results: undefined };
    }

    /**
     * Soft-delete multiple items (Charts, Dashboards, Spaces). Items the
     * caller has no access to are skipped and reported in the response.
     * @summary Bulk delete content
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Post('/bulk-action/:projectUuid/delete')
    @OperationId('Bulk delete content')
    @Tags('Content', 'Bulk action', 'Delete content')
    async bulkDeleteContent(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Body() body: ApiContentBulkActionBody<ContentActionDelete>,
    ): Promise<{
        status: 'ok';
        results: ContentBulkSoftDeleteResults;
    }> {
        this.setStatus(200);

        if (body.action.type !== 'delete') {
            throw new ParameterError('Invalid action type');
        }

        return {
            status: 'ok',
            results: await this.services
                .getContentService()
                .bulkDelete(req.user!, projectUuid, body.content),
        };
    }

    /**
     * Get the recycle bin (soft-deleted charts, dashboards, spaces) of the
     * given projects.
     * @summary List deleted content
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Get('/deleted')
    @OperationId('List deleted content')
    @Tags('Content', 'Delete content')
    async listDeletedContent(
        @Request() req: express.Request,
        @Query() projectUuids: string[],
        @Query() pageSize?: number,
        @Query() page?: number,
        @Query() search?: string,
        @Query() contentTypes?: ContentType[],
        @Query() deletedByUserUuids?: string[],
    ): Promise<ApiDeletedContentResponse> {
        this.setStatus(200);
        return {
            status: 'ok',
            results: await this.services
                .getContentService()
                .findDeleted(
                    req.user!,
                    {
                        projectUuids,
                        search,
                        contentTypes,
                        deletedByUserUuids,
                    },
                    {
                        page: page || 1,
                        pageSize: pageSize || 10,
                    },
                ),
        };
    }

    /**
     * Restore a soft-deleted item (chart, dashboard, space) from the recycle
     * bin.
     * @summary Restore content
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Post('/:projectUuid/restore')
    @OperationId('Restore content')
    @Tags('Content', 'Delete content')
    async restoreContent(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Body() body: ApiRestoreContentBody,
    ): Promise<ApiSuccessEmpty> {
        this.setStatus(200);
        await this.services
            .getContentService()
            .restoreContent(req.user!, projectUuid, body.item);
        return { status: 'ok', results: undefined };
    }

    /**
     * Permanently delete a soft-deleted item (chart, dashboard, space). The
     * row is physically removed from the database and cannot be restored
     * anymore.
     * @summary Permanently delete content
     */
    @Middlewares([allowApiKeyAuthentication, isAuthenticated])
    @SuccessResponse('200', 'Success')
    @Delete('/:projectUuid/permanent')
    @OperationId('Permanently delete content')
    @Tags('Content', 'Delete content')
    async permanentlyDeleteContent(
        @Request() req: express.Request,
        @Path() projectUuid: string,
        @Body() body: ApiPermanentlyDeleteContentBody,
    ): Promise<ApiSuccessEmpty> {
        this.setStatus(200);
        await this.services
            .getContentService()
            .permanentlyDeleteContent(req.user!, projectUuid, body.item);
        return { status: 'ok', results: undefined };
    }
}
