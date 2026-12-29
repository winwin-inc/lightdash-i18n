import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm as rmDir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { CliError } from '../cli/errors';
import { buildProgram } from '../index';
import {
    DEFAULT_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
    parseGlobalOptions,
} from '../cli/globalOptions';
import { runToolCommand } from '../cli/run';
import type {
    CommandBuildInput,
    CommandContext,
    CommandSpec,
    GlobalOptions,
    McpClient,
    ToolCall,
    ToolResult,
} from '../types';
import { makeOptionParser, registeredSpecs, registerCommands } from './index';
import { buildQueryFileCalls, queryCommands, translateMetricQuery } from './query';
import {
    dashboardsCommands,
    filterDashboardExploreRows,
    filterDashboardTiles,
} from './dashboards';
import { chartsCommands } from './charts';
import { docsCommands } from './docs';

/**
 * 集成层单测（设计稿 §6.2/§6.3/§7.4 验收口径）：
 * globalOptions 互斥/上限/--csv 门控、query 两路径组装、metricQuery 本地翻译、
 * flat vizConfig 形状与 --filter 拒绝、savedChartUuid 键名、dashboards list 的
 * --space 可选（省略则项目级列全部可见看板）、dry-run 不发请求（假 client 断言未调用）、
 * doctor 新命令与 tools/call 的注册与端到端路由。
 */

const UUID = '3f5d1b0e-1111-4222-8333-444455556666';

const specByName = (specs: CommandSpec[], name: string): CommandSpec => {
    const spec = specs.find((candidate) => candidate.name === name);
    assert.ok(spec, `未找到命令 ${name}`);
    return spec;
};

const input = (partial: Partial<CommandBuildInput>): CommandBuildInput => ({
    args: {},
    options: {},
    projectUuid: null,
    ...partial,
});

/**
 * 可重复 flag（commander 收集为 string[]）的运行时形态超出
 * CommandBuildInput.options 的声明类型，测试里显式收窄传入。
 * 例：...repeatable('filter', ['period=2026Q2'])
 */
const repeatable = (key: string, value: string[]): Record<string, string> =>
    ({ [key]: value }) as unknown as Record<string, string>;

const buildOne = (
    spec: CommandSpec,
    partial: Partial<CommandBuildInput>,
): ToolCall => {
    const calls = spec.build(input(partial));
    assert.equal(calls.length, 1, `${spec.name} 应只产出 1 条 ToolCall`);
    return calls[0] as ToolCall;
};

const assertUsage = (
    fn: () => unknown,
    messageIncludes?: string,
): void => {
    assert.throws(fn, (error: unknown) => {
        assert.ok(error instanceof CliError, '应抛出 CliError');
        assert.equal(error.code, 'USAGE');
        if (messageIncludes !== undefined) {
            const text = `${error.message} ${error.hint ?? ''}`;
            assert.ok(
                text.includes(messageIncludes),
                `错误信息应包含「${messageIncludes}」，实际：${text}`,
            );
        }
        return true;
    });
};

/* ------------------------------------------------------------------ */
/* globalOptions：互斥 / 上限 / --csv 门控                              */
/* ------------------------------------------------------------------ */

test('globalOptions：--json/--table/--csv 互斥', () => {
    assertUsage(() =>
        parseGlobalOptions({
            opts: { json: true, table: true },
            dataCommand: false,
            env: {},
        }),
    );
    assertUsage(() =>
        parseGlobalOptions({
            opts: { json: true, csv: true },
            dataCommand: true,
            env: {},
        }),
    );
    assert.equal(
        parseGlobalOptions({ opts: { json: true }, dataCommand: false, env: {} })
            .format,
        'json',
    );
});

test('globalOptions：--csv 仅数据类命令可用', () => {
    assertUsage(() =>
        parseGlobalOptions({
            opts: { csv: true },
            dataCommand: false,
            env: {},
        }),
        '数据类命令',
    );
    assert.equal(
        parseGlobalOptions({ opts: { csv: true }, dataCommand: true, env: {} })
            .format,
        'csv',
    );
});

test('globalOptions：timeout 默认/env/上限/非法值', () => {
    const base = { opts: {}, dataCommand: false } as const;
    assert.equal(
        parseGlobalOptions({ ...base, env: {} }).timeoutMs,
        DEFAULT_TIMEOUT_MS,
    );
    assert.equal(
        parseGlobalOptions({ ...base, env: { MSY_X_TIMEOUT_MS: '1200' } })
            .timeoutMs,
        1200,
    );
    // 上限 600000：超过截断
    assert.equal(
        parseGlobalOptions({
            opts: { timeout: '99999999' },
            dataCommand: false,
            env: {},
        }).timeoutMs,
        MAX_TIMEOUT_MS,
    );
    assert.equal(
        parseGlobalOptions({
            opts: { timeout: '300000' },
            dataCommand: false,
            env: {},
        }).timeoutMs,
        300000,
    );
    assertUsage(() =>
        parseGlobalOptions({
            opts: { timeout: 'abc' },
            dataCommand: false,
            env: {},
        }),
    );
});

test('globalOptions：--auth-header 取值域', () => {
    assert.equal(
        parseGlobalOptions({
            opts: { authHeader: 'x-api-key' },
            dataCommand: false,
            env: {},
        }).authHeader,
        'x-api-key',
    );
    assertUsage(() =>
        parseGlobalOptions({
            opts: { authHeader: 'bearer' },
            dataCommand: false,
            env: {},
        }),
    );
});

/* ------------------------------------------------------------------ */
/* query：flags 组装（run_semantic_metric_query）                        */
/* ------------------------------------------------------------------ */

test('query flags：验证命令逐字组装（含 --filter → filters.dimensions）', () => {
    const spec = specByName(queryCommands, 'query');
    const call = buildOne(spec, {
        options: {
            explore: 'pinleibaohsm_cls_top',
            dimensions: 'cls_4',
            metrics: 'total_cls4_amount',
            ...repeatable('filter', ['period=2026Q2']),
        },
    });
    assert.equal(call.tool, 'run_semantic_metric_query');
    assert.deepEqual(call.args, {
        exploreName: 'pinleibaohsm_cls_top',
        metrics: ['total_cls4_amount'],
        dimensions: ['cls_4'],
        filters: {
            dimensions: [
                { fieldId: 'period', operator: 'equals', values: ['2026Q2'] },
            ],
            metrics: [],
        },
    });
});

test('query flags：metrics 缺省补 []；多值 --filter 拆 values；--dashboard/--value-format/--limit', () => {
    const spec = specByName(queryCommands, 'query');
    const call = buildOne(spec, {
        options: {
            explore: 't',
            ...repeatable('filter', ['period=2026Q1,2026Q2', 'region_name=华南地区']),
            limit: '50',
            valueFormat: 'formatted',
            dashboard: UUID,
        },
        projectUuid: UUID,
    });
    assert.deepEqual(call.args, {
        exploreName: 't',
        metrics: [],
        filters: {
            dimensions: [
                {
                    fieldId: 'period',
                    operator: 'equals',
                    values: ['2026Q1', '2026Q2'],
                },
                { fieldId: 'region_name', operator: 'equals', values: ['华南地区'] },
            ],
            metrics: [],
        },
        limit: 50,
        valueFormat: 'formatted',
        dashboardUuid: UUID,
        projectUuid: UUID,
    });
    assertUsage(() => buildOne(spec, { options: { dimensions: 'a' } }));
    assertUsage(() =>
        buildOne(spec, {
            options: { explore: 't', valueFormat: 'pretty' },
        }),
    );
    assertUsage(() =>
        buildOne(spec, {
            options: { explore: 't', ...repeatable('filter', ['no-separator']) },
        }),
    );
});

test('query flags：--filters-json 原样并入 filters，与 --filter 合并', () => {
    const spec = specByName(queryCommands, 'query');
    const call = buildOne(spec, {
        options: {
            explore: 't',
            metrics: 'm',
            filtersJson:
                '{"metrics":[{"fieldId":"m","operator":"greaterThan","values":[10]}]}',
            ...repeatable('filter', ['period=2026Q2']),
        },
    });
    assert.deepEqual(call.args.filters, {
        metrics: [{ fieldId: 'm', operator: 'greaterThan', values: [10] }],
        dimensions: [
            { fieldId: 'period', operator: 'equals', values: ['2026Q2'] },
        ],
    });
});

/* ------------------------------------------------------------------ */
/* query --file：metricQuery 本地翻译                                    */
/* ------------------------------------------------------------------ */

