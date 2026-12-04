/**
 * 轴配置。对应前端：
 *   - getAxisTypeFromField：fe/hooks/echarts/useEchartsCartesianConfig.ts:118-169
 *   - getSinglePointTimeAxisConfig / getWeekAxisConfig：同文件 :2920-2993
 *   - getCartesianAxisFormatterConfig：common/src/visualizations/helpers/getCartesianAxisFormatterConfig.ts
 *   - getAxisDefaultMinValue / MaxValue：同文件 :262-283, :352-368
 *   - getMinAndMaxValues / getMinAndMaxReferenceLines：同文件 :675-903（参考线参与轴范围）
 *   - 零轴对齐（双轴 min / max 对齐）：同文件 :3330-3660
 *   - flipAxes 左侧类目轴留白：同文件 :1446-1494 `getFlipAxesLeftAxisTitle` / `getFlipAxesLeftYAxisLayoutConfig`
 *   - getEchartAxes：同文件 :2996-4045（四条轴：xAxis[0] 底、xAxis[1] 顶、yAxis[0] 左、yAxis[1] 右；
 *     翻转图里 xAxis[1] / yAxis[0] 可以是真实轴；非翻转图的顶轴是隐藏的占位轴）
 *
 * 轴范围（min / max）的取值链与前端逐项一致：用户配置 > 参考线越界 > 「抬高低点 / 压低高点」启发式。
 * 启发式在前端是把 `getAxisDefaultMinValue` 这个**函数**直接交给 ECharts（ECharts 用真实数据范围回调），
 * 离线同样把函数传给 ECharts，保证口径一致。
 */
import {
    CartesianSeriesType,
    DimensionType,
    MetricType,
    TableCalculationType,
    TimeFrames,
    isDimension,
    isField,
    isCustomBinDimension,
    isTableCalculation,
    isCustomSqlDimension,
    getItemType,
    getItemLabelWithoutTableName,
    getDateGroupLabel,
    formatItemValue,
    hasFormatOptions,
    isTimeInterval,
    getAxisMinInterval,
    getAxisLabelFormatter,
    getAxisName,
    type ItemsMap,
    type ResultRow,
    type Item,
    type Series,
} from '../common';
import { estimateTextWidth } from '../utils/text';

export type AxisType = 'value' | 'category' | 'time';

/** 轴上的一条配置（chartConfig.eChartsConfig.xAxis[] / yAxis[] 元素） */
export type AxisConfig = {
    name?: string;
    nameGap?: number;
    min?: string | number;
    max?: string | number;
    minOffset?: string;
    maxOffset?: string;
    inverse?: boolean;
    rotate?: number;
    sortType?: string;
    axisLineOnZero?: boolean;
};

/** fe/hooks/cartesianChartConfig/useCartesianChartConfig.ts `EMPTY_X_AXIS`（没有可用维度时的占位 X 轴） */
export const EMPTY_X_AXIS = 'empty_x_axis';

/** fe/components/VisualizationConfigs/ChartConfigPanel/Grid/constants.ts `defaultAxisLabelGap` */
export const AXIS_LABEL_GAP = 20;

/** useEchartsCartesianConfig.ts `getAxisTypeFromField` */
export const getAxisTypeFromField = (
    item: Item | undefined,
    hasReferenceLine?: boolean,
): AxisType => {
    if (item && isCustomBinDimension(item)) return 'category';
    if (item && isTableCalculation(item) && !item.type) return 'value';
    if (
        item &&
        (isField(item) || isTableCalculation(item) || isCustomSqlDimension(item))
    ) {
        const type = getItemType(item);
        switch (type) {
            case TableCalculationType.NUMBER:
            case DimensionType.NUMBER:
            case MetricType.NUMBER:
            case MetricType.PERCENTILE:
            case MetricType.MEDIAN:
            case MetricType.AVERAGE:
            case MetricType.COUNT:
            case MetricType.COUNT_DISTINCT:
            case MetricType.SUM:
            case MetricType.MIN:
            case MetricType.MAX:
                return 'value';
            case DimensionType.TIMESTAMP:
            case MetricType.TIMESTAMP:
            case DimensionType.DATE:
            case MetricType.DATE:
            case TableCalculationType.DATE:
            case TableCalculationType.TIMESTAMP:
                // 周粒度且没有参考线时用类目轴，其余时间粒度交给 ECharts 的 time 轴
                if (
                    'timeInterval' in item &&
                    item.timeInterval === TimeFrames.WEEK &&
                    !hasReferenceLine
                ) {
                    return 'category';
                }
                return 'time';
            default:
                return 'category';
        }
    }
    return 'value';
};

const toInt = (value: unknown): number =>
    typeof value === 'number' ? value : parseInt(String(value));

/** `getAxisDefaultMinValue`：最小值远大于 0 时把轴起点抬到 min（柱状图关闭该启发式） */
export const getAxisDefaultMinValue = ({
    min,
    max,
}: {
    min: unknown;
    max: unknown;
}): number | undefined => {
    const numericMin = toInt(min);
    const numericMax = toInt(max);
    if (
        Number.isNaN(numericMin) ||
        Number.isNaN(numericMax) ||
        min instanceof Date ||
        max instanceof Date
    ) {
        return undefined;
    }
    if (numericMin >= 0 && numericMin > (numericMax - numericMin) * 3) {
        return numericMin;
    }
    return undefined;
};

/** `getAxisDefaultMaxValue`：最大值远小于 0 时把轴终点压到 max */
export const getAxisDefaultMaxValue = ({
    min,
    max,
}: {
    min: unknown;
    max: unknown;
}): number | undefined => {
    const numericMin = toInt(min);
    const numericMax = toInt(max);
    if (
        Number.isNaN(numericMin) ||
        Number.isNaN(numericMax) ||
        min instanceof Date ||
        max instanceof Date
    ) {
        return undefined;
    }
    if (
        numericMax < 0 &&
        Math.abs(numericMax) > Math.abs(numericMin - numericMax) * 3
    ) {
        return numericMax;
    }
    return undefined;
};

export type SinglePointTimeAxisConfig = {
    axisType?: 'category';
    data?: string[];
    axisTick?: { alignWithLabel: true; interval: 0 };
};

/** `getSinglePointTimeAxisConfig`：时间轴只有一个取值时切成类目轴，避免 ECharts 自动扩展刻度 */
export const getSinglePointTimeAxisConfig = ({
    axisId,
    rows,
    axisType,
    hasReferenceLine = false,
}: {
    axisId?: string;
    rows?: ResultRow[];
    axisType?: string;
    hasReferenceLine?: boolean;
}): SinglePointTimeAxisConfig => {
    if (!axisId || !rows || axisType !== 'time' || hasReferenceLine) return {};
    const uniqueValues = new Set<string>();
    for (const row of rows) {
        const raw = row[axisId]?.value.raw;
        if (raw !== undefined && raw !== null && raw !== '') {
            uniqueValues.add(String(raw));
        }
    }
    if (uniqueValues.size !== 1) return {};
    return {
        axisType: 'category',
        data: Array.from(uniqueValues),
        axisTick: { alignWithLabel: true, interval: 0 },
    };
};

/** dayjs.utc(x).format() 的等价输出：YYYY-MM-DDTHH:mm:ss+00:00 */
const dayjsUtcFormat = (date: Date): string =>
    `${date.toISOString().slice(0, 19)}+00:00`;

