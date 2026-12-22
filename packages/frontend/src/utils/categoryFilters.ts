import {
    FilterOperator,
    type DashboardFilterRule,
    type DashboardFilters,
    type FieldValueSearchResult,
} from '@lightdash/common';
import { lightdashApi } from '../api';
import { enqueueFieldSearch } from './fieldSearchQueue';
import {
    needsCandidateProbe,
    type CandidateAvailabilityStatus,
} from './filterCandidateAvailability';
import { isWarehouseResourceLimitError } from './warehouseError';

/**
 * 类目字段名映射
 */
export const CATEGORY_FIELD_NAMES = {
    LEVEL1: ['cls_1', 'cls1'],
    LEVEL2: ['cls_2', 'cls2'],
    LEVEL3: ['cls_3', 'cls3'],
    LEVEL4: ['cls_4', 'cls4'],
} as const;

/**
 * 从 DashboardFieldTarget 中提取字段名
 * fieldId 格式通常是 tableName_fieldName，如果没有下划线则返回 fieldId
 */
export const getFieldNameFromTarget = (
    target: DashboardFilterRule['target'],
): string => {
    // fieldId 格式通常是 tableName_fieldName
    const parts = target.fieldId.split('_');
    return parts.length > 1 ? parts[parts.length - 1] : target.fieldId;
};

type CategoryLevel = 1 | 2 | 3 | 4;

/**
 * 类型守卫：检查筛选器是否有 categoryLevel 属性
 */
type CategoryFilterRule = DashboardFilterRule & {
    categoryLevel: CategoryLevel;
};

const hasCategoryLevel = (
    filter: DashboardFilterRule,
): filter is CategoryFilterRule => {
    return (
        'categoryLevel' in filter &&
        filter.categoryLevel !== undefined &&
        typeof filter.categoryLevel === 'number' &&
        filter.categoryLevel >= 1 &&
        filter.categoryLevel <= 4
    );
};

/**
 * 检查筛选器是否是类目字段
 * 通过检查 filter.categoryLevel 属性来判断
 */
export const isCategoryField = (filter: DashboardFilterRule): boolean => {
    return hasCategoryLevel(filter);
};

/**
 * 筛选器列表是否包含至少一个类目筛选器
 */
export const hasCategoryFilters = (filters: DashboardFilters): boolean =>
    filters.dimensions.some((filter) => isCategoryField(filter));

/**
 * 获取筛选器对应的类目层级
 * 从 filter.categoryLevel 配置属性中读取
 */
export const getCategoryLevel = (
    filter: DashboardFilterRule,
): CategoryLevel | null => {
    if (hasCategoryLevel(filter)) {
        return filter.categoryLevel;
    }
    return null;
};

/**
 * 获取筛选器的父级筛选器字段ID
 * 从 filter.parentFieldId 配置属性中读取
 */
export const getParentFieldId = (
    filter: DashboardFilterRule,
): string | null => {
    return filter.parentFieldId || null;
};

/**
 * 绑定了父级筛选器的**普通维度**（集团 / 品牌 / 包装类型 / 商品名称…）。
 *
 * 语义：它也是父级类目的「下游」，父类目变了要按实际数据重新解析取值；
 * 但它不是类目（没有层级、不参与同级跨 Tab 兜底匹配）。
 *
 * 限制：
 * - SQL 列不参与（表达式在不同 mart 不可比，且 field/search 无法校验）
 * - 父级可以是类目，也可以是另一个绑定父级的普通维度
 *   （类目 → 集团 → 品牌 → 商品 这种多级链），由 `isValidParentBinding`
 *   保证「层级不倒退 + 不成环」。
 */
export const isBoundValueFilter = (filter: DashboardFilterRule): boolean => {
    if (isCategoryField(filter)) return false;
    if (filter.target.isSqlColumn) return false;
    return getParentFieldId(filter) !== null;
};

/**
 * 是否存在需要按类目链解析的筛选器
 * （类目 + 绑定父级的普通维度 + 需要「候选探测」的筛选器）。
 * 用于替代「有类目筛选器才初始化」的门禁。
 */
export const hasBoundFilters = (filters: DashboardFilters): boolean =>
    filters.dimensions.some(
        (filter) =>
            isCategoryField(filter) ||
            isBoundValueFilter(filter) ||
            needsCandidateProbe(filter),
    );

/**
 * 根据父级筛选器字段ID查找父级筛选器（仅在同一个筛选器集合内查找）
 */
export const findParentFilter = (
    filters: DashboardFilters,
    parentFieldId: string,
): DashboardFilterRule | null => {
    return (
        filters.dimensions.find(
            (filter) => filter.target.fieldId === parentFieldId,
        ) || null
    );
};

/* -------------------------------------------------------------------------- */
/*                            作用域（全局 / Tab）模型                          */
/* -------------------------------------------------------------------------- */

/**
 * 类目筛选器所在作用域
 * - global：全局筛选器
 * - tab：某个 Tab 的筛选器
 */
export type CategoryFilterScope = 'global' | 'tab';

/**
 * 类目筛选器的位置：作用域 + 所在 Tab（global 时为 null）
 */
export type CategoryFilterLocation = {
    scope: CategoryFilterScope;
    tabUuid: string | null;
};

export const GLOBAL_FILTER_LOCATION: CategoryFilterLocation = {
    scope: 'global',
    tabUuid: null,
};

export const isSameCategoryLocation = (
    a: CategoryFilterLocation,
    b: CategoryFilterLocation,
): boolean => a.scope === b.scope && a.tabUuid === b.tabUuid;

/**
 * 作用域的可读标识：全局用 'global'，Tab 用 tabUuid
 */
export const getLocationScopeLabel = (location: CategoryFilterLocation) =>
    location.scope === 'global' ? 'global' : location.tabUuid ?? 'tab';

/**
 * 跨作用域的筛选器集合：全局 + 各 Tab
 */
export type CategoryFilterLayers = {
    globalFilters: DashboardFilters;
    tabFilters: Record<string, DashboardFilters>;
};

/**
 * 链上的一条规则：规则本身 + 所在位置
 */
export type CategoryChainEntry = {
    rule: DashboardFilterRule;
    location: CategoryFilterLocation;
};

export type CategoryChain = CategoryChainEntry[];

/**
 * 构建级联链：全局筛选器在前，Tab 筛选器在后。
 *
 * 链的顺序即「左侧筛选器」的顺序：
 * - 全局筛选器永远在 Tab 筛选器之前（全局条件对 Tab 生效）
 * - Tab 内的筛选器保持自身顺序
 */
export const buildCategoryChain = (
    layers: CategoryFilterLayers,
    tabUuid: string | null,
): CategoryChain => [
    ...layers.globalFilters.dimensions.map((rule) => ({
        rule,
        location: GLOBAL_FILTER_LOCATION,
    })),
    ...(tabUuid
        ? (layers.tabFilters[tabUuid]?.dimensions ?? []).map((rule) => ({
              rule,
              location: { scope: 'tab' as const, tabUuid },
          }))
        : []),
];

/**
 * 单作用域内的链（不跨作用域）
 */
export const buildCategoryChainFromFilters = (
    filters: DashboardFilters,
    location: CategoryFilterLocation,
): CategoryChain => filters.dimensions.map((rule) => ({ rule, location }));

/**
 * 把链拍平成 DashboardFilters（仅 dimensions），用于签名 / field/search 条件
 */
export const getCategoryChainFilters = (
    chain: CategoryChain,
): DashboardFilters => ({
    dimensions: chain.map((entry) => entry.rule),
    metrics: [],
    tableCalculations: [],
});

/**
 * 读取筛选器显式声明的父级作用域
 */
export const getParentFilterLocation = (
    filter: DashboardFilterRule,
): CategoryFilterLocation | null => {
    if (filter.parentScope === 'global') {
        return GLOBAL_FILTER_LOCATION;
    }
    if (filter.parentScope === 'tab') {
        return { scope: 'tab', tabUuid: filter.parentTabUuid ?? null };
    }
    return null;
};

/* -------------------------------------------------------------------------- */
/*                              类目级联诊断日志                              */
/* -------------------------------------------------------------------------- */

const CATEGORY_CASCADE_LOG = '[category-cascade]';

/**
 * 是否开发模式：诊断日志只在开发模式输出，避免生产环境刷屏。
 * （前端是 vite 工程，import.meta.env.DEV 在生产构建里为 false）
 */
const isDevMode = (): boolean => import.meta.env.DEV === true;

/**
 * 类目级联诊断日志：用于排查「联动没有生效」到底卡在哪一步。
 * 用 console.log 而不是 console.debug：浏览器默认会过滤 debug 级别。
 * 仅开发模式输出。
 */
export const logCategoryCascade = (...args: unknown[]): void => {
    if (!isDevMode()) return;
    // eslint-disable-next-line no-console
    console.log(CATEGORY_CASCADE_LOG, ...args);
};

/**
 * 类目级联告警日志：绑定 / 作用域异常时提示（仅开发模式输出）。
 */
const logCategoryCascadeWarning = (...args: unknown[]): void => {
    if (!isDevMode()) return;
    // eslint-disable-next-line no-console
    console.warn(CATEGORY_CASCADE_LOG, ...args);
};

/**
 * 沿 `parentFieldId` 向上走，判断「把 child 挂到 parent 下」是否成环。
 *
 * 同字段可能有多条规则（不同 Tab / 作用域），这里只看字段关系：
 * 任一条规则形成环就拒绝，宁严勿松（环会让级联递归不收敛）。
 */
const createsParentCycle = (
    chain: CategoryChain,
    child: DashboardFilterRule,
    parent: DashboardFilterRule,
): boolean => {
    // 同一字段可能有多条规则（全局 + 各 Tab / 不同作用域），父级关系也可能不同。
    // 这里把「该字段的所有父级」都收集起来做 DFS：任一条规则构成环就拒绝（宁严勿松），
    // 只看第一条会漏判 —— 漏判会让级联在运行时 A→B→A 无限递归。
    const parentsByFieldId = new Map<string, string[]>();
    chain.forEach((entry) => {
        const fieldId = entry.rule.target.fieldId;
        const parentFieldId = getParentFieldId(entry.rule);
        const parents = parentsByFieldId.get(fieldId) ?? [];
        if (parentFieldId && !parents.includes(parentFieldId)) {
            parents.push(parentFieldId);
        }
        parentsByFieldId.set(fieldId, parents);
    });

    // DFS：从父级出发，沿 parentFieldId 向上走，遇到子级即「成环」
    const stack: string[] = [parent.target.fieldId];
    const visited = new Set<string>();
    while (stack.length > 0) {
        const currentFieldId = stack.pop();
        if (currentFieldId === undefined) continue;
        if (currentFieldId === child.target.fieldId) return true;
        if (visited.has(currentFieldId)) continue;
        visited.add(currentFieldId);
        (parentsByFieldId.get(currentFieldId) ?? []).forEach((nextFieldId) =>
            stack.push(nextFieldId),
        );
    }
    return false;
};

/**
 * 父级绑定是否合法：
 *
 * - **子级是类目**（有 categoryLevel）：保持原语义 —— 父级必须也是类目，且层级更低。
 * - **子级是普通维度**（集团 / 品牌 / 商品…）：父级可以是类目，也可以是另一个
 *   绑定父级的普通维度（类目 → 集团 → 品牌 → 商品），只要求不成环。
 *
 * `chain` 用于环检测；不传时只做层级判断（UI 预览等场景）。
 */
export const isValidParentBinding = (
    parent: DashboardFilterRule,
    child: DashboardFilterRule,
    chain?: CategoryChain,
): boolean => {
    if (parent.id !== undefined && parent.id === child.id) return false;
    if (parent.target.fieldId === child.target.fieldId) return false;

    const parentLevel = getCategoryLevel(parent);
    const childLevel = getCategoryLevel(child);

    if (childLevel !== null) {
        // 类目的父级必须是更低层级的类目（防止「二级类目挂在一级类目下面又反过来」）
        if (parentLevel === null) return false;
        if (parentLevel >= childLevel) return false;
    }

    if (chain === undefined) return true;
    return !createsParentCycle(chain, child, parent);
};

