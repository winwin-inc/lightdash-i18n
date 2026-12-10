# lightdash-render

Lightdash 渲染层（TS）：stdin 读一个 JSON 请求（图表定义 + 查询结果 + 尺寸 + 字体），stdout 写一个 JSON 响应，
每个 chart 给出 SVG（ECharts 6 SSR）、HTML 片段（table / big_number / markdown）或归一化后的 Vega-Lite spec（custom）。
契约：`lightdash-hub/src/cli/render/renderer/contract/render-contract.schema.json`。

```bash
node dist/lightdash-render.mjs < request.json > response.json   # 退出码 0
node dist/lightdash-render.mjs --version                        # 渲染器 / ECharts / common 版本
```

- stdout **只有**响应 JSON；协议级错误写 stderr 单行 JSON `{ error: { code, message, details? } }`，
  退出码 2（INVALID_JSON / INVALID_REQUEST）、5（INTERNAL_ERROR）。
- 单个 chart 失败不影响其它 chart：错误进 `charts[].error`，进程退出码仍为 0。
- `charts[].kind`：`svg` / `html` / `vega-spec`（0.3.0 新增，`type: custom` 的产物）。

## `results.rows` 形态约定（两种都接受）

| 形态 | 示例 | formatted 来源 |
| --- | --- | --- |
| 扁平（真实 REST `query/dashboard-chart` / `metric-query` 的返回） | `{"month_2":"2025-10-01T00:00:00+08:00","brand_name":"李子柒","_":0.01}` | 渲染层按 `results.fields[fieldId]` 的 type / format / round / compact 用 `@lightdash/common` 的 `formatItemValue` 计算（与前端一致） |
| 包装（前端 `ResultRow`） | `{"brand_name":{"value":{"raw":"李子柒","formatted":"李子柒"}}}` | 直接用包装里的 `formatted` |

规则（`src/option/rows.ts`）：单元格是对象且含 `value.raw` → 包装；否则视为 raw。
DATE / TIMESTAMP 字段：扁平行按字符串**自带的墙钟时间**格式化（`+08:00` 不换算成 UTC），
口径同 common `formatItemValue`（只有 HOUR / MINUTE / SECOND 有短格式）；包装行直接用后端给的 formatted（前端口径）。
数字 / 指标列两种形态一致：前端本来就用 `formatItemValue(raw)` 重算。

可选对象（`chart.pivotConfig` / `tableConfig` / `metadata` / `colorPalette`、`results.columns` / `fields` /
`metricQuery` / `appliedFilters` / `totalResults`、`defaults`、`markdown`）给 `null` 等价于省略（镜像 YAML 原样透传的 None）。

## 时区与 locale

- 时间轴刻度 / 时间戳格式化按渲染进程时区：默认 **UTC**，可用环境变量 `TZ=Asia/Shanghai` 覆盖
  （前端是浏览器时区；数据里带 `+08:00` 偏移的时间戳在 UTC 下会落到前一天）。
- `Intl` locale 固定为 `context.locale`（默认 `en-US`），`localeCompare` 固定 `en`，保证输出字节确定。

## `custom`（Vega-Lite，0.3.0）

`type: "custom"` 不出 SVG：渲染层只做**与前端一致的 spec 预处理**，输出归一化后的 Vega-Lite spec，引擎
（vl-convert，VL 6.4 / Vega 6.2，与前端同代）在 Python 侧 `cli.render.vega`。

**输入**：`chart.chartConfig.config.spec` 为对象或 JSON 字符串（镜像里的原样），`results = { rows, fields }`，
`size` 为 tile 内容盒（像素），`context.isDashboard`。行数据两种形态（扁平 / 包装）同其它类型。

**输出**：`kind: "vega-spec"`，`body` 为 spec 的 JSON 字符串（键按码元顺序递归排序，数组顺序不变；同一输入逐字节确定），
`width / height` = 内容盒，`warnings` 为 `external-asset: <url 或 image>`，`degraded` 为空。

