#!/usr/bin/env node
/**
 * `dist/lightdash-filter-bar.js` 的构建：复用前端查看者侧筛选控件（FilterInputs）的单文件 IIFE
 *（`globalThis.LightdashFilterBar`，设计见 lightdash-hub docs/render-engine/v2-交互与开发模式设计.md §3.5.1）。
 *
 * 只被 scripts/build.mjs 调用（`buildFilterBar()`），不进 tsconfig、不被 src/ 引用。
 *
 * 做法：
 *  - 前端源码一行不改。控件依赖的 4 个 app 级 hook（useHealth / useFieldValues / useProject /
 *    useServerFeatureFlag）在解析阶段换成 `src/filter-bar/stubs/`；`@lightdash/common` 映射到
 *    `src/filter-bar/common.ts`（只 re-export 用到的叶子模块）；`@lightdash/frontend-*` 两个说明符
 *    映射到前端文件（见 src/filter-bar/frontend.d.ts）。
 *  - CSS module 不改类名（前端 TSX 里有字面量类名，改了作用域会跟不上），原样收进一个字符串，
 *    mount 时注入 `<style>`；语言包只带闭包实际用到的 key 的中文。
 *  - 两遍构建：第一遍（不落盘）拿到真实闭包，据此收集 CSS 与 i18n key；第二遍用 define 注入。
 *  - 裸导入一律经 `resolveWorkspaceDep`（入口与安装布局无关，见 build.mjs 头注释）。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');
const root = path.resolve(pkgDir, '..', '..');
const frontendDir = path.join(root, 'packages', 'frontend');
const frontendSrc = path.join(frontendDir, 'src');
const filterBarDir = path.join(pkgDir, 'src', 'filter-bar');

export const FILTER_BAR_FILE = 'lightdash-filter-bar.js';
export const FILTER_BAR_GLOBAL = 'LightdashFilterBar';

const ENTRY = path.join(filterBarDir, 'index.tsx');
const COMMON_BARREL = path.join(filterBarDir, 'common.ts');
const STUB_DIR = path.join(filterBarDir, 'stubs');
/** 前端文件（相对 packages/frontend/src）→ stub 文件名（不含扩展名） */
const STUBS = {
    'hooks/health/useHealth': 'useHealth',
    'hooks/useFieldValues': 'useFieldValues',
    'hooks/useProject': 'useProject',
    'hooks/useServerOrClientFeatureFlag': 'useServerFeatureFlag',
};
/** 适配层用的说明符 → 前端文件（类型声明在 src/filter-bar/frontend.d.ts） */
const FRONTEND_MODULES = {
    '@lightdash/frontend-filter-inputs': path.join(
        frontendSrc,
        'components',
        'common',
        'Filters',
        'FilterInputs',
        'index.tsx',
    ),
    '@lightdash/frontend-filters-context': path.join(
        frontendSrc,
        'components',
        'common',
        'Filters',
        'context.ts',
    ),
};
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'];

/** 相对导入落在哪个 stub 上（按「去掉扩展名的相对路径」匹配）；不是 stub 返回 null */
const stubFor = (resolveDir, specifier) => {
    const abs = path.resolve(resolveDir, specifier);
    for (const ext of EXTENSIONS) {
        const rel = path.relative(frontendSrc, `${abs}${ext}`).split(path.sep).join('/');
        if (Object.hasOwn(STUBS, rel)) return path.join(STUB_DIR, `${STUBS[rel]}.ts`);
    }
    return null;
};

/** CSS module 的类名 → 原名映射（不改作用域；TSX 里 `classes.x` 与字面量类名保持一致） */
const cssModuleExports = (css) => {
    const names = new Set();
    css.replace(/\.([A-Za-z_][A-Za-z0-9_-]*)/g, (_match, name) => {
        names.add(name);
        return _match;
    });
    const entries = [...names].sort().map((name) => `${JSON.stringify(name)}: ${JSON.stringify(name)}`);
    return `export default {${entries.join(', ')}};\n`;
};

