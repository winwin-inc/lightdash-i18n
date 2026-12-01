/**
 * Umami 埋点 Provider（docs/ops/umami-analytics.md §5.2）。
 *
 * - 读 health.umami（enabled/endpoint/project/token），未启用或配置不齐 →
 *   零网络，直接渲染 children
 * - 一次导航只发 1 个请求：data_list 装 page_view + $AppViewScreen 两条
 * - 首屏等 user resolve 后再发，避免匿名 distinct_id 产生双份 UV
 * - 幂等：语义页标识相同不重发（replace/仅 search 变化/tab 切换不重发）
 * - profile_set：用户就绪首帧 + 身份指纹变化时各发一次（单独 data= 一包）
 * - 不 import TrackingProvider / rudder-sdk；所有网络失败静默
 */

import { type HealthState } from '@lightdash/common';
import {
    useEffect,
    useRef,
    useState,
    type FC,
    type PropsWithChildren,
} from 'react';
import { useLocation } from 'react-router';
import useApp from '../../App/useApp';
import {
    absoluteUrl,
    toPageEvent,
    type UmamiPageEvent,
} from './pageKey';
import { getPageTitle } from './pageTitle';
import { buildProfilePacket, fingerprint } from './profile';
import { getInstallId, getSessionId } from './session';
import {
    encodeBatchBody,
    encodeBody,
    send,
    type UmamiSendConfig,
} from './transport';

// Umami 健康配置：直接用后端 HealthState.umami（enabled/endpoint/project/token/environment）
export type UmamiHealthConfig = HealthState['umami'];

const LIB_NAME = 'lightdash-web';

const hasText = (value: string | null | undefined): value is string =>
    typeof value === 'string' && value.length > 0;

/** 组属性：空值不写；布尔一律转字符串 'true'/'false' */
const compact = (
    properties: Record<string, string | boolean | null | undefined>,
): Record<string, string> => {
    const result: Record<string, string> = {};
    Object.entries(properties).forEach(([key, value]) => {
        if (value === null || value === undefined || value === '') return;
        result[key] =
            typeof value === 'boolean' ? (value ? 'true' : 'false') : value;
    });
    return result;
};

const displayName = (user: { firstName: string; lastName: string }): string =>
    `${user.firstName} ${user.lastName}`.trim();

/**
 * 语义页标识：page_view 的 properties 只由 pathname 经 toPageEvent 派生，
 * 折叠后各项全同即视为同一页。不能拿 location.key 做幂等键——React Router 对任何
 * navigation（含 replace 到完全相同 URL）都生成新 key，会把同一语义页整包重发。
 */
const toPageId = (pageEvent: UmamiPageEvent): string =>
    [
        pageEvent.page,
        pageEvent.route,
        pageEvent.project_id,
        pageEvent.dashboard_id,
        pageEvent.chart_id,
        pageEvent.space_id,
        pageEvent.settings_section,
        pageEvent.is_embed,
    ].join('|');

