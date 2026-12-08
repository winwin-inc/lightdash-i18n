/**
 * custom（Vega-Lite）预处理：与前端 CustomVisualization 管线对齐的四条口径（解析 / rewrite、数据内联、尺寸 + autosize、
 * 框架键清理），外部资源只警告不拒绝，错误码，以及真实 fixture 02026（vconcat 复合图 + mobile spec + {signal} 高度）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderRequest } from '../src/render';
import {
    CHART_TYPES,
    parseRenderRequest,
    validateRenderResponse,
    type RenderChartResult,
    type RenderRequest,
} from '../src/contract';
import { ChartBuildError } from '../src/option/series';
import { FIXTURES, ERROR_FIXTURES, REAL_FIXTURES } from './fixtures';
import {
    parseCustomSpec,
    replaceContainerSizing,
    resolveAutosize,
    toVegaSeries,
} from '../src/vega/custom';
import {
    inlineValuesDataRef,
    isLookupFromValuesRef,
    isValuesDataRef,
} from '../src/vega/inlineValues';
import { collectExternalAssetWarnings } from '../src/vega/externalAssets';
import { stableStringify } from '../src/utils/stableJson';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试里对解析后的 spec 任意层级取值
type Spec = Record<string, any>;

const renderAll = (request: RenderRequest) => renderRequest(request, { timezone: 'UTC' });
const render = (request: RenderRequest): RenderChartResult => renderAll(request).charts[0]!;
const specOf = (chart: RenderChartResult): Spec => JSON.parse(chart.body) as Spec;
const CUSTOM_ROWS = FIXTURES['custom-single-view']!.charts[0]!.results!.rows;

const expectOkVegaSpec = (name: string): Spec => {
    const chart = render(FIXTURES[name]!);
    assert.equal(chart.error, null, `${name}: ${JSON.stringify(chart.error)}`);
    assert.equal(chart.kind, 'vega-spec', name);
    assert.deepEqual(chart.degraded, [], name);
    return specOf(chart);
};

test('custom: 契约——type 枚举含 custom，响应 kind vega-spec 通过自检', () => {
    assert.ok(CHART_TYPES.includes('custom'));
    const parsed = parseRenderRequest(REAL_FIXTURES['custom-02026']!);
    assert.equal(parsed.charts[0]!.type, 'custom');
    const response = renderAll(REAL_FIXTURES['custom-02026']!);
    assert.equal(validateRenderResponse(response), null, JSON.stringify(validateRenderResponse(response)));
    assert.equal(response.charts[0]!.kind, 'vega-spec');
});

test('custom: 真实 fixture 02026（vconcat 复合图）——子视图像素、mobile spec 忽略、框架键删掉、数据内联', () => {
    const request = REAL_FIXTURES['custom-02026']!;
    const chart = render(request);
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    assert.equal(chart.kind, 'vega-spec');
    assert.equal(chart.width, 720);
    assert.equal(chart.height, 460);
    const spec = specOf(chart);
    const rows = request.charts[0]!.results!.rows;
    // 根级 data = { values: rows }：行数与值同结果一致（raw，不格式化）
    assert.equal(spec.data.values.length, rows.length);
    assert.equal(rows.length, 21);
    assert.deepEqual(spec.data.values[0], rows[0]);
    assert.equal(spec.data.format, undefined);
    // 复合视图：作者 padding 原样保留，子视图按内容盒分配像素（720-10-140=570 宽；vconcat 两行各 460/2=230 高，
    // 第二行作者显式 110 保留）；{signal: chartAutoHeight} 换成像素
    assert.deepEqual(spec.padding, { top: 0, left: 10, right: 140, bottom: 0 });
    assert.equal(spec.spacing, 0);
    assert.equal(spec.vconcat[0].width, 570);
    assert.equal(spec.vconcat[1].width, 570);
    assert.equal(spec.vconcat[0].height, 230);
    assert.equal(spec.vconcat[1].height, 110);
    assert.equal(spec.width, undefined, '复合视图根级不写尺寸（Vega-Lite 对 concat 忽略根级尺寸）');
    // 复合图 autosize：作者 fit 不被支持 → pad + contains padding（前端口径）
    assert.deepEqual(spec.autosize, { type: 'pad', contains: 'padding' });
    // 框架键：lightdash（含 responsive.mobile）与 rewrite 都不在输出里；mobile spec 的 hconcat / window 也不在
    assert.equal('lightdash' in spec, false);
    assert.equal('rewrite' in spec, false);
    assert.doesNotMatch(chart.body, /"lightdash"|"rewrite"|"row_idx"|"hconcat"/);
    // 作者自己的根级 transform 保留
    assert.equal(spec.transform[0].as, '_share_label_y');
    assert.deepEqual(chart.warnings, []);
    // 稳定键序：同一输入两次渲染逐字节一致
    assert.equal(render(request).body, chart.body);
    assert.equal(chart.body, stableStringify(spec));
});

test('custom (a)(g): 单视图 width "container" / height {signal} → 内容盒像素；autosize fit + contains padding', () => {
    const spec = expectOkVegaSpec('custom-single-view');
    assert.equal(spec.width, 640);
    assert.equal(spec.height, 360);
    assert.deepEqual(spec.autosize, { type: 'fit', contains: 'padding' });
    // 根级 data.format 随根级 data 替换而丢弃（前端行为）；transform / encoding 原样
    assert.deepEqual(spec.data, { values: CUSTOM_ROWS });
    assert.equal(spec.transform[0].sort[0].field, 'amount');
    assert.equal(spec.encoding.y.field, 'amount');
    // 看板上下文也不带 resize（前端 custom 固定 continuousResize: false）
    const dashboard = specOf(
        render({
            ...FIXTURES['custom-single-view']!,
            charts: [{ ...FIXTURES['custom-single-view']!.charts[0]!, context: { isDashboard: true } }],
        }),
    );
    assert.deepEqual(dashboard.autosize, { type: 'fit', contains: 'padding' });
});

test('custom (b): 复合视图逐子视图分配像素 + 轴预留 padding，autosize pad', () => {
    const composite = expectOkVegaSpec('custom-composite');
    // 作者 padding：子视图在扣掉作者边距后的内容盒里分配（640-10-140=490 宽；vconcat 两行各 360/2=180 高）
    assert.deepEqual(composite.padding, { top: 0, left: 10, right: 140, bottom: 0 });
    assert.equal(composite.spacing, 0);
    assert.equal(composite.vconcat[0].width, 490);
    assert.equal(composite.vconcat[0].height, 180, 'height {signal} → 像素');
    assert.equal(composite.vconcat[1].width, 490);
    assert.equal(composite.vconcat[1].height, 110, '作者显式高度保留');
    assert.equal(composite.vconcat[0].layer.length, 2);
    // 作者顶层 autosize fit：复合视图不支持 fit，vega-lite 在浏览器里也会降成 pad
    assert.deepEqual(composite.autosize, { type: 'pad', contains: 'padding' });

    // facet（无作者 padding）：轴预留 padding 写回 spec，子视图按 region 唯一值数（3）分像素
    const facet = expectOkVegaSpec('custom-facet');
    assert.deepEqual(facet.padding, { top: 20, right: 48, bottom: 40, left: 68 });
    assert.equal(facet.spacing, 20, '缺省 spacing 写成 Vega-Lite 默认 20，与渲染间距一致');
    // 内盒 720-68-48=604、460-20-40=400；三列各 floor((604-20*2)/3)=188
    assert.equal(facet.spec.width, 188);
    assert.equal(facet.spec.height, 400);
    assert.equal(facet.facet.field, 'region');
    assert.deepEqual(facet.autosize, { type: 'pad', contains: 'padding' });
    // 结果里 region 只有一个唯一值时列数随之变化（分配依赖 rows，与前端一样传 series）
    const oneRegion = render({
        ...FIXTURES['custom-facet']!,
        charts: [
            {
                ...FIXTURES['custom-facet']!.charts[0]!,
                results: {
                    ...FIXTURES['custom-facet']!.charts[0]!.results!,
                    rows: CUSTOM_ROWS.filter((r) => r.region === '华东'),
                },
            },
        ],
    });
    assert.equal(specOf(oneRegion).spec.width, 604);
});

test('custom (c): layer[].data 与 lookup.from.data 的 {name:"values"} 内联；作者 autosize 保留', () => {
    const spec = expectOkVegaSpec('custom-nested-values');
    assert.deepEqual(spec.data, { values: CUSTOM_ROWS });
    assert.equal('data' in spec.layer[0], false, 'layer 的命名引用删掉，继承根级数据（含 layer 自己的 format）');
    assert.deepEqual(spec.layer[1].transform[0].from.data, { values: CUSTOM_ROWS });
    assert.equal(spec.layer[1].transform[0].from.key, 'cat');
    assert.deepEqual(spec.layer[1].transform[0].from.fields, ['share']);
    assert.equal(spec.width, 640);
    assert.equal(spec.height, 360);
    // 作者 autosize "none"（字符串）归一成 { type: 'none' }，contains 来自 container 默认
    assert.deepEqual(spec.autosize, { type: 'none', contains: 'padding' });
});

test('custom (d): data.url / href / mark image 原样保留，每处一条 external-asset warning，不拒绝', () => {
    const chart = render(FIXTURES['custom-external-url']!);
    assert.equal(chart.error, null, JSON.stringify(chart.error));
    const spec = specOf(chart);
    assert.equal(spec.layer[0].data.url, 'https://example.invalid/regions.topo.json');
    assert.deepEqual(spec.layer[0].data.format, { type: 'topojson', feature: 'regions' }, '嵌套数据的 format 保留');
    assert.equal(spec.layer[1].transform[0].from.data.url, 'https://example.invalid/lookup.json');
    assert.equal(spec.layer[1].encoding.href.value, 'https://example.invalid/detail');
    assert.deepEqual(spec.layer[2].mark, { type: 'image' });
    assert.deepEqual(spec.data, { values: CUSTOM_ROWS }, '根级本来没有 data，内联后补上，layer 继承');
    assert.deepEqual([...chart.warnings].sort(), [
        'external-asset: https://example.invalid/detail',
        'external-asset: https://example.invalid/lookup.json',
        'external-asset: https://example.invalid/regions.topo.json',
        'external-asset: image',
    ]);
    assert.equal(chart.warnings.length, 4, '每处一条（同一次渲染里不合并）');
    // 行数据里的同名字段（一列叫 href / url）是数据不是引用，不报
    const dataOnly = collectExternalAssetWarnings({
        data: { values: [{ href: 'https://example.invalid/from-data', url: 'https://example.invalid/from-data' }] },
        datasets: { lookup: [{ url: 'https://example.invalid/from-datasets' }] },
    });
    assert.deepEqual(dataOnly, []);
});

test('custom: rewrite —— label（含表名）→ fieldId；rewrite / lightdash 键删掉；mobile spec 不进输出', () => {
    const spec = expectOkVegaSpec('custom-rewrite');
    assert.equal(spec.layer[0].encoding.x.field, 'cat');
    assert.equal(spec.layer[0].encoding.y.field, 'amount');
    assert.equal(spec.layer.length, 1, '只有 desktop spec');
    assert.equal('rewrite' in spec, false);
    assert.equal('lightdash' in spec, false);
    assert.deepEqual(spec.data, { values: CUSTOM_ROWS });
    // 不开 rewrite 时 label 原样保留（前端不改写）
    const plain = specOf(
        render({
            ...FIXTURES['custom-rewrite']!,
            charts: [
                {
                    ...FIXTURES['custom-rewrite']!.charts[0]!,
                    chart: {
                        ...FIXTURES['custom-rewrite']!.charts[0]!.chart!,
                        chartConfig: {
                            type: 'custom',
                            config: {
                                spec: { ...(FIXTURES['custom-rewrite']!.charts[0]!.chart!.chartConfig.config as { spec: Spec }).spec, rewrite: false },
                            },
                        },
                    },
                },
            ],
        }),
    );
    assert.equal(plain.layer[0].encoding.y.field, '订单 销售额');
});

test('custom (e): 结果为空 → NO_DATA（与其它类型统一）', () => {
    const chart = render(ERROR_FIXTURES['custom-empty-rows']!);
    assert.equal(chart.error?.code, 'NO_DATA');
    assert.match(chart.error?.message ?? '', /结果为空.*custom/);
    assert.equal(chart.body, '');
});

test('custom (f): spec 非法 JSON / 非对象 / 非 Vega-Lite / 缺失 → INVALID_CHART（不是协议错误）', () => {
    const cases: Array<[string, RegExp]> = [
        ['custom-invalid-json', /不是合法 JSON/],
        ['custom-spec-not-object', /必须是 JSON 对象/],
        ['custom-not-vega-lite', /不是 Vega-Lite 规格/],
        ['custom-missing-spec', /缺少 Vega-Lite spec/],
    ];
    for (const [name, pattern] of cases) {
        const chart = render(ERROR_FIXTURES[name]!);
        assert.equal(chart.error?.code, 'INVALID_CHART', `${name}: ${JSON.stringify(chart.error)}`);
        assert.match(chart.error?.message ?? '', pattern, name);
        assert.equal(chart.body, '', name);
        // 请求本身符合契约（type=custom 合法），不走退出码 2
        assert.doesNotThrow(() => parseRenderRequest(ERROR_FIXTURES[name]!));
    }
    // spec 是合法的 Vega-Lite JSON 字符串（镜像里常见的字符串形态）同样可用
    const asString = render({
        ...FIXTURES['custom-single-view']!,
        charts: [
            {
                ...FIXTURES['custom-single-view']!.charts[0]!,
                chart: {
                    ...FIXTURES['custom-single-view']!.charts[0]!.chart!,
                    chartConfig: {
                        type: 'custom',
                        config: { spec: JSON.stringify((FIXTURES['custom-single-view']!.charts[0]!.chart!.chartConfig.config as { spec: Spec }).spec) },
                    },
                },
            },
        ],
    });
    assert.equal(asString.error, null, JSON.stringify(asString.error));
    assert.equal(specOf(asString).width, 640);
    // 没有 mark / layer / concat / facet / repeat 的对象不是 Vega-Lite 结构
    assert.throws(
        () => parseCustomSpec({ chartConfig: { config: { spec: { description: 'x' } } }, metricQuery: {} }),
        (error: unknown) => error instanceof ChartBuildError && error.code === 'INVALID_CHART' && /Vega-Lite 结构/.test(error.message),
    );
});

test('custom: 包装形态的 ResultRow 取 raw 进 data.values（前端 convertRowsToSeries 口径）', () => {
    const base = FIXTURES['custom-single-view']!;
    const wrapped = render({
        ...base,
        charts: [
            {
                ...base.charts[0]!,
                results: {
                    ...base.charts[0]!.results!,
                    rows: CUSTOM_ROWS.map((r) =>
                        Object.fromEntries(
                            Object.entries(r).map(([k, v]) => [k, { value: { raw: v, formatted: `F(${String(v)})` } }]),
                        ),
                    ),
                },
            },
        ],
    });
    assert.equal(wrapped.error, null, JSON.stringify(wrapped.error));
    assert.deepEqual(specOf(wrapped).data.values, CUSTOM_ROWS);
    assert.deepEqual(toVegaSeries([{ a: { value: { raw: 1, formatted: '1' } } }, { b: { value: { raw: null, formatted: '∅' } } }]), [{ a: 1 }, { b: null }]);
});

test('custom: 内联函数与稳定键序（单元）', () => {
    assert.equal(isValuesDataRef({ name: 'values' }), true);
    assert.equal(isValuesDataRef({ name: 'other' }), false);
    assert.equal(isValuesDataRef({ values: [] }), false);
    assert.equal(isLookupFromValuesRef({ data: { name: 'values' } }), true);
    assert.equal(isLookupFromValuesRef({ data: { name: 'geo' } }), false);
    assert.equal(isLookupFromValuesRef('x'), false);
    const series = [{ a: 1 }];
    assert.deepEqual(
        inlineValuesDataRef(
            {
                data: { name: 'values' },
                hconcat: [{ data: { name: 'values' }, mark: 'bar' }, { mark: 'point' }],
                transform: [{ lookup: 'a', from: { data: { name: 'values', format: { type: 'json' } }, key: 'a' } }],
                dataset_placeholder: { values: [{ name: 'values' }] },
            },
            series,
        ),
        {
            hconcat: [{ mark: 'bar' }, { mark: 'point' }],
            transform: [{ lookup: 'a', from: { data: { values: series }, key: 'a' } }],
            dataset_placeholder: { values: [{ name: 'values' }] },
        },
        '数据里的值不会被当作引用改写',
    );
    assert.equal(
        stableStringify({ b: [2, { d: 1, c: 2 }], a: 'x', 10: 'ten', 2: 'two' }),
        JSON.stringify({ 2: 'two', 10: 'ten', a: 'x', b: [2, { c: 2, d: 1 }] }),
    );
});

test('custom: 尺寸与 autosize 的换算（单元）', () => {
    const size = { width: 500, height: 250 };
    assert.deepEqual(
        replaceContainerSizing(
            {
                width: 'container',
                height: 'container',
                vconcat: [
                    { hconcat: [{ width: 'container', mark: 'bar' }, { width: 120, mark: 'point' }] },
                    { facet: { field: 'r' }, spec: { width: 'container', height: 'container', mark: 'bar' } },
                ],
            },
            size,
        ),
        {
            width: 500,
            height: 250,
            vconcat: [
                { hconcat: [{ width: 500, mark: 'bar' }, { width: 120, mark: 'point' }] },
                { facet: { field: 'r' }, spec: { width: 500, height: 250, mark: 'bar' } },
            ],
        },
        '作者显式像素不动',
    );
    // 单视图：container 默认 fit+padding，embed config（fit）不覆盖 contains；作者 config.autosize / 顶层 autosize 依次覆盖
    assert.deepEqual(resolveAutosize({ mark: 'bar', width: 'container', height: 'container' }, false), { type: 'fit', contains: 'padding' });
    assert.deepEqual(
        resolveAutosize({ mark: 'bar', width: 'container', config: { autosize: { type: 'none' } }, autosize: { type: 'pad' } }, true),
        { type: 'pad', contains: 'padding' },
    );
    assert.deepEqual(resolveAutosize({ mark: 'bar', autosize: 'fit-x' }, false), { type: 'fit-x', contains: 'padding' });
    // 复合视图：pad + contains padding；作者 fit 降成 pad（vega-lite FIT_NON_SINGLE）
    assert.deepEqual(resolveAutosize({ hconcat: [{ mark: 'bar' }] }, false), { type: 'pad', contains: 'padding' });
    assert.deepEqual(resolveAutosize({ hconcat: [{ mark: 'bar' }], autosize: { type: 'fit', contains: 'padding' } }, true), { type: 'pad', contains: 'padding' });
    assert.deepEqual(resolveAutosize({ repeat: { row: ['a'] }, spec: { mark: 'bar' }, autosize: 'none' }, false), { type: 'none', contains: 'padding' });
});
