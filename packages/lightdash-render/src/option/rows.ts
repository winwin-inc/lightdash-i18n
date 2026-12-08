/**
 * results.rows 形态归一。
 *
 * 契约里 rows 写的是前端 ResultRow 形态 `{ fieldId: { value: { raw, formatted } } }`，但真实的
 * `POST /api/v2/projects/{p}/query/dashboard-chart` / `metric-query` 结果是**扁平**的
 * `Record<fieldId, raw>`（没有 formatted）。渲染层两种都接受：
 *   - 单元格是对象且含 `value.raw` → 沿用包装里的 formatted（前端 / 旧 fixture）
 *   - 否则把单元格视为 raw，用 `@lightdash/common` 的 `formatItemValue`（结合 results.fields[fieldId]
 *     的 type / format / round / compact）自己算 formatted——与前端对非日期字段的口径一致
 *   - DATE / TIMESTAMP 字段：前端用后端给的 formatted 以避开时区换算；扁平行没有，这里按字符串里
 *     **自带的墙钟时间**（含 +08:00 这类偏移时不去换算）格式化，和后端在项目时区下的输出一致
 */
import {
    formatItemValue,
    isField,
    DimensionType,
    TimeFrames,
    type ItemsMap,
    type Item,
    type ResultRow,
} from '../common';

/** 单元格是否已是 `{ value: { raw, formatted } }` 包装 */
export const isWrappedCell = (cell: unknown): cell is { value: { raw: unknown; formatted: string } } => {
    if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return false;
    const value = (cell as { value?: unknown }).value;
    return (
        !!value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        'raw' in (value as object)
    );
};

const ISO_WALL_CLOCK =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?/;

const pad = (value: string | undefined, length: number): string =>
    (value ?? '').padEnd(length, '0').slice(0, length);

/**
 * 按字符串自带的墙钟时间格式化日期 / 时间戳（moment.parseZone 的子集），
 * 不做时区换算；解析不了就返回 undefined 交给 formatItemValue。
 */
export const formatDateWallClock = (
    raw: unknown,
    timeInterval: TimeFrames | undefined,
    isTimestamp: boolean,
): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const m = ISO_WALL_CLOCK.exec(raw);
    if (!m) return undefined;
    const [, y, mo, d, h, mi, s, ms] = m;
    const hasTime = h !== undefined;
    const offsetMatch = /(Z|[+-]\d{2}:?\d{2})\s*$/.exec(raw);
    const offset = offsetMatch?.[1] ?? '';
    const zone = offset === 'Z' ? '+00:00' : offset.replace(/(\d{2})(\d{2})/, '$1:$2');
    const quarter = Math.ceil(Number(mo) / 3);
    if (!isTimestamp || !hasTime) {
        switch (timeInterval) {
            case TimeFrames.YEAR:
                return y;
            case TimeFrames.QUARTER:
                return `${y}-Q${quarter}`;
            case TimeFrames.MONTH:
                return `${y}-${mo}`;
            default:
                return `${y}-${mo}-${d}`;
        }
    }
    // 没写偏移的墙钟时间：偏移按渲染进程时区（前端是浏览器时区，后端是项目时区）
    const localOffset = (() => {
        if (zone) return zone;
        const date = new Date(
            Number(y),
            Number(mo) - 1,
            Number(d),
            Number(h ?? 0),
            Number(mi ?? 0),
            Number(s ?? 0),
        );
        const minutes = -date.getTimezoneOffset();
        const sign = minutes >= 0 ? '+' : '-';
        return `${sign}${pad(String(Math.floor(Math.abs(minutes) / 60)), 2)}:${pad(
            String(Math.abs(minutes) % 60),
            2,
        )}`;
    })();
    switch (timeInterval) {
        case TimeFrames.HOUR:
            return `${y}-${mo}-${d}, ${h} (${localOffset})`;
        case TimeFrames.MINUTE:
            return `${y}-${mo}-${d}, ${h}:${mi} (${localOffset})`;
        case TimeFrames.SECOND:
            return `${y}-${mo}-${d}, ${h}:${mi}:${s} (${localOffset})`;
        default:
            return `${y}-${mo}-${d}, ${h}:${mi}:${pad(s, 2)}:${pad(ms, 3)} (${localOffset})`;
    }
};

const isDateLike = (item: Item | undefined): boolean =>
    !!item &&
    isField(item) &&
    (item.type === DimensionType.DATE || item.type === DimensionType.TIMESTAMP);

/** 扁平单元格 → formatted（与前端对非日期字段用 formatItemValue 的口径一致） */
export const formatFlatCell = (item: Item | undefined, raw: unknown): string => {
    if (raw === null) return '∅';
    if (raw === undefined) return '-';
    if (item && isDateLike(item)) {
        const isTimestamp = item.type === DimensionType.TIMESTAMP;
        const timeInterval =
            'timeInterval' in item && typeof item.timeInterval === 'string'
                ? (item.timeInterval as TimeFrames)
                : undefined;
        const wallClock = formatDateWallClock(raw, timeInterval, isTimestamp);
        if (wallClock !== undefined) return wallClock;
    }
    return formatItemValue(item, raw, false);
};

/**
 * 把 results.rows 归一成前端 ResultRow 形态；已是包装形态的单元格原样保留。
 */
export const normalizeResultRows = (
    rows: Array<Record<string, unknown>>,
    itemsMap: ItemsMap,
): ResultRow[] =>
    rows.map((row) =>
        Object.fromEntries(
            Object.entries(row).map(([fieldId, cell]) => {
                if (isWrappedCell(cell)) return [fieldId, cell];
                const raw = cell === undefined ? null : cell;
                const item = itemsMap[fieldId];
                return [
                    fieldId,
                    { value: { raw, formatted: formatFlatCell(item, raw) } },
                ];
            }),
        ),
    );
