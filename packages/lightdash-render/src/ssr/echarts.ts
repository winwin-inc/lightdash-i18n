/**
 * ECharts 6 SSR：option → SVG 字符串。
 *
 * 规则（设计文档 §6.3）：
 *   - `echarts.init(null, null, { renderer: 'svg', ssr: true, width, height })`
 *   - 强制 `animation: false`（否则 SVG 里带 keyframes 动画）
 *   - 显式 `backgroundColor`：默认 `#ffffff`；context.minimal 时透明
 *   - 校验 `series[].type`：未知类型 ECharts 会静默出空图，这里直接报错
 *   - 空渲染检测：系列图元数为 0（或构建阶段统计的有效数据点为 0）→ EMPTY_RENDER
 *   - 渲染期间的 console.* 全部截获，进对应 chart 的 warnings，不污染 stdout
 */
import * as echarts from 'echarts';
import {
    ECHARTS_SERIES_TYPES,
    type EchartsSeriesType,
} from '../contract';

export class RenderError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = 'RenderError';
        this.code = code;
    }
}

export type EchartsOption = Record<string, unknown>;

export interface EchartsRenderInput {
    option: EchartsOption;
    width: number;
    height: number;
    /** 已由调用方并入 option.textStyle.fontFamily；这里只用于兜底 */
    /** 默认 `#ffffff`；context.minimal 时传 `'transparent'` */
    backgroundColor?: string;
    /** 构建阶段统计的有效数据点数（见各 option 构建器），0 视为空渲染 */
    expectedPoints: number;
    /**
     * 有效数据点为 0 时的原因说明（构建器按字段 / 值分布诊断）；缺省用通用文案。
     * 只在 expectedPoints <= 0 时调用。
     */
    explainEmpty?: () => string | undefined;
}

export interface EchartsRenderResult {
    svg: string;
    seriesInfo: { type: string; count: number; leaves: number }[];
}

const isSeriesTypeAllowed = (type: unknown): type is EchartsSeriesType =>
    typeof type === 'string' &&
    (ECHARTS_SERIES_TYPES as readonly string[]).includes(type);

/** 校验 option.series[].type，未知类型不得静默出空图 */
export const validateSeriesTypes = (
    option: EchartsOption,
): EchartsSeriesType[] => {
    const series = option.series;
    const list = Array.isArray(series) ? series : series ? [series] : [];
    if (list.length === 0) {
        throw new RenderError('INVALID_CHART', 'option.series 为空');
    }
    const types: EchartsSeriesType[] = [];
    list.forEach((item, index) => {
        const type =
            item && typeof item === 'object'
                ? (item as { type?: unknown }).type
                : undefined;
        if (!isSeriesTypeAllowed(type)) {
            throw new RenderError(
                'INVALID_CHART',
                `series[${index}].type 不受支持: ${String(type)}`,
            );
        }
        types.push(type);
    });
    return types;
};

type ZrenderLike = {
    type?: string;
    ignore?: boolean;
    invisible?: boolean;
    childrenRef?: () => ZrenderLike[];
};

const countLeaves = (el: ZrenderLike | null | undefined): number => {
    if (!el || el.ignore || el.invisible) return 0;
    if (el.type === 'group') {
        return (el.childrenRef?.() ?? []).reduce(
            (acc, child) => acc + countLeaves(child),
            0,
        );
    }
    return 1;
};

/** 统计每个系列视图下的叶子图元数（series 图元），用于空渲染检测 */
type EChartsInternals = {
    getModel: () => {
        getSeries: () => Array<{
            subType: string;
            getData: () => { count: () => number };
        }>;
    };
    getViewOfSeriesModel: (seriesModel: unknown) => { group?: ZrenderLike } | undefined;
};

export const countSeriesLeaves = (
    chart: echarts.ECharts,
): { type: string; count: number; leaves: number }[] => {
    const internals = chart as unknown as EChartsInternals;
    const model = internals.getModel();
    return model.getSeries().map((seriesModel) => {
        let leaves = 0;
        try {
            const view = internals.getViewOfSeriesModel(seriesModel);
            leaves = countLeaves(view?.group);
        } catch {
            leaves = 0;
        }
        return {
            type: seriesModel.subType,
            count: seriesModel.getData().count(),
            leaves,
        };
    });
};

type ConsoleFn = (...args: unknown[]) => void;

