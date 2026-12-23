import { type DashboardFilterableField } from '../types/dashboard';
import { DimensionType, FieldType, type Dimension } from '../types/field';
import {
    FilterOperator,
    type AndFilterGroup,
    type DashboardFieldTarget,
    type DashboardFilterRule,
    type FilterGroup,
    type FilterRule,
    type Filters,
    type MetricFilterRule,
    type OrFilterGroup,
} from '../types/filter';
import {
    addDashboardFiltersToMetricQuery,
    addFilterRule,
    applyDefaultTileTargets,
    backfillDashboardFilterRulesTileTargets,
    createFilterRuleFromModelRequiredFilterRule,
    findDefaultTileFilterField,
    getDashboardFilterRulesForTile,
    getDashboardFilterRulesForTileAndReferences,
    getDashboardFilterRulesForTileWithBackfill,
    getFilterRulesFromGroup,
    getVisibleFilterOperatorOptions,
    isFilterRuleInQuery,
    isTileFilterFieldAvailable,
    overrideChartFilter,
    reduceRequiredDimensionFiltersToFilterRules,
    resetRequiredFilterRules,
    stripOverridesForLockedFiltersOnTab,
    trackWhichTimeBasedMetricFiltersToOverride,
} from './filters';
import {
    chartAndFilterGroup,
    chartOrFilterGroup,
    customSqlDimension,
    dashboardFilterWithSameTargetAndOperator,
    dashboardFilterWithSameTargetButDifferentOperator,
    dashboardFilters,
    dimension,
    expectedChartWithOverrideDashboardFilters,
    expectedChartWithOverrideDashboardORFilters,
    expectedFiltersWithCustomSqlDimension,
    expectedRequiredResetResult,
    expectedRequiredResult,
    filterRule,
    joinedModelRequiredFilterRule,
    metricQueryWithAndFilters,
    metricQueryWithOrFilters,
    mockExplore,
    mockExploreWithJoinedTable,
    modelRequiredFilterRule,
} from './filters.mock';

jest.mock('uuid', () => ({
    v4: jest.fn(() => 'uuid'),
}));

describe('addDashboardFiltersToMetricQuery', () => {
    test('should override the chart AND filter group with dashboard filters', async () => {
        const result = addDashboardFiltersToMetricQuery(
            metricQueryWithAndFilters,
            dashboardFilters,
        );
        expect(result).toEqual(expectedChartWithOverrideDashboardFilters);
    });
    test('should override the chart OR filter group with dashboard filters', async () => {
        const result = addDashboardFiltersToMetricQuery(
            metricQueryWithOrFilters,
            dashboardFilters,
        );
        expect(result).toEqual(expectedChartWithOverrideDashboardORFilters);
    });
    test('should remove chart dimension filters matching a disabled category dashboard filter', () => {
        const result = addDashboardFiltersToMetricQuery(
            metricQueryWithAndFilters,
            {
                dimensions: [
                    {
                        id: '4',
                        label: undefined,
                        target: {
                            fieldId: 'a_dim1',
                            tableName: 'test',
                        },
                        operator: FilterOperator.EQUALS,
                        values: ['尹佬'],
                        disabled: true,
                        categoryLevel: 2,
                    },
                ],
                metrics: [],
                tableCalculations: [],
            },
        );

        expect(getFilterRulesFromGroup(result.filters.dimensions)).toEqual([]);
    });
});

