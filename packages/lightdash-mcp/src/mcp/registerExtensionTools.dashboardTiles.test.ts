/**
 * run_dashboard_tiles 的行数上限契约回归测试：
 *  每个成功磁贴回报 requestedLimit / appliedLimit / truncated，
 *  顶层汇总 rowCount / truncated（任一磁贴达到上限即 true），
 *  与 run_metric_query 的 structuredContent 契约一致，截断不再静默。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { LightdashMcpEnvConfig } from '../config';
import { registerExtensionTools } from './registerExtensionTools';

type ToolHandler = (args: Record<string, unknown>) => Promise<CallToolResult>;

const PROJECT_UUID = 'proj-1';

function createConfig(): LightdashMcpEnvConfig {
    return {
        baseUrl: 'https://example.com',
        publicBaseUrl: 'https://example.com',
        apiKey: 'test-key',
        defaultProjectUuid: PROJECT_UUID,
        maxLimit: 5000,
        oauthEnabled: false,
        oauthIntrospectUrl: 'https://example.com/api/v1/oauth/introspect',
        oauthRequiredScopes: ['mcp:read'],
        oauthResourceMetadataUrl:
            'https://example.com/api/v1/oauth/.well-known/oauth-protected-resource',
        maxSessions: 100,
        softSessionsPerOwner: 10,
        maxSessionsPerOwner: 20,
        lruMinIdleMs: 300_000,
        sessionTtlMs: 900_000,
        pruneIntervalMs: 300_000,
        dashboardStrict: false,
        dashboardContact: '请联系客服开通看板访问权限。',
    };
}

function createFakeServer(): {
    server: McpServer;
    handlers: Map<string, ToolHandler>;
} {
    const handlers = new Map<string, ToolHandler>();
    const server = {
        tool: (
            name: string,
            _description: string,
            _params: unknown,
            cb: ToolHandler,
        ) => {
            handlers.set(name, cb);
        },
    };
    return { server: server as unknown as McpServer, handlers };
}

type TileResult = Record<string, unknown>;

function createFakeApi(rowsByChart: Record<string, unknown[]>) {
    const dashboardChartLimits: unknown[] = [];
    const api = {
        getDashboard: async () => ({
            projectUuid: PROJECT_UUID,
            tiles: [
                {
                    uuid: 'tile-a',
                    type: 'saved_chart',
                    properties: { savedChartUuid: 'chart-a', title: 'A' },
                },
                {
                    uuid: 'tile-b',
                    type: 'saved_chart',
                    properties: { savedChartUuid: 'chart-b', title: 'B' },
                },
                {
                    uuid: 'tile-sql',
                    type: 'sql_chart',
                    properties: { savedChartUuid: 'chart-sql' },
                },
            ],
        }),
        runDashboardChart: async (
            _apiKey: string,
            _projectUuid: string,
            body: { chartUuid: string; limit: number },
        ) => {
            dashboardChartLimits.push(body.limit);
            return {
                queryUuid: `query-${body.chartUuid}`,
                rows: rowsByChart[body.chartUuid] ?? [],
                columns: {},
                fields: {},
                warnings: [],
            };
        },
    };
    return { api: api as never, dashboardChartLimits };
}

const deps = {
    getExploreMetadata: async () => ({
        explore: {},
        resolve: (field: string) => field,
        requiresDashboardContext: false,
    }),
} as never;

describe('run_dashboard_tiles - limit contract', () => {
    it('reports requestedLimit/appliedLimit/truncated per tile and aggregates at the top level', async () => {
        const { server, handlers } = createFakeServer();
        // chart-a 恰好返回 2 行 = limitPerTile → truncated；chart-b 1 行 → 未截断
        const { api, dashboardChartLimits } = createFakeApi({
            'chart-a': [{ amount: 10 }, { amount: 20 }],
            'chart-b': [{ amount: 30 }],
        });
        registerExtensionTools(server, createConfig(), api, deps);
        const handler = handlers.get('run_dashboard_tiles');
        assert.ok(handler);

        const result = await handler({
            dashboardUuid: 'dash-1',
            limitPerTile: 2,
        });

        // 每个磁贴都按 limitPerTile 执行
        assert.deepEqual(dashboardChartLimits, [2, 2]);

        const payload = (result.structuredContent ?? {}) as {
            rowCount: number;
            truncated: boolean;
            results: TileResult[];
        };
        assert.equal(payload.rowCount, 3);
        assert.equal(payload.truncated, true);
        assert.equal(payload.results.length, 3);

        const [tileA, tileB, tileSql] = payload.results;
        assert.equal(tileA.status, 'success');
        assert.equal(tileA.rowCount, 2);
        assert.equal(tileA.requestedLimit, 2);
        assert.equal(tileA.appliedLimit, 2);
        assert.equal(tileA.truncated, true);

        assert.equal(tileB.status, 'success');
        assert.equal(tileB.rowCount, 1);
        assert.equal(tileB.requestedLimit, 2);
        assert.equal(tileB.appliedLimit, 2);
        assert.equal(tileB.truncated, false);

        // 非查询磁贴只保留跳过说明，不带上限字段
        assert.equal(tileSql.status, 'skipped');
        assert.equal('truncated' in tileSql, false);

        // 文本块仍是同一份 JSON（只看 content 的客户端也能拿到标记）
        const first = result.content[0];
        assert.ok(first && first.type === 'text');
        assert.deepEqual(JSON.parse(first.text), payload);
    });

    it('uses requestedLimit=null and the 200-row default when limitPerTile is omitted', async () => {
        const { server, handlers } = createFakeServer();
        const { api, dashboardChartLimits } = createFakeApi({
            'chart-a': [{ amount: 10 }],
            'chart-b': [],
        });
        registerExtensionTools(server, createConfig(), api, deps);
        const handler = handlers.get('run_dashboard_tiles');
        assert.ok(handler);

        const result = await handler({ dashboardUuid: 'dash-1' });

        assert.deepEqual(dashboardChartLimits, [200, 200]);
        const payload = (result.structuredContent ?? {}) as {
            rowCount: number;
            truncated: boolean;
            results: TileResult[];
        };
        assert.equal(payload.rowCount, 1);
        assert.equal(payload.truncated, false);
        assert.equal(payload.results[0].requestedLimit, null);
        assert.equal(payload.results[0].appliedLimit, 200);
    });
});
