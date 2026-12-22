import {
    CartesianSeriesType,
    ECHARTS_DEFAULT_COLORS,
    type Series,
} from '@lightdash/common';
import { describe, expect, test } from 'vitest';
import {
    getFallbackSeriesColors,
    getRenderedSeriesForColor,
    getSortedSeriesIdentifiersForColor,
} from './utils';

/**
 * 回归（品牌五力图）：看板上同一张柱线混合图，编辑页是「蓝线橙柱」，看板却是
 * 「橙线黄柱」，而且切换「集团」筛选后颜色会变。
 *
 * 成因：看板的 computedSeries 来自 mergeExistingAndExpectedSeries，里面保留了
 * 保存图表时那个集团值的系列（当前被筛掉，标记 isFilteredOut）。取默认色时按
 * 系列标识排序后的位次取调色板颜色，这些不渲染的历史系列占了前面的位置，
 * 真正渲染的系列整体后移两位（下标 1、3 → 橙、黄）。默认集团下它们不被筛掉，
 * 所以和编辑页一致；一切集团就偏色。
 */

const SALES = 'group_sales';
const SALES_YOY = 'group_sales_yoy';
const MONTH = 'group_month';
const GROUP = 'group';

/** 按「集团」透视的系列（看板当前筛选下会渲染的那条） */
const pivotSerie = (
    field: string,
    groupValue: string,
    extra: Partial<Series> = {},
): Series => ({
    type: CartesianSeriesType.LINE,
    yAxisIndex: 0,
    ...extra,
    encode: {
        xRef: { field: MONTH },
        yRef: { field, pivotValues: [{ field: GROUP, value: groupValue }] },
    },
});

/** 编辑页 / 默认集团下真正渲染的两条系列：销售额（折线）、销售额同比（柱） */
const renderedSeries = (groupValue: string): Series[] => [
    pivotSerie(SALES, groupValue, { type: CartesianSeriesType.LINE }),
    pivotSerie(SALES_YOY, groupValue, { type: CartesianSeriesType.BAR }),
];

describe('getFallbackSeriesColors — 被筛掉的历史系列不占调色板位置', () => {
    test('看板：保存时的集团系列（isFilteredOut）+ 当前集团系列 → 当前系列仍是第 0、1 色', () => {
        const computedSeries: Series[] = [
            // 保存图表时是「康师傅」，切换后这两条不再渲染
            ...renderedSeries('康师傅').map(
                (serie): Series => ({ ...serie, isFilteredOut: true }),
            ),
            // 当前筛选「白象」下真正渲染的系列
            ...renderedSeries('白象'),
        ];

        const colors = getFallbackSeriesColors({
            series: computedSeries,
            colorPalette: ECHARTS_DEFAULT_COLORS,
        });

        // 只给真正渲染的系列分配颜色
        expect(Object.keys(colors)).toHaveLength(2);
        expect(colors[`${SALES}|白象`]).toBe(ECHARTS_DEFAULT_COLORS[0]); // 蓝
        expect(colors[`${SALES_YOY}|白象`]).toBe(ECHARTS_DEFAULT_COLORS[1]); // 橙
    });

    test('与编辑页一致：编辑页只看得到渲染系列，两边同输入同输出', () => {
        const dashboardColors = getFallbackSeriesColors({
            series: [
                ...renderedSeries('康师傅').map(
                    (serie): Series => ({ ...serie, isFilteredOut: true }),
                ),
                ...renderedSeries('白象'),
            ],
            colorPalette: ECHARTS_DEFAULT_COLORS,
        });
        const editPageColors = getFallbackSeriesColors({
            series: renderedSeries('白象'),
            colorPalette: ECHARTS_DEFAULT_COLORS,
        });

        expect(dashboardColors).toEqual(editPageColors);
    });

    test('切换集团后颜色不变：每个指标只渲染一条系列时，位次由指标字段决定', () => {
        for (const groupValue of ['康师傅', '白象', '阿宽食品']) {
            const colors = getFallbackSeriesColors({
                series: renderedSeries(groupValue),
                colorPalette: ECHARTS_DEFAULT_COLORS,
            });
            expect(colors[`${SALES}|${groupValue}`]).toBe(
                ECHARTS_DEFAULT_COLORS[0],
            );
            expect(colors[`${SALES_YOY}|${groupValue}`]).toBe(
                ECHARTS_DEFAULT_COLORS[1],
            );
        }
    });

    test('对照：历史系列若未被标记 isFilteredOut，仍会占位（说明标记由合并逻辑负责）', () => {
        const colors = getFallbackSeriesColors({
            series: [...renderedSeries('康师傅'), ...renderedSeries('白象')],
            colorPalette: ECHARTS_DEFAULT_COLORS,
        });

        expect(Object.keys(colors)).toHaveLength(4);
    });
});

describe('getRenderedSeriesForColor / getSortedSeriesIdentifiersForColor', () => {
    test('过滤 isFilteredOut；全部被筛掉时为空；入参为空安全', () => {
        const visible = pivotSerie(SALES, '白象');
        const stale: Series = {
            ...pivotSerie(SALES, '康师傅'),
            isFilteredOut: true,
        };

        expect(getRenderedSeriesForColor([stale, visible])).toEqual([visible]);
        expect(getRenderedSeriesForColor([stale])).toEqual([]);
        expect(getRenderedSeriesForColor(undefined)).toEqual([]);
    });

    // 非透视系列的分组键带 `_n0` 后缀（pivot 值个数为 0），与 calculateSeriesLikeIdentifier 一致
    test('标识形如 `指标字段|pivot值`，非透视系列为 `指标字段_n0|指标字段`', () => {
        const simple: Series = {
            type: CartesianSeriesType.LINE,
            encode: { xRef: { field: MONTH }, yRef: { field: SALES } },
        };

        expect(
            getSortedSeriesIdentifiersForColor([
                simple,
                pivotSerie(SALES_YOY, '白象'),
            ]).sort(),
        ).toEqual([`${SALES}_n0|${SALES}`, `${SALES_YOY}|白象`].sort());
    });
});
