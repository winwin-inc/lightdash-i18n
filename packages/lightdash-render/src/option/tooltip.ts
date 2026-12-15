/**
 * `interactive: true` 时的 ECharts tooltip 口径（离线 SSR 默认不产出 tooltip，保证 golden 逐字节不变）。
 *
 * 纯函数复制自前端 hook（不 import React / DOMPurify），来源行号以 `feat/render-engine` 合成
 * master 后的代码为准（见 herd run eval-C §5）：
 *   - sortTooltipParamsByLegendOrder：fe/hooks/echarts/useEchartsCartesianConfig.ts:1941-1976
 *   - cartesian tooltip 主体：useEchartsCartesianConfig.ts:4943-5152
 *     （show / confine / trigger:'axis' / enterable / extraCssText / axisPointer shadow，
 *      formatter 按图例顺序、formatItemValue、HTML 表格；header 与表格之间补 `<br/>`，
 *      空单元格走 `formatItemValue` 得 `∅`）
 *   - createStack100TooltipFormatter：packages/common/src/visualizations/chartTransformations.ts:55-105
 *     （前端入口 useEchartsCartesianConfig.ts:4989-5010 / CartesianChartDataModel.ts:779）
 *
 * 已知差异（README「浏览器产物」一节有记）：
 *   - 模板 tooltip（`eChartsConfig.tooltip`）**未渲染**：命中时构建器往 `degraded` 里记
 *     `tooltipTemplate`（见 `src/option/cartesian.ts` 的 `tooltipTemplate` 分支），实际展示的是通用表格；
 *   - 值排序系列只按图例的**全局**顺序排列，未实现前端 `sortTooltipParamsByAxisValue` 的逐点重排。
 *
 * XSS：ECharts 用 innerHTML 写 tooltip（echarts@6 TooltipHTMLContent.js:316）。用户可控文本
 * （`seriesName` / 维度 header / `formatted` / pie / funnel 的 `name`）一律过 `escapeHtml`；
 * `marker` 是 ECharts 自带的 `<span style=…>` markup，保持原样（不能转义）。
 */
import {
    DimensionType,
    MetricType,
    TableCalculationType,
    formatItemValue,
    getItemType,
    isField,
    isTableCalculation,
    type Item,
    type ItemsMap,
} from '../common';
import { getFormattedValue } from './format';
import { escapeHtml } from '../utils/html';
import { toNumberOrZero, type BuiltSeries } from './series';

/** 与前端同名 helper（useEchartsCartesianConfig.ts:1941-1976），返回类型保持宽松 */
export const sortTooltipParamsByLegendOrder = (
    params: unknown[],
    legendOrder: string[] | undefined,
): unknown[] => {
    if (!legendOrder?.length || !Array.isArray(params)) {
        return params;
    }

    return [...params].sort((a, b) => {
        const nameA =
            typeof a === 'object' &&
            a !== null &&
            'seriesName' in a &&
            typeof (a as { seriesName: unknown }).seriesName === 'string'
                ? (a as { seriesName: string }).seriesName
                : '';
        const nameB =
            typeof b === 'object' &&
            b !== null &&
            'seriesName' in b &&
            typeof (b as { seriesName: unknown }).seriesName === 'string'
                ? (b as { seriesName: string }).seriesName
                : '';
        const indexA = legendOrder.indexOf(nameA);
        const indexB = legendOrder.indexOf(nameB);
        const safeA = indexA === -1 ? Number.MAX_SAFE_INTEGER : indexA;
        const safeB = indexB === -1 ? Number.MAX_SAFE_INTEGER : indexB;
        return safeA - safeB;
    });
};

type TooltipParam = {
    marker?: string;
    seriesName?: string;
    axisValue?: unknown;
    axisValueLabel?: unknown;
    dimensionNames?: string[];
    encode?: { x?: unknown; y?: unknown };
    value?: unknown;
    data?: unknown;
};

/** 100% 堆叠的原始值表：x 轴标签 → 数据列（dataset 维度名）→ 换算前的原始数值 */
export type Stack100OriginalValues = Map<string, Map<string, number>>;

