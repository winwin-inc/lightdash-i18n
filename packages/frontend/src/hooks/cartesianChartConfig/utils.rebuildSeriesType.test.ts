import {
    CartesianSeriesType,
    getSeriesId,
    type ResultRow,
    type Series,
} from '@lightdash/common';
import { describe, expect, it } from 'vitest';
import type { InfiniteQueryResults } from '../useQueryResults';
import { getExpectedSeriesMap, mergeExistingAndExpectedSeries } from './utils';

/**
 * 回归：柱线混合图编辑页正常、看板全变折线。
 *
 * 成因：保存时 series 未按「分组」展开（无 pivotValues），看板上 expected 系列
 * 带 pivotValues，id 对不上 → merge 走重建分支。重建分支此前只携带
 * hideMetricName/label/smooth/...，不携带 type，导致系列整体回落到
 * series[0] 的类型。
 */

const MONTH = 'group_month';
const SALES = 'group_sales';
const SALES_YOY = 'group_sales_yoy';
const GROUP = 'group';
const PIVOT_KANG = [{ field: GROUP, value: '康师傅' }];

const row = (month: string, sales: number, yoy: number): ResultRow => ({
    [MONTH]: { value: { raw: month, formatted: month } },
    [GROUP]: { value: { raw: '康师傅', formatted: '康师傅' } },
    [SALES]: { value: { raw: sales, formatted: `${sales}` } },
    [SALES_YOY]: { value: { raw: yoy, formatted: `${yoy}` } },
});

const dashboardResults = {
    rows: [row('2024-12', 100, -0.13), row('2025-01', 120, -0.05)],
} as unknown as InfiniteQueryResults;

const baseSeries = (field: string, extra: Partial<Series>): Series => ({
    type: CartesianSeriesType.LINE,
    areaStyle: undefined,
    stack: undefined,
    yAxisIndex: 0,
    ...extra,
    encode: { xRef: { field: MONTH }, yRef: { field } },
});

/** 编辑页保存下来的 series：销售额=折线，同比=柱子 + 值标签，均未展开分组 */
const savedMixedSeries: Series[] = [
    baseSeries(SALES, {}),
    baseSeries(SALES_YOY, {
        type: CartesianSeriesType.BAR,
        label: { show: true, position: 'top' },
    }),
];

/** 与 useCartesianChartConfig.useEffect 一致的调用方式 */
const rebuildForDashboard = (existingSeries: Series[]) => {
    const defaultCartesianType =
        existingSeries?.[0]?.type || CartesianSeriesType.BAR;
    const defaultAreaStyle =
        defaultCartesianType === CartesianSeriesType.LINE
            ? existingSeries?.[0]?.areaStyle
            : undefined;

    const expectedSeriesMap = getExpectedSeriesMap({
        defaultCartesianType,
        defaultAreaStyle,
        isStacked: false,
        resultsData: dashboardResults,
        pivotKeys: [GROUP],
        xField: MONTH,
        yFields: [SALES, SALES_YOY],
        availableDimensions: [MONTH, GROUP],
        itemsMap: undefined,
    });

    return mergeExistingAndExpectedSeries({
        expectedSeriesMap,
        existingSeries,
    });
};

const visibleSeriesOf = (merged: Series[], field: string): Series[] =>
    merged.filter((s) => !s.isFilteredOut && s.encode.yRef.field === field);

const rebuildWith = (
    existingSeries: Series[],
    resultsData: InfiniteQueryResults,
    /** `false` = 非透视（模拟看板首帧 pivotKeys 未就绪） */
    pivotKeys: string[] | false = [GROUP],
) => {
    const defaultCartesianType =
        existingSeries?.[0]?.type || CartesianSeriesType.BAR;
    const defaultAreaStyle =
        defaultCartesianType === CartesianSeriesType.LINE
            ? existingSeries?.[0]?.areaStyle
            : undefined;

    const expectedSeriesMap = getExpectedSeriesMap({
        defaultCartesianType,
        defaultAreaStyle,
        isStacked: false,
        resultsData,
        pivotKeys: pivotKeys || undefined,
        xField: MONTH,
        yFields: [SALES, SALES_YOY],
        availableDimensions: [MONTH, GROUP],
        itemsMap: undefined,
    });

    return mergeExistingAndExpectedSeries({
        expectedSeriesMap,
        existingSeries,
    });
};

