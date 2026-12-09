/**
 * lightdash-render 浏览器产物实测（设计文档 v2 §3.1 / 任务 I1 第 6 条）。
 *
 * 用 Playwright 打开 `test/browser/probe.html`（file://，`<script src>` 加载两个 dist IIFE），断言：
 *   (i)   cartesian：dispatchAction showTip → tooltip DOM 出现且含格式化后的数值；
 *   (ii)  pie：同上，含百分比；
 *   (iii) vega-lite：内联 values 的 spec → 容器内 svg path > 0，悬停后 #vg-tooltip-element 出现；
 *   (iv)  table：innerHTML 含 `<table`。
 * 截图落 /tmp/ldr-probe/*.png。
 *
 * 运行：node scripts/build.mjs && node test/browser/probe.mjs
 * 浏览器：优先用本仓库 node_modules 的 playwright + /home/yzqzy/.cache/ms-playwright/chromium-1255
 * （可用 CHROMIUM_PATH 覆盖；协议不兼容时按任务说明改用 hub 侧 Python playwright）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..', '..');
const root = path.resolve(pkgDir, '..', '..');
const screenshotDir = '/tmp/ldr-probe';

/**
 * 本 worktree 是共享 node_modules 软链（pnpm 隔离布局，根 node_modules 下没有 playwright 软链），
 * 所以先试标准解析，再回退到 node_modules/.pnpm/playwright@<ver>/node_modules/playwright。
 */
const loadPlaywright = async () => {
    try {
        return await import('playwright');
    } catch {
        const store = path.join(root, 'node_modules', '.pnpm');
        const entry = readdirSync(store).find((name) =>
            /^playwright@\d+/.test(name),
        );
        if (!entry)
            throw new Error(
                '找不到 playwright：请先安装（`npx playwright install chromium`，或借用 packages/backend 的 playwright 1.44.1）',
            );
        const file = path.join(store, entry, 'node_modules', 'playwright', 'index.mjs');
        return import(pathToFileURL(file).href);
    }
};
const { chromium } = await loadPlaywright();

const readGolden = (name) =>
    JSON.parse(
        readFileSync(path.join(pkgDir, 'test', 'golden', name), 'utf8'),
    ).charts[0];

const findChromium = () => {
    const candidates = [
        process.env.CHROMIUM_PATH,
        '/home/yzqzy/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
        '/home/yzqzy/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
        '/usr/bin/chromium',
        '/usr/bin/google-chrome',
    ].filter(Boolean);
    return candidates.find((candidate) => existsSync(candidate)) ?? null;
};

/** 浏览器里的 tooltip 元素（ECharts 的 innerHTML tooltip）：容器内 position:absolute + z-index 的 div */
const TOOLTIP_SELECTOR = 'div[style*="z-index"]';

const results = [];
const check = (name, ok, detail) => {
    results.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    return ok;
};

/** vega-lite 小 spec（内联 values；普通数据，不依赖外部 topojson） */
const customEntry = {
    id: 'custom-probe',
    type: 'custom',
    size: { width: 480, height: 280 },
    vega_spec: {
        $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
        data: { values: [{ a: 'A', b: 3 }, { a: 'B', b: 5 }, { a: 'C', b: 8 }] },
        mark: 'bar',
        encoding: {
            x: { field: 'a', type: 'nominal' },
            y: { field: 'b', type: 'quantitative' },
            tooltip: [
                { field: 'a', type: 'nominal', title: '类别' },
                { field: 'b', type: 'quantitative', title: '数值' },
            ],
        },
        width: 420,
        height: 200,
        autosize: { type: 'fit', contains: 'padding' },
    },
};