const METRIC_QUERY_JSON = JSON.stringify({
    exploreName: 'pinleibaohsm_cls_top',
    dimensions: ['cls_4'],
    metrics: ['total_cls4_amount'],
    sorts: [{ fieldId: 'total_cls4_amount', descending: true }],
    limit: 500,
    tableCalculations: [{ name: 'share', sql: '${total}/100' }],
    customDimensions: [],
    filters: {
        dimensions: {
            id: 'root',
            and: [
                {
                    id: 'r1',
                    target: { fieldId: 'period' },
                    operator: 'equals',
                    values: [{ value: '2026Q2' }],
                },
            ],
        },
    },
});

test('translateMetricQuery：完整翻译 + v2 不支持字段丢弃告警', () => {
    const { args, warnings } = translateMetricQuery(
        JSON.parse(METRIC_QUERY_JSON),
    );
    assert.deepEqual(args, {
        exploreName: 'pinleibaohsm_cls_top',
        metrics: ['total_cls4_amount'],
        dimensions: ['cls_4'],
        limit: 500,
        filters: {
            dimensions: [
                { fieldId: 'period', operator: 'equals', values: ['2026Q2'] },
            ],
            metrics: [],
        },
    });
    const warningText = warnings.join('\n');
    assert.ok(warningText.includes('sorts'), '应告警丢弃 sorts');
    assert.ok(warningText.includes('tableCalculations'), '应告警丢弃 tableCalculations');
    // customDimensions 值为空数组（null/undefined 才跳过），仍应告警
    assert.ok(warningText.includes('customDimensions'), '应告警丢弃 customDimensions');
});

test('translateMetricQuery：缺 exploreName → USAGE；非对象 → USAGE', () => {
    assertUsage(() => translateMetricQuery({ dimensions: ['a'] }));
    assertUsage(() => translateMetricQuery(['a']));
    assertUsage(() => translateMetricQuery('x'));
});

test('buildQueryFileCalls：文件文本 → run_semantic_metric_query ToolCall + 告警外抛', () => {
    const { calls, warnings } = buildQueryFileCalls(METRIC_QUERY_JSON, UUID);
    assert.equal(calls.length, 1);
    const call = calls[0] as ToolCall;
    assert.equal(call.tool, 'run_semantic_metric_query');
    assert.equal((call.args as { projectUuid?: string }).projectUuid, UUID);
    assert.equal((call.args as { exploreName: string }).exploreName, 'pinleibaohsm_cls_top');
    assert.ok(warnings.length > 0);
    assertUsage(() => buildQueryFileCalls('not-json', null));
});

/* ------------------------------------------------------------------ */
/* query flat：vizConfig 形状与 --filter 拒绝                            */
/* ------------------------------------------------------------------ */

test('query flat：vizConfig 必含 exploreName/metrics/dimensions/sorts/limit', () => {
    const spec = specByName(queryCommands, 'query flat');
    const call = buildOne(spec, {
        options: {
            explore: 'pinleibaohsm_cls_top',
            metrics: 'total_cls4_amount',
            dimensions: 'cls_4',
            ...repeatable('sort', ['total_cls4_amount:desc', 'cls_4']),
        },
    });
    assert.equal(call.tool, 'run_metric_query');
    assert.deepEqual(call.args, {
        vizConfig: {
            exploreName: 'pinleibaohsm_cls_top',
            metrics: ['total_cls4_amount'],
            dimensions: ['cls_4'],
            sorts: [
                { fieldId: 'total_cls4_amount', descending: true },
                { fieldId: 'cls_4', descending: false },
            ],
            limit: null,
        },
    });
});

test('query flat：--limit 进 vizConfig.limit；--filters-json/--dashboard 顶层透传', () => {
    const spec = specByName(queryCommands, 'query flat');
    const filters = {
        type: 'and',
        dimensions: [
            {
                fieldId: 'period',
                fieldType: 'string',
                fieldFilterType: 'string',
                operator: 'equals',
                values: ['2026Q2'],
            },
        ],
        metrics: null,
    };
    const call = buildOne(spec, {
        options: {
            explore: 't',
            metrics: 'm',
            limit: '10',
            filtersJson: JSON.stringify(filters),
            dashboard: UUID,
        },
        projectUuid: UUID,
    });
    assert.deepEqual((call.args as { vizConfig: { limit: number | null } }).vizConfig.limit, 10);
    assert.deepEqual(
        (call.args as { filters: unknown }).filters,
        filters,
    );
    assert.deepEqual(
        (call.args as { dashboardUuid?: string }).dashboardUuid,
        UUID,
    );
});

test('query flat：--filter 不支持（USAGE，hint 改用 query / --filters-json）', () => {
    const spec = specByName(queryCommands, 'query flat');
    assertUsage(
        () =>
            buildOne(spec, {
                options: { explore: 't', ...repeatable('filter', ['period=2026Q2']) },
            }),
        '--filters-json',
    );
});

/* ------------------------------------------------------------------ */
/* charts：get/run 的入参键必须是 savedChartUuid                         */
/* ------------------------------------------------------------------ */

test('charts get/run：入参键为 savedChartUuid；run 不发 full', () => {
    const getCall = buildOne(specByName(chartsCommands, 'charts get <chartUuid>'), {
        args: { chartUuid: 'abc' },
        options: { full: true },
    });
    assert.equal(getCall.tool, 'get_saved_chart');
    assert.deepEqual(getCall.args, { savedChartUuid: 'abc', full: true });

    const runCall = buildOne(
        specByName(chartsCommands, 'charts run <chartUuid>'),
        {
            args: { chartUuid: 'abc' },
            options: { limit: '20', valueFormat: 'raw', dashboard: UUID },
        },
    );
    assert.equal(runCall.tool, 'run_saved_chart');
    assert.deepEqual(runCall.args, {
        savedChartUuid: 'abc',
        limit: 20,
        valueFormat: 'raw',
        dashboardUuid: UUID,
    });
    assert.ok(!('full' in runCall.args), 'run_saved_chart 不应携带 full');

    assertUsage(() =>
        buildOne(specByName(chartsCommands, 'charts list'), {}),
    );
});

/* ------------------------------------------------------------------ */
/* dashboards：list 的 --space 可选 / tiles / run --tile 不进服务端参数        */
/* ------------------------------------------------------------------ */

test('dashboards list：--space 可选，省略则项目级列出全部可见看板', () => {
    const spec = specByName(dashboardsCommands, 'dashboards list');
    const projectWide = buildOne(spec, { options: {} });
    assert.equal(projectWide.tool, 'list_dashboards');
    assert.deepEqual(projectWide.args, {});
    assert.ok(
        !('spaceUuid' in projectWide.args),
        '省略 --space 时不应携带 spaceUuid',
    );

    const scoped = buildOne(spec, { options: { space: UUID, full: true } });
    assert.equal(scoped.tool, 'list_dashboards');
    assert.deepEqual(scoped.args, { spaceUuid: UUID, full: true });
});

test('dashboards map：--table → 服务端 exploreName 过滤；--dashboard 只本地收窄', () => {
    const spec = specByName(dashboardsCommands, 'dashboards map');

    const fullMap = buildOne(spec, { options: {} });
    assert.equal(fullMap.tool, 'list_dashboard_explore_map');
    assert.deepEqual(fullMap.args, {});

    const byTable = buildOne(spec, {
        options: { table: '  ads_orders  ' },
        projectUuid: UUID,
    });
    assert.deepEqual(byTable.args, {
        exploreName: 'ads_orders',
        projectUuid: UUID,
    });

    // --dashboard 不进服务端参数（服务端返回值已按权限过滤，本地收窄即可）
    const byDashboard = buildOne(spec, {
        options: { dashboard: 'd1' },
    });
    assert.deepEqual(byDashboard.args, {});
});

test('filterDashboardExploreRows：按 dashboardUuid / slug 收窄 rows', () => {
    const result = {
        content: [
            {
                type: 'text' as const,
                text: JSON.stringify({
                    rows: [
                        { dashboardUuid: 'd1', dashboardSlug: 's1', exploreName: 'a' },
                        { dashboardUuid: 'd2', dashboardSlug: 's2', exploreName: 'a' },
                    ],
                    associatedCount: 2,
                }),
            },
        ],
    };

    const byUuid = filterDashboardExploreRows(result, 'd1');
    const parsedUuid = JSON.parse(byUuid.content[0].text as string);
    assert.equal(parsedUuid.rows.length, 1);
    assert.equal(parsedUuid.rows[0].dashboardUuid, 'd1');
    assert.equal(parsedUuid.associatedCount, 2);

    const bySlug = filterDashboardExploreRows(result, 's2');
    const parsedSlug = JSON.parse(bySlug.content[0].text as string);
    assert.equal(parsedSlug.rows[0].dashboardUuid, 'd2');

    // 无 rows 形状原样返回（例如错误 payload）
    const untouched = filterDashboardExploreRows(
        { content: [{ type: 'text' as const, text: '{"status":"error"}' }] },
        'd1',
    );
    assert.equal(untouched.content[0].text, '{"status":"error"}');
});

