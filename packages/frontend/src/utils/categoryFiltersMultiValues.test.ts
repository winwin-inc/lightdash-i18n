import {
    FilterOperator,
    type DashboardFilterRule,
    type DashboardFilters,
} from '@lightdash/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lightdashApi } from '../api';
import {
    buildCategoryChain,
    clearFieldSearchCacheForTests,
    getCategoryFilterUpdateValues,
    initializeCategoryFiltersAsync,
    updateCategoryCascadeForLocationsAsync,
    updateCategoryFilterCascadeAsync,
    updateCrossScopeCategoryCascadeAsync,
} from './categoryFilters';

vi.mock('../api', () => ({ lightdashApi: vi.fn() }));

const api = vi.mocked(lightdashApi);

const projectUuid = 'project-1';
const dashboardContext = {
    dashboardSlug: 'dash-slug',
    dashboardName: 'Dash Name',
};

const TAB_UUID = 'tab-1';

/**
 * 类目筛选器
 */
const categoryFilter = (
    overrides: Partial<DashboardFilterRule> & {
        id: string;
        fieldId: string;
        tableName?: string;
        categoryLevel: 1 | 2 | 3 | 4;
        values?: string[];
    },
): DashboardFilterRule => ({
    id: overrides.id,
    target: {
        fieldId: overrides.fieldId,
        tableName: overrides.tableName ?? 'dim_categories',
    },
    operator: overrides.operator ?? FilterOperator.EQUALS,
    values: overrides.values,
    label: undefined,
    categoryLevel: overrides.categoryLevel,
    parentFieldId: overrides.parentFieldId,
    parentScope: overrides.parentScope,
    parentTabUuid: overrides.parentTabUuid,
    disabled: overrides.disabled,
});

/**
 * 绑定了父级的普通维度（集团 / 品牌 / 商品名称…）
 */
const boundFilter = (
    overrides: Partial<DashboardFilterRule> & {
        id: string;
        fieldId: string;
        values?: string[];
        parentFieldId: string;
    },
): DashboardFilterRule => ({
    id: overrides.id,
    target: {
        fieldId: overrides.fieldId,
        tableName: 'insight_list',
    },
    operator: overrides.operator ?? FilterOperator.EQUALS,
    values: overrides.values,
    label: undefined,
    categoryLevel: undefined,
    parentFieldId: overrides.parentFieldId,
    parentScope: overrides.parentScope ?? 'tab',
    parentTabUuid: overrides.parentTabUuid ?? TAB_UUID,
    disabled: overrides.disabled,
});

const asFilters = (dimensions: DashboardFilterRule[]): DashboardFilters => ({
    dimensions,
    metrics: [],
    tableCalculations: [],
});

const mockSearchResults = (results: string[]) => {
    api.mockResolvedValueOnce({
        search: '',
        results,
        cached: false,
        refreshedAt: new Date(),
    } as never);
};

const getRequestBody = (callIndex: number) =>
    JSON.parse(String(api.mock.calls[callIndex][0].body));

/** 第 callIndex 次请求里某个字段作为条件的值（未带上该字段时为 undefined） */
const getSentValues = (callIndex: number, fieldId: string) => {
    const { and } = getRequestBody(callIndex).filters ?? { and: [] };
    const rule = (
        and as { target: { fieldId: string }; values?: string[] }[]
    ).find((item) => item.target.fieldId === fieldId);
    return rule?.values;
};

const tabScope = (filters: DashboardFilters) => ({
    location: { scope: 'tab' as const, tabUuid: TAB_UUID },
    chain: buildCategoryChain(
        {
            globalFilters: asFilters([]),
            tabFilters: { [TAB_UUID]: filters },
        },
        TAB_UUID,
    ),
});

beforeEach(() => {
    api.mockReset();
    clearFieldSearchCacheForTests();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
    clearFieldSearchCacheForTests();
});

describe('getCategoryFilterUpdateValues（联动的入口取值）', () => {
    it('返回全部选中值（保持顺序，统一成字符串）', () => {
        expect(
            getCategoryFilterUpdateValues(
                categoryFilter({
                    id: 'l1',
                    fieldId: 'dim_categories_cls_1',
                    categoryLevel: 1,
                    values: ['饮料', '方便速食'],
                }),
            ),
        ).toEqual(['饮料', '方便速食']);
    });

    it('被清空（「任何值」）时为空数组', () => {
        expect(
            getCategoryFilterUpdateValues(
                categoryFilter({
                    id: 'l1',
                    fieldId: 'dim_categories_cls_1',
                    categoryLevel: 1,
                    values: [],
                }),
            ),
        ).toEqual([]);
        expect(
            getCategoryFilterUpdateValues(
                categoryFilter({
                    id: 'l1',
                    fieldId: 'dim_categories_cls_1',
                    categoryLevel: 1,
                }),
            ),
        ).toEqual([]);
    });
});