**与前端的对应关系**（`fe/components/CustomVisualization/index.tsx` 的 `specPipeline`，直接 import 这些纯函数，
见 `src/vega/custom.ts`）：

| 步骤 | 前端 | 渲染层 |
| --- | --- | --- |
| 1 解析 | `JSON.parse`（镜像 spec） | `parseCustomSpec`：对象 / JSON 字符串；非法 JSON、非对象、`$schema` 非 vega-lite、无 mark/layer/concat/facet/repeat → `INVALID_CHART` |
| 2 视图 | `extractLightdashConfig` + `resolveActiveSpec`（按视口选 desktop / mobile） | `decomposeCustomVisSpec` 取 **desktop** spec（mobile 忽略）；`rewrite` 为真时 `prepareSpecForVega` 做 label → fieldId（itemsMap 来自 `results.fields`，fieldIds 为结果首行列名） |
| 3 数据 | 根级 `data: { name: "values" }` 由 react-vega 注入 | `layer[].data` / `transform[].lookup.from.data` 的 `{ name: "values" }` 内联（复制自 `prepareCustomVisSpecForClipboard.ts`），根级 `data = { values: rows }`（raw 值，`data.format` 随之丢弃） |
| 4 尺寸 | `normalizeVegaSpecSizing`：单视图 / layer 覆盖为 `'container'`，复合视图逐子视图分配像素 + 轴预留 padding | 同一函数；离线没有容器，`'container'` 换成内容盒像素（`{signal}` / `{step}` 尺寸因此也变成像素） |
| 5 autosize | `getVegaAutosizeConfig` 经 vega-embed 的 config 传入 | 写成 spec 顶级 `autosize`：单视图 `{ type: "fit", contains: "padding" }`（= 前端 container + fit，SVG 恰好等于内容盒），复合视图 `{ type: "pad", contains: "padding" }`；作者 `config.autosize` / 顶级 `autosize` 依次覆盖，复合视图的 fit 降成 pad（vega-lite 口径） |
| 6 清理 | 删 `rewrite` / `lightdash` | 同（`prepareSpecForVega`） |
| 7 外部资源 | `data.url` / `href` / `mark: image` 放行（loader 可联网） | 原样保留，每处一条 warning；**不在 TS 侧拒绝**，Python 侧 `reject_external_assets` 决定 |

结果为空（0 行）→ `NO_DATA`，与其它类型一致。

**已知限制**：颜色同步（看板级「同步图表颜色」改写 color scale）未做，配色可能与线上不同；
外部资产只警告不下载（允许清单 + 本地缓存待做，当前 Python 侧一律拒绝）。

## 浏览器产物（0.4.1）

静态路径（`dist/lightdash-render.mjs`，Node CLI）不变；`scripts/build.mjs` 另出两个 IIFE，供 hub 交互式页面
（`file://` / dev 服务）直接 `<script src>` 加载：

| 文件 | 形态 | 用途 |
| --- | --- | --- |
| `dist/lightdash-render.browser.js` | IIFE，`globalThis.LightdashRender`，内含 echarts 6 | `LightdashRender.mountChart(el, entry, opts)` |
| `dist/vega-stack.js` | IIFE，`globalThis.vegaEmbed`（vega 6.2 / vega-lite 6.4 / vega-embed 7.1 / vega-tooltip） | custom 图的浏览器渲染 |

只用标准图时不需要 `vega-stack.js`；页面有 custom 图才引用（1.03 MiB，见「已知限制」）。版本号 / 字节数 / sha256 写在
`dist/version.json` 的 `bundle`（Node）、`browser`、`vega` 三个对象里。

