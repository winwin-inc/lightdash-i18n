#!/usr/bin/env node
/**
 * spike 构建：把前端查看者侧 FilterInputs 打成独立 IIFE（不改动任何前端源码）。
 *
 *   node build.mjs            # 构建 dist/filter-bar.js (+ .css) + 三个体积基线
 *
 * 关键点：
 *  - 前端源码里的 app 级 hook（useHealth / useProject / useFieldValues /
 *    useServerOrClientFeatureFlag）用 onResolve 插件换成 spike 里的 stub；
 *  - '@lightdash/common' 换成只 re-export 叶子模块的 shim（同时量出
 *    moment-timezone 等公共依赖的代价）；
 *  - CSS module 由插件转成「类名映射 + 收集 CSS 文本」，输出 dist/filter-bar.css；
 *    Mantine v6 的样式是 emotion 运行时注入（不需要 styles.css 文件）。
 *  - 依赖解析：本 worktree 没有包级 node_modules，脚本会在 spike/node_modules 里
 *    建一批指向共享 pnpm store 的软链，再用 node 解析（尊重 exports / module 字段）。
 */
import { createRequire } from 'node:module';
import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const spikeDir = here;
const pkgDir = path.resolve(here, '..', '..'); // packages/lightdash-render
const root = path.resolve(pkgDir, '..', '..'); // repo root
const frontendSrc = path.join(root, 'packages', 'frontend', 'src');
const frontendDir = path.join(root, 'packages', 'frontend');
const outDir = path.join(spikeDir, 'dist');
const generatedDir = path.join(spikeDir, 'src', 'generated');
const nodeModulesDir = path.join(spikeDir, 'node_modules');

const log = (...args) => console.log(...args);

// ---------------------------------------------------------------------------
// 1. 依赖准备：在 spike/node_modules 建软链（指向共享 pnpm store）
// ---------------------------------------------------------------------------

const storeDir = path.join(root, 'node_modules', '.pnpm');

/** 包名 → store 目录匹配规则（正则作用在 .pnpm 的条目名上） */
const STORE_RULES = [
    ['react', /^react@19\.0\.0$/],
    ['react-dom', /^react-dom@19\.0\.0_react@19\.0\.0$/],
    ['@mantine/core', /^@mantine\+core@6\.0\.22_.*react@19\.0\.0/],
    ['@mantine/hooks', /^@mantine\+hooks@6\.0\.22_react@19\.0\.0$/],
    ['@mantine/dates', /^@mantine\+dates@6\.0\.21_/],
    ['@mantine/styles', /^@mantine\+styles@6\.0\.22_.*react@19\.0\.0/],
    ['@mantine/utils', /^@mantine\+utils@6\.0\.22_react@19\.0\.0$/],
    ['@emotion/react', /^@emotion\+react@11\.10\.6_.*react@19\.0\.0/],
    ['react-i18next', /^react-i18next@14\.1\.3_/],
    ['i18next', /^i18next@23\.16\.8$/],
    ['dayjs', /^dayjs@1\.11\.10$/],
    ['@tabler/icons-react', /^@tabler\+icons-react@2\.47\.0_/],
    ['lodash', /^lodash@4\.17\.21$/],
    ['zod', /^zod@3\.25\.55$/],
    ['moment', /^moment@2\.29\.4$/],
    ['moment-timezone', /^moment-timezone@0\.5\.45$/],
    ['numfmt', /^numfmt@3\.2\.1$/],
    ['uuid', /^uuid@9\.0\.1$/],
    ['esbuild', /^esbuild@0\.25\.11$/],
];

const prepareNodeModules = () => {
    if (!existsSync(storeDir)) {
        throw new Error(`找不到 pnpm store: ${storeDir}`);
    }
    const entries = readdirSync(storeDir);
    rmSync(nodeModulesDir, { recursive: true, force: true });
    mkdirSync(nodeModulesDir, { recursive: true });

    const linked = [];
    for (const [name, rule] of STORE_RULES) {
        const match = entries.find((e) => rule.test(e));
        if (!match) {
            throw new Error(`pnpm store 里找不到 ${name}（规则 ${rule}）`);
        }
        const target = path.join(storeDir, match, 'node_modules', name);
        if (!existsSync(target)) {
            throw new Error(`store 目录里没有 ${name}: ${target}`);
        }
        const linkPath = path.join(nodeModulesDir, name);
        mkdirSync(path.dirname(linkPath), { recursive: true });
        symlinkSync(realpathSync(target), linkPath, 'dir');
        linked.push(`${name} -> ${match}`);
    }
    return linked;
};