test('dashboards tiles/run：dashboardUuid 位置参数；--tile 只本地过滤', () => {
    const tilesCall = buildOne(
        specByName(dashboardsCommands, 'dashboards tiles <dashboardUuid>'),
        { args: { dashboardUuid: 'd1' } },
    );
    assert.equal(tilesCall.tool, 'get_dashboard_tiles');
    assert.deepEqual(tilesCall.args, { dashboardUuid: 'd1' });

    const runCall = buildOne(
        specByName(dashboardsCommands, 'dashboards run <dashboardUuid>'),
        {
            args: { dashboardUuid: 'd1' },
            options: { tile: 'sales-tile', limit: '30', valueFormat: 'formatted' },
        },
    );
    assert.equal(runCall.tool, 'run_dashboard_tiles');
    assert.deepEqual(runCall.args, {
        dashboardUuid: 'd1',
        limit: 30,
        valueFormat: 'formatted',
    });
    assert.ok(!('tile' in runCall.args), '--tile 不应进服务端参数');
});

test('dashboards run --tile：过滤后按保留磁贴重算顶层 rowCount / truncated', () => {
    const payload = {
        dashboardUuid: 'd1',
        tiles: [
            { uuid: 't1', name: 'big', rowCount: 1000, truncated: true },
            { uuid: 't2', name: 'small', rowCount: 30, truncated: false },
        ],
        rowCount: 1030,
        truncated: true,
    };
    const result = {
        content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    };

    const filtered = filterDashboardTiles(result, 'small');
    const [{ text }] = filtered.content as Array<{ text: string }>;
    assert.deepEqual(JSON.parse(text), {
        dashboardUuid: 'd1',
        tiles: [{ uuid: 't2', name: 'small', rowCount: 30, truncated: false }],
        // 整板的 truncated=true 不能带到一个未截断的磁贴上
        rowCount: 30,
        truncated: false,
    });

    // 旧服务端 payload 没有顶层汇总字段时保持原样，只过滤 tiles
    const legacyResult = filterDashboardTiles(
        {
            content: [
                {
                    type: 'text' as const,
                    text: JSON.stringify({ tiles: [{ uuid: 't1' }, { uuid: 't2' }] }),
                },
            ],
        },
        't2',
    );
    const [{ text: legacyText }] = legacyResult.content as Array<{
        text: string;
    }>;
    assert.deepEqual(JSON.parse(legacyText), {
        tiles: [{ uuid: 't2' }],
    });
});

/* ------------------------------------------------------------------ */
/* docs                                                                */
/* ------------------------------------------------------------------ */

test('docs：topic 自由字符串 + --text → format:text；不注入 projectUuid', () => {
    const call = buildOne(specByName(docsCommands, 'docs [topic]'), {
        args: { topic: 'query_workflow' },
        options: { text: true },
        projectUuid: UUID,
    });
    assert.equal(call.tool, 'get_mcp_docs');
    assert.deepEqual(call.args, { topic: 'query_workflow', format: 'text' });
});

/* ------------------------------------------------------------------ */
/* runToolCommand：dry-run 不发请求 / 正常路径走假 client                 */
/* ------------------------------------------------------------------ */

type FakeClient = {
    client: McpClient;
    callCount: () => number;
    closeCount: () => number;
    openCount: () => number;
};

const textResult = (payload: unknown): ToolResult => ({
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: false,
});

const makeFakeClient = (result: ToolResult, tool: string = 'get_mcp_docs'): FakeClient => {
    let calls = 0;
    let closes = 0;
    const opens = 0;
    const client: McpClient = {
        listTools: async () => [],
        callTool: async (call: ToolCall) => {
            calls += 1;
            assert.equal(call.tool, tool);
            return result;
        },
        close: async () => {
            closes += 1;
        },
    };
    return {
        client,
        callCount: () => calls,
        closeCount: () => closes,
        openCount: () => opens,
    };
};

const makeCtx = (overrides: Partial<GlobalOptions> = {}): CommandContext => ({
    options: {
        site: null,
        projectUuid: null,
        format: null,
        envelope: false,
        out: null,
        timeoutMs: 5000,
        mcpUrl: null,
        authHeader: null,
        configPath: null,
        dryRun: false,
        raw: false,
        verbose: false,
        quiet: true,
        ...overrides,
    },
    site: {
        name: 'test-site',
        mcpUrl: 'https://mcp.invalid.test/api/v1/mcp',
        authMode: 'oauth',
        authHeader: 'authorization',
    },
    credentials: null,
    format: 'json',
    startedAt: performance.now(),
});

const captureStdout = async (fn: () => Promise<void>): Promise<string> => {
    const chunks: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    // 透传（tee）而不是吞掉：node:test 子进程模式下测试事件也走 stdout，
    // 吞掉会导致事件丢失（剩余测试不被计入）；断言侧再按行筛选 JSON。
    const write = ((chunk: unknown): boolean => {
        // 只捕获字符串块：node:test 子进程模式的事件流是二进制序列化块，
        // 转成字符串会污染捕获内容（拼接在 JSON 行首）
        if (typeof chunk === 'string') {
            chunks.push(chunk);
        }
        return original(chunk as Parameters<typeof original>[0]);
    }) as typeof process.stdout.write;
    process.stdout.write = write;
    try {
        await fn();
    } finally {
        process.stdout.write = original;
    }
    return chunks.join('');
};

/** 与 captureStdout 同构：捕获 stderr（提示/告警验证），透传不吞 */
const captureStderr = async (fn: () => Promise<void>): Promise<string> => {
    const chunks: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    const write = ((chunk: unknown): boolean => {
        if (typeof chunk === 'string') {
            chunks.push(chunk);
        }
        return original(chunk as Parameters<typeof original>[0]);
    }) as typeof process.stderr.write;
    process.stderr.write = write;
    try {
        await fn();
    } finally {
        process.stderr.write = original;
    }
    return chunks.join('');
};

/** 同 captureStderr，但 fn 抛错时也返回已捕获文本（供「先告警后上抛」场景断言） */
const captureStderrLoose = async (
    fn: () => Promise<void>,
): Promise<{ text: string; error: unknown }> => {
    const chunks: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    const write = ((chunk: unknown): boolean => {
        if (typeof chunk === 'string') {
            chunks.push(chunk);
        }
        return original(chunk as Parameters<typeof original>[0]);
    }) as typeof process.stderr.write;
    process.stderr.write = write;
    let error: unknown = null;
    try {
        await fn();
    } catch (caught) {
        error = caught;
    } finally {
        process.stderr.write = original;
    }
    return { text: chunks.join(''), error };
};

/** 从 tee 捕获的输出里提取 dry-run 的 {"tool":…} 行 */
const dryRunLineOf = (captured: string): Record<string, unknown> => {
    const line = captured
        .split('\n')
        .map((item) => item.trim())
        .filter((item) => item.startsWith('{"tool":'))
        .pop();
    assert.ok(line !== undefined, `未捕获 dry-run 输出：${captured}`);
    return JSON.parse(line) as Record<string, unknown>;
};

test('runToolCommand：--dry-run 打印 {tool,args} 且不建连不发请求', async () => {
    const fake = makeFakeClient(textResult({ rows: [] }));
    const ctx = makeCtx({ dryRun: true });
    const out = await captureStdout(() =>
        runToolCommand(
            [
                { tool: 'get_mcp_docs', args: { topic: 'overview' } },
                { tool: 'get_site_info', args: {} },
            ],
            ctx,
            {
                createClient: async () => {
                    throw new Error('dry-run 不应创建客户端');
                },
            },
        ),
    );
    const toolLines = out
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('{"tool":'));
    assert.equal(toolLines.length, 2, `数组逐条打印：${out}`);
    assert.deepEqual(JSON.parse(toolLines[0] as string), {
        tool: 'get_mcp_docs',
        args: { topic: 'overview' },
    });
    assert.deepEqual(JSON.parse(toolLines[1] as string), {
        tool: 'get_site_info',
        args: {},
    });
    assert.equal(fake.callCount(), 0);
});

test('runToolCommand：正常路径走假 client 并渲染结果', async () => {
    const fake = makeFakeClient(textResult({ rows: [{ a: 1 }, { a: 2 }] }));
    const ctx = makeCtx({});
    const out = await captureStdout(() =>
        runToolCommand(
            { tool: 'get_mcp_docs', args: {} },
            ctx,
            {
                createClient: async () => fake.client,
            },
        ),
    );
    assert.equal(fake.callCount(), 1);
    assert.ok(out.includes('"rows"'), `stdout 应含行数据：${out}`);
});