describe('getDashboardFilterRulesForTile', () => {
    const tileUuid = 'tile-1';
    const enabledRule: DashboardFilterRule = {
        id: 'enabled',
        label: undefined,
        target: { fieldId: 'a_dim1', tableName: 'test' },
        operator: FilterOperator.EQUALS,
        values: ['A'],
    };
    const disabledCategoryRule: DashboardFilterRule = {
        id: 'disabled-category',
        label: undefined,
        target: { fieldId: 'a_dim2', tableName: 'test' },
        operator: FilterOperator.EQUALS,
        values: ['尹佬'],
        disabled: true,
        categoryLevel: 2,
    };
    const disabledPlainRule: DashboardFilterRule = {
        id: 'disabled-plain',
        label: undefined,
        target: { fieldId: 'a_dim3', tableName: 'test' },
        operator: FilterOperator.EQUALS,
        values: ['B'],
        disabled: true,
    };

    test('keeps disabled category rules and clears leftover values', () => {
        const result = getDashboardFilterRulesForTile(tileUuid, [
            enabledRule,
            disabledCategoryRule,
            disabledPlainRule,
        ]);

        expect(result).toHaveLength(2);
        expect(result.map((rule) => rule.id)).toEqual([
            'enabled',
            'disabled-category',
        ]);
        expect(result[1].values).toEqual([]);
        expect(result[1].disabled).toBe(true);
    });

    test('still drops disabled category rules excluded from the tile', () => {
        const result = getDashboardFilterRulesForTile(tileUuid, [
            {
                ...disabledCategoryRule,
                tileTargets: {
                    [tileUuid]: false,
                },
            },
        ]);

        expect(result).toHaveLength(0);
    });
});
describe('overrideChartFilter', () => {
    test('should override the chart and group filter', async () => {
        const result = overrideChartFilter(
            chartAndFilterGroup,
            dashboardFilterWithSameTargetAndOperator,
            {},
        );
        expect(result).toEqual({
            id: 'fillter-group-1',
            and: [
                {
                    id: '5',
                    target: { fieldId: 'field-1' },
                    values: ['1', '2', '3'],
                    disabled: false,
                    operator: FilterOperator.EQUALS,
                },
                {
                    id: '2',
                    target: { fieldId: 'field-2' },
                    values: ['2'],
                    disabled: false,
                    operator: FilterOperator.EQUALS,
                },
            ],
        });
    });

    test('should override the chart or group filter', async () => {
        const result = overrideChartFilter(
            chartOrFilterGroup,
            dashboardFilterWithSameTargetAndOperator,
            {},
        );
        expect(result).toEqual({
            id: 'fillter-group-1',
            or: [
                {
                    id: '5',
                    target: { fieldId: 'field-1' },
                    values: ['1', '2', '3'],
                    disabled: false,
                    operator: FilterOperator.EQUALS,
                },
                {
                    id: '4',
                    target: { fieldId: 'field-2' },
                    values: ['2'],
                    disabled: false,
                    operator: FilterOperator.EQUALS,
                },
            ],
        });
    });

    test('should override the chart group filter when operator is different', async () => {
        const result = overrideChartFilter(
            chartAndFilterGroup,
            dashboardFilterWithSameTargetButDifferentOperator,
            {},
        );
        expect(result).toEqual({
            id: 'fillter-group-1',
            and: [
                {
                    id: '5',
                    target: { fieldId: 'field-1' },
                    values: ['1', '2', '3'],
                    disabled: false,
                    operator: FilterOperator.NOT_EQUALS,
                },
                {
                    id: '2',
                    target: { fieldId: 'field-2' },
                    values: ['2'],
                    disabled: false,
                    operator: FilterOperator.EQUALS,
                },
            ],
        });
    });
});

describe('addFilterRule', () => {
    test('should add custom sql dimension filter to dimensions group', async () => {
        const result = addFilterRule({
            filters: {},
            field: customSqlDimension,
        });
        expect(result).toEqual(expectedFiltersWithCustomSqlDimension);
    });
});

describe('createFilterRuleFromModelRequiredFilterRule', () => {
    test('should create a correct FilterRule', () => {
        const result = createFilterRuleFromModelRequiredFilterRule(
            modelRequiredFilterRule('dimension'),
            'tableName',
        );
        expect(result).toEqual(
            expectedRequiredResult('dimension', 'tableName'),
        );
    });
});

describe('isFilterRuleInQuery', () => {
    test('should correctly determine if a filter rule is in the query', () => {
        const filterGroupWithFilterRule: FilterGroup = {
            id: 'mockGroupId',
            and: [filterRule],
        };
        const filterGroupWithoutFilterRule: FilterGroup = {
            id: 'mockGroupId',
            and: [],
        };
        expect(
            isFilterRuleInQuery(
                dimension('dim', 'table'),
                filterRule,
                filterGroupWithFilterRule,
            ),
        ).toEqual(true);
        expect(
            isFilterRuleInQuery(
                dimension('dim', 'table'),
                filterRule,
                filterGroupWithoutFilterRule,
            ),
        ).toEqual(false);
    });
});

