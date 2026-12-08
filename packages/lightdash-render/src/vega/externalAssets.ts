/**
 * 外部资源扫描：spec 里的 `data.url` / `href` / `mark: image` 离线渲染时需要联网加载。
 *
 * 渲染层**不拒绝**这些资源（前端浏览器里 loader 可联网，原样放行），只在输出里逐处给出 warning
 * `external-asset: <url 或 image>`，是否拒绝由 Python 侧 `vega.reject_external_assets` 决定
 * （资产允许清单 + 本地缓存是后续工作）。扫描的是归一化**之后**的 spec：被丢弃的 mobile spec、
 * 被替换掉的根级 data 里的 URL 不会再报。
 */
// eslint-disable-next-line import/no-relative-packages -- 仅类型：前端包的 VegaSpec 别名（跨包复用前端纯函数，见 frontend.ts）
import type { VegaSpec } from '../../../frontend/src/components/CustomVisualization/responsive/types';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

/** 数据行 / 内联数据集里的同名键（如一列叫 href）是数据，不是 spec 引用 */
const DATA_VALUE_KEYS = new Set(['values', 'datasets']);

/** 递归收集外部资源，每处一条 `external-asset: …`（同一 URL 出现多次就报多条，便于定位） */
export const collectExternalAssetWarnings = (spec: VegaSpec): string[] => {
    const warnings: string[] = [];
    const warn = (target: string): void => {
        warnings.push(`external-asset: ${target}`);
    };

    const walk = (node: unknown): void => {
        if (Array.isArray(node)) {
            node.forEach(walk);
            return;
        }
        if (!isPlainObject(node)) return;
        for (const [key, value] of Object.entries(node)) {
            if (key === 'data' && isPlainObject(value) && typeof value.url === 'string') {
                warn(value.url);
            }
            if (key === 'mark' && (value === 'image' || (isPlainObject(value) && value.type === 'image'))) {
                warn('image');
            }
            if (key === 'href') {
                // href 既能是字面量链接，也能是 Vega-Lite 的 href 通道（{ value } / { field } / { expr }）
                if (typeof value === 'string') {
                    warn(value);
                } else if (isPlainObject(value) && typeof value.value === 'string') {
                    warn(value.value);
                }
            }
            if (DATA_VALUE_KEYS.has(key)) continue;
            walk(value);
        }
    };

    walk(spec);
    return warnings;
};
