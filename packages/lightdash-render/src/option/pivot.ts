/**
 * 长表 → 宽表（透视）工具。
 *
 * 离线输入是 REST 返回的「长表」rows：每个 {x, 透视维度值, 指标} 一行；系列通过
 * `encode.yRef.pivotValues` 声明自己取哪一组透视值。对应前端
 * fe/hooks/plottedData/getPlottedData.ts `getPivotedData`（legacy 客户端透视）：
 * 前端把透视列展平成 `metric.dim.value` 列并把同一 x 的多行合并成一行，这里做同样的展开，
 * 但系列取数直接按 pivotValues 过滤（与 useEchartsCartesianConfig.ts `rowMatchesPivot`
 * 的口径一致：raw === value 或 String(raw) === String(value)）。
 *
 * 取值口径：
 *   - 同一 (x, 透视值) 有多行时取**最后一行**（前端 `pivotedRowMap[hash] = {...acc, ...pivotedRow}`
 *     后出现的行覆盖先出现的，不是求和）；
 *   - 合并基准线列取同 x 的首个非空 raw（前端 `applyBaselineMergedColumns`：只排除 null / undefined，
 *     数值字符串也算有值）。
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

export type ColumnStat = {
    /** 取到了值的格子数（透视系列：按透视值匹配到了行） */
    matched: number;
    /** 取到的值是 null 的格子数 */
    nulls: number;
};

export type WideDataset = {
    /** ECharts dataset.source 行：[xField, ...series 列] */
    rows: Record<string, unknown>[];
    /** 每个列名的有效（有限数值）数据点数 */
    validPoints: Record<string, number>;
    /** 每个列名的取值统计（空渲染诊断用） */
    stats: Record<string, ColumnStat>;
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
    const stats: Record<string, ColumnStat> = {};
    specs.forEach(({ columnKey }) => {
        validPoints[columnKey] = 0;
        stats[columnKey] = { matched: 0, nulls: 0 };
    });

    const anyPivot = specs.some(
        (spec) => (spec.pivotValues?.length ?? 0) > 0 || spec.mergedBaseline,
    );

    const bump = (columnKey: string, value: unknown) => {
        if (isFiniteNumber(value)) validPoints[columnKey] = (validPoints[columnKey] ?? 0) + 1;
    };
    /** 记录一格取值：matched = 取到了值（透视系列按透视值匹配到了行） */
    const record = (columnKey: string, matched: boolean, value: unknown) => {
        if (!matched) return;
        stats[columnKey].matched += 1;
        if (value === null) stats[columnKey].nulls += 1;
        bump(columnKey, value);
    };

    if (!anyPivot) {
        const wideRows = rows.map((row) => {
            const out: Record<string, unknown> = {
                [xField]: row[xField] === undefined ? null : cellValue(row, xField),
            };
            specs.forEach(({ columnKey, yField }) => {
                // 结果行里没有的键按 null（空点）处理：ECharts 的 dataset 行必须每行同构，缺键会错位
                const hasCell = row[yField] !== undefined;
                const value = hasCell ? cellValue(row, yField) : null;
                out[columnKey] = value;
                record(columnKey, hasCell, value);
            });
            return out;
        });
        return { rows: wideRows, validPoints, stats };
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
    if (xValues.length === 0) {
        return { rows: [], validPoints, stats };
    }

    const wideRows = xValues.map((xValue) => {
        const matching = rows.filter(
            (row) => cellValue(row, xField) === xValue || String(cellValue(row, xField)) === String(xValue),
        );
        const out: Record<string, unknown> = { [xField]: xValue };
        specs.forEach(({ columnKey, yField, pivotValues, mergedBaseline }) => {
            let value: unknown;
            let matched: boolean;
            if (mergedBaseline) {
                // 基准线只随 x 变化：取同 x 的首个非空值（raw 非 null / undefined 即可，数值字符串也算）
                value = matching
                    .map((row) => cellRaw(row, yField))
                    .find((raw) => raw !== undefined && raw !== null);
                matched = value !== undefined;
            } else {
                // 同一 (x, 透视值) 多行时后出现的覆盖先出现的（前端合并口径）
                const matches = matching.filter((r) => rowMatchesPivot(r, pivotValues));
                const row = matches[matches.length - 1];
                value = row ? cellValue(row, yField) : undefined;
                matched = row !== undefined;
            }
            // 没有匹配行时该列为 null（空点）。前端 legacy 合并出的行是「稀疏」的（没有这个键），
            // 但 ECharts 的 dataset 缺键会整列错位（实测：翻转堆叠柱全部叠到第一个类目），
            // 前端线上走的是 SQL 透视（pivotDetails，行是完整的），所以离线按完整行给。
            out[columnKey] = value === undefined ? null : value;
            record(columnKey, matched, value);
        });
        return out;
    });
    return { rows: wideRows, validPoints, stats };
};
