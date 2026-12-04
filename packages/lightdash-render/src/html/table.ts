/**
 * table chartConfig → 原生 <table> HTML 片段。对应前端：
 *   - 列顺序 / 表头 / 列名覆盖：fe/hooks/tableVisualization/{useTableConfig,getDataAndColumns}.ts(x)
 *   - 单元格取值：fe/hooks/useColumns.tsx（DATE / TIMESTAMP 用后端 formatted，其余 formatItemValue）
 *   - 条件格式：fe/components/common/Table/ScrollableTable/TableBody.tsx +
 *     @lightdash/common utils/conditionalFormatting + fe/utils/colorUtils（插值 / readableColor）
 *   - 样式常量：fe/components/common/Table/Table.styles.ts、constants.ts、TableProvider.tsx（行号列）
 * 透视表（pivotConfig.columns）由 VTable Canvas 绘制，离线按普通表渲染并标 degraded。
 */
import {
    isField,
    isCustomDimension,
    isNumericItem,
    getItemId,
    getConditionalFormattingConfig,
    getConditionalFormattingColor,
    convertFormattedValue,
    type ItemsMap,
    type ResultRow,
    type TableChart,
    type ColumnProperties,
    type TableCellAlignment,
    type ConditionalFormattingConfig,
    type ConditionalFormattingMinMaxMap,
    type ConditionalFormattingColorRange,
    type ConditionalFormattingMinMax,
    type ConditionalFormattingRowFields,
} from '../common';
import {
    buildItemsMap,
    readMetricQuery,
    itemsInMetricQuery,
    cellDisplayValue,
    type MetricQueryLike,
} from '../option/format';
import { interpolateHex, readableColor } from '../utils/color';
import { escapeAttr, escapeHtml } from '../utils/html';
import { ChartBuildError } from '../option/series';
import type { ChartDefinition, Results, Context, Size } from '../contract';

export const SMALL_TEXT_LENGTH = 35;
export const ROW_HEIGHT_PX = 34;


export type HtmlBuildResult = {
    html: string;
    /** 实际内容高度（估算），不小于请求高度 */
    height: number;
    degraded: string[];
    warnings: string[];
};

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

/** fe/utils/colorUtils.ts `getColorFromRange`（srgb 空间线性插值） */
export const getColorFromRange = (
    value: number,
    colorRange: ConditionalFormattingColorRange,
    minMaxRange: ConditionalFormattingMinMax,
): string | undefined => {
    const min = minMaxRange.min;
    const max = minMaxRange.max;
    if (min > max || value < min || value > max) return undefined;
    if (min === max) return interpolateHex(colorRange.start, colorRange.end, 1);
    return interpolateHex(
        colorRange.start,
        colorRange.end,
        (value - min) / (max - min),
    );
};

/** 条件格式 'auto' 范围用的 minMaxMap（useTableConfig.ts:680-745） */
export const buildMinMaxMap = ({
    itemsMap,
    rows,
    conditionalFormattings,
    columnProperties,
    visibleFieldIds,
}: {
    itemsMap: ItemsMap;
    rows: ResultRow[];
    conditionalFormattings: ConditionalFormattingConfig[] | undefined;
    columnProperties: Record<string, ColumnProperties>;
    visibleFieldIds: Set<string>;
}): ConditionalFormattingMinMaxMap | undefined => {
    const needing = new Set<string>();
    conditionalFormattings?.forEach((config) => {
        if (config?.target?.fieldId) needing.add(config.target.fieldId);
    });
    Object.entries(columnProperties).forEach(([fieldId, props]) => {
        if (props?.displayStyle === 'bar') needing.add(fieldId);
    });
    if (needing.size === 0) return undefined;
    if (rows.length === 0) return {};

    const map: ConditionalFormattingMinMaxMap = {};
    Object.entries(itemsMap).forEach(([fieldId, field]) => {
        if (!isNumericItem(field) || !needing.has(fieldId)) return;
        if (!visibleFieldIds.has(fieldId)) return;
        if (!(fieldId in rows[0]!)) return;
        const values = rows
            .map((row) => row[fieldId]?.value.raw)
            .filter((v) => v !== undefined && v !== null && v !== '')
            .map((v) => Number(v))
            .filter((v) => !Number.isNaN(v))
            .map((v) => convertFormattedValue(v, field))
            .filter((v): v is number => typeof v === 'number');
        if (values.length === 0) return;
        map[fieldId] = { min: Math.min(...values), max: Math.max(...values) };
    });
    return map;
};