/**
 * 查找子筛选器的父级：
 * - 显式声明作用域（parentScope / parentTabUuid）→ 精确匹配；
 *   匹配不到时按 fieldId 兜底（同作用域 → 全局 → 任意），避免绑定「静默失效」
 * - 旧数据（未声明作用域）→ 同作用域优先，其次全局
 */
export const findParentCategoryEntry = (
    chain: CategoryChain,
    child: CategoryChainEntry,
): CategoryChainEntry | null => {
    const parentFieldId = getParentFieldId(child.rule);
    if (!parentFieldId) return null;

    const candidates = chain.filter(
        (entry) =>
            entry.rule.target.fieldId === parentFieldId &&
            entry.rule.id !== child.rule.id &&
            isValidParentBinding(entry.rule, child.rule, chain),
    );
    if (candidates.length === 0) return null;

    const explicit = getParentFilterLocation(child.rule);
    if (explicit) {
        const matched = candidates.find(
            (entry) =>
                entry.location.scope === explicit.scope &&
                (explicit.scope === 'global' ||
                    entry.location.tabUuid === explicit.tabUuid),
        );
        if (matched) return matched;

        // 显式作用域没有命中（例如 parentScope='tab' 但 parentTabUuid 缺失 /
        // 指向了已删除的 Tab）：按 fieldId 兜底，否则父级绑定会静默失效，
        // 子级就会「保留旧值」（用户看到的现象：联动完全没起作用）。
        const fallback =
            candidates.find((entry) =>
                isSameCategoryLocation(entry.location, child.location),
            ) ??
            candidates.find((entry) => entry.location.scope === 'global') ??
            candidates[0];
        if (fallback) {
            logCategoryCascadeWarning(
                'explicit parent scope not matched, fell back to fieldId match',
                {
                    childId: child.rule.id,
                    childFieldId: child.rule.target.fieldId,
                    requestedScope: explicit.scope,
                    requestedTabUuid: explicit.tabUuid,
                    fallbackParentId: fallback.rule.id,
                    fallbackParentFieldId: fallback.rule.target.fieldId,
                    fallbackScope: fallback.location.scope,
                    fallbackTabUuid: fallback.location.tabUuid,
                },
            );
        }
        return fallback ?? null;
    }

    const sameScope = candidates.find((entry) =>
        isSameCategoryLocation(entry.location, child.location),
    );
    if (sameScope) return sameScope;

    return (
        candidates.find((entry) => entry.location.scope === 'global') ?? null
    );
};

/**
 * 比较两组筛选器的 dimension 规则是否等价（值 / 操作符 / 禁用状态）
 * 用于判断级联结果是否真的改变了筛选器
 */
export const areFilterDimensionsEqual = (
    a: DashboardFilters,
    b: DashboardFilters,
): boolean => {
    if (a.dimensions.length !== b.dimensions.length) return false;
    return a.dimensions.every((dimension, index) => {
        const other = b.dimensions[index];
        if (!other) return false;
        return (
            dimension.id === other.id &&
            dimension.operator === other.operator &&
            (dimension.disabled ?? false) === (other.disabled ?? false) &&
            (dimension.values ?? []).join('|') ===
                (other.values ?? []).join('|')
        );
    });
};

/**
 * 取得链上某个作用域自己的筛选器（用于把解析结果写回对应作用域）
 */
export const getScopeFiltersFromChain = (
    chain: CategoryChain,
    location: CategoryFilterLocation,
    fallback: DashboardFilters,
): DashboardFilters => ({
    ...fallback,
    dimensions: chain
        .filter((entry) => isSameCategoryLocation(entry.location, location))
        .map((entry) => entry.rule),
});

export type DashboardFilterContext = {
    dashboardSlug?: string;
    dashboardName?: string;
    /** 看板 uuid：全局唯一，slug 只在项目内唯一（跨项目可能撞车） */
    dashboardUuid?: string;
};

const FIELD_SEARCH_CACHE_TTL_MS = 5000;

/**
 * 类目 field/search 的单个请求超时。
 * 超时的请求会被 abort，避免一个卡死的查询把整条队列堵住。
 */
const FIELD_SEARCH_TIMEOUT_MS = 30000;

/**
 * 类目 field/search 请求队列（并发 1）与自动补全共用，
 * 避免多个重查询同时打满仓库引擎的全局内存额度。
 */

/**
 * 类目解析失败时的日志：
 * - 仓库资源限额错误（引擎内存打满）：给出可读提示，避免刷屏的 HGERR 原文
 * - 其他错误：保留原始信息便于排查
 */
const logCategorySearchError = (context: string, error: unknown): void => {
    if (isWarehouseResourceLimitError(error)) {
        // eslint-disable-next-line no-console
        console.warn(
            `[categoryFilters] ${context}: warehouse resource limit reached (engine memory limit), keeping current value`,
        );
        return;
    }
    // eslint-disable-next-line no-console
    console.warn(`[categoryFilters] ${context}`, error);
};

type FieldSearchCacheEntry = {
    expiresAt: number;
    promise: Promise<FieldSearchResult>;
    /** 发起该请求的会话 id：会话被取消时缓存作废 */
    sessionId?: number;
};

const fieldSearchCache = new Map<string, FieldSearchCacheEntry>();

/**
 * 真正发到仓库的 field/search 次数（DEV 诊断用）：命中缓存 / 被取消的不计。
 * 用于回答「一次筛选操作到底打了几个查询」，上限评估靠它而不是猜。
 */
let fieldSearchRequestCount = 0;

/** 当前真实请求计数（只对比前后差值使用） */
export const getFieldSearchRequestCountForDev = (): number =>
    fieldSearchRequestCount;

/* -------------------------------------------------------------------------- *
 * 请求会话（用于取消过期的类目请求）
 *
 * 一次「类目操作」（初始化 / 父改子联动）对应一个会话。
 * 当同一个作用域开始了新的操作时，旧会话被取消：
 * - 旧会话**排队中**的请求直接丢弃（根本不会发到仓库）
 * - 旧会话**在途**的请求被 abort（立刻释放仓库引擎的查询内存）
 * - 旧会话的结果不会写回（不会覆盖用户的新选择）
 * -------------------------------------------------------------------------- */
export type CategoryRequestSession = {
    readonly id: number;
    readonly signal: AbortSignal;
    isCancelled: () => boolean;
    cancel: () => void;
};

let categoryRequestSessionCounter = 0;

export const createCategoryRequestSession = (): CategoryRequestSession => {
    const controller = new AbortController();
    const id = ++categoryRequestSessionCounter;
    return {
        id,
        signal: controller.signal,
        isCancelled: () => controller.signal.aborted,
        cancel: () => {
            if (!controller.signal.aborted) {
                controller.abort();
            }
            // 被取消的会话产生的缓存结果不能再被后续操作复用
            for (const [key, entry] of fieldSearchCache.entries()) {
                if (entry.sessionId === id) {
                    fieldSearchCache.delete(key);
                }
            }
        },
    };
};

/** 清除 field/search 内存缓存（仅测试使用） */
export const clearFieldSearchCacheForTests = (): void => {
    fieldSearchCache.clear();
};

const pruneExpiredFieldSearchCache = (now: number): void => {
    for (const [key, entry] of fieldSearchCache.entries()) {
        if (entry.expiresAt <= now) {
            fieldSearchCache.delete(key);
        }
    }
};

const serializeFieldSearchFilters = (
    filters?: DashboardFilterRule[],
): string => {
    if (!filters || filters.length === 0) {
        return '[]';
    }

    return JSON.stringify(
        filters.map((filter) => ({
            target: { fieldId: filter.target.fieldId },
            operator: filter.operator,
            values: filter.values ?? null,
            // settings 参与后端的 SQL 编译（日期的单位 / 是否完成），
            // 不参与签名会让不同时间窗口共用同一个缓存
            settings: filter.settings ?? null,
        })),
    );
};

const getFieldSearchCacheKey = (
    projectUuid: string,
    fieldId: string,
    tableName: string,
    filters: DashboardFilterRule[] | undefined,
    dashboardContext: DashboardFilterContext | undefined,
): string =>
    JSON.stringify({
        projectUuid,
        fieldId,
        tableName,
        filters: serializeFieldSearchFilters(filters),
        dashboardSlug: dashboardContext?.dashboardSlug ?? null,
        dashboardName: dashboardContext?.dashboardName ?? null,
        dashboardUuid: dashboardContext?.dashboardUuid ?? null,
    });

/**
 * 类目初始化签名：仅包含真实 field/search 依赖。
 * collectFieldSearchFilters 会发送「目标类目左侧」的筛选，因此保留截至最后一个类目的 dimension 前缀；
 * 最后一个类目之后的筛选不可能参与查询，排除以免误触发 init。
 */
export const getCategoryFiltersSignature = (
    filters: DashboardFilters,
    projectUuid: string,
    dashboardContext?: DashboardFilterContext,
): string => {
    let lastCategoryIndex = -1;
    filters.dimensions.forEach((filter, index) => {
        if (isCategoryField(filter)) {
            lastCategoryIndex = index;
        }
    });

    const relevantDimensions =
        lastCategoryIndex === -1
            ? []
            : filters.dimensions.slice(0, lastCategoryIndex + 1);

    // 绑定父级的普通维度（集团 / 品牌 / 商品名称…）落在最后一个类目之后，
    // 不在上面那段前缀里。它们的值会被自动解析改写，必须进签名，否则：
    // - `shouldApplyCategoryInitResult` 看不见这些写入（假通过 → 覆盖用户手改）
    // - `decideCategoryInit` 会把「已处理」与真实状态解耦（假跳过）
    const boundRuleSignature = (rule: DashboardFilterRule) => ({
        id: rule.id,
        fieldId: rule.target.fieldId,
        tableName: rule.target.tableName,
        operator: rule.operator,
        values: rule.values ?? null,
        disabled: rule.disabled ?? false,
        categoryLevel: rule.categoryLevel ?? null,
        parentFieldId: rule.parentFieldId ?? null,
        parentScope: rule.parentScope ?? null,
        parentTabUuid: rule.parentTabUuid ?? null,
    });

    return JSON.stringify({
        projectUuid,
        dashboardSlug: dashboardContext?.dashboardSlug ?? null,
        dashboardName: dashboardContext?.dashboardName ?? null,
        dashboardUuid: dashboardContext?.dashboardUuid ?? null,
        dimensions: relevantDimensions.map(boundRuleSignature),
        boundValues: filters.dimensions
            .filter((filter) => isBoundValueFilter(filter))
            .map(boundRuleSignature),
        // 需要「候选探测」的筛选器：候选取决于它左侧的链（父级 / 时间等），
        // 左链任何值变化都必须重新探测，否则会停留在旧探测结果上。
        candidateProbes: filters.dimensions
            .map((filter, index) => ({ filter, index }))
            .filter(({ filter }) => needsCandidateProbe(filter))
            .map(({ filter, index }) => ({
                rule: boundRuleSignature(filter),
                leftChain: filters.dimensions
                    .slice(0, index)
                    .map(boundRuleSignature),
            })),
    });
};

/**
 * field/search 调用结果。
 * - ok: 请求成功，values 为底层表实际存在的类目（已按用户权限/行级过滤）
 * - error: 请求失败，无法判断类目是否存在
 */
type FieldSearchResult =
    | { status: 'ok'; values: string[] }
    | { status: 'error'; error: unknown }
    | { status: 'cancelled' };

/**
 * 类目值解析结果。
 * - resolved: 解析出有效类目（当前选中的值仍有效则全部保留，或重置为第一个有权限的类目）
 * - clear: 链路断裂（父级没有值 / 父级被删除）→ 当前级应被清空
 * - keep: 无法判断类目是否存在（没有候选值）→ 保留当前值
 * - error: 请求失败，无法判断
 * - cancelled: 操作已被更新的操作取代 → 放弃本次解析，不写回
 */
type CategoryValueResolution =
    | { status: 'resolved'; values: string[] }
    | { status: 'clear'; reason: 'parent-unresolved' }
    | { status: 'keep'; reason: 'no-candidates' }
    | { status: 'error'; error: unknown }
    | { status: 'cancelled' };

/**
 * 绑定父级的普通维度（集团 / 品牌 / 包装类型 / 商品名称…）的取值解析结果。
 *
 * 与类目的区别：类目只能取单值、且链路断裂时清空；
 * 绑定字段可以是多选（values ∩ 候选 保留 + 补齐），链路断裂时**保留原值**。
 */
