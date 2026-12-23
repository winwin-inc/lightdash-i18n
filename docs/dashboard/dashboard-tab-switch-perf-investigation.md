# 看板切换 Tab 卡顿排查（品牌分析 · 第二次切换才卡）

> 状态：**根因已定位；P0-A（色差缓存）与 P0-B（切 Tab 不重渲染图表）已实施**，
> 已通过 typecheck / 测试 / 独立审查并随 v2.8.13 发布；P1 未做。
> 第二轮（trace 2，另一看板）定位到「面板重挂」路径，见 §7（2026-12-23）。
> 排查对象：<https://x.brandct.com/projects/2550d32d-…/dashboards/b9c2444d-…/view/tabs/b04fe799-…>
> 现象：切到「品牌分析」Tab 会卡；第一次切到 Tab 2 正常，第二次切才卡；别的看板不卡。
> 证据：`Trace-20261223T095037.json.gz`（Chrome DevTools Performance，24s，含 3 次切 Tab 点击，带 CPU 采样）。
> 前情：v2.8.12 修掉了「任何重渲染 → 所有已挂载图表 `setOption(notMerge)` 整图重建」。本次定位的是修掉放大器之后
> **真正的大头：系列取色算法 `pickAvoidingColor` 在每次重算时做 O(系列数²) 次 CIEDE2000 色差计算**。

---

## 1. 结论摘要

| #   | 结论                                                                                                                                                                                                                                     | 证据                                                                 | 状态          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------- |
| 1   | **主线程 90% 的时间在 JS，不在渲染**：24s trace 主线程忙 11.1s，其中脚本（FunctionCall 自耗时）9.95s；Style/Layout/Paint/Layerize/Commit 全程合计 ≈ 0.27s。「隐藏面板整块重绘」不是本次卡顿的原因                                                      | trace 事件自耗时统计（§3.1）                                         | ✅ 已证实     |
| 2   | **4.4 秒的长任务 = 第二次切到品牌分析**：点击后一个 `RunTask` 4442ms，其中 3.8s 在 `useEchartsCartesianConfig` 的 `stackedSeriesResult` useMemo → `getSeriesColor` → `chartColorAllocator.resolve` → `pickAvoidingColor` → `gridFallback/minDistance` → `ciede2000` | CPU 采样调用栈（§3.2）                                               | ✅ 已证实     |
| 3   | **算法本身是 O(S²)**：每个待分配的系列要把候选色（调色板 → 扩展变体 → 色相候选 → 216 格点 + 细搜）逐一与**全部已用色**算 CIEDE2000；系列数 S 一旦超过调色板能区分的数量（14 色），后面每个系列都落到 `gridFallback`，每张图 ≈ 216 × S² 次 `ciede2000`。品牌 × 类目展开一张图几百条系列 → 单图秒级 | `hashColorAssignment.ts:295-312, 491-530, 547-598`；trace 中 `gridFallback` 占 2.55s/3.78s | ✅ 已证实     |
| 4   | **为什么第一次不卡、第二次卡**：第一次切过去时图表随数据到达逐张重算，4.0s 的取色成本被拆成 0.6s/1.3s/0.8s/1.6s 四个任务（用户看到的是「加载中」）；第二次切回时没有新数据，所有已挂载图表在**同一个同步任务**里一起重算 → 一个 4.4s 的任务 → 整页冻住          | trace 任务时间线（§3.3）                                             | ✅ 已证实     |
| 5   | **为什么只有这个看板**：两个条件同时成立——(a) 开了「同步图表颜色」（哈希取色模式，只有这个模式走 `pickAvoidingColor`）；(b) 图表系列数几百条。别的 Tab（`ee2706f8`）切换时取色耗时 ≈ 0，总忙时 0.56s                                                                      | 各点击窗口取色耗时（§3.3）                                           | ✅ 已证实     |
| 6   | **重算的触发源是切 Tab 导致的 tile 重渲染**：`stackedSeriesResult` 是 memo，只有组件重渲染时才会重算；切 Tab 让所有 tile 重渲染（`TabGridPanel` 比较器把 `isActive` 当重渲染条件、`handleAddTiles` 依赖 `activeTab`）。trace 里 `componentDidUpdate/setOption` 路径（非 `init`）证明图表没有重挂，是在原地重算 | trace 中 `ye.componentDidUpdate` 67ms、无 `renderNewEcharts`；`DashboardTabs/index.tsx:134-148` | ✅ 机制明确   |
| 7   | 具体是哪一个依赖项换了引用（`resultsData`/`computedSeries` → `visibleColorKeys` → `chartHashAssignments` → 新 allocator → `extraAssignments` 清空）未能从 trace 直接读出；`mergeExistingAndExpectedSeries` 在第二次切换时也跑了（40ms），说明上游至少有一个输入换了引用                          | 需 React Profiler「why did this render」或 DEV 日志                   | ⚠️ 待补       |
| 8   | 切 Tab **不会重发查询**：tile 查询 key 不含 `activeTab`、`refetchOnMount:false`、Tab 类目初始化按签名跳过、QueryClient `staleTime` 30s                                                                                                                                 | `useDashboardChartReadyQuery.ts:368-407,471-473`                     | ✅ 已排除     |

