/**
 * Golden：固定输入 → 输出 SVG / HTML 逐字节比对；并验证两次渲染逐字节一致。
 * custom（Vega-Lite）输出的是归一化 spec（kind vega-spec）：expected 存成 2 空格缩进的 JSON（键序已稳定），
 * 比对的是 body 解析后再缩进的同一形态。
 * 更新 golden：UPDATE_GOLDEN=1 npx tsx --test test/golden.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderRequest } from '../src/render';
import { FIXTURES } from './fixtures';

const GOLDEN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

for (const [name, request] of Object.entries(FIXTURES)) {
    test(`golden: ${name}`, () => {
        const response = renderRequest(request, { timezone: 'UTC' });
        const chart = response.charts[0]!;
        assert.equal(chart.error, null, `${name}: ${JSON.stringify(chart.error)}`);
        assert.ok(chart.body.length > 0, `${name}: body 为空`);

        // vega-spec 的 body 是紧凑 JSON：比对与落盘都用 2 空格缩进的同一形态
        const body = chart.kind === 'vega-spec' ? `${JSON.stringify(JSON.parse(chart.body), null, 2)}\n` : chart.body;
        const ext =
            chart.kind === 'svg' ? 'svg' : chart.kind === 'vega-spec' ? 'spec.json' : 'html';
        const expectedPath = path.join(GOLDEN_DIR, `${name}.expected.${ext}`);
        const inputPath = path.join(GOLDEN_DIR, `${name}.input.json`);
        const inputJson = `${JSON.stringify(request, null, 2)}\n`;

        if (UPDATE || !existsSync(expectedPath) || !existsSync(inputPath)) {
            mkdirSync(GOLDEN_DIR, { recursive: true });
            writeFileSync(inputPath, inputJson);
            writeFileSync(expectedPath, body);
        }

        // 输入文件与 fixture 同步（fixture 改了要同步更新 golden）
        assert.equal(
            readFileSync(inputPath, 'utf8'),
            inputJson,
            `${name}: test/golden/${name}.input.json 与 test/fixtures.ts 不一致，请用 UPDATE_GOLDEN=1 更新`,
        );
        const expected = readFileSync(expectedPath, 'utf8');
        assert.equal(
            body,
            expected,
            `${name}: 输出与 golden 不一致（确认是有意改动后用 UPDATE_GOLDEN=1 更新）`,
        );

        // 确定性：再渲染一次必须逐字节一致
        const again = renderRequest(request, { timezone: 'UTC' }).charts[0]!;
        assert.equal(again.body, chart.body, `${name}: 两次渲染不一致`);
        assert.deepEqual(again.degraded, chart.degraded);
        assert.deepEqual(again.warnings, chart.warnings);

        if (chart.kind === 'svg') {
            assert.match(chart.body, /^<svg [\s\S]*<\/svg>\n?$/, `${name}: 不是完整 <svg> 文档`);
        } else if (chart.kind === 'vega-spec') {
            // 归一化后的 spec 必须是 JSON 对象，且没有 'container' 尺寸（离线没有容器）
            const spec = JSON.parse(chart.body) as Record<string, unknown>;
            assert.equal(typeof spec, 'object', `${name}: spec 不是 JSON 对象`);
            assert.ok(spec !== null && !Array.isArray(spec), `${name}: spec 不是 JSON 对象`);
            assert.doesNotMatch(chart.body, /"(width|height)":"container"/, `${name}: 仍有 container 尺寸`);
            assert.equal(chart.width, request.charts[0]!.size.width, `${name}: width 应等于内容盒`);
            assert.equal(chart.height, request.charts[0]!.size.height, `${name}: height 应等于内容盒`);
        } else {
            assert.doesNotMatch(chart.body, /<html|<body/i, `${name}: HTML 片段不能含 <html>/<body>`);
        }
    });
}
