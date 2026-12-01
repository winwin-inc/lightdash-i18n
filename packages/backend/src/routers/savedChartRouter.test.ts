import { AnyType } from '@lightdash/common';
import express, { Express } from 'express';
import http, { Server } from 'http';
import { AddressInfo } from 'net';
import { allowApiKeyAuthentication } from '../controllers/authentication';
import { runWithUmamiContext } from '../analytics/umami/requestContext';
import { SavedChartService } from '../services/SavedChartsService/SavedChartService';
import { savedChartRouter } from './savedChartRouter';

// Only the middlewares under test are stubbed; session auth is replaced by a
// stub that always authenticates with a fixed account.
jest.mock('../controllers/authentication', () => ({
    allowApiKeyAuthentication: (req: AnyType, res: AnyType, next: AnyType) =>
        next(),
    isAuthenticated: (req: AnyType, res: AnyType, next: AnyType) => next(),
    unauthorisedInDemo: (req: AnyType, res: AnyType, next: AnyType) => next(),
}));

/**
 * The standalone chart page opts into `saved_chart.view` tracking by sending
 * the `X-Lightdash-Chart-Page: 1` header (see frontend `useSavedQuery.ts`).
 * The header alone is not enough: the router also requires the request to come
 * from the web client (ALS `client === 'web'`), so a headless screenshot of
 * the same minimal page is not counted. These tests assert the router maps
 * header + client to the `trackView` option passed to `SavedChartService.get`.
 */
describe('savedChartRouter - GET /:savedQueryUuidOrSlug trackView', () => {
    const account = {
        authentication: { type: 'session', source: 'cookie' },
        isAuthenticated: () => true,
    } as AnyType;

    const getMock = jest.fn(async () => ({ uuid: 'chart_uuid' }));

    // Simulates the App-level ALS middleware; `client` is configurable per test
    let alsClient: string | undefined = 'web';
    let server: Server;
    let baseUrl: string;

    beforeAll(async () => {
        const app: Express = express();
        app.use((req: AnyType, res: AnyType, next: AnyType) => {
            const store =
                alsClient === undefined
                    ? undefined
                    : { client: alsClient, path: req.path };
            runWithUmamiContext(store as never, () => next());
        });
        app.use((req: AnyType, res: AnyType, next: AnyType) => {
            req.account = account;
            req.services = {
                getSavedChartService: () =>
                    ({
                        get: getMock,
                    }) as unknown as SavedChartService,
            };
            next();
        });
        app.use(savedChartRouter);

        server = await new Promise<Server>((resolve) => {
            const httpServer = app.listen(0, () => resolve(httpServer));
        });
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
    });

    const getChart = (headers: Record<string, string> = {}) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
            const request = http.request(
                `${baseUrl}/chart_uuid`,
                { method: 'GET', headers },
                (response) => {
                    let body = '';
                    response.setEncoding('utf8');
                    response.on('data', (chunk) => {
                        body += chunk;
                    });
                    response.on('end', () =>
                        resolve({ status: response.statusCode ?? 0, body }),
                    );
                },
            );
            request.on('error', reject);
            request.end();
        });

    test('should pass trackView: true when the chart page header is 1', async () => {
        alsClient = 'web';
        getMock.mockClear();
        const { status } = await getChart({ 'X-Lightdash-Chart-Page': '1' });

        expect(status).toBe(200);
        expect(getMock).toHaveBeenCalledTimes(1);
        expect(getMock).toHaveBeenCalledWith(
            'chart_uuid',
            account,
            { trackView: true },
        );
    });

    test('should pass trackView: false when the header is absent', async () => {
        alsClient = 'web';
        getMock.mockClear();
        const { status } = await getChart();

        expect(status).toBe(200);
        expect(getMock).toHaveBeenCalledWith(
            'chart_uuid',
            account,
            { trackView: false },
        );
    });

    test('should pass trackView: false when the header has another value', async () => {
        alsClient = 'web';
        getMock.mockClear();
        const { status } = await getChart({ 'X-Lightdash-Chart-Page': '0' });

        expect(status).toBe(200);
        expect(getMock).toHaveBeenCalledWith(
            'chart_uuid',
            account,
            { trackView: false },
        );
    });

    test('should pass trackView: false for a headless screenshot even with the header', async () => {
        alsClient = 'headless';
        getMock.mockClear();
        const { status } = await getChart({ 'X-Lightdash-Chart-Page': '1' });

        expect(status).toBe(200);
        expect(getMock).toHaveBeenCalledWith(
            'chart_uuid',
            account,
            { trackView: false },
        );
    });

    test('should pass trackView: false when no ALS context is present', async () => {
        alsClient = undefined;
        getMock.mockClear();
        const { status } = await getChart({ 'X-Lightdash-Chart-Page': '1' });

        expect(status).toBe(200);
        expect(getMock).toHaveBeenCalledWith(
            'chart_uuid',
            account,
            { trackView: false },
        );
    });
});

// Keep the real middleware import referenced so the mock above is intentional
// (eslint no-unused-vars) and the auth contract stays visible.
void allowApiKeyAuthentication;
