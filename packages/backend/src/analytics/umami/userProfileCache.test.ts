import { UmamiUserProfile, UserProfileCache } from './userProfileCache';

const profile = (name: string): UmamiUserProfile => ({
    email: `${name}@example.com`,
    name,
    orgId: 'org-1',
    orgName: '品牌组织',
});

describe('UserProfileCache', () => {
    it('returns null on miss and populates asynchronously for the next get', async () => {
        const cache = new UserProfileCache();
        const resolver = jest.fn(async (uuid: string) => profile(uuid));
        cache.setUserResolver(resolver);

        expect(cache.get('u1')).toBeNull(); // miss：不阻塞
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        expect(resolver).toHaveBeenCalledWith('u1');
        expect(cache.get('u1')).toEqual(profile('u1')); // 命中
        expect(resolver).toHaveBeenCalledTimes(1); // 第二次不再查
    });

    it('returns null and stays silent when resolver fails', async () => {
        const cache = new UserProfileCache();
        cache.setUserResolver(async () => {
            throw new Error('user not found');
        });
        expect(cache.get('bad')).toBeNull();
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        expect(cache.get('bad')).toBeNull(); // 仍降级为无画像
    });

    it('dedupes concurrent misses for the same uuid', async () => {
        const cache = new UserProfileCache();
        const resolver = jest.fn(async (uuid: string) => profile(uuid));
        cache.setUserResolver(resolver);
        cache.get('u1');
        cache.get('u1');
        cache.get('u1');
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        expect(resolver).toHaveBeenCalledTimes(1);
    });

    it('evicts least-recently-used entries beyond 5000', async () => {
        const cache = new UserProfileCache();
        const resolver = jest.fn(async (uuid: string) => profile(uuid));
        cache.setUserResolver(resolver);

        cache.get('first');
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        // 灌满 5000 条（first 被挤到最旧）
        for (let i = 0; i < 5000; i += 1) {
            cache.get(`bulk-${i}`);
        }
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        // 访问最新 4999 条，保证 bulk-0..4998 是最近使用
        for (let i = 1; i < 5000; i += 1) {
            cache.get(`bulk-${i}`);
        }
        cache.get('new-one');
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        // first（最旧）与 bulk-0（次旧）被逐出
        expect(cache.get('first')).toBeNull();
        expect(cache.get('bulk-0')).toBeNull();
        expect(cache.get('bulk-4999')).toEqual(profile('bulk-4999'));
    });

    it('notifies onLoaded after the background load resolves on a miss', async () => {
        const cache = new UserProfileCache();
        cache.setUserResolver(async (uuid: string) => profile(uuid));
        const onLoaded = jest.fn();
        expect(cache.get('u1', onLoaded)).toBeNull();
        expect(onLoaded).not.toHaveBeenCalled(); // 同步时刻还没解析完
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        expect(onLoaded).toHaveBeenCalledTimes(1);
        expect(onLoaded).toHaveBeenCalledWith(profile('u1'));
    });

    it('shares one resolver call across concurrent misses and notifies every waiter', async () => {
        const cache = new UserProfileCache();
        const resolver = jest.fn(async (uuid: string) => profile(uuid));
        cache.setUserResolver(resolver);
        const first = jest.fn();
        const second = jest.fn();
        cache.get('u1', first);
        cache.get('u1'); // withUserProfile 那次：不关心回调
        cache.get('u1', second); // maybePushProfile 那次：必须也被通知
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        expect(resolver).toHaveBeenCalledTimes(1);
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
        expect(cache.get('u1')).toEqual(profile('u1'));
    });

    it('never calls onLoaded when the resolver returns null or throws', async () => {
        const cache = new UserProfileCache();
        const onLoaded = jest.fn();
        cache.setUserResolver(async () => null);
        cache.get('gone', onLoaded);
        cache.setUserResolver(async () => {
            throw new Error('db down');
        });
        cache.get('bad', onLoaded);
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        expect(onLoaded).not.toHaveBeenCalled();
    });

    it('does not call onLoaded on a cache hit (only on miss + load)', () => {
        const cache = new UserProfileCache();
        cache.set('u1', profile('u1'));
        const onLoaded = jest.fn();
        expect(cache.get('u1', onLoaded)).toEqual(profile('u1'));
        expect(onLoaded).not.toHaveBeenCalled();
    });

    it('expires entries after TTL', async () => {
        jest.useFakeTimers();
        try {
            const cache = new UserProfileCache();
            const resolver = jest.fn(async (uuid: string) => profile(uuid));
            cache.setUserResolver(resolver);
            cache.get('u1');
            await jest.runAllTimersAsync(); // 触发后台 load
            expect(cache.get('u1')).toEqual(profile('u1'));
            // 60 分钟后过期（旧 TTL 10 分钟已延长）
            jest.setSystemTime(Date.now() + 60 * 60 * 1000 + 1);
            expect(cache.get('u1')).toBeNull();
        } finally {
            jest.useRealTimers();
        }
    });

    it('set() writes through and refreshes the TTL', () => {
        jest.useFakeTimers();
        try {
            const cache = new UserProfileCache(); // 不注入 resolver 也能命中
            cache.set('u1', profile('u1'));
            expect(cache.get('u1')).toEqual(profile('u1'));
            // 快进 59 分钟仍在 TTL 内（证明 set() 刷新了过期时间）
            jest.setSystemTime(Date.now() + 59 * 60 * 1000);
            expect(cache.get('u1')).toEqual(profile('u1'));
            // 再 set() 一次，重新计时：距首次写入已超 60min，但距本次 set 未超
            cache.set('u1', profile('u1'));
            jest.setSystemTime(Date.now() + 50 * 60 * 1000);
            expect(cache.get('u1')).toEqual(profile('u1'));
            // 距最后一次 set 超过 60min 才过期
            jest.setSystemTime(Date.now() + 10 * 60 * 1000 + 1);
            expect(cache.get('u1')).toBeNull();
        } finally {
            jest.useRealTimers();
        }
    });
});
