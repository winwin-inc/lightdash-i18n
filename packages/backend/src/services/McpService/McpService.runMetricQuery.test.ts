import {
    AnyType,
    DimensionType,
    Explore,
    FieldType,
    MetricType,
} from '@lightdash/common';
import { LightdashConfig } from '../../config/parseConfig';
import { NO_RESULTS_RETRY_PROMPT } from '../ai/prompts/noResultsRetry';
import { McpService } from './McpService';
import { McpToolName } from './McpToolName';
import { McpToolRegistry } from './tools/registry';
import { McpToolContext } from './tools/types';

// The warehouses package pulls in native warehouse drivers, which are not
// needed to test the run_metric_query handler.
jest.mock('@lightdash/warehouses', () => ({
    warehouseSqlBuilderFromType: jest.fn(),
}));

// 预检 / 看板门控模块的 mock（jest.mock 工厂只能引用 mock 前缀变量）
const mockAssertExploreQueryable = jest.fn();
jest.mock('./tools/access/assertExploreQueryable', () => ({
    assertExploreQueryable: (...args: AnyType[]) =>
        mockAssertExploreQueryable(...args),
}));

type CapturedTool = {
    name: string;
    config: { description?: string; inputSchema?: AnyType };
    handler: (args: AnyType, context: McpToolContext) => Promise<AnyType>;
};

const buildExplore = (): Explore =>
    ({
        name: 'orders',
        label: 'Orders',
        tags: ['finance'],
        baseTable: 'orders',
        joinedTables: [],
        targetDatabase: 'postgres',
        tables: {
            orders: {
                name: 'orders',
                label: 'Orders',
                database: 'db',
                schema: 'public',
                sqlTable: 'orders',
                description: 'The orders table',
                lineageGraph: {},
                dimensions: {
                    status: {
                        fieldType: FieldType.DIMENSION,
                        type: DimensionType.STRING,
                        name: 'status',
                        label: 'Status',
                        table: 'orders',
                        tableLabel: 'Orders',
                        sql: '${TABLE}.status',
                        hidden: false,
                    },
                },
                metrics: {
                    total_revenue: {
                        fieldType: FieldType.METRIC,
                        type: MetricType.SUM,
                        name: 'total_revenue',
                        label: 'Total revenue',
                        table: 'orders',
                        tableLabel: 'Orders',
                        sql: '${TABLE}.amount',
                        hidden: false,
                    },
                },
            },
        },
    } as unknown as Explore);

const buildContext = (): McpToolContext => {
    const ability = {
        can: jest.fn(() => true),
        cannot: jest.fn(() => false),
    };

    return {
        user: {
            userUuid: 'user-uuid',
            email: 'demo@lightdash.com',
            firstName: 'Demo',
            lastName: 'User',
            organizationUuid: 'org-uuid',
            organizationName: 'Demo org',
            role: 'member',
            ability,
            abilityRules: [{ action: 'view', subject: 'Explore' }],
        } as AnyType,
        account: { user: { ability } } as AnyType,
        ability: ability as AnyType,
        organizationUuid: 'org-uuid',
        authType: 'pat' as McpToolContext['authType'],
        scopes: [],
    } as AnyType;
};

const buildArgs = (limit: number | null) => ({
    projectUuid: 'project-uuid',
    vizConfig: {
        exploreName: 'orders',
        metrics: ['orders_total_revenue'],
        dimensions: ['orders_status'],
        sorts: [],
        limit,
    },
    customMetrics: null,
    tableCalculations: null,
    filters: null,
});

const buildResultRows = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
        orders_status: `status-${i}`,
        orders_total_revenue: i,
    }));

const buildResultFields = () => ({
    orders_status: {
        fieldType: FieldType.DIMENSION,
        type: DimensionType.STRING,
        name: 'status',
        label: 'Status',
        table: 'orders',
        tableLabel: 'Orders',
        sql: '${TABLE}.status',
        hidden: false,
    },
    orders_total_revenue: {
        fieldType: FieldType.METRIC,
        type: MetricType.SUM,
        name: 'total_revenue',
        label: 'Total revenue',
        table: 'orders',
        tableLabel: 'Orders',
        sql: '${TABLE}.amount',
        hidden: false,
    },
});

