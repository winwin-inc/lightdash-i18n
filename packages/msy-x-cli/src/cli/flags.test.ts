import assert from 'node:assert/strict';
import test from 'node:test';
import { Command } from 'commander';
import { CliError } from './errors';
import {
    looksLikeShellStrippedQuotes,
    parseJsonObjectFlag,
    readNoBrowser,
} from './flags';

/**
 * `--no-browser` 的解析回归：commander 把否定选项记成 `browser: false`，
 * 早期实现读的是 `opts.noBrowser`，导致该 flag 静默失效（URL 不打印、
 * 照样去拉浏览器，用户只看到“等待浏览器授权超时”）。
 */

const parseNoBrowser = (argv: string[]): boolean => {
    const cmd = new Command();
    cmd.exitOverride();
    cmd.option('--no-browser', '不拉起浏览器，只打印授权 URL');
    cmd.option('--timeout <ms>', '等待超时');
    cmd.parse(argv, { from: 'user' });

    return readNoBrowser(cmd.opts() as Record<string, unknown>);
};

test('readNoBrowser：commander 传入 --no-browser 后记成 browser=false，必须识别为 true', () => {
    assert.equal(parseNoBrowser(['node', 'msy-x', 'login', '--no-browser']), true);
});

test('readNoBrowser：没传 --no-browser 时为 false（commander 缺省 browser=true）', () => {
    assert.equal(parseNoBrowser(['node', 'msy-x', 'login', '--timeout', '5000']), false);
});

test('readNoBrowser：兼容非否定写法 noBrowser=true', () => {
    assert.equal(readNoBrowser({ noBrowser: true }), true);
    assert.equal(readNoBrowser({ noBrowser: false, browser: true }), false);
    assert.equal(readNoBrowser({}), false);
});

/**
 * Windows 传参链路回归（2026-12-01 验收第 3 项）：PowerShell 5.1 直接调用与
 * Node spawn shell:true 调 .cmd 都会剥掉参数里的双引号，`{"a":1}` 到 CLI 已是 `{a:1}`。
 * CLI 无法还原，但必须指路而不是只说“不是合法 JSON”。
 */

test('looksLikeShellStrippedQuotes：有对象结构却无引号才判定，正常 JSON 不误报', () => {
    assert.equal(looksLikeShellStrippedQuotes('{dimensions:[{fieldId:a}],metrics:[]}'), true);
    assert.equal(looksLikeShellStrippedQuotes('{a:1}'), true);
    assert.equal(looksLikeShellStrippedQuotes('{"dimensions":[]}'), false);
    assert.equal(looksLikeShellStrippedQuotes('not json'), false);
    assert.equal(looksLikeShellStrippedQuotes('[1,2]'), false);
});

test('parseJsonObjectFlag：引号被吞 → USAGE 且 hint 指向 --file / --%', () => {
    assert.throws(
        () => parseJsonObjectFlag('{a:1}', '--filters-json', '--filters-json 不是合法 JSON', '例 {...}'),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.equal(error.code, 'USAGE');
            assert.equal(error.message, '--filters-json 不是合法 JSON');
            assert.match(error.hint ?? '', /双引号/);
            assert.match(error.hint ?? '', /--file/);
            assert.match(error.hint ?? '', /--%/);
            return true;
        },
    );
});

test('parseJsonObjectFlag：普通非法 JSON（带引号）保留调用方的示例 hint', () => {
    assert.throws(
        () => parseJsonObjectFlag('{"a":}', '--args', '--args 内容不是合法 JSON', '例 {"table":"orders"}'),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.equal(error.hint, '例 {"table":"orders"}');
            return true;
        },
    );
});

test('parseJsonObjectFlag：合法对象原样返回；数组 / null / 标量 → USAGE', () => {
    assert.deepEqual(parseJsonObjectFlag('{"a":1}', '--args', 'x', 'y'), { a: 1 });
    for (const raw of ['[1]', 'null', '"s"', '1']) {
        assert.throws(
            () => parseJsonObjectFlag(raw, '--args', 'x', 'y'),
            (error: unknown) => error instanceof CliError && error.code === 'USAGE',
            `${raw} 应报 USAGE`,
        );
    }
});

