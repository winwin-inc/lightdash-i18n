/**
 * 透视表（pivotConfig.columns 非空）→ 原生 <table> HTML 片段。
 *
 * 透视计算直接用 `@lightdash/common` 的 `pivotQueryResults`——前端 SimpleTable 在 worker 里调用的就是它
 * （fe/hooks/tableVisualization/useTableConfig.ts:543-604），所以行 / 列 / 合计 / metricsAsRows 的口径与前端一致：
 *   - 行 = 查询维度里没被透视到「列」的维度（indexDimensions，按表格列序排序），值相同（按字符串）的行合并；
 *   - 列 = pivotConfig.columns 的取值组合（按首次出现顺序），每个组合下再按指标展开（metricsAsRows 时指标放到行上）；
 *   - 值 = 同一 (行, 列, 指标) 的最后一行（不是求和）；
 *   - 列总数超过上限（pivotConfig.columnsLimit，默认 150 = 服务端 LIGHTDASH_PIVOT_TABLE_MAX_COLUMN_LIMIT）直接报错。
 * HTML 布局对照前端 fe/components/common/PivotTable/index.tsx（HTML 版透视表）：
 *   - 表头 = headerValues 的行数（单指标单透视维度时两行：透视值 / 指标名），左上角 titleFields 块给出行维度名与
 *     列维度名（列维度名右对齐），多级表头按 colSpan 合并；
 *   - 行总计（showRowCalculation）/ 列总计（showColumnCalculation）用「总计」标签，加粗右对齐；
 *   - 单元格取值同 fe/hooks/useColumns.tsx `getFormattedValueCell`（DATE / TIMESTAMP 用后端 formatted，其余 formatItemValue）。
 *   - 条件格式：fe/components/common/PivotTableVTable/pivotFormatMap.ts——按「底层字段 + 行维度值 + 该列的表头维度值」
 *     求值（compareTarget 规则能匹配到行 / 列维度），复用 @lightdash/common 的规则匹配；
 * 不做：条形图列、showSubtotals（需要后端小计查询）。
 */
import {
    formatItemValue,
    pivotQueryResults,
    getItemId,
    getConditionalFormattingConfig,
    getConditionalFormattingColor,
    type ItemsMap,
    type Item,
    type ColumnProperties,
    type TableCellAlignment,
    type PivotData,
    type PivotConfig,
    type ResultValue,
    type ResultRow,
    type ConditionalFormattingConfig,
    type ConditionalFormattingMinMaxMap,
    type ConditionalFormattingRowFields,
} from '../common';
import { cellDisplayValue, type MetricQueryLike } from '../option/format';
import { ChartBuildError } from '../option/series';
import { escapeAttr, escapeHtml } from '../utils/html';
import { readableColor } from '../utils/color';
import { getColorFromRange } from './conditionalFormat';
import { resultsTotalText, ROW_HEIGHT_PX, TABLE_CSS, type HtmlBuildResult } from './tableShared';
import type { Context, Size } from '../contract';

/** 服务端默认 LIGHTDASH_PIVOT_TABLE_MAX_COLUMN_LIMIT（packages/backend/src/config/parseConfig.ts:2196-2200） */
export const DEFAULT_PIVOT_MAX_COLUMNS = 150;

/** fe/locales components_common_pivot_table.total */
export const pivotTotalLabel = (locale: string): string =>
    locale.toLowerCase().startsWith('zh') ? '总计' : 'Total';

type FieldValue = PivotData['headerValues'][number][number];
type TitleField = PivotData['titleFields'][number][number];

export type PivotTableInput = {
    data: PivotData;
    itemsMap: ItemsMap;
    getFieldLabel: (fieldId: string) => string;
    context: Required<Context>;
    size: Size;
    hideRowNumbers: boolean;
    cellAlignment: TableCellAlignment;
    pivotRowDimensionAlignment: TableCellAlignment;
    showResultsTotal: boolean;
    columnProperties: Record<string, ColumnProperties>;
    conditionalFormattings: ConditionalFormattingConfig[] | undefined;
    minMaxMap: ConditionalFormattingMinMaxMap | undefined;
};

export type CellFormatValue = { backgroundColor?: string; fontColor?: string };

type PivotColumnInfo = PivotData['retrofitData']['pivotColumnInfo'][number];

