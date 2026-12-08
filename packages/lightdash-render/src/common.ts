/**
 * `@lightdash/common` 纯函数的统一出入口。
 *
 * 为什么是深路径导入：`@lightdash/common` 的 ESM 入口 `index.js` 会把 ajv / handlebars /
 * liquidjs / moment-timezone / pegjs 等整包依赖一起拉进 bundle（实测 ~3.5MB 且运行时报
 * "Dynamic require of crypto is not supported"），而 `utils/timeFrames.js` 会经 `types/dbt.js`
 * 带进 pegjs + moment-timezone（~1MB）。渲染层只需要格式化 / 枚举 / 取色这些叶子模块，
 * 所以这里按文件深路径导入；若将来 dist 目录结构变化，只需要改这一个文件。
 *
 * 与前端保持同源的函数（优先使用）：
 *   - formatItemValue / applyCustomFormat / formatValueWithExpression / getCustomFormatFromLegacy
 *   - getItemType / isNumericItem / getItemLabel(WithoutTableName) / getItemId
 *   - ECHARTS_DEFAULT_COLORS / hashFieldReference / getSeriesId / 各枚举
 * 本包内自行实现（见各文件头注释，均标注对应前端位置）：
 *   - getDateGroupLabel / getAxisName / getResultValueArray（common/src/index.ts）
 *   - timeFrameConfigs 的 getAxisMinInterval / getAxisLabelFormatter 子集
 *   - 条件格式规则匹配（common/src/utils/conditionalFormatting.ts）
 */
import {
    formatItemValue,
    applyCustomFormat,
    formatValueWithExpression,
    getCustomFormatFromLegacy,
    hasValidFormatExpression,
    getCustomFormat,
    type currencies,
} from '@lightdash/common/dist/esm/utils/formatting.js';
import {
    getItemType,
    isNumericItem,
    isStringDimension,
    getItemLabelWithoutTableName,
    getItemLabel,
    getItemId,
} from '@lightdash/common/dist/esm/utils/item.js';
import {
    DimensionType,
    MetricType,
    FieldType,
    TableCalculationType,
    Format,
    CustomFormatType,
    NumberSeparator,
    Compact,
    isField,
    isDimension,
    isMetric,
    isTableCalculation,
    isCustomDimension,
    isCustomBinDimension,
    isCustomSqlDimension,
    friendlyName,
    capitalize,
} from '@lightdash/common/dist/esm/types/field.js';
import {
    ECHARTS_DEFAULT_COLORS,
    CartesianSeriesType,
    ChartType,
    hashFieldReference,
    getSeriesId,
    isPivotReferenceWithValues,
    PieChartLegendLabelMaxLengthDefault,
    PieChartTooltipLabelMaxLength,
    FunnelChartDataInput,
    FunnelChartLabelPosition,
    FunnelChartLegendPosition,
    ComparisonFormatTypes,
    ComparisonDiffTypes,
} from '@lightdash/common/dist/esm/types/savedCharts.js';
import { TimeFrames } from '@lightdash/common/dist/esm/types/timeFrames.js';
import { StackType } from '@lightdash/common/dist/esm/visualizations/types/index.js';
import { isHexCodeColor } from '@lightdash/common/dist/esm/utils/colors.js';
import { hasFormatOptions } from '@lightdash/common/dist/esm/types/metricQuery.js';
import { pivotQueryResults } from '@lightdash/common/dist/esm/pivot/pivotQueryResults.js';
import type {
    Item,
    ItemsMap,
    Field,
    Dimension,
    Metric,
    TableCalculation,
    CustomDimension,
    ResultRow,
    ResultValue,
    Series,
    SeriesMetadata,
    PivotReference,
    PivotValue,
    CartesianChart,
    CartesianChartLayout,
    EChartsConfig,
    EchartsLegend,
    EchartsGrid,
    XAxis,
    BigNumber,
    PieChart,
    FunnelChart,
    TreemapChart,
    TableChart,
    ColumnProperties,
    TableCellAlignment,
    ChartConfig,
    MetricQuery,
    AdditionalMetric,
    CustomFormat,
    CompactOrAlias,
    ConditionalFormattingConfig,
    ConditionalFormattingColorRange,
    ConditionalFormattingMinMax,
    ConditionalFormattingMinMaxMap,
    ConditionalFormattingRowFields,
    ConditionalFormattingWithFilterOperator,
    PivotConfig,
    PivotData,
} from '@lightdash/common';

