/**
 * Route level tests for the v2 endpoints added to close the upstream 2.57
 * gap list (see `docs/v2/v2-api-gaps.md`):
 *
 * - content recycle bin: delete / bulk delete / list deleted / restore / permanent
 * - query history and field value search
 * - project defaults
 *
 * The generated TSOA routes are booted with a stubbed service repository, so
 * these tests cover route registration, query/body parsing and the response
 * envelope; the behaviour itself is covered by the service/model unit tests.
 */
import express, { type Express } from 'express';
import { request as httpRequest } from 'http';
import type { Server } from 'http';
import { RegisterRoutes } from '../generated/routes';

jest.mock('../controllers/authentication', () => {
    const actual = jest.requireActual('../controllers/authentication');
    return {
        ...actual,
        allowApiKeyAuthentication: (
            req: unknown,
            res: unknown,
            next: express.NextFunction,
        ) => next(),
        isAuthenticated: (
            req: unknown,
            res: unknown,
            next: express.NextFunction,
        ) => next(),
        unauthorisedInDemo: (
            req: unknown,
            res: unknown,
            next: express.NextFunction,
        ) => next(),
    };
});

// The generated routes pull in every controller (and therefore every model).
jest.mock('bcrypt', () => ({
    __esModule: true,
    default: {
        compareSync: () => false,
        hashSync: () => 'hashed',
        genSaltSync: () => 'salt',
    },
    compareSync: () => false,
    hashSync: () => 'hashed',
    genSaltSync: () => 'salt',
}));

const PROJECT_UUID = 'project-uuid';

const contentService = {
    delete: jest.fn(),
    bulkDelete: jest.fn(),
    findDeleted: jest.fn(),
    restoreContent: jest.fn(),
    permanentlyDeleteContent: jest.fn(),
};

const asyncQueryService = {
    getQueryHistoryList: jest.fn(),
    executeAsyncFieldValueSearch: jest.fn(),
};

const projectService = {
    getProjectDefaults: jest.fn(),
    replaceProjectDefaults: jest.fn(),
};

const startApp = async (): Promise<{ server: Server; url: string }> => {
    const app: Express = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const user = { userUuid: 'user-uuid', isActive: true };
        req.user = user as never;
        req.account = user as never;
        (req as { isAuthenticated?: () => boolean }).isAuthenticated = () =>
            true;
        req.services = {
            getContentService: () => contentService,
            getAsyncQueryService: () => asyncQueryService,
            getProjectService: () => projectService,
        } as never;
        next();
    });
    RegisterRoutes(app);
    app.use(
        (
            err: { status?: number; message?: string },
            _req: express.Request,
            res: express.Response,
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            _next: express.NextFunction,
        ) => {
            res.status(err.status ?? 500).json({ message: err.message });
        },
    );
    const server = app.listen(0);
    await new Promise<void>((resolve) => {
        server.once('listening', () => resolve());
    });
    const address = server.address();
    if (typeof address === 'string' || address === null) {
        throw new Error('expected a tcp listener');
    }
    return { server, url: `http://127.0.0.1:${address.port}` };
};

type HttpResponse = { status: number; body: unknown };