// ---------------------------------------------------------------------------
// 2. @lightdash/common：找一份已 build 的 dist，生成叶子模块 shim
// ---------------------------------------------------------------------------

const findCommonDist = () => {
    const ourVersion = JSON.parse(
        readFileSync(path.join(root, 'packages', 'common', 'package.json'), 'utf8'),
    ).version;
    const candidates = [];
    if (process.env.LIGHTDASH_COMMON_DIST) {
        candidates.push(process.env.LIGHTDASH_COMMON_DIST);
    }
    candidates.push(path.join(root, 'packages', 'common', 'dist', 'esm'));
    const siblings = readdirSync('/home/yzqzy/projects').filter((d) =>
        d.startsWith('lightdash-i18n-'),
    );
    for (const s of siblings) {
        candidates.push(
            path.join(
                '/home/yzqzy/projects',
                s,
                'packages',
                'common',
                'dist',
                'esm',
            ),
        );
    }
    const existing = candidates.filter((c) => existsSync(path.join(c, 'index.js')));
    // 优先选版本与本分支一致的（common/src 在这些 worktree 之间是同一份）
    for (const c of existing) {
        const pkgJson = path.join(path.dirname(path.dirname(c)), 'package.json');
        if (!existsSync(pkgJson)) continue;
        const v = JSON.parse(readFileSync(pkgJson, 'utf8')).version;
        if (v === ourVersion) return c;
    }
    if (existing.length) return existing[0];
    throw new Error(
        '找不到已 build 的 @lightdash/common（设 LIGHTDASH_COMMON_DIST 或先 build common）',
    );
};

/** shim 只 re-export 闭包实际用到的符号 */
const COMMON_SHIM_EXPORTS = [
    [
        'types/filter.js',
        [
            'FilterType',
            'FilterOperator',
            'UnitOfTime',
            'isFilterRule',
            'isDashboardFilterRule',
            'isDateRangeDynamic',
            'isSingleDateDynamic',
            'resolveSingleDateValue',
            'parseSingleDateCount',
            'getEffectiveDataAvailableFromDay',
            'getUnitsOfTimeGreaterOrEqual',
            'isRollingMinAllowedMonthsActive',
            'isValidRollingMinAllowedMonths',
            'resolveDateRangeValues',
        ],
    ],
    ['types/timeFrames.js', ['TimeFrames']],
    [
        'types/field.js',
        [
            'DimensionType',
            'FieldType',
            'isTableCalculation',
            'isCustomSqlDimension',
            'isDimension',
            'isField',
            'isFilterableItem',
        ],
    ],
    ['types/errors.js', ['NotImplementedError']],
    ['types/featureFlags.js', ['FeatureFlags']],
    ['utils/assertUnreachable.js', ['default as assertUnreachable']],
    [
        'utils/formatting.js',
        ['parseDate', 'formatDate', 'formatBoolean', 'getLocalTimeDisplay', 'isMomentInput'],
    ],
    ['utils/filters.js', ['timeframeToUnitOfTime', 'getFilterTypeFromItem']],
    ['utils/item.js', ['getItemId']],
    ['utils/scheduler.js', ['getTimezoneLabel', 'isValidTimezone']],
];

const writeCommonShim = (commonDist) => {
    mkdirSync(generatedDir, { recursive: true });
    const lines = COMMON_SHIM_EXPORTS.map(
        ([mod, names]) =>
            `export { ${names.join(', ')} } from '${path.join(commonDist, mod)}';`,
    );
    const out = path.join(generatedDir, 'common-shim.js');
    writeFileSync(out, `${lines.join('\n')}\n`);
    return out;
};

// ---------------------------------------------------------------------------
// 3. 依赖解析（node 解析 + 软链）+ stub 替换
// ---------------------------------------------------------------------------

const requireFromSpike = createRequire(path.join(spikeDir, 'resolve.js'));

