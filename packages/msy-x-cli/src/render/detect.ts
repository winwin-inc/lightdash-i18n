import type { ToolResult } from '../types';
import { parseCsv } from './csv';

/**
 * 渲染源六级探测（§7.3/§7.4）：
 * v2 的 26 个工具里只有看板门控阻断 payload 带 structuredContent，
 * 其余都是 content[].text 纯文本（JSON / CSV / XML / ```json 围栏）。
 */
export type RowSource =
    | 'structured'
    | 'json'
    | 'fenced-json'
    | 'csv'
    | 'xml'
    | 'none';

export type PickRowsResult = {
    source: RowSource;
    /** 首行键序；无行时为 null */
    columns: string[] | null;
    rows: Array<Record<string, unknown>> | null;
};

/** 单元格可能是 {value:{raw,formatted}} 包装；本层只取 raw（formatted 由调用方另行要求） */
export const unwrapCellValue = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return value;
    }
    const wrapped = value as { value?: unknown };
    if (
        wrapped.value !== null &&
        typeof wrapped.value === 'object' &&
        !Array.isArray(wrapped.value) &&
        'raw' in (wrapped.value as Record<string, unknown>)
    ) {
        return (wrapped.value as { raw: unknown }).raw;
    }
    return value;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeRow = (row: unknown): Record<string, unknown> | null => {
    if (!isRecord(row)) {
        return null;
    }
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(row)) {
        normalized[key] = unwrapCellValue(row[key]);
    }
    return normalized;
};

/** 从行数组里挑出键序（首行键优先，后续新键按出现顺序追加） */
export const collectColumns = (
    rows: Array<Record<string, unknown>>,
): string[] => {
    const columns: string[] = [];
    for (const row of rows) {
        for (const key of Object.keys(row)) {
            if (!columns.includes(key)) {
                columns.push(key);
            }
        }
    }
    return columns;
};

/** 拼接 content 里所有 text 块（JSON/围栏/CSV/XML 探测与降级展示的原文） */
export const joinText = (result: ToolResult): string =>
    (result.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('');

/** JSON.parse 失败返回 undefined（JSON.parse 本身不会产出 undefined，可作哨兵） */
const tryJsonParse = (text: string): unknown => {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }
};

/** xml / 无行场景下供上层原样展示的原始文本（§7.4 第 5 级） */
export const pickText = (result: ToolResult): string => joinText(result);

export type TruncationInfo = {
    truncated: boolean;
    /** 服务端随 truncated 一起返回的 rowCount；缺失为 null */
    rowCount: number | null;
    /** 服务端报告的请求行数（--limit / vizConfig.limit）；缺失为 null */
    requestedLimit: number | null;
    /** 服务端实际生效的行数上限；缺失为 null */
    appliedLimit: number | null;
};

/** 契约字段防御性读取：数字原样返回，缺失/非数字（老服务端脏数据）为 null */
const numericOrNull = (value: unknown): number | null =>
    typeof value === 'number' ? value : null;

const fromStructured = (
    structuredContent: unknown,
): Array<Record<string, unknown>> | null => {
    if (!isRecord(structuredContent)) {
        return null;
    }
    if (Array.isArray(structuredContent.rows)) {
        return structuredContent.rows;
    }
    if (
        isRecord(structuredContent.data) &&
        Array.isArray(structuredContent.data.rows)
    ) {
        return structuredContent.data.rows;
    }
    if (Array.isArray(structuredContent.results)) {
        return structuredContent.results;
    }
    return null;
};

const toRowsResult = (
    source: RowSource,
    rawRows: unknown[],
): PickRowsResult => {
    const rows = rawRows
        .map(normalizeRow)
        .filter((row): row is Record<string, unknown> => row !== null);
    return {
        source,
        columns: rows.length > 0 ? collectColumns(rows) : null,
        rows,
    };
};