describe('reduceRequiredDimensionFiltersToFilterRules', () => {
    test('should correctly reduce required dimension filters to filter rules', () => {
        // Define mock data
        const mockRequiredFilters: MetricFilterRule[] = [
            modelRequiredFilterRule('order_date_week'),
            joinedModelRequiredFilterRule(
                'customers.created_at_week',
                'customers',
            ),
        ];
        const emptyFilters: Filters = {
            dimensions: {
                id: 'mockGroupId',
                and: [],
            },
        };
        const result = reduceRequiredDimensionFiltersToFilterRules(
            mockRequiredFilters,
            emptyFilters.dimensions,
            mockExploreWithJoinedTable,
        );
        const expectedFilterRuleResult: FilterRule[] = [
            expectedRequiredResult('order_date_week', 'orders'),
            expectedRequiredResult('created_at_week', 'customers'),
        ];

        expect(result).toEqual(expectedFilterRuleResult);
    });
});

describe('resetRequiredFilterRules', () => {
    test('should correctly reset required filter rules', () => {
        const filterGroup: FilterGroup = {
            id: 'uuidGroup',
            and: [
                expectedRequiredResult('mockFieldRef1', 'table'),
                expectedRequiredResult('mockFieldRef2', 'table'),
            ],
        };
        const newFilterRules = resetRequiredFilterRules(filterGroup, [
            'table_mockFieldRef1',
            'someOther',
        ]);
        expect(newFilterRules).toEqual(expectedRequiredResetResult);
    });
});

describe('trackWhichTimeBasedMetricFiltersToOverride', () => {
    test('should track fields to change when dashboard filter targets base time dimension', () => {
        const metricQueryDimensionFilters: AndFilterGroup = {
            id: 'dim-filter-group',
            and: [
                {
                    id: 'month-filter',
                    target: { fieldId: 'order_date_month' },
                    operator: FilterOperator.EQUALS,
                    values: ['2024-03'],
                },
                {
                    id: 'week-filter',
                    target: { fieldId: 'order_date_week' },
                    operator: FilterOperator.EQUALS,
                    values: ['2024-03-25'],
                },
            ],
        };

        const dashboardFilter: DashboardFilterRule = {
            id: 'year-filter',
            label: 'Year Filter',
            target: {
                fieldId: 'order_date_year',
                tableName: 'orders',
            },
            operator: FilterOperator.EQUALS,
            values: ['2024'],
        };

        const result = trackWhichTimeBasedMetricFiltersToOverride(
            metricQueryDimensionFilters,
            dashboardFilter,
            mockExplore,
        );

        expect(result.overrideData?.fieldsToChange).toEqual(
            expect.arrayContaining(['order_date_month', 'order_date_week']),
        );
    });

    test('should not track fields when dashboard filter targets non-base dimension', () => {
        const metricQueryDimensionFilters: AndFilterGroup = {
            id: 'dim-filter-group',
            and: [
                {
                    id: 'status-filter',
                    target: { fieldId: 'status' },
                    operator: FilterOperator.EQUALS,
                    values: ['completed'],
                },
            ],
        };

        const dashboardFilter: DashboardFilterRule = {
            id: 'status-filter',
            label: 'Status Filter',
            target: {
                fieldId: 'status',
                tableName: 'orders',
            },
            operator: FilterOperator.EQUALS,
            values: ['shipped'],
        };

        const result = trackWhichTimeBasedMetricFiltersToOverride(
            metricQueryDimensionFilters,
            dashboardFilter,
            mockExplore,
        );

        expect(result.overrideData?.fieldsToChange).toBeUndefined();
    });

    test('should handle multiple time intervals in metric query', () => {
        const metricQueryDimensionFilters: OrFilterGroup = {
            id: 'dim-filter-group',
            or: [
                {
                    id: 'month-filter',
                    target: { fieldId: 'order_date_month' },
                    operator: FilterOperator.EQUALS,
                    values: ['2024-03'],
                },
                {
                    id: 'week-filter',
                    target: { fieldId: 'order_date_week' },
                    operator: FilterOperator.EQUALS,
                    values: ['2024-03-25'],
                },
                {
                    id: 'year-filter',
                    target: { fieldId: 'order_date_year' },
                    operator: FilterOperator.EQUALS,
                    values: ['2024'],
                },
            ],
        };

        const dashboardFilter: DashboardFilterRule = {
            id: 'base-filter',
            label: 'Base Filter',
            target: {
                fieldId: 'order_date_year',
                tableName: 'orders',
            },
            operator: FilterOperator.EQUALS,
            values: ['2024'],
        };

        const result = trackWhichTimeBasedMetricFiltersToOverride(
            metricQueryDimensionFilters,
            dashboardFilter,
            mockExplore,
        );

        expect(result.overrideData?.fieldsToChange).toEqual(
            expect.arrayContaining([
                'order_date_month',
                'order_date_week',
                'order_date_year',
            ]),
        );
    });

    test('should return original filter when no matching time intervals', () => {
        const metricQueryDimensionFilters: AndFilterGroup = {
            id: 'dim-filter-group',
            and: [
                {
                    id: 'status-filter',
                    target: { fieldId: 'status' },
                    operator: FilterOperator.EQUALS,
                    values: ['completed'],
                },
            ],
        };

        const dashboardFilter: DashboardFilterRule = {
            id: 'year-filter',
            label: 'Year Filter',
            target: {
                fieldId: 'order_date_year',
                tableName: 'orders',
            },
            operator: FilterOperator.EQUALS,
            values: ['2024'],
        };

        const result = trackWhichTimeBasedMetricFiltersToOverride(
            metricQueryDimensionFilters,
            dashboardFilter,
            mockExplore,
        );

        expect(result.overrideData?.fieldsToChange).toBeUndefined();
    });
});

