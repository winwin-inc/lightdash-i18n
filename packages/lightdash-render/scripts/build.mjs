#!/usr/bin/env node
/**
 * 打包：src/cli.ts → dist/lightdash-render.mjs（单文件 ESM，platform node、target node20，
 * 内含 echarts / zod / 用到的 @lightdash/common 叶子模块），并写 dist/version.json。
 *
 * 用法：node scripts/build.mjs [--no-minify]
 *
 * 依赖解析顺序（本仓库的 worktree 可能共享 node_modules 软链、没有包级 node_modules）：
 *   1. 本包 node_modules（正常 pnpm install 后）
 *   2. 仓库根 node_modules
 *   3. 从 packages/frontend 的 package.json 解析（声明了 echarts / zod / @lightdash/common）
 *   4. workspace 包目录 packages/<name>（需要已 build dist）
 *   5. node_modules/.pnpm/<name>@<version>/node_modules/<name>：优先 pnpm-lock.yaml 里 frontend 锁定的版本，
 *      其次满足 frontend 声明范围的最高版本
 *   6. node_modules 软链指向的 workspace（realpath）下的 packages/<name>（已 build dist）
 *
 * 本包直接 import 前端 packages/frontend/src/components/CustomVisualization/ 的纯函数（custom 图预处理）：
 * 这些文件里的裸导入（@lightdash/common）由 workspaceDepsPlugin 一并解析，并改写成叶子模块。
 *
 * 第四个产物 dist/lightdash-filter-bar.js（筛选控件 bundle）在 scripts/filter-bar.mjs 里构建，
 * 这里只负责调用并把 filterBar 段写进 version.json。
 */
import { createRequire } from 'node:module';
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');
const root = path.resolve(pkgDir, '..', '..');
const distDir = path.join(pkgDir, 'dist');

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

const tryResolve = (fromFile, specifier) => {
    try {
        return createRequire(fromFile).resolve(specifier);
    } catch {
        return null;
    }
};

/** 极简 semver：支持 ^x.y.z、~x.y.z、>=x.y.z、x.y.z、x（主版本） */
const satisfies = (version, range) => {
    const parse = (v) => v.split('.').map((n) => parseInt(n, 10));
    const [maj, min, pat] = parse(version);
    const m = /^(\^|~|>=)?\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range.trim());
    if (!m) return true;
    const [, op, rMaj, rMin, rPat] = m;
    const rm = parseInt(rMaj, 10);
    const rn = rMin === undefined ? null : parseInt(rMin, 10);
    const rp = rPat === undefined ? null : parseInt(rPat, 10);
    if (op === '^') {
        if (maj !== rm) return false;
        if (rn === null) return true;
        if (min !== rn) return min > rn;
        return rp === null || pat >= rp;
    }
    if (op === '~') return maj === rm && (rn === null ? true : min === rn);
    if (op === '>=') {
        return (
            maj > rm ||
            (maj === rm &&
                (rn === null || min > rn || (min === rn && (rp === null || pat >= rp))))
        );
    }
    return maj === rm && (rn === null || (min === rn && (rp === null || pat === rp)));
};

/** pnpm-lock.yaml（v9 格式）里某个 importer 锁定的依赖版本 */
const lockfileVersion = (importer, name) => {
    const lockFile = path.join(root, 'pnpm-lock.yaml');
    if (!existsSync(lockFile)) return null;
    const lines = readFileSync(lockFile, 'utf8').split('\n');
    const start = lines.findIndex((l) => l === `  ${importer}:`);
    if (start === -1) return null;
    const re = new RegExp(`^\\s{6}${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}:$`);
    for (let i = start + 1; i < lines.length; i += 1) {
        const line = lines[i];
        if (/^  \S/.test(line)) break; // 下一个 importer
        if (re.test(line)) {
            for (let j = i + 1; j < Math.min(i + 4, lines.length); j += 1) {
                const v = /^\s+version:\s*(\S+)/.exec(lines[j]);
                if (v) {
                    // 可能带 peer 后缀：3.25.55(foo)(bar)
                    return /^(\d+\.\d+\.\d+)/.exec(v[1])?.[1] ?? v[1];
                }
            }
        }
    }
    return null;
};