/**
 * 解析后的 JSON → 行结果：
 * - 数组：元素为对象的作为 rows（非对象元素丢弃）；
 * - 对象：含 rows / data.rows / results 则取之，否则整个对象当单行记录；
 * - 其它（字符串/数字/null 等）返回 null，由调用方继续往下探测。
 */
const fromParsedJson = (
    parsed: unknown,
    source: Extract<RowSource, 'json' | 'fenced-json'>,
): PickRowsResult | null => {
    if (Array.isArray(parsed)) {
        return toRowsResult(source, parsed);
    }
    if (isRecord(parsed)) {
        const nested = fromStructured(parsed);
        if (nested !== null) {
            return toRowsResult(source, nested);
        }
        return toRowsResult(source, [parsed]);
    }
    return null;
};

/** 剥 ```lang … ``` 围栏；非围栏或缺闭合返回 null */
const stripFence = (trimmed: string): string | null => {
    if (!trimmed.startsWith('```')) {
        return null;
    }
    const firstNewline = trimmed.indexOf('\n');
    if (firstNewline === -1) {
        return null;
    }
    const body = trimmed.slice(firstNewline + 1);
    const closing = body.lastIndexOf('```');
    if (closing === -1) {
        return null;
    }
    return body.slice(0, closing).trim();
};

const firstLineOf = (text: string): string => {
    const newline = text.indexOf('\n');
    return newline === -1 ? text : text.slice(0, newline);
};

/**
 * 查询类结果（run_semantic_metric_query / run_metric_query / charts run）的截断标记：
 * 服务端 `truncated = rows.length >= effectiveLimit`，effectiveLimit 受 --limit、
 * 服务端 maxQueryLimit 与 csvCellsLimit 共同约束，所以 `--limit 5000` 不等于完整。
 * 服务端契约同时带回 requestedLimit / appliedLimit（缺失为 null，读取时防御性校验数字）。
 * 与 pickRows 同源探测：structuredContent 优先，否则 content text 的 JSON。
 * payload 没有 truncated 字段 → null（非查询类结果）。
 */
export const pickTruncation = (result: ToolResult): TruncationInfo | null => {
    const fromPayload = (payload: unknown): TruncationInfo | null => {
        if (!isRecord(payload)) return null;
        if (payload.truncated === true || payload.truncated === false) {
            return {
                truncated: payload.truncated === true,
                rowCount: numericOrNull(payload.rowCount),
                requestedLimit: numericOrNull(payload.requestedLimit),
                appliedLimit: numericOrNull(payload.appliedLimit),
            };
        }
        // 与 pickRows 的 {data:{rows}} 形状对称
        return isRecord(payload.data) ? fromPayload(payload.data) : null;
    };
    const fromStructuredContent = fromPayload(result.structuredContent);
    if (fromStructuredContent !== null) return fromStructuredContent;

    // 与 pickRows 同源探测：裸 JSON，或 ```json 围栏包裹的 JSON（二者互斥，无需都试）
    const trimmed = pickText(result).trim();
    const text =
        trimmed.startsWith('{') || trimmed.startsWith('[') ? trimmed : stripFence(trimmed);
    return text === null ? null : fromPayload(tryJsonParse(text));
};

/**
 * 服务端随结果带回的 rowCount（若有）：与 pickTruncation 同源探测
 * （structuredContent 优先，否则 content text 的 JSON，含 {data:{…}} 嵌套），
 * 但**不要求** payload 带 truncated——run_dashboard_tiles 等工具的 payload
 * 只带 rowCount 不带 truncated 时也能取到，供「无法确认完整性」告警展示真实行数，
 * 而不是把整个 payload 对象当成 1 行。
 */
export const pickReportedRowCount = (result: ToolResult): number | null => {
    const fromPayload = (payload: unknown): number | null => {
        if (!isRecord(payload)) return null;
        if (typeof payload.rowCount === 'number') return payload.rowCount;
        // 与 pickTruncation / pickRows 的 {data:{rows}} 形状对称
        return isRecord(payload.data) ? fromPayload(payload.data) : null;
    };
    const fromStructuredContent = fromPayload(result.structuredContent);
    if (fromStructuredContent !== null) return fromStructuredContent;

    // 与 pickTruncation 同源探测：裸 JSON，或 ```json 围栏包裹的 JSON
    const trimmed = pickText(result).trim();
    const text =
        trimmed.startsWith('{') || trimmed.startsWith('[') ? trimmed : stripFence(trimmed);
    return text === null ? null : fromPayload(tryJsonParse(text));
};

