/**
 * 登录回跳兜底值（localStorage）的安全读写。
 *
 * 背景：登录页会把「登录完成后要回到的地址」写进 localStorage，作为没有
 * redirect 参数时的兜底。此前只写不清、也不校验内容，CLI 设备码登录留下的
 * `/api/v1/oauth/authorize?...` 会在之后某次普通登录时被重放，用户会被
 * 莫名送到 msy-x-cli 的授权确认页。
 *
 * 约定：兜底值只允许是站内页面路径（相对路径、非协议相对、非 /api/ 路径）；
 * 读取即消费（一次性），避免陈旧值被反复重放。
 */
export const LOGIN_REDIRECT_STORAGE_KEY = 'redirectUrl';

export const isSafeLoginRedirect = (url: string | null): url is string =>
    url !== null &&
    url.startsWith('/') &&
    !url.startsWith('//') &&
    !url.startsWith('/api/');

/**
 * 读取并一次性消费回跳兜底值。
 * 返回通过安全校验的地址；不存在、不合法都返回 null（并清理存储）。
 */
export const consumeStoredLoginRedirect = (): string | null => {
    const raw = window.localStorage.getItem(LOGIN_REDIRECT_STORAGE_KEY);
    if (raw !== null) {
        window.localStorage.removeItem(LOGIN_REDIRECT_STORAGE_KEY);
    }
    return isSafeLoginRedirect(raw) ? raw : null;
};

/** 只有站内页面路径才值得作为兜底持久化（API 路径仅需当次跳转生效）。 */
export const storeLoginRedirect = (url: string): void => {
    if (!isSafeLoginRedirect(url)) return;
    window.localStorage.setItem(LOGIN_REDIRECT_STORAGE_KEY, url);
};
