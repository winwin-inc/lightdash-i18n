import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    isQueryTool,
    pickPayloadStatus,
    pickReportedRowCount,
    pickRows,
    pickText,
    pickTruncation,
} from './detect';
import type { ToolResult } from '../types';

const fixture = (name: string): string =>
    readFileSync(join(__dirname, '../__fixtures__', name), 'utf8');

const toolResult = (partial: Partial<ToolResult>): ToolResult => ({
    structuredContent: undefined,
    content: [],
    isError: false,
    ...partial,
});

test('structuredContent 形状一：{rows: [...]}', () => {
    const picked = pickRows(
        toolResult({ structuredContent: { rows: [{ a: 1 }, { a: 2 }] } }),
    );
    assert.equal(picked.source, 'structured');
    assert.deepEqual(picked.columns, ['a']);
    assert.deepEqual(picked.rows, [{ a: 1 }, { a: 2 }]);
});

test('structuredContent 形状二：{data: {rows: [...]}}', () => {
    const picked = pickRows(
        toolResult({
            structuredContent: { data: { rows: [{ name: 'x' }] } },
        }),
    );
    assert.equal(picked.source, 'structured');
    assert.deepEqual(picked.columns, ['name']);
    assert.deepEqual(picked.rows, [{ name: 'x' }]);
});

test('structuredContent 形状三：{results: [...]}', () => {
    const picked = pickRows(
        toolResult({ structuredContent: { results: [{ id: 'abc' }] } }),
    );
    assert.equal(picked.source, 'structured');
    assert.deepEqual(picked.rows, [{ id: 'abc' }]);
});

test('嵌套 value.{raw,formatted} 只取 raw（fixture）', () => {
    const result = JSON.parse(
        fixture('runSemanticMetricQuery.json'),
    ) as ToolResult;
    const picked = pickRows(result);
    assert.equal(picked.source, 'structured');
    assert.deepEqual(picked.columns, ['date', 'region', 'metric']);
    assert.deepEqual(picked.rows, [
        { date: '2024-01', region: '华东', metric: 1234.5 },
        { date: '2024-02', region: '华北', metric: 987.6 },
    ]);
});

test('结构化为空行数组：source=structured、columns=null', () => {
    const result = JSON.parse(fixture('emptyRows.json')) as ToolResult;
    const picked = pickRows(result);
    assert.equal(picked.source, 'structured');
    assert.equal(picked.columns, null);
    assert.deepEqual(picked.rows, []);
});

test('退化路径：text 块拼成 CSV（引号内逗号/换行 + BOM）', () => {
    const text = fixture('runMetricQueryCsv.txt');
    const picked = pickRows(toolResult({ content: [{ type: 'text', text }] }));
    assert.equal(picked.source, 'csv');
    assert.deepEqual(picked.columns, ['date', 'city', '金额,元']);
    assert.deepEqual(picked.rows, [
        { date: '2024-01', city: '上海\n浦东', '金额,元': '100' },
        { date: '2024-02', city: '北京', '金额,元': '200' },
    ]);
});

test('坏 CSV（列数不齐）抛 PARSE_ERROR，message 含首行摘要', () => {
    const text = fixture('badCsv.txt');
    assert.throws(
        () => pickRows(toolResult({ content: [{ type: 'text', text }] })),
        (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal((error as { code?: string }).code, 'PARSE_ERROR');
            assert.match((error as Error).message, /date,city,revenue/);
            return true;
        },
    );
});

test('无结构化无 text → source none、rows/columns 为 null', () => {
    const picked = pickRows(toolResult({}));
    assert.equal(picked.source, 'none');
    assert.equal(picked.columns, null);
    assert.equal(picked.rows, null);
});

test('未知 structuredContent 形状退到 CSV，text 为空则 none', () => {
    const picked = pickRows(
        toolResult({ structuredContent: { foo: 'bar' }, content: [] }),
    );
    assert.equal(picked.source, 'none');
    assert.equal(picked.rows, null);
});

test('六级-2：text 为 JSON 文本（含 rows 键）→ source json，不被当 CSV 拆成垃圾列', () => {
    const text = fixture('textJson.json');
    const picked = pickRows(toolResult({ content: [{ type: 'text', text }] }));
    assert.equal(picked.source, 'json');
    // JSON 正确取到 3 列，而不是被 CSV 拆成单列垃圾
    assert.deepEqual(picked.columns, [
        'pinleibaohsm_cls_top_id',
        'pinleibaohsm_cls_top_name',
        'pinleibaohsm_cls_top_gmv',
    ]);
    assert.equal(picked.rows?.length, 2);
    assert.deepEqual(picked.rows?.[0], {
        pinleibaohsm_cls_top_id: 'cls_top_001',
        pinleibaohsm_cls_top_name: '华东',
        pinleibaohsm_cls_top_gmv: 81200.5,
    });
});