/**
 * Builds an McpService while capturing the registered tools, so the
 * `run_metric_query` handler can be invoked directly without the MCP SDK
 * transport (McpService.context.test.ts 同款模式).
 */
const buildServiceWithTools = ({
    rowCount = 2,
}: {
    rowCount?: number;
} = {}) => {
    const getProject = jest.fn().mockResolvedValue({
        projectUuid: 'project-uuid',
        organizationUuid: 'org-uuid',
        name: 'Demo project',
    });

    const getExplore = jest.fn().mockResolvedValue(buildExplore());

    const runMetricQuery = jest.fn().mockResolvedValue({
        rows: buildResultRows(rowCount),
        fields: buildResultFields(),
        cacheMetadata: { cacheHit: false },
    });

    const captured: CapturedTool[] = [];
    const spy = jest
        .spyOn(McpToolRegistry.prototype, 'register')
        .mockImplementation(
            (
                name: string,
                config: CapturedTool['config'],
                handler: CapturedTool['handler'],
            ) => {
                captured.push({ name, config, handler });
            },
        );

    let mcpService: McpService;
    try {
        mcpService = new McpService({
            lightdashConfig: {
                mcp: {
                    enabled: true,
                    oauthRequiredScopes: ['mcp:read'],
                },
                ai: {
                    copilot: {
                        maxQueryLimit: 1000,
                    },
                },
                query: {
                    csvCellsLimit: 100000,
                },
            } as AnyType as LightdashConfig,
            analytics: {} as AnyType,
            catalogService: {} as AnyType,
            projectModel: {} as AnyType,
            projectService: {
                getProject,
                getExplore,
                runMetricQuery,
            } as AnyType,
            userAttributesModel: {} as AnyType,
            searchModel: {} as AnyType,
            spaceModel: {} as AnyType,
            spaceService: {} as AnyType,
            mcpContextModel: {} as AnyType,
            organizationModel: {} as AnyType,
            featureFlagService: {} as AnyType,
            contentService: {} as AnyType,
            savedChartService: {} as AnyType,
            dashboardService: {} as AnyType,
            searchService: {} as AnyType,
        });
    } finally {
        spy.mockRestore();
    }
    // 构造即完成工具注册；服务实例本身在捕获模式下不再使用
    void mcpService;

    const tool = captured.find((t) => t.name === McpToolName.RUN_METRIC_QUERY);
    if (!tool) {
        throw new Error('run_metric_query was not registered');
    }

    return { tool, getProject, getExplore, runMetricQuery };
};

