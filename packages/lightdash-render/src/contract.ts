/**
 * Python 调度层 ↔ TS 渲染层 的请求 / 响应契约。
 *
 * 字段与 lightdash-hub `src/cli/render/renderer/contract/render-contract.schema.json` 一一对应；
 * 这里用 zod 做「请求不合法 → 退出码 2」的校验，同时给响应一个自检 schema。
 *
 * chart / results 内部按契约「原样透传，渲染层只读需要的键」，因此只约束到对象层级，
 * 具体字段由各渲染器自行读取并对缺失 / 不合法的情况产出 chart 级 error。
 */
import { z } from 'zod/v3';

export const CONTRACT_VERSION = 1 as const;

export const RENDERER_NAME = 'lightdash-render';

/**
 * 渲染层支持的 chart type。`custom`（Vega-Lite）只做 spec 预处理，输出 `kind: "vega-spec"`，引擎在 Python 侧。
 */
export const CHART_TYPES = [
    'cartesian',
    'pie',
    'funnel',
    'treemap',
    'table',
    'big_number',
    'markdown',
    'custom',
] as const;

export type ChartType = (typeof CHART_TYPES)[number];

/** 渲染器内部可识别的 ECharts 系列类型（未知类型不允许静默出空图） */
export const ECHARTS_SERIES_TYPES = [
    'line',
    'bar',
    'scatter',
    'pie',
    'funnel',
    'treemap',
] as const;

export type EchartsSeriesType = (typeof ECHARTS_SERIES_TYPES)[number];

/** chart 级错误码（NO_DATA 为 v1 之后新增，Python 侧按 code 识别「无数据」） */
export const CHART_ERROR_CODES = [
    /** 请求不合法（缺字段、类型不对）——由 CLI 在协议层转成退出码 2 */
    'INVALID_REQUEST',
    /** 图表定义不合法 / 缺少渲染所需信息（layout / series / metricId …；custom 的 Vega-Lite spec 不是 JSON、不是对象 …） */
    'INVALID_CHART',
    /** 图表引用的字段在 results.fields / rows 中不存在 */
    'MISSING_FIELD',
    /** 该类型当前渲染器不支持 */
    'UNSUPPORTED_CHART_TYPE',
    /** 渲染成功但输出里没有任何系列图元 */
    'EMPTY_RENDER',
    /** 渲染过程抛异常 */
    'RENDER_FAILED',
    /**
     * 查询结果为空（results.rows 0 行，或按图表自定义范围过滤后 0 行）：是数据问题而非渲染失败，
     * 调度层据此出「无数据」占位。v1 契约之后新增，只增不改。
     */
    'NO_DATA',
] as const;

export type ChartErrorCode = (typeof CHART_ERROR_CODES)[number];

const jsonObject = z.record(z.string(), z.unknown());

/**
 * 镜像 YAML 原样透传时，可选对象 / 数组 / 字符串可能以 `null` 出现（Python 侧的 None）。
 * 契约里这些都是「可省略」而非「可为 null」，这里统一把 null 折成 undefined，避免同类请求被拒。
 */
const nullishRecord = z
    .record(z.string(), z.unknown())
    .nullish()
    .transform((value) => value ?? undefined);
const nullishArray = <T extends z.ZodTypeAny>(item: T) =>
    z
        .array(item)
        .nullish()
        .transform((value) => value ?? undefined);
const nullishString = z
    .string()
    .nullish()
    .transform((value) => value ?? undefined);

export const ContextSchema = z
    .object({
        isDashboard: z.boolean().optional(),
        minimal: z.boolean().optional(),
        titleHidden: z.boolean().optional(),
        fontFamily: z.string().optional(),
        locale: z.string().optional(),
    })
    .strict();

export type Context = z.infer<typeof ContextSchema>;

export const DEFAULT_CONTEXT: Required<Context> = {
    isDashboard: false,
    minimal: false,
    titleHidden: false,
    fontFamily: '',
    locale: 'zh-CN',
};

export const SizeSchema = z
    .object({
        width: z.number().int().min(1).max(20000),
        height: z.number().int().min(1).max(20000),
    })
    .strict();

export type Size = z.infer<typeof SizeSchema>;

export const ChartDefinitionSchema = z.object({
    chartConfig: jsonObject,
    metricQuery: jsonObject,
    tableConfig: nullishRecord,
    pivotConfig: nullishRecord,
    colorPalette: nullishArray(z.string()),
    metadata: nullishRecord,
});

export type ChartDefinition = z.infer<typeof ChartDefinitionSchema>;