export type BoundValuesResolution =
    | {
          status: 'keep';
          reason:
              | 'not-bound'
              | 'disabled'
              | 'unsupported-operator'
              | 'broken-chain'
              | 'no-candidates'
              | 'unchanged';
      }
    | { status: 'resolved'; values: string[] }
    | { status: 'error'; error: unknown }
    | { status: 'cancelled' };

/**
 * 调用 field/search 接口获取字段的实际可用值（含看板上下文以触发 dbt sql_filter）
 */
const fetchFieldSearchValues = async (
    projectUuid: string,
    fieldId: string,
    tableName: string,
    filters: DashboardFilterRule[] | undefined,
    dashboardContext: DashboardFilterContext | undefined,
    session?: CategoryRequestSession,
): Promise<FieldSearchResult> => {
    // 会话已取消：不再发请求
    if (session?.isCancelled()) {
        return { status: 'cancelled' };
    }

    const now = Date.now();
    pruneExpiredFieldSearchCache(now);

    const cacheKey = getFieldSearchCacheKey(
        projectUuid,
        fieldId,
        tableName,
        filters,
        dashboardContext,
    );
    const cachedEntry = fieldSearchCache.get(cacheKey);

    if (cachedEntry && cachedEntry.expiresAt > now) {
        return cachedEntry.promise;
    }

    const requestPromise = enqueueFieldSearch(
        async (): Promise<FieldSearchResult> => {
            // 排队期间操作被取消 → 直接丢弃，不发到仓库
            if (session?.isCancelled()) {
                fieldSearchCache.delete(cacheKey);
                return { status: 'cancelled' };
            }

            const controller = new AbortController();
            const timeoutId = setTimeout(
                () => controller.abort(),
                FIELD_SEARCH_TIMEOUT_MS,
            );
            const onSessionCancel = () => controller.abort();
            session?.signal.addEventListener('abort', onSessionCancel);
            try {
                try {
                    const filterGroup =
                        filters && filters.length > 0
                            ? {
                                  id: 'category_cascade_filter',
                                  // 条件必须与下拉搜索发送的规则保持一致（对齐
                                  // getAutocompleteFilterGroup）：后端按规则原文编译 SQL。
                                  // - 不能丢 settings：日期条件的单位在 settings 里，
                                  //   丢掉后「过去 13 个月」会退化成「过去 13 天」，查询没有数据。
                                  // - 不能带 disabled：编译器遇到 disabled 会渲染 1=1，
                                  //   等于把父级条件整个丢掉。
                                  // - tileTargets 只用于图表定向，查询时不需要。
                                  and: filters.map((rule) => {
                                      const { tileTargets, disabled, ...rest } =
                                          rule;
                                      return { ...rest, disabled: false };
                                  }),
                              }
                            : undefined;

                    // 诊断：把实际发往仓库的过滤条件打出来。
                    // 「父级条件到底有没有传 / 传了什么」只能从这里看，
                    // 下拉自动补全的请求（and: []、limit 500）不是级联请求。
                    logCategoryCascade('field/search request', {
                        fieldId,
                        tableName,
                        filters:
                            filterGroup?.and.map((rule) => ({
                                fieldId: rule.target.fieldId,
                                tableName: rule.target.tableName,
                                operator: rule.operator,
                                values: rule.values,
                            })) ?? null,
                    });

                    fieldSearchRequestCount += 1;
                    const result = await lightdashApi<FieldValueSearchResult>({
                        url: `/projects/${projectUuid}/field/${fieldId}/search`,
                        method: 'POST',
                        body: JSON.stringify({
                            search: '',
                            limit: 1000,
                            table: tableName,
                            filters: filterGroup,
                            forceRefresh: false,
                            dashboardSlug: dashboardContext?.dashboardSlug,
                            dashboardName: dashboardContext?.dashboardName,
                            dashboardUuid: dashboardContext?.dashboardUuid,
                        }),
                        signal: controller.signal,
                    });
                    // 响应回来时操作可能已被取消：丢弃结果
                    if (session?.isCancelled()) {
                        fieldSearchCache.delete(cacheKey);
                        return { status: 'cancelled' };
                    }
                    const values = result.results.filter(
                        (v): v is string => typeof v === 'string',
                    );
                    // 诊断：把候选值打出来（验证父级条件是否真的生效）
                    logCategoryCascade('field/search response', {
                        fieldId,
                        count: values.length,
                        values,
                    });
                    return {
                        status: 'ok',
                        values,
                    };
                } catch (error) {
                    fieldSearchCache.delete(cacheKey);
                    // 会话被取消：不是错误，也不再报错
                    if (session?.isCancelled()) {
                        return { status: 'cancelled' };
                    }
                    // 自己的 controller 被 abort → 说明是超时（fetch 的 AbortError
                    // 会被 api.ts 包装成 NetworkError，不能靠错误类型判断）
                    if (controller.signal.aborted) {
                        return {
                            status: 'error',
                            error: new Error(
                                `Category field search timed out after ${FIELD_SEARCH_TIMEOUT_MS}ms`,
                            ),
                        };
                    }
                    return { status: 'error', error };
                }
            } finally {
                clearTimeout(timeoutId);
                session?.signal.removeEventListener('abort', onSessionCancel);
            }
        },
    );

    fieldSearchCache.set(cacheKey, {
        expiresAt: now + FIELD_SEARCH_CACHE_TTL_MS,
        promise: requestPromise,
        sessionId: session?.id,
    });

    return requestPromise;
};

type ResolveCategoryValueArgs = {
    filter: DashboardFilterRule;
    chain: CategoryChain;
    projectUuid: string;
    dashboardContext?: DashboardFilterContext;
    /**
     * 父级的**全部**选中值（用户刚切换父级时传入）。
     * - undefined：首次加载，用父级在链上当前的全部选中值
     * - 空数组：用户清空了父级（「任何值」）→ 链路断裂
     */
    parentValuesOverride?: string[];
    /**
     * 是否允许在「带级联的查询没有候选」时，再用不带级联的查询兜底一次。
     * 只用于恢复被误清空的筛选器（寻常路径不需要，避免请求翻倍）。
     */
    allowUnfilteredFallback?: boolean;
    /** 请求会话：会话被取消时放弃本次解析 */
    session?: CategoryRequestSession;
};

/**
 * 读取筛选器当前**全部**选中值（统一成字符串）；没有值时为空数组。
 *
 * 级联按全部选中值处理：多选的父级（一级类目同时选了 A、B）向下级联时条件是
 * `IN (A, B)`，只取 values[0] 会把 B 下面的候选全部丢掉。
 */
const getFilterCurrentValues = (filter: DashboardFilterRule): string[] =>
    (filter.values ?? [])
        .map((value) => String(value))
        // 空字符串视同没有值（与改造前一致）：不会拿 `IN ('')` 去查候选、
        // 清空时也不会被当成「仍有选中值」
        .filter((value) => value !== '');

/** 两个值列表是否完全一致（长度、顺序、内容） */
const isSameValueList = (a: string[], b: string[]): boolean =>
    a.length === b.length && a.every((value, index) => value === b[index]);

/* -------------------------------------------------------------------------- */
/*                              类目级联诊断日志                              */
/* -------------------------------------------------------------------------- */

/**
 * 筛选器摘要（诊断用）：只打印联动相关的关键字段
 */
const summarizeRule = (rule: DashboardFilterRule) => ({
    id: rule.id,
    fieldId: rule.target.fieldId,
    level: getCategoryLevel(rule) ?? null,
    parentFieldId: rule.parentFieldId ?? null,
    parentScope: rule.parentScope ?? null,
    parentTabUuid: rule.parentTabUuid ?? null,
    values: getFilterCurrentValues(rule),
    operator: rule.operator,
    disabled: rule.disabled ?? false,
});

/**
 * 链摘要（诊断用）：按链顺序打印每条规则及其作用域
 */
const summarizeChain = (chain: CategoryChain) =>
    chain.map((entry) => ({
        ...summarizeRule(entry.rule),
        scope: entry.location.scope,
        tabUuid: entry.location.tabUuid,
    }));

/**
 * 把筛选规则重映射到目标表的同名列。
 *
 * 类目看板的 dbt mart 通常是「同一套类目列在多个 mart 里冗余」的结构：
 * 例如 `group_cls2_insight_list` 与 `cls_insight_list` 都有 `cls_1..cls_4`。
 *
 * 后果：全局筛选器绑定的是 A mart 的字段（`group_cls2_insight_list_cls_1`），
 * 而子级类目在 B mart 上（`cls_insight_list_cls_2`）。直接把 A 的 fieldId
 * 传给 field/search，后端的 explore 里没有这个字段
 * （`findFieldByIdInExplore` 只在该 explore 及其 join 表里找）→ 条件被丢弃，
 * 返回未过滤的全集，前端按「当前值仍在候选里」保留旧值，
 * 表现为「配好父子绑定但联动无效」。
 *
 * 这里把 fieldId 改写成「子级表 + 同样的列名」。列名不存在时后端会丢弃并打
 * warning（`[field-search] Dropped filter field(s)...`），与改动前行为一致。
 */
const remapRuleToTable = (
    rule: DashboardFilterRule,
    targetTableName: string | undefined,
): DashboardFilterRule => {
    // 只重映射类目筛选器：跨 mart 冗余的是类目列（cls_1..cls_4）。
    // 日期 / 字符串等普通筛选器在各自表里的字段名并不对应，
    // 改写反而会构造出不存在或不等价的字段。
    if (!isCategoryField(rule)) return rule;

    const sourceTableName = rule.target.tableName;
    if (
        !targetTableName ||
        !sourceTableName ||
        sourceTableName === targetTableName
    ) {
        return rule;
    }

    const prefix = `${sourceTableName}_`;
    if (!rule.target.fieldId.startsWith(prefix)) return rule;

    const columnName = rule.target.fieldId.slice(prefix.length);
    if (!columnName) return rule;

    const remappedFieldId = `${targetTableName}_${columnName}`;
    logCategoryCascade('remapped filter to child table', {
        fromFieldId: rule.target.fieldId,
        toFieldId: remappedFieldId,
        values: rule.values ?? null,
    });

    return {
        ...rule,
        target: {
            ...rule.target,
            fieldId: remappedFieldId,
            tableName: targetTableName,
        },
    };
};

/**
 * 收集 field/search 级联条件：目标筛选器左侧已有值的规则（对齐下拉 getAutocompleteFilterGroup），
 * 并对父级类目应用 override（父级条件带上**全部**选中值）。
 */
const collectFieldSearchFilters = (
    chain: CategoryChain,
    child: CategoryChainEntry,
    parentValuesOverride?: string[],
): DashboardFilterRule[] | undefined => {
    const currentIndex = chain.findIndex(
        (entry) => entry.rule.id === child.rule.id,
    );
    const leftEntries = (
        currentIndex === -1 ? chain : chain.slice(0, currentIndex)
    ).filter(
        (entry) =>
            !entry.rule.disabled &&
            entry.rule.values !== undefined &&
            entry.rule.values.length > 0,
    );

    // 只有显式绑定父级筛选器的类目才参与父子联动（绑定的父级字段 + 作用域）
    const parentFieldId = getParentFieldId(child.rule);
    if (!parentFieldId) {
        return leftEntries.length > 0
            ? leftEntries.map((entry) => entry.rule)
            : undefined;
    }

    const parentEntry = findParentCategoryEntry(chain, child);

    if (!parentEntry) {
        // 父级不存在（被删除 / 绑定失效 / 成环被拒）→ 链路断裂
        return undefined;
    }

    // parentValuesOverride 有具体值（可为空数组）表示用户切换了父级
    // parentValuesOverride === undefined 表示首次加载，用父级当前的全部选中值
    // 父级即使还带 disabled 标记，只要当前有「确认选中的值」，也要作为级联条件：
    // 否则子级会退化成「不带父级条件」的查询，联动结果与类目层级对不上。
    const parentValues =
        parentValuesOverride ?? getFilterCurrentValues(parentEntry.rule);

    if (parentValues.length === 0) {
        // 父级没有值 → 链路断裂
        return undefined;
    }

    const childTableName = child.rule.target.tableName;

    // 只对「全局父级」做跨 mart 重映射。
    //
    // 原因：全局筛选器是在看板的全局筛选集合里授权的，它绑定的字段可能属于
    // 另一个 mart（例如 group_cls2_insight_list），而子级类目在 cls_insight_list 上。
    // 直接把全局的 fieldId 传给 field/search 会被后端丢弃（不在该 explore 里）。
    //
    // Tab 内部的父子绑定则保持原样：它们在同一个 Tab 里配置，
    // 字段本就可直接用于查询，改写反而可能把本来能用的条件改坏。
    const shouldRemapParent = parentEntry.location.scope === 'global';

    const parentRuleWithValues: DashboardFilterRule = {
        ...parentEntry.rule,
        // 父级条件带上**全部**选中值：EQUALS 多值会被编译成 IN (…)，
        // 子级候选 = 各选中父级下候选的并集（与下拉自动补全发送的条件一致）。
        // 只取第一个值会让其余选中值下的候选被整体丢弃。
        values: parentValues,
        operator: FilterOperator.EQUALS,
    };
    const parentRule: DashboardFilterRule = shouldRemapParent
        ? remapRuleToTable(parentRuleWithValues, childTableName)
        : parentRuleWithValues;

    const withoutParent = leftEntries.filter(
        (entry) => entry.rule.target.fieldId !== parentFieldId,
    );
    return [...withoutParent.map((entry) => entry.rule), parentRule];
};