describe('initializeCategoryFiltersAsync：多值父级的条件', () => {
    it('多选一级类目 → 二级的查询条件带上全部选中值（IN 语义），而不是只带第一个', async () => {
        // 一级：饮料、方便速食 都仍有效 → 不变
        mockSearchResults(['饮料', '方便速食', '酒']);
        // 二级：在「一级 IN (饮料, 方便速食)」下有候选
        mockSearchResults(['奶茶', '方便面']);

        const filters = asFilters([
            categoryFilter({
                id: 'l1',
                fieldId: 'dim_categories_cls_1',
                categoryLevel: 1,
                values: ['饮料', '方便速食'],
            }),
            categoryFilter({
                id: 'l2',
                fieldId: 'dim_categories_cls_2',
                categoryLevel: 2,
                values: ['奶茶'],
                parentFieldId: 'dim_categories_cls_1',
            }),
        ]);

        const result = await initializeCategoryFiltersAsync(
            filters,
            projectUuid,
            dashboardContext,
        );

        expect(api).toHaveBeenCalledTimes(2);
        expect(getSentValues(1, 'dim_categories_cls_1')).toEqual([
            '饮料',
            '方便速食',
        ]);
        // 一级、二级都没有被改写
        expect(result).toBe(filters);
    });

    it('多选的二级向下：三级的查询条件同时带上一级、二级的全部选中值', async () => {
        mockSearchResults(['A', 'B', 'C']);
        mockSearchResults(['X', 'Y', 'W']);
        mockSearchResults(['Z']);

        const filters = asFilters([
            categoryFilter({
                id: 'l1',
                fieldId: 'dim_categories_cls_1',
                categoryLevel: 1,
                values: ['A', 'B'],
            }),
            categoryFilter({
                id: 'l2',
                fieldId: 'dim_categories_cls_2',
                categoryLevel: 2,
                values: ['X', 'Y'],
                parentFieldId: 'dim_categories_cls_1',
            }),
            categoryFilter({
                id: 'l3',
                fieldId: 'dim_categories_cls_3',
                categoryLevel: 3,
                values: ['Z'],
                parentFieldId: 'dim_categories_cls_2',
            }),
        ]);

        const result = await initializeCategoryFiltersAsync(
            filters,
            projectUuid,
            dashboardContext,
        );

        expect(api).toHaveBeenCalledTimes(3);
        expect(getSentValues(2, 'dim_categories_cls_1')).toEqual(['A', 'B']);
        expect(getSentValues(2, 'dim_categories_cls_2')).toEqual(['X', 'Y']);
        expect(result).toBe(filters);
    });
});