const call = async (
    url: string,
    options: {
        method: 'GET' | 'POST' | 'PUT' | 'DELETE';
        path: string;
        body?: unknown;
    },
): Promise<HttpResponse> => {
    const { hostname, port } = new URL(url);
    const payload = options.body ? JSON.stringify(options.body) : undefined;
    return new Promise<HttpResponse>((resolve, reject) => {
        const req = httpRequest(
            {
                hostname,
                port: Number(port),
                path: options.path,
                method: options.method,
                headers: payload
                    ? {
                          'content-type': 'application/json',
                          'content-length': Buffer.byteLength(payload),
                      }
                    : undefined,
            },
            (res) => {
                let text = '';
                res.on('data', (chunk: Buffer) => {
                    text += chunk.toString();
                });
                res.on('end', () => {
                    let body: unknown = text;
                    try {
                        body = JSON.parse(text);
                    } catch {
                        body = text;
                    }
                    resolve({ status: res.statusCode ?? 0, body });
                });
            },
        );
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
};

describe('v2 gap endpoints - route level', () => {
    let server: Server;
    let url: string;

    beforeAll(async () => {
        ({ server, url } = await startApp());
    });

    afterAll(async () => {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('content recycle bin', () => {
        it('POST /content/{projectUuid}/delete soft deletes a content item', async () => {
            contentService.delete.mockResolvedValue(undefined);

            const response = await call(url, {
                method: 'POST',
                path: `/api/v2/content/${PROJECT_UUID}/delete`,
                body: {
                    item: {
                        uuid: 'chart-uuid',
                        contentType: 'chart',
                        source: 'dbt_explore',
                    },
                    action: { type: 'delete' },
                },
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                status: 'ok',
                results: undefined,
            });
            expect(contentService.delete).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                expect.objectContaining({ uuid: 'chart-uuid' }),
            );
        });

        it('POST /content/bulk-action/{projectUuid}/delete reports skipped items', async () => {
            contentService.bulkDelete.mockResolvedValue({
                deletedCount: 1,
                skipped: [
                    { uuid: 'chart-2', contentType: 'chart', reason: 'no access' },
                ],
            });

            const response = await call(url, {
                method: 'POST',
                path: `/api/v2/content/bulk-action/${PROJECT_UUID}/delete`,
                body: {
                    content: [
                        {
                            uuid: 'chart-1',
                            contentType: 'chart',
                            source: 'dbt_explore',
                        },
                        {
                            uuid: 'chart-2',
                            contentType: 'chart',
                            source: 'dbt_explore',
                        },
                    ],
                    action: { type: 'delete' },
                },
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual(
                expect.objectContaining({
                    status: 'ok',
                    results: expect.objectContaining({ deletedCount: 1 }),
                }),
            );
        });

        it('GET /content/deleted lists the recycle bin', async () => {
            contentService.findDeleted.mockResolvedValue({
                data: [],
                pagination: {
                    page: 1,
                    pageSize: 25,
                    totalPageCount: 0,
                    totalResults: 0,
                },
            });

            const response = await call(url, {
                method: 'GET',
                path: `/api/v2/content/deleted?projectUuids=${PROJECT_UUID}&page=1&pageSize=25&contentTypes=chart`,
            });

            expect(response.status).toBe(200);
            expect(contentService.findDeleted).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                expect.objectContaining({ projectUuids: [PROJECT_UUID] }),
                { page: 1, pageSize: 25 },
            );
        });

        it('POST /content/{projectUuid}/restore restores a content item', async () => {
            contentService.restoreContent.mockResolvedValue(undefined);

            const response = await call(url, {
                method: 'POST',
                path: `/api/v2/content/${PROJECT_UUID}/restore`,
                body: { item: { uuid: 'chart-uuid', contentType: 'chart' } },
            });

            expect(response.status).toBe(200);
            expect(contentService.restoreContent).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                { uuid: 'chart-uuid', contentType: 'chart' },
            );
        });

        it('DELETE /content/{projectUuid}/permanent deletes a soft deleted item', async () => {
            contentService.permanentlyDeleteContent.mockResolvedValue(undefined);

            const response = await call(url, {
                method: 'DELETE',
                path: `/api/v2/content/${PROJECT_UUID}/permanent`,
                body: { item: { uuid: 'chart-uuid', contentType: 'chart' } },
            });

            expect(response.status).toBe(200);
            expect(
                contentService.permanentlyDeleteContent,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                { uuid: 'chart-uuid', contentType: 'chart' },
            );
        });
    });

    describe('query history and field values', () => {
        it('GET /projects/{uuid}/query/history returns the paginated history', async () => {
            asyncQueryService.getQueryHistoryList.mockResolvedValue({
                data: [],
                pagination: {
                    page: 1,
                    pageSize: 25,
                    totalPageCount: 0,
                    totalResults: 0,
                },
            });

            const response = await call(url, {
                method: 'GET',
                path: `/api/v2/projects/${PROJECT_UUID}/query/history?page=1&pageSize=25`,
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual(
                expect.objectContaining({ status: 'ok' }),
            );
            expect(
                asyncQueryService.getQueryHistoryList,
            ).toHaveBeenCalledWith(
                expect.objectContaining({
                    account: expect.objectContaining({
                        userUuid: 'user-uuid',
                    }),
                    projectUuid: PROJECT_UUID,
                    paginateArgs: { page: 1, pageSize: 25 },
                    filters: expect.objectContaining({
                        triggeredBy: null,
                        statuses: null,
                    }),
                }),
            );
        });

        it('POST /projects/{uuid}/query/field-values starts a value search', async () => {
            asyncQueryService.executeAsyncFieldValueSearch.mockResolvedValue({
                queryUuid: 'query-uuid',
                valueFieldId: 'orders_status',
                labelFieldId: null,
            });

            const response = await call(url, {
                method: 'POST',
                path: `/api/v2/projects/${PROJECT_UUID}/query/field-values`,
                body: {
                    table: 'orders',
                    fieldId: 'orders_status',
                    search: 'complete',
                },
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                status: 'ok',
                results: {
                    queryUuid: 'query-uuid',
                    valueFieldId: 'orders_status',
                    labelFieldId: null,
                },
            });
            expect(
                asyncQueryService.executeAsyncFieldValueSearch,
            ).toHaveBeenCalledWith(
                expect.objectContaining({
                    account: expect.objectContaining({ userUuid: 'user-uuid' }),
                    projectUuid: PROJECT_UUID,
                    table: 'orders',
                    fieldId: 'orders_status',
                    search: 'complete',
                    context: 'filterAutocomplete',
                }),
            );
        });
    });

    describe('project defaults', () => {
        it('GET /projects/{uuid}/defaults returns the defaults', async () => {
            projectService.getProjectDefaults.mockResolvedValue({
                case_sensitive: false,
            });

            const response = await call(url, {
                method: 'GET',
                path: `/api/v2/projects/${PROJECT_UUID}/defaults`,
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                status: 'ok',
                results: { case_sensitive: false },
            });
            expect(projectService.getProjectDefaults).toHaveBeenCalledWith(
                PROJECT_UUID,
                expect.objectContaining({ userUuid: 'user-uuid' }),
            );
        });

        it('PUT /projects/{uuid}/defaults replaces the defaults', async () => {
            projectService.replaceProjectDefaults.mockResolvedValue(undefined);

            const response = await call(url, {
                method: 'PUT',
                path: `/api/v2/projects/${PROJECT_UUID}/defaults`,
                body: { case_sensitive: false, column_totals: true },
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                status: 'ok',
                results: undefined,
            });
            expect(projectService.replaceProjectDefaults).toHaveBeenCalledWith(
                expect.objectContaining({
                    projectUuid: PROJECT_UUID,
                    defaults: { case_sensitive: false, column_totals: true },
                }),
            );
        });
    });
});