/** dayjs.utc(...) 的解析子集：'YYYY-MM-DD' / 'YYYY-MM-DD HH:mm[:ss]' / 时间戳，均按 UTC 墙钟 */
const toDateUtc = (value: unknown): Date | null => {
    if (typeof value === 'number') return new Date(value);
    if (typeof value !== 'string') return null;
    const m =
        /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(
            value,
        );
    if (!m) return null;
    const date = new Date(
        Date.UTC(
            Number(m[1]),
            Number(m[2]) - 1,
            Number(m[3]),
            Number(m[4] ?? 0),
            Number(m[5] ?? 0),
            Number(m[6] ?? 0),
        ),
    );
    return Number.isNaN(date.getTime()) ? null : date;
};

/** `getWeekAxisConfig`：周类目轴补齐连续周（前端用 dayjs.utc 逐周推进） */
export const getWeekAxisConfig = (
    axisId?: string,
    axisField?: Item,
    rows?: ResultRow[],
    axisType?: string,
): { data?: string[]; axisTick?: { alignWithLabel: true; interval: 0 } } => {
    if (!axisId || !rows || !axisField) return {};
    if (
        'timeInterval' in axisField &&
        axisField.timeInterval === TimeFrames.WEEK &&
        axisType === 'category'
    ) {
        const times = rows
            .map((row) => toDateUtc(row[axisId]?.value.raw))
            .filter((d): d is Date => d !== null)
            .map((d) => d.getTime());
        if (times.length === 0) return {};
        const min = Math.min(...times);
        const max = Math.max(...times);
        const week = 7 * 24 * 3600 * 1000;
        const continuousWeekRange: string[] = [];
        for (let t = min; t < max; t += week) {
            continuousWeekRange.push(dayjsUtcFormat(new Date(t)));
        }
        continuousWeekRange.push(dayjsUtcFormat(new Date(max)));
        return {
            data: continuousWeekRange,
            axisTick: { alignWithLabel: true, interval: 0 },
        };
    }
    return {};
};

/** common `hasFormatting`：字段是否带格式配置 */
const hasFormatting = (item: Item | undefined): boolean => {
    if (!item) return false;
    if (hasFormatOptions(item)) return true;
    if (isTableCalculation(item)) return item.format !== undefined;
    if (isDimension(item) || isField(item)) {
        return (
            item.format !== undefined ||
            item.compact !== undefined ||
            item.round !== undefined
        );
    }
    return false;
};

/** common `getCartesianAxisFormatterConfig`：轴标签 formatter / 间距 / 旋转 */
export const getAxisFormatterConfig = ({
    axisItem,
    longestLabelWidth,
    rotate,
    defaultNameGap,
    show,
}: {
    axisItem: Item | undefined;
    longestLabelWidth?: number;
    rotate?: number;
    defaultNameGap?: number;
    show?: boolean;
}): Record<string, unknown> => {
    if (!show) {
        return {
            axisLabel: undefined,
            axisLine: { show },
            axisTick: { show },
        };
    }

    const isDateOrTimestampField =
        !!axisItem &&
        isField(axisItem) &&
        (axisItem.type === DimensionType.DATE ||
            axisItem.type === DimensionType.TIMESTAMP);
    const hasFormattingConfig = !isDateOrTimestampField && hasFormatting(axisItem);
    const timeInterval =
        axisItem && isDimension(axisItem) ? axisItem.timeInterval : undefined;
    const isTime = isTimeInterval(timeInterval);
    const axisMinInterval = isTime ? getAxisMinInterval(timeInterval) : null;
    const axisLabelFormatter = isTime
        ? getAxisLabelFormatter(timeInterval)
        : null;

    const axisConfig: Record<string, unknown> = {};

    if (isDateOrTimestampField) {
        axisConfig.axisLabel = {
            formatter: (value: unknown) =>
                formatItemValue(axisItem, value, false),
        };
    } else if (axisItem && (hasFormattingConfig || axisMinInterval)) {
        axisConfig.axisLabel = {
            formatter: (value: unknown) => formatItemValue(axisItem, value, true),
        };
    } else if (axisLabelFormatter) {
        axisConfig.axisLabel = {
            formatter: axisLabelFormatter,
            rich: { bold: { fontWeight: 'bold' } },
        };
    } else if (
        axisItem !== undefined &&
        isTableCalculation(axisItem) &&
        axisItem.type === undefined
    ) {
        axisConfig.axisLabel = {
            formatter: (value: unknown) => formatItemValue(axisItem, value),
        };
    } else if (
        axisItem &&
        isDimension(axisItem) &&
        timeInterval &&
        isTime &&
        [TimeFrames.WEEK_NUM, TimeFrames.WEEK].includes(timeInterval)
    ) {
        axisConfig.axisLabel = {
            formatter: (value: unknown) =>
                formatItemValue(axisItem, value, true),
        };
    }
    if (axisMinInterval) {
        axisConfig.minInterval = axisMinInterval;
    }

    axisConfig.nameGap = defaultNameGap || 0;
    if (rotate) {
        const rotateRadians = (rotate * Math.PI) / 180;
        const oppositeSide = (longestLabelWidth || 0) * Math.sin(rotateRadians);
        axisConfig.axisLabel = {
            ...(axisConfig.axisLabel || {}),
            rotate,
            margin: 12,
        };
        axisConfig.nameGap = oppositeSide + 15;
    } else {
        axisConfig.axisLabel = {
            ...(axisConfig.axisLabel || {}),
            hideOverlap: true,
            showMinLabel: true,
            showMaxLabel: true,
        };
    }

    return axisConfig;
};

// ---------------------------------------------------------------------------
// 数据范围 / 参考线 / 轴范围 / 零轴对齐（useEchartsCartesianConfig.ts:675-903、:3330-3660）
// ---------------------------------------------------------------------------

export type MinMax = number | string;

/** 轴范围取值：常量，或交给 ECharts 的回调（入参是 ECharts 统计出的真实数据范围） */
export type AxisBound = MinMax | ((extent: { min: unknown; max: unknown }) => number | undefined);

/** 前端 `dayjs(value, 'YYYY-MM-DD', false).isValid()` 的近似：ISO 日期前缀的字符串按日期比较 */
const isDateLikeString = (value: unknown): value is string =>
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value);

const minDate = (a: MinMax, b: string): MinMax => {
    if (typeof a === 'number') return b;
    return new Date(a) < new Date(b) ? a : b;
};

const maxDate = (a: MinMax, b: string): MinMax => {
    if (typeof a === 'number') return b;
    return new Date(a) > new Date(b) ? a : b;
};

/**
 * 前端 `getMinAndMaxValues`：若干字段在所有行上的最小 / 最大。初值是 [0, 0]（所以 min ≤ 0 ≤ max
 * 恒成立），日期字符串走日期比较，其余按 parseFloat。返回 [min, max]；没有字段时为 []。
 */
export const getMinAndMaxValues = (
    fieldIds: string[] | undefined,
    rows: ResultRow[],
): MinMax[] => {
    if (!fieldIds || fieldIds.length === 0) return [];
    const rawValues: unknown[] = [];
    fieldIds.forEach((fieldId) => {
        rows.forEach((row) => {
            rawValues.push(row[fieldId]?.value.raw);
        });
    });
    return rawValues.reduce<MinMax[]>((acc, value) => {
        if (isDateLikeString(value)) {
            return [minDate(acc[0]!, value), maxDate(acc[1]!, value)];
        }
        if (typeof value === 'string' || typeof value === 'number') {
            const currentNumber =
                typeof value === 'string' ? parseFloat(value) : value;
            const currentMin =
                typeof acc[0] === 'string' ? parseFloat(acc[0]) : acc[0]!;
            const currentMax =
                typeof acc[1] === 'string' ? parseFloat(acc[1]) : acc[1]!;
            if (!Number.isNaN(currentNumber)) {
                return [
                    currentNumber < currentMin ? currentNumber : currentMin,
                    currentNumber > currentMax ? currentNumber : currentMax,
                ];
            }
        }
        return acc as MinMax[];
    }, [0, 0]);
};

