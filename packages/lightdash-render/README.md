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

## 降级（`degraded` 字段）

未能完全复刻前端的特性会列在 `charts[].degraded`，不中断渲染：
cartesian `flipAxes, yAxisIndex, stack100, bar_totals, markLine, baselineFieldIds, stackLabel, tooltipTemplate`；
pie `groupValueOptionOverrides`；treemap `treemapSubtotals`；table `pivotTable, subtotals, columnCalculation,
metricsAsRows, pagination, frozenColumns, displayBar`；big_number `comparison`。
`custom` 不报降级项（颜色同步是看板级特性，渲染层不知道看板是否开启，不按 chart 逐张标）。

## 开发

```bash
npx tsx --test test/*.test.ts                 # node:test；golden 逐字节比对 + 二次渲染确定性
UPDATE_GOLDEN=1 npx tsx --test test/*.test.ts # 有意改动后更新 test/golden/
node scripts/build.mjs                        # esbuild 单文件 dist/lightdash-render.mjs + dist/version.json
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