/**
 * 该筛选器是否需要参与类目解析（初始化）。
 *
 * - 正常筛选器（未禁用）→ 需要
 * - 被禁用且有值 → 作者显式禁用，保留原样
 * - 被禁用且无值 → 旧版本「类目不存在就清空并禁用」留下的状态，需要重新解析并恢复
 */
const shouldResolveCategoryFilter = (
    filter: DashboardFilterRule,
    recoverableFilterIds?: Set<string>,
): boolean => {
    if (!filter.disabled) {
        return true;
    }
    return recoverableFilterIds?.has(filter.id) ?? false;
};

/**
 * 该筛选器是否参与父子联动。
 *
 * 联动的判断依据是「当前是否有确认选中的值」，而不是 disabled 标记本身：
 * - 有确认选中的值 → 参与。父级变了，子级必须跟着变；
 *   disabled 只说明「作者没配默认值」，若当前确实有选中的值（历史配置残留或
 *   用户在看板里选过），不能因此把联动丢掉，否则会出现「上级变了、下级没变」。
 * - 没有值 → 沿用初始化的语义：disabled（作者没配默认值）不参与、不发请求；
 *   未禁用（未设置默认值的控件）参与并按实际数据补齐。
 */
const shouldCascadeCategoryFilter = (
    filter: DashboardFilterRule,
    recoverableFilterIds?: Set<string>,
): boolean => {
    if (getFilterCurrentValues(filter).length > 0) {
        return true;
    }
    return shouldResolveCategoryFilter(filter, recoverableFilterIds);
};

/**
 * 按仓库实际类目解析筛选器值（field/search + 左侧筛选 + 父级 + dashboardSlug）
 *
 * 以底层表实际数据为准（按**全部**选中值逐个校验）：
 * - 当前选中的值在实际数据里 → 全部保留（顺序不变）
 * - 部分选中值不在实际数据里 → 只保留仍有效的那些
 * - 没有任何选中值有效（或原本就没有值）→ 重置为第一个有权限的类目
 * - 父级没有值（链路断裂）→ 清空当前值（避免带着失效值查询出空页面）
 * - 查询没有候选值 → keep（无法区分「表里没这个类目」与「行级过滤把行都过滤了」，保留原值）
 *   - 例外：被旧逻辑清空并禁用的筛选器（无值 + disabled）→ 用不带级联的查询恢复
 * - 请求失败 → error（无法判断，保留原值）
 */
const resolveCategoryFilterValueAsync = async ({
    filter,
    chain,
    projectUuid,
    dashboardContext,
    parentValuesOverride,
    allowUnfilteredFallback = false,
    session,
}: ResolveCategoryValueArgs): Promise<CategoryValueResolution> => {
    if (!isCategoryField(filter)) {
        return { status: 'keep', reason: 'no-candidates' };
    }

    const childEntry = chain.find((entry) => entry.rule.id === filter.id);
    const searchFilters = collectFieldSearchFilters(
        chain,
        childEntry ?? { rule: filter, location: GLOBAL_FILTER_LOCATION },
        parentValuesOverride,
    );
    // 配置了父级但父级无值时，collect 返回 undefined：链路断裂 → 清空当前级
    if (getParentFieldId(filter) && searchFilters === undefined) {
        return { status: 'clear', reason: 'parent-unresolved' };
    }

    const result = await fetchFieldSearchValues(
        projectUuid,
        filter.target.fieldId,
        filter.target.tableName,
        searchFilters,
        dashboardContext,
        session,
    );

    if (result.status === 'cancelled') {
        return { status: 'cancelled' };
    }

    if (result.status === 'error') {
        return { status: 'error', error: result.error };
    }

    const fieldValues = result.values;
    const currentValues = getFilterCurrentValues(filter);

    if (fieldValues.length === 0) {
        // 空结果：无法区分「底层表确实没有该类目」与「行级过滤把候选值都过滤了」。
        // 直接保留原值：清空会抹掉看板里已经保存的类目。
        // （不做「不带级联」的兜底查询：保留原值与兜底命中当前值的结果一致，
        //   兜底多出来的请求只会拖慢初始化。）
        if (allowUnfilteredFallback && currentValues.length === 0) {
            // 例外：被旧逻辑清空并禁用的筛选器需要恢复，
            // 此时用不带级联条件的查询再试一次（罕见路径，请求量可忽略）。
            const fallback = await fetchFieldSearchValues(
                projectUuid,
                filter.target.fieldId,
                filter.target.tableName,
                undefined,
                dashboardContext,
                session,
            );

            if (fallback.status === 'cancelled') {
                return { status: 'cancelled' };
            }

            if (fallback.status === 'error') {
                return { status: 'error', error: fallback.error };
            }

            if (fallback.values.length > 0) {
                return { status: 'resolved', values: [fallback.values[0]] };
            }
        }

        return { status: 'keep', reason: 'no-candidates' };
    }

    // 仍在候选里的选中值全部保留（顺序不变）：多选的子级不会被折叠成第一个值
    const keptValues = currentValues.filter((value) =>
        fieldValues.includes(value),
    );
    if (keptValues.length > 0) {
        return { status: 'resolved', values: keptValues };
    }

    return { status: 'resolved', values: [fieldValues[0]] };
};

const resolveBoundValuesAsync = async ({
    filter,
    chain,
    projectUuid,
    dashboardContext,
    parentValuesOverride,
    session,
}: {
    filter: DashboardFilterRule;
    chain: CategoryChain;
    projectUuid: string;
    dashboardContext?: DashboardFilterContext;
    /** 父级的全部选中值（语义同 ResolveCategoryValueArgs.parentValuesOverride） */
    parentValuesOverride?: string[];
    session?: CategoryRequestSession;
}): Promise<BoundValuesResolution> => {
    if (!isBoundValueFilter(filter)) {
        return { status: 'keep', reason: 'not-bound' };
    }

    // 「任何值」= 没有确认值：不主动收窄数据
    if (filter.disabled === true) {
        return { status: 'keep', reason: 'disabled' };
    }

    // 只处理能逐值校验的控件：等于（可多值）/ 包含
    if (
        filter.operator !== FilterOperator.EQUALS &&
        filter.operator !== FilterOperator.INCLUDE
    ) {
        return { status: 'keep', reason: 'unsupported-operator' };
    }

    // 「无值时隐藏关联图表」+ 当前有值：链路断裂 / 无候选时清空值，
    // 让隐藏判断（isFilterEmptyForTileVisibility）按「值型算子且值为空」隐藏图表。
    // 未开开关的筛选器保持原语义（保留原值）；已为空时也无需重复写入。
    const clearValuesWhenEmpty =
        filter.hideTilesWhenEmpty === true && (filter.values ?? []).length > 0;

    const entry = chain.find((candidate) => candidate.rule.id === filter.id);
    const searchFilters = collectFieldSearchFilters(
        chain,
        entry ?? { rule: filter, location: GLOBAL_FILTER_LOCATION },
        parentValuesOverride,
    );
    // 父级没有值：链路断裂。默认保留用户的值（否则切 Tab 会把作者默认值也消掉）；
    // 但开启了「无值时隐藏关联图表」的筛选器必须真正变空才能隐藏，故清空。
    if (searchFilters === undefined) {
        if (clearValuesWhenEmpty) {
            return { status: 'resolved', values: [] };
        }
        return { status: 'keep', reason: 'broken-chain' };
    }

    const result = await fetchFieldSearchValues(
        projectUuid,
        filter.target.fieldId,
        filter.target.tableName,
        searchFilters,
        dashboardContext,
        session,
    );

    if (result.status === 'cancelled') return { status: 'cancelled' };
    if (result.status === 'error') {
        return { status: 'error', error: result.error };
    }

    const candidates = result.values;
    if (candidates.length === 0) {
        // 空结果：无法区分「确实没数据」与「行级过滤把行都过滤了」。
        // 默认保留原值：宁可空图（明显）也不要乱填（隐蔽）；
        // 开启「无值时隐藏关联图表」时清空，由隐藏逻辑把图表整块藏掉。
        if (clearValuesWhenEmpty) {
            return { status: 'resolved', values: [] };
        }
        return { status: 'keep', reason: 'no-candidates' };
    }

    const currentValues = (filter.values ?? []).map((value) => String(value));
    const kept = currentValues.filter((value) => candidates.includes(value));

    // 数量 N = 当前选中的个数（最小 1）：多选「商品 5 个」天然还是 5 个
    const want = Math.max(currentValues.length, 1);
    const filled = [...kept];
    for (const candidate of candidates) {
        if (filled.length >= want) break;
        if (!filled.includes(candidate)) filled.push(candidate);
    }

    if (
        filled.length === currentValues.length &&
        filled.every((value, index) => value === currentValues[index])
    ) {
        return { status: 'keep', reason: 'unchanged' };
    }

    return { status: 'resolved', values: filled };
};

/* -------------------------------------------------------------------------- */
/*                「无值隐藏关联图表」的候选可用性探测（级联侧）                 */
/* -------------------------------------------------------------------------- */

/**
 * 候选可用性回调：入口解析结束后，对需要候选探测的筛选器上报最终结果。
 * 每个筛选器只回调一次：has / none；请求失败或被取消时回调 unknown。
 */
export type CandidateAvailabilityHandler = (info: {
    filterId: string;
    status: CandidateAvailabilityStatus;
    /** 探测所在作用域的 Tab uuid（undefined = 全局） */
    tabUuid?: string;
}) => void;

/**
 * 探测「任何值」筛选器在当前链下是否还有候选值（field/search，复用 5s 缓存）。
 *
 * 只探测、不写回：values / disabled 完全不动。
 * - 不需要探测（未开开关 / 非「任何值」/ 类目 / SQL 列 / 值型算子）→ 'unknown'
 * - 父链断裂（collectFieldSearchFilters 返回 undefined）→ 'none'
 * - 请求取消 / 失败 → 'unknown'（未知不隐藏，避免接口故障误藏图表）
 * - 有候选 → 'has'；无候选 → 'none'
 */
export const probeFilterCandidateAvailabilityAsync = async ({
    filter,
    chain,
    projectUuid,
    dashboardContext,
    session,
}: {
    filter: DashboardFilterRule;
    chain: CategoryChain;
    projectUuid: string;
    dashboardContext?: DashboardFilterContext;
    session?: CategoryRequestSession;
}): Promise<CandidateAvailabilityStatus> => {
    if (!needsCandidateProbe(filter)) {
        return 'unknown';
    }

    const entry = chain.find(
        (candidate) => candidate.rule.id === filter.id,
    ) ?? {
        rule: filter,
        location: GLOBAL_FILTER_LOCATION,
    };
    const searchFilters = collectFieldSearchFilters(chain, entry);
    // 未绑定父级的普通维度：左侧没有值不是「断链」，按无条件查询探测全集；
    // 只有显式绑定了父级（子系列等）时，undefined 才表示父链断裂 / 无候选。
    if (searchFilters === undefined && getParentFieldId(filter) !== null) {
        return 'none';
    }

    const result = await fetchFieldSearchValues(
        projectUuid,
        filter.target.fieldId,
        filter.target.tableName,
        searchFilters ?? [],
        dashboardContext,
        session,
    );

    if (result.status === 'cancelled' || result.status === 'error') {
        return 'unknown';
    }

    return result.values.length > 0 ? 'has' : 'none';
};