/**
 * 单引号 JSON 兼容：程序调用方走 cmd.exe / Node spawn(.cmd, {shell:true}) /
 * PowerShell 5.1 时，参数里的双引号会被剥掉而单引号不会（2026-12-01 原生 Windows
 * 实测）。只在标准解析失败且“只有单引号”时转换，含撇号的值仍报错，不猜。
 */

test('parseJsonObjectFlag：单引号 JSON 转换后合法即接受（shell-proof 写法）', () => {
    assert.deepEqual(parseJsonObjectFlag("{'a':1}", '--filters-json', 'x', 'y'), { a: 1 });
    assert.deepEqual(
        parseJsonObjectFlag(
            "{'dimensions':[{'fieldId':'cls_4','operator':'equals','values':['即饮茶']}],'metrics':[]}",
            '--filters-json',
            'x',
            'y',
        ),
        {
            dimensions: [
                { fieldId: 'cls_4', operator: 'equals', values: ['即饮茶'] },
            ],
            metrics: [],
        },
    );
});

test('parseJsonObjectFlag：转换后仍非法（值里带撇号）或双单引号混杂 → 不猜，照常报错', () => {
    // 撇号：{'name':'O'Neil'} → {"name":"O"Neil"} 不是合法 JSON
    assert.throws(
        () => parseJsonObjectFlag("{'name':'O'Neil'}", '--args', 'x', 'y'),
        (error: unknown) => error instanceof CliError && error.code === 'USAGE',
    );
    // 混杂：有双引号就不走转换，按原始非法 JSON 报错
    assert.throws(
        () => parseJsonObjectFlag('{"a":\'1\'}', '--args', 'x', 'y'),
        (error: unknown) => error instanceof CliError && error.code === 'USAGE',
    );
});

test('parseJsonObjectFlag：单引号写法本身非法 → hint 指路双引号/--file，而不是让用户再“改写成单引号”', () => {
    for (const raw of ["{'name':'O'Neil'}", "{'a':1,}"]) {
        assert.throws(
            () => parseJsonObjectFlag(raw, '--filters-json', '--filters-json 不是合法 JSON', 'y'),
            (error: unknown) => {
                assert.ok(error instanceof CliError);
                assert.equal(error.message, '--filters-json 不是合法 JSON');
                assert.match(error.hint ?? '', /撇号/);
                assert.match(error.hint ?? '', /双引号/);
                assert.doesNotMatch(error.hint ?? '', /改写为单引号/);
                return true;
            },
            raw,
        );
    }
});

test('parseJsonObjectFlag：含 \' 的单引号输入不做“幽灵转换”（it\'s 不会变成 it"s）', () => {
    assert.throws(
        () => parseJsonObjectFlag("{'a':'it\\'s'}", '--args', 'x', 'y'),
        (error: unknown) => error instanceof CliError && error.code === 'USAGE',
    );
});

test('parseJsonObjectFlag：单引号转换成功但不是对象（如 \'abc\'）→ 报“必须是 JSON 对象”而非“不是合法 JSON”', () => {
    assert.throws(
        () => parseJsonObjectFlag("'abc'", '--filters-json', '--filters-json 不是合法 JSON', 'y'),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.equal(error.code, 'USAGE');
            assert.equal(error.message, '--filters-json 必须是 JSON 对象（不能是数组或标量）');
            return true;
        },
    );
});

test('shellStrippedQuotesHint：指路单引号 JSON / --file / --%', () => {
    assert.throws(
        () => parseJsonObjectFlag('{a:1}', '--filters-json', 'x', 'y'),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.match(error.hint ?? '', /单引号/);
            assert.match(error.hint ?? '', /--file/);
            assert.match(error.hint ?? '', /--%/);
            return true;
        },
    );
});