export type { currencies };

export {
    formatItemValue,
    applyCustomFormat,
    formatValueWithExpression,
    getCustomFormatFromLegacy,
    hasValidFormatExpression,
    getCustomFormat,
    getItemType,
    isNumericItem,
    isStringDimension,
    getItemLabelWithoutTableName,
    getItemLabel,
    getItemId,
    DimensionType,
    MetricType,
    FieldType,
    TableCalculationType,
    Format,
    CustomFormatType,
    NumberSeparator,
    Compact,
    isField,
    isDimension,
    isMetric,
    isTableCalculation,
    isCustomDimension,
    isCustomBinDimension,
    isCustomSqlDimension,
    friendlyName,
    capitalize,
    ECHARTS_DEFAULT_COLORS,
    CartesianSeriesType,
    ChartType,
    hashFieldReference,
    getSeriesId,
    isPivotReferenceWithValues,
    PieChartLegendLabelMaxLengthDefault,
    PieChartTooltipLabelMaxLength,
    FunnelChartDataInput,
    FunnelChartLabelPosition,
    FunnelChartLegendPosition,
    ComparisonFormatTypes,
    ComparisonDiffTypes,
    TimeFrames,
    StackType,
    isHexCodeColor,
    hasFormatOptions,
    /**
     * 透视表引擎：与前端 SimpleTable 在 worker 里调用的是同一个函数
     * （fe/hooks/tableVisualization/useTableConfig.ts:557-575），行列透视 / 合计 / metricsAsRows 口径一致。
     * 依赖只有 lodash/isNumber、lodash/last、types/errors、utils/formatting，可以直接深路径打包。
     */
    pivotQueryResults,
};

export type {
    Item,
    ItemsMap,
    Field,
    Dimension,
    Metric,
    TableCalculation,
    CustomDimension,
    ResultRow,
    ResultValue,
    Series,
    SeriesMetadata,
    PivotReference,
    PivotValue,
    CartesianChart,
    CartesianChartLayout,
    EChartsConfig,
    EchartsLegend,
    EchartsGrid,
    XAxis,
    BigNumber,
    PieChart,
    FunnelChart,
    TreemapChart,
    TableChart,
    ColumnProperties,
    TableCellAlignment,
    ChartConfig,
    MetricQuery,
    AdditionalMetric,
    CustomFormat,
    CompactOrAlias,
    ConditionalFormattingConfig,
    ConditionalFormattingColorRange,
    ConditionalFormattingMinMax,
    ConditionalFormattingMinMaxMap,
    ConditionalFormattingRowFields,
    ConditionalFormattingWithFilterOperator,
    PivotConfig,
    PivotData,
};

// ---------------------------------------------------------------------------
// 以下为 common/src/index.ts 里的纯函数（index.js 太重，不整体导入，这里按源码复刻）
// ---------------------------------------------------------------------------

/**
 * 复刻 common/src/index.ts `getDateGroupLabel`：带 group 的日期维度把尾部的时间粒度去掉。
 */
export const getDateGroupLabel = (axisItem: ItemsMap[string] | undefined) => {
    if (
        axisItem &&
        isDimension(axisItem) &&
        [DimensionType.DATE, DimensionType.TIMESTAMP].includes(axisItem.type) &&
        (axisItem.group ||
            (axisItem.groups && axisItem.groups.length > 0)) &&
        axisItem.label &&
        axisItem.timeInterval
    ) {
        const timeFrame = TimeFrames[axisItem.timeInterval]?.toLowerCase() || '';

        if (timeFrame && axisItem.label.endsWith(` ${timeFrame}`)) {
            return getItemLabelWithoutTableName(axisItem).replace(
                new RegExp(`\\s+${timeFrame}$`),
                '',
            );
        }
        return friendlyName(axisItem.label);
    }
    return undefined;
};