const findPackageJson = (file) => {
    let dir = path.dirname(file);
    for (let i = 0; i < 12; i += 1) {
        const candidate = path.join(dir, 'package.json');
        if (existsSync(candidate)) return candidate;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
};

/** 裸包名 → 绝对文件路径；优先用 package.json 的 module（ESM）字段，并应用 browser 字段映射 */
const resolveBare = (specifier) => {
    let file;
    try {
        file = requireFromSpike.resolve(specifier);
    } catch {
        return null;
    }
    const isPackageRoot = specifier.startsWith('@')
        ? specifier.split('/').length === 2
        : !specifier.includes('/');
    const pkgJson = findPackageJson(file);
    if (isPackageRoot && pkgJson) {
        let pkg;
        try {
            pkg = JSON.parse(readFileSync(pkgJson, 'utf8'));
        } catch {
            pkg = null;
        }
        if (pkg) {
            const pkgRoot = path.dirname(pkgJson);
            if (pkg.module) {
                const candidate = path.resolve(pkgRoot, pkg.module);
                if (existsSync(candidate)) file = candidate;
            }
            // browser 字段：uuid 等包把 node 版入口映射到 browser 版
            if (pkg.browser) {
                if (typeof pkg.browser === 'string') {
                    const candidate = path.resolve(pkgRoot, pkg.browser);
                    if (existsSync(candidate)) file = candidate;
                } else {
                    const rel = path
                        .relative(pkgRoot, file)
                        .split(path.sep)
                        .join('/');
                    const mapped = pkg.browser[`./${rel}`] ?? pkg.browser[rel];
                    if (mapped) {
                        const candidate = path.resolve(pkgRoot, mapped);
                        if (existsSync(candidate)) file = candidate;
                    }
                }
            }
        }
    }
    return file;
};

const STUB_TARGETS = new Map([
    [
        path.join(frontendSrc, 'hooks', 'health', 'useHealth'),
        path.join(spikeDir, 'src', 'stubs', 'useHealth.ts'),
    ],
    [
        path.join(frontendSrc, 'hooks', 'useFieldValues'),
        path.join(spikeDir, 'src', 'stubs', 'useFieldValues.ts'),
    ],
    [
        path.join(frontendSrc, 'hooks', 'useProject'),
        path.join(spikeDir, 'src', 'stubs', 'useProject.ts'),
    ],
    [
        path.join(frontendSrc, 'hooks', 'useServerOrClientFeatureFlag'),
        path.join(spikeDir, 'src', 'stubs', 'useServerFeatureFlag.ts'),
    ],
]);

const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'];

const matchStub = (absPath) => {
    for (const ext of EXTENSIONS) {
        const stub = STUB_TARGETS.get(`${absPath}${ext}`);
        if (stub) return stub;
    }
    return null;
};

// ---------------------------------------------------------------------------
// 4. CSS module 处理
// ---------------------------------------------------------------------------

let cssChunks = [];

const scopeCssModule = (css, prefix) => {
    const classes = new Set();
    const scoped = css.replace(/\.([A-Za-z_][A-Za-z0-9_-]*)/g, (_m, cls) => {
        classes.add(cls);
        return `.${prefix}${cls}`;
    });
    const map = {};
    classes.forEach((cls) => {
        map[cls] = `${prefix}${cls}`;
    });
    return { scoped, map };
};

// ---------------------------------------------------------------------------
// 5. i18n key 抽取与 zh 子集
// ---------------------------------------------------------------------------

const extractI18nKeys = (file) => {
    const src = readFileSync(file, 'utf8');
    const keys = new Set();
    const literal =
        /\bt\(\s*'((?:[^'\\]|\\.)*)'|\bt\(\s*"((?:[^"\\]|\\.)*)"/g;
    let m = literal.exec(src);
    while (m) {
        keys.add((m[1] ?? m[2]).replace(/\\'/g, "'"));
        m = literal.exec(src);
    }
    const dotted = /\.t\(\s*'([^']+)'/g;
    m = dotted.exec(src);
    while (m) {
        keys.add(m[1]);
        m = dotted.exec(src);
    }
    const keyConst = /const\s+I18N_KEY\s*=\s*'([^']+)'/.exec(src);
    if (keyConst) {
        const tpl = new RegExp(`\\$\\{I18N_KEY\\}(?:\\.([A-Za-z0-9_]+))`, 'g');
        let t = tpl.exec(src);
        while (t) {
            keys.add(`${keyConst[1]}${t[1] ? `.${t[1]}` : ''}`);
            t = tpl.exec(src);
        }
    }
    return keys;
};