test('六级-3：```json 围栏 → 剥围栏解析，source fenced-json', () => {
    const text = fixture('fencedJson.txt');
    const picked = pickRows(toolResult({ content: [{ type: 'text', text }] }));
    assert.equal(picked.source, 'fenced-json');
    assert.deepEqual(picked.columns, [
        'pinleibaohsm_cls_top_id',
        'pinleibaohsm_cls_top_name',
        'pinleibaohsm_cls_top_gmv',
    ]);
    assert.equal(picked.rows?.length, 2);
    assert.deepEqual(picked.rows?.[1], {
        pinleibaohsm_cls_top_id: 'cls_top_002',
        pinleibaohsm_cls_top_name: '品类TOP2',
        pinleibaohsm_cls_top_gmv: '8800.50',
    });
});

test('六级-5：XML 片段 → source xml、rows/columns 为 null，pickText 原样返回', () => {
    const text = fixture('xmlFindFields.txt');
    const result = toolResult({ content: [{ type: 'text', text }] });
    const picked = pickRows(result);
    assert.equal(picked.source, 'xml');
    assert.equal(picked.columns, null);
    assert.equal(picked.rows, null);
    assert.equal(pickText(result), text);
});

test('JSON 文本为单个对象（无 rows 键）→ 当单行记录，columns 为其键', () => {
    const text = fixture('singleObjectJson.txt');
    const picked = pickRows(toolResult({ content: [{ type: 'text', text }] }));
    assert.equal(picked.source, 'json');
    assert.deepEqual(picked.columns, [
        'pinleibaohsm_cls_top_id',
        'pinleibaohsm_cls_top_name',
        'pinleibaohsm_cls_top_gmv',
    ]);
    assert.deepEqual(picked.rows, [
        {
            pinleibaohsm_cls_top_id: 'cls_top_009',
            pinleibaohsm_cls_top_name: '全国TOP1',
            pinleibaohsm_cls_top_gmv: 99999.99,
        },
    ]);
});

test('JSON 路径同样走 unwrapCellValue：value.{raw,formatted} 只取 raw', () => {
    const text =
        '{"rows":[{"pinleibaohsm_cls_top_gmv":{"value":{"raw":123.4,"formatted":"123.40"}}}]}';
    const picked = pickRows(toolResult({ content: [{ type: 'text', text }] }));
    assert.equal(picked.source, 'json');
    assert.deepEqual(picked.rows, [{ pinleibaohsm_cls_top_gmv: 123.4 }]);
});

test('坏 JSON（单行无逗号）：回落到 none 而不是抛 JSON 异常', () => {
    const text = '{"pinleibaohsm_cls_top": oops}';
    const picked = pickRows(toolResult({ content: [{ type: 'text', text }] }));
    assert.equal(picked.source, 'none');
    assert.equal(picked.rows, null);
});

test('坏 JSON（首行含逗号 + 换行）：回落到 CSV 语义（PARSE_ERROR）', () => {
    const text = '{"a":1,"b":2\n"row","two",extra';
    assert.throws(
        () => pickRows(toolResult({ content: [{ type: 'text', text }] })),
        (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal((error as { code?: string }).code, 'PARSE_ERROR');
            return true;
        },
    );
});

test('pickText 拼接多个 text 块并跳过非 text 块', () => {
    const result = toolResult({
        content: [
            { type: 'text', text: '{"a":' },
            { type: 'image', text: undefined },
            { type: 'text', text: '1}' },
        ],
    });
    assert.equal(pickText(result), '{"a":1}');
});

/* 截断标记：服务端 jsonToolResult 把 payload 放在 content text（非 structuredContent），两处都要认 */

test('pickTruncation：content text JSON 里的 truncated/rowCount/requestedLimit/appliedLimit', () => {
    const result = toolResult({
        content: [{
            type: 'text',
            text: '{"rows":[],"rowCount":500,"truncated":true,"requestedLimit":5000,"appliedLimit":500}',
        }],
    });
    assert.deepEqual(pickTruncation(result), {
        truncated: true,
        rowCount: 500,
        requestedLimit: 5000,
        appliedLimit: 500,
    });
});

test('pickTruncation：structuredContent 优先；缺契约字段 → null；无 truncated 字段 → null', () => {
    assert.deepEqual(
        pickTruncation({
            structuredContent: { rows: [], truncated: false },
            content: [{ type: 'text', text: '{"truncated":true}' }],
            isError: false,
        }),
        { truncated: false, rowCount: null, requestedLimit: null, appliedLimit: null },
    );
    assert.equal(pickTruncation(toolResult({ content: [{ type: 'text', text: '{"rows":[]}' }] })), null);
    assert.equal(pickTruncation(toolResult({ content: [{ type: 'text', text: 'plain text' }] })), null);
    assert.equal(pickTruncation(toolResult({ content: [] })), null);
});