```ts
// entry = RenderRequest.charts[] 的一个条目（与 Node 入参同形），custom 可另带 vega_spec
// chart 用 `ChartDefinition | null`（markdown / error 条目可以是 null；缺省 = null，运行时仍兼容省略）
interface ChartEntry { id: string; type: string; chart: object | null; results?: object;
                       size: { width: number; height: number }; context?: object;
                       markdown?: string; vega_spec?: object }

LightdashRender.mountChart(el, entry, { interactive?: true, vegaEmbed?: Function }): {
    type: 'echarts' | 'vega' | 'html';
    ready: Promise<void>;          // 首帧（vega 为 embed 完成）
    resize(width, height): void;   // echarts → chart.resize；vega 单视图 → view.width/height + runAsync；复合视图 no-op
    dispose(): void;
    chart?: ECharts;               // 契约之外的较低层句柄（诊断 / 额外交互用，可忽略）
    view?: VegaView;               // 同上（vega）
    warnings: string[]; degraded: string[];
}

LightdashRender.MOUNT_VERSION;     // = 包版本（0.4.1），与 payload.renderer.version 对齐
LightdashRender.version;           // { render, echarts, common, vega, vegaLite, vegaEmbed }（vega 系列加载后可见）
```

- 分派：cartesian / pie / funnel / treemap → `buildXxxOption(entry, { interactive })` → `echarts.init(el, null,
  { renderer: 'svg', width, height })` → `setOption`（显式 `animation: false`、白底 / `minimal` 透明）；
  custom → `entry.vega_spec ?? 本地 buildCustomSpec(entry)` → `vegaEmbed(el, spec, { mode: 'vega-lite',
  renderer: 'svg', actions: false })`（不传 `tooltip`，保持 vega-embed 默认 Handler）；table / big_number /
  markdown → 现有 HTML 片段构建器 → `el.innerHTML`。
- **重挂约束**：同一元素上再次 `mountChart` 会先 `echarts.getInstanceByDom(el)?.dispose()` 再 `init`（ECharts 图）；
  custom 走 `vegaEmbed` 覆盖元素、不检测旧 view。无论哪种，句柄（`chart` / `view` / `resize` / `dispose`）**只对最后一次
  mount 有效**；换 payload 前最稳妥的是 `dispose()` 或换一个元素（H2/H3 的 shell 按此接入）。
- **空数据**：`built.expectedPoints <= 0` 时 `mountChart` **同步抛** `ChartBuildError('EMPTY_RENDER', …)`
  （文案复用 Node 侧 `explainEmpty()`），与静态路径口径一致，不再静默出白板。payload 里 `status != rendered`
  的 tile 仍应由 hub 侧跳过 mount。
- `interactive` 默认 **true**：为 cartesian / pie / funnel 补 tooltip（口径照前端，见下）；**库不写**
  `window.__renderReady`，由页面 bootstrap 负责；**不引入** zod 契约校验与 `src/cli.ts`。
- **`interactive` 只对 ECharts 图生效**：custom（vega-embed）不传 `tooltip` 选项，`opts.interactive: false`
  对 vega 的默认 Handler 无效（hover 仍出 `#vg-tooltip-element`）。
- **`interactive: false` 只关「格式化 tooltip」**：option 与静态 SSR 路径逐字节一致（golden 不变），但 pie / funnel /
  treemap 的 option 级 `tooltip` 仍在，实时图上会出现 ECharts **默认** tooltip（未格式化）。要纯静态产物请用
  `--svg` / `--no-interactive`（静态路径）。
