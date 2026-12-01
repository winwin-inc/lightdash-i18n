import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * 入口契约（设计稿 §8）：跑**构建后的 dist**，验证真实进程的 stdout/stderr/退出码。
 * 未构建时跳过（`pnpm -F msy-x-cli build` 后自动生效），避免 node:test 与进程内
 * stdout 捕获冲突（捕获会打断 reporter）。
 */
const DIST = path.join(__dirname, '..', 'dist', 'index.js');

const run = (args: string[]) => {
    const result = spawnSync(process.execPath, [DIST, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    return {
        code: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    };
};

const skipIfNotBuilt = (t: { skip: (msg?: string) => void }): boolean => {
    if (!existsSync(DIST)) {
        t.skip('dist/index.js 不存在：先执行 pnpm -F msy-x-cli build');
        return true;
    }
    return false;
};

const runWithEnv = (args: string[], env: NodeJS.ProcessEnv) => {
    const result = spawnSync(process.execPath, [DIST, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        // 防 127.0.0.1:9（discard）意外可达时挂死测试进程：失败优于 hang
        timeout: 20_000,
        env: { ...process.env, ...env },
    });
    return {
        code: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    };
};

// 隔离配置放系统临时目录：不落在包目录（避免 chmod 0700 副作用与未 ignore 的残留）
const isolatedConfig = path.join(os.tmpdir(), `msy-x-contract-${process.pid}.yaml`);

test('裸执行打印帮助并退 0', (t) => {
    if (skipIfNotBuilt(t)) return;
    const { code, stdout } = run([]);

    assert.equal(code, 0);
    assert.match(stdout, /Usage: msy-x/);
});

test('未知子命令退 2，stderr 只有单行 JSON（无 commander 文案）', (t) => {
    if (skipIfNotBuilt(t)) return;
    const { code, stderr } = run(['bogus']);

    assert.equal(code, 2);
    const lines = stderr.trim().split('\n');
    assert.equal(lines.length, 1, `stderr 应为单行：${stderr}`);
    const parsed = JSON.parse(lines[0]) as {
        error: { code: string; message: string };
    };
    assert.equal(parsed.error.code, 'USAGE');
    assert.match(parsed.error.message, /unknown command/);
    assert.doesNotMatch(stderr, /^error:/m);
});

test('--version 单行输出 msy-x <semver>（连接器版本检查依赖）', (t) => {
    if (skipIfNotBuilt(t)) return;
    const { code, stdout } = run(['--version']);

    assert.equal(code, 0);
    assert.match(stdout.trim(), /^msy-x \d+\.\d+\.\d+/);
});

test('缺少必填选项退 2 且 stderr 为 JSON（带可执行 hint）', (t) => {
    if (skipIfNotBuilt(t)) return;
    const { code, stderr } = run(['dashboards', 'list']);

    assert.equal(code, 2);
    const lines = stderr.trim().split('\n');
    assert.equal(lines.length, 1, `stderr 应为单行：${stderr}`);
    const parsed = JSON.parse(lines[0]) as {
        error: { code: string; hint: string | null };
    };
    assert.equal(parsed.error.code, 'USAGE');
    assert.match(parsed.error.hint ?? '', /--type dashboard/);
});

/* Windows 传参链路（2026-12-01 验收第 3 项）：PowerShell 5.1 直接调用、Node
 * spawn(.cmd, {shell:true}) 都会剥掉参数里的双引号并丢掉空串参数；CLI 不能还原，
 * 但要 (1) 接受 shell-proof 写法 (2) 对已损坏的输入指路而不是只说“不是合法 JSON” */

test('--filters-json 单引号 JSON（shell-proof 写法）正常进入请求', (t) => {
    if (skipIfNotBuilt(t)) return;
    const { code, stdout, stderr } = runWithEnv(
        [
            '--site', 'x', '--json', '--dry-run',
            'query', '-e', 'example',
            '--filters-json', "{'dimensions':[{'fieldId':'cls_4','operator':'equals','values':['即饮茶']}],'metrics':[]}",
            '--filter', 'month=202603',
        ],
        { MSY_X_CONFIG: isolatedConfig },
    );
    assert.equal(code, 0, `stderr: ${stderr}`);
    const parsed = JSON.parse(stdout.trim()) as {
        args: { filters: { dimensions: unknown[]; metrics: unknown[] } };
    };
    assert.deepEqual(parsed.args.filters.dimensions, [
        { fieldId: 'cls_4', operator: 'equals', values: ['即饮茶'] },
        { fieldId: 'month', operator: 'equals', values: ['202603'] },
    ]);
    assert.deepEqual(parsed.args.filters.metrics, []);
});

test('--metrics= 是空指标数组的 shell-proof 写法（空串参数会被部分 shell 丢掉）', (t) => {
    if (skipIfNotBuilt(t)) return;
    const { code, stdout } = runWithEnv(
        ['--site', 'x', '--json', '--dry-run', 'query', '-e', 'example', '--dimensions', 'a', '--metrics='],
        { MSY_X_CONFIG: isolatedConfig },
    );
    assert.equal(code, 0);
    assert.deepEqual((JSON.parse(stdout.trim()) as { args: { metrics: unknown } }).args.metrics, []);
});

test('--filters-json 双引号被 shell 吞掉：exit 2 且 hint 指路（单引号 JSON / --file / --%）', (t) => {
    if (skipIfNotBuilt(t)) return;
    // PowerShell 5.1 直接调用 / Node spawn shell:true 的真实到达形态：{"a":1} → {a:1}
    const { code, stderr } = runWithEnv(
        [
            '--site', 'x', '--json', '--dry-run',
            'query', '-e', 'example', '--filters-json', '{dimensions:[{fieldId:a}],metrics:[]}',
        ],
        { MSY_X_CONFIG: isolatedConfig },
    );
    assert.equal(code, 2, `应为 USAGE(2)，实际 ${code}；stderr: ${stderr}`);
    const parsed = JSON.parse(stderr.trim()) as {
        error: { code: string; message: string; hint: string };
    };
    assert.equal(parsed.error.code, 'USAGE');
    assert.equal(parsed.error.message, '--filters-json 不是合法 JSON');
    assert.match(parsed.error.hint, /双引号/);
    assert.match(parsed.error.hint, /单引号/);
    assert.match(parsed.error.hint, /--file/);
});

test('auth status 未登录也退 0 且首键是 logged_in（连接器正则依赖）', (t) => {
    if (skipIfNotBuilt(t)) return;
    const result = spawnSync(
        process.execPath,
        [DIST, 'auth', 'status'],
        {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                ...process.env,
                MSY_X_CONFIG: path.join(__dirname, '..', '.tmp-none.yaml'),
            },
        },
    );

    assert.equal(result.status, 0);
    const parsed = JSON.parse(result.stdout.trim()) as Record<string, unknown>;
    assert.equal(Object.keys(parsed)[0], 'logged_in');
    assert.equal(parsed.logged_in, false);
    assert.match(result.stdout, /"logged_in"\s*:\s*false/);
});

test('auth login 对不可达站点：exit 6 + stderr 单行 JSON（悬空拒绝不崩溃，守护退出码契约）', (t) => {
    if (skipIfNotBuilt(t)) return;
    const { code, stderr } = runWithEnv(
        [
            '--site',
            'http://127.0.0.1:9/api/v1/mcp',
            'auth',
            'login',
            '--no-browser',
            '--timeout',
            '2000',
        ],
        { MSY_X_CONFIG: isolatedConfig },
    );

    // 修复前：DCR 失败 → finally close() reject 无人 await 的 codePromise
    // → unhandledRejection 以 exit 1 + 堆栈覆盖契约（0.3.0 修复，此用例防回归）
    assert.equal(code, 6, `应为 NETWORK(6)，实际 ${code}；stderr: ${stderr}`);
    const lines = stderr.trim().split('\n');
    assert.equal(lines.length, 1, `stderr 应为单行 JSON：${stderr}`);
    const parsed = JSON.parse(lines[0]) as {
        error: { code: string; message: string };
    };
    assert.equal(parsed.error.code, 'NETWORK');
    // 文案兼容两条失败路径：正常走 DCR（动态注册失败）；
    // WSL 无浏览器时降级扫码（申请设备码失败）。退出码与 code 不变
    assert.match(parsed.error.message, /动态注册客户端失败|申请设备码失败/);
    t.after(() => {
        rmSync(isolatedConfig, { force: true });
    });
});

test('query --metrics 缺值：exit 2 + stderr 单行 JSON(USAGE)，不产出请求（0.3.2 修复）', (t) => {
    if (skipIfNotBuilt(t)) return;
    // 修复前：commander 把下一个选项当成值 → metrics=["--filter"]，且 exit 0 带着变形参数查数
    const { code, stdout, stderr } = runWithEnv(
        [
            '--site', 'x', '--json', '--dry-run',
            'query', '-e', 'example', '--metrics', '--filter', 'cls_4=即饮茶',
        ],
        { MSY_X_CONFIG: isolatedConfig },
    );
    assert.equal(code, 2, `应为 USAGE(2)，实际 ${code}；stderr: ${stderr}`);
    assert.doesNotMatch(stdout, /\{"tool":/, '缺值时不得产出请求');
    const lines = stderr.trim().split('\n');
    assert.equal(lines.length, 1, `stderr 应为单行 JSON：${stderr}`);
    const parsed = JSON.parse(lines[0]) as {
        error: { code: string; message: string; hint: string };
    };
    assert.equal(parsed.error.code, 'USAGE');
    assert.match(parsed.error.message, /--metrics 缺少参数值/);
    assert.match(parsed.error.message, /"--filter"/);
    assert.match(parsed.error.hint, /去掉 --metrics/);
});

test('query 重复 --filter：全部进入请求（0.3.2 修复，修复前只剩最后一个）', (t) => {    if (skipIfNotBuilt(t)) return;
    const { code, stdout } = runWithEnv(
        [
            '--site', 'x', '--json', '--dry-run',
            'query', '-e', 'example',
            '--filter', 'cls_4=即饮茶', '--filter', 'month=202603',
        ],
        { MSY_X_CONFIG: isolatedConfig },
    );
    assert.equal(code, 0);
    const parsed = JSON.parse(stdout.trim()) as {
        args: { filters: { dimensions: Array<{ fieldId: string; values: string[] }> } };
    };
    assert.deepEqual(parsed.args.filters.dimensions, [
        { fieldId: 'cls_4', operator: 'equals', values: ['即饮茶'] },
        { fieldId: 'month', operator: 'equals', values: ['202603'] },
    ]);
});
