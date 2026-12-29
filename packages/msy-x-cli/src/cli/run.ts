/* eslint-disable no-await-in-loop -- 顺序执行（设计稿 §6.3：数组逐条顺序 executeToolCall）与
   401 刷新重试的串行语义都是硬性要求 */
import { CliError } from './errors';
import { writeMultiResult, writeResult } from './output';
import { ensureFreshCredentials } from '../auth/refresh';
import { readConfig } from '../config/store';
import { setVerbose, logWarn, verboseLog } from '../lib/logger';
import { executeToolCall, summarizeArgs } from '../mcp/callTool';
import { createMcpClient } from '../mcp/client';
import {
    isQueryTool,
    pickPayloadStatus,
    pickReportedRowCount,
    pickRows,
    pickTruncation,
} from '../render/detect';
import type { CommandContext, McpClient, ToolCall, ToolResult } from '../types';

/**
 * 工具命令执行管道（设计稿 §3.1 / §5.1 / §6.3）：
 *
 * - `--dry-run`：逐条打印将要发送的 `{tool,args}`（数组按顺序），不发任何请求；
 * - 发请求前做一次**预刷新**：本地已知 access token 过期且是 OAuth 凭证时，
 *   先用 refresh token 换新的。原因：部分部署/网关在 token 过期时不返回 401
 *   （而是 5xx / 未知错误），那样就进不了下面的 401 刷新分支，用户只会看到
 *   SERVER_ERROR，看不出是过期需要重登；
 * - 否则 createMcpClient → 顺序 executeToolCall → cli/output.writeResult；
 * - `--verbose`（D10）：入口处 setVerbose，dry-run 分支之前即生效，
 *   便于确认将要发送的参数；实际请求/响应摘要由 executeToolCall 打印；
 * - 401（AUTH_REQUIRED）：先 ensureFreshCredentials 刷新凭证，再换新客户端重试一次；
 *   未登录（无凭证）不重试，直接抛给顶层；
 * - finally 关闭客户端；
 * - 多调用命令（>1 条 ToolCall，目前仅 `info`）：结果收集后由 writeMultiResult
 *   一次输出单个合并 JSON 对象（`--out` 一次写盘不覆盖，D14）；单条调用语义不变。
 */

export type RunToolCommandOptions = {
    /** 渲染前的本地结果变换（如 dashboards run --tile 的磁贴过滤） */
    transformResult?: (result: ToolResult) => ToolResult;
    /** 客户端工厂（默认 createMcpClient）；单测注入假 client 断言调用次数 */
    createClient?: typeof createMcpClient;
    /** 预刷新用的凭证保鲜函数（默认 ensureFreshCredentials）；单测注入以免碰网络/磁盘 */
    ensureFresh?: typeof ensureFreshCredentials;
};

const closeQuietly = (client: McpClient): Promise<void> =>
    client.close().catch(() => undefined);

/** 从 ToolCall 入参里防御性读请求行数：query 用 args.limit，query flat 用 vizConfig.limit */
const requestedLimitOf = (call: ToolCall): number | null => {
    if (typeof call.args.limit === 'number') return call.args.limit;
    const vizConfig =
        typeof call.args.vizConfig === 'object' && call.args.vizConfig !== null
            ? (call.args.vizConfig as Record<string, unknown>)
            : null;
    if (vizConfig === null) return null;
    return typeof vizConfig.limit === 'number' ? vizConfig.limit : null;
};

/** truncated=true 文案尾部补「（请求 X 行 / 生效上限 Y 行）」；未知部分省略，全未知为空串 */
const limitSuffix = (
    requestedLimit: number | null,
    appliedLimit: number | null,
): string => {
    const parts: string[] = [];
    if (requestedLimit !== null) parts.push(`请求 ${requestedLimit} 行`);
    if (appliedLimit !== null) parts.push(`生效上限 ${appliedLimit} 行`);
    return parts.length > 0 ? `（${parts.join(' / ')}）` : '';
};

/**
 * 查询类结果截断告警（stderr only，不改 stdout 数据格式与退出码）：
 * - 服务端明确 truncated=true：沿用既有文案，并按服务端带回的 requestedLimit /
 *   appliedLimit 补「（请求 X 行 / 生效上限 Y 行）」（缺失部分省略）；
 * - 服务端没带 truncated 元数据（老版本 query flat 只回裸 CSV）：查询类工具一律提醒
 *   「无法确认结果是否完整」——没有元数据不等于没截断，默认 limit 500、且
 *   effectiveLimit 还受服务端行数/单元格上限约束，`--out` 只是把截断后的行写盘；
 * - 服务端明确 truncated=false：信任服务端，不告警。
 * 注意：--quiet 不再关闭本告警（截断是正确性信号，不是闲聊）；quiet 仍按原样
 * 关闭 rows 摘要等 info 级提示（lib/logger.ts / cli/output.ts 行为不变）。
 */
