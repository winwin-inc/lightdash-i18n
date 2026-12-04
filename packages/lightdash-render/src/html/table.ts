/**
 * table chartConfig → 原生 <table> HTML 片段。对应前端：
 *   - 列顺序 / 表头 / 列名覆盖：fe/hooks/tableVisualization/{useTableConfig,getDataAndColumns}.ts(x)
 *   - 单元格取值：fe/hooks/useColumns.tsx（DATE / TIMESTAMP 用后端 formatted，其余 formatItemValue）
 *   - 条件格式：fe/components/common/Table/ScrollableTable/TableBody.tsx +
 *     @lightdash/common utils/conditionalFormatting + fe/utils/colorUtils（插值 / readableColor）
 *   - 列合计（showColumnCalculation）：fe/hooks/useCalculateTotal.ts（只对指标字段求合计）+
 *     components/common/Table/ScrollableTable/TableFooter.tsx（表尾一行，行号列写 "Total"）
 *   - 样式常量：fe/components/common/Table/Table.styles.ts、constants.ts、TableProvider.tsx（行号列）
 * 透视表（pivotConfig.columns 非空且有指标）见 html/pivotTable.ts；分页只影响交互，离线渲染全部行。
 */
import {
    isField,
    isCustomDimension,
    isNumericItem,
    getItemId,
    getConditionalFormattingConfig,
    getConditionalFormattingColor,
    formatItemValue,
    type ItemsMap,
    type ResultRow,
    type TableChart,
    type ColumnProperties,
    type TableCellAlignment,
    type ConditionalFormattingConfig,
    type ConditionalFormattingRowFields,
    isMetric,
    isDimension,
    isTableCalculation,
} from '../common';
import {
    buildItemsMap,
    readMetricQuery,
    itemsInMetricQuery,
    cellDisplayValue,
    type MetricQueryLike,
} from '../option/format';
import { readableColor } from '../utils/color';
import { escapeAttr, escapeHtml } from '../utils/html';
import { ChartBuildError } from '../option/series';
import { buildPivotTableHtml, computePivotTableData } from './pivotTable';
import { getColorFromRange, buildMinMaxMap } from './conditionalFormat';
import type { ChartDefinition, Results, Context, Size } from '../contract';
import {
    ROW_HEIGHT_PX,
    resultsTotalText,
    TABLE_CSS,
    type HtmlBuildResult,
} from './tableShared';

export { ROW_HEIGHT_PX, resultsTotalText, TABLE_CSS, type HtmlBuildResult };
export const SMALL_TEXT_LENGTH = 35;

/** fe/components/common/Table/TableProvider.tsx `rowColumn.footer` */
export const TABLE_TOTAL_LABEL = 'Total';

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

export { getColorFromRange, buildMinMaxMap } from './conditionalFormat';

