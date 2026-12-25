import {
    BinType,
    CustomDimensionType,
    DimensionType,
    FieldType,
    type CompiledDimension,
    type CustomDimension,
    type CustomSqlDimension,
    type Explore,
} from '@lightdash/common';
import type { ExplorerStoreState } from './index';
import { selectMissingCustomDimensions } from './selectors';

const TABLE = 'ads_price_index_anomaly_view';

const buildDimension = (
    name: string,
    type: DimensionType = DimensionType.STRING,
): CompiledDimension => ({
    name,
    table: TABLE,
    label: name,
    tableLabel: TABLE,
    fieldType: FieldType.DIMENSION,
    type,
    sql: name,
    hidden: false,
    compiledSql: name,
    tablesReferences: [TABLE],
});

const buildExplore = (): Explore =>
    ({
        tables: {
            [TABLE]: {
                name: TABLE,
                dimensions: {
                    l1_name: buildDimension('l1_name'),
                    stat_month: buildDimension(
                        'stat_month',
                        DimensionType.DATE,
                    ),
                },
                metrics: {},
            },
        },
    } as unknown as Explore);

const buildSqlDimension = (sql: string): CustomSqlDimension => ({
    id: 'custom_dim',
    name: 'Custom dimension',
    table: TABLE,
    type: CustomDimensionType.SQL,
    sql,
    dimensionType: DimensionType.STRING,
});

const selectMissing = (customDimensions: CustomDimension[]) =>
    selectMissingCustomDimensions(
        {
            explorer: {
                unsavedChartVersion: {
                    metricQuery: { customDimensions },
                },
            },
        } as unknown as ExplorerStoreState,
        buildExplore(),
    );

describe('selectMissingCustomDimensions', () => {
    it('does not treat `${TABLE}` as a missing field', () => {
        // Regression: `${TABLE}` is valid for the backend compiler, but the
        // chart editor used to crash on it with
        // "contains an invalid reference: TABLE".
        const dimension = buildSqlDimension(
            "CASE WHEN ${TABLE}.l1_name = 'x' THEN 1 ELSE 0 END",
        );

        expect(selectMissing([dimension])).toEqual([]);
    });

    it('does not treat a bare `${TABLE}` alias as a missing field', () => {
        const dimension = buildSqlDimension('${TABLE}');

        expect(selectMissing([dimension])).toEqual([]);
    });

    it('resolves bare `${field}` references against the dimension table', () => {
        const dimension = buildSqlDimension(
            "CONCAT(${l1_name}, '-', ${stat_month})",
        );

        expect(selectMissing([dimension])).toEqual([]);
    });

    it('resolves `${table.field}` references', () => {
        const dimension = buildSqlDimension(
            `\${${TABLE}.l1_name} || \${${TABLE}.stat_month}`,
        );

        expect(selectMissing([dimension])).toEqual([]);
    });

    it('ignores parameter references', () => {
        const dimension = buildSqlDimension(
            'CASE WHEN ${l1_name} = ${lightdash.parameters.l1} THEN 1 ELSE 0 END',
        );

        expect(selectMissing([dimension])).toEqual([]);
    });

    it('flags references to fields that are not in the explore', () => {
        const dimension = buildSqlDimension('${not_a_dimension}');

        expect(selectMissing([dimension])).toEqual([dimension]);
    });

    it('flags `${table.field}` references to unknown fields', () => {
        const dimension = buildSqlDimension(`\${${TABLE}.not_a_dimension}`);

        expect(selectMissing([dimension])).toEqual([dimension]);
    });

    it('still flags bin dimensions whose parent dimension is missing', () => {
        const dimension: CustomDimension = {
            id: 'bin_dim',
            name: 'Bin dimension',
            table: TABLE,
            type: CustomDimensionType.BIN,
            dimensionId: `${TABLE}_not_a_dimension`,
            binType: BinType.FIXED_NUMBER,
            binNumber: 5,
        };

        expect(selectMissing([dimension])).toEqual([dimension]);
    });
});
