/**
 * markdown → HTML 片段（不新增依赖）。对应前端 fe/components/DashboardTiles/DashboardMarkdownTile.tsx：
 * `@uiw/react-markdown-preview` + remark-gfm + rehype-raw（原始 HTML 透传）+ rehype-external-links
 * （target=_blank），单换行 = <br>，14px。
 *
 * 实现 GFM 子集：标题 / 加粗 / 斜体 / 删除线 / 有序无序列表 / 表格 / 链接 / 图片 / 行内代码 /
 * 围栏代码块 / 引用 / 分割线 / 自动链接；原始 HTML 透传但剥掉 <script>/<style>/<iframe> 等危险标签、
 * on* 属性与 javascript: 链接（HTML 注释整体丢弃）。
 */
import { escapeAttr, escapeHtml } from '../utils/html';
import type { HtmlBuildResult } from './table';
import type { Context, Size } from '../contract';

const MARKDOWN_CSS = `
.ldr-markdown{line-height:1.6;word-wrap:break-word}
.ldr-markdown h1,.ldr-markdown h2,.ldr-markdown h3,.ldr-markdown h4,.ldr-markdown h5,.ldr-markdown h6{margin:0 0 .6em;font-weight:600;line-height:1.3}
.ldr-markdown h1{font-size:1.6em}.ldr-markdown h2{font-size:1.4em}.ldr-markdown h3{font-size:1.2em}.ldr-markdown h4{font-size:1.05em}
.ldr-markdown p{margin:0 0 .8em}
.ldr-markdown a{color:#1c7ed6;text-decoration:none}
.ldr-markdown a:hover{text-decoration:underline}
.ldr-markdown code{padding:.15em .35em;border-radius:3px;background:#f1f3f5;font-family:Menlo,Consolas,monospace;font-size:.92em}
.ldr-markdown pre{padding:10px 12px;border-radius:4px;background:#f8f9fa;overflow:auto;margin:0 0 .8em}
.ldr-markdown pre code{padding:0;background:none;font-size:.9em;white-space:pre}
.ldr-markdown ul,.ldr-markdown ol{margin:0 0 .8em;padding-left:1.6em}
.ldr-markdown li+li{margin-top:.15em}
.ldr-markdown blockquote{margin:0 0 .8em;padding:0 .8em;border-left:3px solid #dee2e6;color:#868e96}
.ldr-markdown hr{border:0;border-top:1px solid #dee2e6;margin:1em 0}
.ldr-markdown img{max-width:100%;height:auto}
.ldr-markdown table{border-collapse:collapse;margin:0 0 .8em;display:block;overflow:auto;width:max-content;max-width:100%}
.ldr-markdown th,.ldr-markdown td{border:1px solid #dee2e6;padding:6px 10px}
.ldr-markdown th{background:#f8f9fa;font-weight:600}
.ldr-markdown del{color:#868e96}
`;

const DANGEROUS_TAGS = new Set([
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'link',
    'meta',
    'base',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'applet',
]);

const DANGEROUS_CONTAINER_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'textarea', 'title']);

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background', 'dynsrc', 'lowsrc']);

const isDangerousUrl = (value: string): boolean =>
    // 去掉空白与控制字符后判断（javascript&#58; / java\nscript: 等变体）
    /^[\s\u0000-\u001f]*j[\s\u0000-\u001f]*a[\s\u0000-\u001f]*v[\s\u0000-\u001f]*a[\s\u0000-\u001f]*s[\s\u0000-\u001f]*c[\s\u0000-\u001f]*r[\s\u0000-\u001f]*i[\s\u0000-\u001f]*p[\s\u0000-\u001f]*t[\s\u0000-\u001f]*:/i.test(
        value,
    ) ||
    /^[\s\u0000-\u001f]*v[\s\u0000-\u001f]*b[\s\u0000-\u001f]*s[\s\u0000-\u001f]*c[\s\u0000-\u001f]*r[\s\u0000-\u001f]*i[\s\u0000-\u001f]*p[\s\u0000-\u001f]*t/i.test(
        value,
    ) ||
    /^[\s\u0000-\u001f]*d[\s\u0000-\u001f]*a[\s\u0000-\u001f]*t[\s\u0000-\u001f]*a[\s\u0000-\u001f]*:/i.test(value);

