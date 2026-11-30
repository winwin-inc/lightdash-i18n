import { beforeEach, describe, expect, it } from 'vitest';
import {
    consumeStoredLoginRedirect,
    isSafeLoginRedirect,
    LOGIN_REDIRECT_STORAGE_KEY,
    storeLoginRedirect,
} from './loginRedirectStorage';

describe('login redirect storage', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    describe('isSafeLoginRedirect', () => {
        it('接受站内页面路径', () => {
            expect(isSafeLoginRedirect('/projects/abc/home')).toBe(true);
            expect(isSafeLoginRedirect('/dashboards?x=1')).toBe(true);
        });

        it('拒绝空值与非相对路径', () => {
            expect(isSafeLoginRedirect(null)).toBe(false);
            expect(isSafeLoginRedirect('')).toBe(false);
            expect(isSafeLoginRedirect('projects/abc')).toBe(false);
            expect(isSafeLoginRedirect('https://x.brandct.com/home')).toBe(
                false,
            );
        });

        it('拒绝协议相对路径（会跳出本站）', () => {
            expect(isSafeLoginRedirect('//evil.example.com')).toBe(false);
        });

        it('拒绝 API 路径（OAuth 授权页 / 设备码页是重放来源）', () => {
            expect(
                isSafeLoginRedirect(
                    '/api/v1/oauth/authorize?client_id=msy-x-cli',
                ),
            ).toBe(false);
            expect(isSafeLoginRedirect('/api/v1/oauth/device/activate')).toBe(
                false,
            );
            expect(isSafeLoginRedirect('/api/v1/projects')).toBe(false);
        });
    });

    describe('consumeStoredLoginRedirect', () => {
        it('返回合法值并一次性消费', () => {
            window.localStorage.setItem(
                LOGIN_REDIRECT_STORAGE_KEY,
                '/projects/abc/home',
            );
            expect(consumeStoredLoginRedirect()).toBe('/projects/abc/home');
            expect(
                window.localStorage.getItem(LOGIN_REDIRECT_STORAGE_KEY),
            ).toBeNull();
            expect(consumeStoredLoginRedirect()).toBeNull();
        });

        it('陈旧的授权页地址被丢弃且被清理（回归：登录后跳 msy-x-cli 授权页）', () => {
            window.localStorage.setItem(
                LOGIN_REDIRECT_STORAGE_KEY,
                '/api/v1/oauth/authorize?client_id=msy-x-cli&state=x',
            );
            expect(consumeStoredLoginRedirect()).toBeNull();
            expect(
                window.localStorage.getItem(LOGIN_REDIRECT_STORAGE_KEY),
            ).toBeNull();
        });
    });

    describe('storeLoginRedirect', () => {
        it('只持久化站内页面路径', () => {
            storeLoginRedirect('/projects/abc/home');
            expect(
                window.localStorage.getItem(LOGIN_REDIRECT_STORAGE_KEY),
            ).toBe('/projects/abc/home');

            storeLoginRedirect('/api/v1/oauth/authorize?client_id=x');
            expect(
                window.localStorage.getItem(LOGIN_REDIRECT_STORAGE_KEY),
            ).toBe('/projects/abc/home');
        });
    });
});