/**
 * 从换算前的行里采集 `createStack100TooltipFormatter` 需要的 originalValues
 * （`transformToPercentageStacking` 的口径：`originalValues.get(String(row[xField])).get(yColumn)`）。
 *
 * 与前端唯一的差异是**额外登记了「格式化后的 x 标签」作为同义键**：ECharts 的 `axisValueLabel`
 * 是轴标签 formatter 的输出（日期维度是 `formatItemValue(item, value, false)`，有 format 的是
 * `formatItemValue(item, value, true)`），与行里的原始值不同；两边都登记才能稳定命中，
 * 命中不到时才退回「百分比 + 原始值 0」或百分比后缀（见 cartesian 构建器）。
 */
export const buildStack100OriginalValues = ({
    rows,
    xField,
    stackedColumns,
    itemsMap,
}: {
    rows: Record<string, unknown>[];
    xField: string;
    stackedColumns: string[];
    itemsMap: ItemsMap;
}): Stack100OriginalValues => {
    const originalValues: Stack100OriginalValues = new Map();
    const register = (key: string, column: string, value: number) => {
        if (!key || !column) return;
        let byColumn = originalValues.get(key);
        if (!byColumn) {
            byColumn = new Map();
            originalValues.set(key, byColumn);
        }
        if (!byColumn.has(column)) byColumn.set(column, value);
    };
    rows.forEach((row) => {
        const rawX = row[xField];
        const xValue = String(rawX);
        // 轴标签 formatter 的两种口径（见 src/option/axis.ts `getAxisFormatterConfig`）
        const labelFalse = getFormattedValue(rawX, xField, itemsMap, false);
        const labelTrue = getFormattedValue(rawX, xField, itemsMap, true);
        stackedColumns.forEach((column) => {
            const value = toNumberOrZero(row[column]);
            register(xValue, column, value);
            register(labelFalse, column, value);
            register(labelTrue, column, value);
        });
    });
    return originalValues;
};

/**
 * 移植 `packages/common/src/visualizations/chartTransformations.ts:55-105`（`createStack100TooltipFormatter`）：
 * 百分比（1 位小数）+ 原始值（`count: N`）。`seriesName` 过 `escapeHtml`，`marker` 保持原 markup。
 * `getDimensionName` 与前端 `useEchartsCartesianConfig.ts:4993-5010` 的入参一致（从 param 的
 * `dimensionNames` / `encode` 取 dataset 维度名）。
 *
 * `getXValue` 可选（默认行为与前端一致：`String(axisValueLabel || axisValue)`）；本包传一个
 * 从 `param.data[xField]` 取原始 x 值的实现：ECharts 的 time 轴 `axisValueLabel` 是本地时区
 * 格式化后的字符串（`2023-12-31 16:00:00`），无法当 originalValues 的键。
 */
export const createStack100TooltipFormatter =
    (
        originalValues: Stack100OriginalValues,
        getDimensionName: (param: TooltipParam) => string | undefined,
        getXValue?: (param: TooltipParam) => { key: string; label: string } | undefined,
    ) =>
    (params: TooltipParam[]): string => {
        if (!Array.isArray(params)) return '';

        const first = params[0];
        const custom = first ? getXValue?.(first) : undefined;
        const xKey =
            custom?.key ??
            String(first?.axisValueLabel || first?.axisValue || '');
        const xLabel =
            custom?.label ??
            String(first?.axisValueLabel || first?.axisValue || '');
        let result = `<strong>${escapeHtml(xLabel)}</strong><br/>`;

        params.forEach((param) => {
            const { seriesName = '', marker = '' } = param;
            const dimensionName = getDimensionName(param);

            if (dimensionName) {
                // 与前端一致：SQL Runner 用 `data`，Explorer 用 `value`
                const valueObject =
                    param.data ||
                    (typeof param.value === 'object' &&
                    param.value !== null &&
                    !Array.isArray(param.value)
                        ? param.value
                        : undefined);

                if (
                    valueObject &&
                    typeof valueObject === 'object' &&
                    !Array.isArray(valueObject)
                ) {
                    const percentage = (
                        valueObject as Record<string, unknown>
                    )[dimensionName];
                    const originalValue =
                        originalValues.get(xKey)?.get(dimensionName) ?? 0;

                    result += `${marker} ${escapeHtml(
                        seriesName,
                    )}: ${Number(percentage).toFixed(1)}%, count: ${originalValue}<br/>`;
                }
            }
        });

        return result;
    };