describe('mergeExistingAndExpectedSeries — 重建时携带组级图表类型', () => {
    it('存量未展开分组 + 看板按分组重建：同比保持 BAR，值标签仍在', () => {
        const merged = rebuildForDashboard(savedMixedSeries);

        // 存量两条简单系列被判定为「被筛选掉」，不再渲染
        expect(merged.filter((s) => s.isFilteredOut)).toHaveLength(2);

        const sales = visibleSeriesOf(merged, SALES);
        const yoy = visibleSeriesOf(merged, SALES_YOY);
        expect(sales).toHaveLength(1);
        expect(yoy).toHaveLength(1);

        // 重建出来的是带 pivotValues 的系列
        expect(getSeriesId(yoy[0])).toBe(
            `${MONTH}|${SALES_YOY}.${GROUP}.康师傅`,
        );

        // ★ 修复点：类型按 field 携带，不再回落到 series[0] 的 LINE
        expect(sales[0].type).toBe(CartesianSeriesType.LINE);
        expect(yoy[0].type).toBe(CartesianSeriesType.BAR);
        // 用户配置的值标签照旧携带（修复前也携带，不能退化）
        expect(yoy[0].label).toEqual({ show: true, position: 'top' });
    });

    it('存量顺序为 [BAR, LINE]：折线系列不会被打成 series[0] 的 BAR', () => {
        const saved: Series[] = [
            baseSeries(SALES_YOY, { type: CartesianSeriesType.BAR }),
            baseSeries(SALES, {}),
        ];

        const merged = rebuildForDashboard(saved);

        expect(visibleSeriesOf(merged, SALES_YOY)[0].type).toBe(
            CartesianSeriesType.BAR,
        );
        expect(visibleSeriesOf(merged, SALES)[0].type).toBe(
            CartesianSeriesType.LINE,
        );
    });

    it('areaStyle 与 type 成对覆盖：面积图保面积，普通折线不会继承面积', () => {
        const saved: Series[] = [
            baseSeries(SALES, { areaStyle: {} }),
            baseSeries(SALES_YOY, { type: CartesianSeriesType.BAR }),
        ];

        const merged = rebuildForDashboard(saved);

        expect(visibleSeriesOf(merged, SALES)[0].areaStyle).toEqual({});
        // 修复前这里会继承 series[0] 的 areaStyle（{}）
        expect(visibleSeriesOf(merged, SALES_YOY)[0].areaStyle).toBeUndefined();
    });

    it('yAxisIndex 按 field 携带：双轴配置在看板重建后保留', () => {
        const saved: Series[] = [
            baseSeries(SALES, {}),
            baseSeries(SALES_YOY, {
                type: CartesianSeriesType.BAR,
                yAxisIndex: 1,
            }),
        ];

        const merged = rebuildForDashboard(saved);

        expect(visibleSeriesOf(merged, SALES)[0].yAxisIndex).toBe(0);
        expect(visibleSeriesOf(merged, SALES_YOY)[0].yAxisIndex).toBe(1);
    });

    it('同 field 存量系列全部不存在：类型保持 expected 默认，不凭空继承', () => {
        // 存量只有销售额；同比是新加的指标，没有可携带的来源
        const merged = rebuildForDashboard([baseSeries(SALES, {})]);

        const yoy = visibleSeriesOf(merged, SALES_YOY);
        expect(yoy).toHaveLength(1);
        expect(yoy[0].type).toBe(CartesianSeriesType.LINE); // = series[0] 默认
        expect(yoy[0].yAxisIndex).toBe(0);
    });

    it('对照组：存量已带相同 pivotValues → id 命中，不走重建', () => {
        const savedPivoted: Series[] = savedMixedSeries.map((s) => ({
            ...s,
            encode: {
                ...s.encode,
                yRef: { ...s.encode.yRef, pivotValues: PIVOT_KANG },
            },
        }));

        const merged = rebuildForDashboard(savedPivoted);

        expect(merged.filter((s) => s.isFilteredOut)).toHaveLength(0);
        expect(visibleSeriesOf(merged, SALES_YOY)[0].type).toBe(
            CartesianSeriesType.BAR,
        );
    });
});