/**
 * 前端 `getResultValueArray(rows, true, true).minsAndMaxes`：dataset 每个键的 `Number(value)` 范围。
 * 前端取 `raw ?? formatted`，null 会落到 formatted（'∅' 之类非数字 → 跳过），离线的宽表行里 null 直接跳过。
 */
export const getDatasetMinsAndMaxes = (
    rows: Record<string, unknown>[],
): Record<string, { min: number; max: number }> => {
    const minMax: Record<string, { min: number; max: number }> = {};
    rows.forEach((row) => {
        Object.keys(row).forEach((key) => {
            const value = row[key];
            if (value === null || value === undefined) return;
            const numericValue = Number(value);
            if (Number.isNaN(numericValue)) return;
            if (!minMax[key]) {
                minMax[key] = { min: numericValue, max: numericValue };
            } else {
                minMax[key].min = Math.min(minMax[key].min, numericValue);
                minMax[key].max = Math.max(minMax[key].max, numericValue);
            }
        });
    });
    return minMax;
};

/** JS `<` 的语义：两边都是字符串按字典序，否则转数字（NaN → false） */
const looseLess = (a: unknown, b: unknown): boolean =>
    typeof a === 'string' && typeof b === 'string'
        ? a < b
        : Number(a) < Number(b);
const looseGreater = (a: unknown, b: unknown): boolean =>
    typeof a === 'string' && typeof b === 'string'
        ? a > b
        : Number(a) > Number(b);

/** 前端 `||` 链：取第一个 truthy 的值（0 / '' / undefined 都被跳过；函数是 truthy） */
const or = <T>(...values: Array<T | undefined>): T | undefined =>
    values.find((value) => Boolean(value));

export type ReferenceLineBounds = {
    referenceLineMinX?: MinMax;
    referenceLineMaxX?: MinMax;
    referenceLineMinLeftY?: MinMax;
    referenceLineMaxLeftY?: MinMax;
    referenceLineMinRightY?: MinMax;
    referenceLineMaxRightY?: MinMax;
    /** 数据范围（[0, 0] 初值口径），零轴对齐的兜底来源 */
    dataMinLeftY?: MinMax;
    dataMaxLeftY?: MinMax;
    dataMinRightY?: MinMax;
    dataMaxRightY?: MinMax;
};

/**
 * 前端 `getMinAndMaxReferenceLines`：没有参考线时全部为 undefined；有参考线时只在参考线越出
 * 数据范围时给出越界值（min / max 取值链里「用户配置 > 参考线 > 启发式」的第二级）。
 * 参考线的 min / max 沿用前端的 `values.sort()`（字典序）——单条参考线时无影响。
 */
export const getMinAndMaxReferenceLines = ({
    leftAxisFieldYIds,
    rightAxisYFieldIds,
    bottomAxisXFieldIds,
    rows,
    series,
    items,
}: {
    leftAxisFieldYIds: string[] | undefined;
    rightAxisYFieldIds: string[] | undefined;
    bottomAxisXFieldIds: string[] | undefined;
    rows: ResultRow[];
    series: Series[];
    items: ItemsMap;
}): ReferenceLineBounds => {
    const hasReferenceLines = series.some((serie) => {
        const data = serie.markLine?.data;
        return data !== undefined && data.length > 0;
    });
    if (!hasReferenceLines) return {};

    const referenceLineValues = (
        axis: 'yAxis' | 'xAxis',
        fieldIds: string[] | undefined,
    ): MinMax[] => {
        const values = series.flatMap<MinMax>((serie) => {
            const ref = axis === 'yAxis' ? serie.encode?.yRef : serie.encode?.xRef;
            if (!ref || !fieldIds || !fieldIds.includes(ref.field)) return [];
            if (!serie.markLine) return [];
            const field = items[ref.field];
            const fieldType = isField(field) ? field.type : undefined;
            const isDateType =
                fieldType === DimensionType.TIMESTAMP ||
                fieldType === MetricType.TIMESTAMP ||
                fieldType === DimensionType.DATE ||
                fieldType === MetricType.DATE;
            return (serie.markLine.data ?? []).reduce<MinMax[]>((acc, data) => {
                const axisValue = axis === 'yAxis' ? data.yAxis : data.xAxis;
                if (axisValue === undefined) return acc;
                if (isDateType) return [...acc, axisValue];
                const value = parseInt(axisValue);
                return Number.isNaN(value) ? acc : [...acc, value];
            }, []);
        });
        if (values.length === 0) return [];
        const min = [...values].sort()[0];
        const max = [...values].sort().reverse()[0];
        return [min!, max!];
    };

    const [minValueLeftY, maxValueLeftY] = getMinAndMaxValues(leftAxisFieldYIds, rows);
    const [minValueRightY, maxValueRightY] = getMinAndMaxValues(rightAxisYFieldIds, rows);
    const [minValueX, maxValueX] = getMinAndMaxValues(bottomAxisXFieldIds, rows);

    const [minReferenceLineX, maxReferenceLineX] = referenceLineValues('xAxis', bottomAxisXFieldIds);
    const [minReferenceLineLeftY, maxReferenceLineLeftY] = referenceLineValues('yAxis', leftAxisFieldYIds);
    const [minReferenceLineRightY, maxReferenceLineRightY] = referenceLineValues('yAxis', rightAxisYFieldIds);

    return {
        referenceLineMinX: looseLess(minReferenceLineX, minValueX) ? minReferenceLineX : undefined,
        referenceLineMaxX: looseGreater(maxReferenceLineX, maxValueX) ? maxReferenceLineX : undefined,
        referenceLineMinLeftY: looseLess(minReferenceLineLeftY, minValueLeftY)
            ? minReferenceLineLeftY
            : undefined,
        referenceLineMaxLeftY: looseGreater(maxReferenceLineLeftY, maxValueLeftY)
            ? maxReferenceLineLeftY
            : undefined,
        referenceLineMinRightY: looseLess(minReferenceLineRightY, minValueRightY)
            ? minReferenceLineRightY
            : undefined,
        referenceLineMaxRightY: looseGreater(maxReferenceLineRightY, maxValueRightY)
            ? maxReferenceLineRightY
            : undefined,
        dataMinLeftY: minValueLeftY,
        dataMaxLeftY: maxValueLeftY,
        dataMinRightY: minValueRightY,
        dataMaxRightY: maxValueRightY,
    };
};

/** `getAxisDataMin` / `getAxisDataMax`：优先 minsAndMaxes（按字段 id 取），其次参考线给出的数据范围 */
const getAxisDataBound = (
    axisFieldIds: string[] | undefined,
    fallbackValue: MinMax | undefined,
    minsAndMaxes: Record<string, { min: number; max: number }> | undefined,
    pick: 'min' | 'max',
): number | undefined => {
    if (!axisFieldIds || axisFieldIds.length === 0) return undefined;
    let result: number | undefined;
    for (const fieldId of axisFieldIds) {
        const entry = minsAndMaxes?.[fieldId];
        if (!entry) continue;
        const value = entry[pick];
        if (result === undefined || (pick === 'min' ? value < result : value > result)) {
            result = value;
        }
    }
    if (result === undefined && fallbackValue !== undefined) {
        const numericValue =
            typeof fallbackValue === 'number' ? fallbackValue : parseFloat(String(fallbackValue));
        if (!Number.isNaN(numericValue)) result = numericValue;
    }
    return result;
};

