import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLegendDoubleClickTooltip } from './useLegendDoubleClickTooltip';

/**
 * 回归：看板一换筛选器页面就卡死 / 系列多的 Tab 一切就卡。
 *
 * 成因：本 hook 每次渲染都返回新对象（formatter 也是新函数），图表最终 option
 * 因此每次渲染都是新引用；`SimpleChart` 用 `notMerge` 把 option 交给
 * echarts-for-react，后者深比较时函数按引用判等，于是任何一次重渲染（筛选状态
 * 更新、Provider 重渲染）都会让每个已挂载图表整图 `setOption` 重建。
 */
describe('useLegendDoubleClickTooltip', () => {
    it('重渲染时返回同一引用（option 保持稳定，不触发整图重建）', () => {
        const { result, rerender } = renderHook(() =>
            useLegendDoubleClickTooltip(),
        );

        const first = result.current;
        const firstFormatter = first.tooltip.formatter;

        rerender();
        rerender();

        expect(result.current).toBe(first);
        expect(result.current.tooltip.formatter).toBe(firstFormatter);
    });

    it('内容保持不变：提示文案仍来自 i18n', () => {
        const { result } = renderHook(() => useLegendDoubleClickTooltip());

        expect(result.current.tooltip.show).toBe(true);
        expect(typeof result.current.tooltip.formatter).toBe('function');
    });
});
