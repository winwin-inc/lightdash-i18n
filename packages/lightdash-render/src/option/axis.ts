/**
 * 轴配置。对应前端：
 *   - getAxisTypeFromField：fe/hooks/echarts/useEchartsCartesianConfig.ts:118-169
 *   - getSinglePointTimeAxisConfig / getWeekAxisConfig：同文件 :2920-2993
 *   - getCartesianAxisFormatterConfig：common/src/visualizations/helpers/getCartesianAxisFormatterConfig.ts
 *   - getAxisDefaultMinValue / MaxValue：同文件 :262-283, :352-368
 *   - getMinAndMaxReferenceLines：同文件 :727-870（参考线参与轴范围；只取数值参考线）
 *   - getEchartAxes：同文件 :2996-4045（离线只复刻单 Y 轴 + 右轴基础项；双轴零轴对齐不做）
 */
import {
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
    min?: string;
    max?: string;
    minOffset?: string;
    maxOffset?: string;
    inverse?: boolean;
    rotate?: number;
    sortType?: string;
    axisLineOnZero?: boolean;
};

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

/** `getMinAndMaxValues`：若干字段在所有行上的最小 / 最大（数值与数值字符串） */
export const getMinAndMaxValues = (
    fieldIds: string[] | undefined,
    rows: ResultRow[],
): { min: number; max: number } | undefined => {
    if (!fieldIds || fieldIds.length === 0) return undefined;
    let min: number | undefined;
    let max: number | undefined;
    fieldIds.forEach((fieldId) => {
        rows.forEach((row) => {
            const raw = row[fieldId]?.value.raw;
            const num =
                typeof raw === 'number'
                    ? raw
                    : typeof raw === 'string'
                      ? parseFloat(raw)
                      : NaN;
            if (Number.isNaN(num)) return;
            min = min === undefined ? num : Math.min(min, num);
            max = max === undefined ? num : Math.max(max, num);
        });
    });
    return min === undefined || max === undefined ? undefined : { min, max };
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
              .reduce<string>(
                  (acc, p) => (p && acc.length > p.length ? acc : p),
                  '',
              )
        : undefined;

/** 参考线（series.markLine.data）在该轴字段上的数值范围；没有参考线返回 undefined */
export const getReferenceLineBounds = ({
    axis,
    fieldIds,
    series,
}: {
    axis: 'xAxis' | 'yAxis';
    fieldIds: string[] | undefined;
    series: Series[];
}): { min: number; max: number } | undefined => {
    if (!fieldIds || fieldIds.length === 0) return undefined;
    const hasReferenceLines = series.some(
        (s) => (s.markLine?.data?.length ?? 0) > 0,
    );
    if (!hasReferenceLines) return undefined;
    const values = series.flatMap((serie) => {
        const serieFieldId =
            axis === 'yAxis' ? serie.encode.yRef.field : serie.encode.xRef.field;
        if (!fieldIds.includes(serieFieldId)) return [];
        return (serie.markLine?.data ?? []).flatMap((data) => {
            const axisValue = axis === 'yAxis' ? data.yAxis : data.xAxis;
            if (axisValue === undefined) return [];
            const value = parseInt(axisValue);
            return Number.isNaN(value) ? [] : [value];
        });
    });
    if (values.length === 0) return undefined;
    return { min: Math.min(...values), max: Math.max(...values) };
};

/** `resolveXAxisLineOnZero`：未配置时默认 true（ECharts 历史行为） */
export const resolveXAxisLineOnZero = (value: boolean | undefined): boolean =>
    value ?? true;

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
    /** 配置里的（未过滤的）系列，用于轴字段 / 参考线判断 */
    configSeries: Series[];
    rows: ResultRow[];
    xAxisConfig?: AxisConfig[];
    yAxisConfig?: AxisConfig[];
    stack100: boolean;
};

/**
 * 复刻 `getEchartAxes` 的四条轴：xAxis[0]（底）、xAxis[1]（顶）、yAxis[0]（左）、yAxis[1]（右）。
 * 非翻转图里 xAxis[1] 是永不绑定系列的占位轴，隐藏其轴线 / 刻度 / 标签。
 * 双轴只做基础项（类型 / 名称 / min / max / inverse），不做零轴对齐（P1）。
 */
