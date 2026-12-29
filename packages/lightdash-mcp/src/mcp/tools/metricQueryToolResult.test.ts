import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMetricQueryToolResult } from './metricQueryToolResult';

describe('buildMetricQueryToolResult', () => {
    const rows = [
        {
            share: {
                value: { raw: 0.0817654321, formatted: '8.2%' },
            },
        },
    ];
    const executeResult = {
        fields: {
            share: { label: '市场份额', name: 'share' },
        },
        warnings: [],
    } as never;

    it('full=false returns flat rows with valueFormat raw', () => {
        const result = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: null,
            appliedLimit: 500,
            full: false,
            valueFormat: 'raw',
        });
        assert.equal(result.content.length, 1);
        assert.match(String(result.content[0]?.text), /0\.0817654321/);
        const sc = result.structuredContent as Record<string, unknown>;
        assert.equal(sc.valueFormat, 'raw');
        assert.deepEqual((sc.rows as Record<string, unknown>[])[0], {
            share: 0.0817654321,
        });
        assert.equal(sc.fields, undefined);
    });

    it('full=false with valueFormat formatted uses display values in CSV', () => {
        const result = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: null,
            appliedLimit: 500,
            full: false,
            valueFormat: 'formatted',
        });
        assert.match(String(result.content[0]?.text), /8\.2%/);
    });

    it('full=true returns nested rows, fields, and second JSON content block', () => {
        const result = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: null,
            appliedLimit: 500,
            full: true,
            valueFormat: 'raw',
        });
        assert.equal(result.content.length, 2);
        const sc = result.structuredContent as Record<string, unknown>;
        assert.ok(Array.isArray(sc.rows));
        assert.ok(sc.fields);
        assert.equal(sc.valueFormat, undefined);
        assert.equal(
            JSON.parse(String(result.content[1]?.text)).queryUuid,
            'q-1',
        );
    });

    it('non-truncated result exposes limit fields without an extra content block', () => {
        const result = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: 100,
            appliedLimit: 500,
            full: false,
            valueFormat: 'raw',
        });
        assert.equal(result.content.length, 1);
        const sc = result.structuredContent as Record<string, unknown>;
        assert.equal(sc.rowCount, 1);
        assert.equal(sc.requestedLimit, 100);
        assert.equal(sc.appliedLimit, 500);
        assert.equal(sc.truncated, false);
    });

    it('truncated non-full result keeps the CSV first and appends the note as the last block', () => {
        const baseline = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: 20000,
            appliedLimit: 500,
            full: false,
            valueFormat: 'raw',
        });
        const result = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: 20000,
            appliedLimit: 1,
            full: false,
            valueFormat: 'raw',
        });
        // 截断时 content[0] 的 CSV 与未截断时逐字节一致
        assert.equal(result.content[0]?.text, baseline.content[0]?.text);
        assert.match(String(result.content[0]?.text), /0\.0817654321/);
        assert.equal(result.content.length, 2);
        const note = String(result.content[1]?.text);
        assert.match(note, /结果可能不完整/);
        assert.match(note, /请求 20000 行/);
        assert.match(note, /实际生效上限 1 行/);
        assert.match(note, /返回 1 行/);
        const sc = result.structuredContent as Record<string, unknown>;
        assert.equal(sc.truncated, true);
        assert.equal(sc.rowCount, 1);
        assert.equal(sc.appliedLimit, 1);
    });

    it('truncated full result keeps the JSON block at index 1 and appends the note at index 2', () => {
        const result = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: 20000,
            appliedLimit: 1,
            full: true,
            valueFormat: 'raw',
        });
        assert.equal(result.content.length, 3);
        const jsonBlock = JSON.parse(
            String(result.content[1]?.text),
        ) as Record<string, unknown>;
        assert.equal(jsonBlock.queryUuid, 'q-1');
        const sc = result.structuredContent as Record<string, unknown>;
        assert.equal(sc.truncated, true);
        const note = String(result.content[2]?.text);
        assert.match(note, /结果可能不完整/);
        assert.match(note, /请求 20000 行/);
        assert.match(note, /实际生效上限 1 行/);
        assert.match(note, /返回 1 行/);
    });

    it('truncation note says the limit was unspecified when requestedLimit is null', () => {
        const result = buildMetricQueryToolResult({
            queryUuid: 'q-1',
            rows,
            columns: ['share'],
            executeResult,
            requestedLimit: null,
            appliedLimit: 1,
            full: false,
            valueFormat: 'raw',
        });
        assert.equal(result.content.length, 2);
        const note = String(result.content[1]?.text);
        assert.match(note, /未指定 limit/);
        assert.match(note, /实际生效上限 1 行/);
        assert.match(note, /返回 1 行/);
    });
});