const lookupLocale = (localeJson, key) => {
    const parts = key.split('.');
    let cur = localeJson;
    for (const part of parts) {
        if (cur && typeof cur === 'object' && part in cur) {
            cur = cur[part];
        } else {
            return undefined;
        }
    }
    return cur;
};

const buildLocaleSubset = (keys, localeJson) => {
    const subset = {};
    const missing = [];
    for (const key of [...keys].sort()) {
        const value = lookupLocale(localeJson, key);
        if (value === undefined) {
            missing.push(key);
            continue;
        }
        const parts = key.split('.');
        let cur = subset;
        for (let i = 0; i < parts.length - 1; i += 1) {
            if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) {
                cur[parts[i]] = {};
            }
            cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = value;
    }
    return { subset, missing };
};

// ---------------------------------------------------------------------------
// 6. esbuild 插件
// ---------------------------------------------------------------------------

const makePlugins = ({ commonShim }) => {
    const resolvePlugin = {
        name: 'spike-resolve',
        setup(build) {
            build.onResolve({ filter: /.*/ }, (args) => {
                const spec = args.path;
                const importer = args.importer ?? '';
                if (spec.startsWith('node:')) return undefined;

                if (spec === '@lightdash/common') {
                    return { path: commonShim };
                }

                if (spec.startsWith('.')) {
                    const abs = path.resolve(path.dirname(importer), spec);
                    const stub = matchStub(abs);
                    if (stub) return { path: stub };
                    return undefined;
                }

                const resolved = resolveBare(spec);
                if (resolved) {
                    // moment-timezone 加载时区数据（~760KB）有副作用，但闭包里实际
                    // 用到的 common 函数都不碰 moment.tz；标记为无副作用让 tree-shaking
                    // 能把它整个摇掉。
                    const noSideEffects =
                        spec === 'moment-timezone' || spec === 'moment';
                    return { path: resolved, sideEffects: !noSideEffects };
                }
                return undefined;
            });
        },
    };

    const cssPlugin = {
        name: 'spike-css',
        setup(build) {
            build.onLoad({ filter: /\.css$/ }, (args) => {
                const raw = readFileSync(args.path, 'utf8');
                if (args.path.endsWith('.module.css')) {
                    const prefix = `${path
                        .basename(args.path, '.module.css')
                        .replace(/[^A-Za-z0-9]/g, '')}-`;
                    const { scoped, map } = scopeCssModule(raw, prefix);
                    cssChunks.push(scoped);
                    return {
                        contents: `export default ${JSON.stringify(map)};`,
                        loader: 'js',
                    };
                }
                cssChunks.push(raw);
                return { contents: 'export default {};', loader: 'js' };
            });
        },
    };

    return [resolvePlugin, cssPlugin];
};

// ---------------------------------------------------------------------------
// 7. 构建
// ---------------------------------------------------------------------------

const findEsbuild = () => {
    const dir = resolveBare('esbuild');
    if (!dir) throw new Error('找不到 esbuild');
    const pkgJson = findPackageJson(dir);
    const pkg = JSON.parse(readFileSync(pkgJson, 'utf8'));
    return path.join(path.dirname(pkgJson), pkg.main ?? 'index.js');
};

const runBuild = async ({ esbuild, entry, outfile, globalName, plugins }) => {
    const { build } = await import(esbuild);
    cssChunks = [];
    return build({
        entryPoints: [entry],
        bundle: true,
        platform: 'browser',
        format: 'iife',
        globalName,
        // 前端源码走的是 automatic JSX runtime（不 import React）；esbuild 默认是 classic，
        // 不显式指定会在运行时报 “React is not defined”
        jsx: 'automatic',
        target: 'es2020',
        outfile,
        minify: true,
        sourcemap: false,
        legalComments: 'eof',
        define: { 'process.env.NODE_ENV': '"production"' },
        plugins,
        metafile: true,
        logLevel: 'warning',
        absWorkingDir: spikeDir,
    });
};

