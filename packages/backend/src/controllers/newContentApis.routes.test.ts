/**
 * Route level tests for the three backend APIs added in the 2026-12-23 batch:
 * favorites, project compile logs and the git write-back gaps.
 *
 * The service unit tests mock the models, so they never exercise the HTTP
 * layer: route registration, query/body parsing and the response envelope.
 * These tests boot the generated TSOA routes with a stubbed service
 * repository and assert what the controller passes to the service and what it
 * returns to the client.
 *
 * Only the authentication middlewares are stubbed (they are covered by their
 * own tests); everything else runs for real, including TSOA's parameter
 * validation.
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
// Native deps without a local build (bcrypt) are mocked so the module graph
// loads in any environment.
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

const favoritesService = {
    getFavorites: jest.fn(),
    toggleFavorite: jest.fn(),
};

const compileLogService = {
    getProjectCompileLogs: jest.fn(),
    getProjectCompileLogByJob: jest.fn(),
};

const gitIntegrationService = {
    listFiles: jest.fn(),
    deleteFile: jest.fn(),
    listPullRequests: jest.fn(),
};

const startApp = async (): Promise<{
    server: Server;
    url: string;
}> => {
    const app: Express = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const user = { userUuid: 'user-uuid', isActive: true };
        req.user = user as never;
        req.account = user as never;
        (req as { isAuthenticated?: () => boolean }).isAuthenticated = () =>
            true;
        req.services = {
            getFavoritesService: () => favoritesService,
            getProjectCompileLogService: () => compileLogService,
            getGitIntegrationService: () => gitIntegrationService,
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
        method: 'GET' | 'PATCH' | 'DELETE';
        path: string;
        body?: unknown;
    },
): Promise<HttpResponse> => {
    const { hostname, port } = new URL(url);
    const payload = options.body
        ? JSON.stringify(options.body)
        : undefined;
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

describe('new content APIs - route level', () => {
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

    describe('favorites', () => {
        it('GET /projects/{uuid}/favorites returns the favorites of the user', async () => {
            favoritesService.getFavorites.mockResolvedValue([]);

            const response = await call(url, {
                method: 'GET',
                path: `/api/v1/projects/${PROJECT_UUID}/favorites`,
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({ status: 'ok', results: [] });
            expect(favoritesService.getFavorites).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
            );
        });

        it('PATCH /projects/{uuid}/favorites toggles the favorite', async () => {
            favoritesService.toggleFavorite.mockResolvedValue({
                isFavorite: true,
                contentType: 'chart',
                contentUuid: 'chart-uuid',
            });

            const response = await call(url, {
                method: 'PATCH',
                path: `/api/v1/projects/${PROJECT_UUID}/favorites`,
                body: { contentType: 'chart', contentUuid: 'chart-uuid' },
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                status: 'ok',
                results: {
                    isFavorite: true,
                    contentType: 'chart',
                    contentUuid: 'chart-uuid',
                },
            });
            expect(favoritesService.toggleFavorite).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                'chart',
                'chart-uuid',
            );
        });
    });

    describe('project compile logs', () => {
        it('GET /projects/{uuid}/compile-logs parses pagination and filters', async () => {
            compileLogService.getProjectCompileLogs.mockResolvedValue({
                data: [],
                pagination: {
                    page: 2,
                    pageSize: 5,
                    totalPageCount: 0,
                    totalResults: 0,
                },
            });

            const response = await call(url, {
                method: 'GET',
                path: `/api/v1/projects/${PROJECT_UUID}/compile-logs?pageSize=5&page=2&sortBy=created_at&sortDirection=asc&source=refresh_dbt&triggeredByUserUuids=user-1,%20user-2`,
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual(
                expect.objectContaining({ status: 'ok' }),
            );
            expect(
                compileLogService.getProjectCompileLogs,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                { page: 2, pageSize: 5 },
                { column: 'created_at', direction: 'asc' },
                {
                    triggeredByUserUuids: ['user-1', 'user-2'],
                    source: 'refresh_dbt',
                },
            );
        });

        it('GET /projects/{uuid}/compile-logs without pagination skips the args', async () => {
            compileLogService.getProjectCompileLogs.mockResolvedValue({
                data: [],
            });

            const response = await call(url, {
                method: 'GET',
                path: `/api/v1/projects/${PROJECT_UUID}/compile-logs`,
            });

            expect(response.status).toBe(200);
            expect(
                compileLogService.getProjectCompileLogs,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                undefined,
                undefined,
                { triggeredByUserUuids: [], source: null },
            );
        });

        it('GET /projects/{uuid}/compile-logs/{jobUuid} returns a single log', async () => {
            const log = { jobUuid: 'job-uuid', status: 'success' };
            compileLogService.getProjectCompileLogByJob.mockResolvedValue(log);

            const response = await call(url, {
                method: 'GET',
                path: `/api/v1/projects/${PROJECT_UUID}/compile-logs/job-uuid`,
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                status: 'ok',
                results: { log },
            });
            expect(
                compileLogService.getProjectCompileLogByJob,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                'job-uuid',
            );
        });
    });

    describe('git write-back', () => {
        it('GET /git-integration/branches/{branch}/files lists the files', async () => {
            gitIntegrationService.listFiles.mockResolvedValue({
                type: 'file',
                path: 'charts/sales.yml',
            });

            const response = await call(url, {
                method: 'GET',
                path: `/api/v1/projects/${PROJECT_UUID}/git-integration/branches/main/files?path=charts%2Fsales.yml`,
            });

            expect(response.status).toBe(200);
            expect(gitIntegrationService.listFiles).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                'main',
                'charts/sales.yml',
            );
        });

        it('DELETE /git-integration/branches/{branch}/files deletes a file', async () => {
            gitIntegrationService.deleteFile.mockResolvedValue({
                deleted: true,
                path: 'charts/sales.yml',
            });

            const response = await call(url, {
                method: 'DELETE',
                path: `/api/v1/projects/${PROJECT_UUID}/git-integration/branches/main/files`,
                body: { path: 'charts/sales.yml', sha: 'sha-1' },
            });

            expect(response.status).toBe(200);
            expect(gitIntegrationService.deleteFile).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
                'main',
                { path: 'charts/sales.yml', sha: 'sha-1' },
            );
        });

        it('GET /git-integration/pull-requests lists the write-back PRs', async () => {
            gitIntegrationService.listPullRequests.mockResolvedValue([]);

            const response = await call(url, {
                method: 'GET',
                path: `/api/v1/projects/${PROJECT_UUID}/git-integration/pull-requests`,
            });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({ status: 'ok', results: [] });
            expect(
                gitIntegrationService.listPullRequests,
            ).toHaveBeenCalledWith(
                expect.objectContaining({ userUuid: 'user-uuid' }),
                PROJECT_UUID,
            );
        });
    });
});