const isDateLikeItem = (item: Item | undefined): boolean => {
    if (!item) return false;
    const fieldType = getItemType(item);
    return (
        fieldType === DimensionType.DATE ||
        fieldType === DimensionType.TIMESTAMP ||
        fieldType === MetricType.DATE ||
        fieldType === MetricType.TIMESTAMP ||
        fieldType === TableCalculationType.DATE ||
        fieldType === TableCalculationType.TIMESTAMP
    );
};

/** `getDimensionName` 口径（与前端 :4993-5010 相同；`flipAxes` 取 `dimensionNames[1]`） */
const makeDimensionNameResolver =
    (flipAxes: boolean) =>
    (param: TooltipParam): string | undefined => {
        const { dimensionNames, encode } = param;
        if (!dimensionNames) return undefined;
        if (flipAxes) return dimensionNames[1];
        const yIndex = Array.isArray(encode?.y) ? encode?.y[0] : encode?.y;
        return typeof yIndex === 'number' ? dimensionNames[yIndex] : undefined;
    };

/**
 * 悬停点该系列的原始值：dataset 对象按维度名取值，内联数组取最后一列。
 * 返回 `{ present, value }`——`dim in value` 成立即渲染（与前端 `useEchartsCartesianConfig.ts:5055-5060`
 * 一致：`null` 也渲染，走 `formatItemValue` 得 `∅`）。
 */
const readTooltipRawValue = (
    param: TooltipParam,
    dim: string | undefined,
): { present: boolean; value: unknown } => {
    const { value } = param;
    if (dim && value && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        return { present: dim in record, value: record[dim] };
    }
    if (Array.isArray(value)) {
        return value.length > 0
            ? { present: true, value: value[value.length - 1] }
            : { present: false, value: undefined };
    }
    return { present: value !== undefined, value };
};

const formatTooltipCell = (
    rawValue: unknown,
    fieldId: string | undefined,
    itemsMap: ItemsMap,
): string => {
    const item = fieldId ? itemsMap[fieldId] : undefined;
    return formatItemValue(item, rawValue);
};

/**
 * 构建 cartesian 的 option 级 tooltip（interactive 时）。返回值是 ECharts 的 tooltip option 对象，
 * 已带函数 formatter（所以浏览器端必须重跑构建器，不能只传 JSON）。
 *
 * `stack100OriginalValues` 非空时（`layout.stack === 'stack100'`，且换算前拿到了原始行）走
 * `createStack100TooltipFormatter`；为空时退化成「百分比带 %」并在调用方记 `tooltipStack100`。
 */
