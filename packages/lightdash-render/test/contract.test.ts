/**
 * 契约（zod schema ↔ render-contract.schema.json）校验：合法 / 非法请求与响应自检。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseRenderRequest,
    validateRenderResponse,
    RequestValidationError,
    RenderResponseSchema,
    CHART_TYPES,
} from '../src/contract';
import { renderRequest } from '../src/render';
import { FIXTURES } from './fixtures';

const VALID = FIXTURES['pie-donut']!;

test('contract: 合法请求通过校验并原样保留透传字段', () => {
    const parsed = parseRenderRequest(VALID);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.charts.length, 1);
    assert.equal(parsed.charts[0]!.type, 'pie');
    // chart / results 内部字段原样透传
    const chart = parsed.charts[0]!.chart as Record<string, unknown>;
    assert.deepEqual(
        (chart.chartConfig as { config: Record<string, unknown> }).config.metricId,
        'orders_amount',
    );
});

test('contract: version 必须是 1', () => {
    assert.throws(
        () => parseRenderRequest({ ...VALID, version: 2 }),
        RequestValidationError,
    );
});

test('contract: charts 至少 1 个', () => {
    assert.throws(() => parseRenderRequest({ version: 1, charts: [] }));
});

test('contract: type 只能是契约里的枚举（含 custom）；未知类型被拒', () => {
    assert.equal(CHART_TYPES.length, 8);
    const bad = {
        version: 1,
        charts: [{ ...VALID.charts[0]!, type: 'xml' }],
    } as unknown;
    assert.throws(() => parseRenderRequest(bad), RequestValidationError);
    // custom 合法，且要求带 chart 与 results（与其它非 markdown 类型一致）
    assert.equal(parseRenderRequest(FIXTURES['custom-single-view']!).charts[0]!.type, 'custom');
    assert.throws(
        () =>
            parseRenderRequest({
                version: 1,
                charts: [{ ...FIXTURES['custom-single-view']!.charts[0]!, results: undefined }],
            }),
        RequestValidationError,
    );
});

test('contract: markdown 必须带 markdown，其它类型必须带 chart 与 results', () => {
    const base = VALID.charts[0]!;
    const noResults = {
        version: 1,
        charts: [{ ...base, results: undefined }],
    };
    assert.throws(() => parseRenderRequest(noResults), RequestValidationError);
    const noChart = { version: 1, charts: [{ ...base, chart: undefined }] };
    assert.throws(() => parseRenderRequest(noChart), RequestValidationError);
    const markdownWithoutBody = {
        version: 1,
        charts: [{ id: 'm', type: 'markdown', size: { width: 1, height: 1 }, context: {} }],
    };
    assert.throws(() => parseRenderRequest(markdownWithoutBody), RequestValidationError);
    // markdown 类型允许不带 chart / results
    const markdown = {
        version: 1,
        charts: [
            {
                id: 'm',
                type: 'markdown',
                markdown: '# hi',
                size: { width: 100, height: 100 },
                context: {},
            },
        ],
    };
    assert.equal(parseRenderRequest(markdown).charts[0]!.markdown, '# hi');
});

test('contract: 顶层 / chart / size / context 不允许多余字段（additionalProperties: false）', () => {
    assert.throws(() => parseRenderRequest({ ...VALID, extra: 1 }));
    assert.throws(
        () =>
            parseRenderRequest({
                version: 1,
                charts: [{ ...VALID.charts[0]!, extra: true }],
            }),
    );
    assert.throws(
        () =>
            parseRenderRequest({
                version: 1,
                charts: [
                    { ...VALID.charts[0]!, size: { width: 10, height: 10, depth: 1 } },
                ],
            }),
    );
    assert.throws(
        () =>
            parseRenderRequest({
                version: 1,
                charts: [{ ...VALID.charts[0]!, context: { theme: 'dark' } }],
            }),
    );
    assert.throws(
        () =>
            parseRenderRequest({
                version: 1,
                charts: [{ ...VALID.charts[0]!, context: { minimal: 'yes' } }],
            }),
    );
});

test('contract: size 范围 1–20000 的整数；rows 必须是对象数组；id 非空', () => {
    const base = VALID.charts[0]!;
    assert.throws(() =>
        parseRenderRequest({
            version: 1,
            charts: [{ ...base, size: { width: 0, height: 10 } }],
        }),
    );
    assert.throws(() =>
        parseRenderRequest({
            version: 1,
            charts: [{ ...base, size: { width: 10.5, height: 10 } }],
        }),
    );
    assert.throws(() =>
        parseRenderRequest({
            version: 1,
            charts: [
                { ...base, results: { rows: [{ field: 1 }, 'oops'] as never } },
            ],
        }),
    );
    assert.throws(() =>
        parseRenderRequest({ version: 1, charts: [{ ...base, id: '' }] }),
    );
});

test('contract: defaults 是可选的 Context，按 chart 覆盖', () => {
    const parsed = parseRenderRequest({
        version: 1,
        defaults: { minimal: true, locale: 'zh-CN' },
        charts: [VALID.charts[0]!],
    });
    assert.equal(parsed.defaults?.minimal, true);
    assert.throws(() =>
        parseRenderRequest({ version: 1, defaults: { foo: 1 }, charts: [VALID.charts[0]!] }),
    );
});

test('contract: RequestValidationError 带 path 前缀的 details', () => {
    try {
        parseRenderRequest({
            version: 1,
            charts: [{ ...VALID.charts[0]!, size: { width: -1, height: 10 } }],
        });
        assert.fail('should throw');
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        assert.ok(
            error.details.some((d) => d.startsWith('charts.0.size.width')),
            error.details.join('; '),
        );
    }
});

test('contract: 渲染响应通过 RenderResponse 自检；非法响应被拒绝', () => {
    const response = renderRequest(VALID, { timezone: 'UTC' });
    assert.equal(validateRenderResponse(response), null);
    assert.equal(RenderResponseSchema.safeParse(response).success, true);

    assert.notEqual(
        validateRenderResponse({ version: 1, renderer: {}, charts: [] }),
        null,
    );
    assert.notEqual(
        validateRenderResponse({
            version: 1,
            renderer: { name: 'x', version: '1', echarts: '6' },
            charts: [{ id: 'a', kind: 'xml', body: '', width: 1, height: 1, warnings: [], degraded: [], error: null }],
        }),
        null,
    );
    // vega-spec（custom 的产物）是合法 kind
    assert.equal(
        validateRenderResponse({
            version: 1,
            renderer: { name: 'x', version: '1', echarts: '6' },
            charts: [{ id: 'a', kind: 'vega-spec', body: '{}', width: 1, height: 1, warnings: ['external-asset: image'], degraded: [], error: null }],
        }),
        null,
    );
    const broken = {
        ...response,
        charts: [{ ...response.charts[0]!, error: { code: 'X' } }],
    };
    assert.notEqual(validateRenderResponse(broken), null);
});
