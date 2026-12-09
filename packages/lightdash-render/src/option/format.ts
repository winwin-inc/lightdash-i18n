/**
 * 值格式化与字段元数据工具。
 *
 * 格式化全部走 `@lightdash/common` 的 `formatItemValue` 家族（与前端同源，不重写）。
 * 这里只补：
 *   - itemsMap 的构建（含 metricOverrides.formatOptions 的优先级，对应
 *     fe/components/LightdashVisualization/VisualizationProvider.tsx:193-213）
 *   - 轴标签 / 系列标签用的格式化闭包（对应 useEchartsCartesianConfig.ts valueFormatter /
 *     seriesValueFormatter / getLabelFromField）
 *   - 运行环境确定化：Intl 默认 locale 与时区
 */
import {
    formatItemValue,
    formatValueWithExpression,
    applyCustomFormat,
    getCustomFormatFromLegacy,
    hasValidFormatExpression,
    getItemLabelWithoutTableName,
    getDateGroupLabel,
    friendlyName,
    isCustomDimension,
    isDimension,
    isField,
    isMetric,
    isTableCalculation,
    hasFormatOptions,
    DimensionType,
    type ItemsMap,
    type Item,
    type ResultRow,
    type PivotReference,
    type MetricQuery,
} from '../common';

/** 前端 fe/components/LightdashVisualization/VisualizationProvider.tsx:193-213 的 itemsMap 构建 */
export const buildItemsMap = (
    fields: Record<string, unknown> | undefined,
    metricQuery: Record<string, unknown> | undefined,
): ItemsMap => {
    const base: ItemsMap = {};
    for (const [key, value] of Object.entries(fields ?? {})) {
        if (value && typeof value === 'object') {
            base[key] = value as Item;
        }
    }
    const metricOverrides = metricQuery?.metricOverrides as
        | Record<string, { formatOptions?: unknown }>
        | undefined;
    if (!metricOverrides) return base;

    const result: ItemsMap = {};
    for (const [key, value] of Object.entries(base)) {
        const override = metricOverrides[key];
        if (!override) {
            result[key] = value;
        } else {
            const withoutLegacy = { ...(value as Record<string, unknown>) };
            delete withoutLegacy.format;
            delete withoutLegacy.round;
            result[key] = { ...withoutLegacy, ...override } as Item;
        }
    }
    return result;
};

export const getField = (
    itemsMap: ItemsMap,
    fieldId: string | undefined,
): Item | undefined => (fieldId ? itemsMap[fieldId] : undefined);

/** 字段的种类与类型（空渲染诊断文案用） */
export const describeItemType = (item: Item | undefined): string => {
    if (!item) return '不在 results.fields 中';
    const type = 'type' in item ? item.type : undefined;
    if (isDimension(item)) return `维度 type=${String(type)}`;
    if (isMetric(item)) return `指标 type=${String(type)}`;
    if (isTableCalculation(item)) return `表计算 type=${String(type ?? '未指定')}`;
    if (isCustomDimension(item)) return '自定义维度';
    return `type=${String(type ?? '未知')}`;
};

/** useEchartsCartesianConfig.ts `getLabelFromField` */
export const getLabelFromField = (
    itemsMap: ItemsMap,
    key: string | undefined,
): string => {
    const item = key ? itemsMap[key] : undefined;
    if (item) {
        return (
            getDateGroupLabel(item) || getItemLabelWithoutTableName(item)
        ).trim();
    }
    if (key) {
        return friendlyName(key);
    }
    return '';
};

/** useEchartsCartesianConfig.ts `getFormattedValue`（pivotValuesColumnsMap 恒为空：离线输入是长表） */
export const getFormattedValue = (
    value: unknown,
    key: string,
    itemsMap: ItemsMap,
    convertToUTC: boolean = true,
): string => formatItemValue(itemsMap[key], value, convertToUTC);

/** useEchartsCartesianConfig.ts `valueFormatter` */
export const makeValueFormatter =
    (yFieldId: string, itemsMap: ItemsMap) =>
    (rawValue: unknown): string =>
        getFormattedValue(rawValue, yFieldId, itemsMap, true);

/** useEchartsCartesianConfig.ts `seriesValueFormatter`（数据标签文案） */
export const seriesValueFormatter = (item: Item, value: unknown): string => {
    if (hasValidFormatExpression(item)) {
        return formatValueWithExpression(item.format, value);
    }
    if (isCustomDimension(item)) {
        return String(value ?? '');
    }
    if (isTableCalculation(item)) {
        return formatItemValue(item, value);
    }
    const defaultFormatOptions = getCustomFormatFromLegacy({
        format: item.format,
        round: item.round,
        compact: item.compact,
    });
    const formatOptions = isMetric(item) ? item.formatOptions : undefined;
    return applyCustomFormat(value, formatOptions || defaultFormatOptions);
};