describe('getDashboardFilterRulesForTileAndReferences', () => {
    test('should return filter rules when there is a match (isSqlColumn is true and fieldId is in references)', () => {
        const mockTileUuid = 'tile-123';
        const mockReferences = ['field-1', 'field-2'];

        const mockDashboardFilterRules: DashboardFilterRule[] = [
            {
                id: 'filter-1',
                label: 'Filter 1',
                target: {
                    fieldId: 'field-1',
                    tableName: 'table-1',
                    isSqlColumn: true,
                },
                operator: FilterOperator.EQUALS,
                values: ['value-1'],
                tileTargets: {
                    [mockTileUuid]: {
                        fieldId: 'field-1',
                        tableName: 'table-1',
                        isSqlColumn: true,
                    },
                },
            },
        ];

        const result = getDashboardFilterRulesForTileAndReferences(
            mockTileUuid,
            mockReferences,
            mockDashboardFilterRules,
        );

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('filter-1');
        expect(result[0].target.fieldId).toBe('field-1');
        expect(result[0].target.isSqlColumn).toBe(true);
    });

    test('should not return filter rules when isSqlColumn is false even though fieldId is a match', () => {
        const mockTileUuid = 'tile-123';
        const mockReferences = ['field-1', 'field-2'];

        const mockDashboardFilterRules: DashboardFilterRule[] = [
            {
                id: 'filter-2',
                label: 'Filter 2',
                target: {
                    fieldId: 'field-2',
                    tableName: 'table-1',
                    isSqlColumn: false,
                },
                operator: FilterOperator.EQUALS,
                values: ['value-2'],
                tileTargets: {
                    [mockTileUuid]: {
                        fieldId: 'field-2',
                        tableName: 'table-1',
                        isSqlColumn: false,
                    },
                },
            },
        ];

        const result = getDashboardFilterRulesForTileAndReferences(
            mockTileUuid,
            mockReferences,
            mockDashboardFilterRules,
        );

        // Verify filter-2 is not included (isSqlColumn is false but fieldId is a match)
        expect(result).toHaveLength(0);
    });

    test('should not return filter rules when isSqlColumn is true but fieldId does not match', () => {
        const mockTileUuid = 'tile-123';
        const mockReferences = ['field-1', 'field-2'];

        const mockDashboardFilterRules: DashboardFilterRule[] = [
            {
                id: 'filter-3',
                label: 'Filter 3',
                target: {
                    fieldId: 'field-3',
                    tableName: 'table-1',
                    isSqlColumn: true,
                },
                operator: FilterOperator.EQUALS,
                values: ['value-3'],
                tileTargets: {
                    [mockTileUuid]: {
                        fieldId: 'field-3',
                        tableName: 'table-1',
                        isSqlColumn: true,
                    },
                },
            },
        ];

        const result = getDashboardFilterRulesForTileAndReferences(
            mockTileUuid,
            mockReferences,
            mockDashboardFilterRules,
        );

        // Verify filter-3 is not included (isSqlColumn is true but fieldId doesn't match)
        expect(result).toHaveLength(0);
    });
});