const decodeBasicEntities = (value: string): string =>
    value
        .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) =>
            String.fromCodePoint(parseInt(hex, 16)),
        )
        .replace(/&#(\d+);?/g, (_, dec: string) =>
            String.fromCodePoint(parseInt(dec, 10)),
        )
        .replace(/&colon;/gi, ':')
        .replace(/&tab;|&newline;/gi, '')
        .replace(/&amp;/gi, '&');

/** 清洗单个 HTML 标签：危险标签丢弃，on* 属性丢弃，javascript:/data: 链接丢弃 */
const sanitizeTag = (raw: string): string => {
    const comment = /^<!--[\s\S]*?-->\s*$/.test(raw);
    if (comment) return '';
    const match = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>$/.exec(raw.trim());
    if (!match) return escapeHtml(raw);
    const [, closing, rawName, attrText, selfClosing] = match;
    const name = rawName.toLowerCase();
    if (DANGEROUS_TAGS.has(name)) return '';
    if (closing) return `</${name}>`;

    const attrs: string[] = [];
    const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_:.:-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m: RegExpExecArray | null = attrRegex.exec(attrText ?? '');
    while (m !== null) {
        // 先推进游标，下面的 continue 才不会跳过推进造成死循环
        const current = m;
        m = attrRegex.exec(attrText ?? '');
        const attrName = current[1]!;
        const value = current[3] ?? current[4] ?? current[5];
        if (/^on/i.test(attrName)) continue;
        if (URL_ATTRS.has(attrName.toLowerCase())) {
            if (value === undefined) continue;
            if (isDangerousUrl(decodeBasicEntities(value))) continue;
        }
        if (value === undefined) {
            attrs.push(attrName);
        } else {
            attrs.push(`${attrName}="${escapeAttr(value)}"`);
        }
    }
    const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    return selfClosing ? `<${name}${attrStr} />` : `<${name}${attrStr}>`;
};

/** 原始 HTML 块清洗：script/style 连内容一起删，其余逐标签清洗 */
const sanitizeHtmlBlock = (html: string): string => {
    const withoutScript = html.replace(
        /<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
        '',
    );
    return withoutScript.replace(
        /<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>/g,
        (tag) => sanitizeTag(tag),
    );
};

// ---------------------------------------------------------------------------
// 行内
// ---------------------------------------------------------------------------

const matchLink = (
    text: string,
    start: number,
): { end: number; label: string; href: string; title: string; image: boolean } | null => {
    const image = text[start] === '!';
    const bracket = image ? start + 1 : start;
    if (text[bracket] !== '[') return null;
    let depth = 0;
    let i = bracket;
    for (; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '\\') {
            i += 1;
            continue;
        }
        if (ch === '[') depth += 1;
        if (ch === ']') {
            depth -= 1;
            if (depth === 0) break;
        }
    }
    if (i >= text.length || text[i + 1] !== '(') return null;
    const close = text.indexOf(')', i + 2);
    if (close === -1) return null;
    const inner = text.slice(i + 2, close);
    const titleMatch = /^(\S+)(?:\s+"([^"]*)")?$/.exec(inner.trim());
    if (!titleMatch) return null;
    return {
        end: close + 1,
        label: text.slice(bracket + 1, i),
        href: titleMatch[1]!,
        title: titleMatch[2] ?? '',
        image,
    };
};

const isWhitespace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);

/** 查找闭合的强调分隔符；要求闭合符前不是空白、后不是字母数字（避免 a*b*c 误判星号） */
const findClosing = (
    text: string,
    from: number,
    delim: string,
): number => {
    for (let i = from; i < text.length; i += 1) {
        if (text[i] === '\\') {
            i += 1;
            continue;
        }
        if (text.startsWith(delim, i)) {
            const before = text[i - 1];
            const after = text[i + delim.length];
            if (!isWhitespace(before) && (delim.length === 2 || !/[A-Za-z0-9]/.test(after ?? ''))) {
                return i;
            }
            i += delim.length - 1;
        }
    }
    return -1;
};