- tooltip 口径（`interactive: true`）：
  - cartesian：`show / confine / trigger:'axis' / enterable / axisPointer shadow`，formatter 按图例（**全局**值排序）
    顺序、HTML 表格、值走 `formatItemValue`、header 与表格之间有 `<br/>`、`null` 单元格渲染成 `∅`
    （复制自 `fe/hooks/echarts/useEchartsCartesianConfig.ts:1941-1976,4943-5152`）；
    **未实现**前端 `sortTooltipParamsByAxisValue` 的逐点值排序（只在图例层按全局值排序）。
  - **100% 堆叠（`layout.stack === 'stack100'`）**：移植 common `createStack100TooltipFormatter`
    （`packages/common/src/visualizations/chartTransformations.ts:55-105`，前端入口
    `useEchartsCartesianConfig.ts:4989-5010`），tooltip 显示「百分比（1 位小数，带 `%`）+ 换算前原始值」：
    `Amount: 90.9%, count: 100`。原始行拿不到时退回「百分比 + `%` 后缀」并记 `degraded: tooltipStack100`。
  - pie：`trigger:'item'`，marker + 名称（40 字符截断）+ 百分比（2 位）+ 格式化值（`useEchartsPieConfig.ts:277-299`）；
  - funnel：`trigger:'item'`，`Value / Percent`（`useEchartsFunnelConfig.ts:97-109`）；
  - treemap：不变（series formatter 已与前端一致）。
  - **HTML 转义**：ECharts 用 `innerHTML` 写 tooltip；`seriesName` / 维度 header / 格式化值 / pie / funnel 的 `name`
    全部过 `escapeHtml`（`src/utils/html.ts`），`marker`（ECharts 的 `<span>` markup）保持原样。
  - 模板 tooltip（`chartConfig.eChartsConfig.tooltip`）**未渲染**（前端会渲染模板 + DOMPurify）：交互时展示通用
    表格，并记 `degraded: tooltipTemplate`。
- 已知限制：复合 vega 视图的 `resize` 是 no-op（子视图尺寸由 spec 分配）；`vega-stack.js` 体积
  **1.03 MiB**（1,083,702 B，未 gzip），高于设计 §5 的 0.9 MB 目标——按现状交付，拍板口径待主控确认。
- `process`：三处（`render.ts` 时区、`option/format.ts` `withTimezone`、`ssr/echarts.ts` 的 `NODE_ENV`）都改成
  `typeof process !== 'undefined'` 守卫；无 `process` 时 `withTimezone` 直接执行 → 浏览器本地时区（与线上一致）。
- **时区 / locale（浏览器路径）**：`mountChart` 不钉时区与 locale，用浏览器本地时区 / 默认 `Intl` locale；
  静态路径固定 `TZ=UTC` + `context.locale`。用户 OS 是 `de-DE` / `fr-FR` 时，交互图与 `--svg` 存档的数字分组 /
  日期可能不一致（`zh-CN` 与 `en-US` 一致，常见场景无可感差异）。要严格一致时由宿主传一致的数据或在 Node 侧出静态产物。

浏览器实测**不在本仓库做**：本包只负责构建产物，浏览器断言统一在 lightdash-hub（vendoring 之后跑
hub 的 Python Playwright e2e，运行时只有一套）：

```bash
# hub 仓库（产物已 vendor 到 src/cli/render/renderer/vendor/<版本>/）
uv run --frozen pytest -q tests/render/e2e/test_browser_probe.py     # 产物形态 / tooltip / stack100 / 转义 / 空结果 / 重复 mount
uv run --frozen pytest -q tests/render/e2e/test_interactive_dev.py   # 整页：挂载 / tooltip / 图例 / 热重载 / 离线 file://
```

`test/browser/probe.html` 仅作人工查看页（浏览器直接打开）。本包不再依赖 Node 版 playwright：
锁定的 1.44.1 与开发机的 chromium-1255 不配套，launch / goto 会挂死并留下僵尸进程。

## 筛选控件 bundle（0.5.0）

`dist/lightdash-filter-bar.js`（IIFE，`globalThis.LightdashFilterBar`）：复用前端查看者侧 `FilterInputs`
（`packages/frontend/src/components/common/Filters/FilterInputs`），**前端源码一行不改**。lightdash-hub 的 dev 页
用它替换原生筛选栏控件（渐进增强：挂载失败自动退回原生 form）。