describe('initializeCategoryFiltersAsync：多值子级的取值（纯去掉，不补齐）', () => {
    const parent = categoryFilter({
        id: 'l1',
        fieldId: 'dim_categories_cls_1',
        categoryLevel: 1,
        values: ['P'],
    });
    const childOf = (values: string[]) =>
        asFilters([
            parent,
            categoryFilter({
                id: 'l2',
                fieldId: 'dim_categories_cls_2',
                categoryLevel: 2,
                values,
                parentFieldId: 'dim_categories_cls_1',
            }),
        ]);

    it('全部有效 → 全部保留，原对象不变', async () => {
        mockSearchResults(['P', 'Q']);
        mockSearchResults(['饼干', '方便面', '其它']);
        const filters = childOf(['方便面', '饼干']);

        const result = await initializeCategoryFiltersAsync(
            filters,
            projectUuid,
            dashboardContext,
        );

        expect(result).toBe(filters);
        expect(result.dimensions[1].values).toEqual(['方便面', '饼干']);
    });

    it('a 例：二级 [饮料, 方便速食]、候选 [饮料, 酒] → [饮料]（不是 [饮料, 酒]）', async () => {
        mockSearchResults(['P', 'Q']);
        mockSearchResults(['饮料', '酒']);
        const filters = childOf(['饮料', '方便速食']);

        const result = await initializeCategoryFiltersAsync(
            filters,
            projectUuid,
            dashboardContext,
        );

        // 只去掉失效的「方便速食」，不拿候选「酒」补回个数
        expect(result.dimensions[1].values).toEqual(['饮料']);
    });

    it('第一个失效、第二个有效 → 保留第二个（不再只看 values[0] 重置成第一个候选）', async () => {
        mockSearchResults(['P', 'Q']);
        // 只看 values[0]（奶茶）会把整级重置成第一个候选「饼干」
        mockSearchResults(['饼干', '方便面']);
        const filters = childOf(['奶茶', '方便面']);

        const result = await initializeCategoryFiltersAsync(
            filters,
            projectUuid,
            dashboardContext,
        );

        expect(result.dimensions[1].values).toEqual(['方便面']);
    });

    it('e 例：多值全部失效 → 只取第一个候选（不是两个）', async () => {
        mockSearchResults(['P', 'Q']);
        mockSearchResults(['方便面', '饼干']);
        const filters = childOf(['奶茶', '碳酸']);

        const result = await initializeCategoryFiltersAsync(
            filters,
            projectUuid,
            dashboardContext,
        );

        expect(result.dimensions[1].values).toEqual(['方便面']);
    });

    it('单值行为不变：有效 → 保留；无效 → 第一个候选', async () => {
        mockSearchResults(['P', 'Q']);
        mockSearchResults(['奶茶', '方便面']);
        const valid = childOf(['奶茶']);
        const validResult = await initializeCategoryFiltersAsync(
            valid,
            projectUuid,
            dashboardContext,
        );
        expect(validResult).toBe(valid);
        expect(validResult.dimensions[1].values).toEqual(['奶茶']);

        api.mockClear();
        mockSearchResults(['P', 'Q']);
        mockSearchResults(['奶茶', '方便面']);
        const invalid = childOf(['已下架']);
        const invalidResult = await initializeCategoryFiltersAsync(
            invalid,
            projectUuid,
            dashboardContext,
        );
        expect(invalidResult.dimensions[1].values).toEqual(['奶茶']);
    });
});

