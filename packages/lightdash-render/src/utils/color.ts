/**
 * 颜色工具：调色板扩展（按色相旋转）与条件格式用的插值 / 对比度。
 * 对应前端：
 *   - hexToHSL / hslToHex / getColorFromPalette：fe/hooks/useChartColorConfig/{hashColorAssignment,useChartColorConfig}.tsx
 *   - getColorFromRange：fe/utils/colorUtils.ts（colorjs.io `Color.range` 在 srgb 空间线性插值）
 *   - readableColor：fe/utils/colorUtils.ts（APCA 对比度，白字 vs 黑字）
 */

export type HSL = { h: number; s: number; l: number };

const HEX_6 = /^#([0-9a-f]{6})$/i;

export const parseHex = (hex: string): [number, number, number] | null => {
    const match = HEX_6.exec(hex.trim());
    if (!match) return null;
    const n = parseInt(match[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const toHex = (r: number, g: number, b: number): string =>
    `#${[r, g, b]
        .map((v) =>
            Math.max(0, Math.min(255, Math.round(v)))
                .toString(16)
                .padStart(2, '0'),
        )
        .join('')}`;

export const hexToHSL = (hex: string): HSL => {
    const rgb = parseHex(hex) ?? [0, 0, 0];
    const r = rgb[0]! / 255;
    const g = rgb[1]! / 255;
    const b = rgb[2]! / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === r) {
        h = (g - b) / d + (g < b ? 6 : 0);
    } else if (max === g) {
        h = (b - r) / d + 2;
    } else {
        h = (r - g) / d + 4;
    }
    return { h: h * 60, s, l };
};

export const hslToHex = (h: number, s: number, l: number): string => {
    const safeH = ((h % 360) + 360) % 360;
    const safeS = Math.max(0, Math.min(1, s));
    const safeL = Math.max(0, Math.min(1, l));
    const hueToRgb = (p: number, q: number, t: number) => {
        let tNorm = t;
        if (tNorm < 0) tNorm += 1;
        if (tNorm > 1) tNorm -= 1;
        if (tNorm < 1 / 6) return p + (q - p) * 6 * tNorm;
        if (tNorm < 1 / 2) return q;
        if (tNorm < 2 / 3) return p + (q - p) * (2 / 3 - tNorm) * 6;
        return p;
    };
    const hNorm = safeH / 360;
    const q =
        safeL < 0.5 ? safeL * (1 + safeS) : safeL + safeS - safeL * safeS;
    const p = 2 * safeL - q;
    return toHex(
        hueToRgb(p, q, hNorm + 1 / 3) * 255,
        hueToRgb(p, q, hNorm) * 255,
        hueToRgb(p, q, hNorm - 1 / 3) * 255,
    );
};

const FALLBACK_COLOR = '#868e96';

/**
 * 复刻 `getColorFromPalette`：调色板内直接取色；超出时以 30° 为步长旋转色相，
 * 并按正弦波微调饱和度 / 明度。
 */
export const getColorFromPalette = (
    index: number,
    colorPalette: readonly string[],
): string => {
    if (!colorPalette || colorPalette.length === 0) return FALLBACK_COLOR;
    if (index < colorPalette.length) return colorPalette[index]!;

    const baseColorIndex = index % colorPalette.length;
    const baseColor = colorPalette[baseColorIndex]!;
    const rotationCycles = Math.floor(index / colorPalette.length);
    const hueRotation = rotationCycles * 30;
    const saturationAdjustment = Math.sin(rotationCycles * Math.PI * 0.5) * 15;
    const lightnessAdjustment = Math.sin(rotationCycles * Math.PI * 0.3) * 10;

    const { h, s, l } = hexToHSL(baseColor);
    const newH = (h + hueRotation) % 360;
    const newS = Math.max(0.4, Math.min(1.0, s + saturationAdjustment / 100));
    const newL = Math.max(0.3, Math.min(0.8, l + lightnessAdjustment / 100));
    return hslToHex(newH, newS, newL);
};

/** sRGB 通道线性插值（与 colorjs.io 在 srgb 空间的默认 linear 插值一致） */
export const interpolateHex = (
    start: string,
    end: string,
    t: number,
): string | undefined => {
    const a = parseHex(start);
    const b = parseHex(end);
    if (!a || !b) return undefined;
    const clamped = Math.max(0, Math.min(1, t));
    return toHex(
        a[0]! + (b[0]! - a[0]!) * clamped,
        a[1]! + (b[1]! - a[1]!) * clamped,
        a[2]! + (b[2]! - a[2]!) * clamped,
    );
};

/** WCAG 相对亮度（0–1），供需要时使用 */
export const relativeLuminance = (hex: string): number | null => {
    const rgb = parseHex(hex);
    if (!rgb) return null;
    const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** APCA 0.0.98G-4g 用的 Y 值（0–1）：sRGB → 线性 → 亮度 */
const luminanceY = (hex: string): number | null => {
    const rgb = parseHex(hex);
    if (!rgb) return null;
    const lin = (v: number) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return (
        0.2126729 * lin(rgb[0]!) +
        0.7151522 * lin(rgb[1]!) +
        0.072175 * lin(rgb[2]!)
    );
};

/** APCA 对比度（0.0.98G-4g 常量），返回值正负表示亮背景上的深字 / 深背景上的亮字 */
export const contrastAPCA = (
    background: string,
    foreground: string,
): number => {
    const bgY = luminanceY(background);
    const txtY = luminanceY(foreground);
    if (bgY === null || txtY === null) return 0;

    const blkThrs = 0.022;
    const blkClmp = 1.414;
    const normBG = 0.56;
    const normTXT = 0.57;
    const revTXT = 0.62;
    const revBG = 0.65;

    const txt = txtY > blkThrs ? txtY : txtY + (blkThrs - txtY) ** blkClmp;
    const bg = bgY > blkThrs ? bgY : bgY + (blkThrs - bgY) ** blkClmp;

    if (Math.abs(bg - txt) < 0.0005) return 0;

    let sapc: number;
    if (bg > txt) {
        sapc = (bg ** normBG - txt ** normTXT) * 1.14;
        return (sapc < 0.1 ? 0 : sapc - 0.027) * 100;
    }
    sapc = (bg ** revBG - txt ** revTXT) * 1.14;
    return (sapc > -0.1 ? 0 : sapc + 0.027) * 100;
};

/** 复刻 fe/utils/colorUtils.ts `readableColor`：背景上白字 / 黑字谁的 APCA 对比度更高 */
export const readableColor = (backgroundColor: string): 'white' | 'black' => {
    if (!parseHex(backgroundColor)) return 'black';
    const onWhite = Math.abs(contrastAPCA('white', backgroundColor));
    const onBlack = Math.abs(contrastAPCA('black', backgroundColor));
    return onWhite > onBlack ? 'white' : 'black';
};
