/**
 * UmamiProvider 渲染级测试（jsdom + MemoryRouter）。
 *
 * 覆盖 page_view 幂等键从 location.key 改为语义页标识（toPageEvent 折叠）后的行为：
 * - replace 到同 URL / 仅 search 变化 / 同看板 view↔edit → 不重发
 * - 真正换页 → 重发
 * - 门控（config / user settle）先于幂等判断：未 settle 时 0 次且不会"标记成已发"，settle 后恰好 1 次
 * - 每次 send 的 batch 恰好 page_view + $AppViewScreen 两条同包
 *
 * 只替换 transport.send；encodeBatchBody / encodeBody 保留真实实现并加 spy，
 * 这样断言走的是真实编码后的报文。本目录不得 import TrackingProvider / rudder-sdk
 * （jsdom 缺 localStorage 会在 import 阶段崩）。
 */
import type {
    HealthState,
    LightdashUserWithAbilityRules,
} from '@lightdash/common';
import { act, render } from '@testing-library/react';
import { type FC } from 'react';
import {
    type NavigateFunction,
    MemoryRouter,
    useNavigate,
} from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UmamiProvider from './UmamiProvider';
import type * as TransportModule from './transport';
import {
    encodeBatchBody,
    encodeBody,
    send,
    type UmamiSendConfig,
} from './transport';

vi.mock('./transport', async (importOriginal) => {
    const actual = await importOriginal<typeof TransportModule>();
    // 工厂被提升到文件顶部，不能用在 es2017 target 下会编译成 __spreadValues 的对象展开
    return Object.assign({}, actual, {
        send: vi.fn(),
        encodeBatchBody: vi.fn(actual.encodeBatchBody),
        encodeBody: vi.fn(actual.encodeBody),
    });
});

const { mockUseApp } = vi.hoisted(() => ({ mockUseApp: vi.fn() }));

vi.mock('../../App/useApp', () => ({
    default: mockUseApp,
}));

// ---------- mock 状态 ----------

type QueryState<T> = {
    data: T | undefined;
    isSuccess: boolean;
    isError: boolean;
};

type AppState = {
    health: QueryState<HealthState>;
    user: QueryState<LightdashUserWithAbilityRules>;
};

const UMAMI_CONFIG: UmamiSendConfig = {
    endpoint: 'https://collect.example.com/api/gp',
    project: 'lightdash-internal',
    token: 'tok=en&x',
};

const USER_UUID = '11111111-1111-4111-8111-111111111111';

// 只填 provider 会读的字段；其余 HealthState 字段与本测试无关
const makeHealthData = (): HealthState =>
    ({
        version: '0.1.0-test',
        mode: 'production',
        isAuthenticated: true,
        umami: {
            enabled: true,
            endpoint: UMAMI_CONFIG.endpoint,
            project: UMAMI_CONFIG.project,
            token: UMAMI_CONFIG.token,
            environment: 'prod',
        },
    }) as unknown as HealthState;

const makeUserData = (): LightdashUserWithAbilityRules =>
    ({
        userUuid: USER_UUID,
        email: 'demo@lightdash.com',
        firstName: 'Demo',
        lastName: 'User',
        organizationUuid: 'org-uuid-1',
        organizationName: 'Demo Org',
        role: 'admin',
        isTrialAccount: false,
        createdAt: '2024-01-01T00:00:00.000Z',
    }) as unknown as LightdashUserWithAbilityRules;

const settledState = (overrides: Partial<AppState> = {}): AppState => ({
    health: { data: makeHealthData(), isSuccess: true, isError: false },
    user: { data: makeUserData(), isSuccess: true, isError: false },
    ...overrides,
});

const pendingUserState = (): AppState =>
    settledState({
        user: { data: undefined, isSuccess: false, isError: false },
    });

const healthPendingState = (): AppState =>
    settledState({
        health: { data: undefined, isSuccess: false, isError: false },
    });

// ---------- 渲染与导航 ----------

const PROJECT_ID = 'p';
const DASHBOARD_ID = 'd';
const DASHBOARD_VIEW = `/projects/${PROJECT_ID}/dashboards/${DASHBOARD_ID}/view`;
const DASHBOARD_EDIT = `/projects/${PROJECT_ID}/dashboards/${DASHBOARD_ID}/edit`;
const DASHBOARD_PATH = `/projects/${PROJECT_ID}/dashboards/${DASHBOARD_ID}`;
const HOME_PATH = `/projects/${PROJECT_ID}/home`;

// 测试子组件里拿 router 的 navigate（与组件内 useNavigate 同一实现）
let navigate: NavigateFunction | undefined;

const NavigateProbe: FC = () => {
    navigate = useNavigate();
    return null;
};

const renderAt = (path: string, state: AppState) => {
    const tree = (nextState: AppState) => {
        mockUseApp.mockReturnValue(nextState);
        return (
            <MemoryRouter initialEntries={[path]}>
                <NavigateProbe />
                <UmamiProvider>
                    <div>content</div>
                </UmamiProvider>
            </MemoryRouter>
        );
    };
    const view = render(tree(state));
    return {
        ...view,
        rerenderWith: (nextState: AppState) => view.rerender(tree(nextState)),
    };
};

const navigateTo = (to: string, options: { replace?: boolean } = {}) => {
    const nav = navigate;
    if (nav === undefined) {
        throw new Error('NavigateProbe 未渲染');
    }
    act(() => {
        void nav(to, options);
    });
};

// ---------- 报文解码 ----------

type UmamiEvent = {
    event: string;
    properties: Record<string, string>;
};

const decodeBase64Utf8 = (base64: string): string => {
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
};

