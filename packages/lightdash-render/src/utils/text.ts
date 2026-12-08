/**
 * 文本测宽的离线近似。前端用 DOM `<span>`（12px sans-serif）测量（useEchartsCartesianConfig.ts
 * `calculateWidthText`），SSR 没有 DOM，这里按 zrender 内置宽度表的口径估算：
 * ASCII / 拉丁字符约 0.55em，CJK 与全角约 1em。
 */
export const estimateTextWidth = (
    text: string | undefined,
    fontSize: number = 12,
): number => {
    if (!text) return 0;
    let em = 0;
    for (const char of Array.from(text)) {
        const code = char.codePointAt(0) ?? 0;
        if (code === 0) continue;
        const isWide =
            (code >= 0x1100 && code <= 0x115f) ||
            (code >= 0x2e80 && code <= 0xa4cf) ||
            (code >= 0xac00 && code <= 0xd7a3) ||
            (code >= 0xf900 && code <= 0xfaff) ||
            (code >= 0xfe30 && code <= 0xfe4f) ||
            (code >= 0xff00 && code <= 0xff60) ||
            (code >= 0xffe0 && code <= 0xffe6);
        em += isWide ? 1 : char === ' ' ? 0.3 : 0.55;
    }
    return Math.ceil(em * fontSize);
};