/**
 * 回归：编辑页把柱线混合图的两个系列改名（销售额 / 销售额同比），保存后看板图例
 * 却显示默认的「[康师傅] 指标名」。
 *
 * 成因与上面同源：存量是未展开分组的简单系列，改名落在它身上；看板重建时
 * 改名此前只在基准线哨兵场景携带。简单系列的改名是针对整个指标的意图，
 * 看板把它展开成唯一一条分组系列时必须带走；展开出多条时不带（同名会让
 * ECharts 图例合并成一个开关）。
 */
describe('mergeExistingAndExpectedSeries — 重建时携带简单系列改名', () => {
    const groupValue = (value: string) => ({
        value: { raw: value, formatted: value },
    });

    /** 看板未筛选 / 筛选放开后出现两个分组值的结果 */
    const twoGroupsResults = {
        rows: [
            row('2024-12', 100, -0.13),
            { ...row('2024-12', 80, -0.2), [GROUP]: groupValue('统一') },
            row('2025-01', 120, -0.05),
        ],
    } as unknown as InfiniteQueryResults;

    /** 结果里只剩「统一」：康师傅那条被筛掉 */
    const onlyTongyiResults = {
        rows: [
            {
                ...row('2024-12', 100, -0.13),
                [GROUP]: groupValue('统一'),
            },
        ],
    } as unknown as InfiniteQueryResults;

    /** 编辑页改过名的简单系列（未展开分组） */
    const savedRenamedMixedSeries: Series[] = [
        baseSeries(SALES, { name: '销售额' }),
        baseSeries(SALES_YOY, {
            type: CartesianSeriesType.BAR,
            name: '销售额同比',
        }),
    ];

    it('简单系列带改名 + 看板筛剩一个分组值重建：改名随系列携带', () => {
        const merged = rebuildWith(savedRenamedMixedSeries, dashboardResults);

        const sales = visibleSeriesOf(merged, SALES);
        const yoy = visibleSeriesOf(merged, SALES_YOY);
        expect(getSeriesId(sales[0])).toBe(`${MONTH}|${SALES}.${GROUP}.康师傅`);
        // ★ 修复点：改名不再只在基准线场景携带
        expect(sales[0].name).toBe('销售额');
        expect(yoy[0].name).toBe('销售额同比');
    });

    it('简单系列带改名 + 看板展开出多个分组值：不携带改名', () => {
        const merged = rebuildWith(savedRenamedMixedSeries, twoGroupsResults);

        const sales = visibleSeriesOf(merged, SALES);
        expect(sales).toHaveLength(2);
        sales.forEach((serie) => expect(serie.name).toBeUndefined());
    });

    it('逐值 pivot 存量 → 新分组值：即使只展开一条也不继承改名（既有规则不退化）', () => {
        const savedPivotedRenamed: Series[] = [
            baseSeries(SALES_YOY, {
                type: CartesianSeriesType.BAR,
                name: '康师傅同比',
            }),
        ].map((s) => ({
            ...s,
            encode: {
                ...s.encode,
                yRef: { ...s.encode.yRef, pivotValues: PIVOT_KANG },
            },
        }));

        const merged = rebuildWith(savedPivotedRenamed, onlyTongyiResults);

        const rebuilt = merged.find(
            (s) => !s.isFilteredOut && s.encode.yRef.field === SALES_YOY,
        );
        expect(getSeriesId(rebuilt!)).toBe(
            `${MONTH}|${SALES_YOY}.${GROUP}.统一`,
        );
        expect(rebuilt?.name).toBeUndefined();
    });

    it('展开条数按 field 隔离：同比只展开一条带改名，销售额展开两条不带', () => {
        // 「统一」那一行没有同比列：只为销售额展开出第二条系列
        const tongyiSalesOnly = Object.fromEntries(
            Object.entries(row('2024-12', 80, 0)).filter(
                ([key]) => key !== SALES_YOY,
            ),
        ) as ResultRow;
        const mixedResults = {
            rows: [
                row('2024-12', 100, -0.13),
                { ...tongyiSalesOnly, [GROUP]: groupValue('统一') },
            ],
        } as unknown as InfiniteQueryResults;

        const merged = rebuildWith(savedRenamedMixedSeries, mixedResults);

        const sales = visibleSeriesOf(merged, SALES);
        const yoy = visibleSeriesOf(merged, SALES_YOY);
        expect(sales).toHaveLength(2);
        expect(yoy).toHaveLength(1);
        sales.forEach((serie) => expect(serie.name).toBeUndefined());
        expect(yoy[0].name).toBe('销售额同比');
    });

    it('同 field 存量全部隐藏时：改名仍从隐藏的简单系列携带（与 type/label 同规则）', () => {
        const savedHiddenRenamed: Series[] = savedRenamedMixedSeries.map(
            (s) => ({ ...s, hidden: true }),
        );

        const merged = rebuildWith(savedHiddenRenamed, dashboardResults);

        // hidden 本身不随重建携带（既有行为），重建出的系列可见
        const sales = visibleSeriesOf(merged, SALES);
        expect(sales[0].name).toBe('销售额');
        expect(sales[0].hidden).toBeUndefined();
    });
});