/** retrofit 列 → headerValues 里的数据列下标（indexValue / label / rowTotal 列不是数据列） */
const getHeaderColIndexForPivotColumn = (
    data: PivotData,
    columnFieldId: string,
): number | undefined => {
    const { pivotColumnInfo } = data.retrofitData;
    const colIndex = pivotColumnInfo.findIndex((c) => c.fieldId === columnFieldId);
    if (colIndex < 0) return undefined;
    const isData = (c: PivotColumnInfo): boolean =>
        c.columnType !== 'indexValue' && c.columnType !== 'label' && c.columnType !== 'rowTotal';
    if (!isData(pivotColumnInfo[colIndex]!)) return undefined;
    let dataSeen = 0;
    for (let i = 0; i <= colIndex; i += 1) {
        if (isData(pivotColumnInfo[i]!)) {
            if (i === colIndex) return dataSeen;
            dataSeen += 1;
        }
    }
    return undefined;
};

/** 一个透视单元格的 rowFields：行维度值 + 该列的表头维度值（`getRowFieldsForPivotCell`） */
export const getRowFieldsForPivotCell = (
    row: ResultRow,
    data: PivotData,
    getField: (fieldId: string) => Item | undefined,
    columnFieldId: string,
): ConditionalFormattingRowFields => {
    const rowFields: ConditionalFormattingRowFields = {};
    data.retrofitData.pivotColumnInfo.forEach((col) => {
        if (col.columnType !== 'indexValue') return;
        const item = getField(col.underlyingId || col.baseId || col.fieldId);
        if (!item) return;
        rowFields[getItemId(item)] = { field: item, value: row[col.fieldId]?.value.raw };
    });
    const headerColIndex = getHeaderColIndexForPivotColumn(data, columnFieldId);
    if (headerColIndex === undefined) return rowFields;
    for (const headerRow of data.headerValues ?? []) {
        const headerCell = headerRow[headerColIndex];
        if (!headerCell || headerCell.type !== 'value') continue;
        const item = getField(headerCell.fieldId);
        if (!item) continue;
        rowFields[getItemId(item)] = { field: item, value: headerCell.value?.raw };
    }
    return rowFields;
};

/** `computePivotFormatMap`：整表条件格式，key = `${rowIndex}-${columnFieldId}` */
export const computePivotFormatMap = ({
    data,
    conditionalFormattings,
    minMaxMap,
    getField,
}: {
    data: PivotData;
    conditionalFormattings: ConditionalFormattingConfig[] | undefined;
    minMaxMap: ConditionalFormattingMinMaxMap | undefined;
    getField: (fieldId: string) => Item | undefined;
}): Map<string, CellFormatValue> => {
    const result = new Map<string, CellFormatValue>();
    if (!conditionalFormattings || conditionalFormattings.length === 0) return result;
    data.retrofitData.allCombinedData.forEach((row, rowIndex) => {
        data.retrofitData.pivotColumnInfo.forEach((col) => {
            const field = getField(col.underlyingId || col.baseId || col.fieldId);
            const rawValue = row[col.fieldId]?.value?.raw;
            const rowFields = getRowFieldsForPivotCell(row, data, getField, col.fieldId);
            const config = getConditionalFormattingConfig({
                field,
                value: rawValue,
                minMaxMap,
                conditionalFormattings,
                rowFields,
            });
            const color = getConditionalFormattingColor({
                field,
                value: rawValue,
                minMaxMap,
                config,
                getColorFromRange,
            });
            if (!color) return;
            const colorApplyTo = config?.colorApplyTo ?? 'background';
            const value: CellFormatValue =
                colorApplyTo === 'font'
                    ? { fontColor: color }
                    : {
                          backgroundColor: color,
                          fontColor: readableColor(color) === 'white' ? 'white' : undefined,
                      };
            result.set(`${rowIndex}-${col.fieldId}`, value);
        });
    });
    return result;
};

const alignOf = (alignment: TableCellAlignment): string =>
    alignment === 'center' ? 'center' : alignment === 'right' ? 'flex-end' : 'flex-start';

/** 表头值（VTable `getHeaderDisplay`）：优先 formatted，没有就 String(raw) */
const headerDisplay = (cell: FieldValue, getFieldLabel: (id: string) => string): string => {
    if (cell.type === 'label') return getFieldLabel(cell.fieldId) || cell.fieldId;
    const value = cell.value as ResultValue | undefined;
    return value?.formatted ?? (value?.raw != null ? String(value.raw) : '');
};

const widthStyle = (props: ColumnProperties | undefined): string =>
    typeof props?.width === 'number'
        ? `width:${props.width}px;min-width:${props.width}px;max-width:${props.width}px;`
        : '';