const UmamiProviderMain: FC<PropsWithChildren> = ({ children }) => {
    const { health, user } = useApp();
    const location = useLocation();

    const [config, setConfig] = useState<UmamiSendConfig | null>(null);
    const lastPageIdRef = useRef<string | null>(null);
    const lastFingerprintRef = useRef<string | null>(null);

    const appVersion = hasText(health.data?.version)
        ? health.data.version
        : null;
    const env = health.data?.umami?.environment ?? health.data?.mode ?? null;

    // 配置就绪后 setConfig（值不变时保持同一引用，避免下游 effect 空转）
    useEffect(() => {
        const umami = health.data?.umami;
        if (umami === undefined || umami.enabled !== true) return;
        // 先局部收窄再进 setConfig 回调（窄化不跨越函数边界）
        const { endpoint, project, token } = umami;
        if (!hasText(endpoint) || !hasText(project) || !hasText(token)) {
            return;
        }
        setConfig((previous) =>
            previous !== null &&
            previous.endpoint === endpoint &&
            previous.project === project &&
            previous.token === token
                ? previous
                : { endpoint, project, token },
        );
    }, [health.data]);

    // 首屏必须等 user resolve（isAuthenticated 时不早发匿名事件）；
    // 未登录页（health.isAuthenticated=false）无需等待。
    // 兜底：isAuthenticated=true 但 account 不是注册用户时，user query 会被禁用
    // 而永远停留在 loading（getUser 的 enabled: isRegisteredUser()），
    // 这种形态下整段会话发不出任何 PV——用一次超时把它视为 settled。
    const isAuthenticated = health.data?.isAuthenticated === true;
    const [userSettledByTimeout, setUserSettledByTimeout] = useState(false);
    useEffect(() => {
        if (!isAuthenticated || user.isSuccess || user.isError) {
            return undefined;
        }
        const timer = setTimeout(() => setUserSettledByTimeout(true), 1500);
        return () => clearTimeout(timer);
    }, [isAuthenticated, user.isSuccess, user.isError]);
    const userHasSettled =
        user.isSuccess || user.isError || userSettledByTimeout;
    const canSend =
        health.data !== undefined && (!isAuthenticated || userHasSettled);

    // 一次导航一条请求：page_view + $AppViewScreen 双发（data_list 2 条）
    useEffect(() => {
        // 顺序铁律：门控（config / canSend）必须先于幂等判断——
        // 否则会把"未 resolve 那次"标记成已发，user settle 后永久漏发
        if (config === null || !canSend) return;
        const pageEvent = toPageEvent(location.pathname);
        // 幂等：语义页标识相同不重发（replace 到同 URL / 仅 search 变化 / 同看板切 tab）
        const pageId = toPageId(pageEvent);
        if (lastPageIdRef.current === pageId) return;
        lastPageIdRef.current = pageId;

        const installId = getInstallId();
        const sessionId = getSessionId();
        const userData = user.data;
        const distinctId =
            userData !== undefined && hasText(userData.userUuid)
                ? userData.userUuid
                : `anon:${installId}`;
        const anonymousId = `anon:${installId}`;
        const lib = { $lib: LIB_NAME, $lib_version: appVersion ?? '' };
        const identities = {
            user_key: distinctId,
            $identity_cookie_id: installId,
        };

        const commonProperties = compact({
            user_uuid: userData?.userUuid ?? null,
            user_email: userData?.email ?? null,
            user_name: userData === undefined ? null : displayName(userData),
            org_id: userData?.organizationUuid ?? null,
            org_name: userData?.organizationName ?? null,
            client: 'web',
            app_version: appVersion,
            // env 只随 profile_set 发（test/prod 是两个 Umami 站点，page_view 重复带环境无分析价值）
        });

        const pageViewProperties = compact({
            ...commonProperties,
            page: pageEvent.page,
            route: pageEvent.route,
            project_id: pageEvent.project_id,
            dashboard_id: pageEvent.dashboard_id,
            chart_id: pageEvent.chart_id,
            space_id: pageEvent.space_id,
            settings_section: pageEvent.settings_section,
            is_embed: pageEvent.is_embed,
            is_authenticated: userData !== undefined,
            // 模板路径：绝不用 location.pathname，避免把 reset/invite 的 nanoid 凭据写进埋点。
            // 必须是绝对 URL（origin + 模板路径）：适配层从 $url 取 hostname，相对路径会被
            // Umami 按 http://localhost 解析，整站会话 hostname 全成 localhost（2026-12-01 实测）
            $url: absoluteUrl(pageEvent.route),
            $title: getPageTitle(pageEvent.page),
            $event_session_id: sessionId,
        });

        const pageViewEvent = {
            distinct_id: distinctId,
            anonymous_id: anonymousId,
            time: Date.now(),
            type: 'track',
            event: 'page_view',
            lib,
            identities,
            properties: pageViewProperties,
        };
        const appViewScreenEvent = {
            distinct_id: distinctId,
            anonymous_id: anonymousId,
            time: Date.now(),
            type: 'track',
            event: '$AppViewScreen',
            lib,
            identities,
            properties: compact({
                $url: absoluteUrl(pageEvent.route),
                $title: getPageTitle(pageEvent.page),
            }),
        };

        send(config, encodeBatchBody([pageViewEvent, appViewScreenEvent]));
    }, [
        appVersion,
        canSend,
        config,
        env,
        location.pathname,
        user.data,
    ]);

    // profile_set：用户就绪首帧 + 指纹变化各发一次（低频，单独 data= 一包）
    useEffect(() => {
        if (config === null) return;
        const userData = user.data;
        if (userData === undefined) return; // 只在登录态发
        const projectId = toPageEvent(location.pathname).project_id;
        const currentFingerprint = fingerprint(userData, projectId);
        if (lastFingerprintRef.current === currentFingerprint) return;
        lastFingerprintRef.current = currentFingerprint;

        // 报文必须是 sensors 语义的 profile 事件（type='profile_set'、无 event），
        // 否则适配层当普通事件存，Sessions 视图拿不到会话属性，见 profile.ts 注释
        send(
            config,
            encodeBody(
                buildProfilePacket({
                    user: userData,
                    projectId,
                    projectName: null, // 项目名后端事件携带；前端路由只有 uuid
                    appVersion,
                    env,
                    installId: getInstallId(),
                    time: Date.now(),
                    libName: LIB_NAME,
                    libVersion: appVersion,
                }),
            ),
        );
    }, [appVersion, config, env, location.pathname, user.data]);

    // 清理：未注册任何监听（页面隐藏改用 sendBeacon 由 transport 内部判断），
    // 卸载时无需额外清理
    return <>{children}</>;
};

export const UmamiProvider: FC<PropsWithChildren> = ({ children }) => (
    <UmamiProviderMain>{children}</UmamiProviderMain>
);

export default UmamiProvider;