---

## 2. 修复方案（按收益/风险排序）

### P0-A · 给 `ciede2000` 加按色对缓存（小改、零语义变化、收益最大）

`hashColorAssignment.ts` 已经把 hex → Lab 走了 `Map`（`labCache`，注释里写明「必须走 Map」），但真正贵的 **两色之间的 CIEDE2000 本身没有缓存**，而每次重算评估的都是同一批色对（同调色板、同格点、同顺序的已用色）。

- **已实施**：`pairDistanceCache = WeakMap<Lab, Map<Lab, number>>`，以 Lab 对象身份为 key（`getLab` 对同一颜色恒返回同一对象，已审查确认无旁路构造），`ciede2000Cached` 包装器对称写入两个方向；`colorDifference` 与 `UsedColorTracker.minDistance` 全部改走缓存，`ciede2000` 数学本体未动。缓存值常驻，条目上界为「不同颜色数²」，低 MB。
- 预期：第二次及以后的重算几乎全部命中缓存，3.8s → 几十到几百毫秒；第一次加载（数据到达时）仍要付一次全价，但那本来就是分批发生的。
- 测试：`hashColorAssignment.test.ts` 新增 4 例（经公共 API 钉住重复调用逐位一致、对称、冷/热分配结果一致、种子命中），全文件 68/68 通过。

### P0-B · 切 Tab 不再重渲染任何图表（去掉触发源）

1. **已实施**：新增 `TabPanelShell`（memo，自订阅 `c.activeTab?.uuid`）持有显隐样式（两个样式对象提升为模块常量，隐藏样式值逐项不变）；`TabGridPanel` 去掉 `isActive`，比较器把 `isActive && layouts` 改为所有面板在 layouts 变化时都重渲染。
2. **已实施**：`handleAddTiles` 改经 `useEffect` 同步的 ref 读取 `activeTab/defaultTab/tabsEnabled`，deps 只剩稳定 setter。
3. **已实施**：`runTabCategoryInit` 跳过分支仅当 pending 为 true 时才 set（所有消费方都是 `=== true`，已 grep 确认 9 处）。
- 测试：新增 `TabPanelShell.test.tsx` 3 例（样式随 activeTab 翻转、children 引用不变时不重渲染、引用变化时重渲染），通过；独立审查结论 APPROVE。

做完后切 Tab 时 React 侧不再碰任何图表 hook，`stackedSeriesResult` 不会重算；单 Tab 看板不走 `TabGridPanel`，完全不受影响。

### P1 · 超大规模系列的算法兜底（需产品确认）

`hashColorAssignment.ts:489` 注释写明支持规模「≤ 240 系列」。品牌 × 类目展开后单图几百条系列时，`gridFallback` 的细搜注定徒劳（颜色空间里不可能有两百多个两两 ΔE ≥ 12 的色）。建议：`used.colors.length` 超过阈值（如 240）后跳过避让搜索、直接取调色板 hash 色——这是行为变化（超大规模下近色对可能变多），但对这个量级的图来说颜色本来就不可分辨。**先做 P0-A/P0-B，用 trace 验证后再决定要不要 P1。**

### 不做

- ~~`content-visibility:hidden` 改 `visibility:hidden`~~：trace 显示 Layout/Paint 全程 0.27s，不是瓶颈，不值得付内存代价。
- ~~关掉 `DASHBOARD_TABS_INMemory`~~：会变成每次切换卸载 + 重挂 + 两次 init，只会更重。

---

## 3. Trace 分析记录

### 3.1 主线程时间去向（24.15s，自耗时）

| 事件                     | 自耗时  | 说明                                   |
| ------------------------ | ------- | -------------------------------------- |
| `FunctionCall`（JS）     | 9953ms  | 所有顶层 JS 执行                        |
| `UpdateLayoutTree`       | 99ms    | 样式重算                               |
| `LocalFrameView::performLayout` + `Layout` | 75ms | 布局                |
| `Paint` + `PrePaint` + `Layerize` + `Commit` | 97ms | 绘制/合成          |
| `RunMicrotasks`          | 104ms   |                                        |
| GC（V8.GC_* + CppGC）    | ≈ 60ms  |                                        |

