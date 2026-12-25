import {
    getCustomDimensionReferenceFieldId,
    isResolvableCustomDimensionReference,
} from './customDimensionReferences';

const TABLE = 'ads_price_index_anomaly_view';

describe('getCustomDimensionReferenceFieldId', () => {
    it('returns null for the `${TABLE}` alias', () => {
        expect(getCustomDimensionReferenceFieldId('TABLE', TABLE)).toBeNull();
    });

    it('resolves a bare `${field}` against the dimension table', () => {
        expect(getCustomDimensionReferenceFieldId('l1_name', TABLE)).toEqual(
            `${TABLE}_l1_name`,
        );
    });

    it('takes `${table.field}` as-is', () => {
        expect(
            getCustomDimensionReferenceFieldId(`${TABLE}.l1_name`, TABLE),
        ).toEqual(`${TABLE}_l1_name`);
    });

    it('does not throw on malformed references', () => {
        expect(() =>
            getCustomDimensionReferenceFieldId('a.b.c', TABLE),
        ).not.toThrow();
    });
});

describe('isResolvableCustomDimensionReference', () => {
    it('accepts `${TABLE}`, `${field}` and `${table.field}`', () => {
        expect(isResolvableCustomDimensionReference('TABLE')).toBe(true);
        expect(isResolvableCustomDimensionReference('l1_name')).toBe(true);
        expect(isResolvableCustomDimensionReference(`${TABLE}.l1_name`)).toBe(
            true,
        );
    });

    it('rejects references with more than two segments', () => {
        expect(isResolvableCustomDimensionReference('a.b.c')).toBe(false);
    });
});