/** 前端 `calculateAlignedAxisRange`：按目标 0 值相对位置扩展轴范围，使两轴 0 刻度对齐 */
export const calculateAlignedAxisRange = (
    currentMin: number,
    currentMax: number,
    targetZeroPosition: number,
): { min: number; max: number } => {
    const range = currentMax - currentMin;
    if (targetZeroPosition <= 0.001) {
        return { min: Math.min(0, currentMin), max: currentMax };
    }
    if (targetZeroPosition >= 0.999) {
        return { min: currentMin, max: Math.max(0, currentMax) };
    }
    const minRangeForMax = currentMax / (1 - targetZeroPosition);
    const minRangeForMin = currentMin < 0 ? -currentMin / targetZeroPosition : 0;
    const maxAllowedRange = Math.max(range * 3, Math.abs(currentMax) * 2);
    const newRange = Math.min(Math.max(range, minRangeForMax, minRangeForMin), maxAllowedRange);
    const calculatedMin = 0 - targetZeroPosition * newRange;
    const calculatedMax = calculatedMin + newRange;
    return {
        min: Math.round(calculatedMin * 100) / 100,
        max: Math.round(calculatedMax * 100) / 100,
    };
};

export type AlignedAxisRange = {
    alignedLeftMin: number | undefined;
    alignedLeftMax: number | undefined;
    alignedRightMin: number | undefined;
    alignedRightMax: number | undefined;
};

/**
 * 零轴对齐（useEchartsCartesianConfig.ts:3436-3640）：左右都是数值轴且数据范围已知时，
 * 让两条轴的 0 刻度落在同一水平线上（一个轴有负数而另一个没有时，把另一个轴向下扩展到 0）。
 * 用户手动配置了 min / max 的轴不被调整。
 */
export const alignDualAxisZero = ({
    leftAxisType,
    rightAxisType,
    rightAxisYFieldIds,
    leftAxisDataMin,
    leftAxisDataMax,
    rightAxisDataMin,
    rightAxisDataMax,
    yAxisConfiguration,
}: {
    leftAxisType: string;
    rightAxisType: string;
    rightAxisYFieldIds: string[] | undefined;
    leftAxisDataMin: number | undefined;
    leftAxisDataMax: number | undefined;
    rightAxisDataMin: number | undefined;
    rightAxisDataMax: number | undefined;
    yAxisConfiguration: Partial<AxisConfig>[] | undefined;
}): AlignedAxisRange => {
    const result: AlignedAxisRange = {
        alignedLeftMin: undefined,
        alignedLeftMax: undefined,
        alignedRightMin: undefined,
        alignedRightMax: undefined,
    };
    const shouldAlignZeroAxis =
        leftAxisType === 'value' &&
        rightAxisType === 'value' &&
        !!rightAxisYFieldIds &&
        rightAxisYFieldIds.length > 0 &&
        leftAxisDataMin !== undefined &&
        rightAxisDataMin !== undefined &&
        leftAxisDataMax !== undefined &&
        rightAxisDataMax !== undefined;
    if (!shouldAlignZeroAxis) return result;

    const leftCrossesZero = leftAxisDataMin <= 0 && leftAxisDataMax >= 0;
    const rightCrossesZero = rightAxisDataMin <= 0 && rightAxisDataMax >= 0;
    const needsZeroAlignment =
        leftCrossesZero || rightCrossesZero || leftAxisDataMin < 0 || rightAxisDataMin < 0;
    if (!needsZeroAlignment) return result;

    const leftHasNegative = leftAxisDataMin < 0;
    const rightHasNegative = rightAxisDataMin < 0;
    const leftAllPositive = leftAxisDataMin >= 0;
    const rightAllPositive = rightAxisDataMin >= 0;

    const leftZeroPosition =
        leftAxisDataMax !== leftAxisDataMin
            ? (0 - leftAxisDataMin) / (leftAxisDataMax - leftAxisDataMin)
            : 0.5;
    const rightZeroPosition =
        rightAxisDataMax !== rightAxisDataMin
            ? (0 - rightAxisDataMin) / (rightAxisDataMax - rightAxisDataMin)
            : 0.5;
    if (Math.abs(leftZeroPosition - rightZeroPosition) <= 0.001) return result;

    const leftHasManualMin = yAxisConfiguration?.[0]?.min !== undefined;
    const leftHasManualMax = yAxisConfiguration?.[0]?.max !== undefined;
    const rightHasManualMin = yAxisConfiguration?.[1]?.min !== undefined;
    const rightHasManualMax = yAxisConfiguration?.[1]?.max !== undefined;

    if (rightHasNegative && !rightHasManualMin && !rightHasManualMax) {
        result.alignedRightMin = Math.min(0, rightAxisDataMin);
        result.alignedRightMax = rightAxisDataMax;
    }
    if (leftHasNegative && !leftHasManualMin && !leftHasManualMax) {
        result.alignedLeftMin = Math.min(0, leftAxisDataMin);
        result.alignedLeftMax = leftAxisDataMax;
    }
    if (rightHasNegative && leftAllPositive && !leftHasManualMin && !leftHasManualMax) {
        result.alignedLeftMin = 0;
        result.alignedLeftMax = leftAxisDataMax;
    }
    if (leftHasNegative && rightAllPositive && !rightHasManualMin && !rightHasManualMax) {
        result.alignedRightMin = 0;
        result.alignedRightMax = rightAxisDataMax;
    }

    const finalLeftMin = result.alignedLeftMin ?? leftAxisDataMin;
    const finalLeftMax = result.alignedLeftMax ?? leftAxisDataMax;
    const finalRightMin = result.alignedRightMin ?? rightAxisDataMin;
    const finalRightMax = result.alignedRightMax ?? rightAxisDataMax;

    const finalLeftZeroPosition =
        finalLeftMax !== finalLeftMin ? (0 - finalLeftMin) / (finalLeftMax - finalLeftMin) : 0.5;
    const finalRightZeroPosition =
        finalRightMax !== finalRightMin
            ? (0 - finalRightMin) / (finalRightMax - finalRightMin)
            : 0.5;

    if (Math.abs(finalLeftZeroPosition - finalRightZeroPosition) <= 0.001) return result;

    const shouldAdjustLeftForRightZero =
        rightHasNegative &&
        finalRightZeroPosition > 0.001 &&
        finalRightZeroPosition < 0.999 &&
        !leftHasManualMin &&
        !leftHasManualMax;
    const shouldAdjustRightForLeftZero =
        leftHasNegative &&
        finalLeftZeroPosition > 0.001 &&
        finalLeftZeroPosition < 0.999 &&
        !rightHasManualMin &&
        !rightHasManualMax;

    if (shouldAdjustLeftForRightZero) {
        const alignedRange = calculateAlignedAxisRange(finalLeftMin, finalLeftMax, finalRightZeroPosition);
        result.alignedLeftMin = alignedRange.min;
        result.alignedLeftMax = alignedRange.max;
    } else if (shouldAdjustRightForLeftZero) {
        const alignedRange = calculateAlignedAxisRange(finalRightMin, finalRightMax, finalLeftZeroPosition);
        result.alignedRightMin = alignedRange.min;
        result.alignedRightMax = alignedRange.max;
    } else if (!rightHasManualMin && !rightHasManualMax) {
        const alignedRange = calculateAlignedAxisRange(finalRightMin, finalRightMax, finalLeftZeroPosition);
        result.alignedRightMin = alignedRange.min;
        result.alignedRightMax = alignedRange.max;
    } else if (!leftHasManualMin && !leftHasManualMax) {
        const alignedRange = calculateAlignedAxisRange(finalLeftMin, finalLeftMax, finalRightZeroPosition);
        result.alignedLeftMin = alignedRange.min;
        result.alignedLeftMax = alignedRange.max;
    }
    return result;
};