export const ResultsSchema = z.object({
    rows: z.array(jsonObject),
    columns: nullishRecord,
    fields: nullishRecord,
    totalResults: z.number().int().min(0).nullish().transform((value) => value ?? undefined),
    metricQuery: nullishRecord,
    appliedFilters: nullishArray(jsonObject),
});

export type Results = z.infer<typeof ResultsSchema>;

export const RenderChartSchema = z
    .object({
        id: z.string().min(1),
        type: z.enum(CHART_TYPES),
        chart: ChartDefinitionSchema.nullish().transform((value) => value ?? undefined),
        results: ResultsSchema.nullish().transform((value) => value ?? undefined),
        size: SizeSchema,
        context: ContextSchema,
        markdown: nullishString,
    })
    .strict()
    .superRefine((chart, ctx) => {
        if (chart.type === 'markdown') {
            if (chart.markdown === undefined) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['markdown'],
                    message: 'type=markdown 时必须提供 markdown',
                });
            }
            return;
        }
        if (chart.chart === undefined) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['chart'],
                message: `type=${chart.type} 时必须提供 chart`,
            });
        }
        if (chart.results === undefined) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['results'],
                message: `type=${chart.type} 时必须提供 results`,
            });
        }
    });

export type RenderChart = z.infer<typeof RenderChartSchema>;

export const RenderRequestSchema = z
    .object({
        version: z.literal(CONTRACT_VERSION),
        defaults: ContextSchema.nullish().transform((value) => value ?? undefined),
        charts: z.array(RenderChartSchema).min(1),
    })
    .strict();

export type RenderRequest = z.infer<typeof RenderRequestSchema>;

export const RendererInfoSchema = z
    .object({
        name: z.string(),
        version: z.string(),
        echarts: z.string(),
        common: z.string().optional(),
    })
    .strict();

export type RendererInfo = z.infer<typeof RendererInfoSchema>;

export const RenderChartErrorSchema = z
    .object({
        code: z.string(),
        message: z.string(),
    })
    .strict();

export type RenderChartError = z.infer<typeof RenderChartErrorSchema>;

/** 响应里的产物类型：svg（ECharts SSR）/ html（table、big_number、markdown 片段）/ vega-spec（归一化后的 Vega-Lite spec JSON） */
export const RESULT_KINDS = ['svg', 'html', 'vega-spec'] as const;

export type ResultKind = (typeof RESULT_KINDS)[number];

export const RenderChartResultSchema = z
    .object({
        id: z.string(),
        kind: z.enum(RESULT_KINDS),
        body: z.string(),
        width: z.number().int().min(0),
        height: z.number().int().min(0),
        warnings: z.array(z.string()),
        degraded: z.array(z.string()),
        error: RenderChartErrorSchema.nullable(),
    })
    .strict();

export type RenderChartResult = z.infer<typeof RenderChartResultSchema>;

export const RenderResponseSchema = z
    .object({
        version: z.literal(CONTRACT_VERSION),
        renderer: RendererInfoSchema,
        charts: z.array(RenderChartResultSchema),
    })
    .strict();

export type RenderResponse = z.infer<typeof RenderResponseSchema>;

/** 协议级错误（写入 stderr 的一行 JSON） */
export const ProtocolErrorSchema = z
    .object({
        error: z
            .object({
                code: z.string(),
                message: z.string(),
                details: z.array(z.string()).optional(),
            })
            .strict(),
    })
    .strict();

export type ProtocolError = z.infer<typeof ProtocolErrorSchema>;

export class RequestValidationError extends Error {
    readonly details: string[];

    constructor(details: string[]) {
        super(`Invalid render request: ${details.join('; ')}`);
        this.name = 'RequestValidationError';
        this.details = details;
    }
}

/** 解析请求 JSON；失败抛 RequestValidationError（CLI 映射为退出码 2） */
export const parseRenderRequest = (input: unknown): RenderRequest => {
    const parsed = RenderRequestSchema.safeParse(input);
    if (parsed.success) return parsed.data;
    const details = parsed.error.issues.map(
        (issue) =>
            `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`,
    );
    throw new RequestValidationError(details);
};

/** 自检响应是否符合契约；返回 null 表示合法，否则返回错误说明列表 */
export const validateRenderResponse = (
    response: unknown,
): string[] | null => {
    const parsed = RenderResponseSchema.safeParse(response);
    if (parsed.success) return null;
    return parsed.error.issues.map(
        (issue) =>
            `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`,
    );
};
