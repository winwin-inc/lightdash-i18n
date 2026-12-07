#!/usr/bin/env -S npx tsx
/**
 * 真实 fixture 冒烟：读 capture 目录（`charts/<slug>/{chart.yml,query.json,result.json}`），
 * 按 Python 侧 `cli/render/pipeline.py::build_chart_request` 的口径组装契约请求，
 * 每 50 张一批喂给渲染层，输出状态统计与错误 / 降级清单。
 *
 * 用法（在 packages/lightdash-render 下）：
 *   npx tsx scripts/smoke.ts --fixtures /tmp/smoke-anon                       # 进程内：直接调 src 的 renderRequest
 *   npx tsx scripts/smoke.ts --fixtures /tmp/smoke-anon --dist dist/lightdash-render.mjs
 *                                                                              # 每批起一个 node 进程跑 bundle
 *                                                                              # （stdin/stdout 协议，同 Python ssr.run_renderer）
 *   可选：--json out.json（完整报告）、--baseline before.json（与基线逐图对比）、--batch 50、--show 20、
 *        --only id1,id2（只跑这几张）、--out dir（把每张的 svg / html 片段落到目录，便于肉眼核对）
 *
 * 状态口径同 Python `RenderedChart.status`：
 *   error=null → 有 degraded 为 degraded，否则 rendered
 *   error.code = UNSUPPORTED_CHART_TYPE → unsupported；NO_DATA → empty（结果为空，不是渲染错误）；其余 → error
 * custom（Vega-Lite）自 0.3.0 起由本包做 spec 预处理（kind vega-spec，见 src/vega/）；本脚本仍只把 custom 计数、
 * 不送渲染（报告口径不变：spec 的引擎在 Python 侧 vl-convert，不在这里）。
 *
 * 只读本地文件、不触网、不写仓库内文件；报告默认写到 /tmp。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseRenderRequest, type RenderRequest, type RenderChartResult } from '../src/contract';
import { renderRequest } from '../src/render';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');
const root = path.resolve(pkgDir, '..', '..');

type Json = Record<string, unknown>;

const STANDARD_TYPES = new Set([
    'cartesian',
    'pie',
    'funnel',
    'treemap',
    'table',
    'big_number',
    'markdown',
]);
const CHART_KEYS = [
    'chartConfig',
    'metricQuery',
    'tableConfig',
    'pivotConfig',
    'colorPalette',
    'metadata',
];
const SMOKE_SIZE = { width: 720, height: 460 };
const DEFAULT_FONT_FAMILY = 'Noto Sans CJK SC';

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

type Args = {
    fixtures: string;
    dist: string | null;
    json: string | null;
    baseline: string | null;
    batch: number;
    show: number;
    fontFamily: string;
    only: string[] | null;
    out: string | null;
};

const parseArgs = (argv: string[]): Args => {
    const args: Args = {
        fixtures: '',
        dist: null,
        json: null,
        baseline: null,
        batch: 50,
        show: 20,
        fontFamily: process.env.SMOKE_FONT_FAMILY ?? DEFAULT_FONT_FAMILY,
        only: null,
        out: null,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i]!;
        const next = (): string => {
            i += 1;
            const value = argv[i];
            if (value === undefined) throw new Error(`${arg} 缺少参数值`);
            return value;
        };
        switch (arg) {
            case '--fixtures':
                args.fixtures = next();
                break;
            case '--dist':
                args.dist = next();
                break;
            case '--json':
                args.json = next();
                break;
            case '--baseline':
                args.baseline = next();
                break;
            case '--batch':
                args.batch = parseInt(next(), 10);
                break;
            case '--show':
                args.show = parseInt(next(), 10);
                break;
            case '--font':
                args.fontFamily = next();
                break;
            case '--only':
                args.only = next()
                    .split(',')
                    .map((id) => id.trim())
                    .filter(Boolean);
                break;
            case '--out':
                args.out = next();
                break;
            default:
                throw new Error(`未知参数：${arg}`);
        }
    }
    if (!args.fixtures) throw new Error('缺少 --fixtures <capture 目录>');
    if (!Number.isInteger(args.batch) || args.batch < 1) throw new Error('--batch 必须是正整数');
    return args;
};

// ---------------------------------------------------------------------------
// YAML：优先本包 / 仓库根的 node_modules，其次 .pnpm store（本包未安装依赖的 worktree）
// ---------------------------------------------------------------------------

type YamlModule = { parse(input: string): unknown };

const resolveYamlModule = (): string => {
    const require = createRequire(path.join(pkgDir, 'package.json'));
    const store = path.join(root, 'node_modules', '.pnpm');
    const candidates: Array<() => string | null> = [
        () => {
            try {
                return require.resolve('yaml');
            } catch {
                return null;
            }
        },
        () => {
            if (!existsSync(store)) return null;
            const versions = readdirSync(store)
                .filter((entry) => entry.startsWith('yaml@'))
                .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
            const dir = versions[0]
                ? path.join(store, versions[0], 'node_modules', 'yaml')
                : null;
            return dir && existsSync(path.join(dir, 'package.json')) ? dir : null;
        },
    ];
    for (const candidate of candidates) {
        const resolved = candidate();
        if (resolved && existsSync(resolved)) {
            const entry = resolved.endsWith('.js') || resolved.endsWith('.mjs')
                ? resolved
                : path.join(resolved, 'dist', 'index.js');
            if (existsSync(entry)) return entry;
        }
    }
    throw new Error('找不到 yaml 包（解析 chart.yml 需要）');
};

const loadYaml = async (): Promise<YamlModule> => {
    const mod = (await import(pathToFileURL(resolveYamlModule()).href)) as unknown as {
        default?: YamlModule;
        parse?: YamlModule['parse'];
    };
    const candidate = mod.parse ? (mod as unknown as YamlModule) : mod.default;
    if (!candidate || typeof candidate.parse !== 'function') {
        throw new Error('yaml 模块没有 parse()');
    }
    return candidate;
};

// ---------------------------------------------------------------------------
// 请求组装（镜像 pipeline.build_chart_request）
// ---------------------------------------------------------------------------

const stripNone = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stripNone);
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value as Json)
                .filter(([, v]) => v !== null)
                .map(([k, v]) => [k, stripNone(v)]),
        );
    }
    return value;
};

/** fields / columns 里缺 `name` 的项补成字段 id（pipeline._ensure_field_names） */
const ensureFieldNames = (results: Json): void => {
    for (const key of ['fields', 'columns']) {
        const items = results[key];
        if (!items || typeof items !== 'object' || Array.isArray(items)) continue;
        for (const [fieldId, meta] of Object.entries(items as Json)) {
            if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
                const m = meta as Json;
                if (typeof m.name !== 'string') m.name = fieldId;
            }
        }
    }
};

