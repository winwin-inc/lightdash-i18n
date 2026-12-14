import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import yaml from 'js-yaml';
import { CliError } from '../cli/errors';
import { ExitCode } from '../cli/exitCodes';
import type { OAuthCredentials } from '../types';
import {
    ensureConfigDir,
    ensureFileMode,
    getConfigDir,
    getConfigFilePath,
    type EnvVars,
} from './paths';
import {
    defaultConfig,
    getConfigPathForDisplay,
    readConfig,
    writeConfig,
} from './store';

const isPosix = process.platform !== 'win32';

/** 每个用例独立的临时配置环境（os.tmpdir + mkdtemp，绝不碰真实 ~/.config） */
const makeTempEnv = async (): Promise<{
    env: EnvVars;
    dir: string;
    file: string;
}> => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'msy-x-config-'));
    const file = path.join(dir, 'config.yaml');
    return { env: { MSY_X_CONFIG: file }, dir, file };
};

const getMode = async (target: string): Promise<number> =>
    // eslint-disable-next-line no-bitwise
    (await stat(target)).mode & 0o777;

test('文件不存在时返回内置默认配置（设计稿 §4.2）', async () => {
    const { env } = await makeTempEnv();
    const config = await readConfig(env);
    assert.equal(config.currentSite, 'x');
    assert.equal(config.sites.x!.mcpUrl, 'https://x.brandct.com/api/v1/mcp');
    assert.equal(config.sites.x!.authMode, 'oauth');
    assert.equal(config.sites.x!.authHeader, 'authorization');
    assert.equal(
        config.sites.inner!.mcpUrl,
        'https://lightdash.banmahui.cn/api/v1/mcp',
    );
    assert.equal(config.sites.inner!.authMode, 'pat');
    assert.equal(config.sites.inner!.authHeader, 'authorization');
    assert.deepEqual(config.auth, {});
});

test('MSY_X_CONFIG（默认 env）生效：目录取文件所在目录', async () => {
    const { dir, file } = await makeTempEnv();
    const previous = process.env.MSY_X_CONFIG;
    process.env.MSY_X_CONFIG = file;
    try {
        // 不传 env，走 process.env 默认路径（只读路径计算，不落盘）
        assert.equal(getConfigDir(), dir);
        assert.equal(getConfigFilePath(), file);
    } finally {
        if (previous === undefined) {
            delete process.env.MSY_X_CONFIG;
        } else {
            process.env.MSY_X_CONFIG = previous;
        }
    }
});

test('坏 YAML → CliError CONFIG（退 2），且原文件不被改写', async () => {
    const { env, file } = await makeTempEnv();
    const broken = 'currentSite: x\nsites: {invalid: yaml:'; // 未闭合 flow mapping
    await writeFile(file, broken, 'utf8');

    await assert.rejects(
        readConfig(env),
        (error: unknown) => {
            assert.ok(error instanceof CliError, '应为 CliError');
            assert.equal(error.code, 'CONFIG');
            assert.equal(error.exitCode, ExitCode.USAGE);
            assert.match(error.hint ?? '', /doctor/);
            return true;
        },
    );
    // 只读不写：原文件内容逐字节保留
    assert.equal(await readFile(file, 'utf8'), broken);
});

test('YAML 合法但结构非法 → CliError CONFIG，原文件同样保留', async () => {
    const { env, file } = await makeTempEnv();
    const invalid = 'currentSite: x\n'; // 缺 sites / auth
    await writeFile(file, invalid, 'utf8');
    await assert.rejects(readConfig(env), (error: unknown) => {
        assert.ok(error instanceof CliError);
        assert.equal(error.code, 'CONFIG');
        return true;
    });
    assert.equal(await readFile(file, 'utf8'), invalid);

    const badEnum = [
        'currentSite: x',
        'sites:',
        '  x:',
        '    mcpUrl: https://x.brandct.com/api/v1/mcp',
        '    authMode: magic',
        '    authHeader: authorization',
        'auth: {}',
        '',
    ].join('\n');
    await writeFile(file, badEnum, 'utf8');
    await assert.rejects(readConfig(env), /CliError|authMode|结构/);
    assert.equal(await readFile(file, 'utf8'), badEnum);
});