/** 数据列对应的底层字段：headerValues 最后一行是指标（metricsAsRows 时是列维度值，指标看行上的 label） */
const columnMetricId = (data: PivotData, colIndex: number): string | undefined => {
    if (data.pivotConfig.metricsAsRows) return undefined;
    const last = data.headerValues[data.headerValues.length - 1]?.[colIndex];
    return last?.type === 'label' ? last.fieldId : undefined;
};

export const buildPivotTableHtml = ({
    data,
    itemsMap,
    getFieldLabel,
    context,
    size,
    hideRowNumbers,
    cellAlignment,
    pivotRowDimensionAlignment,
    showResultsTotal,
    columnProperties,
    conditionalFormattings,
    minMaxMap,
}: PivotTableInput): HtmlBuildResult => {
    const warnings: string[] = [];
    const degraded: string[] = [];
    const totalText = pivotTotalLabel(context.locale);

    const headerRows = data.headerValues;
    if (headerRows.length === 0 || headerRows[0] === undefined) {
        throw new ChartBuildError('EMPTY_RENDER', '透视结果没有表头列');
    }
    const headerRowCount = headerRows.length;
    const dataColumnCount = headerRows[0].length;
    const indexValueTypes = data.indexValueTypes;
    const hasIndex = indexValueTypes.length > 0;
    // 全部维度都透视到列上时没有行维度列（前端留一个空白占位列）
    const allDimensionsPivoted = !hasIndex && data.titleFields[0]?.length === 1;
    const hasRowTotals = !!data.pivotConfig.rowTotals && !!data.rowTotals;
    const hasColumnTotals = !!data.pivotConfig.columnTotals && !!data.columnTotals;
    const indexRows = data.indexValues.length ? data.indexValues : [[]];

    const th = (
        text: string,
        {
            bold = false,
            align = 'left',
            colSpan = 1,
            width = '',
            extraClass = '',
        }: { bold?: boolean; align?: string; colSpan?: number; width?: string; extraClass?: string } = {},
    ): string => {
        const style = [width, `text-align:${align}!important`].filter(Boolean).join(';');
        const span = bold
            ? `<span class="ldr-th-bold">${escapeHtml(text)}</span>`
            : `<span class="ldr-th-regular">${escapeHtml(text)}</span>`;
        return `<th class="ldr-th-col${extraClass ? ` ${extraClass}` : ''}"${colSpan > 1 ? ` colspan="${colSpan}"` : ''}${style ? ` style="${style}"` : ''}><div class="ldr-th" style="justify-content:${alignOf(align as TableCellAlignment)}">${span}</div></th>`;
    };

    // ---------- 表头 ----------
    const rowNumberHeader = (rowIndex: number): string => {
        if (hideRowNumbers) return '';
        return rowIndex < headerRowCount - 1
            ? '<th class="ldr-th-col ldr-rownum"></th>'
            : th('#', { bold: true, width: 'width:48px;min-width:48px;max-width:48px;', extraClass: 'ldr-rownum' });
    };

    const headerHtml = headerRows
        .map((headerRow, rowIndex) => {
            const titleCells = (data.titleFields[rowIndex] ?? []).map((titleField: TitleField) => {
                if (!titleField?.fieldId) return th('');
                const isHeaderTitle = titleField.direction === 'header';
                return th(getFieldLabel(titleField.fieldId), { bold: true, align: isHeaderTitle ? 'right' : 'left' });
            });
            const spacer = allDimensionsPivoted && titleCells.length === 0 ? th('') : '';
            const headerCells = headerRow
                .map((headerValue, colIndex) => {
                    const isLabel = headerValue.type === 'label';
                    if (!isLabel && !(headerValue.colSpan > 0)) return '';
                    const metricId = columnMetricId(data, colIndex);
                    const width =
                        rowIndex === headerRowCount - 1 && metricId
                            ? widthStyle(columnProperties[metricId])
                            : '';
                    return th(headerDisplay(headerValue, getFieldLabel), {
                        bold: isLabel,
                        align: cellAlignment,
                        colSpan: isLabel ? 1 : headerValue.colSpan,
                        width,
                    });
                })
                .join('');
            const totalCells = hasRowTotals
                ? (data.rowTotalFields?.[rowIndex] ?? [])
                      .map((totalField) =>
                          totalField
                              ? th(
                                    totalField.fieldId
                                        ? `${totalText} ${getFieldLabel(totalField.fieldId)}`
                                        : totalText,
                                    { bold: true, align: cellAlignment },
                                )
                              : th(''),
                      )
                      .join('')
                : '';
            return `<tr>${rowNumberHeader(rowIndex)}${titleCells.join('')}${spacer}${headerCells}${totalCells}</tr>`;
        })
        .join('');

    // ---------- 数据行 ----------
    const getField = (fieldId: string): Item | undefined => itemsMap[fieldId];
    const formatMap = computePivotFormatMap({ data, conditionalFormattings, minMaxMap, getField });
    const td = (
        text: string,
        {
            align,
            width,
            bold = false,
            format,
        }: { align: string; width?: string; bold?: boolean; format?: CellFormatValue },
    ): string => {
        const style = [
            `text-align:${align}!important`,
            width ?? '',
            bold ? 'font-weight:600' : '',
            format?.backgroundColor ? `background-color:${format.backgroundColor}!important` : '',
            format?.fontColor ? `color:${format.fontColor}!important` : '',
        ]
            .filter(Boolean)
            .join(';');
        return `<td style="${style}">${escapeHtml(text)}</td>`;
    };

    const labelMetricIdOfRow = (indexRow: FieldValue[]): string | undefined => {
        if (!data.pivotConfig.metricsAsRows) return undefined;
        const label = [...indexRow].reverse().find((cell) => cell.type === 'label');
        return label?.type === 'label' ? label.fieldId : undefined;
    };

    // retrofit 行与 indexRows 一一对应；列的 fieldId 与 indexValues / dataValues / rowTotals 的顺序一致
    const combinedColumns = data.retrofitData.pivotColumnInfo;
    const formatAt = (rowIndex: number, position: number): CellFormatValue | undefined => {
        const col = combinedColumns[position];
        return col ? formatMap.get(`${rowIndex}-${col.fieldId}`) : undefined;
    };
    let position = 0;
    const nextFormat = (rowIndex: number): CellFormatValue | undefined => {
        const value = formatAt(rowIndex, position);
        position += 1;
        return value;
    };

    const bodyRows = indexRows
        .map((indexRow, rowIndex) => {
            const odd = rowIndex % 2 === 1;
            position = 0;
            const rowNumber = hideRowNumbers
                ? ''
                : `<td class="ldr-rownum" style="text-align:left!important">${rowIndex + 1}</td>`;
            const indexCells = indexRow
                .map((cell) => {
                    const format = nextFormat(rowIndex);
                    if (cell.type === 'label') {
                        return td(getFieldLabel(cell.fieldId), {
                            align: pivotRowDimensionAlignment,
                            bold: true,
                            format,
                        });
                    }
                    const item: Item | undefined = itemsMap[cell.fieldId];
                    const width = widthStyle(columnProperties[cell.fieldId]);
                    return td(
                        cell.value ? cellDisplayValue(item, { value: cell.value as ResultValue }) : '',
                        { align: pivotRowDimensionAlignment, width, format },
                    );
                })
                .join('');
            const labelMetricId = labelMetricIdOfRow(indexRow);
            const dataCells = (data.dataValues[rowIndex] ?? [])
                .slice(0, dataColumnCount)
                .map((value, colIndex) => {
                    const metricId = labelMetricId ?? columnMetricId(data, colIndex);
                    const item: Item | undefined = metricId ? itemsMap[metricId] : undefined;
                    const width = widthStyle(metricId ? columnProperties[metricId] : undefined);
                    const format = nextFormat(rowIndex);
                    if (!value) return td('', { align: cellAlignment, width, format });
                    return td(cellDisplayValue(item, { value }), { align: cellAlignment, width, format });
                })
                .join('');
            const totalCells = hasRowTotals
                ? (data.rowTotals?.[rowIndex] ?? [])
                      .map((total, totalIndex) => {
                          const totalField = data.rowTotalFields?.[data.rowTotalFields.length - 1]?.[totalIndex];
                          const fieldId = labelMetricId ?? totalField?.fieldId;
                          const item = fieldId ? itemsMap[fieldId] : undefined;
                          const text =
                              total === null || total === undefined
                                  ? ''
                                  : item
                                    ? formatItemValue(item, total)
                                    : String(total);
                          const format = nextFormat(rowIndex);
                          return td(text, { align: 'right', bold: true, format });
                      })
                      .join('')
                : '';
            return `<tr${odd ? ' class="ldr-row-odd"' : ''}>${rowNumber}${indexCells}${dataCells}${totalCells}</tr>`;
        })
        .join('\n');

    // ---------- 列总计（表尾） ----------
    const totalsHtml = hasColumnTotals
        ? `<tfoot>${(data.columnTotals ?? [])
              .map((totalRow, totalRowIndex) => {
                  const labelCells = (data.columnTotalFields?.[totalRowIndex] ?? [])
                      .map((totalField) =>
                          totalField
                              ? th(
                                    totalField.fieldId
                                        ? `${totalText} ${getFieldLabel(totalField.fieldId)}`
                                        : totalText,
                                    { bold: true, align: 'right' },
                                )
                              : td('', { align: 'right' }),
                      )
                      .join('');
                  const valueCells = (totalRow ?? [])
                      .slice(0, dataColumnCount)
                      .map((total, colIndex) => {
                          const metricId = columnMetricId(data, colIndex);
                          const item = metricId ? itemsMap[metricId] : undefined;
                          const text =
                              total === null || total === undefined
                                  ? ''
                                  : item
                                    ? formatItemValue(item, total)
                                    : String(total);
                          return td(text, { align: 'right', bold: true });
                      })
                      .join('');
                  const emptyTotalCells = hasRowTotals
                      ? (data.rowTotalFields?.[0] ?? []).map(() => td('', { align: 'right' })).join('')
                      : '';
                  const rowNumber = hideRowNumbers ? '' : '<td class="ldr-rownum"></td>';
                  return `<tr class="ldr-totals">${rowNumber}${labelCells}${valueCells}${emptyTotalCells}</tr>`;
              })
              .join('')}</tfoot>`
        : '';

    const footer = showResultsTotal
        ? `<div class="ldr-footer"><span class="ldr-count">${resultsTotalText(data.rowsCount, context.locale)}</span></div>`
        : '';

    const rowNumberWidth = hideRowNumbers ? 0 : 48;
    const css = `${TABLE_CSS.replaceAll('VAR_ROWNUM_WIDTH', `${rowNumberWidth}px`)}
.ldr-table tfoot td,.ldr-table tfoot th{border-top:1px solid #dcdcdd;box-shadow:inset 1px 1px 0 0 rgba(17,20,24,.15);background-color:#fff}
`.trim();
    const html = [
        `<div class="ldr-table" style="width:${size.width}px;font-family:${escapeAttr(
            context.fontFamily || 'Inter, sans-serif',
        )}">`,
        `<style>${css}</style>`,
        `<table><thead>${headerHtml}</thead><tbody>${bodyRows}</tbody>${totalsHtml}</table>`,
        footer,
        '</div>',
    ].join('');

    // 高度估算：表头每行 ≈ 30px（13px 字 + 上下 padding），数据行 34px，总计行 34px，footer 22px
    const headerHeight = headerRowCount * (13 + 12 + 5);
    const totalsRows = hasColumnTotals ? data.columnTotals?.length ?? 0 : 0;
    const height =
        headerHeight +
        (indexRows.length + totalsRows) * ROW_HEIGHT_PX +
        (showResultsTotal ? 10 + 12 : 0) +
        2;

    return { html, height: Math.max(size.height, height), degraded, warnings };
};