export const buildAxes = (ctx: AxisContext): {
    xAxis: Record<string, unknown>[];
    yAxis: Record<string, unknown>[];
} => {
    const { itemsMap, layout, rows, configSeries } = ctx;
    const flipAxes = !!layout.flipAxes;

    // 视觉 X 轴的配置来自 eChartsConfig.xAxis（翻转时来自 yAxis），视觉 Y 轴同理
    const visualXConfig = flipAxes ? ctx.yAxisConfig : ctx.xAxisConfig;
    const visualYConfig = flipAxes ? ctx.xAxisConfig : ctx.yAxisConfig;

    const xAxisItemId = flipAxes ? layout.yField?.[0] : layout.xField;
    const yAxisItemId = flipAxes ? layout.xField : layout.yField?.[0];
    const xAxisItem = xAxisItemId ? itemsMap[xAxisItemId] : undefined;

    const yRefFields = (index: number) =>
        configSeries
            .filter((serie) => serie.yAxisIndex === index)
            .map((s) => s.encode.yRef.field);

    const selectedAxisInSeries = Array.from(
        new Set(configSeries.map((serie) => serie.yAxisIndex ?? 0)),
    );
    const isAxisTheSameForAllSeries = selectedAxisInSeries.length <= 1;
    const selectedAxisIndex = selectedAxisInSeries[0] ?? 0;

    // 柱状图关闭「抬高低点 / 压低高点」的默认范围启发式
    const [allowFirstAxisDefaultRange, allowSecondAxisDefaultRange] =
        configSeries.reduce<[boolean, boolean]>(
            (acc, serie) => {
                if (serie.type === 'bar') acc[serie.yAxisIndex ?? 0] = false;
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

    // 翻转图里 xAxis[1] / yAxis[1] 可以是真实的第二轴
    const topAxisXFieldIds = flipAxes ? yRefFields(1) : undefined;
    const topAxisXId = topAxisXFieldIds?.[0];
    const bottomAxisXFieldIds = flipAxes ? yRefFields(0) : [];
    const bottomAxisXId = bottomAxisXFieldIds?.[0] || xAxisItemId;
    const leftAxisYFieldIds = flipAxes
        ? layout.xField
            ? [layout.xField]
            : []
        : yRefFields(0);
    const leftAxisYId = leftAxisYFieldIds?.[0] || yAxisItemId;
    const rightAxisYFieldIds = yRefFields(1);
    const hasRightAxisSeries = (rightAxisYFieldIds?.length ?? 0) > 0;
    const rightAxisYId = rightAxisYFieldIds?.[0] || layout.yField?.[1];

    const longestValueXAxisTop = getLongestLabel({ rows, axisId: topAxisXId });
    const longestValueXAxisBottom = getLongestLabel({
        rows,
        axisId: bottomAxisXId,
    });
    const longestValueYAxisLeft = getLongestLabel({
        rows,
        axisId: leftAxisYId,
    });
    const longestValueYAxisRight = getLongestLabel({
        rows,
        axisId: rightAxisYId,
    });
    const leftYaxisGap = estimateTextWidth(longestValueYAxisLeft);
    const rightYaxisGap = estimateTextWidth(longestValueYAxisRight);

    const rightAxisYField = rightAxisYId ? itemsMap[rightAxisYId] : undefined;
    const leftAxisYField = leftAxisYId ? itemsMap[leftAxisYId] : undefined;
    const topAxisXField = topAxisXId ? itemsMap[topAxisXId] : undefined;
    const bottomAxisXField = bottomAxisXId ? itemsMap[bottomAxisXId] : undefined;

    // 前端 hasReferenceLine(axisId, isXAxis)：任一系列的参考线落在该方向的轴上即视为有参考线
    const hasXRef = () => seriesHasXReferenceLine;
    const hasYRef = () => seriesHasYReferenceLine;

    let bottomAxisType = getAxisTypeFromField(
        bottomAxisXField,
        hasXRef(),
    );
    let topAxisType = getAxisTypeFromField(topAxisXField, hasXRef());
    const defaultRightAxisType = getAxisTypeFromField(
        rightAxisYField,
        hasYRef(),
    );
    let rightAxisType = defaultRightAxisType;
    const defaultLeftAxisType = getAxisTypeFromField(
        leftAxisYField,
        hasYRef(),
    );
    let leftAxisType = defaultLeftAxisType;

    // 翻转图：类目落在左 / 右 Y 轴，柱状图需要 type 'category'
    const serieForAxis = (index: number) =>
        configSeries.find((serie) => serie.yAxisIndex === index) ??
        configSeries[0];
    if (
        flipAxes &&
        defaultRightAxisType === 'value' &&
        serieForAxis(1)?.type === 'bar'
    ) {
        rightAxisType = 'category';
    }
    if (
        flipAxes &&
        defaultLeftAxisType === 'value' &&
        serieForAxis(0)?.type === 'bar'
    ) {
        leftAxisType = 'category';
    }

    // 数据与参考线的范围（用户值 > 参考线 > 启发式）
    const bottomData = getMinAndMaxValues(
        flipAxes ? bottomAxisXFieldIds : undefined,
        rows,
    );
    const leftData = getMinAndMaxValues(leftAxisYFieldIds, rows);
    const rightData = getMinAndMaxValues(rightAxisYFieldIds, rows);
    const topData = getMinAndMaxValues(topAxisXFieldIds, rows);
    const refX = getReferenceLineBounds({
        axis: 'xAxis',
        fieldIds: flipAxes ? bottomAxisXFieldIds : undefined,
        series: configSeries,
    });
    const refLeft = getReferenceLineBounds({
        axis: 'yAxis',
        fieldIds: leftAxisYFieldIds,
        series: configSeries,
    });
    const refRight = getReferenceLineBounds({
        axis: 'yAxis',
        fieldIds: rightAxisYFieldIds,
        series: configSeries,
    });
    const refTop = getReferenceLineBounds({
        axis: 'xAxis',
        fieldIds: topAxisXFieldIds,
        series: configSeries,
    });
    const belowDataMin = (ref?: { min: number }, data?: { min: number }) =>
        ref && data && ref.min < data.min ? ref.min : undefined;
    const aboveDataMax = (ref?: { max: number }, data?: { max: number }) =>
        ref && data && ref.max > data.max ? ref.max : undefined;

    /** `maybeGetAxisDefaultMinValue(allow)` */
    const maybeMin = (allowed: boolean, data?: { min: number; max: number }) =>
        allowed ? getAxisDefaultMinValue({ min: data?.min, max: data?.max }) : undefined;
    const maybeMax = (allowed: boolean, data?: { min: number; max: number }) =>
        allowed ? getAxisDefaultMaxValue({ min: data?.min, max: data?.max }) : undefined;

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
    if (bottomSinglePointConfig.axisType)
        bottomAxisType = bottomSinglePointConfig.axisType;
    if (topSinglePointConfig.axisType) topAxisType = topSinglePointConfig.axisType;
    if (rightSinglePointConfig.axisType)
        rightAxisType = rightSinglePointConfig.axisType;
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

    const shouldStack100 = ctx.stack100;

    const categoryLabel = xAxisItem
        ? getDateGroupLabel(xAxisItem) || getItemLabelWithoutTableName(xAxisItem)
        : undefined;

    const bottomAxisFormatterConfig = getAxisFormatterConfig({
        axisItem: bottomAxisXField,
        longestLabelWidth: estimateTextWidth(longestValueXAxisBottom),
        rotate: visualXConfig?.[0]?.rotate,
        defaultNameGap: 30,
        show: showXAxis,
    });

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
                                axisName: visualXConfig?.[0]?.name,
                                itemsMap,
                                series: configSeries,
                            })
                          : visualXConfig?.[0]?.name || categoryLabel,
                      nameLocation: 'center',
                      nameTextStyle: { fontWeight: 'bold' },
                  }
                : {}),
            ...bottomAxisFormatterConfig,
            axisLine: {
                ...(bottomAxisFormatterConfig.axisLine &&
                typeof bottomAxisFormatterConfig.axisLine === 'object'
                    ? (bottomAxisFormatterConfig.axisLine as Record<string, unknown>)
                    : {}),
                ...(flipAxes
                    ? {}
                    : {
                          onZero: resolveXAxisLineOnZero(
                              ctx.xAxisConfig?.[0]?.axisLineOnZero,
                          ),
                      }),
            },
            splitLine: { show: flipAxes ? showGridY : showGridX },
            ...(shouldStack100 && flipAxes && showXAxis
                ? { axisLabel: { formatter: '{value}%' } }
                : {}),
            inverse: !!visualXConfig?.[0]?.inverse,
            ...bottomAxisExtraConfig,
            min:
                bottomAxisType === 'value'
                    ? (visualXConfig?.[0]?.min ??
                      belowDataMin(refX, bottomData) ??
                      maybeMin(allowFirstAxisDefaultRange, bottomData))
                    : undefined,
            max:
                bottomAxisType === 'value'
                    ? shouldStack100 && flipAxes
                        ? 100
                        : (visualXConfig?.[0]?.max ??
                          aboveDataMax(refX, bottomData) ??
                          maybeMax(allowFirstAxisDefaultRange, bottomData))
                    : undefined,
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
                                axisName: visualXConfig?.[1]?.name,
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
                    ? (visualXConfig?.[1]?.min ??
                      belowDataMin(refTop, topData) ??
                      maybeMin(allowSecondAxisDefaultRange, topData))
                    : undefined,
            max:
                topAxisType === 'value'
                    ? (visualXConfig?.[1]?.max ??
                      aboveDataMax(refTop, topData) ??
                      maybeMax(allowSecondAxisDefaultRange, topData))
                    : undefined,
            ...getAxisFormatterConfig({
                axisItem: topAxisXField,
                longestLabelWidth: estimateTextWidth(longestValueXAxisTop),
                defaultNameGap: 30,
                show: showXAxis,
            }),
            ...topAxisExtraConfig,
            // 非翻转图的顶轴是占位轴：隐藏轴线 / 刻度 / 标签
            ...(!flipAxes && !topAxisXId
                ? {
                      axisLine: { show: false },
                      axisTick: { show: false },
                      axisLabel: { show: false },
                      splitLine: { show: false },
                  }
                : { splitLine: { show: isAxisTheSameForAllSeries } }),
        },
    ];

    // 翻转 + 类目左轴：标签全部显示
    const leftAxisIsCategory = flipAxes && leftAxisType === 'category';
    let leftAxisFormatterConfig = getAxisFormatterConfig({
        axisItem: leftAxisYField,
        defaultNameGap: leftAxisIsCategory
            ? AXIS_LABEL_GAP
            : leftYaxisGap + AXIS_LABEL_GAP,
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
    if (visualYConfig?.[0]?.nameGap !== undefined) {
        leftAxisFormatterConfig = {
            ...leftAxisFormatterConfig,
            nameGap: visualYConfig[0].nameGap,
        };
    }

    const yAxis: Record<string, unknown>[] = [
        {
            type: leftAxisType,
            ...(showYAxis
                ? flipAxes
                    ? visualYConfig?.[0]?.name?.trim()
                        ? {
                              name: visualYConfig[0].name.trim(),
                              nameLocation: 'center',
                              nameTextStyle: {
                                  fontWeight: 'bold',
                                  align: 'center',
                              },
                          }
                        : {}
                    : {
                          name: getAxisName({
                              isAxisTheSameForAllSeries,
                              selectedAxisIndex,
                              axisIndex: 0,
                              axisReference: 'yRef',
                              axisName: visualYConfig?.[0]?.name,
                              itemsMap,
                              series: configSeries,
                          }),
                          nameLocation: 'center',
                          nameTextStyle: { fontWeight: 'bold', align: 'center' },
                      }
                : {}),
            min:
                leftAxisType === 'value'
                    ? (visualYConfig?.[0]?.min ??
                      belowDataMin(refLeft, leftData) ??
                      maybeMin(allowFirstAxisDefaultRange, leftData))
                    : undefined,
            max:
                leftAxisType === 'value'
                    ? shouldStack100 && !flipAxes
                        ? 100
                        : (visualYConfig?.[0]?.max ??
                          aboveDataMax(refLeft, leftData) ??
                          maybeMax(allowFirstAxisDefaultRange, leftData))
                    : undefined,
            ...leftAxisFormatterConfig,
            ...(shouldStack100 && !flipAxes && showYAxis
                ? { axisLabel: { formatter: '{value}%' } }
                : {}),
            splitLine: { show: flipAxes ? showGridX : showGridY },
            inverse: !!visualYConfig?.[0]?.inverse,
            ...leftAxisExtraConfig,
        },
        {
            type: rightAxisType,
            ...(showYAxis && hasRightAxisSeries
                ? {
                      name: flipAxes
                          ? visualYConfig?.[1]?.name
                          : getAxisName({
                                isAxisTheSameForAllSeries,
                                selectedAxisIndex,
                                axisIndex: 1,
                                axisReference: 'yRef',
                                axisName: visualYConfig?.[1]?.name,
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
                    ? (visualYConfig?.[1]?.min ??
                      belowDataMin(refRight, rightData) ??
                      maybeMin(allowSecondAxisDefaultRange, rightData))
                    : undefined,
            max:
                rightAxisType === 'value'
                    ? (visualYConfig?.[1]?.max ??
                      aboveDataMax(refRight, rightData) ??
                      maybeMax(allowSecondAxisDefaultRange, rightData))
                    : undefined,
            ...getAxisFormatterConfig({
                axisItem: rightAxisYField,
                defaultNameGap: rightYaxisGap + AXIS_LABEL_GAP,
                show: showYAxis && hasRightAxisSeries,
            }),
            ...(visualYConfig?.[1]?.nameGap !== undefined
                ? { nameGap: visualYConfig[1].nameGap }
                : {}),
            splitLine: { show: isAxisTheSameForAllSeries && hasRightAxisSeries },
            ...rightAxisExtraConfig,
        },
    ];

    return { xAxis, yAxis };
};