const warnIfTruncated = (call: ToolCall, result: ToolResult): void => {
    const info = pickTruncation(result);
    if (info !== null) {
        if (!info.truncated) return;
        const count =
            info.rowCount === null ? '' : `（返回 ${info.rowCount} 行已达上限）`;
        const suffix = limitSuffix(info.requestedLimit, info.appliedLimit);
        logWarn(
            `${call.tool} 结果已截断${count}，不是完整结果；--out / --csv 导出的同样是截断后的数据。请缩小筛选范围、分批查询，或核对 --limit 与服务端上限${suffix}`,
        );
        return;
    }
    if (!isQueryTool(call.tool)) return;
    // 查询根本没执行的阻断 / 选择类 payload（如 dashboard_selection_required、
    // dashboard_permission_required）带 status 字段，没有行可谈，不算「无法确认完整性」
    if (pickPayloadStatus(result) !== null) return;
    // 行数优先取服务端带回的 rowCount（如 run_dashboard_tiles 的 payload 带 rowCount 但无
    // truncated，本地把整个对象当 1 行会误导）；没有再本地解析，坏 CSV 交给渲染层按
    // PARSE_ERROR 报，这里吞掉
    let rowCount = pickReportedRowCount(result);
    if (rowCount === null) {
        try {
            const picked = pickRows(result);
            rowCount = picked.rows?.length ?? null;
        } catch {
            rowCount = null;
        }
    }
    const requested = requestedLimitOf(call);
    const parts: string[] = [];
    if (rowCount !== null) parts.push(`返回 ${rowCount} 行`);
    if (requested !== null) parts.push(`请求上限 ${requested} 行`);
    const counts = parts.length > 0 ? `（${parts.join('，')}）` : '';
    logWarn(
        `${call.tool} 服务端未返回截断元数据，无法确认结果是否完整${counts}；请核对 --limit 与服务端上限，或缩小筛选范围分批查询。`,
    );
};

export const runToolCommand = async (
    calls: ToolCall | ToolCall[],
    ctx: CommandContext,
    runOptions?: RunToolCommandOptions,
): Promise<void> => {
    const list: ToolCall[] = Array.isArray(calls) ? calls : [calls];
    // 多调用（>1 条）：收集后一次输出单个合并 JSON 对象（D14）
    const multi = list.length > 1;
    const { site, options } = ctx;
    const { timeoutMs } = options;

    // D10：--verbose 在 dry-run 分支之前生效（dry-run 也能确认将要发送的参数）
    setVerbose(options.verbose);

    if (options.dryRun) {
        for (const call of list) {
            verboseLog(`→ ${call.tool} ${summarizeArgs(call.args)} (dry-run)`);
            process.stdout.write(
                `${JSON.stringify({ tool: call.tool, args: call.args })}\n`,
            );
        }
        return;
    }

    let { credentials } = ctx;

    // 预刷新：本地已知 access token 过期时先换一次（未过期时是纯本地判断，不发请求）。
    // 不依赖服务端返回 401，避免“过期后服务端回 5xx → 直接抖成 SERVER_ERROR”的误导。
    if (credentials !== null && credentials.mode === 'oauth') {
        try {
            const config = await readConfig();
            credentials = await (runOptions?.ensureFresh ??
                ensureFreshCredentials)({
                site,
                credentials,
                config,
            });
        } catch (error) {
            // 永久失效（refresh token 被服务端否掉）→ 直接要走重新登录
            if (error instanceof CliError && error.code === 'AUTH_REQUIRED') {
                throw error;
            }
            // 暂时失败（网络/5xx）→ 保留凭证继续，交给后续 401 分支再处理
            verboseLog(`预刷新失败，继续使用现有凭证：${String(error)}`);
        }
    }

    /**
     * 401 时刷新一次凭证；返回 true 表示已刷新（调用方用新客户端重试一次），
     * false 表示不可刷新（非 AUTH_REQUIRED 或本来就没有凭证），原样上抛。
     */
    const refreshOnAuthError = async (error: unknown): Promise<boolean> => {
        if (
            !(error instanceof CliError) ||
            error.code !== 'AUTH_REQUIRED' ||
            credentials === null
        ) {
            return false;
        }
        const config = await readConfig();
        credentials = await ensureFreshCredentials({ site, credentials, config });
        return true;
    };

    const openClient = (): Promise<McpClient> =>
        (runOptions?.createClient ?? createMcpClient)({
            site,
            credentials,
            timeoutMs,
        });

    let client: McpClient;
    try {
        client = await openClient();
    } catch (error) {
        if (!(await refreshOnAuthError(error))) throw error;
        client = await openClient();
    }

    const collected: Array<{ tool: string; result: ToolResult }> = [];
    try {
        for (const call of list) {
            let result: ToolResult;
            try {
                result = await executeToolCall({ client, call, timeoutMs });
            } catch (error) {
                if (!(await refreshOnAuthError(error))) throw error;
                await closeQuietly(client);
                client = await openClient();
                result = await executeToolCall({ client, call, timeoutMs });
            }
            const finalResult =
                runOptions?.transformResult !== undefined
                    ? runOptions.transformResult(result)
                    : result;
            warnIfTruncated(call, finalResult);
            const renderCtx: CommandContext = { ...ctx, credentials };
            if (multi) {
                collected.push({ tool: call.tool, result: finalResult });
            } else {
                await writeResult({
                    tool: call.tool,
                    result: finalResult,
                    ctx: renderCtx,
                });
            }
        }
        if (multi && collected.length > 0) {
            await writeMultiResult({ calls: collected, ctx: { ...ctx, credentials } });
        }
    } finally {
        await closeQuietly(client);
    }
};