/**
 * 抽取前端文件里的 i18n key：
 *  - `t('a.b')` / `i18n.t("a.b")`：字面量；
 *  - `const I18N_KEY = 'a'` + `t(`${I18N_KEY}.b`)`：常量前缀（`${I18N_KEY}` 本身也算）；
 *  - `t(`a.b.${动态}`)`：动态后缀 —— 取静态前缀（`a.b`），子集里带上这棵子树。
 * 漏抽的后果是界面出现 key 原文（missing 列表会在构建摘要里报出来）。
 */
export const extractI18nKeys = (source) => {
    const keys = new Set();
    const literal = /\bt\(\s*'((?:[^'\\]|\\.)*)'|\bt\(\s*"((?:[^"\\]|\\.)*)"/g;
    let match = literal.exec(source);
    while (match) {
        keys.add((match[1] ?? match[2]).replace(/\\'/g, "'"));
        match = literal.exec(source);
    }
    const keyConst = /const\s+I18N_KEY\s*=\s*'([^']+)'/.exec(source);
    if (keyConst) {
        const template = new RegExp(`\\$\\{I18N_KEY\\}(?:\\.([A-Za-z0-9_]+))?`, 'g');
        let use = template.exec(source);
        while (use) {
            keys.add(use[1] ? `${keyConst[1]}.${use[1]}` : keyConst[1]);
            use = template.exec(source);
        }
    }
    // 动态模板：t(`前缀.${动态}`) —— 后缀运行时才知道，取静态前缀当「子树根」
    const templateCall = /\bt\(\s*`([^`]*)`/g;
    let call = templateCall.exec(source);
    while (call) {
        const content = call[1];
        const brace = content.indexOf('${');
        if (brace >= 0) {
            const prefix = content.slice(0, brace).replace(/\.$/, '');
            if (prefix) {
                keys.add(prefix);
            }
        }
        call = templateCall.exec(source);
    }
    return keys;
};

const lookup = (tree, key) => {
    let current = tree;
    for (const part of key.split('.')) {
        if (current && typeof current === 'object' && Object.hasOwn(current, part)) {
            current = current[part];
        } else {
            return undefined;
        }
    }
    return current;
};

/**
 * 按点分层的语言包子集；返回 { subset, missing }。
 * key 若是「子树根」（动态模板的静态前缀），整棵子树都带上——运行时才知道具体后缀。
 */
export const localeSubset = (keys, locale) => {
    const subset = {};
    const missing = [];
    for (const key of [...keys].sort()) {
        const value = lookup(locale, key);
        if (value === undefined) {
            missing.push(key);
            continue;
        }
        if (typeof value === 'object' && value !== null) {
            const parts = key.split('.');
            let current = subset;
            for (let index = 0; index < parts.length; index += 1) {
                if (typeof current[parts[index]] !== 'object' || current[parts[index]] === null) {
                    current[parts[index]] = {};
                }
                current = current[parts[index]];
            }
            Object.assign(current, value);
            continue;
        }
        const parts = key.split('.');
        let current = subset;
        for (let index = 0; index < parts.length - 1; index += 1) {
            if (typeof current[parts[index]] !== 'object' || current[parts[index]] === null) {
                current[parts[index]] = {};
            }
            current = current[parts[index]];
        }
        current[parts[parts.length - 1]] = value;
    }
    return { subset, missing };
};

const packageVersion = (resolve, name) => {
    try {
        return JSON.parse(readFileSync(resolve(`${name}/package.json`), 'utf8')).version;
    } catch {
        return undefined;
    }
};

const makePlugin = ({ resolve, cssSink }) => ({
    name: 'lightdash-filter-bar',
    setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
            const specifier = args.path;
            const importer = args.importer ?? '';
            if (!importer || specifier.startsWith('node:')) return undefined;
            const fromOwnPackage = importer.startsWith(`${pkgDir}${path.sep}`);
            const fromFrontend = importer.startsWith(`${frontendSrc}${path.sep}`);
            if (!fromOwnPackage && !fromFrontend) return undefined;

            if (Object.hasOwn(FRONTEND_MODULES, specifier)) {
                return { path: FRONTEND_MODULES[specifier] };
            }
            // 前端文件裸导入 @lightdash/common → 叶子模块 barrel（本包自己的源码走默认解析）
            if (specifier === '@lightdash/common' && fromFrontend) {
                return { path: COMMON_BARREL };
            }
            if (specifier.startsWith('.')) {
                if (!fromFrontend) return undefined;
                const stub = stubFor(args.resolveDir, specifier);
                return stub ? { path: stub } : undefined;
            }
            const resolved = resolve(specifier);
            return resolved ? { path: resolved } : undefined;
        });
        build.onLoad({ filter: /\.css$/ }, (args) => {
            const css = readFileSync(args.path, 'utf8');
            cssSink.push(css);
            return {
                contents: args.path.endsWith('.module.css') ? cssModuleExports(css) : 'export default {};\n',
                loader: 'js',
            };
        });
    },
});

/**
 * 构建 `dist/lightdash-filter-bar.js`。
 * @param {{ esbuildEntry: string, version: string, resolve: (specifier: string) => string | null,
 *           minify?: boolean, log?: (message: string) => void,
 *           outfile?: string }} options   `outfile` 默认 dist/<产物>；单测传临时路径，免得覆盖正式产物
 */
export const buildFilterBar = async ({
    esbuildEntry,
    version,
    resolve,
    minify = true,
    log = () => {},
    outfile = path.join(pkgDir, 'dist', FILTER_BAR_FILE),
}) => {
    const { build } = await import(esbuildEntry);
    const react = packageVersion(resolve, 'react');
    const mantine = packageVersion(resolve, '@mantine/core');

    const run = async ({ write, i18n, css }) => {
        const cssSink = [];
        const result = await build({
            entryPoints: [ENTRY],
            bundle: true,
            platform: 'browser',
            format: 'iife',
            globalName: FILTER_BAR_GLOBAL,
            // 前端源码走 automatic JSX runtime（不 import React）；esbuild 默认是 classic
            jsx: 'automatic',
            target: 'es2020',
            outfile,
            minify,
            sourcemap: false,
            legalComments: 'eof',
            define: {
                'process.env.NODE_ENV': '"production"',
                __FILTER_BAR_VERSION__: JSON.stringify(version),
                __FILTER_BAR_I18N__: JSON.stringify(i18n),
                __FILTER_BAR_CSS__: JSON.stringify(css),
            },
            plugins: [makePlugin({ resolve, cssSink })],
            metafile: true,
            logLevel: 'warning',
            absWorkingDir: pkgDir,
            write,
        });
        return { result, css: cssSink.join('\n') };
    };

    // 第一遍：空注入、不落盘，只为拿到真实闭包
    const first = await run({ write: false, i18n: '{}', css: '' });
    const frontendFiles = Object.keys(first.result.metafile.inputs)
        .map((file) => path.resolve(pkgDir, file))
        .filter((file) => file.startsWith(`${frontendSrc}${path.sep}`));
    const keys = new Set();
    frontendFiles.forEach((file) => {
        extractI18nKeys(readFileSync(file, 'utf8')).forEach((key) => keys.add(key));
    });
    const localeZh = JSON.parse(
        readFileSync(path.join(frontendDir, 'public', 'locales', 'zh', 'translation.json'), 'utf8'),
    );
    const { subset, missing } = localeSubset(keys, localeZh);

    // 第二遍：注入语言包与 CSS。两遍都不让 esbuild 落盘（write:false 才返回 outputFiles），自己写文件
    const second = await run({ write: false, i18n: JSON.stringify(subset), css: first.css });
    const output = second.result.outputFiles[0].contents;
    mkdirSync(path.dirname(outfile), { recursive: true });
    writeFileSync(outfile, output);
    const info = {
        file: FILTER_BAR_FILE,
        bytes: output.length,
        sha256: createHash('sha256').update(output).digest('hex'),
        globalName: FILTER_BAR_GLOBAL,
        mountVersion: version,
        react,
        mantine,
        i18nKeys: keys.size,
        i18nMissing: missing,
        frontendFiles: frontendFiles.length,
    };
    log(
        `built dist/${FILTER_BAR_FILE} (${(output.length / 1024).toFixed(0)} KB, minify=${minify})\n` +
            `  react ${react}, @mantine/core ${mantine}, 前端文件 ${frontendFiles.length} 个, i18n ${keys.size} 个 key` +
            (missing.length ? `，缺中文翻译：${missing.join(' / ')}` : ''),
    );
    return { outfile, output, info };
};