describe('McpService run_metric_query handler', () => {
    beforeEach(() => {
        mockAssertExploreQueryable.mockReset();
        mockAssertExploreQueryable.mockResolvedValue(undefined);
    });

    it('appends the numeric cap to the tool description', () => {
        const { tool } = buildServiceWithTools();

        expect(tool.config.description).toContain(
            '行数上限：单次最多 1000 行（AI_COPILOT_MAX_QUERY_LIMIT）',
        );
        expect(tool.config.description).toContain('structuredContent');
    });

    it('does not throw when the limit exceeds the cap and pre-clamps it to maxQueryLimit', async () => {
        const { tool, runMetricQuery } = buildServiceWithTools();

        const result = await tool.handler(buildArgs(100000), buildContext());

        // 共享实现收到的是预裁剪后的 limit（不再抛
        // "The limit provided is greater than the maximum allowed limit"）
        const call = runMetricQuery.mock.calls[0][0];
        expect(call.metricQuery.limit).toEqual(1000);

        // requestedLimit 回报裁剪前的原始值，appliedLimit 才是实际生效的上限
        expect(result.structuredContent).toEqual({
            rowCount: 2,
            requestedLimit: 100000,
            appliedLimit: 1000,
            truncated: false,
        });
        // 未截断时不追加提示块
        expect(result.content).toHaveLength(1);
    });

    it('honours the caller-provided limit as csvLimit instead of the max limit', async () => {
        const { tool, runMetricQuery } = buildServiceWithTools();

        await tool.handler(buildArgs(10), buildContext());

        const call = runMetricQuery.mock.calls[0][0];
        expect(call.metricQuery.limit).toEqual(10);
        // 回归：csvLimit 不得静默放大到 maxQueryLimit（1000），
        // 否则调用方请求 10 行会实际取回最多 1000 行
        expect(call.csvLimit).toEqual(10);
    });

    it('treats a non-positive limit as omitted: requestedLimit=null and runs at the cap', async () => {
        const { tool, runMetricQuery } = buildServiceWithTools();

        const result = await tool.handler(buildArgs(0), buildContext());

        // 0 不是有效请求：按「未传」交给共享实现（vizConfig.limit → null），
        // 不会抛错也不会把 LIMIT 0 / 负数带进 SQL；与 v1 网关口径一致
        const call = runMetricQuery.mock.calls[0][0];
        expect(call.metricQuery.limit).toEqual(1000);
        expect(call.csvLimit).toEqual(1000);
        expect(result.structuredContent).toEqual({
            rowCount: 2,
            requestedLimit: null,
            appliedLimit: 1000,
            truncated: false,
        });
    });

    it('returns the csv text block unchanged plus structuredContent, and appends the note only when truncated', async () => {
        // 未截断：2 行 < appliedLimit 10
        const { tool, runMetricQuery } = buildServiceWithTools();
        const result = await tool.handler(buildArgs(10), buildContext());

        expect(runMetricQuery).toHaveBeenCalledTimes(1);
        expect(result.content).toHaveLength(1);
        expect(result.content[0].text).toEqual(
            [
                '```csv',
                'Status,Total revenue\nstatus-0,0\nstatus-1,1\n',
                '```',
            ].join('\n'),
        );
        expect(result.structuredContent).toEqual({
            rowCount: 2,
            requestedLimit: 10,
            appliedLimit: 10,
            truncated: false,
        });

        // 截断：10 行达到 appliedLimit 10 → 追加一个中文提示块
        const { tool: truncatedTool } = buildServiceWithTools({
            rowCount: 10,
        });
        const truncatedResult = await truncatedTool.handler(
            buildArgs(10),
            buildContext(),
        );

        expect(truncatedResult.content).toHaveLength(2);
        expect(truncatedResult.content[0].text).toContain('```csv');
        expect(truncatedResult.content[1].text).toContain('⚠️ 结果可能不完整');
        expect(truncatedResult.content[1].text).toContain('请求 10 行');
        expect(truncatedResult.content[1].text).toContain('实际生效上限 10 行');
        expect(truncatedResult.content[1].text).toContain('返回 10 行');
        expect(truncatedResult.structuredContent).toEqual({
            rowCount: 10,
            requestedLimit: 10,
            appliedLimit: 10,
            truncated: true,
        });
    });

    it('uses the 未指定 limit wording in the note when limit is omitted and the cap is reached', async () => {
        const { tool } = buildServiceWithTools({ rowCount: 1000 });

        const result = await tool.handler(buildArgs(null), buildContext());

        expect(result.structuredContent).toEqual({
            rowCount: 1000,
            requestedLimit: null,
            appliedLimit: 1000,
            truncated: true,
        });
        expect(result.content).toHaveLength(2);
        expect(result.content[1].text).toContain('未指定 limit');
    });

    it('keeps the NO_RESULTS_RETRY_PROMPT text block when the query returns no rows', async () => {
        const { tool } = buildServiceWithTools({ rowCount: 0 });

        const result = await tool.handler(buildArgs(10), buildContext());

        expect(result.content).toHaveLength(1);
        expect(result.content[0].text).toEqual(NO_RESULTS_RETRY_PROMPT);
        expect(result.structuredContent).toEqual({
            rowCount: 0,
            requestedLimit: 10,
            appliedLimit: 10,
            truncated: false,
        });
    });
});