/**
 * 入口解析结束后串行探测各作用域链上需要候选探测的筛选器并回调。
 *
 * - 每个筛选器只回调一次最终结果（has / none；失败或取消 → unknown）
 * - 回调带上探测所在作用域的 tabUuid（undefined = 全局）；
 *   同一作用域内同一筛选器只探测一次（全局筛选器会进入各 Tab 的链，
 *   按作用域分别上报；重复请求命中 5s 缓存，不会多打仓库）
 * - 每次探测前检查会话：取消后不再发请求、不再回调
 * - 未提供回调时直接跳过：纯探测没有意义，也不该多发请求
 */
const reportCandidateAvailabilityAsync = async ({
    scopes,
    projectUuid,
    dashboardContext,
    session,
    onCandidateAvailability,
}: {
    scopes: { chain: CategoryChain; tabUuid: string | undefined }[];
    projectUuid: string;
    dashboardContext?: DashboardFilterContext;
    session?: CategoryRequestSession;
    onCandidateAvailability?: CandidateAvailabilityHandler;
}): Promise<void> => {
    if (!onCandidateAvailability) return;

    const reported = new Set<string>();
    for (const { chain, tabUuid } of scopes) {
        for (const entry of chain) {
            if (!needsCandidateProbe(entry.rule)) continue;
            const reportKey = `${tabUuid ?? 'global'}:${entry.rule.id}`;
            if (reported.has(reportKey)) continue;
            if (session?.isCancelled()) return;
            reported.add(reportKey);

            const status = await probeFilterCandidateAvailabilityAsync({
                filter: entry.rule,
                chain,
                projectUuid,
                dashboardContext,
                session,
            });
            // 会话在 await 期间被更新的操作取代：旧会话的结果（含 cancelled
            // → unknown）不得写回，否则会清掉新会话已经落地的 has/none。
            if (session?.isCancelled()) return;
            onCandidateAvailability({
                filterId: entry.rule.id,
                status,
                tabUuid,
            });
        }
    }
};

/**
 * 按类目层级（1 → 4）排序类目筛选器。
 * 重置时必须先处理父级（一级类目），子级才能基于新的父级值重新解析。
 */
const sortCategoryFiltersByLevel = (
    filters: DashboardFilters,
): DashboardFilterRule[] =>
    filters.dimensions
        .filter((filter) => isCategoryField(filter))
        .sort(
            (a, b) => (getCategoryLevel(a) ?? 0) - (getCategoryLevel(b) ?? 0),
        );

/**
 * 把「绑定父级的普通维度」按父子关系排序：父级先处理。
 *
 * 类目本身已经按 categoryLevel 排序，但普通维度没有层级（集团 → 品牌 → 商品），
 * 只能按 parentFieldId 拓扑排序。同层/无父子关系的保持原顺序。
 */
const sortChainParentsFirst = (
    entries: CategoryChainEntry[],
): CategoryChainEntry[] => {
    const pending = [...entries];
    const result: CategoryChainEntry[] = [];

    while (pending.length > 0) {
        const nextIndex = pending.findIndex((entry) => {
            const parentFieldId = getParentFieldId(entry.rule);
            if (!parentFieldId) return true;
            // 父级还留在 pending 里 → 先处理父级
            return !pending.some(
                (other) =>
                    other !== entry &&
                    other.rule.target.fieldId === parentFieldId,
            );
        });

        // 找不到可处理的（成环）→ 保持剩余顺序，交给运行时按「链路断裂」处理
        if (nextIndex === -1) {
            result.push(...pending);
            break;
        }

        const [next] = pending.splice(nextIndex, 1);
        result.push(next);
    }

    return result;
};

const replaceRuleInChain = (
    chain: CategoryChain,
    ruleId: string,
    nextRule: DashboardFilterRule,
): CategoryChain =>
    chain.map((entry) =>
        entry.rule.id === ruleId ? { ...entry, rule: nextRule } : entry,
    );

const replaceRuleInFilters = (
    filters: DashboardFilters,
    ruleId: string,
    nextRule: DashboardFilterRule,
): DashboardFilters => ({
    ...filters,
    dimensions: filters.dimensions.map((dimension) =>
        dimension.id === ruleId ? nextRule : dimension,
    ),
});

/**
 * 类目解析结果异常（请求失败或没有候选值）的上下文信息
 */
export type CategoryResolutionIssue = {
    /** 异常类型：error = 请求失败；no-candidates = 没有候选值 */
    kind: 'error' | 'no-candidates';
    /** 出问题的筛选器 id */
    filterId: string;
    /** 出问题的字段 id */
    fieldId: string;
    /** 异常发生的阶段 */
    phase: 'init' | 'cascade';
    /** 所属作用域（'global' 或 Tab uuid） */
    scope: string;
    /** 原始错误（kind === 'error' 时有值） */
    error?: unknown;
};

/**
 * 类目解析异常回调：解析失败时前端会保留原值，
 * 必须把失败暴露给用户，否则表现为「联动没生效」却没有任何提示。
 */
export type CategoryResolutionIssueHandler = (
    issue: CategoryResolutionIssue,
) => void;

/**
 * 联动上下文
 */
type CascadeContext = {
    projectUuid: string;
    dashboardContext?: DashboardFilterContext;
    recoverableFilterIds: Set<string>;
    /** 只有返回 true 的规则才允许被写回（用于限定作用域） */
    canUpdate: (entry: CategoryChainEntry) => boolean;
    /** 请求会话：会话被取消时放弃本次联动 */
    session?: CategoryRequestSession;
    /** 解析异常回调（用于提示用户） */
    onResolutionIssue?: CategoryResolutionIssueHandler;
    /** 绑定字段的值被自动调整时回调（用于 pill 标记） */
    onValuesAutoAdjusted?: (info: {
        filterId: string;
        fieldId: string;
        previousValues: string[];
        nextValues: string[];
    }) => void;
};

/**
 * 找出某个规则在链上的直接子级
 */
/**
 * 找出某个规则在链上的直接子级。
 *
 * 子级包括：
 * - 类目筛选器（cls_1 → cls_2 …）
 * - 绑定了父级的普通维度（集团 / 品牌 / 包装类型 / 商品名称…）
 */
const getChildEntries = (
    chain: CategoryChain,
    parent: CategoryChainEntry,
): CategoryChainEntry[] =>
    chain.filter((entry) => {
        if (!isCategoryField(entry.rule) && !isBoundValueFilter(entry.rule)) {
            return false;
        }
        // 只有显式绑定父级筛选器的字段才是子级
        const resolvedParent = findParentCategoryEntry(chain, entry);
        return resolvedParent?.rule.id === parent.rule.id;
    });

/**
 * 诊断：链上某个规则识别到的父级（用于排查父子绑定是否生效）
 */
const logParentResolution = (
    chain: CategoryChain,
    parent: CategoryChainEntry,
): void => {
    const children = chain
        .filter((entry) => isCategoryField(entry.rule))
        .map((entry) => ({
            child: summarizeRule(entry.rule),
            resolvedParentFieldId:
                findParentCategoryEntry(chain, entry)?.rule.target.fieldId ??
                null,
            resolvedParentScope:
                findParentCategoryEntry(chain, entry)?.location.scope ?? null,
            isChildOfGivenParent:
                findParentCategoryEntry(chain, entry)?.rule.id ===
                parent.rule.id,
        }));
    logCategoryCascade('parent resolution', {
        parent: summarizeRule(parent.rule),
        parentScope: parent.location.scope,
        parentTabUuid: parent.location.tabUuid,
        candidates: children,
    });
};

/**
 * 清空某个规则的所有后代（链路断裂时调用）
 */
const clearDescendantsAsync = async (
    chain: CategoryChain,
    parent: CategoryChainEntry,
    ctx: CascadeContext,
): Promise<{ chain: CategoryChain; hasChanges: boolean }> => {
    let currentChain = chain;
    let hasChanges = false;

    for (const child of getChildEntries(currentChain, parent)) {
        const currentChild =
            currentChain.find((entry) => entry.rule.id === child.rule.id) ??
            child;

        // 绑定父级的普通维度（集团/品牌/商品名称…）在「父级断链」时**保留原值**：
        // 它们的取值不代表层级语义，清空只会让用户丢掉自己选过的值。
        if (isBoundValueFilter(currentChild.rule)) {
            continue;
        }

        if (
            ctx.canUpdate(currentChild) &&
            currentChild.rule.values !== undefined &&
            currentChild.rule.values.length > 0
        ) {
            currentChain = replaceRuleInChain(
                currentChain,
                currentChild.rule.id,
                {
                    ...currentChild.rule,
                    values: [],
                },
            );
            hasChanges = true;
        }

        const sub = await clearDescendantsAsync(
            currentChain,
            currentChild,
            ctx,
        );
        currentChain = sub.chain;
        hasChanges = hasChanges || sub.hasChanges;
    }

    return { chain: currentChain, hasChanges };
};

/**
 * 诊断：链上每条「可能参与父子联动」的规则与当前父级的匹配情况。
 * 用于回答「为什么这个父级没有子级」。
 */
const describeChainChildMatches = (
    chain: CategoryChain,
    parent: CategoryChainEntry,
) =>
    chain
        .filter(
            (entry) =>
                isCategoryField(entry.rule) ||
                getParentFieldId(entry.rule) !== null,
        )
        .map((entry) => {
            if (!isCategoryField(entry.rule)) {
                return {
                    ...summarizeRule(entry.rule),
                    match: 'notCategory',
                };
            }
            const parentFieldId = getParentFieldId(entry.rule);
            if (!parentFieldId) {
                return {
                    ...summarizeRule(entry.rule),
                    match: 'noParentFieldId',
                };
            }
            const resolved = findParentCategoryEntry(chain, entry);
            if (!resolved) {
                return {
                    ...summarizeRule(entry.rule),
                    match: 'parentNotFound',
                };
            }
            if (resolved.rule.id !== parent.rule.id) {
                return {
                    ...summarizeRule(entry.rule),
                    match: 'scopeMismatch',
                    resolvedParentFieldId: resolved.rule.target.fieldId,
                    resolvedParentScope: resolved.location.scope,
                    resolvedParentTabUuid: resolved.location.tabUuid,
                };
            }
            return {
                ...summarizeRule(entry.rule),
                match: 'child',
            };
        });

/**
 * 父改子联动（链上）：父改子时按 field/search 实际类目纠正选中值；
 * 链路断裂（中间某级没有值）时清空更下级，避免带着失效值查询出空页面。
 *
 * `parentValues` 是父级**变更后的全部选中值**（空数组 = 没有值 / 被清空）：
 * 按全部选中值向下级联，多选父级（一级类目选了 A、B）的条件是 `IN (A, B)`。
 */