test('pickTruncation：与 pickRows 同源——```json 围栏与 {data:{…}} 嵌套同样识别', () => {
    const fenced = toolResult({
        content: [{ type: 'text', text: '```json\n{"rows":[],"rowCount":500,"truncated":true}\n```' }],
    });
    assert.equal(pickRows(fenced).source, 'fenced-json');
    assert.deepEqual(pickTruncation(fenced), {
        truncated: true,
        rowCount: 500,
        requestedLimit: null,
        appliedLimit: null,
    });

    const nested = toolResult({
        content: [{
            type: 'text',
            text: '{"data":{"rowCount":3,"truncated":true,"requestedLimit":100,"appliedLimit":3}}',
        }],
    });
    assert.deepEqual(pickTruncation(nested), {
        truncated: true,
        rowCount: 3,
        requestedLimit: 100,
        appliedLimit: 3,
    });
    assert.equal(
        pickTruncation(toolResult({ content: [{ type: 'text', text: '{"data":{"rows":[]}}' }] })),
        null,
    );
});

test('pickTruncation：requestedLimit/appliedLimit 缺失或非数字 → null；{data:{…}} 内同样解析', () => {
    // 两个字段都没带（老服务端）
    assert.deepEqual(
        pickTruncation(toolResult({
            structuredContent: { rows: [], rowCount: 0, truncated: false },
        })),
        { truncated: false, rowCount: 0, requestedLimit: null, appliedLimit: null },
    );
    // 字段非数字/为 null（防御性读取，不当成 0）
    assert.deepEqual(
        pickTruncation(toolResult({
            structuredContent: {
                rows: [],
                rowCount: 0,
                truncated: true,
                requestedLimit: '500',
                appliedLimit: null,
            },
        })),
        { truncated: true, rowCount: 0, requestedLimit: null, appliedLimit: null },
    );
    // {data:{…}} 嵌套里的契约字段同样读取
    assert.deepEqual(
        pickTruncation(toolResult({
            structuredContent: {
                data: {
                    rows: [],
                    rowCount: 100,
                    truncated: true,
                    requestedLimit: 100,
                    appliedLimit: 100,
                },
            },
        })),
        { truncated: true, rowCount: 100, requestedLimit: 100, appliedLimit: 100 },
    );
});

test('isQueryTool：四个行数返回类工具为 true，其余（含前缀相似名）为 false', () => {
    assert.equal(isQueryTool('run_semantic_metric_query'), true);
    assert.equal(isQueryTool('run_metric_query'), true);
    assert.equal(isQueryTool('run_saved_chart'), true);
    assert.equal(isQueryTool('run_dashboard_tiles'), true);
    assert.equal(isQueryTool('get_mcp_docs'), false);
    assert.equal(isQueryTool('find_explores'), false);
    assert.equal(isQueryTool('run_saved_chart_v2'), false);
    assert.equal(isQueryTool(''), false);
});

test('pickReportedRowCount：无 truncated 字段也取 rowCount；{data:{…}} 嵌套；缺失/非数字 → null', () => {
    // run_dashboard_tiles 的 payload 形状：带 rowCount 但无 truncated
    assert.equal(pickReportedRowCount(toolResult({
        structuredContent: { dashboardUuid: 'd1', tiles: [{ a: 1 }], rowCount: 42 },
    })), 42);
    assert.equal(pickReportedRowCount(toolResult({
        content: [{ type: 'text', text: '{"dashboardUuid":"d1","rowCount":7}' }],
    })), 7);
    assert.equal(pickReportedRowCount(toolResult({
        content: [{ type: 'text', text: '```json\n{"data":{"rowCount":3}}\n```' }],
    })), 3);
    // rowCount 缺失 / 非数字 / 非结果文本 → null
    assert.equal(pickReportedRowCount(toolResult({ structuredContent: { rows: [{ a: 1 }] } })), null);
    assert.equal(pickReportedRowCount(toolResult({ structuredContent: { rowCount: '9' } })), null);
    assert.equal(pickReportedRowCount(toolResult({ content: [{ type: 'text', text: 'plain text' }] })), null);
});

test('pickPayloadStatus：阻断类 payload 取 status；普通结果 / 缺失 → null', () => {
    // structuredContent 优先
    assert.equal(
        pickPayloadStatus(
            toolResult({ structuredContent: { status: 'dashboard_selection_required', candidates: [] } }),
        ),
        'dashboard_selection_required',
    );
    // 文本 JSON（含 ```json 围栏与 {data:{…}} 嵌套）
    assert.equal(
        pickPayloadStatus(
            toolResult({ content: [{ type: 'text', text: JSON.stringify({ status: 'dashboard_permission_required' }) }] }),
        ),
        'dashboard_permission_required',
    );
    assert.equal(
        pickPayloadStatus(
            toolResult({ content: [{ type: 'text', text: '```json\n{"data":{"status":"dashboard_configuration_required"}}\n```' }] }),
        ),
        'dashboard_configuration_required',
    );
    // 普通查询结果 / 非字符串 status / 非结果文本 → null
    assert.equal(pickPayloadStatus(toolResult({ structuredContent: { rows: [{ a: 1 }], rowCount: 1 } })), null);
    assert.equal(pickPayloadStatus(toolResult({ structuredContent: { status: 200 } })), null);
    assert.equal(pickPayloadStatus(toolResult({ content: [{ type: 'text', text: 'plain text' }] })), null);
});