/**
 * 复刻 common/src/index.ts `getAxisName`：轴标题 = 用户配置 > 日期分组名 > 单系列名。
 */
export const getAxisName = ({
    isAxisTheSameForAllSeries,
    selectedAxisIndex,
    axisReference,
    axisIndex,
    axisName,
    series,
    itemsMap,
}: {
    isAxisTheSameForAllSeries: boolean;
    selectedAxisIndex: number;
    axisReference: 'yRef' | 'xRef';
    axisIndex: number;
    axisName?: string;
    series?: Series[];
    itemsMap: ItemsMap | undefined;
}): string | undefined => {
    const itemIndex = (series || [])[0]?.encode[axisReference].field;
    const defaultItem =
        itemsMap && itemIndex ? itemsMap[itemIndex] : undefined;
    const dateGroupName = defaultItem
        ? getDateGroupLabel(defaultItem)
        : undefined;
    const fallbackSeriesName: string | undefined =
        series && series.length === 1
            ? series[0]?.name ||
              (defaultItem && getItemLabelWithoutTableName(defaultItem))
            : undefined;

    return !isAxisTheSameForAllSeries || selectedAxisIndex === axisIndex
        ? axisName || dateGroupName || fallbackSeriesName
        : undefined;
};

/**
 * 复刻 common/src/index.ts `getResultValueArray`：ResultRow → ECharts dataset 用的平铺行。
 * `preferRaw` 时取 `raw ?? formatted`，同时可选地统计每个字段的最小 / 最大值。
 */
export const getResultValueArray = (
    rows: ResultRow[],
    preferRaw: boolean = true,
    calculateMinAndMax: boolean = false,
): {
    results: Record<string, unknown>[];
    minsAndMaxes?: Record<string, { min: number; max: number }>;
} => {
    const minMax: Record<string, { min: number; max: number }> = {};

    const results = rows.map((row) =>
        Object.keys(row).reduce<Record<string, unknown>>((acc, key) => {
            const cell = row[key];
            const rawWithFallback = cell?.value.raw ?? cell?.value.formatted;
            const formattedWithFallback = cell?.value.formatted || cell?.value.raw;
            const value = preferRaw
                ? rawWithFallback
                : formattedWithFallback;
            acc[key] = value;

            if (calculateMinAndMax) {
                const numericValue = Number(value);
                if (!Number.isNaN(numericValue)) {
                    if (!minMax[key]) {
                        minMax[key] = {
                            min: numericValue,
                            max: numericValue,
                        };
                    } else {
                        minMax[key].min = Math.min(
                            minMax[key].min,
                            numericValue,
                        );
                        minMax[key].max = Math.max(
                            minMax[key].max,
                            numericValue,
                        );
                    }
                }
            }
            return acc;
        }, {}),
    );

    return calculateMinAndMax ? { results, minsAndMaxes: minMax } : { results };
};

/**
 * `common/src/utils/timeFrames.ts` `timeFrameConfigs` 里渲染层会用到的两个子集：
 * `getAxisMinInterval`（只有 MONTH / QUARTER / YEAR 非 null）与 `getAxisLabelFormatter`
 * （只有 DAY 非 null）。其余框架两者均为 null。
 */
export const TIME_FRAME_AXIS_CONFIG: Partial<
    Record<TimeFrames, { minInterval: number | null; labelFormatter: Record<string, string> | null }>
> = {
    [TimeFrames.MONTH]: { minInterval: 2629800000, labelFormatter: null },
    [TimeFrames.QUARTER]: { minInterval: 7889400000, labelFormatter: null },
    [TimeFrames.YEAR]: { minInterval: 31557600000, labelFormatter: null },
    [TimeFrames.DAY]: {
        minInterval: null,
        labelFormatter: {
            year: '{bold|{yyyy}}',
            month: '{bold|{MMM}}',
            day: '{d}',
            hour: '',
        },
    },
};

const ALL_TIME_FRAMES: readonly string[] = Object.values(TimeFrames);