const sizeOf = (file) => {
    const buf = readFileSync(file);
    return {
        bytes: buf.length,
        gzipBytes: gzipSync(buf, { level: 9 }).length,
    };
};

/** metafile inputs → 按来源包聚合（bytesInOutput 在 outputs[].inputs 里） */
const pkgNameFromStoreEntry = (entry) => {
    // 形如 '@mantine+core@6.0.22_peer...' 或 'lodash@4.17.21'
    if (entry.startsWith('@')) {
        const parts = entry.split('@');
        return `${parts[1].replace('+', '/')}@${parts[2].split('_')[0]}`;
    }
    const [name, version] = entry.split('@');
    return `${name}@${version}`;
};

const aggregateInputs = (metafile) => {
    const byPackage = new Map();
    const byFile = [];
    const outBytes = new Map();
    for (const [outFile, outInfo] of Object.entries(metafile.outputs ?? {})) {
        for (const [file, info] of Object.entries(outInfo.inputs ?? {})) {
            outBytes.set(file, (outBytes.get(file) ?? 0) + info.bytesInOutput);
        }
        void outFile;
    }
    for (const [file, info] of Object.entries(metafile.inputs)) {
        const abs = path.resolve(spikeDir, file);
        let pkg = 'other';
        if (abs.includes('/node_modules/.pnpm/')) {
            const rest = abs.split('/node_modules/.pnpm/')[1];
            const after = rest.split('/node_modules/')[0];
            pkg = pkgNameFromStoreEntry(after);
        } else if (abs.includes('/packages/common/dist/')) {
            pkg = '@lightdash/common';
        } else if (abs.startsWith(`${frontendSrc}/`)) {
            pkg = 'frontend(app source)';
        } else if (abs.startsWith(`${spikeDir}/`)) {
            pkg = 'spike';
        }
        const bytesInOutput = outBytes.get(file) ?? 0;
        const cur = byPackage.get(pkg) ?? {
            pkg,
            sourceBytes: 0,
            outputBytes: 0,
            files: 0,
        };
        cur.sourceBytes += info.bytes;
        cur.outputBytes += bytesInOutput;
        cur.files += 1;
        byPackage.set(pkg, cur);
        byFile.push({
            file: abs.replace(`${root}/`, ''),
            bytes: info.bytes,
            bytesInOutput,
        });
    }
    return {
        byPackage: [...byPackage.values()].sort(
            (a, b) => b.outputBytes - a.outputBytes,
        ),
        byFile: byFile.sort((a, b) => b.bytesInOutput - a.bytesInOutput),
    };
};

