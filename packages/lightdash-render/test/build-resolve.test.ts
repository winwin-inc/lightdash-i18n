/**
 * `scripts/build.mjs` 的依赖解析必须与安装布局无关（正常 pnpm install / 共享 node_modules 软链的 worktree
 * 构建出同一份产物）。2026-12-10 之前它按「谁先命中」返回不同入口：`require.resolve` 给的是 CJS 的 main
 *（echarts → dist/echarts.js），store 扫描给的是 index.js；软链路径不 realpath 还会让同一文件被打两份。
 */
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const buildModuleUrl = path.join(here, '..', 'scripts', 'build.mjs');

const loadResolve = async () => {
    // 非字面量 specifier：脚本没有类型声明，这里只当它导出 resolveWorkspaceDep(string) → string | null
    const mod: { resolveWorkspaceDep?: (specifier: string) => string | null } = await import(buildModuleUrl);
    assert.equal(typeof mod.resolveWorkspaceDep, 'function');
    return mod.resolveWorkspaceDep as (specifier: string) => string | null;
};

test('resolveWorkspaceDep：入口统一取包根目录的 index.js，而不是 require.resolve 给的 CJS main', async () => {
    const resolve = await loadResolve();
    const cases: Array<[string, string]> = [
        ['echarts', '/echarts/index.js'],
        ['vega', '/vega/index.js'],
        ['vega-lite', '/vega-lite/build/index.js'],
        ['zod/v3', '/zod/v3/index.js'],
        ['echarts/package.json', '/echarts/package.json'],
        // 子路径是文件（不带扩展名）时按 .js 解析，不能拿入口文件去拼
        ['react-dom/client', '/react-dom/client.js'],
        ['react/jsx-runtime', '/react/jsx-runtime.js'],
        ['dayjs/locale/zh-cn', '/dayjs/locale/zh-cn.js'],
        ['lodash/uniq', '/lodash/uniq.js'],
    ];
    for (const [specifier, suffix] of cases) {
        const resolved = resolve(specifier);
        assert.ok(resolved, `无法解析 ${specifier}`);
        assert.ok(resolved.replaceAll('\\', '/').endsWith(suffix), `${specifier} -> ${resolved}`);
    }
});

test('resolveWorkspaceDep：返回真实路径（同一文件不会被当成两个模块）', async () => {
    const resolve = await loadResolve();
    for (const specifier of ['echarts', 'vega', 'zod/v3', 'react-dom/client', 'lodash/uniq']) {
        const resolved = resolve(specifier);
        assert.ok(resolved, `无法解析 ${specifier}`);
        assert.equal(realpathSync(resolved), resolved, `${specifier} 不是 realpath：${resolved}`);
    }
});
