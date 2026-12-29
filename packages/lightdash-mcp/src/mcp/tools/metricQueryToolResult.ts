import type { ApiExecuteAsyncMetricQueryResults } from '@lightdash/common';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { metricQueryResultToCsvColumns, rowsToCsv } from '../../lib/csvUtils';
import {
    rowsToScalarFlat,
    type MetricQueryValueFormat,
} from '../../lib/toolOutput';

/** 截断提示文案：truncated=true 时追加在 content 末尾，提醒调用方不要直接对返回行求和 */
function buildTruncationNote(params: {
    requestedLimit: number | null;
    appliedLimit: number;
    rowCount: number;
}): string {
    const requestPart =
        params.requestedLimit === null
            ? '未指定 limit'
            : `请求 ${params.requestedLimit} 行`;
    return `⚠️ 结果可能不完整：已达到单次查询行数上限（${requestPart}，实际生效上限 ${params.appliedLimit} 行，返回 ${params.rowCount} 行）。对返回行直接求和或计数会低估；请改为服务端按目标维度聚合，或按互斥条件（如指标区间）分段查询后合并。`;
}

export function buildMetricQueryToolResult(params: {
    queryUuid: string;
    rows: unknown[];
    columns: unknown;
    executeResult: ApiExecuteAsyncMetricQueryResults;
    requestedLimit: number | null;
    appliedLimit: number;
    full: boolean;
    valueFormat?: MetricQueryValueFormat;
    extraStructured?: Record<string, unknown>;
}): CallToolResult {
    const {
        queryUuid,
        rows,
        columns,
        executeResult,
        requestedLimit,
        appliedLimit,
        full,
        valueFormat = 'raw',
        extraStructured,
    } = params;
    const rowsUnknown = rows as unknown[];
    const { columnIds, headerLabels } = metricQueryResultToCsvColumns({
        columns,
        fields: executeResult.fields,
        rows: rowsUnknown,
    });
    const flatRows = rowsToScalarFlat(rowsUnknown, valueFormat);
    const csv =
        columnIds.length > 0
            ? rowsToCsv({
                  columnIds,
                  headerLabels,
                  rows: flatRows,
              })
            : '';
    // 行数上限相关字段在 full / 非 full 两种模式下都返回，供调用方判断结果是否被截断
    const rowCount = rowsUnknown.length;
    const truncated = rowCount >= appliedLimit;
    const limitFields = {
        rowCount,
        requestedLimit,
        appliedLimit,
        truncated,
    };
    const structuredContent = {
        ...(full
            ? {
                  queryUuid,
                  rows,
                  columns,
                  fields: executeResult.fields,
                  warnings: executeResult.warnings,
              }
            : {
                  queryUuid,
                  valueFormat,
                  rows: flatRows,
              }),
        ...limitFields,
        ...extraStructured,
    };
    return {
        content: [
            {
                type: 'text',
                text: csv.length > 0 ? csv : '(no tabular columns)',
            },
            ...(full
                ? [
                      {
                          type: 'text' as const,
                          text: JSON.stringify(structuredContent, null, 2),
                      },
                  ]
                : []),
            ...(truncated
                ? [
                      {
                          type: 'text' as const,
                          text: buildTruncationNote({
                              requestedLimit,
                              appliedLimit,
                              rowCount,
                          }),
                      },
                  ]
                : []),
        ],
        structuredContent,
    };
}