/**
 * 回归：看板上带改名的 pivot 系列每次加载都丢改名（刷新无效）。
 *
 * 看板 tile 在结果就绪后才挂载 VisualizationProvider，校验透视维度用的
 * lastValidResultsData 晚一帧才写入：首帧 pivotKeys 为 undefined，重建 effect
 * 以非透视形态跑一次，保存的 pivot 系列 id 对不上被整体丢弃，重建成无改名的
 * 简单系列；下一帧 pivotKeys 就绪再重建回 pivot 系列，改名已经没了。
 * 两步都必须 1:1 携带改名，来回重建才无损。
 */
describe('mergeExistingAndExpectedSeries — pivot ↔ 简单来回重建不丢改名', () => {
    const withPivot = (
        field: string,
        value: string,
        extra: Partial<Series>,
    ): Series => ({
        ...baseSeries(field, extra),
        encode: {
            ...baseSeries(field, extra).encode,
            yRef: { field, pivotValues: [{ field: GROUP, value }] },
        },
    });

    it('首帧 pivotKeys 未就绪：pivot → 简单 → pivot，改名全程保留', () => {
        const savedPivotRenamed: Series[] = [
            withPivot(SALES, '康师傅', { name: '销售额' }),
            withPivot(SALES_YOY, '康师傅', {
                type: CartesianSeriesType.BAR,
                name: '销售额同比',
            }),
        ];

        // 第一帧：pivotKeys 尚未就绪，expected 是简单系列
        const asSimple = rebuildWith(
            savedPivotRenamed,
            dashboardResults,
            false,
        );
        const simpleSales = visibleSeriesOf(asSimple, SALES)[0];
        expect(simpleSales.encode.yRef.pivotValues).toBeUndefined();
        expect(simpleSales.name).toBe('销售额');
        expect(visibleSeriesOf(asSimple, SALES_YOY)[0].name).toBe('销售额同比');

        // 第二帧：pivotKeys 就绪，从上一步的简单系列重建回 pivot 系列
        const backToPivot = rebuildWith(
            asSimple.filter((s) => !s.isFilteredOut),
            dashboardResults,
        );
        expect(getSeriesId(visibleSeriesOf(backToPivot, SALES)[0])).toBe(
            `${MONTH}|${SALES}.${GROUP}.康师傅`,
        );
        expect(visibleSeriesOf(backToPivot, SALES)[0].name).toBe('销售额');
        expect(visibleSeriesOf(backToPivot, SALES_YOY)[0].name).toBe(
            '销售额同比',
        );
    });

    it('同 field 存量有多条分组系列（改名各不同）：简单系列不带改名，无法 1:1 映射', () => {
        const savedTwoValues: Series[] = [
            withPivot(SALES, '康师傅', { name: '康师傅销售额' }),
            withPivot(SALES, '统一', { name: '统一销售额' }),
        ];

        const asSimple = rebuildWith(savedTwoValues, dashboardResults, false);

        const sales = visibleSeriesOf(asSimple, SALES);
        expect(sales).toHaveLength(1);
        expect(sales[0].name).toBeUndefined();
        // 类型照旧携带（既有行为不退化）
        expect(sales[0].type).toBe(CartesianSeriesType.LINE);
    });
});