/** `data_list=<base64(json)>&gzip=0` → 事件数组（走真实编码，断言不靠 mock 实现） */
const decodeBatchBody = (body: string): UmamiEvent[] => {
    expect(body).toMatch(/^data_list=.+&gzip=0$/);
    const encoded = body.slice('data_list='.length, -'&gzip=0'.length);
    return JSON.parse(decodeBase64Utf8(decodeURIComponent(encoded))) as UmamiEvent[];
};

/** 只统计 page_view 包（data_list=…）；profile_set 走 data=… 另算 */
const batchSends = (): UmamiEvent[][] =>
    vi.mocked(send).mock.calls
        .map(([, body]) => body)
        .filter((body) => body.startsWith('data_list='))
        .map(decodeBatchBody);

/** 每包恰好 page_view + $AppViewScreen 两条，且 encodeBatchBody 的入参同样 2 条 */
const expectBatchShape = (batches: UmamiEvent[][]): void => {
    const expectedEvents = ['page_view', '$AppViewScreen'];
    batches.forEach((events) => {
        expect(events).toHaveLength(2);
        expect(events.map((event) => event.event)).toEqual(expectedEvents);
    });
    vi.mocked(encodeBatchBody).mock.calls.forEach(([payloads]) => {
        expect(payloads).toHaveLength(2);
        expect(
            (payloads as UmamiEvent[]).map((event) => event.event),
        ).toEqual(expectedEvents);
    });
};

describe('UmamiProvider page_view 幂等（语义页标识，不再用 location.key）', () => {
    beforeEach(() => {
        vi.mocked(send).mockClear();
        vi.mocked(encodeBatchBody).mockClear();
        vi.mocked(encodeBody).mockClear();
        mockUseApp.mockReset();
        navigate = undefined;
    });

    it('replace 到同 pathname 不重发（仍 1 次）', () => {
        renderAt(DASHBOARD_VIEW, settledState());
        expect(batchSends()).toHaveLength(1);

        navigateTo(DASHBOARD_VIEW, { replace: true });
        navigateTo(DASHBOARD_VIEW, { replace: true });

        const batches = batchSends();
        expect(batches).toHaveLength(1);
        expectBatchShape(batches);
    });

    it('仅 search 变化不重发（仍 1 次）', () => {
        renderAt(DASHBOARD_VIEW, settledState());
        expect(batchSends()).toHaveLength(1);

        // 看板 dateZoom / filters 同步会把 search replace 来 replace 去
        navigateTo(`${DASHBOARD_VIEW}?dateZoom=week`, { replace: true });
        navigateTo(`${DASHBOARD_VIEW}?dateZoom=month`, { replace: true });
        navigateTo(DASHBOARD_VIEW, { replace: true });

        const batches = batchSends();
        expect(batches).toHaveLength(1);
        expectBatchShape(batches);
    });

    it('同看板 view → edit（pageKey 折叠后相同）不重发（仍 1 次）', () => {
        renderAt(DASHBOARD_VIEW, settledState());
        expect(batchSends()).toHaveLength(1);

        navigateTo(DASHBOARD_EDIT);

        const batches = batchSends();
        expect(batches).toHaveLength(1);
        expectBatchShape(batches);
    });

    it('真正换页重发（2 次），且第二条带新页属性', () => {
        renderAt(HOME_PATH, settledState());
        expect(batchSends()).toHaveLength(1);

        navigateTo(DASHBOARD_PATH);

        const batches = batchSends();
        expect(batches).toHaveLength(2);
        expectBatchShape(batches);
        const [secondPageView] = batches[1];
        expect(secondPageView.properties.page).toBe('dashboard');
        expect(secondPageView.properties.dashboard_id).toBe(DASHBOARD_ID);
        expect(secondPageView.properties.project_id).toBe(PROJECT_ID);
        // $url 必须是绝对 URL（origin + 模板路径），适配层据此取 hostname；相对路径会落成 localhost
        expect(secondPageView.properties.$url).toBe(
            `${window.location.origin}${secondPageView.properties.route}`,
        );
        expect(batches[1][1].properties.$url).toBe(
            secondPageView.properties.$url,
        );
        expect(batches[0][0].properties.page).toBe('project_home');
    });

    it('user 未 settle 时 0 次；settle 后恰好 1 次且 page_view 带 user_uuid', () => {
        const { rerenderWith } = renderAt(DASHBOARD_VIEW, pendingUserState());
        expect(batchSends()).toHaveLength(0);
        expect(vi.mocked(send)).not.toHaveBeenCalled();

        rerenderWith(settledState());

        const batches = batchSends();
        expect(batches).toHaveLength(1);
        expectBatchShape(batches);
        const [pageView] = batches[0];
        expect(pageView.properties.user_uuid).toBe(USER_UUID);
        expect(pageView.properties.user_email).toBe('demo@lightdash.com');
        expect(pageView.properties.org_id).toBe('org-uuid-1');

        // profile_set 走 encodeBody 单独一包（data=…），不混进 batch
        expect(vi.mocked(encodeBody)).toHaveBeenCalledTimes(1);
        const profileBodies = vi
            .mocked(send)
            .mock.calls.map(([, body]) => body)
            .filter((body) => body.startsWith('data='));
        expect(profileBodies).toHaveLength(1);
    });

    it('health 未就绪时 0 次；就绪后恰好 1 次（门控先于幂等判断，不会漏发）', () => {
        const { rerenderWith } = renderAt(DASHBOARD_VIEW, healthPendingState());
        expect(batchSends()).toHaveLength(0);
        expect(vi.mocked(send)).not.toHaveBeenCalled();

        rerenderWith(settledState());

        const batches = batchSends();
        expect(batches).toHaveLength(1);
        expectBatchShape(batches);
        expect(batches[0][0].properties.page).toBe('dashboard');
    });
});
