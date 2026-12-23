import { act, configure, render, screen } from '@testing-library/react';
import { memo, useSyncExternalStore, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 面板节点用 data-tab-uuid 标识，直接映射成 testid 查询
configure({ testIdAttribute: 'data-tab-uuid' });

const ctx = vi.hoisted(() => ({
    activeTabUuid: 'tab-a' as string | undefined,
    listeners: new Set<() => void>(),
}));

// 用 useSyncExternalStore 模拟 use-context-selector 的订阅语义：
// 只有 selector 选中值变化的消费者才重渲染（与 provider 的广播行为一致）
vi.mock('../../providers/Dashboard/useDashboardContext', () => {
    const useMockDashboardContext = (
        selector: (c: { activeTab?: { uuid?: string } }) => unknown,
    ) =>
        useSyncExternalStore(
            (onStoreChange) => {
                ctx.listeners.add(onStoreChange);
                return () => ctx.listeners.delete(onStoreChange);
            },
            () =>
                selector({
                    activeTab:
                        ctx.activeTabUuid === undefined
                            ? undefined
                            : { uuid: ctx.activeTabUuid },
                }),
        );
    return { default: useMockDashboardContext };
});

// 测试只关心 TabPanelShell 本身，index.tsx 其余重依赖打成空实现
vi.mock('./GridTile', () => ({ default: () => null }));
vi.mock('../DashboardFilter', () => ({ default: () => null }));
vi.mock('../../providers/Tracking/TrackingProvider', () => ({
    TrackSection: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('../../features/errorBoundary/ErrorBoundary', () => ({
    default: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('../../hooks/useServerOrClientFeatureFlag', () => ({
    useServerFeatureFlag: () => ({ data: undefined }),
}));
vi.mock('../../hooks/dashboard/useDashboardStorage', () => ({
    default: () => ({ setDashboardActiveTabUuid: () => undefined }),
}));
vi.mock('../../hooks/dashboard/useVisibleDashboardFilters', () => ({
    default: () => ({ hasVisibleContent: false }),
}));
vi.mock('../common/StickyStack/useStickyLayer', () => ({
    default: () => ({ ref: null, style: {} }),
}));

import { TabPanelShell } from './index';

describe('TabPanelShell', () => {
    beforeEach(() => {
        ctx.activeTabUuid = 'tab-a';
        ctx.listeners.clear();
    });

    it('激活的 tab 面板输出 position: relative', () => {
        render(
            <TabPanelShell tabUuid="tab-a">
                <div>grid</div>
            </TabPanelShell>,
        );
        expect(screen.getByTestId('tab-a')).toHaveStyle({
            position: 'relative',
        });
    });

    it('非激活 tab 面板输出完整隐藏样式', () => {
        render(
            <TabPanelShell tabUuid="tab-b">
                <div>grid</div>
            </TabPanelShell>,
        );
        const panel = screen.getByTestId('tab-b');
        expect(panel).toHaveStyle({
            position: 'absolute',
            width: '100%',
            pointerEvents: 'none',
        });
        const style = panel.style;
        // jsdom 对部分新 CSS 属性不落盘，能取到值时才断言
        if (style.getPropertyValue('content-visibility') !== '') {
            expect(style.getPropertyValue('content-visibility')).toBe(
                'hidden',
            );
            expect(style.getPropertyValue('contain-intrinsic-size')).toBe(
                'auto 1px auto 1px',
            );
        }
    });

    it('切换 tab 只重渲染薄壳自身，children 引用未变时子树不重渲染', () => {
        let childRenders = 0;
        const MemoChild = memo(({ n: _n }: { n: number }) => {
            childRenders += 1;
            return <div>child</div>;
        });
        const child = <MemoChild n={1} />;
        const { rerender } = render(
            <TabPanelShell tabUuid="tab-a">{child}</TabPanelShell>,
        );
        expect(screen.getByTestId('tab-a')).toHaveStyle({
            position: 'relative',
        });
        expect(childRenders).toBe(1);

        // 模拟 provider 广播 activeTab 变化（不改 TabPanelShell 的 props）
        act(() => {
            ctx.activeTabUuid = 'tab-b';
            ctx.listeners.forEach((listener) => listener());
        });

        expect(screen.getByTestId('tab-a')).toHaveStyle({
            position: 'absolute',
        });
        // children 元素引用未变：React 直接跳过子树，图表组件不重渲染
        expect(childRenders).toBe(1);

        // 对照组：children 引用变化时子组件确实会重渲染
        rerender(
            <TabPanelShell tabUuid="tab-a">
                <MemoChild n={2} />
            </TabPanelShell>,
        );
        expect(childRenders).toBe(2);
    });
});