/** 复刻 `isTimeInterval`：值是合法 TimeFrames 键（大小写敏感，与 common 一致） */
export const isTimeInterval = (value: unknown): value is TimeFrames =>
    typeof value === 'string' && ALL_TIME_FRAMES.includes(value);

export const getAxisMinInterval = (
    timeInterval: TimeFrames | undefined,
): number | null =>
    (timeInterval && TIME_FRAME_AXIS_CONFIG[timeInterval]?.minInterval) || null;

export const getAxisLabelFormatter = (
    timeInterval: TimeFrames | undefined,
): Record<string, string> | null =>
    (timeInterval && TIME_FRAME_AXIS_CONFIG[timeInterval]?.labelFormatter) ||
    null;

// ---------------------------------------------------------------------------
// 条件格式规则匹配：复刻 common/src/utils/conditionalFormatting.ts（只保留「与值比较」的规则，
// 即 values 形态；compareTarget 形态同样支持）。该模块经 types/filter.js 会带进 pegjs +
// moment-timezone，所以不整体导入。
// ---------------------------------------------------------------------------

export const CONDITIONAL_OPERATORS = {
    NULL: 'isNull',
    NOT_NULL: 'notNull',
    EQUALS: 'equals',
    NOT_EQUALS: 'notEquals',
    STARTS_WITH: 'startsWith',
    ENDS_WITH: 'endsWith',
    INCLUDE: 'include',
    NOT_INCLUDE: 'doesNotInclude',
    LESS_THAN: 'lessThan',
    LESS_THAN_OR_EQUAL: 'lessThanOrEqual',
    GREATER_THAN: 'greaterThan',
    GREATER_THAN_OR_EQUAL: 'greaterThanOrEqual',
    IN_BETWEEN: 'inBetween',
    NOT_IN_BETWEEN: 'notInBetween',
} as const;

/** 与 common `FilterOperator` 等价的字符串字面量（避免导入 types/filter.js） */
export type ConditionalOperator =
    (typeof CONDITIONAL_OPERATORS)[keyof typeof CONDITIONAL_OPERATORS];

export const hasPercentageFormat = (field: ItemsMap[string] | undefined) => {
    if (!field) return false;
    return (
        (isField(field) && field.format === Format.PERCENT) ||
        (isTableCalculation(field) &&
            field.format?.type === CustomFormatType.PERCENT)
    );
};

/**
 * 复刻 `parseConditionalFormattingNumericValue`：把可能是格式化字符串的值
 * （"¥1,234.56"、"12.5%"）解析成数字；去掉货币符号、千分位、% 与空白。
 */
export const parseConditionalFormattingNumericValue = (
    value: unknown,
): { numeric: unknown; hadPercentSign: boolean } => {
    if (typeof value !== 'string') {
        return { numeric: value, hadPercentSign: false };
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return { numeric: value, hadPercentSign: false };
    }
    const hadPercentSign = trimmed.includes('%');
    const cleaned = trimmed
        .replace(/%/g, '')
        .replace(/[¥$€£￥₽₩₹]/g, '')
        .replace(/[\s\u00A0\u202F]/g, '')
        .replace(/,/g, '');
    const asNumber = Number(cleaned);
    if (Number.isFinite(asNumber)) {
        return { numeric: asNumber, hadPercentSign };
    }
    const asFloat = parseFloat(cleaned);
    if (Number.isFinite(asFloat)) {
        return { numeric: asFloat, hadPercentSign };
    }
    return { numeric: value, hadPercentSign };
};

/** 复刻 `convertFormattedValue`：百分比字段的 raw 小数（0.125）换到 0–100 刻度 */
export const convertFormattedValue = <T extends unknown>(
    value: T,
    field: ItemsMap[string] | undefined,
    options?: { hadPercentSign?: boolean },
): T | number => {
    if (!field) return value;
    if (hasPercentageFormat(field)) {
        if (typeof value !== 'number') return value;
        if (options?.hadPercentSign) return value;
        return value * 100;
    }
    return value;
};

/** 复刻 `toConditionalFormattingComparableValue` */
export const toConditionalFormattingComparableValue = (
    value: unknown,
    field: ItemsMap[string] | undefined,
): unknown => {
    if (field && !isNumericItem(field)) {
        return value;
    }
    const { numeric, hadPercentSign } =
        parseConditionalFormattingNumericValue(value);
    return convertFormattedValue(numeric, field, { hadPercentSign });
};