/** 轴字段取值里最长的格式化串（`getLongestLabel`），用于估算轴标签宽度 */
export const getLongestLabel = ({
    rows,
    axisId,
}: {
    rows?: ResultRow[];
    axisId?: string;
}): string | undefined =>
    axisId && rows
        ? rows
              .map((row) => row[axisId]?.value.formatted)
              // 结果行缺这个键时 formatted 为 undefined：跳过（前端写法 `(p && … ? acc : p)` 会把 acc 变成 undefined）
              .reduce<string>(
                  (acc, p) => (p && acc.length > p.length ? acc : p) ?? acc,
                  '',
              )
        : undefined;

const getLongestTextFromValues = (values: unknown[]): string | undefined =>
    values.length === 0
        ? undefined
        : values.reduce<string>(
              (acc, value) => (String(value).length > acc.length ? String(value) : acc),
              '',
          );

/** flipAxes 左侧 Y 轴：只有用户配置的轴标题参与渲染与留白计算，不回落到字段默认名 */
export const getFlipAxesLeftAxisTitle = ({
    showYAxis,
    flipAxes,
    yAxisConfiguration,
}: {
    showYAxis?: boolean;
    flipAxes?: boolean;
    yAxisConfiguration?: Partial<AxisConfig>[];
}): string | undefined => {
    if (!showYAxis || !flipAxes) return undefined;
    return yAxisConfiguration?.[0]?.name?.trim() || undefined;
};

export type FlipAxesLeftYAxisLayout = {
    hasAxisTitle: boolean;
    categoryLabelWidth: number;
    /** grid.left：刻度标签 + 可选轴标题列（containLabel 必须关闭，否则会双倍留白） */
    gridLeft: number;
    /** nameGap：轴标题与轴线的距离，需覆盖刻度标签宽度，标题才能画在标签左外侧 */
    nameGap: number;
};

/** flipAxes 左侧类目轴的留白（前端用 DOM 测宽，离线用 estimateTextWidth 估算） */
export const getFlipAxesLeftYAxisLayoutConfig = ({
    categoryValues,
    axisTitle,
    showYAxis,
    axisLabelGap = AXIS_LABEL_GAP,
}: {
    categoryValues?: unknown[];
    axisTitle?: string;
    showYAxis?: boolean;
    axisLabelGap?: number;
}): FlipAxesLeftYAxisLayout => {
    const categoryLabelWidth = categoryValues?.length
        ? estimateTextWidth(getLongestTextFromValues(categoryValues))
        : 0;
    const hasAxisTitle = Boolean(showYAxis && axisTitle?.trim());
    // 竖排轴标题在水平方向约占一列字宽
    const verticalTitleWidth = hasAxisTitle ? 14 : 0;
    return {
        hasAxisTitle,
        categoryLabelWidth,
        gridLeft:
            categoryLabelWidth +
            axisLabelGap +
            (hasAxisTitle ? verticalTitleWidth + axisLabelGap : 0),
        nameGap: hasAxisTitle ? categoryLabelWidth + axisLabelGap : axisLabelGap,
    };
};

/** `resolveXAxisLineOnZero`：未配置时默认 true（ECharts 历史行为） */
export const resolveXAxisLineOnZero = (value: boolean | undefined): boolean =>
    value ?? true;

/**
 * 非翻转图的 xAxis[1] 是永不绑定系列的占位轴，隐藏轴线 / 刻度 / 标签；
 * 翻转图的 xAxis[1] 可以是真实第二轴，只控制 splitLine。
 */
export const isUnusedTopXAxis = ({
    flipAxes,
    topAxisXId,
}: {
    flipAxes?: boolean;
    topAxisXId?: string;
}): boolean => !flipAxes && !topAxisXId;

export const getTopXAxisVisualOverrides = ({
    flipAxes,
    topAxisXId,
    defaultSplitLineShow,
}: {
    flipAxes?: boolean;
    topAxisXId?: string;
    defaultSplitLineShow: boolean;
}): {
    axisLine?: { show: false };
    axisTick?: { show: false };
    axisLabel?: { show: false };
    splitLine: { show: boolean };
} => {
    if (isUnusedTopXAxis({ flipAxes, topAxisXId })) {
        return {
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: { show: false },
            splitLine: { show: false },
        };
    }
    return { splitLine: { show: defaultSplitLineShow } };
};

export const getXAxisLineConfig = ({
    axisLineOnZero,
    existingAxisLine,
}: {
    axisLineOnZero: boolean | undefined;
    existingAxisLine?: Record<string, unknown>;
}): { axisLine: Record<string, unknown> } => ({
    axisLine: {
        ...(existingAxisLine && typeof existingAxisLine === 'object' ? existingAxisLine : {}),
        onZero: resolveXAxisLineOnZero(axisLineOnZero),
    },
});

export type AxisContext = {
    itemsMap: ItemsMap;
    layout: {
        flipAxes?: boolean;
        xField?: string;
        yField?: string[];
        showGridX?: boolean;
        showGridY?: boolean;
        showXAxis?: boolean;
        showYAxis?: boolean;
    };
    /** 配置里的系列（validConfig.eChartsConfig.series 口径：含 hidden，不含 isFilteredOut），用于轴字段 / 参考线判断 */
    configSeries: Series[];
    /** 运行时系列（已剔除 hidden）：轴索引 / 柱状图判断用它，与前端 getEchartAxes 的入参一致 */
    visibleSeries?: Array<{ yAxisIndex?: number; type: string; yField: string }>;
    rows: ResultRow[];
    /** 透视展开后的 dataset 行每个键的 Number(value) 范围（零轴对齐优先用它） */
    minsAndMaxes?: Record<string, { min: number; max: number }>;
    xAxisConfig?: AxisConfig[];
    yAxisConfig?: AxisConfig[];
    stack100: boolean;
    /** 翻转图左侧类目轴的取值顺序（由调用方按 dataset 行去重得到；有值时注入 yAxis[0].data） */
    flipAxesCategoryData?: unknown[];
};

const maybeGetAxisDefaultMinValue = (allowFunction: boolean) =>
    allowFunction ? getAxisDefaultMinValue : undefined;

const maybeGetAxisDefaultMaxValue = (allowFunction: boolean) =>
    allowFunction ? getAxisDefaultMaxValue : undefined;

/**
 * 复刻 `getEchartAxes` 的四条轴：xAxis[0]（底）、xAxis[1]（顶）、yAxis[0]（左）、yAxis[1]（右）。
 * 翻转图里视觉 X 轴的配置来自 eChartsConfig.yAxis，视觉 Y 轴来自 eChartsConfig.xAxis。
 */
