#!/usr/bin/env node
/**
 * pack-cli.mjs — 把 msy-x-cli 打成「自包含」npm tgz 并生成校验和。
 *
 * 用法（= `pnpm pack:tgz` 的后半步，需先 `pnpm build`）：
 *   node scripts/pack-cli.mjs
 *
 * 为什么要自包含（docs/cli/msy-x-cli-design.md §4）：
 *   `npm install -g <tgz>` 只会从 CDN 下载这一个 tgz；清单里 `dependencies`
 *   的传递依赖（~100 个包、~200 次请求）全部走用户环境的 npm 源。豆包沙箱
 *   实测：主包 276 ms，依赖 55 s，且任一请求失败即整体安装失败。所以发布物
 *   用 esbuild 把运行时依赖打进单文件，清单固定 `dependencies: {}`，
 *   安装 0 次 npm 源请求。
 *
 * 行为（docs/cli/msy-x-cli-design.md §4 / dev-plan §P4-1）：
 *   1. 前置检查：dist/index.js 必须存在，否则提示先 `pnpm build`；
 *   2. esbuild bundle：dist/index.js（tsc 产物，保证发出去的就是类型检查过的代码）
 *      → dist-msy-x/stage/dist/index.js（单文件、CJS、platform=node、target=node20，
 *      保留入口 shebang；esbuild 有任何 warning 也视为失败）；
 *   3. 生成发布用 package.json（dependencies 固定 {}）并把 README.md 复制进 stage；
 *   4. 自包含冒烟：把 bundle 拷到系统临时目录（没有 node_modules 祖先链），
 *      直接 `node dist/index.js --version` / `--help` / `auth status`，
 *      证明运行时不缺任何模块；
 *   5. 在 stage 目录执行 `npm pack --silent`，把 tgz 移到 `dist-msy-x/`
 *      （先清掉同名旧产物）；
 *   6. 计算 sha256，写同级 `<tgz>.sha256` 文件（格式 `<hex>  <filename>`，
 *      与 `sha256sum` 一致，可在 dist-msy-x 内 `sha256sum -c` 校验）；
 *   7. stdout 只输出两行机器可读信息：`tgz=<abs path>` 与 `sha256=<hex>`；
 *      进度写 stderr；任何失败写 stderr 并以非 0 退出。
 *
 * 纪律：不要在包目录直接 `npm pack`——那会打出带 dependencies 的旧式包，
 * 用户安装时又会去 npm 源拉依赖。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { build, stop } from 'esbuild';

const fail = (message) => {
    process.stderr.write(`pack-cli: ${message}\n`);
    process.exit(1);
};
const info = (message) => {
    process.stderr.write(`pack-cli: ${message}\n`);
};

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(pkgRoot, 'dist-msy-x');
const stageDir = path.join(outDir, 'stage');
const distEntry = path.join(pkgRoot, 'dist', 'index.js');
const stageEntry = path.join(stageDir, 'dist', 'index.js');
const SHEBANG = '#!/usr/bin/env node';

const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
const version = String(pkg.version);

// 1) 前置检查：没构建就明确报错，不打半截包
if (!existsSync(distEntry)) {
    fail('dist/index.js 不存在：请先执行 `pnpm build`（或直接 `pnpm pack:tgz`）再打包');
}
// npm 的 tgz 命名规则：包名去掉开头的 @、把 / 换成 -，再接 -<version>.tgz
const shortName = pkg.name.replace(/^@/, '').replace('/', '-');
const expectedTgz = `${shortName}-${version}.tgz`;
const isOwnArtifact = (name) => name.startsWith(`${shortName}-`) && /\.tgz(\.sha256)?$/.test(name);

// 先清掉本包旧 tgz/.sha256 再动手：本次打包失败时，目录里不能留着一份
// 「sha 能校验通过、但与当前源码不符」的上次产物（CI 失败即中止不会上传，本地手工重打会踩）
try {
    mkdirSync(outDir, { recursive: true });
    for (const name of readdirSync(outDir)) {
        if (isOwnArtifact(name)) {
            rmSync(path.join(outDir, name), { force: true });
        }
    }
} catch (error) {
    fail(`清理 dist-msy-x/ 旧产物失败：${error instanceof Error ? error.message : String(error)}`);
}

// 2) esbuild 单文件 bundle（stage 每次重建，避免旧产物混入）
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(path.dirname(stageEntry), { recursive: true });
let warnings;
try {
    ({ warnings } = await build({
        entryPoints: [distEntry],
        outfile: stageEntry,
        bundle: true,
        platform: 'node',
        target: 'node20',
        format: 'cjs',
        charset: 'utf8',
        logLevel: 'silent',
        absWorkingDir: pkgRoot,
    }));
} catch (error) {
    const details = (error && Array.isArray(error.errors) ? error.errors : [])
        .map((e) => `${e.text}${e.location ? ` (${e.location.file}:${e.location.line})` : ''}`)
        .join('\n  ');
    fail(`esbuild 打包失败：${details || (error instanceof Error ? error.message : String(error))}`);
} finally {
    await stop();
}
if (warnings.length > 0) {
    fail(`esbuild 有 warning，发布物不允许带 warning 打包：\n  ${warnings
        .map((w) => `${w.text}${w.location ? ` (${w.location.file}:${w.location.line})` : ''}`)
        .join('\n  ')}`);
}
const firstLine = readFileSync(stageEntry, 'utf8').split('\n', 1)[0];
if (firstLine !== SHEBANG) {
    fail(`bundle 首行不是 ${SHEBANG}（实际：${JSON.stringify(firstLine)}），bin 无法直接执行`);
}
info(`bundle 完成：${path.relative(pkgRoot, stageEntry)}（${Math.round(readFileSync(stageEntry).length / 1024)} KB）`);

// 3) 发布清单：只保留 bin 运行所需字段，dependencies 固定为 {}；
//    故意不发 .d.ts / .js.map——纯 CLI 不作为库 import，bundle 未压缩栈可读
const manifest = {
    name: pkg.name,
    version,
    license: pkg.license,
    description: pkg.description,
    bin: pkg.bin,
    main: 'dist/index.js',
    engines: pkg.engines,
    publishConfig: pkg.publishConfig,
    files: ['dist/index.js', 'README.md'],
    dependencies: {},
};
writeFileSync(path.join(stageDir, 'package.json'), `${JSON.stringify(manifest, null, 4)}\n`);
copyFileSync(path.join(pkgRoot, 'README.md'), path.join(stageDir, 'README.md'));

// 4) 自包含冒烟：临时目录没有 node_modules 祖先链，缺任何模块都会在这里炸
const smoke = () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'msy-x-pack-smoke-'));
    try {
        mkdirSync(path.join(root, 'dist'));
        copyFileSync(stageEntry, path.join(root, 'dist', 'index.js'));
        // 只继承与 CLI 无关的系统变量：去掉 MSY_X_*（PAT / SITE / DEBUG 会改变行为）和
        // NODE_*（NODE_PATH / NODE_OPTIONS），并把 HOME 指到临时目录——连 ~/.node_modules
        // 这条不依赖祖先链的全局查找路径也不给，缺模块必炸
        const env = Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !/^(MSY_X_|NODE_)/i.test(key)),
        );
        env.HOME = root;
        env.USERPROFILE = root;
        env.MSY_X_CONFIG = path.join(root, 'none.yaml');
        const run = (args) => spawnSync(process.execPath, [path.join('dist', 'index.js'), ...args], {
            cwd: root,
            encoding: 'utf8',
            env,
            timeout: 30_000,
        });
        const versionRun = run(['--version']);
        if (versionRun.status !== 0 || versionRun.stdout.trim() !== `msy-x ${version}`) {
            return `--version 输出与预期不符：status=${versionRun.status} stdout=${JSON.stringify(versionRun.stdout)} stderr=${JSON.stringify(versionRun.stderr)}`;
        }
        const helpRun = run(['--help']);
        if (helpRun.status !== 0 || !helpRun.stdout.includes('login')) {
            return `--help 失败或不含 login：status=${helpRun.status} stderr=${JSON.stringify(helpRun.stderr)}`;
        }
        const statusRun = run(['auth', 'status']);
        if (statusRun.status !== 0 || !statusRun.stdout.trimStart().startsWith('{"logged_in":')) {
            return `auth status 失败或首键不是 logged_in：status=${statusRun.status} stdout=${JSON.stringify(statusRun.stdout)} stderr=${JSON.stringify(statusRun.stderr)}`;
        }
        return null;
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
};
const smokeError = smoke();
if (smokeError) {
    fail(`自包含冒烟失败（bundle 运行时仍依赖外部模块？）：${smokeError}`);
}
info('自包含冒烟通过：--version / --help / auth status');

// 5) npm pack（本地 tar 打包，不发网络请求；产出文件名走 stdout）
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const pack = spawnSync(npmBin, ['pack', '--silent'], {
    cwd: stageDir,
    encoding: 'utf8',
    // Windows 上 npm 是 .cmd，Node ≥ 20.12 不允许无 shell 直接 spawn
    shell: process.platform === 'win32',
});
if (pack.error) {
    fail(`无法执行 npm（${npmBin} pack）：${pack.error.message}`);
}
if (pack.status !== 0) {
    const detail = (pack.stderr ?? '').trim() || '(无 stderr)';
    fail(`npm pack 失败（exit ${pack.status}）：${detail}`);
}

const tgzName = (pack.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.tgz'))
    .pop();
if (!tgzName) {
    fail(`npm pack 未返回 .tgz 文件名，原始输出：${JSON.stringify(pack.stdout ?? '')}`);
}
if (tgzName.includes('/') || tgzName.includes('\\')) {
    fail(`npm pack 返回了带路径的文件名 ${tgzName}，与预期不符`);
}
const srcTgz = path.join(stageDir, tgzName);
if (!existsSync(srcTgz)) {
    fail(`npm pack 声称产出 ${tgzName}，但文件不存在`);
}
if (tgzName !== expectedTgz) {
    fail(`npm pack 产出文件名 ${tgzName} 与预期 ${expectedTgz} 不符`);
}

// 移入 dist-msy-x/（旧产物已在步骤 1 清掉）
try {
    renameSync(srcTgz, path.join(outDir, tgzName));
} catch (error) {
    rmSync(srcTgz, { force: true });
    fail(`移动产物到 dist-msy-x/ 失败：${error instanceof Error ? error.message : String(error)}`);
}
const destTgz = path.join(outDir, tgzName);

// 6) sha256 校验和（`<hex>  <filename>`，两个空格，兼容 sha256sum -c）
let hex;
try {
    const buf = readFileSync(destTgz);
    hex = createHash('sha256').update(buf).digest('hex');
    writeFileSync(`${destTgz}.sha256`, `${hex}  ${tgzName}\n`);
    info(`tgz ${Math.round(buf.length / 1024)} KB，清单 dependencies={}，安装不访问 npm 源`);
} catch (error) {
    fail(`生成 sha256 失败：${error instanceof Error ? error.message : String(error)}`);
}

// 7) 机器可读输出（stdout 仅此两行）
process.stdout.write(`tgz=${path.resolve(destTgz)}\nsha256=${hex}\n`);
