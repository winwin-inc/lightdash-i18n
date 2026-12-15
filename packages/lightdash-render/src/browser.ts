/**
 * 浏览器版渲染层入口（设计文档 v2 §3.1）：`globalThis.LightdashRender.mountChart(el, entry, opts)`。
 *
 * 产物：`dist/lightdash-render.browser.js`（IIFE，`globalName: LightdashRender`，内含 echarts 6）。
 * 本入口**不引入** zod 契约校验与 src/cli.ts：entry 与 Node 入参 `RenderRequest.charts[]` 条目同形，
 * 只做结构上的最小假定（类型用 type-only import，运行时无 zod）。
 *
 * 分派（同一个 option 构建器，零漂移）：
 *   cartesian / pie / funnel / treemap → buildXxxOption(entry, { interactive }) → echarts.init(el) → setOption
 *   custom → entry.vega_spec ?? buildCustomSpec(entry) → vegaEmbed（由 dist/vega-stack.js 提供 globalThis.vegaEmbed）
 *   table / big_number / markdown → 现有 HTML 片段构建器 → el.innerHTML
 *
 * 库不碰 `window.__renderReady`（由页面 bootstrap 负责）。
 */
import * as echarts from 'echarts';
import { RENDERER_INFO } from './version';
import { mergeContext } from './context';
import { buildItemsMap } from './option/format';
import { normalizeResultRows } from './option/rows';
import { buildCartesianOption } from './option/cartesian';
import { buildPieOption } from './option/pie';
import { buildFunnelOption } from './option/funnel';
import { buildTreemapOption } from './option/treemap';
import { buildTableHtml } from './html/table';
import { buildBigNumberHtml } from './html/bignum';
import { renderMarkdown } from './html/markdown';
import { ChartBuildError } from './option/series';
import { buildCustomSpec } from './vega/custom';
import { isCompositeVegaSpec } from './vega/frontend';
import type { ChartDefinition, ChartType, Context, Results, Size } from './contract';
import type { ResultRow } from './common';

/** 浏览器挂载 API 版本（= 渲染器版本，与 dist/version.json、payload.renderer.version 对齐） */
export const MOUNT_VERSION: string = RENDERER_INFO.version;

/** payload 里的图表条目：与 Node 入参 `RenderRequest.charts[]` 同形，custom 另带归一化后的 `vega_spec` */
export type ChartEntry = {
    id: string;
    type: ChartType;
    /** markdown / error 条目可以为 null（payload §3.2）；其余类型缺失时 mountChart 抛 INVALID_CHART */
    chart: ChartDefinition | null;
    results?: Results;
    size: Size;
    context?: Context;
    markdown?: string;
    /** Python 侧 stage_spec 之后的自包含 Vega-Lite spec（custom 可选；缺省则本地再归一化） */
    vega_spec?: Record<string, unknown>;
};

type VegaViewLike = {
    width: (value?: number) => number;
    height: (value?: number) => number;
    runAsync: () => Promise<unknown>;
    finalize: () => void;
};

type VegaEmbedResult = { view: VegaViewLike };

type VegaEmbedFn = (
    element: HTMLElement,
    spec: Record<string, unknown>,
    options: Record<string, unknown>,
) => Promise<VegaEmbedResult>;

export type MountOptions = {
    /** 默认 true：补齐 tooltip 等交互（静态 SSR 路径不受影响） */
    interactive?: boolean;
    /** 默认取 globalThis.vegaEmbed（由 dist/vega-stack.js 注入） */
    vegaEmbed?: VegaEmbedFn;
};

export type MountHandle = {
    type: 'echarts' | 'vega' | 'html';
    /** 首帧完成 */
    ready: Promise<void>;
    resize: (width: number, height: number) => void;
    dispose: () => void;
    /** 较低层句柄（契约之外、可选）：宿主做额外交互 / 诊断时用，不依赖它也能工作 */
    chart?: echarts.ECharts;
    view?: VegaViewLike;
    warnings: string[];
    degraded: string[];
};

const globalVegaEmbed = (): VegaEmbedFn | undefined =>
    (globalThis as unknown as { vegaEmbed?: VegaEmbedFn }).vegaEmbed;

/** 复刻 Node 路径的 entry 预处理（itemsMap + 包装行），不涉及时区 / locale 钉死 */
const prepareEntry = (entry: ChartEntry) => {
    const chart = entry.chart;
    const context = mergeContext(undefined, entry.context);
    const metricQueryRaw = entry.results?.metricQuery ?? chart?.metricQuery;
    const itemsMap = buildItemsMap(entry.results?.fields, metricQueryRaw);
    const results: Results | undefined = entry.results
        ? {
              ...entry.results,
              rows: normalizeResultRows(
                  entry.results.rows,
                  itemsMap,
              ) as unknown as Record<string, unknown>[],
          }
        : undefined;
    return { chart, context, itemsMap, results };
};