/** 组装前端 `pivotConfig`（useTableConfig.ts:496-534）并调用 common 的 `pivotQueryResults` */
export const computePivotTableData = ({
    pivotDimensions,
    metricsAsRows,
    columnOrder,
    hiddenMetricFieldIds,
    hiddenDimensionFieldIds,
    columnTotals,
    rowTotals,
    metricQuery,
    rows,
    itemsMap,
    getFieldLabel,
    columnsLimit,
}: {
    pivotDimensions: string[];
    metricsAsRows: boolean;
    columnOrder: string[];
    hiddenMetricFieldIds: string[];
    hiddenDimensionFieldIds: string[];
    columnTotals: boolean;
    rowTotals: boolean;
    metricQuery: MetricQueryLike;
    rows: ResultRow[];
    itemsMap: ItemsMap;
    getFieldLabel: (fieldId: string) => string;
    columnsLimit: number | undefined;
}): PivotData => {
    const pivotConfig: PivotConfig = {
        pivotDimensions,
        metricsAsRows,
        columnOrder,
        hiddenMetricFieldIds,
        hiddenDimensionFieldIds,
        columnTotals,
        rowTotals,
    };
    try {
        return pivotQueryResults({
            pivotConfig,
            metricQuery: {
                dimensions: metricQuery.dimensions,
                metrics: metricQuery.metrics,
                tableCalculations: metricQuery.tableCalculations as never,
                additionalMetrics: [],
                customDimensions: [],
            },
            rows,
            options: { maxColumns: columnsLimit ?? DEFAULT_PIVOT_MAX_COLUMNS },
            getField: (fieldId: string) => itemsMap[fieldId],
            getFieldLabel,
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // 前端把 worker 抛出的错误原样展示（SimpleTable：SuboptimalState description）；离线归为图表级错误
        throw new ChartBuildError(
            'INVALID_CHART',
            `透视表计算失败：${message}`,
        );
    }
};