describe('dashboard tile filter field matching', () => {
    const sourceProvince: Dimension = {
        fieldType: FieldType.DIMENSION,
        type: DimensionType.STRING,
        name: 'province_name',
        label: '省份',
        table: 'ads_chain_province_sales',
        tableLabel: '连锁省份',
        sql: '${TABLE}.province_name',
        hidden: false,
    };

    const targetProvince: Dimension = {
        ...sourceProvince,
        table: 'ads_octopus_province_sales',
        tableLabel: '章鱼哥省份',
    };

    const targetNumberField: Dimension = {
        ...sourceProvince,
        name: 'amount',
        label: '销售额',
        type: DimensionType.NUMBER,
        table: 'ads_octopus_province_sales',
    };

    const compiledCustomSqlDimension = {
        ...customSqlDimension,
        label: 'Custom SQL Dimension',
        tableLabel: 'custom_sql',
        compiledSql: 'CASE WHEN 1=1 THEN 1 END',
        tablesReferences: ['orders'],
    };

    test('findDefaultTileFilterField matches regular dimensions by label across explores', () => {
        const result = findDefaultTileFilterField(
            [targetProvince],
            sourceProvince,
        );

        expect(result).toEqual(targetProvince);
    });

    test('findDefaultTileFilterField requires exact fieldId for custom SQL dimensions', () => {
        const sameId = findDefaultTileFilterField(
            [compiledCustomSqlDimension],
            compiledCustomSqlDimension,
        );
        expect(sameId).toEqual(compiledCustomSqlDimension);

        const differentId = findDefaultTileFilterField(
            [
                {
                    ...compiledCustomSqlDimension,
                    id: 'other-custom-sql-id',
                    label: 'Custom SQL Dimension',
                    tableLabel: 'custom_sql',
                },
            ],
            compiledCustomSqlDimension,
        );
        expect(differentId).toBeUndefined();
    });

    test('isTileFilterFieldAvailable allows regular dimensions with same type only', () => {
        expect(
            isTileFilterFieldAvailable([targetProvince], sourceProvince),
        ).toBe(true);

        expect(
            isTileFilterFieldAvailable([targetNumberField], sourceProvince),
        ).toBe(false);
    });

    test('isTileFilterFieldAvailable requires exact fieldId for custom SQL dimensions', () => {
        expect(
            isTileFilterFieldAvailable(
                [compiledCustomSqlDimension],
                compiledCustomSqlDimension,
            ),
        ).toBe(true);

        expect(
            isTileFilterFieldAvailable(
                [
                    {
                        ...compiledCustomSqlDimension,
                        id: 'other-custom-sql-id',
                    },
                ],
                compiledCustomSqlDimension,
            ),
        ).toBe(false);
    });
    test('applyDefaultTileTargets backfills missing tile UUIDs without overwriting false or existing maps', () => {
        const available = {
            'tile-existing': [targetProvince],
            'tile-missing': [targetProvince],
            'tile-disabled': [targetProvince],
        };

        const existingTarget = {
            fieldId: 'ads_octopus_province_sales_province_name',
            tableName: 'ads_octopus_province_sales',
            fieldLabel: '省份',
        };

        const rule: DashboardFilterRule = {
            id: 'filter-1',
            label: undefined,
            operator: FilterOperator.EQUALS,
            values: ['x'],
            target: {
                fieldId: 'ads_chain_province_sales_province_name',
                tableName: 'ads_chain_province_sales',
            },
            tileTargets: {
                'tile-existing': existingTarget,
                'tile-disabled': false,
            },
        };

        const result = applyDefaultTileTargets(rule, sourceProvince, available);

        expect(result.tileTargets?.['tile-existing']).toEqual(existingTarget);
        expect(result.tileTargets?.['tile-disabled']).toBe(false);
        expect(result.tileTargets?.['tile-missing']).toEqual(
            expect.objectContaining({
                fieldId: 'ads_octopus_province_sales_province_name',
                tableName: 'ads_octopus_province_sales',
            }),
        );
    });

    test('backfillDashboardFilterRulesTileTargets resolves field and backfills', () => {
        const available = {
            'tile-a': [sourceProvince],
            'tile-b': [targetProvince],
        };

        const rules: DashboardFilterRule[] = [
            {
                id: 'filter-1',
                label: undefined,
                operator: FilterOperator.EQUALS,
                values: ['x'],
                target: {
                    fieldId: 'ads_chain_province_sales_province_name',
                    tableName: 'ads_chain_province_sales',
                },
                tileTargets: {
                    'tile-a': {
                        fieldId: 'ads_chain_province_sales_province_name',
                        tableName: 'ads_chain_province_sales',
                    },
                },
            },
        ];

        const result = backfillDashboardFilterRulesTileTargets(
            rules,
            available,
        );

        expect(result[0].tileTargets?.['tile-a']).toBeDefined();
        expect(result[0].tileTargets?.['tile-b']).toMatchObject({
            tableName: 'ads_octopus_province_sales',
        });
    });
});