describe('updateCategoryFilterCascadeAsync：父级多选', () => {
    const buildChain = () => {
        const l1 = categoryFilter({
            id: 'l1',
            fieldId: 'dim_categories_cls_1',
            categoryLevel: 1,
            values: ['A'],
        });
        const l2 = categoryFilter({
            id: 'l2',
            fieldId: 'dim_categories_cls_2',
            categoryLevel: 2,
            values: ['Y'],
            parentFieldId: 'dim_categories_cls_1',
        });
        return { l1, l2 };
    };

    it('父级改成多选 → 子级条件带全部选中值，第二个选中值下的子级值得以保留', async () => {
        // Y 只在 B 下存在：条件只带 A（values[0]）时 Y 不在候选里，会被重置成 X
        mockSearchResults(['X', 'Y']);
        const { l1, l2 } = buildChain();
        const changed = { ...l1, values: ['A', 'B'] };
        const filters = asFilters([changed, l2]);

        const result = await updateCategoryFilterCascadeAsync(
            filters,
            changed,
            ['A', 'B'],
            projectUuid,
            dashboardContext,
        );

        expect(api).toHaveBeenCalledTimes(1);
        expect(getSentValues(0, 'dim_categories_cls_1')).toEqual(['A', 'B']);
        expect(result).toBe(filters);
        expect(result.dimensions[1].values).toEqual(['Y']);
    });

    it('多值子级：只去掉失效的值，不折叠成第一个值', async () => {
        // 旧值 [已下架, Y]：只看 values[0] 会把整级重置成第一个候选 X（丢掉有效的 Y）
        mockSearchResults(['X', 'Y']);
        const { l1, l2 } = buildChain();
        const changed = { ...l1, values: ['A', 'B'] };
        const filters = asFilters([
            changed,
            { ...l2, values: ['已下架', 'Y'] },
        ]);

        const result = await updateCategoryFilterCascadeAsync(
            filters,
            changed,
            ['A', 'B'],
            projectUuid,
            dashboardContext,
        );

        expect(result.dimensions[1].values).toEqual(['Y']);
    });

    it('多值子级全部有效 → 不改写（顺序保持用户原顺序）', async () => {
        mockSearchResults(['X', 'Y', 'Z']);
        const { l1, l2 } = buildChain();
        const changed = { ...l1, values: ['A', 'B'] };
        const filters = asFilters([changed, { ...l2, values: ['Y', 'X'] }]);

        const result = await updateCategoryFilterCascadeAsync(
            filters,
            changed,
            ['A', 'B'],
            projectUuid,
            dashboardContext,
        );

        expect(result).toBe(filters);
        expect(result.dimensions[1].values).toEqual(['Y', 'X']);
    });

    it('逐级向下：孙级的条件带上级（多值）的全部选中值', async () => {
        // 二级 [Y, X] 都有效 → 保留两个；三级按「二级 IN (Y, X)」重算
        mockSearchResults(['X', 'Y']);
        mockSearchResults(['Z']);
        const l1 = categoryFilter({
            id: 'l1',
            fieldId: 'dim_categories_cls_1',
            categoryLevel: 1,
            values: ['A', 'B'],
        });
        const l2 = categoryFilter({
            id: 'l2',
            fieldId: 'dim_categories_cls_2',
            categoryLevel: 2,
            values: ['Y', 'X'],
            parentFieldId: 'dim_categories_cls_1',
        });
        const l3 = categoryFilter({
            id: 'l3',
            fieldId: 'dim_categories_cls_3',
            categoryLevel: 3,
            values: ['OLD3'],
            parentFieldId: 'dim_categories_cls_2',
        });
        const filters = asFilters([l1, l2, l3]);

        const result = await updateCategoryFilterCascadeAsync(
            filters,
            l1,
            ['A', 'B'],
            projectUuid,
            dashboardContext,
        );

        expect(api).toHaveBeenCalledTimes(2);
        expect(getSentValues(1, 'dim_categories_cls_2')).toEqual(['Y', 'X']);
        // 一级（左侧条件）同样带全部选中值
        expect(getSentValues(1, 'dim_categories_cls_1')).toEqual(['A', 'B']);
        expect(result.dimensions[1].values).toEqual(['Y', 'X']);
        expect(result.dimensions[2].values).toEqual(['Z']);
    });

    it('多选父级被清空 → 子级清空，不发请求', async () => {
        const l1 = categoryFilter({
            id: 'l1',
            fieldId: 'dim_categories_cls_1',
            categoryLevel: 1,
            values: [],
        });
        const l2 = categoryFilter({
            id: 'l2',
            fieldId: 'dim_categories_cls_2',
            categoryLevel: 2,
            values: ['Y', 'X'],
            parentFieldId: 'dim_categories_cls_1',
        });

        const result = await updateCategoryFilterCascadeAsync(
            asFilters([l1, l2]),
            l1,
            [],
            projectUuid,
            dashboardContext,
        );

        expect(api).not.toHaveBeenCalled();
        expect(result.dimensions[1].values).toEqual([]);
    });
});

describe('绑定父级的普通维度（集团 / 品牌 / 商品）多值', () => {
    const categoryL4 = categoryFilter({
        id: 'l4',
        fieldId: 'insight_list_cls_4',
        categoryLevel: 4,
        values: ['醋'],
    });
    const groupRule = (values: string[]) =>
        boundFilter({
            id: 'g',
            fieldId: 'insight_list_group',
            parentFieldId: 'insight_list_cls_4',
            values,
        });
    const brandRule = (values: string[]) =>
        boundFilter({
            id: 'b',
            fieldId: 'insight_list_brand',
            parentFieldId: 'insight_list_group',
            values,
        });

    it('集团被解析成多个值 → 品牌的条件带集团的全部值（不再只带第一个）', async () => {
        // 集团：海天 仍有效、旧集团 失效 → 补齐到 2 个（绑定的补齐语义不变）
        mockSearchResults(['海天', '李锦记']);
        // 品牌：在「集团 IN (海天, 李锦记)」下重算
        mockSearchResults(['海天酱油']);

        const filters = asFilters([
            categoryL4,
            groupRule(['海天', '旧集团']),
            brandRule(['旧品牌']),
        ]);
        const changed = { ...categoryL4, values: ['酱油'] };

        const result = await updateCategoryFilterCascadeAsync(
            filters,
            changed,
            ['酱油'],
            projectUuid,
            dashboardContext,
            { scope: tabScope(filters) },
        );

        expect(api).toHaveBeenCalledTimes(2);
        expect(result.dimensions.find((d) => d.id === 'g')?.values).toEqual([
            '海天',
            '李锦记',
        ]);
        expect(getSentValues(1, 'insight_list_group')).toEqual([
            '海天',
            '李锦记',
        ]);
        expect(result.dimensions.find((d) => d.id === 'b')?.values).toEqual([
            '海天酱油',
        ]);
    });

    it('用户把集团改成多选 → 品牌的条件带集团的全部选中值', async () => {
        mockSearchResults(['海天酱油']);
        const changed = groupRule(['海天', '李锦记']);
        const filters = asFilters([categoryL4, changed, brandRule(['旧品牌'])]);

        const result = await updateCategoryFilterCascadeAsync(
            filters,
            changed,
            ['海天', '李锦记'],
            projectUuid,
            dashboardContext,
            { scope: tabScope(filters) },
        );

        expect(api).toHaveBeenCalledTimes(1);
        expect(getSentValues(0, 'insight_list_group')).toEqual([
            '海天',
            '李锦记',
        ]);
        expect(result.dimensions.find((d) => d.id === 'b')?.values).toEqual([
            '海天酱油',
        ]);
    });
});

