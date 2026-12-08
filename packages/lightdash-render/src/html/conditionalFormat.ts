/**
 * 表格（普通表 / 透视表）共用的条件格式求值。对应前端：
 *   - fe/utils/colorUtils.ts `getColorFromRange`（srgb 空间线性插值）
 *   - fe/hooks/tableVisualization/useTableConfig.ts:655-745 `minMaxMap`（'auto' 范围用的字段最小 / 最大值）
 *   - fe/components/common/PivotTableVTable/pivotFormatMap.ts（透视表按「底层字段 + 行维度值」求值）
 */
import {
    isNumericItem,
    convertFormattedValue,
    type ItemsMap,
    type ResultRow,
    type ColumnProperties,
    type ConditionalFormattingConfig,
    type ConditionalFormattingMinMaxMap,
    type ConditionalFormattingColorRange,
    type ConditionalFormattingMinMax,
} from '../common';
import { interpolateHex } from '../utils/color';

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


/**
 * 列显示名（useTableConfig `getFieldLabel`）：列配置的名称覆盖 > 字段 label（showTableNames 时带表名）>
 * 自定义维度名 / 表计算 displayName；字段不在 itemsMap 里时：结果里也没有这一列就显示 Undefined。
 */
