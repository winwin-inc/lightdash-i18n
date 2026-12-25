import { describe, expect, it } from 'vitest';
import {
    buildFormattedValueMap,
    createVegaChartColorResolver,
    createVegaColorResolver,
} from './vegaColorResolver';

const rows = [
    {
        category: { value: { raw: '2024-01-01', formatted: '2024年1月' } },
        other: { value: { raw: 'A', formatted: 'A（原始）' } },
    },
    {
        category: { value: { raw: '2024-02-01', formatted: '2024年2月' } },
        other: { value: { raw: 'B', formatted: 'B（原始）' } },
    },
];

describe('buildFormattedValueMap', () => {
    it('maps raw values to formatted values per field', () => {
        const map = buildFormattedValueMap(rows as any);
        expect(map.get('category\u00002024-01-01')).toEqual('2024年1月');
        expect(map.get('other\u0000A')).toEqual('A（原始）');
    });

    it('returns an empty map when there are no rows', () => {
        expect(buildFormattedValueMap(undefined).size).toEqual(0);
    });
});

describe('createVegaColorResolver', () => {
    const palette = ['#111111', '#222222'];

    it('prefers the raw value key', () => {
        const resolver = createVegaColorResolver({
            palette,
            hashAssignments: { A: '#aaaaaa' },
            knownHashAssignments: { A: '#aaaaaa' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        expect(resolver('A', 'other')).toEqual('#aaaaaa');
    });

    it('falls back to the formatted value key (pie charts use display names)', () => {
        const resolver = createVegaColorResolver({
            palette,
            hashAssignments: { '2024年1月': '#bbbbbb' },
            knownHashAssignments: { '2024年1月': '#bbbbbb' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        expect(resolver('2024-01-01', 'category')).toEqual('#bbbbbb');
    });

    it('prefers a known color over a runtime appended one', () => {
        const resolver = createVegaColorResolver({
            palette,
            // raw 值只出现在运行时追加表里，展示值在已知表里
            hashAssignments: { '2024-01-01': '#999999' },
            knownHashAssignments: { '2024年1月': '#bbbbbb' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        expect(resolver('2024-01-01', 'category')).toEqual('#bbbbbb');
    });

    it('uses the runtime appended color when nothing is known', () => {
        const resolver = createVegaColorResolver({
            palette,
            hashAssignments: { '2024-01-01': '#999999' },
            knownHashAssignments: {},
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        expect(resolver('2024-01-01', 'category')).toEqual('#999999');
    });

    it('does not use the formatted value of a different field', () => {
        const resolver = createVegaColorResolver({
            palette,
            hashAssignments: { 'A（原始）': '#ccccccc' },
            knownHashAssignments: { 'A（原始）': '#ccccccc' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        // 字段不匹配时不应命中 formatted 键
        expect(resolver('A', 'category')).not.toEqual('#ccccccc');
    });

    it('falls back to a deterministic hash color', () => {
        const resolver = createVegaColorResolver({
            palette,
            hashAssignments: {},
        });
        const color = resolver('unknown', 'category');
        expect(palette).toContain(color);
        expect(resolver('unknown', 'category')).toEqual(color);
    });
});

describe('createVegaChartColorResolver', () => {
    const palette = ['#111111', '#222222', '#333333'];
    const keys = (entries: Array<[string, string]>) =>
        entries.map(([key, field]) => ({ key, field }));

    it('gives every visible key a distinct color even when the dashboard table collides', () => {
        // 看板色表只对同图共现的名字避让：这三个名字来自不同的图，纯哈希撞成同一个色
        const preferredAssignments = {
            A: '#111111',
            B: '#111111',
            C: '#111111',
        };
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([
                ['A', 'f'],
                ['B', 'f'],
                ['C', 'f'],
            ]),
            preferredAssignments,
        });
        const colors = ['A', 'B', 'C'].map((key) => resolver(key, 'f'));
        expect(new Set(colors).size).toBe(3);
        // 仍有一个名字继承看板基准色，保持跨图同名同色
        expect(colors).toContain('#111111');
        colors.forEach((color) => expect(palette).toContain(color));
    });

    it('inherits known colors that are still in the current palette', () => {
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([
                ['A', 'f'],
                ['B', 'f'],
            ]),
            preferredAssignments: { A: '#222222', B: '#333333' },
        });
        expect(resolver('A', 'f')).toEqual('#222222');
        expect(resolver('B', 'f')).toEqual('#333333');
    });

    it('inherits generated colors outside the current palette (dashboard merged table is the source of truth)', () => {
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([['A', 'f']]),
            preferredAssignments: { A: '#abcdef' },
        });
        expect(resolver('A', 'f')).toEqual('#abcdef');
    });

    it('keeps the formatted-value fallback to the known table (pie charts key by display name)', () => {
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([['2024-01-01', 'category']]),
            // 刻意不用 '2024-01-01' 的哈希槽位色（palette[1] = #222222），确保走的是展示值继承
            preferredAssignments: { '2024年1月': '#333333' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        expect(resolver('2024-01-01', 'category')).toEqual('#333333');
    });

    it('prefers the raw key over the formatted value when both are known', () => {
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([['A', 'other']]),
            preferredAssignments: { A: '#111111', 'A（原始）': '#333333' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        expect(resolver('A', 'other')).toEqual('#111111');
    });

    it('does not take a formatted-value color already used by another visible key', () => {
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            // 排序在前的 2024-01-01 通过展示值继承 #333333；A 的基准色也是 #333333 → 本图已占用，改走分配
            visibleKeyFields: keys([
                ['2024-01-01', 'category'],
                ['A', 'f'],
            ]),
            preferredAssignments: {
                A: '#333333',
                '2024年1月': '#333333',
            },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        const date = resolver('2024-01-01', 'category');
        const a = resolver('A', 'f');
        expect(date).not.toEqual(a);
        expect([date, a]).toContain('#333333');
    });

    it('skips the formatted fallback when the formatted key is itself a visible series', () => {
        // 同一张图里同时出现 raw（2024-01-01）与 formatted（2024年1月）两个系列：
        // 若 raw 也继承 formatted 的表色，图内唯一性守卫会拆开两者，raw 在别的图里
        // 又会变回表色 → 同名跨图不同色。这里必须只让 formatted 键拿表色。
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([
                ['2024-01-01', 'category'],
                ['2024年1月', 'f'],
            ]),
            preferredAssignments: { '2024年1月': '#333333' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        const raw = resolver('2024-01-01', 'category');
        const formatted = resolver('2024年1月', 'f');
        expect(formatted).toEqual('#333333');
        expect(raw).not.toEqual('#333333');
    });

    it('does not use the formatted value of a different field', () => {
        // 'A（原始）' 只是 other 字段的展示值；category 字段下没有 A 的展示值映射
        const withFormattedKnown = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([['A', 'category']]),
            preferredAssignments: { 'A（原始）': '#333333' },
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        const withoutKnown = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([['A', 'category']]),
            preferredAssignments: {},
            formattedValueMap: buildFormattedValueMap(rows as any),
        });
        expect(withFormattedKnown('A', 'category')).toEqual(
            withoutKnown('A', 'category'),
        );
    });

    it('allocates keys outside the visible set on the fly without colliding', () => {
        const resolver = createVegaChartColorResolver({
            colorPalette: palette,
            visibleKeyFields: keys([['A', 'f']]),
            preferredAssignments: { A: '#111111' },
        });
        const color = resolver('unseen', 'f');
        expect(color).not.toEqual('#111111');
        expect(resolver('unseen', 'f')).toEqual(color);
    });
});
