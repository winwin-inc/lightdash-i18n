/**
 * big_number chartConfig → HTML 片段。对应前端：
 *   - fe/hooks/useBigNumberConfig.ts：主值 rows[0][selectedField]、比较值 rows[1]、格式化优先级
 *   - fe/components/SimpleStatistic/index.tsx：字号插值（值 24–64、标签 14–32、比较 12–22）、
 *     布局（column / column-reverse）、比较色（flipColors）
 */
import {
    applyCustomFormat,
    formatItemValue,
    formatValueWithExpression,
    getCustomFormatFromLegacy,
    hasValidFormatExpression,
    getItemLabel,
    isNumericItem,
    isField,
    isMetric,
    isTableCalculation,
    friendlyName,
    CustomFormatType,
    ComparisonDiffTypes,
    ComparisonFormatTypes,
    type ItemsMap,
    type Item,
    type ResultRow,
    type BigNumber,
    type CompactOrAlias,
    type CustomFormat,
} from '../common';
import { buildItemsMap } from '../option/format';
import { escapeAttr, escapeHtml } from '../utils/html';
import { ChartBuildError } from '../option/series';
import type { ChartDefinition, Results, Context, Size } from '../contract';
import type { HtmlBuildResult } from './table';

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

// SimpleStatistic/index.tsx 常量
const BOX_MIN_WIDTH = 150;
const BOX_MAX_WIDTH = 1000;
const BOX_MIN_HEIGHT = 25;
const BOX_MAX_HEIGHT = 1000;
const VALUE_SIZE_MIN = 24;
const VALUE_SIZE_MAX = 64;
const LABEL_SIZE_MIN = 14;
const LABEL_SIZE_MAX = 32;
const COMPARISON_VALUE_SIZE_MIN = 12;
const COMPARISON_VALUE_SIZE_MAX = 22;

/** DashboardTiles/TileBase 常量：标题栏高度 */
const TILE_HEADER_HEIGHT = 34;

// Mantine 默认主题色（SimpleStatistic 用到的 dark.4 / gray.5 / gray.6 / green.8 / red.7）
const TEXT_COLOR = '#5c5c5d';
const GRAY = '#868e96';
const GREEN = '#37b24d';
const RED = '#f03e3e';

const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), max);

/** SimpleStatistic `calculateFontSize` */
export const calculateFontSize = (
    fontSizeMin: number,
    fontSizeMax: number,
    boundWidth: number,
    boundHeight: number,
): number => {
    const widthScale = (boundWidth - BOX_MIN_WIDTH) / (BOX_MAX_WIDTH - BOX_MIN_WIDTH);
    const heightScale =
        (boundHeight - BOX_MIN_HEIGHT) / (BOX_MAX_HEIGHT - BOX_MIN_HEIGHT);
    const scalingFactor = Math.min(widthScale, heightScale);
    return Math.floor(fontSizeMin + (fontSizeMax - fontSizeMin) * scalingFactor);
};

const valueIsNaN = (value: unknown): boolean => {
    if (typeof value === 'boolean') return true;
    return Number.isNaN(Number(value));
};

const isNumber = (item: Item | undefined, value: unknown): boolean =>
    isNumericItem(item) && !(value instanceof Date) && !valueIsNaN(value);

/** useBigNumberConfig `getItemPriority`：指标 > 表计算 > 其它 */
const getItemPriority = (item: Item): number => {
    if (isField(item) && isMetric(item)) return 1;
    if (isTableCalculation(item)) return 2;
    return 3;
};

const NOT_APPLICABLE = 'n/a';
const UNDEFINED = 'undefined';

/** useBigNumberConfig `calculateComparisonValue` */
export const calculateComparisonValue = (
    a: number,
    b: number,
    format: string | undefined,
): number => (format === ComparisonFormatTypes.PERCENTAGE ? (a - b) / Math.abs(b) : a - b);

/** useBigNumberConfig `formatComparisonValue` */
const formatComparisonValue = (
    format: string | undefined,
    comparisonDiff: string,
    item: Item | undefined,
    value: number | string,
    bigNumberComparisonStyle: CompactOrAlias | undefined,
): string => {
    let safeValue = value;
    const prefix =
        comparisonDiff === ComparisonDiffTypes.POSITIVE ||
        comparisonDiff === ComparisonDiffTypes.NONE
            ? '+'
            : '';
    if (value === UNDEFINED) safeValue = NOT_APPLICABLE;
    switch (format) {
        case ComparisonFormatTypes.PERCENTAGE: {
            const percent = applyCustomFormat(safeValue, {
                round: 0,
                type: CustomFormatType.PERCENT,
            });
            return `${prefix}${percent}`;
        }
        case ComparisonFormatTypes.RAW:
        default: {
            if (item !== undefined && isTableCalculation(item)) {
                return `${prefix}${formatItemValue(item, safeValue)}`;
            }
            const formattedValue = bigNumberComparisonStyle
                ? applyCustomFormat(
                      safeValue,
                      getCustomFormatFromLegacy({
                          format: isField(item) ? item.format : undefined,
                          round: 2,
                          compact: bigNumberComparisonStyle,
                      }),
                  )
                : formatItemValue(item, safeValue);
            return `${prefix}${formattedValue}`;
        }
    }
};

