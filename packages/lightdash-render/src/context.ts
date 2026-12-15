/**
 * 渲染 context 的默认值与合并规则（纯数据，不依赖 zod）。
 *
 * 单独成模块的原因：浏览器入口（src/browser.ts）必须在**不引入 zod 契约校验**的前提下
 * 复用与 Node 路径完全一致的默认值 / 合并口径（设计文档 v2 §3.1）。contract.ts 在这里
 * re-export DEFAULT_CONTEXT，对外 API 不变。
 */
import type { Context } from './contract';

export const DEFAULT_CONTEXT: Required<Context> = {
    isDashboard: false,
    minimal: false,
    titleHidden: false,
    fontFamily: '',
    locale: 'zh-CN',
};

/**
 * `defaults`（请求级）→ `chart.context`（图表级）逐层覆盖；undefined 不覆盖，
 * locale 缺失时回到默认值。Node 与浏览器共用。
 */
export const mergeContext = (
    defaults: Context | undefined,
    chartContext: Context | undefined,
): Required<Context> => {
    const defined = (ctx: Context | undefined): Record<string, unknown> =>
        Object.fromEntries(
            Object.entries(ctx ?? {}).filter(([, value]) => value !== undefined),
        );
    const merged = {
        ...DEFAULT_CONTEXT,
        ...defined(defaults),
        ...defined(chartContext),
    } as Required<Context>;
    if (!merged.locale) merged.locale = DEFAULT_CONTEXT.locale;
    return merged;
};
