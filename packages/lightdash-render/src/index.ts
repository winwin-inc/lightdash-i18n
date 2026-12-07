/**
 * lightdash-render 库入口（CLI 见 src/cli.ts）。
 */
export {
    CONTRACT_VERSION,
    RENDERER_NAME,
    CHART_TYPES,
    CHART_ERROR_CODES,
    RESULT_KINDS,
    ContextSchema,
    SizeSchema,
    RenderRequestSchema,
    RenderResponseSchema,
    RenderChartResultSchema,
    parseRenderRequest,
    validateRenderResponse,
    RequestValidationError,
    DEFAULT_CONTEXT,
    type Context,
    type Size,
    type ChartType,
    type ResultKind,
    type ChartDefinition,
    type Results,
    type RenderChart,
    type RenderRequest,
    type RenderResponse,
    type RenderChartResult,
    type RenderChartError,
    type RendererInfo,
    type ProtocolError,
} from './contract';
export { renderRequest, renderChart, mergeContext, type RenderOptions } from './render';
export { RENDERER_INFO } from './version';
export { buildCartesianOption } from './option/cartesian';
export { buildPieOption } from './option/pie';
export { buildFunnelOption } from './option/funnel';
export { buildTreemapOption } from './option/treemap';
export { buildTableHtml } from './html/table';
export { buildBigNumberHtml } from './html/bignum';
export { renderMarkdown, renderInline } from './html/markdown';
export { renderEchartsOption, captureConsole, RenderError } from './ssr/echarts';
export { buildCustomSpec, parseCustomSpec } from './vega/custom';
