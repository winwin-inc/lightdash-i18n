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

/** 包目录 → 入口文件（index.js / exports.import / module / main） */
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
 * 解析裸包名（可带子路径）到具体文件；失败返回 null。
 * 只在本包没有安装依赖（共享 node_modules 软链的 worktree）时才走后面的兜底。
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
        const joined = subPath ? path.join(resolved, subPath) : resolved;
        const target = joined && existsSync(joined) ? resolveDirEntry(joined) : null;
        if (target && existsSync(target) && statSync(target).isFile()) {
            log(`${specifier} -> ${target}`);
            return target;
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
    };
    writeFileSync(path.join(distDir, 'version.json'), `${JSON.stringify(versionInfo, null, 2)}\n`);

    const topLevel = {};
    for (const [file, info] of Object.entries(result.metafile.inputs)) {
        const key = file.includes('/node_modules/.pnpm/')
            ? file.split('/node_modules/.pnpm/')[1].split('/node_modules/')[0]
            : file.startsWith(pkgPrefix)
              ? `lightdash-render/${file.slice(pkgPrefix.length)}`
              : file;
        topLevel[key] = (topLevel[key] ?? 0) + info.bytes;
    }
    const top = Object.entries(topLevel)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([k, v]) => `  ${(v / 1024).toFixed(0).padStart(6)} KB  ${k}`)
        .join('\n');

    return {
        outfile,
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
            'top inputs by source size:',
            top,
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
