/**
 * 嵌套 `{ name: "values" }` 引用的内联。
 *
 * 以下三个函数**复制自** fe/components/CustomVisualization/prepareCustomVisSpecForClipboard.ts
 * （`isValuesDataRef` / `isLookupFromValuesRef` / `inlineValuesDataRef`），不直接 import 该文件：
 * 它依赖 `./responsive` 桶文件，而桶文件再导出 `useViewportWidth` → React，离线渲染层拉不进来。
 * 前端渲染时不需要这一步——根级 `data: { name: "values" }` 由 react-vega 注入；离线交给
 * vl-convert 时没有注入方，嵌套在 `layer[].data` / `transform[].lookup.from.data` 里的引用会静默丢数据
 * （差异评估缺口 2），所以先把它们内联成自包含的 spec，口径与「编辑器复制 spec」一致。
 */
// eslint-disable-next-line import/no-relative-packages -- 仅类型：前端包的 VegaSpec 别名（跨包复用前端纯函数，见 frontend.ts）
import type { VegaSpec } from '../../../frontend/src/components/CustomVisualization/responsive/types';

type InlineValues = Record<string, unknown>[];

/** 是否为对查询结果数据集的命名引用 `data: { name: "values" }` */
export function isValuesDataRef(data: unknown): boolean {
    return (
        typeof data === 'object' &&
        data !== null &&
        !Array.isArray(data) &&
        (data as Record<string, unknown>).name === 'values'
    );
}

/** 是否为 lookup 的 `from`，且其 `data` 是 `{ name: "values" }` */
export function isLookupFromValuesRef(from: unknown): boolean {
    if (typeof from !== 'object' || from === null || Array.isArray(from)) {
        return false;
    }
    const data = (from as Record<string, unknown>).data;
    return isValuesDataRef(data);
}

/**
 * 替换 spec 里所有 `data: { name: "values" }` 引用，使 spec 自包含：
 * - 根级 / 各 layer 的 `data: { name: "values" }` 直接删掉（layer 继承根级数据；真实数据在遍历后加回根级）；
 * - `transform[].from.data`（lookup 的来源）换成内联的 `data: { values: series }`。
 */
export function inlineValuesDataRef(obj: unknown, series: InlineValues): unknown {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
        return obj.map((item) => inlineValuesDataRef(item, series));
    }
    const raw = obj as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(raw)) {
        const value = raw[key];
        if (key === 'data' && isValuesDataRef(value)) {
            // 删掉命名引用；真实 `data` 数组在遍历结束后加回根级
            continue;
        }
        if (key === 'from' && isLookupFromValuesRef(value)) {
            const fromObj = value as Record<string, unknown>;
            result[key] = { ...fromObj, data: { values: series } };
            continue;
        }
        result[key] = inlineValuesDataRef(value, series);
    }
    return result;
}

/** 内联后的 spec：根级 data 换成 `{ values: rows }`（根级 data.format 随之丢弃，与前端替换根级 data 一致） */
export function inlineValues(spec: VegaSpec, series: InlineValues): VegaSpec {
    const inlined = inlineValuesDataRef(spec, series) as VegaSpec;
    return { ...inlined, data: { values: series } };
}