type RuleWithValues = {
    operator: string;
    values?: unknown[];
    compareTarget?: { fieldId: string } | null;
    id?: string;
};

const isNumericField = (field: ItemsMap[string] | undefined) =>
    !!field && isNumericItem(field);

/** 单条规则求值（values 形态 + compareTarget 形态），对应 `hasMatchingConditionalRules` 的单色分支 */
const evaluateRule = ({
    rule,
    field,
    value,
    rowFields,
}: {
    rule: RuleWithValues;
    field: ItemsMap[string];
    value: unknown;
    rowFields?: ConditionalFormattingRowFields;
}): boolean => {
    const convertedValue = isNumericItem(field)
        ? toConditionalFormattingComparableValue(value, field)
        : value;

    const hasValues = Array.isArray(rule.values);
    const hasCompareTarget =
        rule.compareTarget !== undefined && rule.compareTarget !== null;
    const hasRowFields = !!rowFields;

    let compareField: ItemsMap[string] | undefined;
    let convertedCompareValue: unknown;
    if (hasCompareTarget && hasRowFields) {
        const rowField = rule.compareTarget?.fieldId
            ? rowFields[rule.compareTarget.fieldId]
            : undefined;
        if (!rowField) return false;
        compareField = rowField.field;
        convertedCompareValue = isNumericItem(compareField)
            ? toConditionalFormattingComparableValue(
                  rowField.value,
                  compareField,
              )
            : rowField.value;
    }

    const compareFieldToValue = hasValues && !hasCompareTarget;
    const compareFieldToTarget = !hasValues && hasCompareTarget && hasRowFields;
    const compareTargetToValue =
        hasValues && hasCompareTarget && hasRowFields;

    const num = (v: unknown): v is number => typeof v === 'number';

    switch (rule.operator) {
        case CONDITIONAL_OPERATORS.NULL:
            return value === null;
        case CONDITIONAL_OPERATORS.NOT_NULL:
            return value !== null;
        case CONDITIONAL_OPERATORS.EQUALS:
            if (compareFieldToValue)
                return rule.values?.some((v) => convertedValue === v) ?? false;
            if (compareFieldToTarget)
                return convertedValue === convertedCompareValue;
            if (compareTargetToValue)
                return (
                    rule.values?.some((v) => convertedCompareValue === v) ??
                    false
                );
            return false;
        case CONDITIONAL_OPERATORS.NOT_EQUALS:
            if (compareFieldToValue)
                return rule.values?.some((v) => convertedValue !== v) ?? false;
            if (compareFieldToTarget)
                return convertedValue !== convertedCompareValue;
            if (compareTargetToValue)
                return (
                    rule.values?.some((v) => convertedCompareValue !== v) ??
                    false
                );
            return false;
        case CONDITIONAL_OPERATORS.LESS_THAN:
            if (compareFieldToValue)
                return (
                    isNumericField(field) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedValue) &&
                            convertedValue < v,
                    ) === true
                );
            if (compareFieldToTarget)
                return (
                    isNumericField(field) &&
                    isNumericField(compareField) &&
                    num(convertedCompareValue) &&
                    num(convertedValue) &&
                    convertedValue < convertedCompareValue
                );
            if (compareTargetToValue)
                return (
                    isNumericField(compareField) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedCompareValue) &&
                            convertedCompareValue < v,
                    ) === true
                );
            return false;
        case CONDITIONAL_OPERATORS.GREATER_THAN:
            if (compareFieldToValue)
                return (
                    isNumericField(field) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedValue) &&
                            convertedValue > v,
                    ) === true
                );
            if (compareFieldToTarget)
                return (
                    isNumericField(field) &&
                    isNumericField(compareField) &&
                    num(convertedCompareValue) &&
                    num(convertedValue) &&
                    convertedValue > convertedCompareValue
                );
            if (compareTargetToValue)
                return (
                    isNumericField(compareField) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedCompareValue) &&
                            convertedCompareValue > v,
                    ) === true
                );
            return false;
        case CONDITIONAL_OPERATORS.LESS_THAN_OR_EQUAL:
            if (compareFieldToValue)
                return (
                    isNumericField(field) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedValue) &&
                            convertedValue <= v,
                    ) === true
                );
            if (compareFieldToTarget)
                return (
                    isNumericField(field) &&
                    isNumericField(compareField) &&
                    num(convertedCompareValue) &&
                    num(convertedValue) &&
                    convertedValue <= convertedCompareValue
                );
            if (compareTargetToValue)
                return (
                    isNumericField(compareField) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedCompareValue) &&
                            convertedCompareValue <= v,
                    ) === true
                );
            return false;
        case CONDITIONAL_OPERATORS.GREATER_THAN_OR_EQUAL:
            if (compareFieldToValue)
                return (
                    isNumericField(field) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedValue) &&
                            convertedValue >= v,
                    ) === true
                );
            if (compareFieldToTarget)
                return (
                    isNumericField(field) &&
                    isNumericField(compareField) &&
                    num(convertedCompareValue) &&
                    num(convertedValue) &&
                    convertedValue >= convertedCompareValue
                );
            if (compareTargetToValue)
                return (
                    isNumericField(compareField) &&
                    rule.values?.some(
                        (v) =>
                            num(v) &&
                            num(convertedCompareValue) &&
                            convertedCompareValue >= v,
                    ) === true
                );
            return false;
        case CONDITIONAL_OPERATORS.STARTS_WITH:
        case CONDITIONAL_OPERATORS.ENDS_WITH:
        case CONDITIONAL_OPERATORS.INCLUDE:
        case CONDITIONAL_OPERATORS.NOT_INCLUDE:
            return false;
        case CONDITIONAL_OPERATORS.IN_BETWEEN:
            if (compareFieldToValue) {
                if (!num(convertedValue)) return false;
                const [from, to] = rule.values ?? [];
                if (!num(from) || !num(to)) return false;
                return convertedValue >= from && convertedValue <= to;
            }
            return false;
        case CONDITIONAL_OPERATORS.NOT_IN_BETWEEN:
            if (compareFieldToValue) {
                if (!num(convertedValue)) return false;
                const [from, to] = rule.values ?? [];
                if (!num(from) || !num(to)) return false;
                return convertedValue < from || convertedValue > to;
            }
            return false;
        default:
            // 其余操作符（时间相关等）前端直接抛 NotImplementedError；离线渲染按「不匹配」处理
            return false;
    }
};