### 3.2 CPU 采样（主线程，72246 个样本）

整段 trace 自耗时 Top：

| 函数（源码名）                                   | 自耗时  | 包含耗时 | 位置                           |
| ------------------------------------------------ | ------- | -------- | ------------------------------ |
| `(idle)`                                         | 12.998s | —        |                                |
| **`ciede2000`**                                  | **7.51s** | 7.6s  | `hashColorAssignment.ts:113`   |
| `(program)`                                      | 0.86s   | —        |                                |
| `minDistance` / `gridFallback` / `isFarEnough` / `pickAvoidingColor` | — | 7.6s / 5.2s / 2.4s / 7.7s | `hashColorAssignment.ts:295,491,310,547` |
| `useEchartsCartesianConfig`                      | —       | 7.74s    | `useEchartsCartesianConfig.ts` |
| `hashFieldReference`                             | 0.15s   | —        |                                |
| `setTimeout` + `clearTimeout`                    | 0.74s   | —        | 原生调用，非热点              |

第二次切换（13.0–18.0s 窗口）里 `useEchartsCartesianConfig` 包含耗时 3.84s，几乎全部落在：

```
useEchartsCartesianConfig ─ useMemo(stackedSeriesResult, :4378)
  └ series.map → getSeriesColor → resolveChartColor
      └ chartColorAllocator.resolve        (hashColorAssignment.ts:868)
          └ pickAvoidingColor (:547)        3776ms
              ├ isFarEnough (:310)          1178ms   调色板/扩展变体/色相候选 vs 全部已用色
              └ gridFallback (:491)         2553ms   216 格点 + 细搜 vs 全部已用色
                  └ minDistance (:295) → ciede2000 (:113)
```

`lookupSyncedColor` 全程只有 1ms：种子表命中是便宜的，贵的是未命中后的避让搜索。

### 3.3 三次点击的时间线

| 点击 | 导航到                 | 该窗口主线程忙时 | 其中取色相关 | 任务形态                                        |
| ---- | ---------------------- | ---------------- | ------------ | ----------------------------------------------- |
| 1    | `b04fe799`（第一次）   | 5.2s             | **4.0s**     | 拆成 258 / 664 / 1276 / 835 / 1611ms 五个任务（随数据到达逐张重算） |
| 2    | `ee2706f8`             | 0.56s            | ≈ 0          | 单任务 414ms                                    |
| 3    | `b04fe799`（第二次）   | 4.6s             | **3.8s**     | **单个 4442ms 任务**                            |

渲染（Layout/Paint）在三个窗口里都不显著；`ye.componentDidUpdate`（echarts-for-react 更新路径）在窗口 3 出现 67ms、`renderNewEcharts/initEchartsInstance` 未出现 → 图表没有重挂，是原地重算。

### 3.4 如何复现这份分析

```bash
# 解压后用 Python 读 traceEvents：按 (pid,tid) 过滤 CrRendererMain 的 X 事件算自耗时；
# Profile/ProfileChunk 拼成 CPU profile（nodes/samples/timeDeltas），按 name 聚合自耗时/包含耗时，
# 再按点击时刻（EventDispatch type=click）切窗口。
```

---

## 4. 代码位置索引

| 文件 | 行 | 作用 |
|------|----|------|
| `packages/frontend/src/hooks/useChartColorConfig/hashColorAssignment.ts` | 99-107 | `labCache`（hex → Lab，已缓存） |
| 同上 | 113-174 | `ciede2000`（**未缓存**，热点） |
| 同上 | 281-313 | `UsedColorTracker.minDistance / isFarEnough`（遍历全部已用色） |
| 同上 | 491-530 | `gridFallback`（216 格点 + 细搜） |
| 同上 | 547-598 | `pickAvoidingColor`（四段候选，规模注释「≤ 240 系列」在 :489） |
| 同上 | 854-883 | `createChartColorAllocator.resolve`（未命中种子才 `pickAvoidingColor`） |
| `packages/frontend/src/components/LightdashVisualization/VisualizationProvider.tsx` | 291-320, 412-452, 592-677 | `chartHashAssignments` / `chartColorAllocator` / `fallbackColors` / `getSeriesColor` |
| `packages/frontend/src/hooks/echarts/useEchartsCartesianConfig.ts` | 4378-4684 | `stackedSeriesResult`（对每条系列调 `getSeriesColor`） |
| `packages/frontend/src/components/DashboardTabs/index.tsx` | 70-149 | `TabGridPanel`：显隐样式 + memo 比较器（触发源） |
| `packages/frontend/src/pages/Dashboard.tsx` | 658-682 | `handleAddTiles`（依赖 `activeTab`） |
| `packages/frontend/src/hooks/dashboard/useDashboardChartReadyQuery.ts` | 368-407, 471-473 | tile 查询 key、`refetchOnMount:false` |
| `packages/frontend/src/components/SimpleChart/index.tsx` | 256-282 | `onEvents` 内联对象（次要） |