const main = async () => {
    mkdirSync(screenshotDir, { recursive: true });
    const executablePath = findChromium();
    if (!executablePath)
        throw new Error(
            '找不到 chromium：请设置 CHROMIUM_PATH，或安装浏览器（`npx playwright install chromium`）',
        );
    console.log(`chromium: ${executablePath}`);

    const browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'],
    });
    const page = await browser.newPage({ viewport: { width: 1100, height: 1200 } });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    const browserLogs = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error' || msg.type() === 'warning') {
            browserLogs.push(`${msg.type()}: ${msg.text()}`);
        }
    });

    await page.goto(pathToFileURL(path.join(here, 'probe.html')).href);
    await page.waitForFunction(
        () =>
            typeof window.LightdashRender !== 'undefined' &&
            typeof window.vegaEmbed !== 'undefined',
        undefined,
        { timeout: 30000 },
    );

    // 0) 产物形态 / 版本 / 无 process
    const artifacts = await page.evaluate(() => ({
        mount: typeof window.LightdashRender.mountChart,
        mountVersion: window.LightdashRender.MOUNT_VERSION,
        render: window.LightdashRender.version.render,
        echarts: window.LightdashRender.version.echarts,
        vega: window.LightdashRender.version.vega,
        vegaLite: window.LightdashRender.version.vegaLite,
        vegaEmbed: window.LightdashRender.version.vegaEmbed,
        hasProcess: typeof window.process !== 'undefined',
        hasRenderReady: '__renderReady' in window,
    }));
    check(
        'artifacts: IIFE globals + MOUNT_VERSION 0.4.1',
        artifacts.mount === 'function' && artifacts.mountVersion === '0.4.1',
        JSON.stringify(artifacts),
    );
    check(
        'artifacts: vega-stack 版本可见（6.2.0 / 6.4.3 / 7.1.0）',
        artifacts.vega === '6.2.0' &&
            artifacts.vegaLite === '6.4.3' &&
            artifacts.vegaEmbed === '7.1.0',
        `${artifacts.vega} / ${artifacts.vegaLite} / ${artifacts.vegaEmbed}`,
    );
    check(
        'artifacts: 浏览器里没有 process，库不写 window.__renderReady',
        artifacts.hasProcess === false && artifacts.hasRenderReady === false,
    );

    // 1) cartesian tooltip
    const cartesianEntry = readGolden('cartesian-line.input.json');
    await page.evaluate((entry) => {
        const el = document.getElementById('cartesian');
        window.__entry = entry;
        const handle = window.LightdashRender.mountChart(el, entry, { interactive: true });
        window.__cartesian = handle;
        handle.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 });
    }, cartesianEntry);
    await page.waitForTimeout(300);
    const cartesian = await page.evaluate((selector) => {
        const el = document.getElementById('cartesian');
        // 只认真正的 tooltip 元素（ECharts 的 innerHTML tooltip = 容器内 position:absolute + z-index 的 div）；
        // 不回落到 el.innerText（Y 轴刻度 / 数据标签里也有同样的数字，会假阳性）
        const tip = el.querySelector(selector);
        return {
            type: window.__cartesian.type,
            svgPaths: el.querySelectorAll('svg path').length,
            tooltipExists: !!tip,
            tooltipText: tip ? tip.innerText : '',
            tooltipHtml: tip ? tip.innerHTML : '',
        };
    }, TOOLTIP_SELECTOR);
    await page.screenshot({ path: path.join(screenshotDir, '01-cartesian.png') });
    await page.locator('#cartesian').screenshot({ path: path.join(screenshotDir, '01-cartesian-tile.png') });
    check(
        'cartesian: mount + svg 图元',
        cartesian.type === 'echarts' && cartesian.svgPaths > 0,
        `type=${cartesian.type}, paths=${cartesian.svgPaths}`,
    );
    check(
        'cartesian: tooltip 元素存在',
        cartesian.tooltipExists,
        `tooltipExists=${cartesian.tooltipExists}`,
    );
    check(
        'cartesian: tooltip 文本含系列名 + 格式化数值（Amount / 1,200.50）',
        /Amount/.test(cartesian.tooltipText) &&
            /1,200\.5(0)?/.test(cartesian.tooltipText),
        JSON.stringify(cartesian.tooltipText.slice(0, 160)),
    );

    // 1b) 负例（B 的自证）：interactive:false 完全不产出 tooltip —— 严格断言不成立，旧断言（回落 el.innerText）会假阳性
    const negative = await page.evaluate((selector) => {
        const el = document.getElementById('cartesian-neg');
        const handle = window.LightdashRender.mountChart(el, window.__entry, { interactive: false });
        window.__cartesianNeg = handle;
        const tip = el.querySelector(selector);
        return {
            tooltipExists: !!tip,
            tooltipText: tip ? tip.innerText : '',
            elText: el.innerText,
        };
    }, TOOLTIP_SELECTOR);
    check(
        'negative: interactive:false 时 tooltip 元素为 null',
        negative.tooltipExists === false,
        JSON.stringify({
            tooltipExists: negative.tooltipExists,
            tooltipText: negative.tooltipText,
        }),
    );
    check(
        'negative: 同一 golden 上严格断言（只读 tooltip 元素）不成立，旧断言（回落 el.innerText）会假阳性',
        // 新断言（只读 tooltip 元素）：/1,200\.5(0)?/ 取不到 → false
        !/1,200\.5(0)?/.test(negative.tooltipText) &&
            // 旧断言（tooltipText || el.innerText）：el.innerText 里确有 1,200.50 → true（假阳性）
            /1,200\.5(0)?/.test(negative.tooltipText || negative.elText),
        JSON.stringify({
            newAssertion: /1,200\.5(0)?/.test(negative.tooltipText),
            oldAssertionFallback: /1,200\.5(0)?/.test(negative.tooltipText || negative.elText),
            elTextSnippet: negative.elText.slice(0, 80),
        }),
    );

    // 1c) stack100（A）：tooltip 必须是「百分比（带 %）+ 原始值」，不能是裸百分比
    const stack100Entry = readGolden('cartesian-stack100.input.json');
    const stack100 = await page.evaluate(
        async ({ entry }) => {
            const el = document.getElementById('stack100');
            const handle = window.LightdashRender.mountChart(el, entry, { interactive: true });
            window.__stack100 = handle;
            handle.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 });
            return { type: handle.type, degraded: handle.degraded };
        },
        { entry: stack100Entry },
    );
    await page.waitForTimeout(300);
    const stack100Tip = await page.evaluate((selector) => {
        const el = document.getElementById('stack100');
        const tip = el.querySelector(selector);
        return { tooltipExists: !!tip, tooltipText: tip ? tip.innerText : '' };
    }, TOOLTIP_SELECTOR);
    await page.locator('#stack100').screenshot({ path: path.join(screenshotDir, '01c-stack100-tile.png') });
    check(
        'stack100: tooltip 元素存在',
        stack100Tip.tooltipExists,
        `tooltipExists=${stack100Tip.tooltipExists}`,
    );
    check(
        'stack100: tooltip 同时含百分比（%）与原始值（count: 100 / 10，2024-01 的实际值）',
        /90\.9%, count: 100/.test(stack100Tip.tooltipText) &&
            /9\.1%, count: 10/.test(stack100Tip.tooltipText) &&
            !stack100.degraded.includes('tooltipStack100'),
        JSON.stringify({ text: stack100Tip.tooltipText.slice(0, 200), degraded: stack100.degraded }),
    );

    // 1d) tooltip HTML 转义（D）：字段 label 带 <img onerror> 时 tooltip 里不产生元素
    const escaped = await page.evaluate(() => {
        const el = document.getElementById('cartesian-esc');
        const entry = window.__entry;
        Object.values(entry.results.fields).forEach((field) => {
            if (field.label === 'Amount') field.label = '<img src=x onerror="window.__XSS=1">';
        });
        const handle = window.LightdashRender.mountChart(el, entry, { interactive: true });
        window.__cartesianEsc = handle;
        handle.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 });
        return true;
    });
    await page.waitForTimeout(300);
    const escapedTip = await page.evaluate((selector) => {
        const el = document.getElementById('cartesian-esc');
        const tip = el.querySelector(selector);
        return {
            tooltipExists: !!tip,
            tooltipText: tip ? tip.innerText : '',
            imgCount: tip ? tip.querySelectorAll('img').length : 0,
            html: tip ? tip.innerHTML : '',
            hack: typeof window.__XSS !== 'undefined',
        };
    }, TOOLTIP_SELECTOR);
    await page.locator('#cartesian-esc').screenshot({ path: path.join(screenshotDir, '01d-esc-tile.png') });
    check(
        'escape: label 含 <img onerror> 时 tooltip 不产生元素、脚本未执行（文本仍是原样）',
        escapedTip.tooltipExists &&
            escapedTip.imgCount === 0 &&
            escapedTip.hack === false &&
            /<img src=x/.test(escapedTip.tooltipText) &&
            /&lt;img/.test(escapedTip.html),
        JSON.stringify({ imgCount: escapedTip.imgCount, hack: escapedTip.hack, text: escapedTip.tooltipText.slice(0, 120) }),
    );

    // 2) pie tooltip（严格：只读 tooltip 元素，并校验格式化值）
    const pieEntry = readGolden('pie-donut.input.json');
    await page.evaluate((entry) => {
        window.__entryPie = entry;
        const el = document.getElementById('pie');
        const handle = window.LightdashRender.mountChart(el, entry, { interactive: true });
        window.__pie = handle;
        handle.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 });
    }, pieEntry);
    await page.waitForTimeout(300);
    const pie = await page.evaluate((selector) => {
        const el = document.getElementById('pie');
        const tip = el.querySelector(selector);
        return {
            type: window.__pie.type,
            tooltipExists: !!tip,
            tooltipText: tip ? tip.innerText : '',
        };
    }, TOOLTIP_SELECTOR);
    await page.screenshot({ path: path.join(screenshotDir, '02-pie.png') });
    await page.locator('#pie').screenshot({ path: path.join(screenshotDir, '02-pie-tile.png') });
    check(
        'pie: tooltip 元素存在',
        pie.type === 'echarts' && pie.tooltipExists,
        JSON.stringify({ type: pie.type, tooltipExists: pie.tooltipExists }),
    );
    check(
        'pie: tooltip 含格式化值（66.67% - 300.00）',
        /66\.67% - 300\.00/.test(pie.tooltipText),
        JSON.stringify(pie.tooltipText.slice(0, 160)),
    );

    // 2b) EMPTY_RENDER（C）：空数据图在浏览器侧同步抛错，与 Node 口径一致（不再静默白板）
    const emptyRender = await page.evaluate(() => {
        const results = [];
        const tryMount = (id, entry) => {
            const el = document.createElement('div');
            el.id = id;
            document.body.appendChild(el);
            try {
                window.LightdashRender.mountChart(el, entry, { interactive: true });
                results.push({ id, threw: false });
            } catch (error) {
                results.push({
                    id,
                    threw: true,
                    code: error && error.code,
                    message: String(error && error.message),
                });
            }
        };
        // cartesian：把指标全置 null → validPoints = 0
        const cartesian = JSON.parse(JSON.stringify(window.__entry));
        cartesian.results.rows.forEach((row) => {
            Object.values(row).forEach((cell) => {
                if (cell && cell.value && typeof cell.value.raw === 'number') cell.value.raw = null;
            });
        });
        tryMount('empty-cartesian', cartesian);
        // pie：指标全 0 → expectedPoints = 0
        const pie = JSON.parse(JSON.stringify(window.__entryPie));
        pie.results.rows.forEach((row) => {
            Object.values(row).forEach((cell) => {
                if (cell && cell.value && typeof cell.value.raw === 'number') cell.value.raw = 0;
            });
        });
        tryMount('empty-pie', pie);
        return results;
    });
    check(
        'EMPTY_RENDER: 空数据图在浏览器侧同步抛错（cartesian / pie，与 Node explainEmpty 同口径）',
        emptyRender.every((item) => item.threw && item.code === 'EMPTY_RENDER') &&
            emptyRender.every((item) => /输出里没有任何有效数据点/.test(item.message)),
        JSON.stringify(emptyRender),
    );

    // 2c) 同元素重复 mount（E）：先 dispose 旧实例，两个句柄不共享 chart
    const remount = await page.evaluate(() => {
        const entry = window.__entry;
        const el = document.createElement('div');
        el.style.width = '640px';
        el.style.height = '360px';
        document.body.appendChild(el);
        const a = window.LightdashRender.mountChart(el, entry, { interactive: true });
        const b = window.LightdashRender.mountChart(el, entry, { interactive: true });
        const sameChart = a.chart === b.chart;
        b.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 });
        const paths = el.querySelectorAll('svg path').length;
        b.dispose();
        return { sameChart, paths };
    });
    check(
        'remount: 同一元素重复 mount 不复用实例（旧实例已 dispose，新实例可渲染）',
        remount.sameChart === false && remount.paths > 0,
        JSON.stringify(remount),
    );

    // 3) vega-lite：路径数 + 悬停 tooltip
    const custom = await page.evaluate(async (entry) => {
        const el = document.getElementById('vega');
        const handle = window.LightdashRender.mountChart(el, entry);
        window.__vega = handle;
        await handle.ready;
        return {
            type: handle.type,
            paths: el.querySelectorAll('svg path').length,
            marks: el.querySelectorAll('svg path, svg rect').length,
            hasView: typeof handle.view !== 'undefined',
            warnings: handle.warnings,
            degraded: handle.degraded,
        };
    }, customEntry);
    check(
        'vega: embed 成功 + svg path > 0',
        custom.type === 'vega' && custom.paths > 0,
        `paths=${custom.paths}, marks=${custom.marks}`,
    );
    check(
        'vega: 句柄回填 view / warnings / degraded（G）',
        custom.hasView === true &&
            Array.isArray(custom.warnings) &&
            Array.isArray(custom.degraded),
        JSON.stringify({ hasView: custom.hasView, warnings: custom.warnings, degraded: custom.degraded }),
    );
    // 取面积最大的 mark，移到它中心
    const target = await page.evaluate(() => {
        const el = document.getElementById('vega');
        const marks = Array.from(el.querySelectorAll('svg path, svg rect'));
        let best = null;
        marks.forEach((mark) => {
            const box = mark.getBoundingClientRect();
            const area = box.width * box.height;
            if (box.width > 2 && box.height > 2 && (!best || area > best.area)) {
                best = { x: box.x + box.width / 2, y: box.y + box.height / 2, area };
            }
        });
        return best;
    });
    if (target) {
        await page.mouse.move(target.x, target.y);
        await page.waitForTimeout(500);
    }
    const vegaTooltip = await page.evaluate(() => {
        const tooltip = document.getElementById('vg-tooltip-element');
        return {
            exists: !!tooltip,
            visible: !!tooltip && tooltip.classList.contains('visible'),
            text: tooltip ? tooltip.innerText : '',
        };
    });
    await page.screenshot({ path: path.join(screenshotDir, '03-vega.png') });
    await page.locator('#vega').screenshot({ path: path.join(screenshotDir, '03-vega-tile.png') });
    check(
        'vega: 悬停后 #vg-tooltip-element 存在且可见',
        vegaTooltip.exists && vegaTooltip.visible,
        JSON.stringify({ exists: vegaTooltip.exists, visible: vegaTooltip.visible, text: vegaTooltip.text.slice(0, 120) }),
    );

    // 3b) custom 无 vega_spec：浏览器侧跑本地 buildCustomSpec（与 Node 同一纯函数链）
    const customSpecEntry = readGolden('custom-single-view.input.json');
    const customSpec = await page.evaluate(async (entry) => {
        const el = document.getElementById('vega-spec');
        const handle = window.LightdashRender.mountChart(el, entry);
        await handle.ready;
        return {
            type: handle.type,
            paths: el.querySelectorAll('svg path').length,
            svg: !!el.querySelector('svg'),
        };
    }, customSpecEntry);
    await page.screenshot({ path: path.join(screenshotDir, '03b-vega-buildSpec.png') });
    check(
        'vega: 无 vega_spec 时本地 buildCustomSpec 也能出图（Node 同一构建器）',
        customSpec.type === 'vega' && customSpec.paths > 0 && customSpec.svg,
        `paths=${customSpec.paths}, svg=${customSpec.svg}`,
    );

    // 4) table：innerHTML 含 <table
    const tableEntry = readGolden('table-basic.input.json');
    const table = await page.evaluate((entry) => {
        const el = document.getElementById('table');
        const handle = window.LightdashRender.mountChart(el, entry);
        return { type: handle.type, hasTable: el.innerHTML.includes('<table') };
    }, tableEntry);
    await page.screenshot({ path: path.join(screenshotDir, '04-table.png') });
    check(
        'table: innerHTML 含 <table',
        table.type === 'html' && table.hasTable,
        `type=${table.type}, hasTable=${table.hasTable}`,
    );

    // 5) 无页面错误（process / node: 之类的运行时错误都会在这里出现）
    // vega 对 golden fixture 的旧 schema（v5）与 sort transform 会打两条无害警告（数据/规格问题，非库问题）
    const unexpectedLogs = browserLogs.filter(
        (line) =>
            !/The input spec uses Vega-Lite v5/.test(line) &&
            !/Ignoring an invalid transform/.test(line),
    );
    check(
        'no page errors / no unexpected browser logs',
        pageErrors.length === 0 && unexpectedLogs.length === 0,
        JSON.stringify({ pageErrors, unexpectedLogs }).slice(0, 600),
    );

    await browser.close();

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (failed.length > 0) {
        process.exitCode = 1;
    }
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