/* 查询结果截断告警：服务端 truncated = rows.length >= effectiveLimit（受 --limit /
 * maxQueryLimit / csvCellsLimit 共同约束），--out / --csv 写出的同样是截断数据；
 * 无 truncated 元数据时查询类工具也提醒「无法确认完整性」，--quiet 不关闭本告警 */

const runTruncated = async (
    result: ToolResult,
    overrides: Partial<GlobalOptions>,
    tool: string = 'get_mcp_docs',
    args: Record<string, unknown> = {},
): Promise<string> => {
    const fake = makeFakeClient(result, tool);
    const ctx = makeCtx(overrides);
    return captureStderr(() =>
        runToolCommand({ tool, args }, ctx, {
            createClient: async () => fake.client,
        }),
    );
};

test('runToolCommand：结果 truncated=true（content text JSON）→ stderr 告警含工具名与行数', async () => {
    const stderrText = await runTruncated(
        textResult({ rows: [{ a: 1 }], rowCount: 500, truncated: true }),
        { quiet: false },
    );
    assert.match(stderrText, /\[warn\]/);
    assert.match(stderrText, /get_mcp_docs 结果已截断/);
    assert.match(stderrText, /500 行/);
    assert.match(stderrText, /--out \/ --csv/);
});

test('runToolCommand：truncated 在 structuredContent 上同样识别', async () => {
    const stderrText = await runTruncated(
        {
            structuredContent: { rows: [], rowCount: 0, truncated: true },
            content: [],
            isError: false,
        },
        { quiet: false },
    );
    assert.match(stderrText, /结果已截断/);
});

test('runToolCommand：truncated=false 信任服务端；非查询工具无元数据不告警', async () => {
    const complete = await runTruncated(
        textResult({ rows: [{ a: 1 }], rowCount: 1, truncated: false }),
        { quiet: false },
    );
    assert.doesNotMatch(complete, /截断/);

    // 非查询类工具没有 truncated 字段：无法判断完整性也不打扰（如 docs 类普通 JSON 返回）
    const nonQuery = await runTruncated(textResult({ rows: [{ a: 1 }] }), { quiet: false });
    assert.doesNotMatch(nonQuery, /截断/);

    // 查询根本没执行的阻断 payload（带 status，如 dashboard_selection_required）：
    // 没有行可谈，不提醒「无法确认完整性」
    const blocked = await runTruncated(
        textResult({ status: 'dashboard_selection_required', candidates: [], hint: '请选择看板' }),
        { quiet: false },
        'run_saved_chart',
    );
    assert.doesNotMatch(blocked, /截断/);
    assert.doesNotMatch(blocked, /无法确认/);
});

test('runToolCommand：查询工具无 truncated 字段 → 提醒无法确认完整性（附行数与请求上限）', async () => {
    const stderrText = await runTruncated(
        textResult({ rows: [{ a: 1 }, { a: 2 }] }),
        { quiet: false },
        'run_semantic_metric_query',
        { limit: 100 },
    );
    assert.match(stderrText, /\[warn\] run_semantic_metric_query 服务端未返回截断元数据/);
    assert.match(stderrText, /无法确认结果是否完整/);
    assert.match(stderrText, /（返回 2 行，请求上限 100 行）/);
    assert.match(stderrText, /请核对 --limit 与服务端上限，或缩小筛选范围分批查询/);
});

test('runToolCommand：query flat 裸 CSV（无截断元数据）→ 同样提醒，行数取 CSV 解析', async () => {
    const stderrText = await runTruncated(
        {
            content: [{ type: 'text', text: 'date,city\n2024-01,上海\n2024-02,北京' }],
            isError: false,
        },
        { quiet: false },
        'run_metric_query',
        { vizConfig: { exploreName: 'e', limit: 50 } },
    );
    assert.match(stderrText, /run_metric_query 服务端未返回截断元数据/);
    assert.match(stderrText, /返回 2 行/);
    assert.match(stderrText, /请求上限 50 行/);
});

test('runToolCommand：--quiet 不再关闭截断告警（正确性信号，非闲聊）', async () => {
    // truncated=true：quiet 下仍然告警
    const flagged = await runTruncated(
        textResult({ rows: [{ a: 1 }], rowCount: 500, truncated: true }),
        { quiet: true },
    );
    assert.match(flagged, /结果已截断/);

    // 无元数据的查询工具：quiet 下同样提醒
    const noMeta = await runTruncated(
        textResult({ rows: [{ a: 1 }] }),
        { quiet: true },
        'run_metric_query',
        { vizConfig: { limit: 500 } },
    );
    assert.match(noMeta, /服务端未返回截断元数据/);
});

test('runToolCommand：truncated=true 且服务端带回 requestedLimit/appliedLimit → 附「（请求 X 行 / 生效上限 Y 行）」', async () => {
    const stderrText = await runTruncated(
        {
            structuredContent: {
                rows: [],
                rowCount: 500,
                truncated: true,
                requestedLimit: 5000,
                appliedLimit: 500,
            },
            content: [],
            isError: false,
        },
        { quiet: false },
        'run_semantic_metric_query',
        { limit: 5000 },
    );
    assert.match(stderrText, /结果已截断（返回 500 行已达上限）/);
    assert.match(stderrText, /（请求 5000 行 \/ 生效上限 500 行）/);
});

test('runToolCommand：truncated=true 但无 requestedLimit/appliedLimit → 不附请求/生效括号', async () => {
    const stderrText = await runTruncated(
        textResult({ rows: [{ a: 1 }], rowCount: 500, truncated: true }),
        { quiet: false },
    );
    assert.match(stderrText, /结果已截断/);
    assert.doesNotMatch(stderrText, /请求/);
    assert.doesNotMatch(stderrText, /生效上限/);
});

test('runToolCommand：payload 带 rowCount 无 truncated → 告警取服务端 rowCount 而非本地 1 行', async () => {
    // run_dashboard_tiles 形状：整板对象带 rowCount，本地 pickRows 只会把它当 1 行
    const stderrText = await runTruncated(
        {
            content: [{
                type: 'text',
                text: JSON.stringify({
                    dashboardUuid: UUID,
                    name: '看板',
                    projectUuid: UUID,
                    tiles: [{ a: 1 }, { b: 2 }],
                    rowCount: 42,
                }),
            }],
            isError: false,
        },
        { quiet: false },
        'run_dashboard_tiles',
    );
    assert.match(stderrText, /run_dashboard_tiles 服务端未返回截断元数据/);
    assert.match(stderrText, /返回 42 行/);
    assert.doesNotMatch(stderrText, /返回 1 行/);
});

test('runToolCommand：坏 CSV → 先发无元数据告警（不带行数）不抛，渲染再按 PARSE_ERROR 上抛', async () => {
    const fake = makeFakeClient(
        {
            content: [{ type: 'text', text: '{"a":1,"b":2\n"row","two",extra' }],
            isError: false,
        },
        'run_metric_query',
    );
    const ctx = makeCtx({ quiet: false });
    const { text, error } = await captureStderrLoose(() =>
        runToolCommand(
            { tool: 'run_metric_query', args: { vizConfig: { limit: 100 } } },
            ctx,
            { createClient: async () => fake.client },
        ),
    );
    // 告警先行：warnIfTruncated 自己吞掉解析失败，不改变既有 PARSE_ERROR 退出路径
    assert.match(text, /run_metric_query 服务端未返回截断元数据/);
    assert.match(text, /请求上限 100 行/);
    assert.doesNotMatch(text, /返回 \d+ 行/);
    assert.ok(
        error instanceof CliError && error.code === 'PARSE_ERROR',
        `坏 CSV 渲染应按 PARSE_ERROR 上抛，实际：${String(error)}`,
    );
});

test('runToolCommand：过期 OAuth 凭证先预刷新，再用新凭证建客户端', async () => {
    const fake = makeFakeClient(textResult({ rows: [] }));
    const expired = {
        mode: 'oauth' as const,
        clientId: 'msy-x-cli',
        clientSecret: 'secret',
        redirectUri: '',
        accessToken: 'old-access',
        accessExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        refreshToken: 'old-refresh',
        scope: 'mcp:read',
    };
    const refreshed = { ...expired, accessToken: 'new-access' };
    const seen: string[] = [];
    const ensureFresh = async () => refreshed;

    await captureStdout(() =>
        runToolCommand({ tool: 'get_mcp_docs', args: {} }, { ...makeCtx({}), credentials: expired }, {
            createClient: async ({ credentials }) => {
                seen.push(credentials?.mode === 'oauth' ? credentials.accessToken : 'non-oauth');
                return fake.client;
            },
            ensureFresh,
        }),
    );

    assert.deepEqual(seen, ['new-access'], '建客户端时应已换成新的 access token');
    assert.equal(fake.callCount(), 1);
});

