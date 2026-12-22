import { type Item, type TableCalculation } from '../types/field';
import {
    getExportItemLabel,
    normalizeExportCustomLabels,
} from './exportLabels';

const TABLE_LABEL = '康师傅报表1_品类总览';

const metric = {
    fieldType: 'metric',
    table: 'kangshifu_report1',
    name: 'weighted_distribution_yoy',
    label: '加权铺货同比',
    tableLabel: TABLE_LABEL,
} as unknown as Item;

const tableCalculation = {
    name: 'calc_1',
    displayName: '店均销额',
    sql: '${sales} / ${stores}',
} as unknown as TableCalculation;

const METRIC_ID = 'kangshifu_report1_weighted_distribution_yoy';

const itemsMap = {
    [METRIC_ID]: metric,
    [tableCalculation.name]: tableCalculation,
};

describe('getExportItemLabel', () => {
    it('uses the field label when there is no custom label', () => {
        expect(getExportItemLabel(metric, undefined, false)).toBe(
            '加权铺货同比',
        );
    });

    it('prepends the table label only when table names are shown', () => {
        expect(getExportItemLabel(metric, undefined, true)).toBe(
            `${TABLE_LABEL} 加权铺货同比`,
        );
        expect(getExportItemLabel(metric, '自定义', true)).toBe(
            `${TABLE_LABEL} 自定义`,
        );
        expect(getExportItemLabel(metric, '自定义', false)).toBe('自定义');
    });

    it('strips a table-label prefix baked into the custom label', () => {
        // A label saved while "show table names" was on must not leak the table
        // name into the file once the option is off: the chart on screen strips
        // it too.
        expect(
            getExportItemLabel(metric, `${TABLE_LABEL} 加权铺货同比`, false),
        ).toBe('加权铺货同比');
    });

    it('is idempotent when the prefix is already correct', () => {
        const prefixed = `${TABLE_LABEL} 加权铺货同比`;
        expect(getExportItemLabel(metric, prefixed, true)).toBe(prefixed);
    });

    it('keeps table calculations free of a table name', () => {
        expect(getExportItemLabel(tableCalculation, undefined, true)).toBe(
            '店均销额',
        );
        expect(getExportItemLabel(tableCalculation, '重命名', true)).toBe(
            '重命名',
        );
    });

    it('falls back to the custom label, then undefined, without an item', () => {
        expect(getExportItemLabel(undefined, '仅自定义', true)).toBe(
            '仅自定义',
        );
        expect(getExportItemLabel(undefined, undefined, false)).toBeUndefined();
    });

    it('treats an empty custom label as no custom label', () => {
        expect(getExportItemLabel(metric, '', false)).toBe('加权铺货同比');
    });

    it('strips exactly one prefix, like the on-screen header', () => {
        expect(
            getExportItemLabel(
                metric,
                `${TABLE_LABEL} ${TABLE_LABEL} 加权铺货同比`,
                false,
            ),
        ).toBe(`${TABLE_LABEL} 加权铺货同比`);
    });
});

describe('normalizeExportCustomLabels', () => {
    it('rewrites labels for known fields and leaves unknown fields alone', () => {
        expect(
            normalizeExportCustomLabels(
                {
                    [METRIC_ID]: `${TABLE_LABEL} 加权铺货同比`,
                    [tableCalculation.name]: `${TABLE_LABEL} 店均销额`,
                    unknown_field: `${TABLE_LABEL} 未知`,
                },
                itemsMap,
                false,
            ),
        ).toEqual({
            [METRIC_ID]: '加权铺货同比',
            // Not a field: the prefix is part of the user's label, keep it.
            [tableCalculation.name]: `${TABLE_LABEL} 店均销额`,
            unknown_field: `${TABLE_LABEL} 未知`,
        });
    });

    it('adds the prefix when table names are shown', () => {
        expect(
            normalizeExportCustomLabels(
                { [METRIC_ID]: '自定义' },
                itemsMap,
                true,
            ),
        ).toEqual({ [METRIC_ID]: `${TABLE_LABEL} 自定义` });
    });

    it('gives fields without a custom label a table-name label for pivots', () => {
        // Pivot exporters fall back to the bare field label, so when table
        // names are shown every field needs an explicit label.
        expect(normalizeExportCustomLabels(undefined, itemsMap, true)).toEqual({
            [METRIC_ID]: `${TABLE_LABEL} 加权铺货同比`,
        });
    });

    it('does not add labels when table names are hidden', () => {
        expect(normalizeExportCustomLabels(undefined, itemsMap, false)).toEqual(
            {},
        );
    });

    it('returns an empty object for missing input', () => {
        expect(normalizeExportCustomLabels(undefined, undefined, true)).toEqual(
            {},
        );
        expect(normalizeExportCustomLabels({}, itemsMap, false)).toEqual({});
    });
});