const main = async () => {
    const linked = prepareNodeModules();
    log('linked deps:');
    linked.forEach((l) => log(`  ${l}`));

    const commonDist = findCommonDist();
    log(`@lightdash/common dist: ${commonDist}`);
    const commonShim = writeCommonShim(commonDist);

    const esbuild = findEsbuild();
    const plugins = makePlugins({ commonShim });

    mkdirSync(outDir, { recursive: true });
    mkdirSync(generatedDir, { recursive: true });

    const localeZh = JSON.parse(
        readFileSync(
            path.join(frontendDir, 'public', 'locales', 'zh', 'translation.json'),
            'utf8',
        ),
    );
    const localeEn = JSON.parse(
        readFileSync(
            path.join(frontendDir, 'public', 'locales', 'en', 'translation.json'),
            'utf8',
        ),
    );

    // ---- phase 1：主 bundle（先用空语言包占位，拿到真实闭包）----
    writeFileSync(
        path.join(generatedDir, 'zh-subset.json'),
        `${JSON.stringify({}, null, 2)}\n`,
    );
    const mainOut = path.join(outDir, 'filter-bar.js');
    const phase1 = await runBuild({
        esbuild,
        entry: path.join(spikeDir, 'src', 'entry.tsx'),
        outfile: mainOut,
        globalName: 'LightdashFilterBar',
        plugins,
    });

    // ---- i18n：从 phase 1 的 metafile 拿到前端闭包，抽取 key，生成 zh 子集 ----
    const frontendFiles = Object.keys(phase1.metafile.inputs)
        .map((f) => path.resolve(spikeDir, f))
        .filter((f) => f.startsWith(`${frontendSrc}/`));
    const i18nKeys = new Set();
    frontendFiles.forEach((f) => {
        extractI18nKeys(f).forEach((k) => i18nKeys.add(k));
    });
    const { subset, missing } = buildLocaleSubset(i18nKeys, localeZh);
    const missingEn = buildLocaleSubset(i18nKeys, localeEn).missing;
    writeFileSync(
        path.join(generatedDir, 'zh-subset.json'),
        `${JSON.stringify(subset, null, 2)}\n`,
    );

    // ---- phase 2：最终 bundle ----
    const phase2 = await runBuild({
        esbuild,
        entry: path.join(spikeDir, 'src', 'entry.tsx'),
        outfile: mainOut,
        globalName: 'LightdashFilterBar',
        plugins,
    });
    writeFileSync(
        path.join(outDir, 'filter-bar.css'),
        cssChunks.join('\n/* ---- next css ---- */\n'),
    );
    writeFileSync(
        path.join(outDir, 'metafile.json'),
        JSON.stringify(phase2.metafile, null, 2),
    );

    // ---- 基线 (a) react + react-dom； (b) + Mantine ----
    const baseA = await runBuild({
        esbuild,
        entry: path.join(spikeDir, 'src', 'baseline-react.tsx'),
        outfile: path.join(outDir, 'baseline-react.js'),
        globalName: 'SpikeBaselineReact',
        plugins,
    });
    const baseB = await runBuild({
        esbuild,
        entry: path.join(spikeDir, 'src', 'baseline-mantine.tsx'),
        outfile: path.join(outDir, 'baseline-mantine.js'),
        globalName: 'SpikeBaselineMantine',
        plugins,
    });

    const sizes = {
        baselineReact: sizeOf(path.join(outDir, 'baseline-react.js')),
        baselineMantine: sizeOf(path.join(outDir, 'baseline-mantine.js')),
        filterBar: sizeOf(mainOut),
        filterBarCss: sizeOf(path.join(outDir, 'filter-bar.css')),
    };
    writeFileSync(
        path.join(outDir, 'sizes.json'),
        `${JSON.stringify(sizes, null, 2)}\n`,
    );

    const agg = aggregateInputs(phase2.metafile);
    writeFileSync(
        path.join(outDir, 'aggregate.json'),
        `${JSON.stringify(agg, null, 2)}\n`,
    );

    const report = {
        sizes,
        frontendFilesInClosure: frontendFiles.map((f) =>
            f.replace(`${frontendSrc}/`, ''),
        ),
        frontendFileCount: frontendFiles.length,
        i18nKeyCount: i18nKeys.size,
        i18nMissingZh: missing,
        i18nMissingEn: missingEn,
        topPackages: agg.byPackage.slice(0, 20),
        topFiles: agg.byFile.slice(0, 30),
        baselineReactTop: aggregateInputs(baseA.metafile).byPackage.slice(0, 8),
        baselineMantineTop: aggregateInputs(baseB.metafile).byPackage.slice(0, 8),
    };
    writeFileSync(
        path.join(outDir, 'report.json'),
        `${JSON.stringify(report, null, 2)}\n`,
    );

    log('');
    log('sizes:');
    Object.entries(sizes).forEach(([k, v]) => {
        log(
            `  ${k}: ${(v.bytes / 1024).toFixed(1)} KB min / ${(
                v.gzipBytes / 1024
            ).toFixed(1)} KB gzip`,
        );
    });
    log(`frontend files in closure: ${frontendFiles.length}`);
    log(`i18n keys: ${i18nKeys.size} (missing zh: ${missing.length})`);
    log('top packages:');
    agg.byPackage.slice(0, 12).forEach((p) => {
        log(
            `  ${(p.outputBytes / 1024).toFixed(1).padStart(8)} KB out  ` +
                `${(p.sourceBytes / 1024).toFixed(1).padStart(8)} KB src  ` +
                `${p.files.toString().padStart(4)} files  ${p.pkg}`,
        );
    });
};

main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