describe('getVisibleFilterOperatorOptions', () => {
    const allOptions = [
        { value: FilterOperator.EQUALS, label: 'Is' },
        { value: FilterOperator.NOT_EQUALS, label: 'Is not' },
        { value: FilterOperator.IN_BETWEEN, label: 'Is between' },
        { value: FilterOperator.IN_THE_CURRENT, label: 'In the current' },
    ];

    test('returns filtered options in edit mode when allowedOperators is set', () => {
        expect(
            getVisibleFilterOperatorOptions(
                allOptions,
                [FilterOperator.IN_BETWEEN],
                true,
                FilterOperator.IN_BETWEEN,
            ),
        ).toEqual([{ value: FilterOperator.IN_BETWEEN, label: 'Is between' }]);
    });

    test('does not keep disallowed current operator in edit mode', () => {
        expect(
            getVisibleFilterOperatorOptions(
                allOptions,
                [FilterOperator.IN_BETWEEN],
                true,
                FilterOperator.EQUALS,
            ),
        ).toEqual([{ value: FilterOperator.IN_BETWEEN, label: 'Is between' }]);
    });

    test('returns all options in edit mode when allowedOperators is empty', () => {
        expect(
            getVisibleFilterOperatorOptions(
                allOptions,
                undefined,
                true,
                FilterOperator.EQUALS,
            ),
        ).toEqual(allOptions);
    });

    test('returns all options when allowedOperators is empty', () => {
        expect(
            getVisibleFilterOperatorOptions(
                allOptions,
                undefined,
                false,
                FilterOperator.EQUALS,
            ),
        ).toEqual(allOptions);
    });

    test('returns only allowed operators for viewers', () => {
        expect(
            getVisibleFilterOperatorOptions(
                allOptions,
                [FilterOperator.IN_BETWEEN, FilterOperator.IN_THE_CURRENT],
                false,
                FilterOperator.IN_BETWEEN,
            ),
        ).toEqual([
            { value: FilterOperator.IN_BETWEEN, label: 'Is between' },
            { value: FilterOperator.IN_THE_CURRENT, label: 'In the current' },
        ]);
    });

    test('keeps current operator when it is not in the allowed list', () => {
        expect(
            getVisibleFilterOperatorOptions(
                allOptions,
                [FilterOperator.IN_BETWEEN],
                false,
                FilterOperator.EQUALS,
            ),
        ).toEqual([
            { value: FilterOperator.EQUALS, label: 'Is' },
            { value: FilterOperator.IN_BETWEEN, label: 'Is between' },
        ]);
    });
});