export const buildAxes = (ctx: AxisContext): {
    xAxis: Record<string, unknown>[];
    yAxis: Record<string, unknown>[];
} => {
    const { itemsMap, layout, rows, configSeries, minsAndMaxes, flipAxesCategoryData } = ctx;
    const flipAxes = !!layout.flipAxes;

    // 视觉 X 轴的配置来自 eChartsConfig.xAxis（翻转时来自 yAxis），视觉 Y 轴同理
    const xAxisConfiguration = flipAxes ? ctx.yAxisConfig : ctx.xAxisConfig;
    const yAxisConfiguration = flipAxes ? ctx.xAxisConfig : ctx.yAxisConfig;

    const xAxisItemId = flipAxes ? layout.yField?.[0] : layout.xField;
    const xAxisItem = xAxisItemId ? itemsMap[xAxisItemId] : undefined;
    const yAxisItemId = flipAxes ? layout.xField : layout.yField?.[0];

    // 前端按**运行时系列**（已剔除 hidden / isFilteredOut）的 xAxisIndex / yAxisIndex 取：
    // 翻转时运行时系列只有 xAxisIndex（= 配置的 yAxisIndex），否则只有 yAxisIndex；未配置的都是 undefined
    const runtimeSeries = ctx.visibleSeries ?? configSeries.map((serie) => ({ ...serie, yField: serie.encode?.yRef?.field ?? '' }));
    const selectedAxisInSeries = Array.from(
        new Set(runtimeSeries.map((serie) => serie.yAxisIndex)),
    );
    const isAxisTheSameForAllSeries = selectedAxisInSeries.length === 1;
    const selectedAxisIndex = selectedAxisInSeries[0] ?? 0;

    // 柱状图关闭「抬高低点 / 压低高点」的默认范围启发式
    const [allowFirstAxisDefaultRange, allowSecondAxisDefaultRange] = runtimeSeries.reduce<
        [boolean, boolean]
    >(
        (acc, serie) => {
            if (serie.type === CartesianSeriesType.BAR) {
                acc[serie.yAxisIndex ?? 0] = false;
            }
            return acc;
        },
        [true, true],
    );

    const showGridX = !!layout.showGridX;
    const showGridY = !!layout.showGridY;
    const showXAxis = layout.showXAxis !== undefined ? layout.showXAxis : true;
    const showYAxis = layout.showYAxis !== undefined ? layout.showYAxis : true;

    const seriesHasXReferenceLine = configSeries.some((s) =>
        s.markLine?.data?.some((d) => d.xAxis !== undefined),
    );
    const seriesHasYReferenceLine = configSeries.some((s) =>
        s.markLine?.data?.some((d) => d.yAxis !== undefined),
    );

    // 非翻转图没有顶轴；翻转图里 xAxis[1] / yAxis[1] 可以是真实的第二轴
    const topAxisXFieldIds = flipAxes
        ? configSeries.filter((serie) => serie.yAxisIndex === 1).map((s) => s.encode.yRef.field)
        : undefined;
    const topAxisXId = topAxisXFieldIds?.[0] || undefined;
    const bottomAxisXFieldIds = flipAxes
        ? configSeries.filter((serie) => serie.yAxisIndex === 0).map((s) => s.encode.yRef.field)
        : [];
    const bottomAxisXId = bottomAxisXFieldIds?.[0] || xAxisItemId;
    const leftAxisYFieldIds = flipAxes
        ? layout.xField
            ? [layout.xField]
            : []
        : runtimeSeries.filter((serie) => serie.yAxisIndex === 0).map((s) => s.yField);
    const leftAxisYId = leftAxisYFieldIds?.[0] || yAxisItemId;
    // 翻转图没有右 Y 轴
    const rightAxisYFieldIds = runtimeSeries
        .filter((serie) => serie.yAxisIndex === 1)
        .map((s) => s.yField);
    const hasRightAxisSeries = rightAxisYFieldIds.length > 0;
    const rightAxisYId = rightAxisYFieldIds?.[0] || layout.yField?.[1];

    const longestValueXAxisTop = getLongestLabel({ rows, axisId: topAxisXId });
    const longestValueXAxisBottom = getLongestLabel({ rows, axisId: bottomAxisXId });
    const longestValueYAxisLeft = getLongestLabel({ rows, axisId: leftAxisYId });
    const leftYaxisGap = estimateTextWidth(longestValueYAxisLeft);
    const longestValueYAxisRight = getLongestLabel({ rows, axisId: rightAxisYId });
    const rightYaxisGap = estimateTextWidth(longestValueYAxisRight);

    const rightAxisYField = rightAxisYId ? itemsMap[rightAxisYId] : undefined;
    const leftAxisYField = leftAxisYId ? itemsMap[leftAxisYId] : undefined;
    const topAxisXField = topAxisXId ? itemsMap[topAxisXId] : undefined;
    const bottomAxisXField = bottomAxisXId ? itemsMap[bottomAxisXId] : undefined;

    // `getAxisType`：某方向的轴上只要任一系列有参考线，就视为有参考线
    const hasReferenceLine = (axisId: string | undefined, isXAxis: boolean): boolean => {
        if (axisId === undefined) return false;
        return configSeries.some((serie) => {
            if (!serie.markLine?.data?.length) return false;
            return serie.markLine.data.some((markData) =>
                isXAxis ? markData.xAxis !== undefined : markData.yAxis !== undefined,
            );
        });
    };
    const topAxisType0 = getAxisTypeFromField(topAxisXField, hasReferenceLine(topAxisXId, true));
    const bottomAxisType0 =
        bottomAxisXId === EMPTY_X_AXIS
            ? 'category'
            : getAxisTypeFromField(bottomAxisXField, hasReferenceLine(bottomAxisXId, true));
    // 水平柱状图需要左 / 右轴是 'category'
    const defaultRightAxisType = getAxisTypeFromField(rightAxisYField, hasReferenceLine(rightAxisYId, false));
    const serieForAxis = (index: number) =>
        configSeries.find((serie) => serie.yAxisIndex === index) ?? configSeries[0];

    const rightAxisType0 =
        flipAxes && defaultRightAxisType === 'value' && serieForAxis(1)?.type === CartesianSeriesType.BAR
            ? 'category'
            : defaultRightAxisType;
    const defaultLeftAxisType = getAxisTypeFromField(leftAxisYField, hasReferenceLine(leftAxisYId, false));
    const leftAxisType0 =
        flipAxes && defaultLeftAxisType === 'value' && serieForAxis(0)?.type === CartesianSeriesType.BAR
            ? 'category'
            : defaultLeftAxisType;

    const {
        referenceLineMinX,
        referenceLineMaxX,
        referenceLineMinLeftY,
        referenceLineMaxLeftY,
        referenceLineMinRightY,
        referenceLineMaxRightY,
        dataMinLeftY,
        dataMaxLeftY,
        dataMinRightY,
        dataMaxRightY,
    } = getMinAndMaxReferenceLines({
        leftAxisFieldYIds: leftAxisYFieldIds,
        rightAxisYFieldIds,
        bottomAxisXFieldIds: flipAxes ? bottomAxisXFieldIds : undefined,
        rows,
        series: configSeries,
        items: itemsMap,
    });

    let bottomAxisType = bottomAxisType0;
    let topAxisType = topAxisType0;
    let rightAxisType = rightAxisType0;
    let leftAxisType = leftAxisType0;

    // 单点时间轴 → 类目轴
    const bottomSinglePointConfig = getSinglePointTimeAxisConfig({
        axisId: bottomAxisXId,
        rows,
        axisType: bottomAxisType,
        hasReferenceLine: seriesHasXReferenceLine,
    });
    const topSinglePointConfig = getSinglePointTimeAxisConfig({
        axisId: topAxisXId,
        rows,
        axisType: topAxisType,
        hasReferenceLine: seriesHasXReferenceLine,
    });
    const rightSinglePointConfig = getSinglePointTimeAxisConfig({
        axisId: rightAxisYId,
        rows,
        axisType: rightAxisType,
        hasReferenceLine: seriesHasYReferenceLine,
    });
    const leftSinglePointConfig = getSinglePointTimeAxisConfig({
        axisId: leftAxisYId,
        rows,
        axisType: leftAxisType,
        hasReferenceLine: seriesHasYReferenceLine,
    });
    if (bottomSinglePointConfig.axisType) bottomAxisType = bottomSinglePointConfig.axisType;
    if (topSinglePointConfig.axisType) topAxisType = topSinglePointConfig.axisType;
    if (rightSinglePointConfig.axisType) rightAxisType = rightSinglePointConfig.axisType;
    if (leftSinglePointConfig.axisType) leftAxisType = leftSinglePointConfig.axisType;

    const toSinglePointAxisExtraConfig = (
        config: SinglePointTimeAxisConfig,
    ): Record<string, unknown> =>
        config.axisType ? { data: config.data, axisTick: config.axisTick } : {};

    const bottomAxisExtraConfig = {
        ...getWeekAxisConfig(bottomAxisXId, bottomAxisXField, rows, bottomAxisType),
        ...toSinglePointAxisExtraConfig(bottomSinglePointConfig),
    };
    const topAxisExtraConfig = {
        ...getWeekAxisConfig(topAxisXId, topAxisXField, rows, topAxisType),
        ...toSinglePointAxisExtraConfig(topSinglePointConfig),
    };
    const rightAxisExtraConfig = {
        ...getWeekAxisConfig(rightAxisYId, rightAxisYField, rows, rightAxisType),
        ...toSinglePointAxisExtraConfig(rightSinglePointConfig),
    };
    const leftAxisExtraConfig = {
        ...getWeekAxisConfig(leftAxisYId, leftAxisYField, rows, leftAxisType),
        ...toSinglePointAxisExtraConfig(leftSinglePointConfig),
    };

    // 底部 X 轴的 minOffset / maxOffset（按对数范围留白）
    const bottomAxisOffset = {
        enabled: !!xAxisConfiguration?.[0]?.minOffset || !!xAxisConfiguration?.[0]?.maxOffset,
        minOffset:
            xAxisConfiguration?.[0]?.minOffset !== undefined
                ? parseFloat(String(xAxisConfiguration[0].minOffset))
                : undefined,
        maxOffset:
            xAxisConfiguration?.[0]?.maxOffset !== undefined
                ? parseFloat(String(xAxisConfiguration[0].maxOffset))
                : undefined,
    };
    const xAxisMinsAndMaxes = xAxisItemId ? minsAndMaxes?.[xAxisItemId] : undefined;
    const bottomAxisMinValue = bottomAxisOffset.enabled && xAxisItemId && xAxisMinsAndMaxes ? xAxisMinsAndMaxes.min : undefined;
    const bottomAxisMaxValue = bottomAxisOffset.enabled && xAxisItemId && xAxisMinsAndMaxes ? xAxisMinsAndMaxes.max : undefined;

    const getMinAndMaxFromBottomAxisBounds = (
        axisType: string,
        min?: number,
        max?: number,
    ): { min: AxisBound | undefined; max: AxisBound | undefined } => {
        if (axisType !== 'value') return { min: undefined, max: undefined };
        const initialBottomAxisMin =
            xAxisConfiguration?.[0]?.min ?? referenceLineMinX ?? maybeGetAxisDefaultMinValue(allowFirstAxisDefaultRange);
        const initialBottomAxisMax =
            xAxisConfiguration?.[0]?.max ?? referenceLineMaxX ?? maybeGetAxisDefaultMaxValue(allowFirstAxisDefaultRange);
        if (bottomAxisOffset.enabled && min !== undefined && max !== undefined) {
            const minX =
                xAxisConfiguration?.[0]?.min !== undefined
                    ? parseFloat(String(xAxisConfiguration[0].min))
                    : min;
            const maxX =
                xAxisConfiguration?.[0]?.max !== undefined
                    ? parseFloat(String(xAxisConfiguration[0].max))
                    : max;
            const logRange = Number(Math.log1p(maxX - minX).toFixed(0));
            const baselineOffset = 0.5;
            const minOffset = ((bottomAxisOffset.minOffset ?? 0) / 100) * logRange + baselineOffset;
            const maxOffset = ((bottomAxisOffset.maxOffset ?? 0) / 100) * logRange + baselineOffset;
            return { min: minX - minOffset, max: maxX + maxOffset };
        }
        return { min: initialBottomAxisMin, max: initialBottomAxisMax };
    };

    const shouldStack100 = ctx.stack100;
    const bottomAxisBounds = getMinAndMaxFromBottomAxisBounds(bottomAxisType, bottomAxisMinValue, bottomAxisMaxValue);
    // 100% 堆叠 + 翻转：X 轴最大值固定 100
    const maxXAxisValue =
        bottomAxisType === 'value'
            ? shouldStack100 && flipAxes
                ? 100
                : bottomAxisBounds.max
            : undefined;

    // 零轴对齐
    const leftAxisDataMin = getAxisDataBound(leftAxisYFieldIds, dataMinLeftY, minsAndMaxes, 'min');
    const rightAxisDataMin = getAxisDataBound(rightAxisYFieldIds, dataMinRightY, minsAndMaxes, 'min');
    const leftAxisDataMax = getAxisDataBound(leftAxisYFieldIds, dataMaxLeftY, minsAndMaxes, 'max');
    const rightAxisDataMax = getAxisDataBound(rightAxisYFieldIds, dataMaxRightY, minsAndMaxes, 'max');
    const { alignedLeftMin, alignedLeftMax, alignedRightMin, alignedRightMax } = alignDualAxisZero({
        leftAxisType,
        rightAxisType,
        rightAxisYFieldIds,
        leftAxisDataMin,
        leftAxisDataMax,
        rightAxisDataMin,
        rightAxisDataMax,
        yAxisConfiguration,
    });
    const shouldUseAlignedMinForLeftAxis =
        alignedLeftMin !== undefined && yAxisConfiguration?.[0]?.min === undefined;
    const shouldUseAlignedMaxForLeftAxis =
        alignedLeftMax !== undefined && yAxisConfiguration?.[0]?.max === undefined;
    const shouldUseAlignedMinForRightAxis =
        alignedRightMin !== undefined && yAxisConfiguration?.[1]?.min === undefined;
    const shouldUseAlignedMaxForRightAxis =
        alignedRightMax !== undefined && yAxisConfiguration?.[1]?.max === undefined;

    const maxYAxisValue: AxisBound | undefined =
        leftAxisType === 'value'
            ? shouldStack100 && !flipAxes
                ? 100
                : shouldUseAlignedMaxForLeftAxis
                    ? String(alignedLeftMax) // 使用对齐后的 max 值，以对齐零轴
                    : or<AxisBound>(yAxisConfiguration?.[0]?.max, referenceLineMaxLeftY, maybeGetAxisDefaultMaxValue(allowFirstAxisDefaultRange))
            : undefined;
    const minYAxisValue: AxisBound | undefined =
        leftAxisType === 'value'
            ? shouldUseAlignedMinForLeftAxis
                ? String(alignedLeftMin)
                : or<AxisBound>(yAxisConfiguration?.[0]?.min, referenceLineMinLeftY, maybeGetAxisDefaultMinValue(allowFirstAxisDefaultRange))
            : undefined;

    // 翻转图左侧类目轴：取值顺序（调用方给出）与留白
    const flipAxesLeftAxisTitle = getFlipAxesLeftAxisTitle({ showYAxis, flipAxes, yAxisConfiguration });
    const flipAxesLeftYAxisLayout = getFlipAxesLeftYAxisLayoutConfig({
        categoryValues: flipAxesCategoryData,
        axisTitle: flipAxesLeftAxisTitle,
        showYAxis,
    });

    const bottomAxisFormatterConfig = getAxisFormatterConfig({
        axisItem: bottomAxisXField,
        longestLabelWidth: estimateTextWidth(longestValueXAxisBottom),
        rotate: xAxisConfiguration?.[0]?.rotate,
        defaultNameGap: 30,
        show: showXAxis,
    });
    const topAxisFormatterConfig = getAxisFormatterConfig({
        axisItem: topAxisXField,
        longestLabelWidth: estimateTextWidth(longestValueXAxisTop),
        defaultNameGap: 30,
        show: showXAxis,
    });
    const rightAxisFormatterConfig = getAxisFormatterConfig({
        axisItem: rightAxisYField,
        defaultNameGap: rightYaxisGap + AXIS_LABEL_GAP,
        show: showYAxis && hasRightAxisSeries,
    });

    const categoryLabel = xAxisItem
        ? getDateGroupLabel(xAxisItem) || getItemLabelWithoutTableName(xAxisItem)
        : undefined;

    const xAxis: Record<string, unknown>[] = [
        {
            type: bottomAxisType,
            ...(showXAxis
                ? {
                      name: flipAxes
                          ? getAxisName({
                                isAxisTheSameForAllSeries,
                                selectedAxisIndex,
                                axisIndex: 0,
                                axisReference: 'yRef',
                                axisName: xAxisConfiguration?.[0]?.name,
                                itemsMap,
                                series: configSeries,
                            })
                          : or(xAxisConfiguration?.[0]?.name, categoryLabel),
                      nameLocation: 'center',
                      nameTextStyle: { fontWeight: 'bold' },
                  }
                : {}),
            ...bottomAxisFormatterConfig,
            ...getXAxisLineConfig({
                // axisLineOnZero 只在 XAxis 上有；翻转时视觉底轴是 yAxis，UI 不展示该选项
                axisLineOnZero: flipAxes ? undefined : ctx.xAxisConfig?.[0]?.axisLineOnZero,
                existingAxisLine:
                    bottomAxisFormatterConfig.axisLine && typeof bottomAxisFormatterConfig.axisLine === 'object'
                        ? (bottomAxisFormatterConfig.axisLine as Record<string, unknown>)
                        : undefined,
            }),
            splitLine: { show: flipAxes ? showGridY : showGridX },
            // 100% 堆叠 + 翻转：轴标签带 %
            ...(shouldStack100 && flipAxes && showXAxis ? { axisLabel: { formatter: '{value}%' } } : {}),
            inverse: !!xAxisConfiguration?.[0]?.inverse,
            ...bottomAxisExtraConfig,
            min: bottomAxisBounds.min,
            max: maxXAxisValue,
        },
        {
            type: topAxisType,
            ...(showXAxis
                ? {
                      name: flipAxes
                          ? getAxisName({
                                isAxisTheSameForAllSeries,
                                selectedAxisIndex,
                                axisIndex: 1,
                                axisReference: 'yRef',
                                axisName: xAxisConfiguration?.[1]?.name,
                                itemsMap,
                                series: configSeries,
                            })
                          : undefined,
                      nameLocation: 'center',
                      nameTextStyle: { fontWeight: 'bold' },
                  }
                : {}),
            min:
                topAxisType === 'value'
                    ? or<AxisBound>(xAxisConfiguration?.[1]?.min, maybeGetAxisDefaultMinValue(allowSecondAxisDefaultRange))
                    : undefined,
            max:
                topAxisType === 'value'
                    ? or<AxisBound>(xAxisConfiguration?.[1]?.max, maybeGetAxisDefaultMaxValue(allowSecondAxisDefaultRange))
                    : undefined,
            ...topAxisFormatterConfig,
            ...topAxisExtraConfig,
            ...getTopXAxisVisualOverrides({
                flipAxes,
                topAxisXId,
                defaultSplitLineShow: isAxisTheSameForAllSeries,
            }),
        },
    ];

    // 翻转 + 类目左轴：标签全部显示，nameGap 按类目标签宽度留白
    const leftAxisIsCategory = flipAxes && leftAxisType === 'category';
    let leftAxisFormatterConfig = getAxisFormatterConfig({
        axisItem: leftAxisYField,
        defaultNameGap: leftAxisIsCategory ? flipAxesLeftYAxisLayout.nameGap : leftYaxisGap + AXIS_LABEL_GAP,
        show: showYAxis,
    });
    if (leftAxisIsCategory && showYAxis) {
        leftAxisFormatterConfig = {
            ...leftAxisFormatterConfig,
            axisLabel: {
                ...(typeof leftAxisFormatterConfig.axisLabel === 'object'
                    ? leftAxisFormatterConfig.axisLabel
                    : {}),
                show: true,
                hideOverlap: false,
                interval: 0,
            },
            axisTick: { show: true, alignWithLabel: true },
        };
    }
    if (yAxisConfiguration?.[0]?.nameGap !== undefined) {
        leftAxisFormatterConfig = { ...leftAxisFormatterConfig, nameGap: yAxisConfiguration[0].nameGap };
    }

    const yAxis: Record<string, unknown>[] = [
        {
            type: leftAxisType,
            ...(showYAxis
                ? flipAxes
                    ? flipAxesLeftAxisTitle
                        ? {
                              name: flipAxesLeftAxisTitle,
                              nameLocation: 'center',
                              nameTextStyle: { fontWeight: 'bold', align: 'center' },
                          }
                        : {}
                    : {
                          name: getAxisName({
                              isAxisTheSameForAllSeries,
                              selectedAxisIndex,
                              axisIndex: 0,
                              axisReference: 'yRef',
                              axisName: yAxisConfiguration?.[0]?.name,
                              itemsMap,
                              series: configSeries,
                          }),
                          nameLocation: 'center',
                          nameTextStyle: { fontWeight: 'bold', align: 'center' },
                      }
                : {}),
            min: minYAxisValue,
            max: maxYAxisValue,
            ...leftAxisFormatterConfig,
            ...(flipAxesCategoryData?.length ? { data: flipAxesCategoryData } : {}),
            ...(shouldStack100 && !flipAxes && showYAxis ? { axisLabel: { formatter: '{value}%' } } : {}),
            splitLine: { show: flipAxes ? showGridX : showGridY },
            inverse: !!yAxisConfiguration?.[0]?.inverse,
            ...leftAxisExtraConfig,
        },
        {
            type: rightAxisType,
            ...(showYAxis && hasRightAxisSeries
                ? {
                      name: flipAxes
                          ? yAxisConfiguration?.[1]?.name
                          : getAxisName({
                                isAxisTheSameForAllSeries,
                                selectedAxisIndex,
                                axisIndex: 1,
                                axisReference: 'yRef',
                                axisName: yAxisConfiguration?.[1]?.name,
                                itemsMap,
                                series: configSeries,
                            }),
                      nameLocation: 'center',
                      nameRotate: -90,
                      nameTextStyle: { fontWeight: 'bold', align: 'center' },
                  }
                : {}),
            min:
                rightAxisType === 'value'
                    ? shouldUseAlignedMinForRightAxis
                        ? String(alignedRightMin)
                        : or<AxisBound>(yAxisConfiguration?.[1]?.min, referenceLineMinRightY, maybeGetAxisDefaultMinValue(allowSecondAxisDefaultRange))
                    : undefined,
            max:
                rightAxisType === 'value'
                    ? shouldUseAlignedMaxForRightAxis
                        ? String(alignedRightMax)
                        : or<AxisBound>(yAxisConfiguration?.[1]?.max, referenceLineMaxRightY, maybeGetAxisDefaultMaxValue(allowSecondAxisDefaultRange))
                    : undefined,
            ...rightAxisFormatterConfig,
            ...(yAxisConfiguration?.[1]?.nameGap !== undefined
                ? { nameGap: yAxisConfiguration[1].nameGap }
                : {}),
            splitLine: { show: isAxisTheSameForAllSeries && hasRightAxisSeries },
            ...rightAxisExtraConfig,
        },
    ];

    return { xAxis, yAxis };
};
