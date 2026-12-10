/**
 * lightdash-filter-bar 的对外契约。
 *
 * 设计见 lightdash-hub `docs/render-engine/v2-交互与开发模式设计.md` §3.5.1：hub 的 dev 页面以
 * `LightdashFilterBar.mount(el, options)` 挂载；`items` 是 `GET /d/<slug>/filters` 的 FilterBarItem[]。
 * 本文件是 hub 与 bundle 之间唯一的形状约定，改动要两边同步。
 */

/** 规则对应的字段（前端 FilterableItem 的子集；控件按 `type` / `timeInterval` 分派） */
export interface FilterField {
    name: string;
    label?: string;
    table: string;
    tableLabel?: string;
    fieldType?: string;
    type?: string;
    dimensionType?: string;
    timeInterval?: string | null;
    [key: string]: unknown;
}

/** hub 给出的取值形态：多选 / 单值 / 区间 / 无值（相对日期的 inTheCurrent 之类只有 settings） */
export type ValueShape = 'multi' | 'single' | 'range' | 'none';

export interface FilterBarItem {
    id: string;
    fieldId: string;
    tableName: string;
    label?: string;
    filterType?: string;
    timeInterval?: string | null;
    operator?: string;
    valueShape?: ValueShape;
    /** 当前生效的值（来自 `?filter=` 对应的缓存）；形态随 valueShape */
    value?: unknown;
    settings?: Record<string, unknown> | null;
    singleValue?: boolean;
    required?: boolean;
    clearable?: boolean;
    disabledByAuthor?: boolean;
    readOnly?: boolean;
    hidden?: boolean;
    field?: FilterField | null;
    [key: string]: unknown;
}

/**
 * `{ fieldId: 单值 | [low, high] | [多选…] | null }`——与 hub `POST /d/<slug>/filters`
 * 的 `body.filters` 同形，也和原生筛选栏 `collectFilters()` 的产出一致（服务端负责强转类型）。
 */
export type FilterValues = Record<string, unknown>;

export interface MountOptions {
    items: FilterBarItem[];
    /** 按 fieldId 取字段对象；拿不到时 bundle 退回 `item.field`，再不行给最小对象 */
    getField(fieldId: string, tableName?: string): FilterField | undefined;
    /**
     * 用户点「应用」时调用。返回值说明这次应用有没有被受理（同步返回或 Promise 都行）：
     * `false` / 抛错 / reject = 没受理（页面还停在上一次生效的筛选上）→ bundle 把控件值退回去；
     * `undefined` / `true` / resolve = 已受理。
     */
    onApply(values: FilterValues): void | boolean | PromiseLike<void | boolean>;
    /** 类目候选值（hub 代查 `GET /d/<slug>/filters/values`） */
    searchCandidates(fieldId: string, query: string): Promise<string[]>;
    /** 语言，默认 zh（语言包只带中文） */
    locale?: string;
}

export interface MountResult {
    setValues(values: FilterValues): void;
    destroy(): void;
}

/** `onApply` 的返回值是不是 thenable（跨构建产物判断，不依赖 Promise 的全局身份） */
export const isThenable = (value: unknown): value is PromiseLike<void | boolean> =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function';
