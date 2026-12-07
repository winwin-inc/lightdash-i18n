/**
 * 稳定键序的 JSON 序列化：对象键按码元顺序递归排序，数组保持原顺序。
 *
 * custom（Vega-Lite）的 body 是归一化后 spec 的 JSON 字符串，Python 侧 `json.loads` 后交给 vl-convert，
 * 键序对引擎没有语义；但 golden 逐字节比对要求同一输入永远得到同一字符串——排序后不受
 * 预处理管线里对象构造顺序的影响，diff 也更可读（encoding / transform 等数组顺序不变）。
 */
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value) as unknown;
    return proto === Object.prototype || proto === null;
};

/** 递归按键排序（只处理普通对象；数组、原始值、其它对象原样返回） */
export const sortKeysDeep = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map((key) => [key, sortKeysDeep(value[key])]),
    );
};

/** 稳定键序的 JSON 字符串（紧凑，不缩进） */
export const stableStringify = (value: unknown): string =>
    JSON.stringify(sortKeysDeep(value));