const isSingleColorConfig = (
    config: ConditionalFormattingConfig,
): config is Extract<ConditionalFormattingConfig, { rules: unknown }> =>
    typeof config === 'object' &&
    config !== null &&
    'color' in config &&
    typeof config.color === 'string' &&
    'rules' in config;

const isColorRangeConfig = (
    config: ConditionalFormattingConfig,
): config is Extract<ConditionalFormattingConfig, { rule: unknown }> =>
    typeof config === 'object' &&
    config !== null &&
    'color' in config &&
    typeof config.color === 'object';

/** 复刻 `getMinMaxFromMinMaxMap` */
export const getMinMaxFromMinMaxMap = (
    minMaxMap: ConditionalFormattingMinMaxMap,
) => ({
    min: Math.min(...Object.values(minMaxMap).map((m) => m.min)),
    max: Math.max(...Object.values(minMaxMap).map((m) => m.max)),
});

/** 复刻 `hasMatchingConditionalRules` */
export const hasMatchingConditionalRules = (
    field: ItemsMap[string],
    value: unknown,
    minMaxMap: ConditionalFormattingMinMaxMap,
    config: ConditionalFormattingConfig | undefined,
    rowFields?: ConditionalFormattingRowFields,
): boolean => {
    if (!config) return false;

    const currentFieldId = getItemId(field);
    const targetFieldId = config.target?.fieldId;
    if (targetFieldId !== undefined && targetFieldId !== currentFieldId) {
        return false;
    }

    if (isSingleColorConfig(config)) {
        return config.rules.every((rule) =>
            evaluateRule({
                rule: rule as unknown as RuleWithValues,
                field,
                value,
                rowFields,
            }),
        );
    }

    if (isColorRangeConfig(config)) {
        const convertedValue = isNumericItem(field)
            ? toConditionalFormattingComparableValue(value, field)
            : value;
        if (typeof convertedValue !== 'number') return false;

        const rule = config.rule as ConditionalFormattingMinMax<
            number | 'auto'
        >;
        let min: number;
        let max: number;
        if (rule.min === 'auto') {
            min =
                targetFieldId && targetFieldId in minMaxMap
                    ? minMaxMap[targetFieldId].min
                    : getMinMaxFromMinMaxMap(minMaxMap).min;
        } else {
            min = rule.min;
        }
        if (rule.max === 'auto') {
            max =
                targetFieldId && targetFieldId in minMaxMap
                    ? minMaxMap[targetFieldId].max
                    : getMinMaxFromMinMaxMap(minMaxMap).max;
        } else {
            max = rule.max;
        }
        return convertedValue >= min && convertedValue <= max;
    }

    return false;
};