export const buildCartesianTooltip = ({
    itemsMap,
    series,
    valueSortLegendData,
    flipAxes,
    stack100OriginalValues,
    stack100XField,
    stack100Fallback = false,
}: {
    itemsMap: ItemsMap;
    series: BuiltSeries[];
    valueSortLegendData: string[] | undefined;
    flipAxes: boolean;
    stack100OriginalValues?: Stack100OriginalValues;
    /** stack100 的分组字段（`layout.xField`）：用来从 param.data 取原始 x 值 */
    stack100XField?: string;
    /** stack100 但拿不到原始值（`stack100OriginalValues` 缺失）时为 true：只显示百分比 + `%` */
    stack100Fallback?: boolean;
}): Record<string, unknown> => {
    // 系列显示名 → 指标字段 id：维度名（dataset columnKey）在透视时不是字段 id（`f--pivot`），
    // 这里用 BuiltSeries 的 yField，比前端 `dim.split('.')[0]` 更稳。
    const fieldIdBySeriesName = new Map<string, string>();
    series.forEach((serie) => {
        if (serie.name) fieldIdBySeriesName.set(serie.name, serie.yField);
    });
    const resolveDimensionName = makeDimensionNameResolver(flipAxes);
    // stack100：ECharts 的 time 轴 `axisValueLabel` 是本地时区字符串，不能直接当 originalValues 的键。
    // `param.data` 是 dataset 的原始行（含 xField），用它做 key；label 用与轴标签同口径的格式化值。
    const resolveStack100XValue = (param: TooltipParam) => {
        const { data } = param;
        if (
            !stack100XField ||
            !data ||
            typeof data !== 'object' ||
            Array.isArray(data)
        ) {
            return undefined;
        }
        const raw = (data as Record<string, unknown>)[stack100XField];
        if (raw === undefined || raw === null) return undefined;
        const item = itemsMap[stack100XField];
        return {
            key: String(raw),
            label: getFormattedValue(
                raw,
                stack100XField,
                itemsMap,
                !isDateLikeItem(item),
            ),
        };
    };

    const formatter = (rawParams: unknown): string => {
        if (!Array.isArray(rawParams) || rawParams.length === 0) return '';
        const params = rawParams as TooltipParam[];
        const ordered = sortTooltipParamsByLegendOrder(
            params,
            valueSortLegendData,
        ) as TooltipParam[];

        if (stack100OriginalValues) {
            return createStack100TooltipFormatter(
                stack100OriginalValues,
                resolveDimensionName,
                resolveStack100XValue,
            )(ordered);
        }

        const first = ordered[0]!;
        const dimensionId = first.dimensionNames?.[0];
        const dimensionItem = dimensionId ? itemsMap[dimensionId] : undefined;
        const header =
            flipAxes && !('axisDim' in (first as Record<string, unknown>))
                ? String(first.seriesName ?? '')
                : String(first.axisValueLabel ?? first.axisValue ?? '');
        // 与前端一致：维度有 format 或日期类字段时按 formatItemValue 重排 header
        const headerText =
            dimensionItem &&
            ((isField(dimensionItem) && dimensionItem.format !== undefined) ||
                isTableCalculation(dimensionItem) ||
                isDateLikeItem(dimensionItem))
                ? getFormattedValue(
                      first.axisValue ?? header,
                      dimensionId!,
                      itemsMap,
                      !isDateLikeItem(dimensionItem),
                  )
                : header;

        const rows = ordered
            .map((param) => {
                const { marker, seriesName } = param;
                const dim = resolveDimensionName(param);
                const fieldId =
                    fieldIdBySeriesName.get(String(seriesName ?? '')) ??
                    (dim ? dim.split('.')[0] : undefined);
                const { present, value: rawValue } = readTooltipRawValue(
                    param,
                    dim,
                );
                if (!present) return '';
                const formatted = formatTooltipCell(
                    rawValue,
                    fieldId,
                    itemsMap,
                );
                // stack100 无原始值时的退路：只补 `%` 后缀（前端会切回「百分比 + 实际值」）
                const displayed = stack100Fallback
                    ? `${formatted}%`
                    : formatted;
                // 用户可控文本（系列名 / 格式化值）转义；marker 保持 ECharts 原始 markup
                return `<tr><td>${marker ?? ''}</td><td>${escapeHtml(
                    seriesName ?? '',
                )}</td><td style="text-align: right;"><b>${escapeHtml(
                    displayed,
                )}</b></td></tr>`;
            })
            .join('');

        // 与前端 :5124/5148/5151 一致：header 与表格之间有 `<br/>`
        return `${escapeHtml(headerText)}<br/><table>${rows}</table>`;
    };

    return {
        show: true,
        confine: true,
        trigger: 'axis',
        enterable: true,
        extraCssText: 'overflow-y: auto; max-height:280px;',
        axisPointer: { type: 'shadow', label: { show: true } },
        formatter,
    };
};
