import {
    convertAiTableCalcsSchemaToTableCalcs,
    Explore,
    getItemLabelWithoutTableName,
    getTotalFilterRules,
    metricQueryTableViz,
    toolRunMetricQueryArgsSchema,
    toolRunMetricQueryArgsSchemaTransformed,
    ToolRunMetricQueryArgsTransformed,
    toolRunMetricQueryOutputSchema,
} from '@lightdash/common';
import { tool } from 'ai';
import { stringify } from 'csv-stringify/sync';
import { CsvService } from '../../CsvService/CsvService';
import { NO_RESULTS_RETRY_PROMPT } from '../prompts/noResultsRetry';
import type {
    GetExploreFn,
    RunMiniMetricQueryFn,
} from '../types/aiAgentDependencies';
import { populateCustomMetricsSQL } from '../utils/populateCustomMetricsSQL';
import { serializeData } from '../utils/serializeData';
import { toModelOutput } from '../utils/toModelOutput';
import { toolErrorHandler } from '../utils/toolErrorHandler';
import {
    validateCustomMetricsDefinition,
    validateFieldEntityType,
    validateFilterRules,
    validateMetricDimensionFilterPlacement,
    validateSelectedFieldsExistence,
    validateSortFieldsAreSelected,
} from '../utils/validators';

type Dependencies = {
    getExplore: GetExploreFn;
    runMiniMetricQuery: RunMiniMetricQueryFn;
    maxLimit: number;
    /**
     * 单元格数预算（lightdashConfig.query.csvCellsLimit）：与
     * `ProjectService.metricQueryWithLimit` 一致地按列数换算行数上限。
     * 缺省时（AI agent 路径不传）不对 `query.limit` 再做单元格裁剪。
     */
    csvCellsLimit?: number;
};

/**
 * runRunMetricQueryDetailed 的返回：`text` 与共享实现的文本输出完全一致，
 * 其余字段用于 MCP structuredContent 回报行数与截断状态。
 */
export type RunMetricQueryDetailedResult = {
    text: string;
    rowCount: number;
    /**
     * 调用方请求的行数，按本函数**实际收到的 args** 计算（未传/null 记为
     * null）。MCP handler 会先对超限 limit 预裁剪再传入，并在返回的
     * structuredContent 里把该字段覆盖为裁剪前的原始值，因此两者仅在 MCP
     * 超限路径上可能不同；AI agent 路径二者恒一致。
     */
    requestedLimit: number | null;
    appliedLimit: number;
    truncated: boolean;
};

const validateVizTool = (
    vizTool: ToolRunMetricQueryArgsTransformed,
    explore: Explore,
) => {
    const filterRules = getTotalFilterRules(vizTool.filters);
    validateFieldEntityType(explore, vizTool.vizConfig.dimensions, 'dimension');
    validateFieldEntityType(
        explore,
        vizTool.vizConfig.metrics,
        'metric',
        vizTool.customMetrics,
    );
    validateCustomMetricsDefinition(explore, vizTool.customMetrics);
    validateFilterRules(
        explore,
        filterRules,
        vizTool.customMetrics,
        vizTool.tableCalculations,
    );
    validateMetricDimensionFilterPlacement(
        explore,
        vizTool.customMetrics,
        vizTool.tableCalculations,
        vizTool.filters,
    );
    validateSelectedFieldsExistence(
        explore,
        vizTool.vizConfig.sorts.map((sort) => sort.fieldId),
        vizTool.customMetrics,
        vizTool.tableCalculations,
    );
    validateSortFieldsAreSelected(
        vizTool.vizConfig.sorts,
        vizTool.vizConfig.dimensions,
        vizTool.vizConfig.metrics,
        vizTool.customMetrics,
        vizTool.tableCalculations,
    );
};
/**
 * Native implementation of the run metric query tool, returning the text
 * output together with row count / truncation metadata.
 *
 * It is shared between the AI agent (through the AI SDK wrapper below, which
 * only consumes `text`) and the MCP server, which also surfaces the metadata
 * as structuredContent so that errors are not swallowed and truncation is
 * not silent.
 */