const safeHref = (href: string): string | null => {
    const decoded = decodeBasicEntities(href);
    if (isDangerousUrl(decoded)) return null;
    if (/^\s*data:/i.test(decoded) && !/^data:image\//i.test(decoded)) return null;
    return href;
};

export const renderInline = (text: string): string => {
    let out = '';
    let i = 0;
    while (i < text.length) {
        const ch = text[i]!;

        // 转义
        if (ch === '\\' && /[\\`*_{}[\]()#+\-.!>~|]/.test(text[i + 1] ?? '')) {
            out += escapeHtml(text[i + 1]!);
            i += 2;
            continue;
        }

        // 行内代码
        if (ch === '`') {
            const run = /^`+/.exec(text.slice(i))![0];
            const close = text.indexOf(run, i + run.length);
            if (close !== -1) {
                const code = text.slice(i + run.length, close).replace(/\n/g, ' ');
                out += `<code>${escapeHtml(code)}</code>`;
                i = close + run.length;
                continue;
            }
        }

        // 图片 / 链接
        if (ch === '!' || ch === '[') {
            const link = matchLink(text, i);
            if (link) {
                const href = safeHref(link.href);
                const inner = renderInline(link.label);
                if (link.image) {
                    out += href
                        ? `<img src="${escapeAttr(href)}" alt="${escapeAttr(link.label)}"${
                              link.title ? ` title="${escapeAttr(link.title)}"` : ''
                          } />`
                        : escapeHtml(link.label);
                } else {
                    out += href
                        ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer"${
                              link.title ? ` title="${escapeAttr(link.title)}"` : ''
                          }>${inner}</a>`
                        : inner;
                }
                i = link.end;
                continue;
            }
        }

        // 自动链接 <http://…> / <mail@x>
        if (ch === '<') {
            const auto = /^<([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^>\s]+)>/.exec(text.slice(i));
            if (auto) {
                const href = safeHref(auto[1]!);
                out += href
                    ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(
                          auto[1]!,
                      )}</a>`
                    : escapeHtml(auto[0]);
                i += auto[0].length;
                continue;
            }
            const email = /^<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/.exec(text.slice(i));
            if (email) {
                out += `<a href="mailto:${escapeAttr(email[1]!)}">${escapeHtml(email[1]!)}</a>`;
                i += email[0].length;
                continue;
            }
            // 原始 HTML 标签
            const tag = /^<\/?[a-zA-Z][^>]*>/.exec(text.slice(i));
            if (tag) {
                // script / style / iframe 等容器标签：连内容一起丢弃（与 rehype-raw 丢掉整个元素一致）
                const open = /^<([a-zA-Z][a-zA-Z0-9-]*)\b/.exec(tag[0]);
                if (open && DANGEROUS_CONTAINER_TAGS.has(open[1]!.toLowerCase())) {
                    const closeRe = new RegExp(`<\\/${open[1]!}\\s*>`, 'i');
                    const close = closeRe.exec(text.slice(i + tag[0].length));
                    i = close ? i + tag[0].length + close.index + close[0].length : text.length;
                    continue;
                }
                out += sanitizeTag(tag[0]);
                i += tag[0].length;
                continue;
            }
            if (text.startsWith('<!--', i)) {
                const end = text.indexOf('-->', i + 4);
                i = end === -1 ? text.length : end + 3;
                continue;
            }
            out += escapeHtml(ch);
            i += 1;
            continue;
        }

        // 强调：**bold** / __bold__ / *em* / _em_ / ~~del~~
        if (ch === '~' && text.startsWith('~~', i)) {
            const close = findClosing(text, i + 2, '~~');
            if (close !== -1) {
                out += `<del>${renderInline(text.slice(i + 2, close))}</del>`;
                i = close + 2;
                continue;
            }
        }
        if (ch === '*' || ch === '_') {
            const double = text.startsWith(ch.repeat(2), i);
            const delim = double ? ch.repeat(2) : ch;
            const canOpen = !isWhitespace(text[i + delim.length]) && (ch === '*' || !/[A-Za-z0-9]/.test(text[i - 1] ?? ''));
            if (canOpen) {
                const close = findClosing(text, i + delim.length, delim);
                if (close !== -1) {
                    const inner = renderInline(text.slice(i + delim.length, close));
                    out += double ? `<strong>${inner}</strong>` : `<em>${inner}</em>`;
                    i = close + delim.length;
                    continue;
                }
            }
        }

        out += escapeHtml(ch);
        i += 1;
    }
    return out;
};

// ---------------------------------------------------------------------------
// 块级
// ---------------------------------------------------------------------------

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const THEMATIC = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const HTML_BLOCK_START = /^\s{0,3}<(\/?[a-zA-Z][a-zA-Z0-9-]*|!--)/;

const splitTableRow = (line: string): string[] => {
    let row = line.trim();
    if (row.startsWith('|')) row = row.slice(1);
    if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
    const cells: string[] = [];
    let current = '';
    for (let i = 0; i < row.length; i += 1) {
        if (row[i] === '\\' && row[i + 1] === '|') {
            current += '|';
            i += 1;
        } else if (row[i] === '|') {
            cells.push(current.trim());
            current = '';
        } else {
            current += row[i];
        }
    }
    cells.push(current.trim());
    return cells;
};

const alignOf = (sep: string): string => {
    const s = sep.trim();
    if (s.startsWith(':') && s.endsWith(':')) return 'center';
    if (s.endsWith(':')) return 'right';
    if (s.startsWith(':')) return 'left';
    return '';
};

const renderBlock = (lines: string[]): string => {
    const out: string[] = [];
    let i = 0;
    let paragraph: string[] = [];

    const flushParagraph = () => {
        if (paragraph.length === 0) return;
        // 单个换行 → <br>
        out.push(`<p>${paragraph.map(renderInline).join('<br>\n')}</p>`);
        paragraph = [];
    };

    while (i < lines.length) {
        const line = lines[i]!;

        // 空行
        if (line.trim() === '') {
            flushParagraph();
            i += 1;
            continue;
        }

        // 围栏代码块
        const fence = FENCE.exec(line);
        if (fence) {
            flushParagraph();
            const marker = fence[2]!;
            const lang = fence[3] ?? '';
            const codeLines: string[] = [];
            i += 1;
            while (i < lines.length && !lines[i]!.trim().startsWith(marker)) {
                codeLines.push(lines[i]!);
                i += 1;
            }
            i += 1; // 跳过闭合围栏（或到末尾）
            out.push(
                `<pre><code${lang ? ` class="language-${escapeAttr(lang)}"` : ''}>${escapeHtml(
                    codeLines.join('\n'),
                )}\n</code></pre>`,
            );
            continue;
        }

        // 标题
        const heading = HEADING.exec(line);
        if (heading) {
            flushParagraph();
            const level = heading[1]!.length;
            out.push(`<h${level}>${renderInline(heading[2]!)}</h${level}>`);
            i += 1;
            continue;
        }

        // 分割线
        if (THEMATIC.test(line)) {
            flushParagraph();
            out.push('<hr />');
            i += 1;
            continue;
        }

        // 引用
        if (/^\s{0,3}>/.test(line)) {
            flushParagraph();
            const quote: string[] = [];
            while (i < lines.length && /^\s{0,3}>/.test(lines[i]!)) {
                quote.push(lines[i]!.replace(/^\s{0,3}> ?/, ''));
                i += 1;
            }
            out.push(`<blockquote>${renderBlock(quote)}</blockquote>`);
            continue;
        }

        // 表格：当前行含 |，下一行是分隔行
        if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
            flushParagraph();
            const header = splitTableRow(line);
            const aligns = splitTableRow(lines[i + 1]!).map(alignOf);
            const body: string[][] = [];
            i += 2;
            while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim() !== '') {
                body.push(splitTableRow(lines[i]!));
                i += 1;
            }
            const cell = (content: string, index: number, tag: 'th' | 'td') => {
                const align = aligns[index] ?? '';
                return `<${tag}${align ? ` style="text-align:${align}"` : ''}>${renderInline(
                    content,
                )}</${tag}>`;
            };
            const head = header.map((c, idx) => cell(c, idx, 'th')).join('');
            const rowsHtml = body
                .map((r) => `<tr>${header.map((_, idx) => cell(r[idx] ?? '', idx, 'td')).join('')}</tr>`)
                .join('');
            out.push(
                `<table><thead><tr>${head}</tr></thead><tbody>${rowsHtml}</tbody></table>`,
            );
            continue;
        }

        // 列表
        const listItem = LIST_ITEM.exec(line);
        if (listItem) {
            flushParagraph();
            const ordered = /\d/.test(listItem[2]![0]!);
            const baseIndent = listItem[1]!.length;
            const items: string[][] = [];
            while (i < lines.length) {
                const m = LIST_ITEM.exec(lines[i]!);
                if (!m || m[1]!.length !== baseIndent) break;
                const content = [m[3]!];
                const contentIndent = m[1]!.length + m[2]!.length + 1;
                i += 1;
                // 续行：缩进 >= 内容缩进 的非空行，或空行后跟缩进行
                while (i < lines.length) {
                    const next = lines[i]!;
                    if (next.trim() === '') {
                        // 列表项之间允许一个空行（loose list），但遇到下一个同级项则结束
                        if (i + 1 < lines.length) {
                            const nm = LIST_ITEM.exec(lines[i + 1]!);
                            if (nm && nm[1]!.length <= baseIndent) break;
                            if (lines[i + 1]!.length - lines[i + 1]!.trimStart().length < contentIndent) break;
                        }
                        content.push('');
                        i += 1;
                        continue;
                    }
                    const indent = next.length - next.trimStart().length;
                    if (indent < contentIndent && !FENCE.test(next)) break;
                    content.push(' '.repeat(Math.max(0, indent - contentIndent)) + next.trimStart());
                    i += 1;
                }
                items.push(content);
            }
            const tag = ordered ? 'ol' : 'ul';
            const loose = items.some((item) => item.some((l) => l.trim() === ''));
            // 紧凑列表（项之间没有空行）里段落不加 <p>（与 GFM / remark 的 tight / loose 行为一致）
            const unwrapParagraphs = (html: string) =>
                html.replace(/<p>([\s\S]*?)<\/p>/g, '$1');
            const html = items
                .map((item) => {
                    const trimmed = [...item];
                    while (trimmed.length > 0 && trimmed[trimmed.length - 1]!.trim() === '') trimmed.pop();
                    const rendered = renderBlock(trimmed);
                    return `<li>${loose ? rendered : unwrapParagraphs(rendered)}</li>`;
                })
                .join('');
            out.push(`<${tag}>${html}</${tag}>`);
            continue;
        }

        // HTML 块：以标签开头，到空行结束
        if (HTML_BLOCK_START.test(line)) {
            flushParagraph();
            const block: string[] = [line];
            i += 1;
            while (i < lines.length && lines[i]!.trim() !== '' && !FENCE.test(lines[i]!)) {
                block.push(lines[i]!);
                i += 1;
            }
            out.push(sanitizeHtmlBlock(block.join('\n')));
            continue;
        }

        paragraph.push(line.trim());
        i += 1;
    }
    flushParagraph();
    return out.join('\n');
};

export const renderMarkdown = ({
    markdown,
    context,
    size,
}: {
    markdown: string;
    context: Required<Context>;
    size: Size;
}): HtmlBuildResult => {
    const normalized = markdown.replace(/\r\n?/g, '\n');
    const body = renderBlock(normalized.split('\n'));
    const html = [
        `<div class="ldr-markdown" style="width:${size.width}px;font-family:${escapeAttr(
            context.fontFamily || 'Inter, sans-serif',
        )};font-size:14px;color:#1c2127">`,
        `<style>${MARKDOWN_CSS.trim()}</style>`,
        body,
        '</div>',
    ].join('');
    return { html, height: size.height, degraded: [], warnings: [] };
};