/**
 * 服务端「查询未执行」类 payload 的 status（如 dashboard_selection_required、
 * dashboard_permission_required、dashboard_configuration_required）：
 * 与 pickReportedRowCount 同源探测；没有 status 字段 → null（普通结果）。
 */
export const pickPayloadStatus = (result: ToolResult): string | null => {
    const fromPayload = (payload: unknown): string | null => {
        if (!isRecord(payload)) return null;
        if (typeof payload.status === 'string') return payload.status;
        return isRecord(payload.data) ? fromPayload(payload.data) : null;
    };
    const fromStructuredContent = fromPayload(result.structuredContent);
    if (fromStructuredContent !== null) return fromStructuredContent;

    const trimmed = pickText(result).trim();
    const text =
        trimmed.startsWith('{') || trimmed.startsWith('[') ? trimmed : stripFence(trimmed);
    return text === null ? null : fromPayload(tryJsonParse(text));
};

/**
 * 行数返回类工具（截断告警的适用范围，见 cli/run.ts warnIfTruncated）：
 * run_semantic_metric_query（query）、run_metric_query（query flat）、
 * run_saved_chart（charts run）、run_dashboard_tiles（dashboards run）。
 */
const QUERY_TOOL_NAMES: ReadonlySet<string> = new Set([
    'run_semantic_metric_query',
    'run_metric_query',
    'run_saved_chart',
    'run_dashboard_tiles',
]);

export const isQueryTool = (toolName: string): boolean =>
    QUERY_TOOL_NAMES.has(toolName);

/**
 * 六级渲染源探测（§7.4）：
 * 1. structuredContent 三种已知形状（{rows}/{data:{rows}}/{results}）；
 * 2. content text 拼接后以 {/[ 开头 → JSON.parse（失败往下走，不抛）；
 * 3. ``` 围栏 → 剥围栏后同上解析；
 * 4. 含换行且首行含 , → CSV（解析失败抛 PARSE_ERROR，见 §8 退出码 7）；
 * 5. < 开头 → XML 片段，不解析，原样按文本展示（rows/columns 为 null）；
 * 6. 都不匹配 → none。
 */
export const pickRows = (result: ToolResult): PickRowsResult => {
    // 1. structuredContent
    const structuredRows = fromStructured(result.structuredContent);
    if (structuredRows !== null) {
        return toRowsResult('structured', structuredRows);
    }

    const text = joinText(result);
    const trimmed = text.trim();

    // 2. 裸 JSON 文本
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const parsed = tryJsonParse(trimmed);
        const picked =
            parsed === undefined ? null : fromParsedJson(parsed, 'json');
        if (picked !== null) {
            return picked;
        }
    }

    // 3. ``` 围栏（```json 或裸 ```）
    const fenced = stripFence(trimmed);
    if (fenced !== null) {
        const parsed = tryJsonParse(fenced);
        const picked =
            parsed === undefined
                ? null
                : fromParsedJson(parsed, 'fenced-json');
        if (picked !== null) {
            return picked;
        }
    }

    // 4. CSV（含换行且首行含逗号）
    if (
        trimmed !== '' &&
        trimmed.includes('\n') &&
        firstLineOf(trimmed).includes(',')
    ) {
        const rows = parseCsv(text).map((row) => ({ ...row }));
        return toRowsResult('csv', rows);
    }

    // 5. XML 片段：不解析，原样展示
    if (trimmed.startsWith('<')) {
        return { source: 'xml', columns: null, rows: null };
    }

    // 6. 都不匹配
    return { source: 'none', columns: null, rows: null };
};