const resolveResults = (
    entry: ChartEntry,
    results: Results | undefined,
): Results => {
    if (!results) {
        throw new ChartBuildError(
            'INVALID_CHART',
            `type=${entry.type} 时必须提供 results`,
        );
    }
    if (results.rows.length === 0) {
        throw new ChartBuildError(
            'NO_DATA',
            `结果为空：${entry.type} 的 results.rows 为 0 行`,
        );
    }
    return results;
};

const mountEcharts = (
    el: HTMLElement,
    entry: ChartEntry,
    interactive: boolean,
): MountHandle => {
    const { chart, context, itemsMap, results } = prepareEntry(entry);
    if (!chart) {
        throw new ChartBuildError(
            'INVALID_CHART',
            `type=${entry.type} 时必须提供 chart`,
        );
    }
    const normalized = resolveResults(entry, results);
    const args = {
        chart,
        results: normalized,
        context,
        fontFamily: context.fontFamily ?? '',
    };
    const built =
        entry.type === 'cartesian'
            ? buildCartesianOption(args, { interactive })
            : entry.type === 'pie'
              ? buildPieOption(args, { interactive })
              : entry.type === 'funnel'
                ? buildFunnelOption(args, { interactive })
                : buildTreemapOption(args, { interactive });

    // 与 Node 侧 `ssr/echarts.ts` (expectedPoints <= 0 → EMPTY_RENDER) 口径对齐：
    // 否则空数据图在浏览器里会静默出白板（hub 的 tile status 由 Node/Python 侧决定）
    if (built.expectedPoints <= 0) {
        const reason = built.explainEmpty?.();
        throw new ChartBuildError(
            'EMPTY_RENDER',
            `输出里没有任何有效数据点${reason ? `：${reason}` : '（有效数据点 0）'}`,
        );
    }

    // 同一元素重复 mount：ECharts 6 对已初始化的 dom 会复用/返回同一实例，两个句柄会互相踩。
    // 先 dispose 旧实例，让「重挂到同一个 div」是安全操作（README 也写了这条约束）。
    const previous = echarts.getInstanceByDom(el);
    if (previous) previous.dispose();

    const instance = echarts.init(el, null, {
        renderer: 'svg',
        width: entry.size.width,
        height: entry.size.height,
    });
    instance.setOption({
        ...built.option,
        animation: false,
        backgroundColor: context.minimal ? 'transparent' : '#ffffff',
    } as echarts.EChartsCoreOption);

    return {
        type: 'echarts',
        ready: Promise.resolve(),
        resize: (width: number, height: number) => {
            instance.resize({ width, height });
        },
        dispose: () => {
            instance.dispose();
        },
        chart: instance,
        warnings: built.warnings,
        degraded: built.degraded,
    };
};

const mountVega = async (
    el: HTMLElement,
    entry: ChartEntry,
    opts: MountOptions,
): Promise<MountHandle> => {
    const { chart, context, itemsMap, results } = prepareEntry(entry);
    const embed = opts.vegaEmbed ?? globalVegaEmbed();
    if (!embed) {
        throw new ChartBuildError(
            'RENDER_FAILED',
            '找不到 vegaEmbed：请先加载 dist/vega-stack.js（globalThis.vegaEmbed）或传入 opts.vegaEmbed',
        );
    }
    let spec = entry.vega_spec;
    const warnings: string[] = [];
    const degraded: string[] = [];
    if (!spec) {
        if (!chart) {
            throw new ChartBuildError(
                'INVALID_CHART',
                'type=custom 时必须提供 chart（或直接给出 vega_spec）',
            );
        }
        const normalized = resolveResults(entry, results);
        const built = buildCustomSpec({
            chart,
            rows: normalized.rows as ResultRow[],
            itemsMap,
            size: entry.size,
            context,
        });
        spec = JSON.parse(built.body) as Record<string, unknown>;
        warnings.push(...built.warnings);
        degraded.push(...built.degraded);
    }
    const composite = isCompositeVegaSpec(
        spec as Parameters<typeof isCompositeVegaSpec>[0],
    );
    const result = await embed(el, spec, {
        mode: 'vega-lite',
        renderer: 'svg',
        actions: false,
    });
    const view = result.view;
    return {
        type: 'vega',
        ready: Promise.resolve(),
        // 复合视图子视图尺寸由 spec 逐视图分配，不随容器改（no-op，与设计文档一致）
        resize: (width: number, height: number) => {
            if (composite) return;
            view.width(width);
            view.height(height);
            void view.runAsync();
        },
        dispose: () => {
            view.finalize();
        },
        view,
        warnings,
        degraded,
    };
};

