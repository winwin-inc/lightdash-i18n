import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { QueryHistoryStatus } from '@lightdash/common';
import { createAsyncQueryMethods } from './asyncQueryPoll';
import type { RequestJsonFn } from './types';

type RecordedRequest = {
    urlPath: string;
    init?: RequestInit;
};

/**
 * 假 requestJson：记录每次请求，按路径返回 execute（metric-query）
 * 与轮询页（/query/{queryUuid}）响应。首个轮询页即 READY 且无下一页。
 */
function createFakeRequestJson(rows: unknown[]): {
    requestJson: RequestJsonFn;
    requests: RecordedRequest[];
} {
    const requests: RecordedRequest[] = [];
    const requestJson: RequestJsonFn = async (
        _apiKey,
        urlPath,
        init,
    ) => {
        requests.push({ urlPath, init });
        if (urlPath.endsWith('/query/metric-query')) {
            return {
                results: {
                    queryUuid: 'query-uuid-1',
                    fields: {},
                    warnings: [],
                    parameterReferences: [],
                    usedParametersValues: {},
                },
            } as never;
        }
        if (urlPath.includes('/query/query-uuid-1')) {
            return {
                results: {
                    status: QueryHistoryStatus.READY,
                    rows,
                    columns: {},
                    nextPage: undefined,
                },
            } as never;
        }
        throw new Error(`unexpected request: ${urlPath}`);
    };
    return { requestJson, requests };
}

/** 从记录的请求里取出 metric-query execute 的请求体 */
function readMetricQueryBody(
    requests: RecordedRequest[],
): Record<string, unknown> {
    const execute = requests.find((r) =>
        r.urlPath.endsWith('/query/metric-query'),
    );
    assert.ok(execute, 'metric-query execute request was not sent');
    return JSON.parse(String(execute.init?.body)) as Record<string, unknown>;
}

describe('runMetricQueryUntilReady limit clamping', () => {
    it('clamps an over-limit request to maxLimit and reports requested/applied limits', async () => {
        const { requestJson, requests } = createFakeRequestJson([
            { revenue: { value: { raw: 1, formatted: '1' } } },
        ]);
        const api = createAsyncQueryMethods(requestJson, 5000);
        const result = await api.runMetricQueryUntilReady(
            'key',
            'proj-1',
            {
                query: { exploreName: 'orders', limit: 20000 },
            },
            { pageSize: 500, maxPollAttempts: 1, pollIntervalMs: 1 },
        );
        const body = readMetricQueryBody(requests);
        assert.equal((body.query as Record<string, unknown>).limit, 5000);
        assert.equal(result.requestedLimit, 20000);
        assert.equal(result.appliedLimit, 5000);
        assert.equal(result.queryUuid, 'query-uuid-1');
        assert.equal(result.rows.length, 1);
    });

    it('defaults to limit 500 with requestedLimit null when no limit is given', async () => {
        const { requestJson, requests } = createFakeRequestJson([
            { revenue: { value: { raw: 1, formatted: '1' } } },
        ]);
        const api = createAsyncQueryMethods(requestJson, 5000);
        const result = await api.runMetricQueryUntilReady(
            'key',
            'proj-1',
            {
                query: { exploreName: 'orders' },
            },
            { pageSize: 500, maxPollAttempts: 1, pollIntervalMs: 1 },
        );
        const body = readMetricQueryBody(requests);
        assert.equal((body.query as Record<string, unknown>).limit, 500);
        assert.equal(result.requestedLimit, null);
        assert.equal(result.appliedLimit, 500);
    });
});
