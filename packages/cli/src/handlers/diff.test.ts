import { DashboardAsCode } from '@lightdash/common';
import { buildChartReferenceMap } from './contentApi';
import { computeDiff, stripVolatileFields } from './diff';

const dashboardWithTiles = (
    slug: string,
    chartSlugs: (string | null)[],
): DashboardAsCode =>
    ({
        slug,
        tiles: chartSlugs.map((chartSlug, index) => ({
            type: 'saved_chart',
            properties: { chartSlug },
            x: index,
            y: 0,
            h: 1,
            w: 1,
        })),
    } as unknown as DashboardAsCode);

describe('buildChartReferenceMap', () => {
    it('maps a chart slug to the dashboards referencing it', () => {
        const references = buildChartReferenceMap([
            dashboardWithTiles('sales', ['orders', null]),
            dashboardWithTiles('overview', ['orders', 'customers']),
        ]);

        expect(references.get('orders')).toEqual(['sales', 'overview']);
        expect(references.get('customers')).toEqual(['overview']);
        expect(references.has(null as unknown as string)).toBe(false);
    });

    it('ignores tiles without a chart slug', () => {
        const references = buildChartReferenceMap([
            dashboardWithTiles('empty', [null]),
        ]);

        expect(references.size).toBe(0);
    });
});

describe('stripVolatileFields', () => {
    it('removes download metadata and uuids', () => {
        expect(
            stripVolatileFields({
                slug: 'orders',
                downloadedAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                version: 3,
                uuid: 'uuid-1',
                nested: {
                    updatedAt: '2026-01-01T00:00:00.000Z',
                    keep: true,
                },
            }),
        ).toEqual({
            slug: 'orders',
            nested: { keep: true },
        });
    });
});

describe('computeDiff', () => {
    it('returns only context lines when both sides are equal', () => {
        const lines = computeDiff(['a', 'b'], ['a', 'b']);

        expect(lines.every((line) => line.type === ' ')).toBe(true);
    });

    it('marks removed and added lines', () => {
        const lines = computeDiff(['a', 'b', 'c'], ['a', 'x', 'c']);

        expect(lines.filter((line) => line.type === '-')).toEqual([
            { type: '-', text: 'b' },
        ]);
        expect(lines.filter((line) => line.type === '+')).toEqual([
            { type: '+', text: 'x' },
        ]);
    });

    it('detects appended lines', () => {
        const lines = computeDiff(['a'], ['a', 'b']);

        expect(lines.filter((line) => line.type === '+')).toEqual([
            { type: '+', text: 'b' },
        ]);
    });
});