type ChartInput = {
    id: string;
    type: string;
    chart: Json;
    results: Json;
};

const chartTypeOf = (chart: Json): string => {
    const config = chart.chartConfig;
    const value = config && typeof config === 'object' ? (config as Json).type : undefined;
    return String(value || 'unknown');
};

const loadJobs = (fixtures: string, yaml: YamlModule): ChartInput[] => {
    const chartsDir = path.join(fixtures, 'charts');
    if (!existsSync(chartsDir)) throw new Error(`目录不存在：${chartsDir}`);
    const jobs: ChartInput[] = [];
    for (const slug of readdirSync(chartsDir).sort()) {
        const chartDir = path.join(chartsDir, slug);
        if (!statSync(chartDir).isDirectory()) continue;
        const resultPath = path.join(chartDir, 'result.json');
        if (!existsSync(resultPath)) continue;
        const chartPath = path.join(chartDir, 'chart.yml');
        let chart: unknown;
        try {
            chart = yaml.parse(readFileSync(chartPath, 'utf8'));
        } catch {
            continue; // 坏 YAML 不参与（同 smoke.py）
        }
        if (!chart || typeof chart !== 'object' || Array.isArray(chart)) continue;
        const results = JSON.parse(readFileSync(resultPath, 'utf8')) as Json;
        if (!results || typeof results !== 'object' || !Array.isArray(results.rows)) continue;
        jobs.push({ id: slug, type: chartTypeOf(chart as Json), chart: chart as Json, results });
    }
    return jobs;
};