const mountHtml = (el: HTMLElement, entry: ChartEntry): MountHandle => {
    const { chart, context, itemsMap, results } = prepareEntry(entry);
    let html: string;
    let warnings: string[] = [];
    let degraded: string[] = [];
    if (entry.type === 'markdown') {
        const built = renderMarkdown({
            markdown: entry.markdown ?? '',
            context,
            size: entry.size,
        });
        html = built.html;
        warnings = built.warnings;
        degraded = built.degraded;
    } else {
        if (!chart) {
            throw new ChartBuildError(
                'INVALID_CHART',
                `type=${entry.type} 时必须提供 chart`,
            );
        }
        const normalized = resolveResults(entry, results);
        const args = {
            chart,
            results: normalized,
            context,
            size: entry.size,
        };
        const built =
            entry.type === 'table'
                ? buildTableHtml(args)
                : buildBigNumberHtml(args);
        html = built.html;
        warnings = built.warnings;
        degraded = built.degraded;
    }
    el.innerHTML = html;
    return {
        type: 'html',
        ready: Promise.resolve(),
        resize: () => {},
        dispose: () => {
            el.innerHTML = '';
        },
        warnings,
        degraded,
    };
};

/**
 * 把一条 payload 条目挂到 `el` 上。返回句柄：`ready`（首帧）、`resize`、`dispose`。
 * custom 需要先加载 `dist/vega-stack.js`（或通过 `opts.vegaEmbed` 注入）；其它类型只用本包。
 */
export const mountChart = (
    el: HTMLElement,
    entry: ChartEntry,
    opts: MountOptions = {},
): MountHandle => {
    const interactive = opts.interactive ?? true;
    switch (entry.type) {
        case 'cartesian':
        case 'pie':
        case 'funnel':
        case 'treemap':
            return mountEcharts(el, entry, interactive);
        case 'table':
        case 'big_number':
        case 'markdown':
            return mountHtml(el, entry);
        case 'custom': {
            // 异步 embed：先给一个同步句柄，ready 在 embed 完成后 resolve，resize/dispose 排队到 then。
            // warnings / degraded / view 在 embed 完成后回填到句柄（README 承诺了 view）。
            let disposed = false;
            let inner: MountHandle | null = null;
            let pendingResize: [number, number] | null = null;
            const handle: MountHandle = {
                type: 'vega',
                ready: Promise.resolve(),
                resize: (width: number, height: number) => {
                    if (inner) inner.resize(width, height);
                    else pendingResize = [width, height];
                },
                dispose: () => {
                    disposed = true;
                    if (inner) inner.dispose();
                },
                warnings: [],
                degraded: [],
            };
            handle.ready = mountVega(el, entry, opts).then((built) => {
                inner = built;
                Object.assign(handle, {
                    view: built.view,
                    warnings: built.warnings,
                    degraded: built.degraded,
                });
                if (disposed) built.dispose();
                if (pendingResize) built.resize(...pendingResize);
            });
            return handle;
        }
        default:
            throw new ChartBuildError(
                'UNSUPPORTED_CHART_TYPE',
                `不支持的图表类型: ${String(entry.type)}`,
            );
    }
};

/** 版本信息（§3.1 `globalThis.LightdashRender.version`）；vega 系列由 vega-stack 加载后可见 */
type VegaStackVersions = { vega: string; vegaLite: string; vegaEmbed: string };

const stackVersions = (): VegaStackVersions | null =>
    (globalThis as unknown as { __VEGA_STACK_VERSIONS__?: VegaStackVersions })
        .__VEGA_STACK_VERSIONS__ ?? null;

export const version = {
    get render(): string {
        return RENDERER_INFO.version;
    },
    get echarts(): string {
        return RENDERER_INFO.echarts;
    },
    get common(): string | undefined {
        return RENDERER_INFO.common;
    },
    get vega(): string | null {
        return stackVersions()?.vega ?? null;
    },
    get vegaLite(): string | null {
        return stackVersions()?.vegaLite ?? null;
    },
    get vegaEmbed(): string | null {
        return stackVersions()?.vegaEmbed ?? null;
    },
};