describe('跨作用域 / 跨 Tab 的多值级联', () => {
    it('全局多选父级跨 mart 重映射时保留全部选中值', async () => {
        // 全局一级在 group_cls2_insight_list 上，Tab 二级在 cls_insight_list 上
        mockSearchResults(['乳制品', '可乐']);

        const globalL1 = categoryFilter({
            id: 'g1',
            fieldId: 'group_cls2_insight_list_cls_1',
            tableName: 'group_cls2_insight_list',
            categoryLevel: 1,
            values: ['食品', '饮料'],
        });
        const tabL2 = categoryFilter({
            id: 't2',
            fieldId: 'cls_insight_list_cls_2',
            tableName: 'cls_insight_list',
            categoryLevel: 2,
            // 可乐 只在「饮料」下存在：条件只带 values[0]（食品）时会被重置成 乳制品
            values: ['可乐'],
            parentFieldId: 'group_cls2_insight_list_cls_1',
            parentScope: 'global',
        });

        const result = await updateCrossScopeCategoryCascadeAsync(
            {
                globalFilters: asFilters([globalL1]),
                tabFilters: { [TAB_UUID]: asFilters([tabL2]) },
            },
            globalL1,
            ['食品', '饮料'],
            projectUuid,
            dashboardContext,
            { activeTabUuid: TAB_UUID },
        );

        expect(api).toHaveBeenCalledTimes(1);
        const { and } = getRequestBody(0).filters;
        expect(and).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    target: expect.objectContaining({
                        fieldId: 'cls_insight_list_cls_1',
                        tableName: 'cls_insight_list',
                    }),
                    values: ['食品', '饮料'],
                }),
            ]),
        );
        expect(
            JSON.stringify(and).includes('group_cls2_insight_list_cls_1'),
        ).toBe(false);
        // 第二个选中值（饮料）下的 可乐 得以保留，没有被重置成第一个候选
        expect(result.tabFilters[TAB_UUID].dimensions[0].values).toEqual([
            '可乐',
        ]);
    });

    it('跨 Tab 继承多值后，接收方子级按全部继承值重新级联', async () => {
        mockSearchResults(['new3']);
        const inherited = categoryFilter({
            id: 'b2',
            fieldId: 'cls_2',
            categoryLevel: 2,
            values: ['new', 'new2'],
        });
        const tabFilters = {
            [TAB_UUID]: asFilters([
                inherited,
                categoryFilter({
                    id: 'b3',
                    fieldId: 'cls_3',
                    categoryLevel: 3,
                    values: ['old3'],
                    parentFieldId: 'cls_2',
                    parentScope: 'tab',
                    parentTabUuid: TAB_UUID,
                }),
            ]),
        };

        const cascaded = await updateCategoryCascadeForLocationsAsync(
            { globalFilters: asFilters([]), tabFilters },
            [
                {
                    location: { scope: 'tab', tabUuid: TAB_UUID },
                    rule: inherited,
                    newValues: ['new', 'new2'],
                },
            ],
            projectUuid,
            dashboardContext,
        );

        expect(api).toHaveBeenCalledTimes(1);
        expect(getSentValues(0, 'cls_2')).toEqual(['new', 'new2']);
        expect(cascaded.tabFilters[TAB_UUID].dimensions[1].values).toEqual([
            'new3',
        ]);
    });
});