/** 同步执行 fn，期间截获 console.{log,info,warn,error,debug} 到 warnings（抛异常时也已写入） */
export const captureConsole = <T>(
    fn: () => T,
    warnings: string[] = [],
): { result: T; warnings: string[] } => {
    const levels: Array<keyof Console> = [
        'log',
        'info',
        'warn',
        'error',
        'debug',
    ];
    const originals = new Map<keyof Console, ConsoleFn>();
    const format = (args: unknown[]): string =>
        args
            .map((arg) => {
                if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
                if (typeof arg === 'string') return arg;
                try {
                    return JSON.stringify(arg);
                } catch {
                    return String(arg);
                }
            })
            .join(' ');

    levels.forEach((level) => {
        const original = (console as unknown as Record<string, ConsoleFn>)[
            level
        ] as ConsoleFn;
        originals.set(level, original);
        (console as unknown as Record<string, ConsoleFn>)[level] = (
            ...args: unknown[]
        ) => {
            warnings.push(`[console.${level}] ${format(args)}`);
        };
    });
    try {
        const result = fn();
        return { result, warnings };
    } finally {
        originals.forEach((original, level) => {
            (console as unknown as Record<string, ConsoleFn>)[level] = original;
        });
    }
};

/**
 * zrender 给 SVG 内部标识符带上进程级自增计数器：实例 id（`zr0`/`zr1`…）与样式类序号
 * （`zr3-cls-12`），同一进程里第 N 次渲染与第 M 次渲染会得到不同名字。这些标识符只在
 * 该 SVG 自身内部引用（<style> 类名、clipPath id），这里按「文档内首次出现顺序」重新
 * 编号成 `zr-cls-N` / `zr-c-N`，让输出只取决于输入（批量里的位置、进程状态都不影响 golden）。
 */
export const normalizeSvg = (svg: string): string => {
    // 类名形如 zr3-cls-12，clipPath id 形如 zr0-c0
    const pattern = /\bzr\d+-(cls-|c)(\d+)\b/g;
    const mapping = new Map<string, string>();
    const counters = { cls: 0, c: 0 };
    const remap = (kind: 'cls' | 'c', name: string): string => {
        const existing = mapping.get(name);
        if (existing) return existing;
        const fresh = `zr-${kind}-${counters[kind]}`;
        counters[kind] += 1;
        mapping.set(name, fresh);
        return fresh;
    };
    return svg.replace(pattern, (match, kindPrefix: 'cls-' | 'c') =>
        remap(kindPrefix === 'cls-' ? 'cls' : 'c', match),
    );
};

export const renderEchartsOption = (
    input: EchartsRenderInput,
): EchartsRenderResult => {
    const { option, width, height, expectedPoints } = input;
    validateSeriesTypes(option);

    const backgroundColor = input.backgroundColor ?? '#ffffff';

    const chart = echarts.init(null, null, {
        renderer: 'svg',
        ssr: true,
        width,
        height,
    });
    let svg: string;
    let seriesInfo: ReturnType<typeof countSeriesLeaves>;
    // ECharts 在非 production 下会跑一些「两次布局结果必须一致」的开发期断言（轴标签换行 / 留白重排时
    // 会抛出空 message 的 Error）；打包产物里 NODE_ENV 已内联成 production，这里让 tsx / 测试路径与之一致
    // 浏览器里没有 process（浏览器构建把 NODE_ENV 已 define 成 "production"）：跳过这段设置
    const hasProcess = typeof process !== 'undefined';
    const previousNodeEnv = hasProcess ? process.env.NODE_ENV : undefined;
    if (hasProcess && previousNodeEnv !== 'production')
        process.env.NODE_ENV = 'production';
    try {
        chart.setOption({
            ...option,
            animation: false,
            backgroundColor,
        } as echarts.EChartsCoreOption);
        svg = chart.renderToSVGString();
        seriesInfo = countSeriesLeaves(chart);
    } finally {
        if (hasProcess) {
            if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = previousNodeEnv;
        }
        chart.dispose();
    }

    const totalLeaves = seriesInfo.reduce((acc, s) => acc + s.leaves, 0);
    const totalData = seriesInfo.reduce((acc, s) => acc + s.count, 0);
    if (expectedPoints <= 0) {
        const reason = input.explainEmpty?.();
        throw new RenderError(
            'EMPTY_RENDER',
            `输出里没有任何有效数据点${reason ? `：${reason}` : '（有效数据点 0）'}`,
        );
    }
    if (totalLeaves <= 0 || totalData <= 0) {
        throw new RenderError(
            'EMPTY_RENDER',
            `输出里没有任何系列图元（有效数据点 ${expectedPoints}，图元 ${totalLeaves}，数据项 ${totalData}）`,
        );    }
    if (!/<svg[\s>]/.test(svg)) {
        throw new RenderError('RENDER_FAILED', 'ECharts 未输出 <svg> 文档');
    }
    return { svg: normalizeSvg(svg), seriesInfo };
};
