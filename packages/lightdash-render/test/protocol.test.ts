/**
 * 批量协议：通过 CLI（tsx 直跑 src/cli.ts）验证 stdin JSON → stdout 单个 JSON、退出码 0/2/5、
 * 图表级错误不中断批量、stdout 没有多余输出。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRenderResponse, type RenderResponse, type RenderChartResult } from '../src/contract';
import { FIXTURES, ERROR_FIXTURES, REAL_FIXTURES } from './fixtures';

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 版本以 package.json 为准（发版时只改一处）
const PKG_VERSION: string = JSON.parse(
    readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8'),
).version;
const BUNDLE = path.join(PKG_DIR, 'dist', 'lightdash-render.mjs');
const useBundle = process.env.LIGHTDASH_RENDER_TEST_BUNDLE === '1';
const hasBundle = existsSync(BUNDLE);
const CLI_ARGS = useBundle && hasBundle
    ? [BUNDLE]
    : ['--no-warnings', '--import', 'tsx', path.join(PKG_DIR, 'src', 'cli.ts')];

const runCli = (input: string, extraArgs: string[] = []) => {
    const result = spawnSync(process.execPath, [...CLI_ARGS, ...extraArgs], {
        cwd: PKG_DIR,
        input,
        encoding: 'utf8',
        timeout: 120_000,
    });
    // tsx 直跑源码时 Node ≥22 会打几条 (node:…) 诊断（module.register 弃用、@lightdash/common dist 的
    // MODULE_TYPELESS_PACKAGE_JSON），都来自加载器而不是渲染器；bundle 路径没有这些输出
    const stderr = result.stderr
        .split('\n')
        .filter((line) => line !== '' && !/^\((node:\d+\)|Use `node --trace-deprecation)/.test(line))
        .join('\n');
    return {
        status: result.status,
        stdout: result.stdout,
        stderr,
    };
};

test('protocol: 合法批量 → 退出码 0，stdout 恰好一行 JSON，响应符合契约', () => {
    const charts = Object.values(FIXTURES).slice(0, 6).flatMap((r) => r.charts);
    const request = { version: 1, charts };
    const { status, stdout, stderr } = runCli(JSON.stringify(request));
    assert.equal(status, 0, stderr);
    // stdout 只有响应：整个输出就是一个 JSON 文档（无换行、无日志）
    assert.equal(stdout.trimEnd().split('\n').length, 1, `stdout 有多行:\n${stdout.slice(0, 500)}`);
    const response = JSON.parse(stdout) as RenderResponse;
    assert.equal(validateRenderResponse(response), null);
    assert.equal(response.charts.length, 6);
    response.charts.forEach((chart) => assert.equal(chart.error, null, chart.id));
    assert.equal(response.renderer.name, 'lightdash-render');
    assert.equal(response.renderer.version, PKG_VERSION);
    assert.match(response.renderer.echarts, /^6\./);
    assert.match(response.renderer.common ?? '', /^\d+\.\d+\.\d+$/);
});

test('protocol: custom（Vega-Lite）走 CLI → kind vega-spec，body 是归一化 spec 的 JSON', () => {
    const request = {
        version: 1,
        charts: [
            ...FIXTURES['custom-single-view']!.charts,
            ...ERROR_FIXTURES['custom-invalid-json']!.charts,
            ...REAL_FIXTURES['custom-02026']!.charts,
        ],
    };
    const { status, stdout, stderr } = runCli(JSON.stringify(request));
    assert.equal(status, 0, stderr);
    assert.equal(stdout.trimEnd().split('\n').length, 1, `stdout 有多行:\n${stdout.slice(0, 500)}`);
    const response = JSON.parse(stdout) as RenderResponse;
    assert.equal(validateRenderResponse(response), null);
    const [single, invalid, real] = response.charts as Array<RenderChartResult & { kind: string; body: string }>;
    assert.equal(single!.kind, 'vega-spec');
    assert.equal(single!.error, null);
    assert.equal(JSON.parse(single!.body).width, 640);
    assert.equal(invalid!.error?.code, 'INVALID_CHART');
    assert.equal(real!.kind, 'vega-spec');
    assert.equal(JSON.parse(real!.body).vconcat.length, 2);
    // stdout 恰好是响应 JSON：spec body 里的换行 / 引号都已转义
    assert.equal(JSON.parse(stdout).charts.length, 3);
});

test('protocol: 一个 chart 失败不影响其它 chart（图表级错误进 charts[].error）', () => {
    const request = {
        version: 1,
        charts: [
            ...FIXTURES['pie-donut']!.charts,
            ...ERROR_FIXTURES['cartesian-empty']!.charts,
            ...ERROR_FIXTURES['cartesian-unknown-type']!.charts,
            ...ERROR_FIXTURES['cartesian-no-rows']!.charts,
            ...ERROR_FIXTURES['pie-missing-metric']!.charts,
            ...FIXTURES['table-basic']!.charts,
        ],
    };
    const { status, stdout } = runCli(JSON.stringify(request));
    assert.equal(status, 0);
    const response = JSON.parse(stdout) as RenderResponse;
    assert.equal(response.charts.length, 6);
    assert.equal(response.charts[0]!.error, null);
    assert.equal(response.charts[1]!.error?.code, 'EMPTY_RENDER');
    assert.equal(response.charts[2]!.error?.code, 'INVALID_CHART');
    // 没有行不是渲染错误：NO_DATA（Python 侧据此出「无数据」占位）
    assert.equal(response.charts[3]!.error?.code, 'NO_DATA');
    assert.match(response.charts[3]!.error?.message ?? '', /结果为空/);
    assert.equal(response.charts[4]!.error?.code, 'MISSING_FIELD');
    assert.equal(response.charts[5]!.error, null);
    assert.equal(response.charts[5]!.kind, 'html');
});

test('protocol: 非法 JSON → 退出码 2，stderr 一行 JSON（INVALID_JSON）', () => {
    const { status, stdout, stderr } = runCli('{"version":1,');
    assert.equal(status, 2);
    assert.equal(stdout, '');
    const lines = stderr.trimEnd().split('\n');
    assert.equal(lines.length, 1, stderr);
    const payload = JSON.parse(lines[0]!) as { error: { code: string; message: string } };
    assert.equal(payload.error.code, 'INVALID_JSON');
    assert.ok(payload.error.message.length > 0);
});

test('protocol: 不符合 schema → 退出码 2，details 指出字段路径', () => {
    const { status, stdout, stderr } = runCli(
        JSON.stringify({ version: 1, charts: [{ id: 'x', type: 'pie', size: { width: 0, height: 10 }, context: {} }] }),
    );
    assert.equal(status, 2);
    assert.equal(stdout, '');
    const payload = JSON.parse(stderr.trim()) as {
        error: { code: string; details?: string[] };
    };
    assert.equal(payload.error.code, 'INVALID_REQUEST');
    assert.ok(payload.error.details?.some((d) => d.includes('charts.0.size.width')));
    assert.ok(payload.error.details?.some((d) => d.includes('charts.0.chart')));
    assert.ok(payload.error.details?.some((d) => d.includes('charts.0.results')));
});

test('protocol: 空 stdin → 退出码 2', () => {
    const { status, stderr } = runCli('   \n');
    assert.equal(status, 2);
    assert.equal(JSON.parse(stderr).error.code, 'INVALID_REQUEST');
});

test('protocol: 版本号不对 → 退出码 2', () => {
    const { status, stderr } = runCli(JSON.stringify({ version: 2, charts: [] }));
    assert.equal(status, 2);
    assert.equal(JSON.parse(stderr).error.code, 'INVALID_REQUEST');
});

test('protocol: --version 输出渲染器版本信息', () => {
    const result = runCli('', ['--version']);
    assert.equal(result.status, 0, result.stderr);
    const info = JSON.parse(result.stdout) as { name: string; version: string; echarts: string };
    assert.equal(info.name, 'lightdash-render');
    assert.equal(info.version, PKG_VERSION);
    assert.match(info.echarts, /^6\./);
});
