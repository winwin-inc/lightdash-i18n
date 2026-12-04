# lightdash-render

Lightdash 渲染层（TS）：stdin 读一个 JSON 请求（图表定义 + 查询结果 + 尺寸 + 字体），stdout 写一个 JSON 响应，
每个 chart 给出 SVG（ECharts 6 SSR）或 HTML 片段（table / big_number / markdown）。
契约：`lightdash-hub/src/cli/render/contract/render-contract.schema.json`。

```bash
node dist/lightdash-render.mjs < request.json > response.json   # 退出码 0
node dist/lightdash-render.mjs --version                        # 渲染器 / ECharts / common 版本
```

- stdout **只有**响应 JSON；协议级错误写 stderr 单行 JSON `{ error: { code, message, details? } }`，
  退出码 2（INVALID_JSON / INVALID_REQUEST）、5（INTERNAL_ERROR）。
- 单个 chart 失败不影响其它 chart：错误进 `charts[].error`，进程退出码仍为 0。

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

## 降级（`degraded` 字段）

未能完全复刻前端的特性会列在 `charts[].degraded`，不中断渲染：
cartesian `flipAxes, yAxisIndex, stack100, bar_totals, markLine, baselineFieldIds, stackLabel, tooltipTemplate`；
pie `groupValueOptionOverrides`；treemap `treemapSubtotals`；table `pivotTable, subtotals, columnCalculation,
metricsAsRows, pagination, frozenColumns, displayBar`；big_number `comparison`。

## 开发

```bash
npx tsx --test test/*.test.ts                 # node:test；golden 逐字节比对 + 二次渲染确定性
UPDATE_GOLDEN=1 npx tsx --test test/*.test.ts # 有意改动后更新 test/golden/
node scripts/build.mjs                        # esbuild 单文件 dist/lightdash-render.mjs + dist/version.json
LIGHTDASH_RENDER_TEST_BUNDLE=1 npx tsx --test test/*.test.ts   # 用 dist 跑协议测试
```

`@lightdash/common` 以深度路径引入（`dist/esm/utils/{formatting,item,colors}.js` 等），
不能整体打包 `index.js`（会带进 pegjs / moment-timezone / 动态 require）。