const buildRequest = (
    jobs: ChartInput[],
    fontFamily: string,
): { request: RenderRequest; timezones: string[] } => {
    const charts: RenderRequest['charts'] = [];
    const timezones: string[] = [];
    jobs.forEach((job) => {
        const definition: Json = {};
        CHART_KEYS.forEach((key) => {
            const value = job.chart[key];
            if (value !== null && value !== undefined) definition[key] = stripNone(value);
        });
        // 只剔顶层 None（镜像里的 null）；rows 里的 null 是数据值，必须原样给渲染层
        const results: Json = {};
        Object.entries(job.results).forEach(([k, v]) => {
            if (v !== null && v !== undefined) results[k] = v;
        });
        ensureFieldNames(results);
        const tz = results.resolvedTimezone;
        if (typeof tz === 'string' && tz && !timezones.includes(tz)) timezones.push(tz);
        charts.push({
            id: job.id,
            type: job.type as RenderRequest['charts'][number]['type'],
            chart: definition as RenderRequest['charts'][number]['chart'],
            results: results as RenderRequest['charts'][number]['results'],
            size: SMOKE_SIZE,
            context: {
                isDashboard: true,
                minimal: false,
                titleHidden: false,
                fontFamily,
                locale: 'zh-CN',
            },
        });
    });
    const request: RenderRequest = { version: 1, charts };
    // 自检：请求必须能过契约校验（否则整批会被 CLI 以退出码 2 拒绝）
    parseRenderRequest(JSON.parse(JSON.stringify(request)));
    return { request, timezones };
};

// ---------------------------------------------------------------------------
// 渲染：进程内（src）或 dist 子进程（stdin/stdout）
// ---------------------------------------------------------------------------

type RenderFn = (request: RenderRequest, timezones: string[]) => RenderChartResult[];

const renderInProcess: RenderFn = (request, timezones) => {
    const timezone = process.env.TZ ?? timezones[0] ?? 'UTC';
    return renderRequest(request, { timezone }).charts;
};

const renderWithDist = (distPath: string): RenderFn => (request, timezones) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (!env.TZ && timezones[0]) env.TZ = timezones[0];
    const child = spawnSync(process.execPath, [distPath], {
        input: JSON.stringify(request),
        encoding: 'utf8',
        env,
        maxBuffer: 256 * 1024 * 1024,
        timeout: 180_000,
    });
    if (child.error) {
        throw new Error(`无法执行 ${distPath}：${child.error.message}`);
    }
    if (child.status !== 0) {
        throw new Error(
            `渲染器退出码 ${child.status}：${(child.stderr ?? '').trim().slice(0, 800)}`,
        );
    }
    const response = JSON.parse(child.stdout) as { charts: RenderChartResult[] };
    if (!Array.isArray(response.charts)) throw new Error('渲染器响应缺少 charts 数组');
    return response.charts;
};

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

type ChartOutcome = {
    id: string;
    type: string;
    status: 'rendered' | 'degraded' | 'empty' | 'unsupported' | 'error' | 'custom';
    kind: string;
    bytes: number;
    degraded: string[];
    error: { code: string; message: string } | null;
    warnings: string[];
};

type Report = {
    fixtures: string;
    mode: string;
    charts: number;
    standard: number;
    custom: number;
    byStatus: Record<string, number>;
    byTypeStatus: Record<string, Record<string, number>>;
    degradedFlags: Record<string, number>;
    errors: ChartOutcome[];
    degraded: ChartOutcome[];
    outcomes: Record<string, Pick<ChartOutcome, 'type' | 'status' | 'degraded' | 'error'>>;
};

const statusOf = (item: RenderChartResult): ChartOutcome['status'] => {
    if (item.error === null) return item.degraded.length > 0 ? 'degraded' : 'rendered';
    if (item.error.code === 'UNSUPPORTED_CHART_TYPE') return 'unsupported';
    if (item.error.code === 'NO_DATA') return 'empty';
    return 'error';
};

const inc = (counts: Map<string, number>, key: string): void => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
};

const toRecord = (counts: Map<string, number>): Record<string, number> =>
    Object.fromEntries(counts);