/** 包目录 → 入口文件（index.js / exports / module / main） */
const resolveDirEntry = (dir) => {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return dir;
    const indexPath = path.join(dir, 'index.js');
    if (existsSync(indexPath)) return indexPath;
    const pkgFile = path.join(dir, 'package.json');
    if (existsSync(pkgFile)) {
        const pkg = readJson(pkgFile);
        const entry =
            (typeof pkg.exports?.['.'] === 'string' && pkg.exports['.']) ||
            pkg.exports?.['.']?.import?.default ||
            pkg.exports?.['.']?.import ||
            // vega-embed 7 用「条件表」直接写在 exports 上（无 "." 键）：{ types, default }
            (typeof pkg.exports?.default === 'string' && pkg.exports.default) ||
            (typeof pkg.exports?.import === 'string' && pkg.exports.import) ||
            pkg.exports?.import?.default ||
            pkg.exports?.['.']?.default ||
            pkg.module ||
            pkg.main;
        if (entry) {
            const candidate = path.join(dir, entry);
            if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
        }
    }
    return null;
};

/**
 * 包内某个路径（子路径导入）→ 具体文件：本身就是文件就用它，否则依次试 .js / .mjs / .cjs / .json，
 * 最后当目录取入口。esbuild 默认解析对 `pkg/sub` 就是这样处理的，这里保持同一口径。
 */
const resolvePackageFile = (base) => {
    const isFile = (candidate) => existsSync(candidate) && statSync(candidate).isFile();
    if (isFile(base)) return base;
    const withExtension = ['.js', '.mjs', '.cjs', '.json'].map((ext) => `${base}${ext}`).find(isFile);
    if (withExtension) return withExtension;
    return existsSync(base) && statSync(base).isDirectory() ? resolveDirEntry(base) : null;
};