export const runRunMetricQueryDetailed = async (
    { getExplore, runMiniMetricQuery, maxLimit, csvCellsLimit }: Dependencies,
    toolArgs: unknown,
): Promise<RunMetricQueryDetailedResult> => {
    const vizTool = toolRunMetricQueryArgsSchemaTransformed.parse(toolArgs);

    // 调用方显式请求的行数：只有有限正数才算显式请求，其余记为 null
    // （与 v1 网关 normalizeMetricQueryRequest 口径一致，供 structuredContent 回报）
    const requestedLimit =
        typeof vizTool.vizConfig.limit === 'number' &&
        Number.isFinite(vizTool.vizConfig.limit) &&
        vizTool.vizConfig.limit > 0
            ? vizTool.vizConfig.limit
            : null;

    const explore = await getExplore({
        exploreName: vizTool.vizConfig.exploreName,
    });

    validateVizTool(vizTool, explore);

    const query = metricQueryTableViz({
        vizConfig: vizTool.vizConfig,
        filters: vizTool.filters,
        maxLimit,
        customMetrics: vizTool.customMetrics,
        tableCalculations: convertAiTableCalcsSchemaToTableCalcs(
            vizTool.tableCalculations,
        ),
    });

    // 与 ProjectService.metricQueryWithLimit 完全对齐：按
    // 「列数 = 维度 + 指标 + 转换后的表计算」换算单元格预算下的行数上限
    const numberColumns =
        query.dimensions.length +
        query.metrics.length +
        query.tableCalculations.length;
    const appliedLimit =
        csvCellsLimit === undefined
            ? query.limit
            : Math.min(query.limit, Math.floor(csvCellsLimit / numberColumns));

    const results = await runMiniMetricQuery(
        query,
        maxLimit,
        populateCustomMetricsSQL(vizTool.customMetrics, explore),
    );

    const rowCount = results.rows.length;
    const truncated = rowCount >= appliedLimit;

    if (rowCount === 0) {
        return {
            text: NO_RESULTS_RETRY_PROMPT,
            rowCount,
            requestedLimit,
            appliedLimit,
            truncated,
        };
    }

    const fieldIds = results.rows[0] ? Object.keys(results.rows[0]) : [];

    const csvHeaders = fieldIds.map((fieldId) => {
        const item = results.fields[fieldId];
        if (!item) {
            return fieldId;
        }
        return getItemLabelWithoutTableName(item);
    });

    const csvRows = results.rows.map((row) =>
        CsvService.convertRowToCsv(row, results.fields, true, fieldIds),
    );

    const csv = stringify(csvRows, {
        header: true,
        columns: csvHeaders,
    });

    return {
        text: serializeData(csv, 'csv'),
        rowCount,
        requestedLimit,
        appliedLimit,
        truncated,
    };
};

/**
 * Text-only wrapper around `runRunMetricQueryDetailed`, kept for the AI
 * agent path (behaviour unchanged, including throwing on over-limit).
 */
export const runRunMetricQuery = async (
    deps: Dependencies,
    toolArgs: unknown,
): Promise<string> => (await runRunMetricQueryDetailed(deps, toolArgs)).text;

export const getRunMetricQuery = ({
    getExplore,
    runMiniMetricQuery,
    maxLimit,
}: Dependencies) =>
    tool({
        description: toolRunMetricQueryArgsSchema.description,
        inputSchema: toolRunMetricQueryArgsSchema,
        outputSchema: toolRunMetricQueryOutputSchema,
        execute: async (toolArgs) => {
            try {
                return {
                    result: await runRunMetricQuery(
                        { getExplore, runMiniMetricQuery, maxLimit },
                        toolArgs,
                    ),
                    metadata: {
                        status: 'success',
                    },
                };
            } catch (e) {
                return {
                    result: toolErrorHandler(e, 'Error running metric query.'),
                    metadata: {
                        status: 'error',
                    },
                };
            }
        },
        toModelOutput: (output) => toModelOutput(output),
    });
