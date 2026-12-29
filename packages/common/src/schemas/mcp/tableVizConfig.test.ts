import { tableVizConfigSchema } from './tableVizConfig';

const baseVizConfig = {
    exploreName: 'orders',
    metrics: ['orders_total_revenue'],
    dimensions: ['orders_status'],
    sorts: [],
};

describe('tableVizConfigSchema.limit', () => {
    it('accepts a positive integer', () => {
        const parsed = tableVizConfigSchema.safeParse({
            ...baseVizConfig,
            limit: 500,
        });
        expect(parsed.success).toBe(true);
    });

    it('accepts null (= use the server limit)', () => {
        const parsed = tableVizConfigSchema.safeParse({
            ...baseVizConfig,
            limit: null,
        });
        expect(parsed.success).toBe(true);
    });

    it.each([0, -1, 1.5])('rejects %s instead of silently using the cap', (limit) => {
        // 之前 0 / 负数会被 getValidAiQueryLimit 当成「未传」而静默取上限，
        // 调用方拿到的是与请求无关的行数；现在作为参数错误直接拒绝
        const parsed = tableVizConfigSchema.safeParse({
            ...baseVizConfig,
            limit,
        });
        expect(parsed.success).toBe(false);
    });
});