/** 线上案例（2026-12-14，Windows）：手工/外部写入的配置只有 currentSite + sites，没有 auth */
const CONFIG_WITHOUT_AUTH = [
    'currentSite: x',
    'sites:',
    '  x:',
    '    mcpUrl: https://x.brandct.com/api/v1/mcp',
    '    authMode: oauth',
    '    authHeader: authorization',
    '',
].join('\n');

test('缺 auth 键 → 按空记录读（即未登录），原文件保留', async () => {
    const { env, file } = await makeTempEnv();
    await writeFile(file, CONFIG_WITHOUT_AUTH, 'utf8');

    const config = await readConfig(env);
    assert.equal(config.currentSite, 'x');
    assert.equal(config.sites.x!.mcpUrl, 'https://x.brandct.com/api/v1/mcp');
    assert.deepEqual(config.auth, {});
    // 只读不写：不会因为「补默认值」就动用户的文件
    assert.equal(await readFile(file, 'utf8'), CONFIG_WITHOUT_AUTH);
});

test('auth: 留空（YAML null）→ 同样按空记录处理；两次读取不共享同一个对象', async () => {
    const { env, file } = await makeTempEnv();
    await writeFile(file, `${CONFIG_WITHOUT_AUTH}auth:\n`, 'utf8');

    const first = await readConfig(env);
    const second = await readConfig(env);
    assert.deepEqual(first.auth, {});
    assert.notEqual(first.auth, second.auth, '每次解析应是全新对象，避免原地改写跨次串台');
    // 原地改写内存里的 auth 不会污染下一次读取，也不会动文件
    first.auth.x = { mode: 'pat', pat: 'ldpat_testtoken0000000000000000000000' };
    assert.deepEqual((await readConfig(env)).auth, {});
    assert.equal(
        await readFile(file, 'utf8'),
        `${CONFIG_WITHOUT_AUTH}auth:\n`,
    );
});

test('auth 存在但不是 mapping（auth: "x"）→ 仍报 CONFIG，且 message 点名出错路径', async () => {
    const { env, file } = await makeTempEnv();
    await writeFile(file, `${CONFIG_WITHOUT_AUTH}auth: not-a-map\n`, 'utf8');

    await assert.rejects(
        readConfig(env),
        (error: unknown) => {
            assert.ok(error instanceof CliError, '应为 CliError');
            assert.equal(error.code, 'CONFIG');
            assert.equal(error.exitCode, ExitCode.USAGE);
            // 此前只有「结构与预期不符」，看不出缺/错的是哪个键
            assert.match(error.message, /^配置文件结构与预期不符：.*（auth: /);
            return true;
        },
    );
});

test('空文件 → 报 CONFIG，message 提示「配置为空」而不是「(根): 缺失」', async () => {
    const { env, file } = await makeTempEnv();
    await writeFile(file, '', 'utf8');

    await assert.rejects(
        readConfig(env),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.equal(error.code, 'CONFIG');
            assert.match(error.message, /（配置为空或不是 YAML 对象，顶层应为 mapping）$/);
            return true;
        },
    );
});

test('缺 sites → 报 CONFIG，message 里标出「sites: 缺失」', async () => {
    const { env, file } = await makeTempEnv();
    await writeFile(file, 'currentSite: x\n', 'utf8');

    await assert.rejects(
        readConfig(env),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            assert.equal(error.code, 'CONFIG');
            assert.match(error.message, /（sites: 缺失）$/);
            return true;
        },
    );
});

