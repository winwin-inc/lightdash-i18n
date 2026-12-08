/** HTML 文本节点转义：& < >（引号在文本节点里没有语义，保留原样，与常见 markdown 渲染器一致） */
export const escapeHtml = (value: unknown): string =>
    String(value ?? '').replace(/[&<>]/g, (char) => {
        switch (char) {
            case '&':
                return '&amp;';
            case '<':
                return '&lt;';
            case '>':
                return '&gt;';
            default:
                return char;
        }
    });

/** HTML 属性值转义（双引号属性）：在文本转义基础上再转义引号 */
export const escapeAttr = (value: unknown): string =>
    escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** CSS 值转义：只允许字母数字、空白与少量符号，其余按 CSS 十六进制转义 */
export const escapeCssValue = (value: string): string =>
    value.replace(/[^a-zA-Z0-9_\-.,%#()'"/ ]/g, (char) =>
        Array.from(char)
            .map((code) => `\\${code.codePointAt(0)!.toString(16)} `)
            .join(''),
    );