const TABLE_CSS = `
.ldr-table{display:flex;flex-direction:column;min-width:100%;overflow:hidden;font-feature-settings:'tnum';font-family:Inter,sans-serif;color:#1c2127}
.ldr-table table{border-spacing:0;font-size:14px;background-color:#fff;width:100%;border-left:1px solid #dcdcdd;border-right:1px solid #dcdcdd;border-bottom:1px solid #dcdcdd}
.ldr-table th,.ldr-table td{padding:11px 11px 6px;text-align:left;vertical-align:top;max-width:300px;box-sizing:border-box}
.ldr-table th{color:#1c2127;font-weight:600;position:relative;border-top:1px solid #dcdcdd;box-shadow:inset 1px 0 0 0 rgba(17,20,24,.15)}
.ldr-table td{color:#1c2127;font-size:13px;padding:8.5px!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;height:${ROW_HEIGHT_PX}px;box-shadow:inset 1px 1px 0 0 rgba(17,20,24,.15)}
.ldr-table tbody td:not(:first-child){box-shadow:inset 1px 1px 0 0 rgba(17,20,24,.15)}
.ldr-table tbody tr.ldr-row-odd td{background-color:rgba(241,243,245,.3)}
.ldr-table .ldr-wrap{white-space:normal}
.ldr-table .ldr-preline{white-space:pre-line}
.ldr-table .ldr-th{display:flex;flex-direction:row;align-items:flex-start;justify-content:flex-start;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:13px}
.ldr-table .ldr-th-regular{font-weight:400;opacity:.7;white-space:nowrap}
.ldr-table .ldr-th-bold{font-weight:600;overflow:hidden;text-overflow:ellipsis}
.ldr-table .ldr-rownum{width:VAR_ROWNUM_WIDTH;min-width:VAR_ROWNUM_WIDTH;max-width:VAR_ROWNUM_WIDTH}
.ldr-table .ldr-footer{display:flex;flex-direction:row;flex-wrap:nowrap;justify-content:space-between;align-items:center;flex-shrink:0;margin-top:10px;gap:8px}
.ldr-table .ldr-count{font-size:12px;color:#868e96;line-height:1}
`;

/** "共 N 条"（zh）/ "Total N rows"（en）：fe/locales components_common_table.pagination.total_data_* */
export const resultsTotalText = (count: number, locale: string): string => {
    const formatted = count.toLocaleString('en-US');
    if (locale.toLowerCase().startsWith('zh')) {
        return `共 ${formatted} 条`;
    }
    return `Total ${formatted} rows`;
};