/** 包内某个文件 → 该包的根目录（向上找 `name` 相符的 package.json）；找不到返回 null */
const packageRootOf = (file, name) => {
    let dir = path.dirname(file);
    for (let depth = 0; depth < 16; depth += 1) {
        const pkgFile = path.join(dir, 'package.json');
        if (existsSync(pkgFile)) {
            try {
                if (readJson(pkgFile).name === name) return dir;
            } catch {
                // 坏的 package.json：继续向上找
            }
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
};

/**
 * 解析裸包名（可带子路径）到具体文件；失败返回 null。
 *
 * 只在本包没有安装依赖（共享 node_modules 软链的 worktree）时才走后面的兜底。
 *
 * **产物必须与安装布局无关**：候选 1–3 用 `require.resolve` 拿到的是 Node 的入口（尊重 exports，
 * 往往是 CJS 的 `main`，例如 echarts 的 `dist/echarts.js`、vega 的 `build/vega.module.js`），
 * 候选 4–6 拿到的是包目录。两者喂给 esbuild 的结果不一样（前者不能 tree-shake / 入口不同），
 * 所以一律先归一到包根目录，再按 `resolveDirEntry` 取同一个入口。
 */
export const resolveWorkspaceDep = (specifier, { log = () => {} } = {}) => {
    const parts = specifier.split('/');
    const nameCount = specifier.startsWith('@') ? 2 : 1;
    const name = parts.slice(0, nameCount).join('/');
    const subPath = parts.slice(nameCount).filter(Boolean).join('/');
    if (!name) return null;

    const workspaceDir = path.join(root, 'packages', name.includes('/') ? name.split('/')[1] : name);
    const candidates = [
        () => tryResolve(path.join(pkgDir, 'package.json'), name),
        () => tryResolve(path.join(root, 'package.json'), name),
        () => tryResolve(path.join(root, 'packages', 'frontend', 'package.json'), name),
        () => workspaceDir,
        () => {
            const store = path.join(root, 'node_modules', '.pnpm');
            if (!existsSync(store)) return null;
            const frontendDeps =
                readJson(path.join(root, 'packages', 'frontend', 'package.json')).dependencies ?? {};
            const range = frontendDeps[name];
            const locked = lockfileVersion('packages/frontend', name);
            const versions = [];
            for (const entry of readdirSync(store)) {
                const m = new RegExp(
                    `^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}@(\\d+\\.\\d+\\.\\d+)`,
                ).exec(entry);
                if (m) {
                    versions.push({
                        version: m[1],
                        dir: path.join(store, entry, 'node_modules', name),
                    });
                }
            }
            versions.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
            const pick =
                (locked && versions.find((v) => v.version === locked)) ||
                (range && versions.find((v) => satisfies(v.version, range))) ||
                versions[0];
            return pick && existsSync(pick.dir) ? pick.dir : null;
        },
        () => {
            let realModules = null;
            try {
                realModules = realpathSync(path.join(root, 'node_modules'));
            } catch {
                realModules = null;
            }
            if (!realModules) return null;
            const owner = path.resolve(realModules, '..');
            if (owner === root) return null;
            const dir = path.join(owner, 'packages', name.includes('/') ? name.split('/')[1] : name);
            return existsSync(path.join(dir, 'package.json')) ? dir : null;
        },
    ];

    for (const attempt of candidates) {
        const resolved = attempt();
        if (!resolved || !existsSync(resolved)) continue;
        // 候选 1–3 给的是入口文件，候选 4–6 给的是包目录：统一成包根目录再取入口，
        // 保证「正常 pnpm install」与「共享 node_modules 的 worktree」构建出同一份产物
        const rootDir = statSync(resolved).isDirectory()
            ? resolved
            : packageRootOf(resolved, name);
        if (!rootDir) continue;
        // 子路径一律相对「包根目录」解析：候选 1–3 给的是入口文件，直接往上拼子路径会得到
        // `<入口文件>/sub` 这种不存在的路径（react-dom/client、dayjs/locale/zh-cn 以前就解析不了）
        const joined = subPath ? resolvePackageFile(path.join(rootDir, subPath)) : resolveDirEntry(rootDir);
        const target = joined && existsSync(joined) ? joined : null;
        if (target && existsSync(target) && statSync(target).isFile()) {
            // 统一成真实路径：worktree 的 node_modules 是软链时，同一个文件经「软链路径」（本插件给的）
            // 和「真实路径」（esbuild 自己解析传递依赖时拿到的）会被当成两个模块各打一份
            //（0.4.1 的 vega-stack 因此含两份 vega-lite，1083 KB 而不是 830 KB）
            const real = realpathSync(target);
            log(`${specifier} -> ${real}`);
            return real;
        }
    }
    return null;
};

const isDirectRun = () => {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
};

/** esbuild metafile inputs → 按顶层包聚合的「source 体积」top 表（构建摘要用） */
const topInputs = (inputs, pkgPrefix, pkgLabel) => {
    const topLevel = {};
    for (const [file, info] of Object.entries(inputs)) {
        const key = file.includes('/node_modules/.pnpm/')
            ? file.split('/node_modules/.pnpm/')[1].split('/node_modules/')[0]
            : file.startsWith(pkgPrefix)
              ? `${pkgLabel}/${file.slice(pkgPrefix.length)}`
              : file;
        topLevel[key] = (topLevel[key] ?? 0) + info.bytes;
    }
    return Object.entries(topLevel)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([k, v]) => `  ${(v / 1024).toFixed(0).padStart(6)} KB  ${k}`)
        .join('\n');
};

export const buildBundle = async ({ minify = true } = {}) => {
    const esbuildDir = resolveWorkspaceDep('esbuild');
    if (!esbuildDir) throw new Error('找不到 esbuild（见 scripts/build.mjs 头注释）');
    const { build } = await import(resolveDirEntry(esbuildDir));

    const resolveOrThrow = (specifier) => {
        const resolved = resolveWorkspaceDep(specifier, { log: (m) => console.error(`  ${m}`) });
        if (!resolved) {
            throw new Error(`无法解析依赖 ${specifier}（见 scripts/build.mjs 头注释的解析顺序）`);
        }
        return resolved;
    };

    const echartsPackage = readJson(resolveOrThrow('echarts/package.json'));
    const zodPackage = readJson(resolveOrThrow('zod/package.json'));
    const commonPackageFile = resolveWorkspaceDep('@lightdash/common/package.json');
    const commonPackage = commonPackageFile ? readJson(commonPackageFile) : null;
    const ownPackage = readJson(path.join(pkgDir, 'package.json'));

    const pkgPrefix = `${pkgDir}${path.sep}`;
    // 直接 import 进来的前端文件（packages/frontend/src/components/CustomVisualization/*）：它们裸导入
    // @lightdash/common，从 packages/frontend 位置解析不到（共享 node_modules 软链下没有包级 node_modules），
    // 走同一套 resolveWorkspaceDep；并且把裸包名改成叶子模块——整包 index.js 会带进 pegjs / moment-timezone
    // 且运行时报 "Dynamic require of crypto is not supported"（见 src/common.ts 头注释）
    const frontendVisPrefix = `${path.join(
        root,
        'packages',
        'frontend',
        'src',
        'components',
        'CustomVisualization',
    )}${path.sep}`;
    const FRONTEND_LEAF_IMPORTS = {
        // rewriteVegaSpecFieldLabels.ts 只用 getItemLabel / getItemLabelWithoutTableName（类型 ItemsMap 编译期擦除）
        '@lightdash/common': '@lightdash/common/dist/esm/utils/item.js',
    };
    const resolutions = new Map();

    /** 拦截本包源码与 CustomVisualization 下前端文件的裸导入；node_modules 内部的相互引用按各自位置正常解析 */
    const workspaceDepsPlugin = {
        name: 'lightdash-render-workspace-deps',
        setup(pluginBuild) {
            pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
                if (args.path.startsWith('node:')) return undefined;
                const importer = args.importer ?? '';
                const fromOwnPackage = importer.startsWith(pkgPrefix);
                const fromFrontendVis = importer.startsWith(frontendVisPrefix);
                if (!fromOwnPackage && !fromFrontendVis) return undefined;
                const specifier = fromFrontendVis
                    ? (FRONTEND_LEAF_IMPORTS[args.path] ?? args.path)
                    : args.path;
                if (resolutions.has(specifier)) return { path: resolutions.get(specifier) };
                const resolved = resolveWorkspaceDep(specifier, {
                    log: (m) => console.error(`  ${m}`),
                });
                if (!resolved) {
                    return {
                        errors: [
                            {
                                text: `无法解析依赖 ${specifier}（见 scripts/build.mjs 头注释的解析顺序）`,
                            },
                        ],
                    };
                }
                resolutions.set(specifier, resolved);
                return { path: resolved };
            });
        },
    };

    const gitSha = (() => {
        try {
            return execSync('git rev-parse --short HEAD', {
                cwd: pkgDir,
                stdio: ['ignore', 'pipe', 'ignore'],
            })
                .toString()
                .trim();
        } catch {
            return null;
        }
    })();

    const banner = `/*! ${ownPackage.name} v${ownPackage.version} — Apache-2.0 (https://www.apache.org/licenses/LICENSE-2.0)
 * Bundles: echarts v${echartsPackage.version} (Apache-2.0), zod v${zodPackage.version} (MIT)${
     commonPackage ? `, @lightdash/common v${commonPackage.version} (MIT)` : ''
 }
 * Contract: lightdash-hub render-contract.schema.json v1 (stdin JSON → stdout JSON) */`;

    mkdirSync(distDir, { recursive: true });
    const outfile = path.join(distDir, 'lightdash-render.mjs');

    const t0 = Date.now();
    const result = await build({
        entryPoints: [path.join(pkgDir, 'src', 'cli.ts')],
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node20',
        outfile,
        minify,
        sourcemap: false,
        legalComments: 'eof',
        banner: { js: banner },
        define: { 'process.env.NODE_ENV': '"production"' },
        plugins: [workspaceDepsPlugin],
        metafile: true,
        logLevel: 'warning',
        absWorkingDir: pkgDir,
    });

    const bundle = readFileSync(outfile);

    // ---------------------------------------------------------------------
    // 浏览器产物（设计文档 v2 §2 / §3.1）：同一入口的薄封装 + 同一份 option 构建器
    //   dist/lightdash-render.browser.js：IIFE，globalName LightdashRender，含 echarts 6
    //   dist/vega-stack.js：IIFE，globalThis.vegaEmbed（vega 6 / vega-lite 6 / vega-embed 7）
    // ---------------------------------------------------------------------
    const browserBanner = `/*! ${ownPackage.name} v${ownPackage.version} browser build — Apache-2.0
 * Bundles: echarts v${echartsPackage.version} (Apache-2.0)${
     commonPackage ? `, @lightdash/common v${commonPackage.version} (MIT)` : ''
 }
 * API: LightdashRender.mountChart(el, entry, opts) — contract v${ownPackage.version} */`;
    const browserOutfile = path.join(distDir, 'lightdash-render.browser.js');
    const browserResult = await build({
        entryPoints: [path.join(pkgDir, 'src', 'browser.ts')],
        bundle: true,
        platform: 'browser',
        format: 'iife',
        globalName: 'LightdashRender',
        target: 'es2020',
        outfile: browserOutfile,
        minify,
        sourcemap: false,
        legalComments: 'eof',
        banner: { js: browserBanner },
        define: { 'process.env.NODE_ENV': '"production"' },
        plugins: [workspaceDepsPlugin],
        metafile: true,
        logLevel: 'warning',
        absWorkingDir: pkgDir,
    });
    const browserBundle = readFileSync(browserOutfile);

    const vegaVersion = readJson(resolveOrThrow('vega/package.json')).version;
    const vegaLiteVersion = readJson(resolveOrThrow('vega-lite/package.json')).version;
    const vegaEmbedVersion = readJson(resolveOrThrow('vega-embed/package.json')).version;
    const vegaOutfile = path.join(distDir, 'vega-stack.js');
    const vegaBanner = `/*! vega stack for ${ownPackage.name} v${ownPackage.version} — BSD-3-Clause / Apache-2.0
 * Bundle: vega v${vegaVersion}, vega-lite v${vegaLiteVersion}, vega-embed v${vegaEmbedVersion}
 * Exposes: globalThis.vegaEmbed / vega / vegaLite (vega-tooltip included) */`;
    await build({
        entryPoints: [path.join(pkgDir, 'scripts', 'vega-stack-entry.mjs')],
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'es2020',
        outfile: vegaOutfile,
        minify,
        sourcemap: false,
        legalComments: 'eof',
        banner: { js: vegaBanner },
        define: {
            'process.env.NODE_ENV': '"production"',
            __VEGA_VERSION__: JSON.stringify(vegaVersion),
            __VEGA_LITE_VERSION__: JSON.stringify(vegaLiteVersion),
            __VEGA_EMBED_VERSION__: JSON.stringify(vegaEmbedVersion),
        },
        plugins: [workspaceDepsPlugin],
        metafile: true,
        logLevel: 'warning',
        absWorkingDir: pkgDir,
    });
    const vegaBundle = readFileSync(vegaOutfile);

    // ---------------------------------------------------------------------
    // 筛选控件 bundle（设计 §3.5.1）：复用前端查看者侧 FilterInputs，hub 的 dev 页面挂载
    // ---------------------------------------------------------------------
    const { buildFilterBar } = await import('./filter-bar.mjs');
    const filterBar = await buildFilterBar({
        esbuildEntry: resolveDirEntry(esbuildDir),
        version: ownPackage.version,
        resolve: resolveWorkspaceDep,
        log: (message) => console.error(`  ${message}`),
    });

    const versionInfo = {
        name: ownPackage.name,
        version: ownPackage.version,
        echarts: echartsPackage.version,
        common: commonPackage ? commonPackage.version : undefined,
        builtAt: new Date().toISOString(),
        gitSha,
        node: process.version,
        minified: minify,
        bundle: {
            file: 'lightdash-render.mjs',
            bytes: bundle.length,
            sha256: createHash('sha256').update(bundle).digest('hex'),
        },
        browser: {
            file: 'lightdash-render.browser.js',
            bytes: browserBundle.length,
            sha256: createHash('sha256').update(browserBundle).digest('hex'),
            globalName: 'LightdashRender',
            mountVersion: ownPackage.version,
            echarts: echartsPackage.version,
        },
        vega: {
            file: 'vega-stack.js',
            bytes: vegaBundle.length,
            sha256: createHash('sha256').update(vegaBundle).digest('hex'),
            vega: vegaVersion,
            vegaLite: vegaLiteVersion,
            vegaEmbed: vegaEmbedVersion,
        },
        filterBar: filterBar.info,
    };
    writeFileSync(path.join(distDir, 'version.json'), `${JSON.stringify(versionInfo, null, 2)}\n`);

    const top = topInputs(result.metafile.inputs, pkgPrefix, 'lightdash-render');

    const browserTopLevel = topInputs(
        browserResult.metafile.inputs,
        pkgPrefix,
        'lightdash-render',
    );

    return {
        outfile,
        browserOutfile,
        vegaOutfile,
        filterBarOutfile: filterBar.outfile,
        versionInfo,
        durationMs: Date.now() - t0,
        summary: [
            `built dist/lightdash-render.mjs (${(bundle.length / 1024).toFixed(0)} KB, ${
                Date.now() - t0
            } ms, minify=${minify})`,
            `  echarts ${echartsPackage.version}, @lightdash/common ${
                commonPackage ? commonPackage.version : 'n/a'
            }, zod ${zodPackage.version}`,
            `  sha256 ${versionInfo.bundle.sha256}`,
            `built dist/lightdash-render.browser.js (${(
                browserBundle.length / 1024
            ).toFixed(0)} KB, minify=${minify})`,
            `  sha256 ${versionInfo.browser.sha256}`,
            `built dist/vega-stack.js (${(vegaBundle.length / 1024).toFixed(
                0,
            )} KB, vega ${vegaVersion} / vega-lite ${vegaLiteVersion} / vega-embed ${vegaEmbedVersion})`,
            `  sha256 ${versionInfo.vega.sha256}`,
            `built dist/${filterBar.info.file} (${(filterBar.info.bytes / 1024).toFixed(0)} KB)` +
                `, react ${filterBar.info.react}, @mantine/core ${filterBar.info.mantine}`,
            `  sha256 ${filterBar.info.sha256}`,
            'top inputs by source size:',
            top,
            'top browser inputs by source size:',
            browserTopLevel,
        ].join('\n'),
    };
};

if (isDirectRun()) {
    buildBundle({ minify: !process.argv.includes('--no-minify') })
        .then(({ summary }) => console.log(summary))
        .catch((error) => {
            console.error(error instanceof Error ? error.message : error);
            process.exitCode = 1;
        });
}
