/**
 * custom（Vega-Lite 自定义图）：镜像里的 spec + 查询结果 + tile 内容盒 → 归一化后的 Vega-Lite spec。
 *
 * 输出 `kind: "vega-spec"`、body 为 spec 的 JSON 字符串（稳定键序），引擎（vl-convert / vega）在 Python 侧。
 * 预处理**直接复用前端 CustomVisualization 的纯函数**（经本目录 frontend.ts 只 import 具体文件，不经 `responsive/index.ts` 桶文件，
 * 它再导出 `useViewportWidth` → React），保证与线上零漂移。对应 fe/components/CustomVisualization/index.tsx
 * 的 `specPipeline`：
 *   1. responsive/decomposeCustomVisSpec.ts：取 desktop spec（mobile 忽略），拿到 `rewrite` 标志；删根级 lightdash / rewrite
 *   2. rewriteVegaSpecFieldLabels.ts `prepareSpecForVega`：`rewrite` 为真时 label → fieldId 改写（itemsMap + 结果列名）
 *   3. 本目录 inlineValues.ts（复制自 prepareCustomVisSpecForClipboard.ts）：嵌套 `{ name: "values" }` 内联，
 *      根级 `data = { values: rows }`（前端由 react-vega 注入；根级 data.format 随之丢弃，与前端一致）
 *   4. normalizeVegaSpecSizing.ts：单视图 / layer 的 width/height 覆盖为容器；复合视图逐子视图分配像素 + 轴预留 padding
 *   5. normalizeVegaSpecSizing.ts `getVegaAutosizeConfig`：autosize（复合 → pad + contains padding，否则 fit）
 * 离线没有「容器」，唯一需要换算的是：`'container'` 尺寸换成内容盒像素（前端是桌面路径：'container' + vega-embed 按容器
 * 实际宽高 fit），其余一律照搬。
 */
// eslint-disable-next-line import/no-relative-packages -- 仅类型：前端包的 VegaSpec 别名（跨包复用前端纯函数，见 frontend.ts）
import type { VegaSpec } from '../../../frontend/src/components/CustomVisualization/responsive/types';
import type { ChartDefinition, Size, Context } from '../contract';
import type { ItemsMap, ResultRow } from '../common';
import type { RenderedChart } from '../render';
import { ChartBuildError } from '../option/series';
import { stableStringify } from '../utils/stableJson';
import {
    normalizeVegaSpecSizing,
    getVegaAutosizeConfig,
    isCompositeVegaSpec,
    prepareSpecForVega,
    decomposeCustomVisSpec,
} from './frontend';
import { inlineValues } from './inlineValues';
import { collectExternalAssetWarnings } from './externalAssets';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

/** Vega-Lite 视图的根键：至少要有其一才算 Vega-Lite 结构（同 Python 侧 vega.chart_spec 的检查） */
const VIEW_KEYS = ['mark', 'layer', 'concat', 'hconcat', 'vconcat', 'facet', 'repeat'] as const;

/** 复合视图里「子视图」所在的键（数组）与包裹子视图的键（对象） */
const CHILD_VIEW_LIST_KEYS = ['layer', 'hconcat', 'vconcat', 'concat'] as const;
const CHILD_VIEW_OBJECT_KEYS = ['spec'] as const;

/**
 * 取镜像里的 Vega-Lite spec：`chartConfig.config.spec` 为对象或 JSON 字符串。
 * 不合法 → INVALID_CHART（不是协议错误：请求本身符合契约，是图表定义的问题）。
 */
export const parseCustomSpec = (chart: ChartDefinition): VegaSpec => {
    const chartConfig = chart.chartConfig.config;
    if (!isPlainObject(chartConfig) || chartConfig.spec === undefined || chartConfig.spec === null) {
        throw new ChartBuildError('INVALID_CHART', '自定义图表缺少 Vega-Lite spec（chartConfig.config.spec）');
    }
    let spec: unknown = chartConfig.spec;
    if (typeof spec === 'string') {
        try {
            spec = JSON.parse(spec);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new ChartBuildError('INVALID_CHART', `自定义图表的 spec 不是合法 JSON: ${reason}`);
        }
    }
    if (!isPlainObject(spec)) {
        throw new ChartBuildError('INVALID_CHART', '自定义图表的 spec 必须是 JSON 对象');
    }
    const schema = spec.$schema;
    if (typeof schema === 'string' && schema !== '' && !schema.includes('vega-lite')) {
        throw new ChartBuildError('INVALID_CHART', `自定义图表不是 Vega-Lite 规格（$schema: ${schema}）`);
    }
    if (!VIEW_KEYS.some((key) => key in spec)) {
        throw new ChartBuildError('INVALID_CHART', '无法识别自定义图表的 Vega-Lite 结构（缺 mark / layer / concat / facet / repeat）');
    }
    return spec;
}

/**
 * 查询结果 → 前端的 `series`（fe/hooks/useCustomVisualizationConfig.ts `convertRowsToSeries`）：
 * 每格取 `value.raw`，不做格式化——日期 / 数值的解析交给 Vega-Lite（与线上一致）。
 */
export const toVegaSeries = (rows: ResultRow[]): Record<string, unknown>[] =>
    rows.map((row) =>
        Object.fromEntries(
            Object.entries(row).map(([key, cell]) => [key, cell?.value?.raw]),
        ),
    );