export const buildTableHtml = ({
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
    if (chartConfig.type !== 'table') {
        throw new ChartBuildError(
            'INVALID_CHART',
            `chartConfig.type 应为 table，实际为 ${String(chartConfig.type)}`,
        );
    }
    const config = asObject(chartConfig.config) as TableChart;
    const rows = results.rows as ResultRow[];
    if (rows.length === 0) {
        throw new ChartBuildError('EMPTY_RENDER', 'results.rows 为空');
    }
    const metricQueryRaw = results.metricQuery ?? chart.metricQuery;
    const metricQuery: MetricQueryLike = readMetricQuery(metricQueryRaw);
    const itemsMap: ItemsMap = buildItemsMap(results.fields, metricQueryRaw);

    const tableConfig = asObject(chart.tableConfig);
    const columnOrderConfig = Array.isArray(tableConfig.columnOrder)
        ? (tableConfig.columnOrder as string[])
        : [];
    const columnOrder =
        columnOrderConfig.length > 0
            ? columnOrderConfig
            : itemsInMetricQuery(metricQuery);
    const selectedItemIds = itemsInMetricQuery(metricQuery);
    const columns = selectedItemIds.filter((id) => columnOrder.includes(id));
    const columnProperties: Record<string, ColumnProperties> = asObject(
        config.columns,
    ) as Record<string, ColumnProperties>;

    const pivotColumns = Array.isArray(
        (chart.pivotConfig as Record<string, unknown> | undefined)?.columns,
    )
        ? ((chart.pivotConfig as { columns: string[] }).columns ?? [])
        : [];
    if (pivotColumns.length > 0) {
        degraded.push('pivotTable');
        warnings.push(
            '透视表（pivotConfig.columns）离线按普通表格渲染，不含小计 / 行分组 / 指标转置',
        );
    }
    if (config.showSubtotals || config.showRowGrouping) {
        degraded.push('subtotals');
    }
    if (config.showColumnCalculation) degraded.push('columnCalculation');
    if (config.metricsAsRows) degraded.push('metricsAsRows');
    if (config.enablePagination) degraded.push('pagination');
    if (Object.values(columnProperties).some((p) => p?.frozen)) {
        degraded.push('frozenColumns');
    }

    const showTableNames = config.showTableNames === undefined ? true : config.showTableNames;
    const hideRowNumbers = config.hideRowNumbers === undefined ? false : config.hideRowNumbers;
    const showResultsTotal = config.showResultsTotal ?? false;
    const cellAlignment: TableCellAlignment = config.cellAlignment ?? 'left';
    const conditionalFormattings = Array.isArray(config.conditionalFormattings)
        ? (config.conditionalFormattings as ConditionalFormattingConfig[])
        : undefined;

    // ---------- 列 ----------
    const visibleColumns = columns.filter((id) => {
        if (pivotColumns.includes(id)) return true;
        return columnProperties[id]?.visible !== false;
    });

    const getFieldLabel = (fieldId: string): string => {
        const item = itemsMap[fieldId];
        const labelOverride = columnProperties[fieldId]?.name;
        if (!item) {
            if (labelOverride) return labelOverride;
            const cell = rows[0]?.[fieldId];
            return fieldId && cell ? fieldId : 'Undefined';
        }
        if (isField(item)) {
            if (!labelOverride) {
                return showTableNames
                    ? `${item.tableLabel ?? ''} ${item.label}`.trim()
                    : item.label;
            }
            const prefix = `${item.tableLabel ?? ''} `;
            const withoutPrefix = labelOverride.startsWith(prefix)
                ? labelOverride.slice(prefix.length)
                : labelOverride;
            return showTableNames ? `${prefix}${withoutPrefix}` : labelOverride;
        }
        if (isCustomDimension(item)) return labelOverride ?? item.name;
        if (labelOverride) return labelOverride;
        return 'displayName' in item ? String(item.displayName ?? 'Undefined') : 'Undefined';
    };

    const headerParts = (fieldId: string): { regular?: string; bold: string } => {
        const item = itemsMap[fieldId];
        const labelOverride = columnProperties[fieldId]?.name;
        if (item && isField(item)) {
            const prefix = `${item.tableLabel ?? ''} `;
            const fieldHeaderLabel =
                labelOverride && labelOverride.startsWith(prefix)
                    ? labelOverride.slice(prefix.length)
                    : labelOverride;
            return {
                regular: showTableNames ? prefix : undefined,
                bold: fieldHeaderLabel ?? item.label,
            };
        }
        if (item && isCustomDimension(item) && !labelOverride) {
            return { bold: item.name };
        }
        return { bold: getFieldLabel(fieldId) };
    };

    // ---------- 条件格式 ----------
    const minMaxMap =
        buildMinMaxMap({
            itemsMap,
            rows,
            conditionalFormattings,
            columnProperties,
            visibleFieldIds: new Set(visibleColumns),
        }) ?? {};

    const getCellColors = (
        fieldId: string,
        cell: ResultRow[string] | undefined,
        rowFields: ConditionalFormattingRowFields,
    ): { background?: string; color?: string } => {
        if (!conditionalFormattings || conditionalFormattings.length === 0) {
            return {};
        }
        const field = itemsMap[fieldId];
        if (!field) return {};
        const value = cell?.value.raw;
        const cfConfig = getConditionalFormattingConfig({
            field,
            value,
            minMaxMap,
            conditionalFormattings,
            rowFields,
        });
        if (!cfConfig) return {};
        const color = getConditionalFormattingColor({
            field,
            value,
            config: cfConfig,
            minMaxMap,
            getColorFromRange,
        });
        if (!color) return {};
        const colorApplyTo = (cfConfig as { colorApplyTo?: string }).colorApplyTo ?? 'background';
        if (colorApplyTo === 'font') return { color };
        return {
            background: color,
            color: readableColor(color) === 'white' ? 'white' : undefined,
        };
    };

    const hasBarDisplay = Object.values(columnProperties).some(
        (p) => p?.displayStyle === 'bar',
    );
    if (hasBarDisplay) degraded.push('displayBar');

    // ---------- 行号列宽（TableProvider.tsx）----------
    const withTotals = config.showColumnCalculation ? 60 : 0;
    const rowNumberWidth = hideRowNumbers
        ? 0
        : Math.max(withTotals, `${rows.length}`.length * 10 + 20);

    // ---------- 渲染 ----------
    const th = (fieldId: string) => {
        const parts = headerParts(fieldId);
        const props = columnProperties[fieldId];
        const styles: string[] = [];
        if (typeof props?.width === 'number') {
            styles.push(
                `width:${props.width}px;min-width:${props.width}px;max-width:${props.width}px`,
            );
        }
        if (cellAlignment !== 'left') {
            styles.push(`text-align:${cellAlignment}!important`);
        }
        const style = styles.length > 0 ? ` style="${styles.join(';')}"` : '';
        const justify =
            cellAlignment === 'center'
                ? 'center'
                : cellAlignment === 'right'
                  ? 'flex-end'
                  : 'flex-start';
        return `<th class="ldr-th-col"${style}><div class="ldr-th" style="justify-content:${justify}">${
            parts.regular
                ? `<span class="ldr-th-regular">${escapeHtml(parts.regular)}</span>`
                : ''
        }<span class="ldr-th-bold">${escapeHtml(parts.bold)}</span></div></th>`;
    };

    const td = (fieldId: string, row: ResultRow, index: number, rowFields: ConditionalFormattingRowFields) => {
        const item = itemsMap[fieldId];
        const cell = row[fieldId];
        const text = cell ? cellDisplayValue(item, cell) : '-';
        const props = columnProperties[fieldId];
        const colors = getCellColors(fieldId, cell, rowFields);
        const isNumeric = isNumericItem(item);
        const style: string[] = [];
        // 前端：数值右对齐的默认值会被 cellAlignment（默认 left）覆盖
        const align = cellAlignment ?? (isNumeric ? 'right' : 'left');
        style.push(`text-align:${align}!important`);
        if (typeof props?.width === 'number') {
            style.push(
                `width:${props.width}px;min-width:${props.width}px;max-width:${props.width}px`,
            );
        }
        if (colors.background) style.push(`background-color:${colors.background}!important`);
        if (colors.color) style.push(`color:${colors.color}!important`);
        const classes: string[] = [];
        const isLargeText = text.length > SMALL_TEXT_LENGTH;
        if (isLargeText && context.minimal) {
            classes.push(text.includes('\n') ? 'ldr-preline' : 'ldr-wrap');
            style.push('min-width:300px');
        }
        const title = isLargeText || text.length > 20 ? ` title="${escapeAttr(text)}"` : '';
        return `<td${classes.length > 0 ? ` class="${classes.join(' ')}"` : ''} style="${style.join(';')}"${title}>${escapeHtml(text)}</td>`;
    };

    const headerRow = `<tr>${
        hideRowNumbers ? '' : '<th class="ldr-rownum ldr-th-col"></th>'
    }${visibleColumns.map(th).join('')}</tr>`;

    const bodyRows = rows
        .map((row, index) => {
            // 条件格式的 rowFields：本行所有字段（含隐藏列），key 用 getItemId 与字段 id 双写
            const rowFields: ConditionalFormattingRowFields = {};
            selectedItemIds.forEach((id) => {
                if (row[id] && itemsMap[id]) {
                    const entry = { field: itemsMap[id]!, value: row[id]?.value.raw };
                    rowFields[id] = entry;
                    const itemId = getItemId(itemsMap[id]!);
                    if (itemId) rowFields[itemId] = entry;
                }
            });
            const cells = visibleColumns
                .map((fieldId) => td(fieldId, row, index, rowFields))
                .join('');
            const rowNumber = hideRowNumbers
                ? ''
                : `<td class="ldr-rownum" style="text-align:left!important">${index + 1}</td>`;
            return `<tr${index % 2 === 1 ? ' class="ldr-row-odd"' : ''}>${rowNumber}${cells}</tr>`;
        })
        .join('\n');

    const total = results.totalResults ?? rows.length;
    const footer = showResultsTotal
        ? `<div class="ldr-footer"><span class="ldr-count">${resultsTotalText(total, context.locale)}</span></div>`
        : '';

    if (rows.length === 0) {
        throw new ChartBuildError('EMPTY_RENDER', 'results.rows 为空');
    }

    const css = TABLE_CSS.replaceAll(
        'VAR_ROWNUM_WIDTH',
        `${rowNumberWidth || 0}px`,
    ).trim();
    const html = [
        `<div class="ldr-table" style="width:${size.width}px;font-family:${escapeAttr(
            context.fontFamily || 'Inter, sans-serif',
        )}">`,
        `<style>${css}</style>`,
        `<table><thead>${headerRow}</thead><tbody>${bodyRows}</tbody></table>`,
        footer,
        '</div>',
    ].join('');

    // 高度估算：表头 ≈ 13px 字 + 2×6 padding + 边框；行高 34px；footer 10 + 12
    const headerHeight = 13 + 12 + 3;
    const height =
        headerHeight +
        rows.length * ROW_HEIGHT_PX +
        (showResultsTotal ? 10 + 12 : 0) +
        2;

    return { html, height: Math.max(size.height, height), degraded, warnings };
};
