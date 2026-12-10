/**
 * spike 契约类型（对齐 hub 设计文档 v2 §3.5.1 的冻结契约）。
 * 这里的类型是「给 spike 用」的最小复刻，正式 bundle 应移到 @lightdash/common。
 */

/** 筛选栏条目（设计文档 §3.5 的 FilterBarItem 最小属性集的子集） */
export type FilterBarItem = {
    id: string;
    fieldId: string;
    tableName: string;
    kind: string;
    label: string;
    filterType: 'string' | 'number' | 'date' | 'boolean';
    timeInterval?: string;
    operator: string;
    /** 值形态：multi=多选 / single=单值 / range=区间 / none=无值 */
    valueShape: 'multi' | 'single' | 'range' | 'none';
    value?: unknown;
    settings?: Record<string, unknown>;
    singleValue?: boolean;
    required?: boolean;
    requiredGroupId?: string;
    clearable?: boolean;
    disabledByAuthor?: boolean;
    readOnly?: boolean;
    hidden?: boolean;
};

/** mount 的返回值 */
export type MountResult = {
    setValues: (values: Record<string, unknown>) => void;
    destroy: () => void;
};

export type MountOptions = {
    items: FilterBarItem[];
    /** 按 fieldId + tableName 取字段元信息（结构需与前端 FilterableItem 一致） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getField: (fieldId: string, tableName: string) => any;
    /** 值变化回调（values: itemId -> values[]） */
    onApply: (values: Record<string, unknown>) => void;
    /** 候选值搜索（fieldId + 搜索词） */
    searchCandidates: (fieldId: string, q: string) => Promise<string[]>;
    locale?: string;
};
