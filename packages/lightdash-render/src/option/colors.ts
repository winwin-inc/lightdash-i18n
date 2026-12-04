/**
 * 取色规则。对应前端：
 *   - 系列标识符：fe/hooks/useChartColorConfig/utils.ts `calculateSeriesLikeIdentifier`
 *   - 默认色表：fe/components/LightdashVisualization/VisualizationProvider.tsx:404-447 `fallbackColors`
 *   - 系列取色优先级：同文件 `getSeriesColor` :573-650（非哈希同步模式）
 *   - 饼图分组取色：同文件 `getGroupColor` / `getGroupColors` + useChartColorConfig.tsx
 *     `calculateKeyColorAssignment`
 *
 * 离线渲染不涉及看板级「同步图表颜色」（PostHog 开关 + 看板色表），只复刻非哈希路径。
 */
import {
    ECHARTS_DEFAULT_COLORS,
    isDimension,
    type ItemsMap,
    type PivotReference,
    type Series,
} from '../common';
import { getColorFromPalette } from '../utils/color';

export type SeriesLike = {
    color?: string;
    /** 运行时系列上的透视引用 */
    pivotReference?: PivotReference;
    /** 配置里的系列 */
    encode?: { yRef?: PivotReference };
};

export const resolvePalette = (
    colorPalette: readonly string[] | undefined,
): string[] =>
    colorPalette && colorPalette.length > 0
        ? [...colorPalette]
        : [...ECHARTS_DEFAULT_COLORS];

/**
 * 复刻 `calculateSeriesLikeIdentifier`：返回 [分组键, 完整标识符]。
 * 透视系列：分组键 = 指标字段（多值时带 `_nN`），标识符 = 透视值；非透视系列两者都是字段。
 */
export const calculateSeriesLikeIdentifier = (
    series: SeriesLike,
): [string, string] => {
    const baseField =
        series.pivotReference?.field ?? series.encode?.yRef?.field ?? '';

    const pivotValues = (
        series.pivotReference?.pivotValues ??
        series.encode?.yRef?.pivotValues ??
        []
    ).map(({ value }) => `${value}`);

    const pivotValuesSubPath =
        pivotValues.length > 0 ? pivotValues.join('.') : null;

    const baseFieldPathParts = baseField.split('.');
    const baseFieldPath =
        pivotValuesSubPath &&
        baseFieldPathParts[baseFieldPathParts.length - 1] === pivotValuesSubPath
            ? baseFieldPathParts.slice(0, -1).join('.')
            : baseField;

    const completeIdentifier = pivotValuesSubPath ?? baseFieldPath;

    return [
        `${baseFieldPath}${
            pivotValues.length === 1 ? '' : `_n${pivotValues.length}`
        }`,
        completeIdentifier,
    ];
};

/** 系列在 metadata 里的 key（calculateSeriesLikeIdentifier(series).join('.')） */
export const getSeriesMetadataKey = (series: SeriesLike): string =>
    calculateSeriesLikeIdentifier(series).join('.');

/**
 * 非哈希模式的系列取色器。优先级：
 * series.color > metadata[serieId].color > 透视维度 colors[value] > 按标识符降序分配调色板
 */
export const createSeriesColorResolver = ({
    itemsMap,
    metadata,
    colorPalette,
    allSeries,
}: {
    itemsMap: ItemsMap;
    metadata: Record<string, { color?: string }> | undefined;
    colorPalette: string[];
    allSeries: SeriesLike[];
}): ((series: SeriesLike) => string) => {
    const sortedSeriesIdentifiers = allSeries
        .map((series) => calculateSeriesLikeIdentifier(series).join('|'))
        // 前端用 localeCompare（随浏览器 locale）；离线固定 en 排序保证可复现
        .sort((a, b) => b.localeCompare(a, 'en'));

    const fallbackColors: Record<string, string> = Object.fromEntries(
        sortedSeriesIdentifiers.map((identifier, i) => [
            identifier,
            getColorFromPalette(i, colorPalette),
        ]),
    );

    return (seriesLike: SeriesLike): string => {
        if (seriesLike.color) return seriesLike.color;

        const seriesIdentifier = calculateSeriesLikeIdentifier(seriesLike);
        const serieId = seriesIdentifier.join('.');
        const metadataColor = metadata?.[serieId]?.color;
        if (metadataColor) return metadataColor;

        const pivot =
            seriesLike.pivotReference?.pivotValues?.[0] ??
            seriesLike.encode?.yRef?.pivotValues?.[0];
        if (pivot) {
            const { field, value } = pivot;
            const dimension = itemsMap[field];
            if (dimension && isDimension(dimension) && typeof value === 'string') {
                const colors = dimension.colors;
                if (colors && colors[value]) return colors[value];
            }
        }

        return (
            fallbackColors[seriesIdentifier.join('|')] ??
            getColorFromPalette(0, colorPalette)
        );
    };
};

/** 按分组键依次分配调色板下标（`calculateKeyColorAssignment` 非哈希分支） */
export const createKeyColorAssigner = (colorPalette: string[]) => {
    const groups = new Map<string, Map<string, number>>();
    return (group: string, identifier: string): string => {
        if (!identifier || identifier === 'null') {
            return colorPalette[0] ?? '#868e96';
        }
        let groupMappings = groups.get(group);
        if (groupMappings && groupMappings.has(identifier)) {
            return getColorFromPalette(groupMappings.get(identifier)!, colorPalette);
        }
        if (!groupMappings) {
            groupMappings = new Map<string, number>();
            groups.set(group, groupMappings);
        }
        const nextIdx = (groupMappings.get('__idx__') ?? -1) + 1;
        const colorHex = getColorFromPalette(nextIdx, colorPalette);
        groupMappings.set('__idx__', nextIdx);
        groupMappings.set(identifier, nextIdx);
        return colorHex;
    };
};

/** 饼图 `getGroupColor`：透视维度 colors > 分组调色板 */
export const createGroupColorResolver = ({
    itemsMap,
    colorPalette,
}: {
    itemsMap: ItemsMap;
    colorPalette: string[];
}) => {
    const assign = createKeyColorAssigner(colorPalette);
    return (groupPrefix: string, identifier: string): string => {
        const dimension = itemsMap[groupPrefix];
        if (dimension && isDimension(dimension)) {
            const colors = dimension.colors;
            if (colors && colors[identifier]) return colors[identifier];
        }
        return assign(groupPrefix, identifier);
    };
};

/** 从 chartConfig / chart 顶层读取 metadata（契约两处都允许放） */
export const readMetadata = (
    chartMetadata: Record<string, unknown> | undefined,
    configMetadata: unknown,
): Record<string, { color?: string }> | undefined => {
    const candidate =
        (configMetadata && typeof configMetadata === 'object'
            ? configMetadata
            : chartMetadata) as Record<string, unknown> | undefined;
    if (!candidate) return undefined;
    const result: Record<string, { color?: string }> = {};
    for (const [key, value] of Object.entries(candidate)) {
        if (value && typeof value === 'object' && 'color' in value) {
            const color = (value as { color?: unknown }).color;
            if (typeof color === 'string') result[key] = { color };
        }
    }
    return result;
};

export const getValidStack = (series: {
    type: string;
    areaStyle?: unknown;
    stack?: string;
}): string | undefined =>
    series.type === 'bar' || !!series.areaStyle ? series.stack : undefined;

export type { Series };