const pct = (num: number, den: number): string =>
    den === 0 ? 'n/a' : `${((num / den) * 100).toFixed(1)}%`;

const main = async (): Promise<number> => {
    const args = parseArgs(process.argv.slice(2));
    const yaml = await loadYaml();
    const allJobs = loadJobs(args.fixtures, yaml);
    const jobs = args.only ? allJobs.filter((job) => args.only!.includes(job.id)) : allJobs;
    if (args.only) {
        const missing = args.only.filter((id) => !allJobs.some((job) => job.id === id));
        if (missing.length > 0) throw new Error(`--only 里有不存在的 id：${missing.join(', ')}`);
    }
    const standard = jobs.filter((job) => STANDARD_TYPES.has(job.type));
    const custom = jobs.filter((job) => !STANDARD_TYPES.has(job.type));
    const distPath = args.dist ? path.resolve(args.dist) : null;
    if (distPath && !existsSync(distPath)) throw new Error(`dist 不存在：${distPath}`);
    const render: RenderFn = distPath ? renderWithDist(distPath) : renderInProcess;

    const report: Report = {
        fixtures: args.fixtures,
        mode: distPath ? `dist:${path.relative(pkgDir, distPath)}` : 'src(in-process)',
        charts: jobs.length,
        standard: standard.length,
        custom: custom.length,
        byStatus: {},
        byTypeStatus: {},
        degradedFlags: {},
        errors: [],
        degraded: [],
        outcomes: {},
    };
    const statusCounts = new Map<string, number>();
    const typeStatusCounts = new Map<string, Map<string, number>>();
    const degradedFlagCounts = new Map<string, number>();
    custom.forEach(() => inc(statusCounts, 'custom'));

    for (let start = 0; start < standard.length; start += args.batch) {
        const chunk = standard.slice(start, start + args.batch);
        const { request, timezones } = buildRequest(chunk, args.fontFamily);
        let rendered: RenderChartResult[];
        try {
            rendered = render(request, timezones);
        } catch (error) {
            // 协议级错误：整批按 error 记（同 smoke.py）
            const message = error instanceof Error ? error.message : String(error);
            chunk.forEach((job) => {
                const outcome: ChartOutcome = {
                    id: job.id,
                    type: job.type,
                    status: 'error',
                    kind: 'svg',
                    bytes: 0,
                    degraded: [],
                    error: { code: 'PROTOCOL_ERROR', message },
                    warnings: [],
                };
                report.errors.push(outcome);
                report.outcomes[job.id] = outcome;
            });
            continue;
        }
        const byId = new Map(rendered.map((item) => [item.id, item]));
        chunk.forEach((job) => {
            const item = byId.get(job.id);
            if (!item) {
                const outcome: ChartOutcome = {
                    id: job.id,
                    type: job.type,
                    status: 'error',
                    kind: 'svg',
                    bytes: 0,
                    degraded: [],
                    error: { code: 'MISSING_RESULT', message: '渲染层没有回传该图表的结果' },
                    warnings: [],
                };
                report.errors.push(outcome);
                report.outcomes[job.id] = outcome;
                return;
            }
            const status = statusOf(item);
            if (args.out && item.error === null) {
                mkdirSync(args.out, { recursive: true });
                writeFileSync(
                    path.join(args.out, `${job.id}.${item.kind === 'svg' ? 'svg' : 'html'}`),
                    item.body,
                );
            }
            const outcome: ChartOutcome = {
                id: job.id,
                type: job.type,
                status,
                kind: item.kind,
                bytes: item.body.length,
                degraded: [...item.degraded],
                error: item.error ? { code: item.error.code, message: item.error.message } : null,
                warnings: item.warnings.slice(0, 5),
            };
            if (status === 'error' || status === 'unsupported') report.errors.push(outcome);
            if (status === 'degraded') report.degraded.push(outcome);
            report.outcomes[job.id] = outcome;
        });
    }

    Object.values(report.outcomes).forEach((outcome) => {
        inc(statusCounts, outcome.status);
        let byType = typeStatusCounts.get(outcome.type);
        if (!byType) {
            byType = new Map<string, number>();
            typeStatusCounts.set(outcome.type, byType);
        }
        inc(byType, outcome.status);
        outcome.degraded.forEach((flag) => inc(degradedFlagCounts, flag));
    });
    report.byStatus = toRecord(statusCounts);
    report.byTypeStatus = Object.fromEntries(
        Array.from(typeStatusCounts.entries()).map(([type, counts]) => [type, toRecord(counts)]),
    );
    report.degradedFlags = toRecord(degradedFlagCounts);

    // 终端摘要
    const std = report.standard;
    console.log(
        JSON.stringify({
            fixtures: args.fixtures,
            mode: report.mode,
            charts: report.charts,
            standard: std,
            custom: report.custom,
            byStatus: report.byStatus,
        }),
    );
    console.log('by type:');
    Object.keys(report.byTypeStatus)
        .sort()
        .forEach((type) => {
            console.log(`  ${type.padEnd(12)} ${JSON.stringify(report.byTypeStatus[type])}`);
        });
    console.log('degraded flags:');
    Object.entries(report.degradedFlags)
        .sort((a, b) => b[1] - a[1])
        .forEach(([flag, count]) => console.log(`  ${String(count).padStart(4)}  ${flag}`));

    const nonEmptyErrors = report.errors.filter((item) => item.status === 'error');
    const emptyCount = report.byStatus.empty ?? 0;
    console.log(
        `error（不含 custom）= ${nonEmptyErrors.length}（其中空数据 ${emptyCount} 张已归为 empty）` +
            `；degraded = ${report.byStatus.degraded ?? 0} / ${std}` +
            `（${pct(report.byStatus.degraded ?? 0, std)}）`,
    );
    console.log(`errors (showing ${Math.min(args.show, report.errors.length)}):`);
    report.errors.slice(0, args.show).forEach((item) => {
        const err = item.error;
        console.log(
            `  [${item.type}] ${item.id}: ${err?.code ?? ''} ${(err?.message ?? '').slice(0, 200)}`,
        );
    });

    // 基线对比
    if (args.baseline) {
        const baseline = JSON.parse(readFileSync(args.baseline, 'utf8')) as Report;
        const count = (r: Report, status: string): number => r.byStatus[status] ?? 0;
        console.log('baseline comparison:');
        (['rendered', 'degraded', 'empty', 'error', 'unsupported'] as const).forEach((status) => {
            const before = count(baseline, status);
            const after = count(report, status);
            const delta = after - before;
            console.log(
                `  ${status.padEnd(12)} ${String(before).padStart(4)} → ${String(after).padStart(4)}` +
                    `  (${delta > 0 ? '+' : ''}${delta})`,
            );
        });
        const beforeDegraded = count(baseline, 'degraded');
        const afterDegraded = count(report, 'degraded');
        if (beforeDegraded > 0) {
            console.log(
                `  degraded 降幅：${pct(beforeDegraded - afterDegraded, beforeDegraded)}`,
            );
        }
        const fixed: string[] = [];
        const regressed: string[] = [];
        const stillDegraded = new Set<string>();
        Object.values(report.outcomes).forEach((outcome) => {
            if (outcome.status === 'degraded') stillDegraded.add(outcome.id);
        });
        Object.values(baseline.outcomes).forEach((before) => {
            const wasBad = before.status === 'error' || before.status === 'degraded';
            const after = report.outcomes[before.id];
            if (!after) return;
            const isBad = after.status === 'error' || after.status === 'degraded';
            if (wasBad && !isBad) fixed.push(`${before.id}(${before.type})`);
            if (!wasBad && isBad) regressed.push(`${before.id}(${before.type})`);
        });
        console.log(`  fixed（error/degraded → rendered/empty）: ${fixed.length}`);
        console.log(`  regressed（rendered → error/degraded）: ${regressed.length}`);
        regressed.forEach((item) => console.log(`    ! ${item}`));
    }

    if (args.json) {
        mkdirSync(path.dirname(path.resolve(args.json)), { recursive: true });
        writeFileSync(args.json, `${JSON.stringify(report, null, 2)}\n`);
        console.log(`report → ${args.json}`);
    }
    return 0;
};

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
});
