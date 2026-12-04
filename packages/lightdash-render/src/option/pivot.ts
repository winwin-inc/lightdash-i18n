/**
 * 长表 → 宽表（透视）工具。
 *
 * 离线输入是 REST 返回的「长表」rows：每个 {x, 透视维度值, 指标} 一行；系列通过
 * `encode.yRef.pivotValues` 声明自己取哪一组透视值。对应前端
 * fe/hooks/plottedData/getPlottedData.ts `getPivotedData`（legacy 客户端透视）：
 * 前端把透视列展平成 `metric.dim.value` 列并把同一 x 的多行合并成一行，这里做同样的展开，
 * 但系列取数直接按 pivotValues 过滤（与 useEchartsCartesianConfig.ts `rowMatchesPivot`
 * 的口径一致：raw === value 或 String(raw) === String(value)）。
 */
import {
    hashFieldReference,
    isPivotReferenceWithValues,
    type PivotReference,
    type PivotValue,
    type ResultRow,
    type Series,
} from '../common';

export type Cell = { value: { raw: unknown; formatted: string } };
export type Rows = ResultRow[];

/**
 * `getResultValueArray(..., preferRaw)` 的单格取值：raw ?? formatted。
 * 区别：显式的 `null`（格式化串通常是 '∅'）保留为 null，让 ECharts 按空值处理（断点 / connectNulls），
 * 而不是把 '∅' 当成数据。
 */
export const cellValue = (row: ResultRow, fieldId: string): unknown => {
    const cell = row[fieldId];
    if (!cell) return undefined;
    const { raw, formatted } = cell.value;
    if (raw === null) return null;
    return raw ?? formatted;
};

export const cellRaw = (row: ResultRow, fieldId: string): unknown =>
    row[fieldId]?.value.raw;

export const rowMatchesPivot = (
    row: ResultRow,
    pivotValues: PivotValue[] | undefined,
): boolean =>
    (pivotValues ?? []).every(({ field, value }) => {
        const raw = row[field]?.value?.raw;
        return raw === value || String(raw) === String(value);
    });

/** 合并基准线哨兵（getPlottedData.ts BASELINE_MERGED_PIVOT_VALUE） */
export const BASELINE_MERGED_PIVOT_VALUE = '__lightdash_baseline_merged__';

export const isBaselineMergedPivotValues = (
    pivotValues: PivotValue[] | undefined,
): boolean =>
    !!pivotValues?.length &&
    pivotValues.every((pv) => pv.value === BASELINE_MERGED_PIVOT_VALUE);

export const getBaselineMergedColumnKey = (fieldId: string): string =>
    `__baseline_merged__:${fieldId}`;

/** 系列读取的数据列名（`getSeriesDataColumnKey`） */
export const getSeriesDataColumnKey = (yRef: PivotReference): string =>
    isBaselineMergedPivotValues(yRef.pivotValues)
        ? getBaselineMergedColumnKey(yRef.field)
        : hashFieldReference(yRef);

export const hasPivotValues = (
    yRef: PivotReference | undefined,
): yRef is Required<PivotReference> =>
    !!yRef && isPivotReferenceWithValues(yRef);

export type SeriesSpec = {
    /** 配置里的系列 */
    series: Series;
    /** 数据集里的列名 */
    columnKey: string;
    /** 指标字段 */
    yField: string;
    /** 透视值（合并基准线为空） */
    pivotValues: PivotValue[] | undefined;
    /** 是否为合并后的基准线系列 */
    mergedBaseline: boolean;
};

export type WideDataset = {
    /** ECharts dataset.source 行：[xField, ...series 列] */
    rows: Record<string, unknown>[];
    /** 每个列名的有效（有限数值）数据点数 */
    validPoints: Record<string, number>;
};

const isFiniteNumber = (value: unknown): value is number =>
    (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));

/**
 * 按系列说明把长表展开成宽表：
 *   - 没有任何透视系列时：一行结果 = 一行 dataset（与前端非透视路径一致，重复 x 保留）
 *   - 有透视系列时：按 x 首次出现顺序去重，每列取匹配 x（与透视值）的那一行
 */
export const buildWideDataset = ({
    rows,
    xField,
    specs,
}: {
    rows: Rows;
    xField: string;
    specs: SeriesSpec[];
}): WideDataset => {
    const validPoints: Record<string, number> = {};
    specs.forEach(({ columnKey }) => {
        validPoints[columnKey] = 0;
    });

    const anyPivot = specs.some(
        (spec) => (spec.pivotValues?.length ?? 0) > 0 || spec.mergedBaseline,
    );

    const bump = (columnKey: string, value: unknown) => {
        if (isFiniteNumber(value)) validPoints[columnKey] = (validPoints[columnKey] ?? 0) + 1;
    };

    if (!anyPivot) {
        const wideRows = rows.map((row) => {
            const out: Record<string, unknown> = { [xField]: cellValue(row, xField) };
            specs.forEach(({ columnKey, yField }) => {
                const value = cellValue(row, yField);
                out[columnKey] = value;
                bump(columnKey, value);
            });
            return out;
        });
        return { rows: wideRows, validPoints };
    }

    // 透视：按 x 首次出现顺序去重
    const xKeys = new Set<string>();
    const xValues: unknown[] = [];
    rows.forEach((row) => {
        const value = cellValue(row, xField);
        const key = String(value);
        if (xKeys.has(key)) return;
        xKeys.add(key);
        xValues.push(value);
    });

    const wideRows = xValues.map((xValue) => {
        const matching = rows.filter(
            (row) => cellValue(row, xField) === xValue || String(cellValue(row, xField)) === String(xValue),
        );
        const out: Record<string, unknown> = { [xField]: xValue };
        specs.forEach(({ columnKey, yField, pivotValues, mergedBaseline }) => {
            let value: unknown = undefined;
            if (mergedBaseline) {
                // 基准线只随 x 变化：取同 x 的第一行非空值
                const firstNonNull = matching
                    .map((row) => cellValue(row, yField))
                    .find(
                        (v) =>
                            v !== undefined &&
                            v !== null &&
                            typeof v === 'number' &&
                            Number.isFinite(v),
                    );
                value = firstNonNull;
            } else {
                const row = matching.find((r) => rowMatchesPivot(r, pivotValues));
                value = row ? cellValue(row, yField) : undefined;
            }
            out[columnKey] = value;
            bump(columnKey, value);
        });
        return out;
    });
    return { rows: wideRows, validPoints };
};