export const buildBigNumberHtml = ({
    chart,
    results,
    context,
    size,
}: {
    chart: ChartDefinition;
    results: Results;
    context: Required<Context>;
    size: Size;
}): HtmlBuildResult => {
    const warnings: string[] = [];
    const degraded: string[] = [];

    const chartConfig = asObject(chart.chartConfig);
    if (chartConfig.type !== 'big_number') {
        throw new ChartBuildError(
            'INVALID_CHART',
            `chartConfig.type 应为 big_number，实际为 ${String(chartConfig.type)}`,
        );
    }
    const config = asObject(chartConfig.config) as BigNumber;
    const rows = results.rows as ResultRow[];
    if (rows.length === 0) {
        throw new ChartBuildError('NO_DATA', '结果为空：results.rows 为 0 行');
    }
    const metricQueryRaw = results.metricQuery ?? chart.metricQuery;
    const itemsMap: ItemsMap = buildItemsMap(results.fields, metricQueryRaw);

    // 可选字段：指标优先，其次表计算
    const availableFieldIds = Object.entries(itemsMap)
        .sort(([, a], [, b]) => getItemPriority(a) - getItemPriority(b))
        .map(([id]) => id);
    const configField = config.selectedField;
    const selectedField =
        configField && itemsMap[configField] !== undefined
            ? configField
            : availableFieldIds[0] ??
              Object.keys(rows[0] ?? {})[0];
    if (!selectedField) {
        throw new ChartBuildError('INVALID_CHART', 'big_number 找不到可用的指标字段');
    }
    const item: Item | undefined = itemsMap[selectedField];
    if (!item) {
        warnings.push(`字段 ${selectedField} 不在 results.fields 中，按默认数字格式化`);
    }
    const label = item
        ? getItemLabel(item)
        : selectedField && friendlyName(selectedField);

    const showBigNumberLabel = config.showBigNumberLabel ?? true;
    const bigNumberStyle = config.style;
    const showComparison = config.showComparison ?? false;
    const comparisonFormat = config.comparisonFormat ?? ComparisonFormatTypes.RAW;
    const flipColors = config.flipColors ?? false;
    const layoutDirection = config.layoutDirection ?? 'column';

    const firstRowValueRaw = rows[0]?.[selectedField]?.value.raw;
    const secondRowValueRaw = rows[1]?.[selectedField]?.value.raw;

    // 主值（useBigNumberConfig `bigNumber`）
    let bigNumber: string | undefined;
    if (!isNumber(item, firstRowValueRaw)) {
        bigNumber = rows[0]?.[selectedField]?.value.formatted;
    } else if (item !== undefined && isTableCalculation(item)) {
        bigNumber = formatItemValue(item, firstRowValueRaw);
    } else if (
        item !== undefined &&
        hasValidFormatExpression(item) &&
        !bigNumberStyle
    ) {
        bigNumber = formatValueWithExpression(item.format, firstRowValueRaw);
    } else if (
        item !== undefined &&
        'formatOptions' in item &&
        item.formatOptions !== undefined
    ) {
        const formatOptions = item.formatOptions as CustomFormat | undefined;
        const type =
            formatOptions?.type === CustomFormatType.DEFAULT
                ? bigNumberStyle
                    ? CustomFormatType.NUMBER
                    : CustomFormatType.DEFAULT
                : formatOptions?.type;
        bigNumber = applyCustomFormat(firstRowValueRaw, {
            ...formatOptions,
            type,
            compact: bigNumberStyle ?? formatOptions?.compact,
        } as CustomFormat);
    } else {
        bigNumber = applyCustomFormat(
            firstRowValueRaw,
            getCustomFormatFromLegacy({
                format: isField(item) ? item.format : undefined,
                round: bigNumberStyle
                    ? 2
                    : isField(item)
                      ? item.round
                      : undefined,
                compact: bigNumberStyle,
            }),
        );
    }

    // 比较值
    const isCalculationTypeUndefined =
        item && isTableCalculation(item) && item.type === undefined;
    const unformattedValue: string | number =
        (isNumber(item, secondRowValueRaw) && isNumber(item, firstRowValueRaw)) ||
        isCalculationTypeUndefined
            ? calculateComparisonValue(
                  Number(firstRowValueRaw),
                  Number(secondRowValueRaw),
                  comparisonFormat,
              )
            : secondRowValueRaw === undefined
              ? UNDEFINED
              : NOT_APPLICABLE;
    const comparisonDiff: string = (() => {
        if (unformattedValue === UNDEFINED) return ComparisonDiffTypes.UNDEFINED;
        if (unformattedValue === NOT_APPLICABLE) return ComparisonDiffTypes.NAN;
        if (typeof unformattedValue !== 'number' || Number.isNaN(unformattedValue)) {
            return ComparisonDiffTypes.NAN;
        }
        if (unformattedValue > 0) return ComparisonDiffTypes.POSITIVE;
        if (unformattedValue < 0) return ComparisonDiffTypes.NEGATIVE;
        return ComparisonDiffTypes.NONE;
    })();
    const comparisonValue =
        unformattedValue === NOT_APPLICABLE
            ? NOT_APPLICABLE
            : formatComparisonValue(
                  comparisonFormat,
                  comparisonDiff,
                  item,
                  unformattedValue,
                  bigNumberStyle,
              );
    let comparisonColor = 'inherit';
    switch (comparisonDiff) {
        case ComparisonDiffTypes.NAN:
        case ComparisonDiffTypes.UNDEFINED:
            comparisonColor = GRAY;
            break;
        case ComparisonDiffTypes.POSITIVE:
            comparisonColor = flipColors ? RED : GREEN;
            break;
        case ComparisonDiffTypes.NEGATIVE:
            comparisonColor = flipColors ? GREEN : RED;
            break;
        default:
            break;
    }

    // 字号（按内容盒插值）
    const boundWidth = clamp(size.width, BOX_MIN_WIDTH, BOX_MAX_WIDTH);
    const boundHeight = clamp(size.height, BOX_MIN_HEIGHT, BOX_MAX_HEIGHT);
    const valueFontSize = calculateFontSize(
        VALUE_SIZE_MIN,
        VALUE_SIZE_MAX,
        boundWidth,
        boundHeight,
    );
    const labelFontSize = calculateFontSize(
        LABEL_SIZE_MIN,
        LABEL_SIZE_MAX,
        boundWidth,
        boundHeight,
    );
    const comparisonFontSize = calculateFontSize(
        COMPARISON_VALUE_SIZE_MIN,
        COMPARISON_VALUE_SIZE_MAX,
        boundWidth,
        boundHeight,
    );

    const isReverse = layoutDirection === 'column-reverse';
    const paddingBottom =
        context.isDashboard && !context.titleHidden ? TILE_HEADER_HEIGHT : 0;

    const text = (
        fontSize: number,
        content: string,
        extraStyle = '',
        extraClass = '',
    ) =>
        `<div class="ldr-bn-text ${extraClass}" style="font-size:${fontSize}px;${extraStyle}">${escapeHtml(content)}</div>`;

    const labelText = config.label || label || selectedField;
    const parts: string[] = [];
    if (isReverse && showBigNumberLabel) parts.push(text(labelFontSize, labelText));
    parts.push(text(valueFontSize, bigNumber ?? '-'));
    if (!isReverse && showBigNumberLabel) parts.push(text(labelFontSize, labelText));
    if (showComparison) {
        const arrow =
            comparisonDiff === ComparisonDiffTypes.POSITIVE
                ? '&#x2197;' // ↗
                : comparisonDiff === ComparisonDiffTypes.NEGATIVE
                  ? '&#x2198;' // ↘
                  : '';
        const arrowHtml = arrow
            ? `<span style="display:inline;color:${comparisonColor};font-size:${comparisonFontSize}px;margin-left:2px">${arrow}</span>`
            : '';
        const comparisonLabelHtml = config.comparisonLabel
            ? `<span class="ldr-bn-text" style="display:inline;font-size:${comparisonFontSize}px;color:${GRAY};margin-left:8px">${escapeHtml(
                  config.comparisonLabel,
              )}</span>`
            : '';
        parts.push(
            `<div class="ldr-bn-compare" style="font-size:${comparisonFontSize}px;margin-top:${Math.round(
                labelFontSize / 2,
            )}px"><span class="ldr-bn-text" style="display:inline;font-size:${comparisonFontSize}px;color:${comparisonColor}">${escapeHtml(
                comparisonValue,
            )}</span>${arrowHtml}${comparisonLabelHtml}</div>`,
        );
    }

    const html = [
        `<div class="ldr-bignum" style="width:${size.width}px;height:${size.height}px;box-sizing:border-box;padding-bottom:${paddingBottom}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0;font-family:${escapeAttr(
            context.fontFamily || 'Inter, sans-serif',
        )};color:${TEXT_COLOR}">`,
        '<style>.ldr-bignum .ldr-bn-text{color:#5c5c5d;text-align:center;font-weight:500;line-height:1.2}.ldr-bignum .ldr-bn-compare{display:inline-flex;flex-wrap:wrap;align-items:center;justify-content:center}</style>',
        parts.join(''),
        '</div>',
    ].join('');

    if (showComparison) degraded.push('comparison');
    return { html, height: size.height, degraded, warnings };
};