/** 扇区 / 系列里「原始值 + 格式化值」的统一取法：优先 rows 自带的 formatted */
export const cellDisplayValue = (
    item: Item | undefined,
    cell: { value: { raw: unknown; formatted: string } } | undefined,
): string => {
    if (!cell) return '-';
    // 与 fe/hooks/useColumns.tsx 的单元格口径一致：DATE / TIMESTAMP 字段用后端格式化串
    // （避免前端重新解析 UTC 字符串带来时区偏差），其余（指标、数字等）前端格式化，
    // 这样 metricOverrides 等客户端格式能生效。
    if (
        item &&
        isField(item) &&
        (item.type === DimensionType.DATE ||
            item.type === DimensionType.TIMESTAMP)
    ) {
        return cell.value.formatted;
    }
    if (item) return formatItemValue(item, cell.value.raw);
    return cell.value.formatted;
};

/** 透视标签：各维度格式式化值用 ' - ' 连接（getPivotSeries pivotLabel） */
export const getPivotLabel = (
    pivotValues: PivotReference['pivotValues'],
    itemsMap: ItemsMap,
): string =>
    (pivotValues ?? []).reduce((acc, { field, value }) => {
        const formattedValue = getFormattedValue(value, field, itemsMap);
        return acc ? `${acc} - ${formattedValue}` : formattedValue;
    }, '');

// ---------------------------------------------------------------------------
// 运行环境确定化
// ---------------------------------------------------------------------------

const OriginalNumberFormat = Intl.NumberFormat;

/**
 * 把 `new Intl.NumberFormat(undefined, …)` 的默认 locale 钉住。
 * `formatNumberValue` 在 `separator === 'default'` 时不传 locale（跟随运行环境）；
 * 浏览器里是用户的 locale，离线渲染改为跟随请求的 context.locale（默认 en-US），
 * 保证 golden 逐字节可复现。只在 render() 内部同步生效，渲染结束即还原。
 */
export const withPinnedIntlLocale = <T>(locale: string, fn: () => T): T => {
    if (!locale) return fn();
    const target = locale;
    class PinnedNumberFormat extends OriginalNumberFormat {
        constructor(
            locales?: string | string[],
            options?: Intl.NumberFormatOptions,
        ) {
            super(locales === undefined ? target : locales, options);
        }
    }
    const descriptor = Object.getOwnPropertyDescriptor(Intl, 'NumberFormat');
    Object.defineProperty(Intl, 'NumberFormat', {
        value: PinnedNumberFormat,
        writable: true,
        configurable: true,
        enumerable: descriptor?.enumerable ?? false,
    });
    try {
        return fn();
    } finally {
        Object.defineProperty(
            Intl,
            'NumberFormat',
            descriptor ?? {
                value: OriginalNumberFormat,
                writable: true,
                configurable: true,
            },
        );
    }
};

/**
 * 时区：轴标签里的 moment/dayjs 格式化用运行环境的本地时区（浏览器里是用户时区）。
 * 离线渲染在 render() 期间临时把 process.env.TZ 设成指定值（默认 UTC），结束即还原，
 * 保证同一输入在任何机器上输出一致。
 */
export const withTimezone = <T>(timezone: string, fn: () => T): T => {
    // 浏览器里没有 process：本地时区即用户时区（与线上前端一致），直接执行
    if (typeof process === 'undefined') return fn();
    const previous = process.env.TZ;
    if (timezone && timezone !== previous) {
        process.env.TZ = timezone;
    }
    try {
        return fn();
    } finally {
        if (previous === undefined) {
            delete process.env.TZ;
        } else {
            process.env.TZ = previous;
        }
    }
};

export type MetricQueryLike = Pick<
    MetricQuery,
    'dimensions' | 'metrics' | 'tableCalculations' | 'sorts'
>;

/** 从松散 JSON 里取 metricQuery 需要的几个数组字段，缺失时给空数组 */
export const readMetricQuery = (
    raw: Record<string, unknown> | undefined,
): MetricQueryLike => {
    const dims = Array.isArray(raw?.dimensions)
        ? (raw!.dimensions as string[])
        : [];
    const metrics = Array.isArray(raw?.metrics) ? (raw!.metrics as string[]) : [];
    const tcs = Array.isArray(raw?.tableCalculations)
        ? (raw!.tableCalculations as MetricQuery['tableCalculations'])
        : [];
    const sorts = Array.isArray(raw?.sorts)
        ? (raw!.sorts as MetricQuery['sorts'])
        : [];
    return { dimensions: dims, metrics, tableCalculations: tcs, sorts };
};

/** fe/hooks/tableVisualization/useTableConfig.ts `selectedItemIds`：metrics + dimensions + 表计算 */
export const itemsInMetricQuery = (
    metricQuery: MetricQueryLike | undefined,
): string[] =>
    metricQuery
        ? [
              ...metricQuery.metrics,
              ...metricQuery.dimensions,
              ...(metricQuery.tableCalculations || []).map((tc) => tc.name),
          ]
        : [];

export const hasFormattingOptions = (item: Item | undefined): boolean =>
    !!item && hasFormatOptions(item);

export type ResultRowLike = ResultRow;
