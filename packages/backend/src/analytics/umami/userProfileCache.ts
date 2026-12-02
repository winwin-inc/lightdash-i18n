import Logger from '../../logging/logger';
import { UmamiKnownProfile } from './types';

/** 通过 setUserResolver 注入的用户画像（拿不到的字段为 null，不发对应属性） */
export type UmamiUserProfile = UmamiKnownProfile & { orgId: string | null };

/** 异步解析用户画像（一般指向 UserModel.getUserDetailsByUuid） */
export type UmamiUserResolver = (
    userUuid: string,
) => Promise<UmamiUserProfile | null>;

type CacheEntry = {
    profile: UmamiUserProfile;
    expiresAt: number;
};

const MAX_SIZE = 5000;
// 60min：scheduler/PAT 等无 ALS 路径靠这份缓存补画像，太短会频繁回源 DB
const TTL_MS = 60 * 60 * 1000; // 60min

/**
 * 用户画像 LRU 缓存（TTL 60min，上限 5000 条）。
 * get() 永远同步返回：命中返回画像；miss 返回 null 并在后台触发 resolver（失败静默），
 * 绝不阻塞事件发送——本次事件拿不到就不写 user_email 等属性。
 * miss 时可传 onLoaded：后台 load() 完成后回调一次（并发 miss 共享同一次 resolve，各自都会被通知），
 * 让调用方不必等该用户的「下一条事件」才补画像。
 * set() 供调用点已知画像时预热（如登录 identify / ALS 事件），避免首条事件必冷。
 */
export class UserProfileCache {
    private readonly cache: Map<string, CacheEntry> = new Map();

    /** 进行中的解析：同 uuid 并发 miss 共享同一个 Promise（避免重复查库，也让每个等待方都能拿到结果） */
    private readonly inFlight: Map<
        string,
        Promise<UmamiUserProfile | null>
    > = new Map();

    private resolver: UmamiUserResolver | null = null;

    setUserResolver(resolver: UmamiUserResolver): void {
        this.resolver = resolver;
    }

    /**
     * 同步取画像；miss 时后台异步加载（fire-and-forget），本次返回 null。
     * onLoaded 只在 miss 且后台成功解析到画像时回调一次；解析失败 / 无结果不回调。
     */ get(
        userUuid: string,
        onLoaded?: (profile: UmamiUserProfile) => void,
    ): UmamiUserProfile | null {
        const entry = this.cache.get(userUuid);
        if (entry !== undefined) {
            if (entry.expiresAt > Date.now()) {
                // LRU：重插到 Map 尾部
                this.cache.delete(userUuid);
                this.cache.set(userUuid, entry);
                return entry.profile;
            }
            this.cache.delete(userUuid);
        }
        const pending = this.load(userUuid);
        if (onLoaded !== undefined) {
            void pending
                .then((profile) => {
                    if (profile !== null) {
                        onLoaded(profile);
                    }
                })
                .catch((e) => {
                    // 回调方异常不能变成 unhandled rejection
                    Logger.debug(
                        `Umami user profile onLoaded failed for ${userUuid}: ${
                            e instanceof Error ? e.message : String(e)
                        }`,
                    );
                });
        }
        return null;
    }

    clear(): void {
        this.cache.clear();
    }

    /** 直接写入缓存（调用点已知画像时预热），刷新过期时间并维持 LRU 上限 */
    set(userUuid: string, profile: UmamiUserProfile): void {
        this.write(userUuid, profile);
    }

    /** 后台解析；同一 uuid 并发调用共享同一个 Promise，失败返回 null（不缓存、不抛错） */
    private load(userUuid: string): Promise<UmamiUserProfile | null> {
        const existing = this.inFlight.get(userUuid);
        if (existing !== undefined) {
            return existing;
        }
        if (this.resolver === null) {
            return Promise.resolve(null);
        }
        const pending = this.resolver(userUuid)
            .then((profile) => {
                if (profile !== null) {
                    this.write(userUuid, profile);
                }
                return profile;
            })
            .catch((e) => {
                // 解析失败不缓存、不抛错（下次仍 miss，事件降级为无画像属性）
                Logger.debug(
                    `Umami user profile resolve failed for ${userUuid}: ${
                        e instanceof Error ? e.message : String(e)
                    }`,
                );
                return null;
            })
            .finally(() => {
                this.inFlight.delete(userUuid);
            });
        this.inFlight.set(userUuid, pending);
        return pending;
    }

    /** 写入 entry 并逐出超限的最旧条目（load 与 set 共用） */
    private write(userUuid: string, profile: UmamiUserProfile): void {
        this.cache.delete(userUuid);
        this.cache.set(userUuid, {
            profile,
            expiresAt: Date.now() + TTL_MS,
        });
        // LRU 上限：逐出最旧（Map 头部）
        while (this.cache.size > MAX_SIZE) {
            const oldest = this.cache.keys().next();
            if (oldest.done) break;
            this.cache.delete(oldest.value);
        }
    }
}