/** 复刻 `getConditionalFormattingConfig`：取最后一条匹配的配置 */
export const getConditionalFormattingConfig = ({
    field,
    value,
    minMaxMap = {},
    conditionalFormattings,
    rowFields,
}: {
    field: ItemsMap[string] | undefined;
    value: unknown | undefined;
    minMaxMap: ConditionalFormattingMinMaxMap | undefined;
    conditionalFormattings: ConditionalFormattingConfig[] | undefined;
    rowFields?: ConditionalFormattingRowFields;
}): ConditionalFormattingConfig | undefined => {
    const isCalculationTypeUndefined =
        field && isTableCalculation(field) && field.type === undefined;
    if (
        !conditionalFormattings ||
        !field ||
        (!isNumericItem(field) &&
            !isStringDimension(field) &&
            !isCalculationTypeUndefined)
    )
        return undefined;

    const matches = conditionalFormattings.filter((config) =>
        hasMatchingConditionalRules(
            field,
            value,
            minMaxMap,
            config,
            rowFields,
        ),
    );
    return matches[matches.length - 1];
};

type GetColorFromRangeFunction = (
    value: number,
    colorRange: ConditionalFormattingColorRange,
    minMaxRange: ConditionalFormattingMinMax,
) => string | undefined;

/** 复刻 `getConditionalFormattingColor` */
export const getConditionalFormattingColor = ({
    field,
    value,
    config,
    minMaxMap,
    getColorFromRange,
}: {
    field: ItemsMap[string] | undefined;
    value: unknown;
    config: ConditionalFormattingConfig | undefined;
    minMaxMap: ConditionalFormattingMinMaxMap | undefined;
    getColorFromRange: GetColorFromRangeFunction;
}): string | undefined => {
    if (!config) return undefined;
    if (isSingleColorConfig(config)) return config.color;

    if (!field) return undefined;
    const convertedValue = toConditionalFormattingComparableValue(
        value,
        field,
    );
    const currentFieldId = getItemId(field);
    const targetFieldId = config.target?.fieldId;
    if (targetFieldId !== undefined && targetFieldId !== currentFieldId) {
        return undefined;
    }
    if (typeof convertedValue !== 'number') return undefined;

    const safeMinMaxMap = minMaxMap ?? {};
    const rule = config.rule as ConditionalFormattingMinMax<number | 'auto'>;
    let min: number;
    let max: number;
    if (rule.min === 'auto') {
        min =
            targetFieldId && targetFieldId in safeMinMaxMap
                ? safeMinMaxMap[targetFieldId].min
                : getMinMaxFromMinMaxMap(safeMinMaxMap).min;
    } else {
        min = rule.min;
    }
    if (rule.max === 'auto') {
        max =
            targetFieldId && targetFieldId in safeMinMaxMap
                ? safeMinMaxMap[targetFieldId].max
                : getMinMaxFromMinMaxMap(safeMinMaxMap).max;
    } else {
        max = rule.max;
    }
    return getColorFromRange(convertedValue, config.color, { min, max });
};
