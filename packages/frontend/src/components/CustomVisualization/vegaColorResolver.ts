import { type ResultRow } from '@lightdash/common';
import { lookupSyncedColor } from '../../hooks/useChartColorConfig/colorSyncKeys';
import {
    assignVisibleChartColors,
    createChartColorAllocator,
    getHashColor,
} from '../../hooks/useChartColorConfig/hashColorAssignment';

/**
 * 自定义图表的颜色键解析。
 *
 * 标准图（笛卡尔/饼图）的颜色键来自「维度值」：
 * - 笛卡尔图用 pivot 的原始值（raw）
 * - 饼图用分组名（展示值，formatted）
 *
 * 自定义图表的 series 里只有 raw 值（见 useCustomVisualizationConfig），
 * 因此解析顺序是：raw 键 → 同字段的展示值键 → 哈希兜底。
 * 这样「同一维度值」在标准图与自定义图之间能落到同一个颜色。
 */

/** 字段 + raw 值 → 展示值（用于颜色键兜底匹配） */
export const buildFormattedValueMap = (
    rows: ResultRow[] | undefined,
): Map<string, string> => {
    const map = new Map<string, string>();
    if (!rows) return map;

    rows.forEach((row) => {
        Object.entries(row).forEach(([fieldId, cell]) => {
            const raw = cell?.value?.raw;
            const formatted = cell?.value?.formatted;
            if (raw === null || raw === undefined) return;
            if (formatted === null || formatted === undefined) return;
            const key = `${fieldId}\u0000${String(raw)}`;
            if (!map.has(key)) {
                map.set(key, String(formatted));
            }
        });
    });

    return map;
};

/** 生成「系列值 + 字段 → 颜色」的解析函数 */
export const createVegaColorResolver = ({
    palette,
    hashAssignments,
    knownHashAssignments,
    formattedValueMap,
}: {
    palette: string[];
    hashAssignments: Record<string, string>;
    /** known 系列（看板已保存配置里出现过的维度值）的颜色 */
    knownHashAssignments?: Record<string, string>;
    formattedValueMap?: Map<string, string>;
}): ((value: string, field: string) => string) => {
    return (value, field) => {
        const known = knownHashAssignments ?? {};
        const formatted = formattedValueMap?.get(`${field}\u0000${value}`);

        // 1. 看板已知系列（笛卡尔图的 pivot 值、饼图的分组名等）
        const knownRaw = lookupSyncedColor(value, known);
        if (knownRaw) return knownRaw;
        if (formatted) {
            const knownFormatted = lookupSyncedColor(formatted, known);
            if (knownFormatted) return knownFormatted;
        }

        // 2. 运行时追加的未知名（其他图已注册过、但这里不叫这个名）
        const appendedRaw = lookupSyncedColor(value, hashAssignments);
        if (appendedRaw) return appendedRaw;
        if (formatted) {
            const appendedFormatted = lookupSyncedColor(
                formatted,
                hashAssignments,
            );
            if (appendedFormatted) return appendedFormatted;
        }

        // 3. 哈希兜底
        return getHashColor(value, palette);
    };
};

/** 本图可见系列键 + 它所在的字段（字面色键的 field 为空串） */
export type VegaVisibleKeyField = { key: string; field: string };

/**
 * 本图的「基准色表」：看板基准色 + 展示值兜底。
 *
 * - raw 键直接在看板基准表里 → 原样继承（raw 优先，与 createVegaColorResolver 一致）；
 * - raw 不在、但**同一字段**的展示值在看板基准表里（标准图 / 饼图用展示值当颜色键，
 * raw ≠ formatted 的日期、带格式数值）→ 把展示值的看板色作为该 raw 键的基准色。
 *   只认同字段，避免误命中别的字段里恰好同名的展示值。
 */
const buildPreferredAssignments = ({
    visibleKeyFields,
    knownHashAssignments,
    formattedValueMap,
}: {
    visibleKeyFields: VegaVisibleKeyField[];
    knownHashAssignments: Record<string, string>;
    formattedValueMap?: Map<string, string>;
}): Record<string, string> => {
    const preferred: Record<string, string> = { ...knownHashAssignments };
    visibleKeyFields.forEach(({ key, field }) => {
        if (lookupSyncedColor(key, preferred)) return;
        if (!field) return;
        const formatted = formattedValueMap?.get(`${field}\u0000${key}`);
        if (!formatted) return;
        const byFormatted = lookupSyncedColor(formatted, knownHashAssignments);
        if (byFormatted) preferred[key] = byFormatted;
    });
    return preferred;
};

/**
 * 生成「本图取色器」：与标准图（ECharts 通道，见 VisualizationProvider 的
 * chartHashAssignments / chartColorAllocator）同一套规则。
 *
 * 为什么看板合并表（createVegaColorResolver）不够：
 * - 看板色表（knownHashAssignments）只在「同一张图里共现」的系列名之间避让，
 *   而自定义图经常把来自多张图的名字放进一张图（如按类目排名的条形图），
 *   这些名字在看板色表里可能是纯哈希撞色的 → 本图出现多个系列同色；
 * - 运行时追加表只给「未知名」分配，已知名不重分，撞色会一直保留；
 * - 哈希兜底（getHashColor）没有避让，色板小的时候必撞。
 *
 * 规则（assignVisibleChartColors）：
 * 1. 基准色（看板基准色 / 展示值兜底色）仍在当前调色板内且本图未占用的 → 直接继承
 *    （跨图同名同色；本图已被占用时放弃继承，本图不撞色优先）；
 * 2. 其余按哈希基准色起线性探测调色板，本图内两两不同；
 * 3. 本图系列数超过调色板色数才用生成色补足。
 *
 * 调用方先用 applyDashboardColorSync 跑一遍拿到 visibleKeyFields，再用本函数取色。
 */
export const createVegaChartColorResolver = ({
    colorPalette,
    visibleKeyFields,
    knownHashAssignments,
    formattedValueMap,
}: {
    colorPalette: string[];
    /** 本图可见系列键 + 字段（applyDashboardColorSync 第一遍的 visibleKeyFields） */
    visibleKeyFields: VegaVisibleKeyField[];
    /** 看板基准色（knownHashAssignments），仅作参考继承 */
    knownHashAssignments: Record<string, string>;
    formattedValueMap?: Map<string, string>;
}): ((value: string, field: string) => string) => {
    const chartAssignments = assignVisibleChartColors({
        visibleKeys: visibleKeyFields.map(({ key }) => key),
        colorPalette,
        preferredAssignments: buildPreferredAssignments({
            visibleKeyFields,
            knownHashAssignments,
            formattedValueMap,
        }),
    });
    const allocator = createChartColorAllocator({
        colorPalette,
        seedAssignments: chartAssignments,
    });

    return (value, field) => {
        // 不在本次可见集合里的名字（理论上不会出现）：现场分配，仍只在本图内避让
        const allocated = allocator.resolve(value);
        if (allocated) return allocated;
        // 空键（allocator 不处理）→ 与旧解析器一致：展示值兜底 → 哈希兜底
        const formatted = formattedValueMap?.get(`${field}\u0000${value}`);
        const byFormatted = formatted
            ? lookupSyncedColor(formatted, knownHashAssignments)
            : undefined;
        return byFormatted ?? getHashColor(value, colorPalette);
    };
};
