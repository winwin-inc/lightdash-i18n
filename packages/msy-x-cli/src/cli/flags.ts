import { CliError } from './errors';

/**
 * commander 否定选项（`--no-x`）的读取。
 *
 * commander 把 `--no-browser` 记成 **`browser: false`**（未传时是 `browser: true`），
 * 而不是 `noBrowser: true`。直接读 `opts.noBrowser` 永远是 undefined，
 * `--no-browser` 会被静默忽略：URL 不打印、还照样去拉浏览器，
 * 用户只能看到一句“等待浏览器授权超时”。
 */

/** 是否传了 `--no-browser`（兼容将来改成非否定选项的 `noBrowser: true`） */
export const readNoBrowser = (opts: Record<string, unknown>): boolean =>
    opts.browser === false || opts.noBrowser === true;

/**
 * JSON flag 文本“像被 shell 吞掉了双引号”的特征：有对象/键值结构却一个 `"` 都没有。
 * Windows 上 PowerShell 5.1 直接调用、以及 Node `spawn(..., { shell: true })` 调 .cmd
 * shim，都会把参数里的 `"` 剥掉，`{"a":1}` 到 CLI 时已是 `{a:1}`。
 */
export const looksLikeShellStrippedQuotes = (raw: string): boolean =>
    !raw.includes('"') && raw.includes('{') && raw.includes(':');

/** 上述场景的针对性 hint（替代干巴巴的“不是合法 JSON”） */
export const shellStrippedQuotesHint = (flag: string): string =>
    `${flag} 里没有任何双引号，疑似被 shell 吞掉（PowerShell 5.1 直接调用、Node spawn `
    + 'shell:true 调 .cmd 都会这样）。请改写为单引号 JSON（如 {\'a\':1}，cmd / '
    + 'shell:true 下不会被剥）；或改用 --file 传 JSON 文件；'
    + '或在 PowerShell 中用 --% 停止解析并转义成 "{\\"a\\":1}"';

/**
 * 单引号 JSON（`{'a':1}`）是给程序调用方的 shell-proof 写法：cmd.exe、Node
 * `spawn(.cmd, { shell: true })`、PowerShell 5.1 都不会剥单引号（双引号会）。
 * 只在标准解析失败、且文本“只有单引号没有双引号”时尝试。单引号写法没有转义，
 * 含 `\'` 的输入直接放弃（否则 `it\'s` 会被“幽灵转换”成 `it"s`，语义变了却无告警）；
 * 含撇号的值（`{'name':'O'Neil'}`）转换后不是合法 JSON，按非法报错，不会猜。
 */
const looksLikeSingleQuotedJson = (raw: string): boolean =>
    !raw.includes('"') && raw.includes("'") && !raw.includes("\\'");

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** 单引号写法本身解析失败时的 hint（别再让用户“改写成单引号”） */
const singleQuotedJsonInvalidHint = (flag: string): string =>
    `${flag} 是单引号写法的 JSON 但无法解析：单引号写法没有转义，值里不能含撇号（如 O'Neil），`
    + '也不能有尾逗号等非标准语法；请改用双引号 JSON（--file 传文件，或 PowerShell 用 --% 停止解析）';

/**
 * 命令行 JSON flag → 对象（`--filters-json` / `call --args` 共用）。
 * 非法 JSON 报 USAGE，hint 按成因区分；不是对象也报 USAGE。
 */
export const parseJsonObjectFlag = (
    raw: string,
    flag: string,
    invalidMessage: string,
    example: string,
): Record<string, unknown> => {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        if (looksLikeSingleQuotedJson(raw)) {
            let converted: unknown;
            try {
                converted = JSON.parse(raw.replace(/'/g, '"'));
            } catch {
                // 转换后仍不是合法 JSON：落到下面按成因给 hint
                converted = undefined;
            }
            if (isJsonObject(converted)) return converted;
            if (converted !== undefined) {
                throw new CliError({
                    code: 'USAGE',
                    message: `${flag} 必须是 JSON 对象（不能是数组或标量）`,
                });
            }
        }
        let hint = example;
        if (raw.includes("'")) {
            hint = singleQuotedJsonInvalidHint(flag);
        } else if (looksLikeShellStrippedQuotes(raw)) {
            hint = shellStrippedQuotesHint(flag);
        }
        throw new CliError({ code: 'USAGE', message: invalidMessage, hint, cause: error });
    }
    if (!isJsonObject(parsed)) {
        throw new CliError({
            code: 'USAGE',
            message: `${flag} 必须是 JSON 对象（不能是数组或标量）`,
        });
    }
    return parsed;
};
