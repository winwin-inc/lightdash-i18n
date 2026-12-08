/**
 * 普通表 / 透视表共用的常量与样式（单独成模块，避免 table.ts ↔ pivotTable.ts 循环依赖）。
 * 样式常量来源：fe/components/common/Table/Table.styles.ts、constants.ts、TableProvider.tsx。
 */

export const SMALL_TEXT_LENGTH = 35;
export const ROW_HEIGHT_PX = 34;

export type HtmlBuildResult = {
    html: string;
    /** 实际内容高度（估算），不小于请求高度 */
    height: number;
    degraded: string[];
    warnings: string[];
};

/** "共 N 条"（zh）/ "Total N rows"（en）：fe/locales components_common_table.pagination.total_data_* */
export const resultsTotalText = (count: number, locale: string): string => {
    const formatted = count.toLocaleString('en-US');
    if (locale.toLowerCase().startsWith('zh')) {
        return `共 ${formatted} 条`;
    }
    return `Total ${formatted} rows`;
};

export const TABLE_CSS = `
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
.ldr-table tfoot th.ldr-footer-cell{color:#1c2127;font-size:13px;font-weight:400;background-color:#fff;padding:8.5px!important;height:${ROW_HEIGHT_PX}px;box-shadow:inset 1px 1px 0 0 rgba(17,20,24,.15)}
.ldr-table tfoot th.ldr-footer-cell.ldr-footer-spacer{box-shadow:none}
`;