---

## 7. 第二轮：另一看板「切回更卡」（trace 2，2026-12-23）

看板：`dc234986…/view/tabs/0fd5b423…`，本地 dev 构建（React 开发模式 + DevTools Profiler 开着，绝对耗时比线上大 2–5 倍，看占比）。
三次点击对应三个 React 任务：首次进 2.9s → 切到 Tab 3 1.6s → 切回 3.1s，**每次都是全量挂载**。

### 7.1 关键事实：线上 `dashboard-tabs-in-memory` 是关的

```
x.brandct.com / x.pre.banmahui.cn / 本地代理
  GET /api/v2/feature-flag/dashboard-tabs-in-memory → enabled: false
```

代码默认 `true`（`docker-compose.yml`），但 k8s-config 的 backend ConfigMap 里没有 `DASHBOARD_TABS_IN_MEMORY`
（其它 v2 开关同样未配）。关着时 `DashboardTabs/index.tsx` 的 `visitedTabsRef` 只留当前 Tab，
**每次切换 = 旧面板整体卸载 + 新面板整体重挂**（ECharts dispose → init → 首次 setOption，几十个 hook 重新 mount）。
trace 2 里第二次切回 `e2.init` 300ms、`mountMemo` 534ms 即为证据。
后果：P0-B「不重渲染已挂载面板」在线上**无面板可保留**，不起作用；P0-A 仍有效（取色 `ciede2000` 从 3.8s 降到 0）。

> 打开该 flag 是让 P0-B 生效的前提，也是代码的设计意图（`4fe56900d`，2026-09）。
> 用户决定**暂不改配置**；要开需先在测试环境验证内存与「面板常驻」下的状态保留。

### 7.2 首次挂载成本去向（click3 窗口 3.1s，dev 构建）

| 项 | 耗时 | 处置 |
| --- | --- | --- |
| React 渲染 + commit（全是 mount） | ~1.9s | 面板重挂的固有成本；开 flag 后切回不再发生 |
| `e2.setOption`（新实例首次） | 800ms | 同上 |
| `backfillDashboardFilterRulesTileTargets` | 388ms | **已修（§7.3）** |
| `sleep`/`setTimeout`/`clearTimeout`（react-query `notifyManager` 调度） | ~1.0s | dev 构建放大，生产小得多；不动 |
| DevTools Profiler（`startProfilerTimer`） | 1.9s inclusive | 录制开销，非应用 |
| `calculateWidthText`（每张图 3–4 次 `createElement + clientWidth` 强制同步布局） | 141ms | 待办：按文本缓存 + 复用测量 span（6 个调用点） |

### 7.3 已修：筛选规则 `tileTargets` 回填按 tile 计算（`4713e78fd`）

每个 tile 对全部 tile 做一次 backfill（`allFields` flatMap + 每条规则线性 `find` + 为每条规则算**所有** tile 的默认目标），
而 `getDashboardFilterRulesForTile` 只读本 tile 那一条 → O(规则 × 全部字段 × tile 数) 每 tile。
新增 `getDashboardFilterRulesForTileWithBackfill`：字段按 `fieldId` 建一次索引（保留首个匹配以保持顺序），默认目标只为本 tile 解析；
与旧路径 `toStrictEqual` 逐字段等价（含 disabled 类目、`needsExplicitTileOverride`、`undefined` map、重复 fieldId 跨 tile）。
保留的一条等价分支：规则完全没有 `tileTargets` 时仍重建全量默认目标（旧实现会把它附在输出上）；只对从未配置过目标的规则触发，不劣于旧路径。

### 7.4 下一轮候选（按收益）

1. 开 `DASHBOARD_TABS_IN_MEMORY`（配置，先测试环境）：切回零成本。
2. `calculateWidthText` 缓存 + 单一测量 span（~100–150ms/次挂载）。
3. `SimpleChart` `onEvents`/`style` memo + `LightdashECharts` 引用比较 memo（去掉 echarts-for-react 每次更新的事件重绑与 option 深比较）。
4. `VisualizationProvider` value 稳定化（普通 `useContext` → 任何 tile 重渲染都带着整图消费者重跑）。
5. 大系列图走 canvas 渲染器 / merge 模式更新（压 `setOption` 本身）。