const cascadeChildrenAsync = async (
    chain: CategoryChain,
    parentEntry: CategoryChainEntry,
    parentValues: string[],
    ctx: CascadeContext,
): Promise<{
    chain: CategoryChain;
    hasChanges: boolean;
    cancelled: boolean;
}> => {
    let currentChain = chain;
    let hasChanges = false;

    logParentResolution(currentChain, parentEntry);

    const childEntries = getChildEntries(chain, parentEntry);
    if (childEntries.length === 0) {
        // 链上没有识别到子级：把每条规则的匹配情况写清楚，
        // 便于定位「绑定了但没联动」到底卡在哪一步
        logCategoryCascade('no category children found for parent', {
            parent: summarizeRule(parentEntry.rule),
            parentScope: parentEntry.location.scope,
            parentTabUuid: parentEntry.location.tabUuid,
            candidates: describeChainChildMatches(chain, parentEntry),
        });
    }

    for (const originalChild of childEntries) {
        logCategoryCascade('cascade child detected', {
            parent: summarizeRule(parentEntry.rule),
            parentValues,
            child: summarizeRule(originalChild.rule),
            childScope: originalChild.location.scope,
            childTabUuid: originalChild.location.tabUuid,
        });
        // 操作已被新操作取代：立即放弃，不再发请求
        if (ctx.session?.isCancelled()) {
            return { chain: currentChain, hasChanges: false, cancelled: true };
        }

        const child =
            currentChain.find(
                (entry) => entry.rule.id === originalChild.rule.id,
            ) ?? originalChild;

        if (!isCategoryField(child.rule)) {
            if (!isBoundValueFilter(child.rule)) continue;

            // 绑定父级的普通维度：按候选值校验/补齐（支持多选）
            if (!ctx.canUpdate(child)) continue;
            if (
                !shouldCascadeCategoryFilter(
                    child.rule,
                    ctx.recoverableFilterIds,
                )
            ) {
                logCategoryCascade('skip bound values: no confirmed value', {
                    child: summarizeRule(child.rule),
                    parent: summarizeRule(parentEntry.rule),
                });
                continue;
            }

            const boundResolution = await resolveBoundValuesAsync({
                filter: child.rule,
                chain: currentChain,
                projectUuid: ctx.projectUuid,
                dashboardContext: ctx.dashboardContext,
                parentValuesOverride: parentValues,
                session: ctx.session,
            });

            logCategoryCascade('bound values resolved', {
                child: summarizeRule(child.rule),
                parent: summarizeRule(parentEntry.rule),
                parentValues,
                status: boundResolution.status,
                reason:
                    'reason' in boundResolution
                        ? boundResolution.reason
                        : undefined,
                values:
                    boundResolution.status === 'resolved'
                        ? boundResolution.values
                        : undefined,
            });

            if (boundResolution.status === 'cancelled') {
                return {
                    chain: currentChain,
                    hasChanges: false,
                    cancelled: true,
                };
            }
            if (boundResolution.status === 'error') {
                logCategorySearchError(
                    `Failed to cascade bound filter ${child.rule.target.fieldId}, keeping current value`,
                    boundResolution.error,
                );
                ctx.onResolutionIssue?.({
                    kind: 'error',
                    filterId: child.rule.id,
                    fieldId: child.rule.target.fieldId,
                    phase: 'cascade',
                    scope: getLocationScopeLabel(child.location),
                    error: boundResolution.error,
                });
                continue;
            }
            if (boundResolution.status === 'keep') {
                // 无法判断这一级：保留当前值，但下级仍要按这个值重新解析
                // （否则「集团变了、品牌保留旧值」时，商品会一直停在更早的状态）
                const keptValues = getFilterCurrentValues(child.rule);
                const childResult = await cascadeChildrenAsync(
                    currentChain,
                    child,
                    keptValues,
                    ctx,
                );
                currentChain = childResult.chain;
                hasChanges = hasChanges || childResult.hasChanges;
                if (childResult.cancelled) {
                    return {
                        chain: currentChain,
                        hasChanges: false,
                        cancelled: true,
                    };
                }
                continue;
            }

            const appliedBoundChild: DashboardFilterRule = {
                ...child.rule,
                values: boundResolution.values,
                disabled: false,
            };
            currentChain = replaceRuleInChain(
                currentChain,
                child.rule.id,
                appliedBoundChild,
            );
            hasChanges = true;
            ctx.onValuesAutoAdjusted?.({
                filterId: child.rule.id,
                fieldId: child.rule.target.fieldId,
                previousValues: (child.rule.values ?? []).map((value) =>
                    String(value),
                ),
                nextValues: boundResolution.values,
            });

            // 继续向下：普通维度之间也能成链（类目 → 集团 → 品牌 → 商品），
            // 品牌的值变了，商品必须按新品牌重算。
            // 带**全部**解析后的值向下：集团多选时品牌按「集团 IN (…)」重算。
            const boundChildResult = await cascadeChildrenAsync(
                currentChain,
                { ...child, rule: appliedBoundChild },
                getFilterCurrentValues(appliedBoundChild),
                ctx,
            );
            currentChain = boundChildResult.chain;
            hasChanges = hasChanges || boundChildResult.hasChanges;
            if (boundChildResult.cancelled) {
                return {
                    chain: currentChain,
                    hasChanges: false,
                    cancelled: true,
                };
            }
            continue;
        }

        // 如果 operator 不是默认的 EQUALS，说明用户手动修改过，保留用户的设置
        if (child.rule.operator !== FilterOperator.EQUALS) {
            logCategoryCascade('skip cascade: operator is not EQUALS', {
                child: summarizeRule(child.rule),
                childOperator: child.rule.operator,
                parent: summarizeRule(parentEntry.rule),
            });
            continue;
        }

        // 联动的判断依据是「当前是否有确认选中的值」：
        // 有选中值就必须跟着父级联动（disabled 只说明作者没配默认值，
        // 用户自己筛过值就应当跟随）；
        // 没有值 → 不参与联动，保持「任何值」。
        if (
            !shouldCascadeCategoryFilter(child.rule, ctx.recoverableFilterIds)
        ) {
            logCategoryCascade('skip cascade: no confirmed value', {
                child: summarizeRule(child.rule),
                parent: summarizeRule(parentEntry.rule),
            });
            // 断链：当前级没有值（被禁用）→ 后代失去依据 → 清空后代
            // eslint-disable-next-line no-console
            console.debug(
                `[categoryFilters] Skip cascading ${child.rule.target.fieldId}: no confirmed value (disabled), descendants will be cleared`,
            );
            const cleared = await clearDescendantsAsync(
                currentChain,
                child,
                ctx,
            );
            currentChain = cleared.chain;
            hasChanges = hasChanges || cleared.hasChanges;
            continue;
        }

        if (!ctx.canUpdate(child)) {
            // 不属于当前作用域（例如 Tab 链上的全局父级）：
            // 不改它的值，但需要继续向下级联（全局二级 → Tab 三级）
            const childValues = getFilterCurrentValues(child.rule);
            const childResult = await cascadeChildrenAsync(
                currentChain,
                child,
                childValues,
                ctx,
            );
            currentChain = childResult.chain;
            hasChanges = hasChanges || childResult.hasChanges;
            if (childResult.cancelled) {
                return {
                    chain: currentChain,
                    hasChanges: false,
                    cancelled: true,
                };
            }
            continue;
        }

        const resolution = await resolveCategoryFilterValueAsync({
            filter: child.rule,
            chain: currentChain,
            projectUuid: ctx.projectUuid,
            dashboardContext: ctx.dashboardContext,
            parentValuesOverride: parentValues,
            session: ctx.session,
        });

        logCategoryCascade('cascade child resolved', {
            child: summarizeRule(child.rule),
            parent: summarizeRule(parentEntry.rule),
            parentValues,
            status: resolution.status,
            reason: 'reason' in resolution ? resolution.reason : undefined,
            resolvedValues:
                resolution.status === 'resolved'
                    ? resolution.values
                    : undefined,
        });

        if (resolution.status === 'cancelled') {
            // 已被新操作取代：放弃本次联动（不写回）
            return { chain: currentChain, hasChanges: false, cancelled: true };
        }

        if (resolution.status === 'error') {
            // 请求失败：无法判断，保留子级当前值
            logCategorySearchError(
                `Failed to cascade category filter ${child.rule.target.fieldId}, keeping current value`,
                resolution.error,
            );
            ctx.onResolutionIssue?.({
                kind: 'error',
                filterId: child.rule.id,
                fieldId: child.rule.target.fieldId,
                phase: 'cascade',
                scope: getLocationScopeLabel(child.location),
                error: resolution.error,
            });
            const childResult = await cascadeChildrenAsync(
                currentChain,
                child,
                getFilterCurrentValues(child.rule),
                ctx,
            );
            currentChain = childResult.chain;
            hasChanges = hasChanges || childResult.hasChanges;
            if (childResult.cancelled) {
                return {
                    chain: currentChain,
                    hasChanges: false,
                    cancelled: true,
                };
            }
            continue;
        }

        if (resolution.status === 'keep') {
            // 无法判断类目是否存在：保留子级当前值，并按当前值继续向下级联
            const keptValues = getFilterCurrentValues(child.rule);

            // 父级刚变过却拿不到候选值 → 子级保留旧值，表现为「联动没生效」，
            // 明确告知用户原因（初始化阶段不提示：空结果在首屏很常见）。
            ctx.onResolutionIssue?.({
                kind: 'no-candidates',
                filterId: child.rule.id,
                fieldId: child.rule.target.fieldId,
                phase: 'cascade',
                scope: getLocationScopeLabel(child.location),
            });

            const childResult = await cascadeChildrenAsync(
                currentChain,
                child,
                keptValues,
                ctx,
            );
            currentChain = childResult.chain;
            hasChanges = hasChanges || childResult.hasChanges;
            if (childResult.cancelled) {
                return {
                    chain: currentChain,
                    hasChanges: false,
                    cancelled: true,
                };
            }
            continue;
        }

        if (resolution.status === 'clear') {
            // 父级没有值 → 当前级清空，更下级一起清空
            const clearedRule: DashboardFilterRule = {
                ...child.rule,
                values: [],
            };
            currentChain = replaceRuleInChain(
                currentChain,
                child.rule.id,
                clearedRule,
            );
            hasChanges = true;

            const cleared = await clearDescendantsAsync(
                currentChain,
                { ...child, rule: clearedRule },
                ctx,
            );
            currentChain = cleared.chain;
            hasChanges = hasChanges || cleared.hasChanges;
            continue;
        }

        // 联动后的全部选中值：仍在候选里的原值（顺序不变），或第一个有权限的类目
        const resolvedValues = resolution.values;

        const currentValues = getFilterCurrentValues(child.rule);
        const wasCleared = child.rule.disabled === true;

        let appliedRule = child.rule;
        if (!isSameValueList(currentValues, resolvedValues) || wasCleared) {
            appliedRule = {
                ...child.rule,
                values: resolvedValues,
                operator: FilterOperator.EQUALS,
                // 旧版本把「类目不存在」的筛选器清空并禁用，这里恢复成可用状态；
                // 有确认选中的值时同样适用：值是实际选中的，筛选器应当生效
                ...(wasCleared ? { disabled: false } : {}),
            };

            currentChain = replaceRuleInChain(
                currentChain,
                child.rule.id,
                appliedRule,
            );
            hasChanges = true;

            // 诊断日志：联动是否生效、值改成了什么
            // eslint-disable-next-line no-console
            console.debug(
                `[categoryFilters] Cascaded ${child.rule.target.fieldId}: ${
                    currentValues.length > 0 ? currentValues.join(',') : 'any'
                } → ${resolvedValues.join(',')}`,
            );
        }

        const childResult = await cascadeChildrenAsync(
            currentChain,
            { ...child, rule: appliedRule },
            resolvedValues,
            ctx,
        );
        currentChain = childResult.chain;
        hasChanges = hasChanges || childResult.hasChanges;
        if (childResult.cancelled) {
            return { chain: currentChain, hasChanges: false, cancelled: true };
        }
    }

    return { chain: currentChain, hasChanges, cancelled: false };
};

/**
 * 异步初始化类目筛选器：以底层表实际数据为准（按**全部**选中值逐个校验）
 * - 当前选中的值都在实际数据里 → 全部保留
 * - 部分选中值不在实际数据里 → 只保留仍有效的那些（不补齐）
 * - 没有任何选中值有效 → 重置为第一个有权限的类目（并按一级→四级顺序联动子级）
 * - 父级没有值（链路断裂）→ 清空当前值，并继续清空更下级
 * - 查询没有候选值 → 保留原值（无法区分「表里没这个类目」与「行级过滤把行都过滤了」，
 *   清空会直接抹掉看板里已经保存的类目）
 * - 请求失败 → 保留原值（无法判断，不改变用户筛选语义）
 *
 * `skipFilterIds` 用于跳过用户刚刚手动改过的筛选器：用户的显式选择优先，
 * 不能被随后的自动解析覆盖。
 *
 * `onlyFilterIds` 用于限定本次只处理这些筛选器（跨 Tab 继承后的接收方只处理
 * 被继承那一级的**后代**，不再重复校验祖先，否则每次继承都会多出
 * 「Tab 数 × 祖先数」次仓库查询）。
 *
 * `scope.chain` 用于跨作用域解析（Tab 筛选器绑定全局父级）：
 * 父级查找与「左侧条件」都基于链（全局在前、Tab 在后）。
 */