/**
 * `'container'` 尺寸 → 内容盒像素：根级以及各层子视图（layer / concat / facet / repeat 的 spec）。
 * `normalizeVegaSpecSizing` 已把复合视图的子视图换成像素并剥掉根级 container，这里兜底单视图 / layer 的根级，
 * 以及作者写在 layer 子项里的 container（Vega-Lite 没有 containerSize() 可求值）。
 */
export const replaceContainerSizing = (spec: VegaSpec, size: Size): VegaSpec => {
    const visit = (view: unknown): unknown => {
        if (!isPlainObject(view)) return view;
        const result: Record<string, unknown> = { ...view };
        if (view.width === 'container') result.width = size.width;
        if (view.height === 'container') result.height = size.height;
        for (const key of CHILD_VIEW_LIST_KEYS) {
            if (Array.isArray(result[key])) result[key] = (result[key] as unknown[]).map(visit);
        }
        for (const key of CHILD_VIEW_OBJECT_KEYS) {
            if (isPlainObject(result[key])) result[key] = visit(result[key]);
        }
        return result;
    };
    return visit(spec) as VegaSpec;
};

/** Vega-Lite autosize 的归一（vega-lite `normalizeAutoSize` 里的 `_normalizeAutoSize`）：字符串 → { type } */
const normalizeAutosize = (value: unknown): VegaAutosize => {
    if (typeof value === 'string') return { type: value };
    return isPlainObject(value) ? (value as VegaAutosize) : {};
};

type VegaAutosize = { type?: string; contains?: string; resize?: boolean; [key: string]: unknown };

/**
 * 写进输出 spec 顶级的 autosize = 前端在浏览器里的**实际生效值**。
 *
 * vega-lite `normalizeAutoSize` 的合并顺序：
 *   { type: 'pad' } → container 尺寸的默认（fit + contains: padding，仅单视图 / layer）
 *   → config.autosize（前端经 vega-embed 的 config 传入，即 getVegaAutosizeConfig；spec.config.autosize 优先于它）
 *   → spec 顶级 autosize
 * 复合视图不支持 fit（vega-lite 会降成 pad）。离线没有 vega-embed 的 config 参数，所以把合并结果显式写出来；
 * 单视图用 `contains: 'padding'`，与前端「container + fit → SVG 恰好等于容器」一致（内容盒 = width/height）。
 */
export const resolveAutosize = (
    spec: VegaSpec,
    isDashboard: boolean,
): VegaAutosize => {
    const composite = isCompositeVegaSpec(spec);
    const embedded = getVegaAutosizeConfig(spec, isDashboard, undefined, {
        continuousResize: false,
    });
    const config = spec.config;
    const merged: VegaAutosize = {
        ...(composite ? { type: 'pad' } : { type: 'fit', contains: 'padding' }),
        ...embedded,
        ...normalizeAutosize(isPlainObject(config) ? config.autosize : undefined),
        ...normalizeAutosize(spec.autosize),
    };
    if (composite && merged.type === 'fit') merged.type = 'pad';
    return merged;
};

export type CustomSpecInput = {
    chart: ChartDefinition;
    /** 已归一成前端 ResultRow 形态的结果行（option/rows.ts） */
    rows: ResultRow[];
    /** results.fields（含 metricOverrides.formatOptions）构建的 itemsMap，与前端 useVisualizationContext 同源 */
    itemsMap: ItemsMap;
    /** tile 内容盒，像素 */
    size: Size;
    context: Required<Context>;
};

/** 预处理入口：抛 ChartBuildError（INVALID_CHART），由 render 层转成 charts[].error */
export const buildCustomSpec = ({ chart, rows, itemsMap, size, context }: CustomSpecInput): RenderedChart => {
    const rawSpec = parseCustomSpec(chart);
    const series = toVegaSeries(rows);

    // 1. desktop spec + rewrite 标志（忽略 lightdash.responsive.mobile）
    const { desktop, rewrite } = decomposeCustomVisSpec(rawSpec);
    // 2. rewrite：label → fieldId。fieldIds 同前端 useCustomVisualizationConfig：结果首行的列名
    const fieldIds = Object.keys(series[0] ?? {});
    const rewritten =
        prepareSpecForVega(
            rewrite ? { ...desktop, rewrite: true } : desktop,
            itemsMap,
            fieldIds,
        ) ?? desktop;

    // 3. 数据内联：根级 data = { values: rows }，嵌套 { name: "values" } 引用展开
    const specWithData = inlineValues(rewritten as VegaSpec, series);

    // 4. 尺寸：单视图 / layer → 容器（这里换成内容盒像素）；复合视图逐子视图分配像素 + 轴预留 padding
    const sized = replaceContainerSizing(
        normalizeVegaSpecSizing(specWithData, size, series),
        size,
    );

    // 5. autosize：前端在浏览器里实际生效的值
    const finalSpec: VegaSpec = { ...sized, autosize: resolveAutosize(specWithData, context.isDashboard) };

    // 外部资源不拒绝，只逐处给 warning（Python 侧决定是否加载）
    const warnings = collectExternalAssetWarnings(finalSpec);

    return {
        kind: 'vega-spec',
        body: stableStringify(finalSpec),
        width: size.width,
        height: size.height,
        degraded: [],
        warnings,
    };
};
