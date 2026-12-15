/**
 * `dist/lightdash-filter-bar.js`（筛选控件 bundle）：
 *  - 值形态换算（hub 的 FilterBarItem.value ↔ 控件 rule.values ↔ POST /filters 的 body.filters）；
 *  - i18n key 抽取与语言包子集；
 *  - bundle 能构建：stub 生效、app 级重模块没被带进来、中文翻译无缺失。
 * 浏览器里的真实交互在 lightdash-hub 的 e2e（tests/render/e2e/test_filter_bar.py）里验证。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    fromRuleValues,
    hubValues,
    initialStaged,
    sameValues,
    stagedFromValues,
    toRuleValues,
} from '../src/filter-bar/values';
import { isThenable } from '../src/filter-bar/types';
import type { FilterBarItem } from '../src/filter-bar/types';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');
const root = path.resolve(pkgDir, '..', '..');
const frontendSrc = path.join(root, 'packages', 'frontend', 'src');
// 脚本没有类型声明，用非字面量 specifier 导入（按 any 用）
const load = async (name: string): Promise<any> =>
    import(pathToFileURL(path.join(pkgDir, 'scripts', name)).href);

const item = (overrides: Partial<FilterBarItem>): FilterBarItem => ({
    id: 'r',
    fieldId: 't_f',
    tableName: 't',
    filterType: 'string',
    operator: 'equals',
    ...overrides,
});

test('values：item.value → rule.values（空值一律是空数组）', () => {
    assert.deepEqual(toRuleValues(item({ valueShape: 'multi', value: ['a', 'b'] })), ['a', 'b']);
    assert.deepEqual(toRuleValues(item({ valueShape: 'single', value: 5 })), [5]);
    assert.deepEqual(toRuleValues(item({ valueShape: 'single', value: [7] })), [7]);
    assert.deepEqual(toRuleValues(item({ valueShape: 'single', value: '' })), []);
    assert.deepEqual(toRuleValues(item({ valueShape: 'multi', value: null })), []);
    assert.deepEqual(toRuleValues(item({ valueShape: 'range', value: [1, 2] })), [1, 2]);
    // 只有 settings 的相对日期（inTheCurrent 之类）：不带值
    assert.deepEqual(toRuleValues(item({ valueShape: 'none', value: [3] })), []);
});

test('values：rule.values → hub 的 POST 值，口径同原生 collectFilters()', () => {
    assert.equal(fromRuleValues(item({ valueShape: 'multi' }), []), null);
    assert.deepEqual(fromRuleValues(item({ valueShape: 'multi' }), ['a', '']), ['a']);
    assert.equal(fromRuleValues(item({ valueShape: 'single' }), ['x']), 'x');
    assert.equal(fromRuleValues(item({ valueShape: 'single' }), []), null);
    assert.equal(fromRuleValues(item({ valueShape: 'single' }), [true]), true);
    assert.deepEqual(fromRuleValues(item({ valueShape: 'range' }), [1, 2]), [1, 2]);
    assert.equal(fromRuleValues(item({ valueShape: 'range' }), [1]), null);
    assert.equal(fromRuleValues(item({ valueShape: 'range' }), ['', '']), null);
    assert.equal(fromRuleValues(item({ valueShape: 'none' }), ['x']), null);
});

test('values：hidden 规则不渲染但值照旧带出；没给的 fieldId 保持当前值', () => {
    const items = [
        item({ id: 'a', fieldId: 't_a', valueShape: 'multi', value: ['x'] }),
        item({ id: 'b', fieldId: 't_b', valueShape: 'single', value: 9, hidden: true }),
    ];
    const staged = initialStaged(items);
    assert.deepEqual(hubValues(items, staged), { t_a: ['x'], t_b: 9 });
    const next = stagedFromValues(items, { t_a: ['y', 'z'] });
    assert.deepEqual(hubValues(items, next), { t_a: ['y', 'z'], t_b: 9 });
    // 等价写法（单值给不给数组）不算改动；清空才算
    assert.equal(sameValues(items, staged, { ...staged, a: ['x'] }), true);
    assert.equal(sameValues(items, staged, { ...staged, a: [] }), false);
});

test('i18n：抽取规则覆盖 t() / I18N_KEY 模板；语言包子集按点分层、缺失如实报告', async () => {
    const { extractI18nKeys, localeSubset } = await load('filter-bar.mjs');
    const keys = extractI18nKeys(`
        const a = t('components.x.y');
        const b = i18n.t("components.x.z");
        const c = t('components.w', { count });
        const I18N_KEY = 'components.k';
        const d = t(\`\${I18N_KEY}.p\`);
        const e = t(\`\${I18N_KEY}\`);
    `);
    assert.deepEqual(
        [...keys].sort(),
        ['components.k', 'components.k.p', 'components.w', 'components.x.y', 'components.x.z'],
    );
    const { subset, missing } = localeSubset(
        new Set(['a.b.c', 'a.b.d', 'a.missing']),
        { a: { b: { c: 'C', d: 'D' } } },
    );
    assert.deepEqual(subset, { a: { b: { c: 'C', d: 'D' } } });
    assert.deepEqual(missing, ['a.missing']);
});

test('i18n：动态模板 key 取静态前缀，子集里带上整棵子树', async () => {
    const { extractI18nKeys, localeSubset } = await load('filter-bar.mjs');
    // `t(`a.b.${动态}`)` —— 后缀运行时才知道，只能取静态前缀
    const keys = extractI18nKeys('const u = t(`components_common_filters_inputs.unit_of_time.${unitKey}`);');
    assert.deepEqual([...keys], ['components_common_filters_inputs.unit_of_time']);
    const locale = {
        components_common_filters_inputs: {
            unit_of_time: { months: '月', months_plural: '个月', completed: '完整{{unit}}' },
        },
    };
    const { subset, missing } = localeSubset(keys, locale);
    assert.deepEqual(missing, []);
    // 整棵子树都在（运行时的 unitOfTime 无论是 months 还是 years 都有翻译）
    assert.deepEqual(subset, {
        components_common_filters_inputs: {
            unit_of_time: { months: '月', months_plural: '个月', completed: '完整{{unit}}' },
        },
    });
    // 前缀在语言包里不存在时如实报告
    const absent = localeSubset(new Set(['nope.here']), locale);
    assert.deepEqual(absent.missing, ['nope.here']);
});

test('i18n：筛选控件目录里用到的 key 在中文语言包里都有', async () => {
    const { extractI18nKeys, localeSubset } = await load('filter-bar.mjs');
    const dirs = ['components/common/Filters', 'components/common/TagInput'].map((rel) =>
        path.join(frontendSrc, rel),
    );
    const keys = new Set<string>();
    const walk = (dir: string): void => {
        readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
                extractI18nKeys(readFileSync(full, 'utf8')).forEach((key: string) => keys.add(key));
            }
        });
    };
    dirs.forEach(walk);
    const zh = JSON.parse(
        readFileSync(path.join(root, 'packages', 'frontend', 'public', 'locales', 'zh', 'translation.json'), 'utf8'),
    );
    const { missing } = localeSubset(keys, zh);
    assert.ok(keys.size > 50, `只抽到 ${keys.size} 个 key，抽取规则可能失效`);
    assert.deepEqual(missing, [], `缺中文翻译：${missing.join(' / ')}`);
});

test('契约：onApply 的受理判定（thenable 识别）', () => {
    // bundle 的回退逻辑靠它区分「同步返回 false」和「返回一个 Promise」
    assert.equal(isThenable(Promise.resolve(true)), true);
    assert.equal(isThenable({ then: () => undefined }), true);
    assert.equal(isThenable(false), false);
    assert.equal(isThenable(undefined), false);
    assert.equal(isThenable(null), false);
    assert.equal(isThenable(true), false);
});

test('bundle：能构建，stub 生效、没带进 app 级重模块、中文翻译无缺失', async () => {
    const { buildFilterBar } = await load('filter-bar.mjs');
    const { resolveWorkspaceDep } = await load('build.mjs');
    const outDir = mkdtempSync(path.join(tmpdir(), 'ldr-filter-bar-'));
    try {
        const { output, info } = await buildFilterBar({
            esbuildEntry: resolveWorkspaceDep('esbuild'),
            version: 'test',
            resolve: resolveWorkspaceDep,
            minify: false,
            outfile: path.join(outDir, 'filter-bar.js'),
        });
        const text = new TextDecoder().decode(output);
        assert.ok(text.length > 100_000, `产物只有 ${text.length} 字节`);
        assert.match(text, /LightdashFilterBar/);
        assert.equal(info.mountVersion, 'test');
        assert.ok(info.frontendFiles > 20, `前端文件只有 ${info.frontendFiles} 个`);
        assert.deepEqual(info.i18nMissing, [], `缺中文翻译：${info.i18nMissing.join(' / ')}`);
        // stub 生效：原 hook 的请求路径与被它拖进来的 app 级模块都不该出现
        assert.ok(!text.includes('/field/'), '原 useFieldValues（发 /field/…/search）没被 stub 替换');
        assert.ok(!text.includes('ProjectConnect'), 'useProject 把仓库连接表单带进来了');
        assert.ok(!text.includes('lightdashApi'), 'api.ts 被带进来了');
        // 适配层的可观测契约
        assert.ok(text.includes('data-fb-apply'), '缺少「应用」按钮的标记');
        assert.ok(text.includes('data-lightdash-filter-bar'), '缺少挂载成功的标记');
        // 样式依赖：精简版 Mantine 6 没有静态 CSS，CSS 变量与变体变量都得自己给
        assert.ok(text.includes('withCSSVariables'), 'MantineProvider 没开 withCSSVariables');
        assert.ok(text.includes('--mantine-color-red-filled'), '缺少 Mantine 变体变量（-filled 等）');
        assert.ok(text.includes('--mantine-color-dimmed'), '缺少 --mantine-color-dimmed');
    } finally {
        rmSync(outDir, { recursive: true, force: true });
    }
});