export const initializeCategoryFiltersAsync = async (
    filters: DashboardFilters,
    projectUuid: string,
    dashboardContext?: DashboardFilterContext,
    options?: {
        skipFilterIds?: string[];
        onlyFilterIds?: string[];
        recoverableFilterIds?: string[];
        scope?: {
            location: CategoryFilterLocation;
            chain: CategoryChain;
        };
        /** 请求会话：会话被取消时放弃本次初始化（不写回） */
        session?: CategoryRequestSession;
        /** 解析异常回调：请求失败时保留原值，需要提示用户 */
        onResolutionIssue?: CategoryResolutionIssueHandler;
        /** 绑定字段的值被自动调整时回调（用于 pill 标记） */
        onValuesAutoAdjusted?: (info: {
            filterId: string;
            fieldId: string;
            previousValues: string[];
            nextValues: string[];
        }) => void;
        /** 候选可用性探测回调（「任何值」+ 无值隐藏图表 的筛选器，解析结束后上报） */
        onCandidateAvailability?: CandidateAvailabilityHandler;
    },
): Promise<DashboardFilters> => {
    let workingFilters = filters;
    let hasChanges = false;
    const skipFilterIds = new Set(options?.skipFilterIds ?? []);
    const onlyFilterIds = options?.onlyFilterIds
        ? new Set(options.onlyFilterIds)
        : null;
    const recoverableFilterIds = new Set(options?.recoverableFilterIds ?? []);

    const location = options?.scope?.location ?? GLOBAL_FILTER_LOCATION;
    let workingChain: CategoryChain = (
        options?.scope?.chain ??
        buildCategoryChainFromFilters(filters, location)
    ).map((entry) => ({ ...entry, rule: { ...entry.rule } }));

    // 同步本作用域的规则：调用方可能先做了级联，再用级联后的结果重新解析，
    // 链里的旧值必须以传入的筛选器为准。
    workingChain = workingChain.map((entry) => {
        if (!isSameCategoryLocation(entry.location, location)) return entry;
        const rule = filters.dimensions.find((d) => d.id === entry.rule.id);
        return rule ? { ...entry, rule: { ...rule } } : entry;
    });

    // 按层级顺序（一级 → 四级）处理，保证父级先重置，子级再基于新父级值解析
    for (const filter of sortCategoryFiltersByLevel(filters)) {
        if (options?.session?.isCancelled()) {
            // 已被新操作取代：放弃本次初始化
            return filters;
        }
        if (!isCategoryField(filter) || skipFilterIds.has(filter.id)) {
            continue;
        }
        if (onlyFilterIds && !onlyFilterIds.has(filter.id)) {
            continue;
        }

        const currentFilter =
            workingFilters.dimensions.find((d) => d.id === filter.id) ?? filter;

        // 如果用户手动修改过 operator（如 NOT_NULL, NULL），保留用户的设置
        if (currentFilter.operator !== FilterOperator.EQUALS) {
            continue;
        }

        // 被禁用的筛选器不参与自动赋值（沿用既有语义：禁用 = 没有配置默认值）。
        // 只有被旧逻辑误清空、且服务端仍保存着原值的筛选器才恢复。
        if (!shouldResolveCategoryFilter(currentFilter, recoverableFilterIds)) {
            // 被禁用但仍有确认选中的值 → 这一级依然是有效的链路，不能清空后代
            if (getFilterCurrentValues(currentFilter).length > 0) {
                continue;
            }
            // 被禁用且没有值：链路在这一级断开 → 更下级（子类目）失去依据
            const cleared = await clearDescendantsAsync(
                workingChain,
                {
                    rule: currentFilter,
                    location,
                },
                {
                    projectUuid,
                    dashboardContext,
                    recoverableFilterIds,
                    canUpdate: (entry) =>
                        isSameCategoryLocation(entry.location, location),
                },
            );
            workingChain = cleared.chain;
            if (cleared.hasChanges) {
                hasChanges = true;
                workingFilters = getScopeFiltersFromChain(
                    workingChain,
                    location,
                    workingFilters,
                );
            }
            continue;
        }

        const resolution = await resolveCategoryFilterValueAsync({
            filter: currentFilter,
            chain: workingChain,
            projectUuid,
            dashboardContext,
            allowUnfilteredFallback: recoverableFilterIds.has(filter.id),
            session: options?.session,
        });

        if (resolution.status === 'cancelled') {
            // 已被新操作取代：放弃本次初始化，不写回
            return filters;
        }

        if (resolution.status === 'error') {
            // 请求失败：无法判断当前值是否有效，保留原值
            logCategorySearchError(
                `Failed to resolve category filter ${currentFilter.target.fieldId}, keeping current value`,
                resolution.error,
            );
            options?.onResolutionIssue?.({
                kind: 'error',
                filterId: currentFilter.id,
                fieldId: currentFilter.target.fieldId,
                phase: 'init',
                scope: getLocationScopeLabel(location),
                error: resolution.error,
            });
            continue;
        }

        if (resolution.status === 'keep') {
            // 无法判断类目是否存在：保留当前值，不清空、不禁用
            // eslint-disable-next-line no-console
            console.warn(
                `[categoryFilters] Could not confirm category filter ${currentFilter.target.fieldId} (${resolution.reason}), keeping current value`,
            );
            continue;
        }

        if (resolution.status === 'clear') {
            // 链路断裂（父级没有值）：清空当前级 → 更下级也要清空
            const clearedRule: DashboardFilterRule = {
                ...currentFilter,
                values: [],
            };
            const cleared = await clearDescendantsAsync(
                replaceRuleInChain(workingChain, currentFilter.id, clearedRule),
                {
                    rule: clearedRule,
                    location,
                },
                {
                    projectUuid,
                    dashboardContext,
                    recoverableFilterIds,
                    canUpdate: (entry) =>
                        isSameCategoryLocation(entry.location, location),
                },
            );
            workingChain = cleared.chain;
            hasChanges = true;
            workingFilters = getScopeFiltersFromChain(
                workingChain,
                location,
                workingFilters,
            );
            continue;
        }

        // 解析后的全部选中值：仍在候选里的原值（顺序不变），或第一个有权限的类目
        const resolvedValues = resolution.values;

        const currentValues = getFilterCurrentValues(currentFilter);
        const wasCleared = currentFilter.disabled === true;
        if (isSameValueList(currentValues, resolvedValues) && !wasCleared) {
            continue;
        }

        hasChanges = true;
        const updatedFilter: DashboardFilterRule = {
            ...currentFilter,
            values: resolvedValues,
            operator: FilterOperator.EQUALS,
            // 旧版本把「类目不存在」的筛选器清空并禁用，这里恢复成可用状态
            ...(wasCleared ? { disabled: false } : {}),
        };

        workingChain = replaceRuleInChain(
            workingChain,
            currentFilter.id,
            updatedFilter,
        );
        workingFilters = replaceRuleInFilters(
            workingFilters,
            currentFilter.id,
            updatedFilter,
        );
    }

    // 绑定父级的普通维度（集团 / 品牌 / 包装类型 / 商品名称…）
    // 必须在类目解析完成之后：它们的候选值依赖父级的当前值。
    // 普通维度之间没有层级，按 parentFieldId 拓扑排序（父级先解析），只跑一轮。
    const boundEntries = sortChainParentsFirst(
        workingChain.filter((entry) => isBoundValueFilter(entry.rule)),
    );
    for (const entry of boundEntries) {
        if (options?.session?.isCancelled()) return filters;

        const boundFilter = entry.rule;
        if (!isBoundValueFilter(boundFilter)) continue;
        // 只解析本作用域的绑定字段：Tab init 的链里包含全局筛选器，
        // 全局绑定字段由全局 init 解析（在这里再查一次纯属浪费且写回是 no-op）。
        if (!isSameCategoryLocation(entry.location, location)) continue;
        if (skipFilterIds.has(boundFilter.id)) continue;
        if (onlyFilterIds && !onlyFilterIds.has(boundFilter.id)) continue;

        const currentBoundFilter =
            workingFilters.dimensions.find(
                (filter) => filter.id === boundFilter.id,
            ) ?? boundFilter;

        const boundResolution = await resolveBoundValuesAsync({
            filter: currentBoundFilter,
            chain: workingChain,
            projectUuid,
            dashboardContext,
            session: options?.session,
        });

        logCategoryCascade('bound values init', {
            filter: summarizeRule(currentBoundFilter),
            status: boundResolution.status,
            reason:
                'reason' in boundResolution
                    ? boundResolution.reason
                    : undefined,
            values:
                boundResolution.status === 'resolved'
                    ? boundResolution.values
                    : undefined,
        });

        if (boundResolution.status === 'cancelled') return filters;
        if (boundResolution.status === 'error') {
            logCategorySearchError(
                `Failed to resolve bound filter ${currentBoundFilter.target.fieldId}, keeping current value`,
                boundResolution.error,
            );
            options?.onResolutionIssue?.({
                kind: 'error',
                filterId: currentBoundFilter.id,
                fieldId: currentBoundFilter.target.fieldId,
                phase: 'init',
                scope: getLocationScopeLabel(location),
                error: boundResolution.error,
            });
            continue;
        }
        if (boundResolution.status === 'keep') continue;

        const previousValues = (currentBoundFilter.values ?? []).map((value) =>
            String(value),
        );
        const updatedBoundFilter: DashboardFilterRule = {
            ...currentBoundFilter,
            values: boundResolution.values,
            disabled: false,
        };

        workingChain = replaceRuleInChain(
            workingChain,
            currentBoundFilter.id,
            updatedBoundFilter,
        );
        workingFilters = replaceRuleInFilters(
            workingFilters,
            currentBoundFilter.id,
            updatedBoundFilter,
        );
        hasChanges = true;

        options?.onValuesAutoAdjusted?.({
            filterId: currentBoundFilter.id,
            fieldId: currentBoundFilter.target.fieldId,
            previousValues,
            nextValues: boundResolution.values,
        });
    }

    // 解析结束后探测候选可用性（即使没有任何写入也要探测：首次解析就需要隐藏判断）。
    // 会话被取消时上面的早退不会走到这里（cancelled 直接返回前不探测）。
    await reportCandidateAvailabilityAsync({
        scopes: [
            { chain: workingChain, tabUuid: location.tabUuid ?? undefined },
        ],
        projectUuid,
        dashboardContext,
        session: options?.session,
        onCandidateAvailability: options?.onCandidateAvailability,
    });

    if (!hasChanges) return filters;
    return workingFilters;
};

/**
 * 异步处理类目筛选器联动：父改子时按 field/search 实际类目纠正选中值
 *
 * 只更新传入作用域（filters）里的规则；跨作用域的父级查找通过 `scope.chain` 完成。
 *
 * `newValues` 是触发联动的筛选器**变更后的全部选中值**（空数组 = 被清空成「任何值」）：
 * 按全部选中值向下级联，多选父级（一级类目选了 A、B）的条件是 `IN (A, B)`。
 */