test('runToolCommand：预刷新被服务端否掉（AUTH_REQUIRED）时直接上抛，不发请求', async () => {
    const fake = makeFakeClient(textResult({ rows: [] }));
    const expired = {
        mode: 'oauth' as const,
        clientId: 'msy-x-cli',
        clientSecret: 'secret',
        redirectUri: '',
        accessToken: 'old-access',
        accessExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        refreshToken: 'old-refresh',
        scope: 'mcp:read',
    };
    await assert.rejects(
        () =>
            runToolCommand({ tool: 'get_site_info', args: {} }, { ...makeCtx({}), credentials: expired }, {
                createClient: async () => {
                    throw new Error('不应创建客户端');
                },
                ensureFresh: async () => {
                    throw new CliError({
                        code: 'AUTH_REQUIRED',
                        message: '刷新访问令牌失败，该站点凭证已失效',
                        hint: '运行 msy-x auth login 重新登录',
                    });
                },
            }),
        (error: unknown) =>
            error instanceof CliError && error.code === 'AUTH_REQUIRED',
    );
    assert.equal(fake.callCount(), 0);
});

test('runToolCommand：未登录（无凭证）遇 AUTH_REQUIRED 不重试直接上抛', async () => {
    let calls = 0;
    const client: McpClient = {
        listTools: async () => [],
        callTool: async () => {
            calls += 1;
            throw new CliError({
                code: 'AUTH_REQUIRED',
                message: '未登录或凭证已失效',
            });
        },
        close: async () => undefined,
    };
    const ctx = makeCtx({}); // credentials: null
    await assert.rejects(
        runToolCommand({ tool: 'get_site_info', args: {} }, ctx, {
            createClient: async () => client,
        }),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.equal(error.code, 'AUTH_REQUIRED');
            return true;
        },
    );
    assert.equal(calls, 1, '无凭证时不做 401 重试');
});

test('writeResult：--out 写文件 0600 且 stdout 只回摘要', async () => {
    const { writeResult } = await import('../cli/output');
    const { stat, rm } = await import('node:fs/promises');
    const outPath = `/tmp/msy-x-cli-out-${process.pid}.json`;
    const ctx = makeCtx({ out: outPath });
    const out = await captureStdout(() =>
        writeResult({
            tool: 'run_semantic_metric_query',
            result: textResult({ rows: [{ a: 1 }, { a: 2 }, { a: 3 }] }),
            ctx,
        }),
    );
    const summary = JSON.parse(
        out.split('\n').filter((line) => line.startsWith('{')).pop() ?? '',
    ) as { written: string; rows: number; bytes: number };
    assert.equal(summary.written, outPath);
    assert.equal(summary.rows, 3);
    assert.ok(summary.bytes > 0);
    const info = await stat(outPath);
    // 0600 = owner rw（Linux 权限位掩）
    // eslint-disable-next-line no-bitwise
    assert.equal(info.mode & 0o777, 0o600);
    await rm(outPath, { force: true });
});

/* ------------------------------------------------------------------ */
/* 挂载：全部 CommandSpec 注册、code 别名、--csv 门控与缺 --space 退出   */
/* ------------------------------------------------------------------ */

test('挂载：全部命令注册且名字唯一（含 auth/site/doctor/tools/call/别名，共 37 个）', () => {
    const specs = registeredSpecs();
    const names = specs.map((spec) => spec.name);
    assert.equal(new Set(names).size, names.length, '命令名不应重复');
    // 旧断言清单缺 project use/project show/spaces find，这里补全为完整清单
    assert.equal(names.length, 37, `应注册 37 个命令，实际 ${names.length}`);
    for (const expected of [
        'info',
        'access',
        'project list',
        'project use <projectUuid>',
        'project show',
        'site list',
        'site show',
        'site use <name>',
        'auth login',
        'auth status',
        'auth logout',
        'login',
        'logout',
        'search <query>',
        'spaces list',
        'spaces find <query>',
        'explores list',
        'explores show <exploreName>',
        'fields find <query>',
        'values <fieldId>',
        'query',
        'query flat',
        'dashboards list',
        'dashboards find <query>',
        'dashboards tiles <dashboardUuid>',
        'dashboards run <dashboardUuid>',
        'dashboards get <dashboardUuid>',
        'dashboards map',
        'charts list',
        'charts find <query>',
        'charts get <chartUuid>',
        'charts run <chartUuid>',
        'docs [topic]',
        'tools list',
        'tools describe <name>',
        'doctor',
        'call <tool>',
    ]) {
        assert.ok(names.includes(expected), `缺少命令 ${expected}`);
    }
});

const runProgram = async (argv: string[]): Promise<string> =>
    captureStdout(async () => {
        const program = new Command();
        registerCommands(program);
        await program.parseAsync(argv, { from: 'user' });
    });


