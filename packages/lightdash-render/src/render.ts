/**
 * 渲染入口：RenderRequest → RenderResponse。按 type 分派，图表级错误进 charts[].error，
 * 协议级错误由 CLI 处理（退出码）。所有 chart 的 console.* 都截获进对应 warnings。
 *
 * 结果分类：
 *   - results.rows 为 0 行（或 cartesian 按自定义范围过滤后为 0 行）→ NO_DATA（「无数据」，不是渲染失败）；
 *   - rows 非空但没有任何有效数据点 → EMPTY_RENDER，message 里给出原因（字段缺失 / 不是数值 / 全是 null …）；
 *   - 其余异常 → INVALID_CHART / RENDER_FAILED。
 * custom（Vega-Lite）不走引擎：只做与前端一致的 spec 预处理，产出 `kind: "vega-spec"`（见 src/vega/custom.ts）。
 */
import {
    DEFAULT_CONTEXT,
    RENDERER_NAME,
    type RenderRequest,
    type RenderResponse,
    type RenderChart,
    type RenderChartResult,
    type Context,
    type Size,
    type ChartType,
} from './contract';
import { RENDERER_INFO } from './version';
import {
    withPinnedIntlLocale,
    withTimezone,
    buildItemsMap,
} from './option/format';
import { normalizeResultRows } from './option/rows';
import type { Results, ResultKind } from './contract';
import type { ResultRow } from './common';
import {
    captureConsole,
    RenderError,
    renderEchartsOption,
} from './ssr/echarts';
import { buildCartesianOption } from './option/cartesian';
import { buildPieOption } from './option/pie';
import { buildFunnelOption } from './option/funnel';
import { buildTreemapOption } from './option/treemap';
import { buildTableHtml } from './html/table';
import { buildBigNumberHtml } from './html/bignum';
import { renderMarkdown } from './html/markdown';
import { ChartBuildError } from './option/series';
import type { HtmlBuildResult } from './html/table';
import { buildCustomSpec } from './vega/custom';

export type RenderOptions = {
    /**
     * 轴标签 / 日期格式化用的时区。前端是浏览器本地时区；离线默认 UTC 以保证可复现，
     * 调用方可通过 `TZ` 环境变量或该选项覆盖。
     */
    timezone?: string;
};

export type RenderedChart = {
    kind: ResultKind;
    body: string;
    width: number;
    height: number;
    degraded: string[];
    warnings: string[];
};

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

const isChartTypeError = (
    error: unknown,
): error is RenderError | ChartBuildError =>
    (error instanceof RenderError || error instanceof ChartBuildError) &&
    typeof (error as { code?: unknown }).code === 'string';

const renderEcharts = renderEchartsOption;

const renderSingleChart = (
    chart: RenderChart,
    context: Required<Context>,
): RenderedChart => {
    const fontFamily = context.fontFamily ?? '';
    // results.rows 兼容两种形态：前端 ResultRow 包装 / REST 扁平 Record<fieldId, raw>（见 option/rows.ts）
    const itemsMap = buildItemsMap(
        chart.results?.fields,
        chart.results?.metricQuery ?? chart.chart?.metricQuery,
    );
    const results: Results | undefined = chart.results
        ? {
              ...chart.results,
              rows: normalizeResultRows(chart.results.rows, itemsMap) as unknown as Record<string, unknown>[],
          }
        : undefined;
    const toRendered = (result: HtmlBuildResult): RenderedChart => ({
        kind: 'html',
        body: result.html,
        width: chart.size.width,
        height: result.height,
        degraded: result.degraded,
        warnings: result.warnings,
    });
    if (chart.type === 'markdown') {
        return toRendered(
            renderMarkdown({ markdown: chart.markdown ?? '', context, size: chart.size }),
        );
    }
    // 空结果不是渲染错误：所有需要 results 的类型统一报 NO_DATA（Python 侧据此出「无数据」占位）
    if (results!.rows.length === 0) {
        throw new ChartBuildError(
            'NO_DATA',
            `结果为空：${chart.type} 的 results.rows 为 0 行`,
        );
    }
    const args = { chart: chart.chart!, results: results!, context, fontFamily };
    switch (chart.type as ChartType) {
        case 'cartesian':
        case 'pie':
        case 'funnel':
        case 'treemap': {
            const built =
                chart.type === 'cartesian'
                    ? buildCartesianOption(args)
                    : chart.type === 'pie'
                      ? buildPieOption(args)
                      : chart.type === 'funnel'
                        ? buildFunnelOption(args)
                        : buildTreemapOption(args);
            const echarts = renderEcharts({
                option: built.option,
                width: chart.size.width,
                height: chart.size.height,
                backgroundColor: context.minimal ? 'transparent' : '#ffffff',
                expectedPoints: built.expectedPoints,
                explainEmpty: built.explainEmpty,
            });
            return {
                kind: 'svg',
                body: echarts.svg,
                width: chart.size.width,
                height: chart.size.height,
                degraded: built.degraded,
                warnings: built.warnings,
            };
        }
        case 'table':
            return toRendered(buildTableHtml({ ...args, size: chart.size }));
        case 'big_number':
            return toRendered(buildBigNumberHtml({ ...args, size: chart.size }));
        case 'custom':
            return buildCustomSpec({
                chart: chart.chart!,
                rows: results!.rows as ResultRow[],
                itemsMap,
                size: chart.size,
                context,
            });
        default:
            throw new ChartBuildError(
                'UNSUPPORTED_CHART_TYPE',
                `不支持的图表类型: ${String(chart.type)}`,
            );
    }
};

/** 渲染单个 chart（含错误捕获），永不抛异常 */
export const renderChart = (
    chart: RenderChart,
    context: Required<Context>,
    options: RenderOptions = {},
): RenderChartResult => {
    const warnings: string[] = [];
    const degraded: string[] = [];
    const timezone = options.timezone ?? process.env.TZ ?? 'UTC';
    try {
        const { result } = captureConsole(
            () =>
                withTimezone(
                    timezone,
                    () =>
                        withPinnedIntlLocale(context.locale ?? 'en-US', () =>
                            renderSingleChart(chart, context),
                        ),
                ),
            warnings,
        );
        degraded.push(...result.degraded);
        warnings.push(...result.warnings);
        return {
            id: chart.id,
            kind: result.kind,
            body: result.body,
            width: result.width,
            height: result.height,
            warnings,
            degraded,
            error: null,
        };
    } catch (error) {
        if (isChartTypeError(error)) {
            return {
                id: chart.id,
                kind: 'svg',
                body: '',
                width: chart.size.width,
                height: chart.size.height,
                warnings,
                degraded,
                error: { code: error.code, message: error.message },
            };
        }
        const message =
            error instanceof Error
                ? `${error.name}: ${error.message}`
                : String(error);
        warnings.push(message);
        return {
            id: chart.id,
            kind: 'svg',
            body: '',
            width: chart.size.width,
            height: chart.size.height,
            warnings,
            degraded,
            error: { code: 'RENDER_FAILED', message },
        };
    }
};

/** 渲染整份请求；响应一定符合 RenderResponse（图表级错误在 charts[].error） */
export const renderRequest = (
    request: RenderRequest,
    options: RenderOptions = {},
): RenderResponse => {
    const charts = request.charts.map((chart) =>
        renderChart(chart, mergeContext(request.defaults, chart.context), options),
    );
    return {
        version: 1,
        renderer: { ...RENDERER_INFO },
        charts,
    };
};

export type { Size, RenderChartResult };
export { RENDERER_NAME };