```js
const handle = LightdashFilterBar.mount(el, {
  items,                    // GET /d/<slug>/filters 的 FilterBarItem[]
  getField,                 // (fieldId, tableName) => 字段对象
  onApply,                  // (values) => void | boolean | Promise
  searchCandidates,         // (fieldId, query) => Promise<string[]>
  locale: 'zh',
});
handle.setValues(values);   // 用外部状态替换控件值
handle.destroy();
```

- `items[].field` 是字段对象（`name` / `label` / `table` / `tableLabel` / `fieldType` / `type` /
  `dimensionType` / `timeInterval`）；`getField` 优先。
- **受理语义**：`onApply` 返回 `false` / 抛错 / reject = 没受理（页面还停在上一次生效的筛选上）→ bundle
  把控件值退回；返回 `true` / `undefined` = 已受理。
- 值形态：`FilterBarItem.value` ↔ 控件 `rule.values` ↔ `POST /d/<slug>/filters` 的 `body.filters`
  （多选=数组、单值=标量、区间=[low, high]、相对日期=数字、无值=null）。
- 前端源码的 4 个 app 级 hook（`useHealth` / `useFieldValues` / `useProject` / `useServerFeatureFlag`）在构建时
  被 `src/filter-bar/stubs/` 替换；数据一律来自 `MountOptions`。
- i18n：只带中文（构建时抽取用到的 key 并注入 zh 子集；`version.json` 的 `filterBar.i18nKeys` /
  `i18nMissing` 可查）。抽取要认三种写法：字面量、`${I18N_KEY}` 常量前缀、`t(\`前缀.${动态}\`)` 的静态前缀。

## 降级（`degraded` 字段）

未能完全复刻前端的特性会列在 `charts[].degraded`，不中断渲染：
cartesian `flipAxes, yAxisIndex, stack100, bar_totals, markLine, baselineFieldIds, stackLabel, tooltipTemplate,
tooltipStack100`（`tooltipStack100` 仅 interactive 且拿不到 stack100 原始行时）；
pie `groupValueOptionOverrides`；treemap `treemapSubtotals`；table `pivotTable, subtotals, columnCalculation,
metricsAsRows, pagination, frozenColumns, displayBar`；big_number `comparison`。
`custom` 不报降级项（颜色同步是看板级特性，渲染层不知道看板是否开启，不按 chart 逐张标）。

## 开发

```bash
npx tsx --test test/*.test.ts                 # node:test；golden 逐字节比对 + 二次渲染确定性
UPDATE_GOLDEN=1 npx tsx --test test/*.test.ts # 有意改动后更新 test/golden/
node scripts/build.mjs                        # esbuild 产物（dist/lightdash-render.mjs / .browser.js / vega-stack.js / lightdash-filter-bar.js）+ dist/version.json
npx tsx --test test/tooltip.test.ts            # interactive tooltip 纯函数（stack100 / ∅ / 转义）
LIGHTDASH_RENDER_TEST_BUNDLE=1 npx tsx --test test/*.test.ts   # 用 dist 跑协议测试
```

`@lightdash/common` 以深度路径引入（`dist/esm/utils/{formatting,item,colors}.js` 等），
不能整体打包 `index.js`（会带进 pegjs / moment-timezone / 动态 require）。

`custom` 直接 import `packages/frontend/src/components/CustomVisualization/` 的纯函数（只 import 具体文件，
不经 `responsive/index.ts` 桶文件——它再导出 `useViewportWidth` → React）：

- esbuild：`scripts/build.mjs` 的 `workspaceDepsPlugin` 同时拦截这些前端文件的裸导入，并把 `@lightdash/common`
  改写成叶子模块 `dist/esm/utils/item.js`；
- 类型检查 / tsx：前端文件走本包 `tsconfig.json` 的 `paths`（`@lightdash/common`、`react` 仅类型）；
- `src/vega/frontend.ts` 统一取函数：打包后命名导出在命名空间上，tsx 直跑时前端包没有 `"type": "module"`，
  这些 .ts 按 CommonJS 加载、命名导出在 `default` 上。
