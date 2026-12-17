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
