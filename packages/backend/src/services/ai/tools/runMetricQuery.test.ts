import {
    DimensionType,
    Explore,
    FieldType,
    MetricType,
} from '@lightdash/common';
import { NO_RESULTS_RETRY_PROMPT } from '../prompts/noResultsRetry';
import { runRunMetricQuery, runRunMetricQueryDetailed } from './runMetricQuery';

// runMetricQuery 依赖 CsvService，后者经由 @lightdash/warehouses 引入
// Databricks 原生驱动（本机不可加载），测试无需真实驱动，直接 mock 掉。
jest.mock('@lightdash/warehouses', () => ({
    warehouseSqlBuilderFromType: jest.fn(),
}));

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

const buildResultRows = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
        orders_status: `status-${i}`,
        orders_total_revenue: i,
    }));

const buildDeps = ({
    rowCount = 1,
    maxLimit = 1000,
    csvCellsLimit,
}: {
    rowCount?: number;
    maxLimit?: number;
    csvCellsLimit?: number;
} = {}) => ({
    getExplore: jest.fn().mockResolvedValue(buildExplore()),
    runMiniMetricQuery: jest.fn().mockResolvedValue({
        rows: buildResultRows(rowCount),
        fields: buildResultFields(),
        cacheMetadata: { cacheHit: false },
    }),
    maxLimit,
    csvCellsLimit,
});

const buildToolArgs = (limit: number | null) => ({
    // 共享实现的原始 schema 带 `type` 判别字面量（AI agent 侧原样下发；
    // MCP 侧由 withToolDiscriminator 补回）
    type: 'run_metric_query',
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

describe('runRunMetricQueryDetailed', () => {
    it('returns the csv text plus the row metadata without extra clamping when csvCellsLimit is not set', async () => {
        const detail = await runRunMetricQueryDetailed(
            buildDeps({ rowCount: 1 }),
            buildToolArgs(10),
        );

        expect(detail).toEqual({
            text: ['```csv', 'Status,Total revenue\nstatus-0,0\n', '```'].join(
                '\n',
            ),
            rowCount: 1,
            requestedLimit: 10,
            appliedLimit: 10,
            truncated: false,
        });
    });

    it('returns requestedLimit null when the caller omits the limit', async () => {
        const detail = await runRunMetricQueryDetailed(
            buildDeps(),
            buildToolArgs(null),
        );

        expect(detail.requestedLimit).toEqual(null);
        // null limit → 缺省为 maxLimit
        expect(detail.appliedLimit).toEqual(1000);
    });

    it('caps the appliedLimit by the cells budget, mirroring metricQueryWithLimit', async () => {
        // 1 维度 + 1 指标 = 2 列 → floor(6 / 2) = 3 行
        const deps = buildDeps({ rowCount: 1, csvCellsLimit: 6 });

        const detail = await runRunMetricQueryDetailed(deps, buildToolArgs(10));

        expect(detail.appliedLimit).toEqual(3);
        expect(detail.truncated).toEqual(false);
        // 传给 runMiniMetricQuery 的 query.limit 保持原值，行数裁剪仍由
        // ProjectService.metricQueryWithLimit 执行
        const query = deps.runMiniMetricQuery.mock.calls[0][0];
        expect(query.limit).toEqual(10);
    });

    it('reports truncated when the row count reaches the applied limit', async () => {
        const detail = await runRunMetricQueryDetailed(
            buildDeps({ rowCount: 3, csvCellsLimit: 6 }),
            buildToolArgs(10),
        );

        expect(detail.appliedLimit).toEqual(3);
        expect(detail.rowCount).toEqual(3);
        expect(detail.truncated).toEqual(true);
    });

    it('keeps the same text output as runRunMetricQuery (byte-identical contract)', async () => {
        const deps = buildDeps({ rowCount: 1 });

        const detail = await runRunMetricQueryDetailed(deps, buildToolArgs(10));
        const text = await runRunMetricQuery(deps, buildToolArgs(10));

        expect(detail.text).toEqual(text);
    });

    it('returns the NO_RESULTS_RETRY_PROMPT text when the query returns no rows', async () => {
        const detail = await runRunMetricQueryDetailed(
            buildDeps({ rowCount: 0 }),
            buildToolArgs(10),
        );

        expect(detail.text).toEqual(NO_RESULTS_RETRY_PROMPT);
        expect(detail.rowCount).toEqual(0);
        expect(detail.truncated).toEqual(false);
    });

    it('still throws when the explicit limit exceeds maxLimit (AI agent contract)', async () => {
        await expect(
            runRunMetricQuery(buildDeps(), buildToolArgs(1001)),
        ).rejects.toThrow(
            'The limit provided is greater than the maximum allowed limit of 1000',
        );
    });
});