describe('stripOverridesForLockedFiltersOnTab', () => {
    const TAB_A = 'tab-a';
    const TAB_B = 'tab-b';
    const makeRule = (
        id: string,
        fieldId: string,
        tableName: string,
        opts: { lockedTabUuids?: string[]; values?: unknown[] } = {},
    ): DashboardFilterRule => ({
        id,
        operator: FilterOperator.EQUALS,
        target: { fieldId, tableName },
        values: opts.values ?? ['x'],
        label: undefined,
        ...(opts.lockedTabUuids ? { lockedTabUuids: opts.lockedTabUuids } : {}),
    });

    test('drops override on a tab where the rule is locked', () => {
        const saved = {
            dimensions: [
                makeRule('s-1', 'orders_status', 'orders', {
                    lockedTabUuids: [TAB_A],
                }),
            ],
            metrics: [],
            tableCalculations: [],
        };
        const overrides = {
            dimensions: [
                makeRule('o-1', 'orders_status', 'orders', {
                    values: ['returned'],
                }),
            ],
            metrics: [],
            tableCalculations: [],
        };
        const result = stripOverridesForLockedFiltersOnTab(
            saved,
            overrides,
            TAB_A,
            true,
        );
        expect(result.filters.dimensions).toEqual([]);
        expect(result.droppedCount).toBe(1);
    });

    test('keeps override on a tab where the rule is NOT locked', () => {
        const saved = {
            dimensions: [
                makeRule('s-1', 'orders_status', 'orders', {
                    lockedTabUuids: [TAB_A],
                }),
            ],
            metrics: [],
            tableCalculations: [],
        };
        const overrides = {
            dimensions: [makeRule('o-1', 'orders_status', 'orders')],
            metrics: [],
            tableCalculations: [],
        };
        const result = stripOverridesForLockedFiltersOnTab(
            saved,
            overrides,
            TAB_B,
            true,
        );
        expect(result.filters.dimensions).toHaveLength(1);
        expect(result.droppedCount).toBe(0);
    });

    test('tab-less dashboard: any non-empty lockedTabUuids strips overrides', () => {
        const saved = {
            dimensions: [
                makeRule('s-1', 'orders_status', 'orders', {
                    lockedTabUuids: ['dashboard-uuid-as-sentinel'],
                }),
            ],
            metrics: [],
            tableCalculations: [],
        };
        const overrides = {
            dimensions: [makeRule('o-1', 'orders_status', 'orders')],
            metrics: [],
            tableCalculations: [],
        };
        const result = stripOverridesForLockedFiltersOnTab(
            saved,
            overrides,
            undefined,
            false,
        );
        expect(result.filters.dimensions).toEqual([]);
        expect(result.droppedCount).toBe(1);
    });
});