export const getFieldLabelFor =
    (
        itemsMap: ItemsMap,
        columnProperties: Record<string, ColumnProperties>,
        showTableNames: boolean,
        rows: ResultRow[],
    ) =>
    (fieldId: string): string => {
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
        return 'displayName' in item
            ? String(item.displayName ?? 'Undefined')
            : 'Undefined';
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
        throw new ChartBuildError('NO_DATA', '结果为空：results.rows 为 0 行');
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

    const showTableNames = config.showTableNames === undefined ? true : config.showTableNames;
    const hideRowNumbers = config.hideRowNumbers === undefined ? false : config.hideRowNumbers;
    const showResultsTotal = config.showResultsTotal ?? false;
    const cellAlignment: TableCellAlignment = config.cellAlignment ?? 'left';
    const conditionalFormattings = Array.isArray(config.conditionalFormattings)
        ? (config.conditionalFormattings as ConditionalFormattingConfig[])
        : undefined;
    const metricsAsRows = config.metricsAsRows ?? false;
    const getFieldLabel = getFieldLabelFor(itemsMap, columnProperties, showTableNames, rows);

    // 透视维度（fe/hooks/usePivotDimensions.ts）：pivotConfig.columns 里仍在 metricQuery.dimensions 中的
    const pivotConfigRaw = chart.pivotConfig as Record<string, unknown> | undefined;
    const pivotColumns = Array.isArray(pivotConfigRaw?.columns)
        ? (pivotConfigRaw!.columns as unknown[]).filter(
              (c): c is string => typeof c === 'string',
          )
        : [];
    const pivotDimensions = pivotColumns.filter((key) =>
        metricQuery.dimensions.includes(key),
    );
    const columnsLimitRaw = pivotConfigRaw?.columnsLimit;
    const columnsLimit =
        typeof columnsLimitRaw === 'number' &&
        Number.isInteger(columnsLimitRaw) &&
        columnsLimitRaw > 0
            ? columnsLimitRaw
            : undefined;

    const isColumnVisible = (fieldId: string): boolean => {
        // 透视「列」维度必须可见（它们定义表头分组）；其余看列配置
        if (pivotDimensions.includes(fieldId)) return true;
        return columnProperties[fieldId]?.visible !== false;
    };

    // 小计要后端单独的 subtotal 查询（useCalculateSubtotals）；前端只在非 metricsAsRows 且 ≥ 2 个行维度时可用
    const unpivotedDimensionCount = metricQuery.dimensions.length - pivotDimensions.length;
    if (
        (config.showSubtotals || config.showRowGrouping) &&
        !metricsAsRows &&
        (pivotDimensions.length > 0 ? unpivotedDimensionCount > 1 : metricQuery.dimensions.length > 1)
    ) {
        degraded.push('subtotals');
    }

    // ---------- 透视表（useTableConfig `isPivotTableEnabled`：有指标、有行、有透视维度）----------
    if (metricQuery.metrics.length > 0 && pivotDimensions.length > 0) {
        const hiddenMetricFieldIds = selectedItemIds.filter((fieldId) => {
            const field = itemsMap[fieldId];
            return (
                !isColumnVisible(fieldId) &&
                !!field &&
                ((isField(field) && isMetric(field)) || isTableCalculation(field))
            );
        });
        const hiddenDimensionFieldIds = selectedItemIds.filter((fieldId) => {
            const field = itemsMap[fieldId];
            if (!field || isColumnVisible(fieldId)) return false;
            if (pivotDimensions.includes(fieldId)) return false;
            return isDimension(field) || isCustomDimension(field);
        });
        const pivotData = computePivotTableData({
            pivotDimensions,
            metricsAsRows,
            columnOrder: columnOrderConfig,
            hiddenMetricFieldIds,
            hiddenDimensionFieldIds,
            columnTotals: config.showColumnCalculation ?? false,
            rowTotals: config.showRowCalculation ?? false,
            metricQuery,
            rows,
            itemsMap,
            getFieldLabel,
            columnsLimit,
        });
        // minMaxMap（useTableConfig）：按字段 id 在原始结果行上取最小 / 最大，只算可见字段
        const pivotMinMaxMap =
            buildMinMaxMap({
                itemsMap,
                rows,
                conditionalFormattings,
                columnProperties,
                visibleFieldIds: new Set(selectedItemIds.filter((id) => isColumnVisible(id))),
            }) ?? undefined;
        const pivotHtml = buildPivotTableHtml({
            data: pivotData,
            itemsMap,
            getFieldLabel,
            context,
            size,
            hideRowNumbers,
            cellAlignment,
            pivotRowDimensionAlignment: config.pivotRowDimensionAlignment ?? 'left',
            showResultsTotal,
            columnProperties,
            conditionalFormattings,
            minMaxMap: pivotMinMaxMap,
        });
        // 条形图列（displayStyle=bar）在透视表里未实现
        if (Object.values(columnProperties).some((p) => p?.displayStyle === 'bar')) {
            degraded.push('displayBar');
        }
        pivotHtml.degraded.unshift(...degraded);
        return pivotHtml;
    }

    // 非透视表：分页 / 冻结列只影响交互，metricsAsRows 没有透视维度时不生效（useTableConfig），都不算降级

    // ---------- 列 ----------
    const visibleColumns = columns.filter((id) => isColumnVisible(id));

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

    // ---------- 列合计（showColumnCalculation → TableFooter）----------
    // 前端的合计来自后端 calculate-total（全量行）；离线只能对拿到的 rows 求和，行数被截断时提示
    const totalsRow = config.showColumnCalculation
        ? (() => {
              if (
                  typeof results.totalResults === 'number' &&
                  results.totalResults > rows.length
              ) {
                  warnings.push(
                      `列合计只累加了返回的 ${rows.length} 行（共 ${results.totalResults} 行），与前端的全量合计可能不同`,
                  );
              }
              // useCalculateTotal `getCalculationColumnFields`：只对指标字段求合计
              const totals: Record<string, number> = {};
              visibleColumns.forEach((fieldId) => {
                  const field = itemsMap[fieldId];
                  if (!field || !isField(field) || !isMetric(field)) return;
                  let sum = 0;
                  rows.forEach((row) => {
                      const raw = row[fieldId]?.value.raw;
                      if (raw === null || raw === undefined || raw === '') return;
                      const num = Number(raw);
                      if (Number.isFinite(num)) sum += num;
                  });
                  totals[fieldId] = sum;
              });
              // FooterCell：数值项右对齐、其余左对齐；合计为 0 时前端不显示（`totals[itemId] ? … : null`）
              const cells = visibleColumns
                  .map((fieldId) => {
                      const field = itemsMap[fieldId];
                      const numeric = isNumericItem(field);
                      const props = columnProperties[fieldId];
                      const style = [
                          `text-align:${cellAlignment ?? (numeric ? 'right' : 'left')}!important`,
                          typeof props?.width === 'number'
                              ? `width:${props.width}px;min-width:${props.width}px;max-width:${props.width}px`
                              : '',
                      ]
                          .filter(Boolean)
                          .join(';');
                      const text =
                          totals[fieldId] && field
                              ? formatItemValue(field, totals[fieldId])
                              : '';
                      return `<th class="ldr-footer-cell${text ? '' : ' ldr-footer-spacer'}" style="${style}">${escapeHtml(text)}</th>`;
                  })
                  .join('');
              return `<tfoot><tr>${
                  hideRowNumbers
                      ? ''
                      : `<th class="ldr-footer-cell" style="text-align:left!important">${TABLE_TOTAL_LABEL}</th>`
              }${cells}</tr></tfoot>`;
          })()
        : '';

    const total = results.totalResults ?? rows.length;
    const footer = showResultsTotal
        ? `<div class="ldr-footer"><span class="ldr-count">${resultsTotalText(total, context.locale)}</span></div>`
        : '';

    const css = TABLE_CSS.replaceAll(
        'VAR_ROWNUM_WIDTH',
        `${rowNumberWidth || 0}px`,
    ).trim();
    const html = [
        `<div class="ldr-table" style="width:${size.width}px;font-family:${escapeAttr(
            context.fontFamily || 'Inter, sans-serif',
        )}">`,
        `<style>${css}</style>`,
        `<table><thead>${headerRow}</thead><tbody>${bodyRows}</tbody>${totalsRow}</table>`,
        footer,
        '</div>',
    ].join('');

    // 高度估算：表头 ≈ 13px 字 + 2×6 padding + 边框；行高 34px；footer 10 + 12
    const headerHeight = 13 + 12 + 3;
    const height =
        headerHeight +
        rows.length * ROW_HEIGHT_PX +
        (totalsRow ? ROW_HEIGHT_PX : 0) +
        (showResultsTotal ? 10 + 12 : 0) +
        2;

    return { html, height: Math.max(size.height, height), degraded, warnings };
};