export const updateCategoryFilterCascadeAsync = async (
    filters: DashboardFilters,
    changedFilter: DashboardFilterRule,
    newValues: string[],
    projectUuid: string,
    dashboardContext?: DashboardFilterContext,
    options?: {
        recoverableFilterIds?: string[];
        scope?: {
            location: CategoryFilterLocation;
            chain: CategoryChain;
        };
        /** 请求会话：会话被取消时放弃本次联动（不写回） */
        session?: CategoryRequestSession;
        /** 解析异常回调：请求失败时保留原值，需要提示用户 */
        onResolutionIssue?: CategoryResolutionIssueHandler;
        /** 绑定字段的值被自动调整时回调（用于 pill 标记） */
        onValuesAutoAdjusted?: (info: {
            filterId: string;
            fieldId: string;
            previousValues: string[];
            nextValues: string[];
        }) => void;
        /** 候选可用性探测回调（「任何值」+ 无值隐藏图表 的筛选器，解析结束后上报） */
        onCandidateAvailability?: CandidateAvailabilityHandler;
    },
): Promise<DashboardFilters> => {
    const recoverableFilterIds = new Set(options?.recoverableFilterIds ?? []);
    // 触发联动的可以是类目，也可以是绑定父级的普通维度（类目 → 集团 → 品牌 → 商品）
    if (!isCategoryField(changedFilter) && !isBoundValueFilter(changedFilter)) {
        return filters;
    }

    const location = options?.scope?.location ?? GLOBAL_FILTER_LOCATION;
    const chain: CategoryChain = (
        options?.scope?.chain ??
        buildCategoryChainFromFilters(filters, location)
    ).map((entry) => ({ ...entry, rule: { ...entry.rule } }));

    const changedEntry = chain.find(
        (entry) => entry.rule.id === changedFilter.id,
    );
    if (!changedEntry) return filters;

    const scopeRuleIds = new Set(filters.dimensions.map((d) => d.id));

    const result = await cascadeChildrenAsync(chain, changedEntry, newValues, {
        projectUuid,
        dashboardContext,
        recoverableFilterIds,
        canUpdate: (entry) => scopeRuleIds.has(entry.rule.id),
        session: options?.session,
        onResolutionIssue: options?.onResolutionIssue,
        onValuesAutoAdjusted: options?.onValuesAutoAdjusted,
    });

    if (result.cancelled) {
        // 已被新操作取代：放弃本次联动
        return filters;
    }

    // 解析结束后探测候选可用性（没有写入也要探测：首次解析就需要隐藏判断）
    await reportCandidateAvailabilityAsync({
        scopes: [
            { chain: result.chain, tabUuid: location.tabUuid ?? undefined },
        ],
        projectUuid,
        dashboardContext,
        session: options?.session,
        onCandidateAvailability: options?.onCandidateAvailability,
    });

    if (!result.hasChanges) {
        return filters;
    }

    return getScopeFiltersFromChain(result.chain, location, filters);
};

/**
 * 统一联动入口：对一组「作用域 + 变更规则 + 新值」分别做类目级联。
 *
 * 一次用户操作可能同时影响多个作用域：
 * - 全局筛选器变更 → 全局链 + 各 Tab 中绑定该全局父级的链
 * - Tab 筛选器变更 → 该 Tab 的链 + 继承了同一取值的其他 Tab 的链
 *
 * 每个请求只在自己的作用域里写回（canUpdate 限定作用域），互不干扰。
 * 链里找不到变更规则的作用域会被跳过（例如别的 Tab 的筛选器）。
 *
 * `newValues` 是变更规则**变更后的全部选中值**（空数组 = 被清空成「任何值」），
 * 按全部选中值向下级联（多选父级的条件是 `IN (…)`）。
 */
export const updateCategoryCascadeForLocationsAsync = async (
    layers: CategoryFilterLayers,
    requests: {
        location: CategoryFilterLocation;
        rule: DashboardFilterRule;
        newValues: string[];
    }[],
    projectUuid: string,
    dashboardContext?: DashboardFilterContext,
    options?: {
        recoverableFilterIds?: string[];
        /** 请求会话：会话被取消时放弃本次联动（不写回） */
        session?: CategoryRequestSession;
        /** 解析异常回调：请求失败时保留原值，需要提示用户 */
        onResolutionIssue?: CategoryResolutionIssueHandler;
        /** 绑定字段的值被自动调整时回调（用于 pill 标记） */
        onValuesAutoAdjusted?: (info: {
            filterId: string;
            fieldId: string;
            previousValues: string[];
            nextValues: string[];
        }) => void;
        /** 候选可用性探测回调（按每个请求作用域的 tabUuid 上报，解析结束后执行） */
        onCandidateAvailability?: CandidateAvailabilityHandler;
    },
): Promise<CategoryFilterLayers> => {
    const recoverableFilterIds = new Set(options?.recoverableFilterIds ?? []);
    const requestsAtStart = getFieldSearchRequestCountForDev();

    let globalFilters = layers.globalFilters;
    let tabFilters: Record<string, DashboardFilters> = { ...layers.tabFilters };

    for (const request of requests) {
        if (options?.session?.isCancelled()) {
            // 已被新操作取代：放弃本次跨作用域联动
            return { globalFilters, tabFilters };
        }
        if (!isCategoryField(request.rule)) continue;

        const scope = request.location;
        const chain = buildCategoryChain(
            { globalFilters, tabFilters },
            scope.tabUuid,
        );

        const changedEntry = chain.find(
            (entry) => entry.rule.id === request.rule.id,
        );
        logCategoryCascade('scope cascade start', {
            scope: scope.scope,
            tabUuid: scope.tabUuid,
            changedFilter: summarizeRule(request.rule),
            newValues: request.newValues,
            changedEntryFound: !!changedEntry,
            chain: summarizeChain(chain),
        });
        // 变更的筛选器不在该作用域的链里（例如别的 Tab 的筛选器）→ 跳过
        if (!changedEntry) continue;

        const result = await cascadeChildrenAsync(
            chain,
            changedEntry,
            request.newValues,
            {
                projectUuid,
                dashboardContext,
                recoverableFilterIds,
                canUpdate: (entry) =>
                    isSameCategoryLocation(entry.location, scope),
                session: options?.session,
                onResolutionIssue: options?.onResolutionIssue,
                onValuesAutoAdjusted: options?.onValuesAutoAdjusted,
            },
        );

        if (result.cancelled) {
            // 已被新操作取代：放弃本次跨作用域联动
            logCategoryCascade('scope cascade cancelled', {
                scope: scope.scope,
                tabUuid: scope.tabUuid,
            });
            return { globalFilters, tabFilters };
        }

        if (!result.hasChanges) {
            logCategoryCascade('scope cascade no change', {
                scope: scope.scope,
                tabUuid: scope.tabUuid,
            });
            continue;
        }

        if (scope.scope === 'global') {
            globalFilters = getScopeFiltersFromChain(
                result.chain,
                scope,
                globalFilters,
            );
        } else if (scope.tabUuid) {
            tabFilters = {
                ...tabFilters,
                [scope.tabUuid]: getScopeFiltersFromChain(
                    result.chain,
                    scope,
                    tabFilters[scope.tabUuid],
                ),
            };
        }
    }

    // 诊断：一次联动真实发到仓库的查询数（命中缓存的不计），
    // 用于核对「一次筛选操作应该发几个 field/search」。
    logCategoryCascade('cascade finished', {
        scopes: requests.map((request) => request.location),
        fieldSearchRequests:
            getFieldSearchRequestCountForDev() - requestsAtStart,
    });

    // 解析结束后按最终各作用域链探测候选可用性（没有写入也要探测），
    // 按每个请求作用域的 tabUuid 上报；跨作用域入口
    // （updateCrossScopeCategoryCascadeAsync）委托到这里，不重复探测。
    await reportCandidateAvailabilityAsync({
        scopes: requests.map((request) => ({
            chain: buildCategoryChain(
                { globalFilters, tabFilters },
                request.location.tabUuid,
            ),
            tabUuid: request.location.tabUuid ?? undefined,
        })),
        projectUuid,
        dashboardContext,
        session: options?.session,
        onCandidateAvailability: options?.onCandidateAvailability,
    });

    return { globalFilters, tabFilters };
};

/**
 * 筛选器变更时是否需要走类目级联。
 *
 * - 非类目筛选器（且没有绑定它的类目子级）→ 不级联
 * - 编辑模式（isEdit）→ 不级联（编辑态不应该触发自动解析）
 * - 临时筛选器（isTemporary，图表交叉筛选）→ 不级联：
 *   级联结果会写回永久筛选器，污染看板自身的类目配置
 * - 类目筛选器 → 级联，**包括被清空成「任何值」的情况**：
 *   父级没有值时，子级（全局子级 + 各 Tab 里绑定该父级的子级）
 *   必须一起清空，否则会出现「父级是任何值、子级还留着旧类目」的矛盾状态。
 *
 */
export const shouldCascadeCategoryFilterUpdate = ({
    filter,
    isEdit,
    isTemporary,
    canApplyCategoryFilters,
}: {
    filter: DashboardFilterRule;
    isEdit: boolean;
    isTemporary: boolean;
    canApplyCategoryFilters: boolean;
}): boolean =>
    canApplyCategoryFilters &&
    // 类目，或绑定父级的普通维度（集团 → 品牌 → 商品 这种多级链的中间层）
    (isCategoryField(filter) || isBoundValueFilter(filter)) &&
    !isEdit &&
    !isTemporary;

/**
 * 筛选器变更后的有效取值：**全部**选中值（统一成字符串）；被清空（「任何值」）时为空数组。
 *
 * 级联按全部选中值处理：多选父级（一级类目选了 A、B）向下级联的条件是
 * `IN (A, B)`；只取第一个值会把其余选中值下的候选全部丢掉。
 *
 * 级联把空数组视为「父级没有值」：后代类目随之清空
 * （cascadeChildrenAsync 的 clear 分支）。
 */
export const getCategoryFilterUpdateValues = (
    filter: DashboardFilterRule,
): string[] => getFilterCurrentValues(filter);

/**
 * 跨作用域联动：全局筛选器变更时，把联动传播到各 Tab 的子类目筛选器。
 *
 * 处理顺序：先全局（全局一二级），再各 Tab（Tab 三四级）。
 * 这样 Tab 解析时拿到的全局父级值已经是最终值。
 *
 * `newValues` 是变更筛选器**变更后的全部选中值**（空数组 = 被清空成「任何值」），
 * 按全部选中值向下级联（多选父级的条件是 `IN (…)`）。
 */
export const updateCrossScopeCategoryCascadeAsync = async (
    layers: CategoryFilterLayers,
    changedFilter: DashboardFilterRule,
    newValues: string[],
    projectUuid: string,
    dashboardContext?: DashboardFilterContext,
    options?: {
        recoverableFilterIds?: string[];
        /** 请求会话：会话被取消时放弃本次联动（不写回） */
        session?: CategoryRequestSession;
        /** 解析异常回调：请求失败时保留原值，需要提示用户 */
        onResolutionIssue?: CategoryResolutionIssueHandler;
        /**
         * 当前激活的 Tab：只级联「全局 + 该 Tab」。
         *
         * 其它 Tab 不在这里重算：它们有各自的懒初始化（切过去时按最新的全局值
         * 重新解析），效果一致但不会一次发 N 个 Tab × M 个子孙的请求。
         * 多 Tab 看板下一次全局类目变更从「12 次请求」降到「1~2 次」。
         */
        activeTabUuid?: string | null;
        /** 绑定字段的值被自动调整时回调（用于 pill 标记） */
        onValuesAutoAdjusted?: (info: {
            filterId: string;
            fieldId: string;
            previousValues: string[];
            nextValues: string[];
        }) => void;
        /** 候选可用性探测回调（委托给 updateCategoryCascadeForLocationsAsync 统一探测） */
        onCandidateAvailability?: CandidateAvailabilityHandler;
    },
): Promise<CategoryFilterLayers> => {
    if (!isCategoryField(changedFilter) && !isBoundValueFilter(changedFilter)) {
        return {
            globalFilters: layers.globalFilters,
            tabFilters: layers.tabFilters,
        };
    }

    const activeTabUuid = options?.activeTabUuid ?? null;
    const tabUuids = activeTabUuid
        ? Object.keys(layers.tabFilters).filter(
              (tabUuid) => tabUuid === activeTabUuid,
          )
        : Object.keys(layers.tabFilters);

    const scopes: CategoryFilterLocation[] = [
        GLOBAL_FILTER_LOCATION,
        ...tabUuids.map((tabUuid) => ({
            scope: 'tab' as const,
            tabUuid,
        })),
    ];

    logCategoryCascade('cross scope cascade scopes', {
        changedFieldId: changedFilter.target.fieldId,
        newValues,
        activeTabUuid,
        allTabCount: Object.keys(layers.tabFilters).length,
        cascadedTabCount: tabUuids.length,
    });

    // 所有作用域都作为候选：链里没有该筛选器的作用域会被自动跳过
    return updateCategoryCascadeForLocationsAsync(
        layers,
        scopes.map((scope) => ({
            location: scope,
            rule: changedFilter,
            newValues,
        })),
        projectUuid,
        dashboardContext,
        options,
    );
};
