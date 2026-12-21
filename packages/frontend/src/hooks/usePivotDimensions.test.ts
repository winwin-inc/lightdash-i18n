import { describe, expect, it } from 'vitest';
import {
    getValidPivotDimensions,
    resolvePivotDimensionsPropagation,
} from './usePivotDimensions';

/**
 * 回归：编辑页首帧把已保存的 pivotConfig 清空并落库。
 *
 * 旧逻辑把 usePivotDimensions 的输出直接推给 onPivotDimensionsChange，而该 hook
 * 的入参在首帧（lastValidResultsData 尚未写入）为 undefined，validPivotDimensions
 * 随之为 undefined；此时 resultsMatchEditingQuery 已为 true，于是推出 undefined →
 * SET_PIVOT_FIELDS([]) → pivotConfig = undefined。
 */
const GROUP = 'group';
const MONTH = 'group_month';

const resultsQuery = { dimensions: [MONTH, GROUP] };

describe('getValidPivotDimensions', () => {
    it('保留仍是查询维度的透视维度', () => {
        expect(getValidPivotDimensions([GROUP], resultsQuery)).toEqual([GROUP]);
    });

    it('丢掉不再是查询维度的透视维度', () => {
        expect(
            getValidPivotDimensions(['other_dim'], resultsQuery),
        ).toBeUndefined();
    });

    it('部分匹配时只保留仍是查询维度的那部分', () => {
        expect(
            getValidPivotDimensions([GROUP, 'other_dim'], resultsQuery),
        ).toEqual([GROUP]);
    });

    it('没有配置透视维度（空数组 / undefined）时为 undefined', () => {
        expect(getValidPivotDimensions([], resultsQuery)).toBeUndefined();
        expect(
            getValidPivotDimensions(undefined, resultsQuery),
        ).toBeUndefined();
    });

    it('没有可校验的查询时为 undefined', () => {
        expect(getValidPivotDimensions([GROUP], undefined)).toBeUndefined();
    });
});

describe('resolvePivotDimensionsPropagation', () => {
    it('结果不属于当前编辑查询：不碰 pivotConfig', () => {
        expect(
            resolvePivotDimensionsPropagation({
                resultsMatchEditingQuery: false,
                resultsMetricQuery: resultsQuery,
                pivotDimensions: [GROUP],
            }),
        ).toEqual({ shouldPropagate: false, validPivotDimensions: undefined });
    });

    it('首帧（无上一份结果可校验）：按结果自带的 metricQuery 校验后推送，而不是推 undefined', () => {
        expect(
            resolvePivotDimensionsPropagation({
                resultsMatchEditingQuery: true,
                resultsMetricQuery: resultsQuery,
                pivotDimensions: [GROUP],
            }),
        ).toEqual({ shouldPropagate: true, validPivotDimensions: [GROUP] });
    });

    it('透视维度已从编辑查询移除：推送 undefined（合法的清空）', () => {
        expect(
            resolvePivotDimensionsPropagation({
                resultsMatchEditingQuery: true,
                resultsMetricQuery: { dimensions: [MONTH] },
                pivotDimensions: [GROUP],
            }),
        ).toEqual({ shouldPropagate: true, validPivotDimensions: undefined });
    });

    it('从未配置透视维度：仍推送（undefined），与「被移除」同一合法清空路径', () => {
        expect(
            resolvePivotDimensionsPropagation({
                resultsMatchEditingQuery: true,
                resultsMetricQuery: resultsQuery,
                pivotDimensions: undefined,
            }),
        ).toEqual({ shouldPropagate: true, validPivotDimensions: undefined });
    });

    it('结果还没就绪：不碰 pivotConfig', () => {
        expect(
            resolvePivotDimensionsPropagation({
                resultsMatchEditingQuery: true,
                resultsMetricQuery: undefined,
                pivotDimensions: [GROUP],
            }),
        ).toEqual({ shouldPropagate: false, validPivotDimensions: undefined });
    });
});
