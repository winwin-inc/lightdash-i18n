/**
 * hub 的值形态 ↔ 前端控件的 `rule.values`（数组）之间的换算，以及「是否有未应用改动」的判定。
 * 纯函数，不依赖 React，便于单测。
 */
import type { FilterBarItem, FilterValues } from './types';

type ShapeCarrier = Pick<FilterBarItem, 'valueShape' | 'value'>;

const isBlank = (value: unknown): boolean =>
    value === null || value === undefined || value === '';

/** `item.value` → 控件用的 `rule.values`；空数组表示未填 */
export const toRuleValues = (item: ShapeCarrier): unknown[] => {
    const value = item.value;
    if ((item.valueShape ?? 'single') === 'none' || isBlank(value)) return [];
    return Array.isArray(value) ? [...value] : [value];
};

/**
 * 控件改完的 `rule.values` → hub `POST /filters` 的值，口径与原生 `collectFilters()` 一致：
 * 多选空数组 → null；区间要两头都有；单值取第一个。
 */
export const fromRuleValues = (item: ShapeCarrier, values: readonly unknown[]): unknown => {
    const shape = item.valueShape ?? 'single';
    if (shape === 'none') return null;
    const list = values.filter((value) => !isBlank(value));
    if (shape === 'multi') return list.length ? [...list] : null;
    if (shape === 'range') return list.length === 2 ? [list[0], list[1]] : null;
    return list.length ? list[0] : null;
};

/** 初始（未改动）的 staged / applied 状态：每条规则用 hub 给的当前值 */
export const initialStaged = (items: readonly FilterBarItem[]): Record<string, unknown[]> =>
    Object.fromEntries(items.map((item) => [item.id, toRuleValues(item)]));

/** hub 调 `setValues(values)` 时：按 fieldId 回填到各规则（没给的规则保持原值） */
export const stagedFromValues = (
    items: readonly FilterBarItem[],
    values: FilterValues,
): Record<string, unknown[]> =>
    Object.fromEntries(
        items.map((item) => [
            item.id,
            item.fieldId in values ? toRuleValues({ ...item, value: values[item.fieldId] }) : toRuleValues(item),
        ]),
    );

/** 一份规则状态 → hub 的 `{ fieldId: value }`；hidden 规则不渲染但值照旧带出 */
export const hubValues = (
    items: readonly FilterBarItem[],
    staged: Record<string, unknown[]>,
): FilterValues =>
    Object.fromEntries(
        items.map((item) => [item.fieldId, fromRuleValues(item, staged[item.id] ?? [])]),
    );

const sortForCompare = (value: unknown): unknown =>
    Array.isArray(value)
        ? value.map(sortForCompare)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
          : value;

/** 两份状态是否等价（比较的是换算成 hub 值之后的结果，控件内部的等价写法不算改动） */
export const sameValues = (items: readonly FilterBarItem[], a: Record<string, unknown[]>, b: Record<string, unknown[]>): boolean =>
    JSON.stringify(sortForCompare(hubValues(items, a))) === JSON.stringify(sortForCompare(hubValues(items, b)));