test('挂载端到端：query --dry-run 输出 run_semantic_metric_query', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        const out = await runProgram([
            'query',
            '-e',
            'pinleibaohsm_cls_top',
            '--dimensions',
            'cls_4',
            '--metrics',
            'total_cls4_amount',
            '--filter',
            'period=2026Q2',
            '--dry-run',
        ]);
        const parsed = dryRunLineOf(out) as {
            tool: string;
            args: {
                filters?: { dimensions?: Array<Record<string, unknown>> };
            };
        };
        assert.equal(parsed.tool, 'run_semantic_metric_query');
        assert.equal(parsed.args.filters?.dimensions?.[0]?.fieldId, 'period');
        assert.equal(parsed.args.filters?.dimensions?.[0]?.operator, 'equals');
        assert.deepEqual(parsed.args.filters?.dimensions?.[0]?.values, ['2026Q2']);
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

/**
 * 隔离配置下跑**真实入口装配**（buildProgram：enablePositionalOptions / exitOverride /
 * 屏蔽 commander 文案），返回 stdout 与抛出的错误（两者都要断言）。
 * 不复用上面的 runProgram：那是裸 new Command()，没开 positional options，
 * `query flat -e x` 会把 -e 吃给父命令，与真实 CLI 行为不一致。
 */
const runProgramOutcome = async (
    argv: string[],
): Promise<{ stdout: string; error: unknown }> => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    let error: unknown = null;
    try {
        const stdout = await captureStdout(async () => {
            try {
                const program = buildProgram();
                registerCommands(program);
                await program.parseAsync(argv, { from: 'user' });
            } catch (caught) {
                error = caught;
            }
        });
        return { stdout, error };
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
};

type DryRunArgs = Record<string, unknown> & {
    filters?: { dimensions?: unknown[]; metrics?: unknown[] };
    metrics?: string[];
    vizConfig?: { sorts?: unknown[] };
};

const dryRunArgsOf = (stdout: string): DryRunArgs =>
    (dryRunLineOf(stdout) as { args: DryRunArgs }).args;

/* 重复 flag 与缺值保护：必须走真实 commander 解析（旧用例直接往 options 塞数组，
 * 测不到注册层） */

test('挂载端到端：重复 --filter 全部进入 filters.dimensions（AND），顺序保留', async () => {
    const { stdout, error } = await runProgramOutcome([
        'query', '-e', 'example', '--filter', 'cls_4=即饮茶', '--filter', 'month=202603', '--dry-run',
    ]);
    assert.equal(error, null);
    assert.deepEqual(dryRunArgsOf(stdout).filters?.dimensions, [
        { fieldId: 'cls_4', operator: 'equals', values: ['即饮茶'] },
        { fieldId: 'month', operator: 'equals', values: ['202603'] },
    ]);
});

test('挂载端到端：--filter 与 --filters-json 合并，维度与指标条件都不丢', async () => {
    const json = JSON.stringify({
        dimensions: [{ fieldId: 'x', operator: 'equals', values: [1] }],
        metrics: [{ fieldId: 'm', operator: 'gt', values: [5] }],
    });
    const { stdout, error } = await runProgramOutcome([
        'query', '-e', 'example', '--filters-json', json, '--filter', 'a=1', '--filter', 'b=2', '--dry-run',
    ]);
    assert.equal(error, null);
    const { filters } = dryRunArgsOf(stdout);
    assert.deepEqual(filters?.dimensions, [
        { fieldId: 'x', operator: 'equals', values: [1] },
        { fieldId: 'a', operator: 'equals', values: ['1'] },
        { fieldId: 'b', operator: 'equals', values: ['2'] },
    ]);
    assert.deepEqual(filters?.metrics, [{ fieldId: 'm', operator: 'gt', values: [5] }]);
});

test('挂载端到端：重复的非 repeatable 选项（--filters-json）仍只保留最后一个', async () => {
    const first = JSON.stringify({ dimensions: [{ fieldId: 'first', operator: 'equals', values: [1] }] });
    const second = JSON.stringify({ dimensions: [{ fieldId: 'second', operator: 'equals', values: [2] }] });
    const { stdout, error } = await runProgramOutcome([
        'query', '-e', 'example', '--filters-json', first, '--filters-json', second, '--dry-run',
    ]);
    assert.equal(error, null);
    assert.deepEqual(dryRunArgsOf(stdout).filters?.dimensions, [
        { fieldId: 'second', operator: 'equals', values: [2] },
    ]);
});

test('挂载端到端：query flat 重复 --sort 全部收集', async () => {
    const { stdout, error } = await runProgramOutcome([
        'query', 'flat', '-e', 'example', '--metrics', 'm', '--sort', 'a:asc', '--sort', 'b:desc', '--dry-run',
    ]);
    assert.equal(error, null);
    assert.deepEqual(dryRunArgsOf(stdout).vizConfig?.sorts, [
        { fieldId: 'a', descending: false },
        { fieldId: 'b', descending: true },
    ]);
});

test('挂载端到端：必填值选项缺值 → USAGE 且不产出 dry-run 请求（下一选项不被当成值）', async () => {
    for (const argv of [
        ['query', '-e', 'example', '--metrics', '--filter', 'cls_4=即饮茶'],
        ['query', '--metrics', '-e', 'example'],
        ['query', '-e', 'example', '--limit', '--json'],
        ['query', '-e', 'example', '--metrics', '--filter=cls_4=即饮茶'],
        // 全局 <value> 选项（根 program 与叶子两处）同样装配：修复前 --project --json
        // 会把 "--json" 当 projectUuid 发出去，exit 0
        ['--project', '--json', 'query', '-e', 'example'],
        ['--site', '--json', 'query', '-e', 'example'],
        ['query', '-e', 'example', '--out', '--json'],
        // 兄弟命令的 flag 也要认得：--sort 属于 query flat，修复前被当成 metrics 的值、
        // a:asc 被静默丢掉
        ['query', '-e', 'example', '--metrics', '--sort', 'a:asc'],
    ]) {
        const { stdout, error } = await runProgramOutcome([...argv, '--dry-run']);
        assert.ok(error instanceof CliError, `${argv.join(' ')} 应抛 CliError`);
        assert.equal(error.code, 'USAGE');
        assert.equal(error.exitCode, 2);
        assert.match(error.message, /缺少参数值/);
        assert.doesNotMatch(stdout, /\{"tool":/, '缺值时不得产出请求');
    }
});

test('挂载端到端：全局选项缺值的报错点名该选项（--project --json → --project 缺少参数值）', async () => {
    const { error } = await runProgramOutcome([
        '--site', 'x', '--project', '--json', '--dry-run', 'query', '-e', 'example',
    ]);
    assert.ok(error instanceof CliError);
    assert.match(error.message, /--project 缺少参数值/);
    assert.match(error.message, /"--json"/);
    assert.match(error.hint ?? '', /--project=/);
});

test('挂载层：repeatable 与 defaultValue 同时声明在注册时直接抛错（collector 会丢字符串默认值）', () => {
    assert.throws(
        () =>
            makeOptionParser(
                { flags: '--x <v>', description: '', repeatable: true, defaultValue: 'D' },
                new Set(),
            ),
        /repeatable 与 defaultValue/,
    );
    // 已注册的 spec 没有这种组合（否则 registerCommands 时就会炸）
    for (const spec of registeredSpecs()) {
        for (const option of spec.options) {
            assert.ok(
                !(option.repeatable === true && option.defaultValue !== undefined),
                `${spec.name} ${option.flags} repeatable 与 defaultValue 同时设置`,
            );
        }
    }
});

test('挂载端到端：--metrics "" 与省略 --metrics 都是合法的空指标数组', async () => {
    const empty = await runProgramOutcome([
        'query', '-e', 'example', '--metrics', '', '--filter', 'month=202603', '--dry-run',
    ]);
    assert.equal(empty.error, null);
    assert.deepEqual(dryRunArgsOf(empty.stdout).metrics, []);
    assert.deepEqual(dryRunArgsOf(empty.stdout).filters?.dimensions, [
        { fieldId: 'month', operator: 'equals', values: ['202603'] },
    ]);

    const omitted = await runProgramOutcome(['query', '-e', 'example', '--dimensions', 'a', '--dry-run']);
    assert.equal(omitted.error, null);
    assert.deepEqual(dryRunArgsOf(omitted.stdout).metrics, []);
});

test('挂载端到端：缺值保护不误伤以 - 开头的合法值', async () => {
    // 以 - 开头但不是本命令已知 flag 的值照常接受（只认已知 flag，不按前缀一刀切）
    const { stdout, error } = await runProgramOutcome([
        'query', '-e', 'example', '--filter', '-odd_field=1', '--dry-run',
    ]);
    assert.equal(error, null);
    assert.deepEqual(dryRunArgsOf(stdout).filters?.dimensions, [
        { fieldId: '-odd_field', operator: 'equals', values: ['1'] },
    ]);
});

test('挂载端到端：dashboards code 别名 → get_dashboard_code', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        const out = await runProgram([
            'dashboards',
            'code',
            'd-alias-1',
            '--dry-run',
        ]);
        const parsed = dryRunLineOf(out) as {
            tool: string;
            args: { dashboardUuid?: string };
        };
        assert.equal(parsed.tool, 'get_dashboard_code');
        assert.equal(parsed.args.dashboardUuid, 'd-alias-1');
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('挂载端到端：dashboards list 省略 --space 不带 spaceUuid', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        const out = await runProgram(['dashboards', 'list', '--dry-run']);
        const parsed = dryRunLineOf(out) as {
            tool: string;
            args: Record<string, unknown>;
        };
        assert.equal(parsed.tool, 'list_dashboards');
        assert.ok(
            !('spaceUuid' in parsed.args),
            '省略 --space 时不应携带 spaceUuid',
        );
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('挂载端到端：非数据命令 --csv 退 USAGE', async () => {
    await assert.rejects(
        runProgram(['info', '--csv']),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.equal(error.code, 'USAGE');
            return true;
        },
    );
});

test('挂载端到端：doctor 本地检查输出逐行 [status] name — detail 且不联网', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        // 显式 --table：D6 后 doctor 读已解析的 ctx.format（测试环境非 TTY 默认 json）
        const out = await runProgram(['doctor', '--table']);
        const lines = out
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => /^\[(ok|warn|fail)\] \S+ — /.test(line));
        assert.ok(lines.length >= 4, `应逐行输出检查项：${out}`);
        assert.ok(
            lines.some((line) => line.startsWith('[ok] node-version')),
            `应包含 node-version：${out}`,
        );
        assert.ok(
            lines.some((line) => line.includes('site-resolution')),
            `应包含 site-resolution：${out}`,
        );
        assert.ok(
            !lines.some((line) => line.startsWith('[fail]')),
            `本地检查不应有 fail（文件不存在走默认配置）：${out}`,
        );
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('挂载端到端：doctor --remote 未登录退 3（stdout 检查行 + stderr 单行 JSON）', async () => {
    const previous = process.env.MSY_X_CONFIG;
    const dir = await mkdtemp(path.join(tmpdir(), 'msy-x-doctor-e2e-'));
    const file = path.join(dir, 'none.yaml');
    await writeFile(
        file,
        [
            'currentSite: x',
            'sites:',
            '  x:',
            '    mcpUrl: https://x.invalid.test/api/v1/mcp',
            '    authMode: oauth',
            '    authHeader: authorization',
            'auth: {}',
            '',
        ].join('\n'),
        'utf8',
    );
    process.env.MSY_X_CONFIG = file;
    const errChunks: string[] = [];
    const errOriginal = process.stderr.write.bind(process.stderr);
    const errWrite = ((chunk: unknown): boolean => {
        if (typeof chunk === 'string') errChunks.push(chunk);
        return errOriginal(chunk as Parameters<typeof errOriginal>[0]);
    }) as typeof process.stderr.write;
    process.stderr.write = errWrite;
    try {
        // 走真实入口 main（含 stderr 单行 JSON 与退出码归一），不联网：未登录时
        // dispatch 在建连前就退 3
        const { main } = await import('../index');
        const out = await captureStdout(async () => {
            const code = await main(['node', 'msy-x', 'doctor', '--remote']);
            assert.equal(code, 3, '未登录 + --remote 应退 3');
        });
        assert.ok(
            out.split('\n').some((line) => line.includes('remote-auth')),
            `stdout 应含 remote-auth 检查行：${out}`,
        );
        assert.ok(
            out.split('\n').some((line) => line.includes('auth login')),
            `检查行应带 auth login hint：${out}`,
        );
    } finally {
        process.stderr.write = errOriginal;
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
        await rmDir(dir, { recursive: true, force: true });
    }
    const stderrText = errChunks.join('');
    assert.ok(
        stderrText.includes('AUTH_REQUIRED'),
        `stderr 应含单行错误 JSON：${stderrText}`,
    );
});

/* ------------------------------------------------------------------ */
/* 配置缺 auth 键：走真实入口 auth status 应退 0（线上 Windows 案例）        */
/* ------------------------------------------------------------------ */

test('挂载端到端：配置缺 auth 键时 auth status 退 0 且 logged_in:false', async () => {
    // 2026-12-14 Windows：%APPDATA%\msy-x\config.yaml 只有 currentSite + sites，
    // 0.3.3 及之前连 auth login 都在解析配置时退 2 报 CONFIG，连接器判成授权失败
    const previous = process.env.MSY_X_CONFIG;
    const dir = await mkdtemp(path.join(tmpdir(), 'msy-x-noauth-e2e-'));
    const file = path.join(dir, 'config.yaml');
    await writeFile(
        file,
        [
            'currentSite: x',
            'sites:',
            '  x:',
            '    mcpUrl: https://x.invalid.test/api/v1/mcp',
            '    authMode: oauth',
            '    authHeader: authorization',
            '',
        ].join('\n'),
        'utf8',
    );
    process.env.MSY_X_CONFIG = file;
    try {
        const { main } = await import('../index');
        const out = await captureStdout(async () => {
            const code = await main([
                'node',
                'msy-x',
                '--mcp-url',
                'https://x.invalid.test/api/v1/mcp',
                'auth',
                'status',
            ]);
            assert.equal(code, 0, '缺 auth 键应按未登录退 0，而不是 CONFIG 退 2');
        });
        const jsonLine = out.split('\n').find((line) => line.startsWith('{"logged_in"'));
        assert.ok(jsonLine, `stdout 应有 logged_in 开头的 JSON 行：${out}`);
        const status = JSON.parse(jsonLine as string) as {
            logged_in: boolean;
            site: string;
        };
        assert.equal(status.logged_in, false);
        assert.equal(status.site, 'x');
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
        await rmDir(dir, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------ */
/* D6/T8：doctor 非 TTY 默认 JSON（读已解析的 ctx.format）              */
/* ------------------------------------------------------------------ */

test('挂载端到端 D6/T8：doctor 管道（非 TTY）默认输出 JSON', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    const { isTTY } = process.stdout;
    process.stdout.isTTY = undefined; // 模拟管道/重定向
    try {
        const out = await runProgram(['doctor']);
        const jsonLine = out
            .split('\n')
            .map((line) => line.trim())
            .find((line) => line.startsWith('{"ok"'));
        assert.ok(jsonLine !== undefined, `非 TTY 应默认 JSON：${out}`);
        const parsed = JSON.parse(jsonLine) as {
            ok: boolean;
            checks: Array<{ name: string; status: string }>;
        };
        assert.equal(typeof parsed.ok, 'boolean');
        assert.ok(parsed.checks.length >= 4);
        assert.ok(parsed.checks.some((item) => item.name === 'node-version'));
    } finally {
        process.stdout.isTTY = isTTY;
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

/* ------------------------------------------------------------------ */
/* D7/T10：xml / none 文本源的输出契约                                   */
/* ------------------------------------------------------------------ */

const XML_TEXT = '<explores><explore name="pinleibaohsm_cls_top"/></explores>';
const MARKDOWN_TEXT = '# 概览\n\n先用 explores list 找表，再用 query 取数。';

const xmlResult: ToolResult = {
    content: [{ type: 'text', text: XML_TEXT }],
    isError: false,
};

const markdownResult: ToolResult = {
    content: [{ type: 'text', text: MARKDOWN_TEXT }],
    isError: false,
};

/** writeResult 一次性写出整个 JSON 文档（单行或缩进多行），直接整体解析 */
const parseCapturedJson = (captured: string): Record<string, unknown> => {
    const text = captured.trim();
    assert.ok(text.startsWith('{'), `未捕获 JSON 输出：${captured}`);
    return JSON.parse(text) as Record<string, unknown>;
};

test('D7/T10：xml 源（find_explores）--json 输出 {"text":…}', async () => {
    const { writeResult } = await import('../cli/output');
    const out = await captureStdout(() =>
        writeResult({ tool: 'find_explores', result: xmlResult, ctx: makeCtx() }),
    );
    assert.deepEqual(parseCapturedJson(out), { text: XML_TEXT });
});

test('D7/T10：markdown 源（get_mcp_docs）--json 输出 {"text":…}', async () => {
    const { writeResult } = await import('../cli/output');
    const out = await captureStdout(() =>
        writeResult({ tool: 'get_mcp_docs', result: markdownResult, ctx: makeCtx() }),
    );
    assert.deepEqual(parseCapturedJson(out), { text: MARKDOWN_TEXT });
});

test('D7/T10：xml 源 --envelope 输出 {ok,tool,data:{text},meta}，meta 含 projectUuid（D8）', async () => {
    const { writeResult } = await import('../cli/output');
    const ctx = makeCtx({ envelope: true, projectUuid: 'proj-uuid-1' });
    const out = await captureStdout(() =>
        writeResult({ tool: 'find_explores', result: xmlResult, ctx }),
    );
    const parsed = parseCapturedJson(out) as unknown as {
        ok: boolean;
        tool: string;
        data: { text: string };
        meta: Record<string, unknown>;
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tool, 'find_explores');
    assert.deepEqual(parsed.data, { text: XML_TEXT });
    assert.deepEqual(Object.keys(parsed.meta), ['site', 'projectUuid', 'durationMs']);
    assert.equal(parsed.meta.projectUuid, 'proj-uuid-1');
});

test('D8：--envelope 未指定 projectUuid 时 meta.projectUuid 为 null', async () => {
    const { writeResult } = await import('../cli/output');
    const ctx = makeCtx({ envelope: true }); // projectUuid: null
    const out = await captureStdout(() =>
        writeResult({ tool: 'find_explores', result: xmlResult, ctx }),
    );
    const parsed = parseCapturedJson(out) as unknown as {
        meta: Record<string, unknown>;
    };
    assert.deepEqual(Object.keys(parsed.meta), ['site', 'projectUuid', 'durationMs']);
    assert.equal(parsed.meta.projectUuid, null);
});

test('D7/T10：xml 源 table 模式原样输出文本并在 stderr 提示非表格文本', async () => {
    const { writeResult } = await import('../cli/output');
    const ctx = { ...makeCtx({ quiet: false }), format: 'table' as const };
    let stdout = '';
    const stderrText = await captureStderr(async () => {
        stdout = await captureStdout(() =>
            writeResult({ tool: 'find_explores', result: xmlResult, ctx }),
        );
    });
    assert.ok(stdout.includes(XML_TEXT), `table 模式应原样输出文本：${stdout}`);
    assert.ok(!stdout.includes('{"text"'), `table 模式不应输出 JSON 包装：${stdout}`);
    assert.ok(
        stderrText.includes('该工具返回非表格文本'),
        `stderr 应提示非表格文本：${stderrText}`,
    );
});

test('D7/T10：xml 源 --out 写 {"text":…} JSON（非裸文本），stdout 只回摘要', async () => {
    const { writeResult } = await import('../cli/output');
    const outPath = `/tmp/msy-x-cli-text-out-${process.pid}.json`;
    try {
        // 解析后 format=table（TTY 默认）也要落 JSON：文件只写 JSON/CSV
        const ctx = { ...makeCtx({ out: outPath, quiet: false }), format: 'table' as const };
        const out = await captureStdout(() =>
            writeResult({ tool: 'find_explores', result: xmlResult, ctx }),
        );
        const summary = JSON.parse(
            out.split('\n').filter((line) => line.startsWith('{')).pop() ?? '',
        ) as { written: string; rows: number | null; bytes: number };
        assert.equal(summary.written, outPath);
        assert.equal(summary.rows, null, 'xml 源无行数据');
        assert.ok(summary.bytes > 0);
        const fileText = await readFile(outPath, 'utf8');
        assert.deepEqual(JSON.parse(fileText), { text: XML_TEXT });
    } finally {
        await rmDir(outPath, { force: true });
    }
});

/* ------------------------------------------------------------------ */
/* D14/T7：多调用命令（info，3 个工具）的合并输出                         */
/* ------------------------------------------------------------------ */

const INFO_RESPONSES: Record<string, unknown> = {
    get_site_info: { siteUrl: 'https://x.brandct.com', total: 7 },
    get_lightdash_version: { version: '0.2000.0' },
    get_current_project: { projectUuid: 'p1', name: '品牌CT' },
};

const makeInfoClient = (state: { calls: string[] }): McpClient => ({
    listTools: async () => [],
    callTool: async (call: ToolCall) => {
        state.calls.push(call.tool);
        return textResult(INFO_RESPONSES[call.tool] ?? {});
    },
    close: async () => undefined,
});

const INFO_CALLS: ToolCall[] = [
    { tool: 'get_site_info', args: {} },
    { tool: 'get_lightdash_version', args: {} },
    { tool: 'get_current_project', args: {} },
];

test('D14/T7：多调用命令 stdout 输出单个合并 JSON 对象（JSON.parse 成功）', async () => {
    const state = { calls: [] as string[] };
    const out = await captureStdout(() =>
        runToolCommand(INFO_CALLS, makeCtx(), {
            createClient: async () => makeInfoClient(state),
        }),
    );
    const parsed = JSON.parse(out.trim()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(parsed), [
        'get_site_info',
        'get_lightdash_version',
        'get_current_project',
    ]);
    assert.deepEqual(parsed.get_site_info, INFO_RESPONSES.get_site_info);
    assert.deepEqual(parsed.get_current_project, INFO_RESPONSES.get_current_project);
    assert.deepEqual(state.calls, [
        'get_site_info',
        'get_lightdash_version',
        'get_current_project',
    ]);
});

test('D14/T7：多调用命令 --out 一次写盘不覆盖，stdout 只回 {written,calls,bytes}', async () => {
    const state = { calls: [] as string[] };
    const outPath = `/tmp/msy-x-cli-multi-out-${process.pid}.json`;
    try {
        const ctx = makeCtx({ out: outPath });
        const out = await captureStdout(() =>
            runToolCommand(INFO_CALLS, ctx, {
                createClient: async () => makeInfoClient(state),
            }),
        );
        const summaryLines = out
            .split('\n')
            .filter((line) => line.trim().startsWith('{'));
        assert.equal(summaryLines.length, 1, `stdout 应只有一条摘要：${out}`);
        const summary = JSON.parse(summaryLines[0] as string) as {
            written: string;
            calls: number;
            bytes: number;
        };
        assert.equal(summary.written, outPath);
        assert.equal(summary.calls, 3);
        assert.ok(summary.bytes > 0);
        const fileParsed = JSON.parse(await readFile(outPath, 'utf8')) as Record<
            string,
            unknown
        >;
        assert.deepEqual(Object.keys(fileParsed), [
            'get_site_info',
            'get_lightdash_version',
            'get_current_project',
        ]);
        assert.ok(!('written' in fileParsed), '文件内容应是数据本体而非摘要');
    } finally {
        await rmDir(outPath, { force: true });
    }
});

test('D14：多调用命令 --envelope 时 data 为合并对象、tool 为逗号连接的工具名', async () => {
    const state = { calls: [] as string[] };
    const ctx = makeCtx({ envelope: true, projectUuid: 'proj-uuid-1' });
    const out = await captureStdout(() =>
        runToolCommand(INFO_CALLS, ctx, {
            createClient: async () => makeInfoClient(state),
        }),
    );
    const parsed = JSON.parse(out.trim()) as {
        ok: boolean;
        tool: string;
        data: Record<string, unknown>;
        meta: Record<string, unknown>;
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tool, 'get_site_info,get_lightdash_version,get_current_project');
    assert.deepEqual(Object.keys(parsed.data), [
        'get_site_info',
        'get_lightdash_version',
        'get_current_project',
    ]);
    assert.equal(parsed.meta.projectUuid, 'proj-uuid-1');
});

/* ------------------------------------------------------------------ */
/* D9/T11：--page-size > 100 截断告警                                    */
/* ------------------------------------------------------------------ */

test('D9/T11：search --page-size 300 → 截断到 100 且 stderr 出现告警', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        let stdout = '';
        const stderrText = await captureStderr(async () => {
            stdout = await runProgram([
                'search',
                'foo',
                '--page-size',
                '300',
                '--dry-run',
            ]);
        });
        const parsed = dryRunLineOf(stdout) as {
            tool: string;
            args: { pageSize?: number };
        };
        assert.equal(parsed.tool, 'find_content');
        assert.equal(parsed.args.pageSize, 100, '应截断到 100');
        assert.ok(
            stderrText.includes('--page-size 300'),
            `告警应含原始值：${stderrText}`,
        );
        assert.ok(
            stderrText.includes('100') && stderrText.includes('截断'),
            `告警应说明截断：${stderrText}`,
        );
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('D9/T11：--quiet 关闭截断告警', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        const stderrText = await captureStderr(async () => {
            await runProgram(['search', 'foo', '--page-size', '300', '--quiet', '--dry-run']);
        });
        assert.ok(
            !stderrText.includes('截断'),
            `--quiet 不应输出截断告警：${stderrText}`,
        );
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('D18/T12：call --args 传工具入参，全局 --json 恢复输出格式语义', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        // --args 提供工具入参；--json 是全局输出格式 flag（布尔），二者共存不冲突
        const out = await runProgram([
            'call',
            'get_site_info',
            '--args',
            '{"a":1}',
            '--json',
            '--dry-run',
        ]);
        const parsed = dryRunLineOf(out) as {
            tool: string;
            args: Record<string, unknown>;
        };
        assert.equal(parsed.tool, 'get_site_info');
        assert.deepEqual(parsed.args, { a: 1 });
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('D18/T12：call --args 与 --file 互斥 → USAGE', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        await assert.rejects(
            runProgram([
                'call',
                'get_site_info',
                '--args',
                '{}',
                '--file',
                'x.json',
                '--dry-run',
            ]),
            (error: unknown) => {
                assert.ok(error instanceof CliError);
                assert.equal(error.code, 'USAGE');
                assert.ok(
                    `${error.message}`.includes('--args 与 --file 互斥'),
                    `应提示互斥：${error.message}`,
                );
                return true;
            },
        );
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('D18/T12：call 的 --json 不再吃参数值（解析为布尔 flag，旧写法 --json <obj> 的值被丢弃）', async () => {
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = '/tmp/msy-x-cli-integration-none.yaml';
    try {
        // 旧写法 --json '<obj>'：--json 是全局布尔 flag（输出格式），
        // '<obj>' 成为单位参数被丢弃 → 入参为空对象（不再是工具参数）
        const out = await runProgram([
            'call',
            'get_site_info',
            '--json',
            '{}',
            '--dry-run',
        ]);
        const parsed = dryRunLineOf(out) as {
            tool: string;
            args: Record<string, unknown>;
        };
        assert.equal(parsed.tool, 'get_site_info');
        assert.deepEqual(parsed.args, {}, '旧写法的 JSON 值不再被当成工具入参');
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

/* ------------------------------------------------------------------ */
/* 顶层别名：login / logout 与 auth * 共用同一分派                       */
/* ------------------------------------------------------------------ */

test('resolveAuthSub：规范命令与顶层别名映射到同一子命令', async () => {
    const { resolveAuthSub } = await import('./index');
    assert.equal(resolveAuthSub('auth login'), 'login');
    assert.equal(resolveAuthSub('auth status'), 'status');
    assert.equal(resolveAuthSub('auth logout'), 'logout');
    assert.equal(resolveAuthSub('login'), 'login');
    assert.equal(resolveAuthSub('logout'), 'logout');
    assert.equal(resolveAuthSub('status'), null);
    assert.equal(resolveAuthSub('site list'), null);
});

test('本地凭证命令拒绝 --dry-run（避免静默写盘）', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'msyx-dryrun-'));
    const configPath = path.join(dir, 'config.yaml');
    try {
        const program = new Command();
        program.exitOverride();
        registerCommands(program);
        await assert.rejects(
            () =>
                program.parseAsync([
                    'node',
                    'msy-x',
                    'login',
                    '--dry-run',
                    '--token',
                    'x',
                    '--config',
                    configPath,
                ]),
            (error: unknown) =>
                error instanceof CliError &&
                error.code === 'USAGE' &&
                error.exitCode === 2,
        );
        // 守卫在写盘前生效：配置文件不应被创建
        await assert.rejects(() => readFile(configPath, 'utf8'));
    } finally {
        await rmDir(path.join(dir), { recursive: true, force: true });
    }
});