describe('getDashboardFilterRulesForTileWithBackfill', () => {
    const tileUuids = ['tile-1', 'tile-2', 'tile-3', 'tile-4', 'tile-5'];

    const makeDimension = (
        tableName: string,
        name: string,
        label: string,
    ): Dimension => ({
        fieldType: FieldType.DIMENSION,
        type: DimensionType.STRING,
        name,
        isIntervalBase: false,
        timeInterval: undefined,
        label,
        table: tableName,
        tableLabel: `${tableName} table label`,
        sql: 'mockSql',
        hidden: false,
    });

    // `shared_table_shared` exists under tile-1 AND tile-2 at different
    // positions with different labels, so `allFields.find` first-match order
    // decides which field object feeds findDefaultTileFilterField (tile-3 has
    // no field with that id but one sharing tile-1's label).
    const availableTileFilters: Record<
        string,
        DashboardFilterableField[] | undefined
    > = {
        'tile-1': [
            makeDimension('shared_table', 'shared', 'Shared Label'),
            makeDimension('solo_table', 'solo', 'Solo Label'),
        ],
        'tile-2': [
            makeDimension('shared_table', 'shared', 'Tile2 Shared Label'),
            makeDimension('other_table', 'extra', 'Extra Label'),
        ],
        'tile-3': [
            makeDimension('fallback_table', 'fallback', 'Shared Label'),
            makeDimension('solo_table', 'solo', 'Solo Label'),
        ],
        'tile-4': [],
        'tile-5': undefined,
    };

    const rules: DashboardFilterRule[] = [
        // no tileTargets: gets default targets backfilled for every tile
        {
            id: 'rule-no-tile-targets',
            label: undefined,
            target: {
                fieldId: 'shared_table_shared',
                tableName: 'shared_table',
            },
            operator: FilterOperator.EQUALS,
            values: ['a'],
        },
        // explicit `false` override for one tile only
        {
            id: 'rule-explicit-false',
            label: undefined,
            target: {
                fieldId: 'shared_table_shared',
                tableName: 'shared_table',
            },
            operator: FilterOperator.EQUALS,
            values: ['b'],
            tileTargets: { 'tile-2': false },
        },
        // explicit object target for one tile only
        {
            id: 'rule-explicit-target',
            label: undefined,
            target: { fieldId: 'solo_table_solo', tableName: 'solo_table' },
            operator: FilterOperator.EQUALS,
            values: ['c'],
            tileTargets: {
                'tile-1': {
                    fieldId: 'solo_table_solo',
                    tableName: 'solo_table',
                    fieldLabel: 'Overridden Label',
                } as DashboardFieldTarget,
            },
        },
        // fieldId matching no available field: rule untouched by backfill
        {
            id: 'rule-unknown-field',
            label: undefined,
            target: { fieldId: 'does_not_exist', tableName: 'nowhere' },
            operator: FilterOperator.EQUALS,
            values: ['d'],
        },
        // plain disabled rule: dropped for every tile
        {
            id: 'rule-disabled-plain',
            label: undefined,
            target: {
                fieldId: 'shared_table_shared',
                tableName: 'shared_table',
            },
            operator: FilterOperator.EQUALS,
            values: ['e'],
            disabled: true,
        },
        // disabled category rule: kept with leftover values cleared
        {
            id: 'rule-disabled-category',
            label: undefined,
            target: { fieldId: 'solo_table_solo', tableName: 'solo_table' },
            operator: FilterOperator.EQUALS,
            values: ['stale'],
            disabled: true,
            categoryLevel: 2,
        },
    ];

    const deepFreeze = <T>(value: T): T => {
        if (value !== null && typeof value === 'object') {
            Object.freeze(value);
            Object.values(value).forEach(deepFreeze);
        }
        return value;
    };

    test('matches backfill + getDashboardFilterRulesForTile for every tile', () => {
        tileUuids.forEach((tileUuid) => {
            [false, true].forEach((needsExplicitTileOverride) => {
                expect(
                    getDashboardFilterRulesForTileWithBackfill(
                        tileUuid,
                        rules,
                        availableTileFilters,
                        needsExplicitTileOverride,
                    ),
                ).toStrictEqual(
                    getDashboardFilterRulesForTile(
                        tileUuid,
                        backfillDashboardFilterRulesTileTargets(
                            rules,
                            availableTileFilters,
                        ),
                        needsExplicitTileOverride,
                    ),
                );
            });
        });
    });

    test('resolves fields in first-match order (Object.values flatMap order)', () => {
        const tile3Rules = getDashboardFilterRulesForTileWithBackfill(
            'tile-3',
            rules,
            availableTileFilters,
        );
        // tile-3 has no field with id `shared_table_shared`; its default
        // target only exists because the FIRST match (tile-1's field, label
        // 'Shared Label') falls back to label matching.
        expect(
            tile3Rules.find((rule) => rule.id === 'rule-no-tile-targets')
                ?.target.fieldId,
        ).toBe('fallback_table_fallback');

        const tile1Rules = getDashboardFilterRulesForTileWithBackfill(
            'tile-1',
            rules,
            availableTileFilters,
        );
        expect(
            tile1Rules.find((rule) => rule.id === 'rule-no-tile-targets')
                ?.target,
        ).toEqual({
            fieldId: 'shared_table_shared',
            tableName: 'shared_table',
            fieldLabel: 'Shared Label',
            tableLabel: 'shared_table table label',
        });
    });

    test('behaves like the old path when availableTileFilters is undefined', () => {
        tileUuids.forEach((tileUuid) => {
            [false, true].forEach((needsExplicitTileOverride) => {
                expect(
                    getDashboardFilterRulesForTileWithBackfill(
                        tileUuid,
                        rules,
                        undefined,
                        needsExplicitTileOverride,
                    ),
                ).toStrictEqual(
                    getDashboardFilterRulesForTile(
                        tileUuid,
                        backfillDashboardFilterRulesTileTargets(
                            rules,
                            undefined,
                        ),
                        needsExplicitTileOverride,
                    ),
                );
            });
        });
    });

    test('does not mutate its inputs', () => {
        const frozenRules = deepFreeze(rules);
        const frozenAvailableTileFilters = deepFreeze(availableTileFilters);
        const rulesSnapshot = JSON.stringify(frozenRules);
        const filtersSnapshot = JSON.stringify(frozenAvailableTileFilters);

        tileUuids.forEach((tileUuid) => {
            [false, true].forEach((needsExplicitTileOverride) => {
                getDashboardFilterRulesForTileWithBackfill(
                    tileUuid,
                    frozenRules,
                    frozenAvailableTileFilters,
                    needsExplicitTileOverride,
                );
                getDashboardFilterRulesForTile(
                    tileUuid,
                    backfillDashboardFilterRulesTileTargets(
                        frozenRules,
                        frozenAvailableTileFilters,
                    ),
                    needsExplicitTileOverride,
                );
            });
        });

        expect(JSON.stringify(frozenRules)).toBe(rulesSnapshot);
        expect(JSON.stringify(frozenAvailableTileFilters)).toBe(
            filtersSnapshot,
        );
    });
});