test('CONFIG message 最多列 3 条 issue，超出标注总数；只钉契约不钉 zod 原文', async () => {
    const { env, file } = await makeTempEnv();
    const site = (name: string): string[] => [
        `  ${name}:`,
        '    mcpUrl: https://x.invalid.test/api/v1/mcp',
        '    authMode: magic',
        '    authHeader: authorization',
    ];
    await writeFile(
        file,
        ['currentSite: x', 'sites:', ...['a', 'b', 'c', 'd', 'e'].flatMap(site), ''].join(
            '\n',
        ),
        'utf8',
    );

    await assert.rejects(
        readConfig(env),
        (error: unknown) => {
            assert.ok(error instanceof CliError);
            // 前 3 条按顺序出现、第 4/5 条不出现、末尾标注总数；zod 英文原文不做精确断言
            assert.match(error.message, /sites\.a\.authMode:[^；]*；sites\.b\.authMode:[^；]*；sites\.c\.authMode:[^；]*…，共 5 项）$/);
            assert.doesNotMatch(error.message, /sites\.[de]\./);
            return true;
        },
    );
});

test('writeConfig 原子写：内容正确、文件 0600、目录 0700、无临时文件残留', async () => {
    const { env, dir, file } = await makeTempEnv();
    const config = defaultConfig();
    config.auth.x = { mode: 'pat', pat: 'ldpat_testtoken0000000000000000000000' };
    await writeConfig(config, env);

    const text = await readFile(file, 'utf8');
    assert.ok(typeof yaml.load(text) === 'object', '落盘内容应是合法 YAML 对象');
    assert.deepEqual(await readConfig(env), config);

    if (isPosix) {
        assert.equal(await getMode(file), 0o600);
        assert.equal(await getMode(dir), 0o700);
    }
    const entries = (await readdir(dir)).sort();
    assert.deepEqual(entries, ['config.yaml']);
});

test('OAuth 凭证（含 null 字段）读写往返一致', async () => {
    const { env } = await makeTempEnv();
    const config = defaultConfig();
    const oauth: OAuthCredentials = {
        mode: 'oauth',
        clientId: 'msy-x-cli',
        clientSecret: null,
        redirectUri: 'http://127.0.0.1:53721/callback',
        accessToken: 'at_test',
        accessExpiresAt: '2026-11-16T12:00:00.000Z',
        refreshToken: null,
        scope: 'mcp:read',
    };
    config.auth.x = oauth;
    await writeConfig(config, env);
    assert.deepEqual((await readConfig(env)).auth.x, oauth);
});

test('writeConfig 自动创建缺失目录（0700）并写文件（0600）', async () => {
    const { dir } = await makeTempEnv();
    const nested = path.join(dir, 'nested', 'deep');
    const file = path.join(nested, 'config.yaml');
    await writeConfig(defaultConfig(), { MSY_X_CONFIG: file });
    if (isPosix) {
        assert.equal(await getMode(nested), 0o700);
        assert.equal(await getMode(file), 0o600);
    }
    assert.deepEqual(await readConfig({ MSY_X_CONFIG: file }), defaultConfig());
});

test('ensureConfigDir 幂等且保持 0700；ensureFileMode 收敛到 0600', async () => {
    const { env, dir } = await makeTempEnv();
    await ensureConfigDir(env);
    await ensureConfigDir(env);
    if (isPosix) {
        assert.equal(await getMode(dir), 0o700);
        const loose = path.join(dir, 'loose.txt');
        await writeFile(loose, 'x', { mode: 0o644 });
        await ensureFileMode(loose);
        assert.equal(await getMode(loose), 0o600);
    }
});

test('getConfigPathForDisplay 返回 MSY_X_CONFIG 指定的绝对路径（不含任何凭证）', async () => {
    const { file } = await makeTempEnv();
    const displayed = getConfigPathForDisplay({ MSY_X_CONFIG: file });
    assert.equal(displayed, file);
    assert.doesNotMatch(displayed, /ldpat_|access_token/i);
});
