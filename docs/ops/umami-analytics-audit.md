# Umami 埋点数据质量审计：事件重复与属性缺失

> **状态：已实施**（分支 `fix/bugs`，2026-12-01；基于内部站 `lightdash-internal` 11-30 ~ 12-01 共 ≈1077 条事件）。
> 设计文档见 [`umami-analytics.md`](./umami-analytics.md)；本文记录**线上数据暴露的问题、根因与修法**。
> 数据口径：`umamiq --project lightdash-internal`；时间戳为 Umami 服务端秒级 `created_at`（尾数恒 `.000`）。

## 0. 结论先行

| 问题 | 结论 | 严重度 |
|---|---|---|
| `page_view` 同页同秒成对重复 | **前端 bug**：幂等键用 `location.key`，而看板页挂载时**无条件** `navigate(…, {replace:true})` 生成新 key → 整包重发。每个看板必中，多 tab 看板 3~4 条 | **P0**：PV 虚高 2~4 倍 |
| `chart_view` 在打开看板时触发 N 条 | **后端 bug**：track 放在 `SavedChartService.get()`，而每个看板 tile 渲染都要调它读配置。“读图表”被当成“看图表” | **P0**：口径错误 |
| MCP 流量灌入 `dashboard_view` | 独立包 v1 MCP 走 REST、不带请求方法头 → `client=api`；`RUN_DASHBOARD_TILES` 每看板 +1 `dashboard_view`。有人 1 秒 1 条刷 70+ | **P0**：机器人流量混入 |
| 后端事件缺 `user_email/user_name/org_name` | **接线遗漏**：ALS 里已有 `userEmail/userName`（`App.ts:746-751`），但 `track()` 没透传、`withUserProfile()` 不读 ALS，只查 10 分钟 TTL 的 LRU。`user_logged_in` 因此 **100% 缺** | **P1** |
| 匿名会话无任何用户属性 | **设计使然**（登录前没有用户），但副作用是同一人当天多算 1 UV、多 1 会话 | P2 |
| `page_view` 无 `*_name`、高频事件无 `user_name` | 设计使然（前端只有 id；高频瘦身） | — |

**杨志强案例复盘**（12-01 08:50，`who` 显示 6 条，实际 8 条）：

| 时间 | 事件 | 会话 | 判定 |
|---|---|---|---|
| 08:50:01 | `page_view` `/`→`other`、`/login` | `bc30801d…`（匿名） | 登录前匿名会话，无用户属性（设计使然） |
| 08:50:06 | `page_view` 看板 `cda7abd5` ×2 | `87d820fc…` | **重复**（§1），props 逐字相同 |
| 08:50:08 | `chart_view` ×3（新增商品表 / 商品待删除表 / 商品名称变更表） | `78467ba3…`（后端） | **误报**（§2），看板 3 个 tile 各 1 条 |
| 08:50:10 | `page_view` 项目首页 | `87d820fc…` | 正常 |

`bc30801d…` 与登录后会话共享 `installId=52709758…`、`$event_session_id=5a55ae7f…`，可确认是同一人登录前后两个实体。

## 1. `page_view` 成对重复（前端）

### 1.1 根因

`UmamiProvider.tsx:112-114` 用 `location.key` 做幂等键。React Router 对**任何一次导航**（包括 replace 到完全相同的 URL）都生成新 key。而看板页：

```ts
// providers/Dashboard/DashboardProvider.tsx:2694-2713 —— dateZoom URL 同步
useEffect(() => {
    if (embed.mode === 'sdk') return;
    const newParams = new URLSearchParams(search);
    if (dateZoomGranularity === undefined) newParams.delete('dateZoom');  // 参数本就不存在 = 没改
    ...
    void navigate({ pathname, search: newParams.toString() }, { replace: true });  // 仍导航 → 新 key
}, [dateZoomGranularity, search, navigate, pathname, embed.mode]);
```

**没有 `newParams === search` 比较**（同文件 3106-3110 的 filters 同步是有的），挂载即触发。配合 `pageKey.ts:114-126` 对看板路由只读 `rest[1]`（`/view`、`/edit`、`/tabs/:uuid` 全折叠成同一模板），形成：

```
PUSH 进页 (key=K1) → PV#1 → 子组件 effect replace 同 URL (key=K2) → PV#2（props 逐字相同）
```

两条 `$AppViewScreen` 与 page_view 在同一 `data_list` 包（`UmamiProvider.tsx:169-183`），所以两者比值恒 ≈1.002——与线上吻合，证明是**整包重发**而非适配层重复。

### 1.2 影响范围

| 页面 | 每次产生的 page_view | 同 props 重复率 | 无条件 replace 的位置 |
|---|---|---|---|
| 看板（单 tab） | **2** | 50% | `DashboardProvider.tsx:2694-2713` |
| 看板（>1 tab 且 URL 无 tab） | **3~4**（tab 归一化 replace 又触发 dateZoom effect） | 67~75% | + `DashboardProvider.tsx:2506-2512` |
| 看板内切 tab / edit↔view | 每次动作 **2** | 50% | `DashboardTabs/index.tsx:364-380`、`pages/Dashboard.tsx:857-885` |
| explore `/tables/:tableId` | 挂载 2，之后每改一次查询 +1 | 高 | `hooks/useExplorerRoute.ts:198-237` |
| 指标目录 `/metrics` | 2 + 每次筛选 +1 | ≥50% | `features/metricsCatalog/components/MetricsCatalogPanel.tsx:278-306` |
| 首页 / 空间 / 图表页 | 1 | 0 | — |

抽样前 50 条 `page_view` 有 17 条与另一条完全重复（34%），与"看板类占 PV 1/3~1/2 且恰好翻倍"量级自洽。

### 1.3 修法

**推荐**：幂等键从 `location.key` 改为**语义页标识**：

```ts
const pageEvent = toPageEvent(location.pathname);
const pageId = [pageEvent.page, pageEvent.route, pageEvent.project_id, pageEvent.dashboard_id,
                pageEvent.chart_id, pageEvent.space_id, pageEvent.settings_section, pageEvent.is_embed].join('|');
if (lastPageIdRef.current === pageId) return;
```

一次覆盖 replace / 仅 search 变化 / tab / mode / 子树重挂 / reload。不丢信息：page_view 的 props 本来就不含 tab/mode/search。`canSend` 守卫顺序不动（保"首屏等 user resolve"），两事件继续同包（保比值）。

**不推荐** `useNavigationType` 跳过 REPLACE：`/`→`/projects`（`Routes.tsx:547`）、legacy `/sqlRunner` 重定向、mobile minimal 重定向、tab 纠正都靠 REPLACE 落地，会**漏发真页面**。

**顺带**：三处无条件 replace 加"有变更才导航"（参照 `DashboardProvider.tsx:3106-3110`），减少 history churn。

**单测**：`providers/Tracking/umami/` 目前只有 pageKey/profile/transport 测试，缺 provider 渲染测试。建议 `MemoryRouter` + stub `fetch`，断言同 pathname 的 replace / 仅 search 变化 / `:mode` 变化各只 1 次 `send`，真正换页第 2 次，未 resolve user 不发。

## 2. `chart_view` 语义污染（后端）

### 2.1 根因链

```
DashboardChartTile.tsx:2215                  每个 tile 渲染
  └─ hooks/dashboard/useDashboardChartReadyQuery.ts:143   useSavedQuery({ id: chartUuid })   ← 无 enabled 守卫，所有 Tab 全量
       └─ GET /api/v1/saved/:uuid
            └─ routers/savedChartRouter.ts:11-30          SavedChartService.get()
                 └─ SavedChartService.ts:866              trackAccount('saved_chart.view')  ← 无条件
                      └─ analytics/umami/mapping.ts:38    → chart_view
```

tile **必须**先读图表配置（`chartConfig/pivotConfig/metricQuery`）才能建查询，所以"打开一个看板 = 打开 N 个图表页"。这与 `umami-analytics.md:222-228` 写的"看板内 tile ❌ 不埋"直接矛盾，`§4` 第 5 行"哪些图表被**单独打开**"的口径目前是错的。

### 2.2 其他误报源（全部复用同一入口）

| 场景 | client | 产生 |
|---|---|---|
| 图表复制 / 删除 / 重命名弹窗（`ChartDuplicateModal.tsx:37` 等） | web | 每条 +1 |
| 加入看板弹窗、设置校验器、数据应用挂载 | web | +1/图 |
| 内置 MCP v2 `get_saved_chart` / `run_saved_chart` / `run_dashboard_tiles`（`chartRunTools.ts:259,359`） | mcp | +1 或每 tile +1 |
| **独立包 v1 MCP**（`packages/lightdash-mcp/src/rest/endpoints.ts:101-109`） | **api** | +1/图 |
| 无头截图导出 `/minimal/...`（`UnfurlService`） | headless | +1/张 |
| 数据应用生成（`AppGenerateService.ts:5845,6156`） | api/unknown | +1/引用图 |

`dashboard_view` 同病：`RUN_DASHBOARD_TILES` 经 `chartRunTools.ts:470` → `DashboardService.getByIdOrSlug:1437` 也 track，MCP 批量遍历看板会灌入大量 `dashboard_view`（实测用户 50953ac8 在 18:07:00 ~ 18:08:23 每秒 1 条连刷 70+ 条）。

### 2.3 `client=api` 的来源

`resolveUmamiClient`（`requestContext.ts:35-62`）只认路径前缀 `/api/v1/mcp` 或 `Lightdash-Request-Method` 头。内部站 MCP 走的是**独立代理** `lightdash-internal-mcp`（Deployment，镜像 `lightdash-mcp:0.0.2`，`LIGHTDASH_SITE_URL=http://lightdash-internal:8080`），它用普通 REST 调后端且**不发**该头（`grep Lightdash-Request-Method packages/lightdash-mcp/src` 无命中）→ 落 `api`。不是 ALS 没进、也不是 rewrite。

### 2.4 修法

**短期（b′）**：`SavedChartService.get()` 默认**不 track**，只有图表独立页显式 opt-in：

| 文件 | 改动 |
|---|---|
| `SavedChartService.ts:850-889` | 加 `options.trackView`（默认 false）；`addChartViewEvent` 是否一起收紧需产品定（它写 UI"图表浏览数"，看板 tile 查询时也在 `ProjectService.ts:2509`、`AsyncQueryService.ts:2304,2561` 累加，是另一个计数器） |
| `routers/savedChartRouter.ts:11-30` | `trackView: WEB_APP && req.header('X-Lightdash-Chart-Page') === '1'` |
| `hooks/useSavedQuery.ts` | `getSavedQuery(id, { isChartPage })`，为真时传自定义头 |
| `pages/SavedExplorer.tsx:56` | `useSavedQuery({ id, isChartPage: true })` |
| `pages/MinimalSavedExplorer.tsx:85` | **加** `isChartPage: true`——移动端 / 窄窗口（`innerWidth<768`）深链看图会落到这里，是真实人流量 |
| `routers/savedChartRouter.ts` | `trackView = header === '1' && client === 'web'`：头 + ALS client 双重校验，同一 minimal 页的无头截图（`client=headless`）不计 |
| 其余所有调用点、MCP、后台 | 零改动（默认不 track） |

**靠 Referer 排除看板不可行**：同源 fetch 默认 `strict-origin-when-cross-origin`，Referer 只有 origin 没有 path。

`dashboard.view` 同样加来源判定：`DashboardService.getByIdOrSlug()` 默认 `trackView=true`，以下非人流量调用点传 `{ trackView: false }`——MCP 三工具（`chartRunTools` / `dashboardTools` / `contentListTools`）、MCP 预检（`requiredDashboardContext.ts:556`）、数据应用生成（`AppGenerateService.ts:5676`）、定时推送（`SchedulerTask.ts:3141`，原本 `client=unknown` 不可筛）、创建流程回读（`DashboardService.ts:3134`）。

**中期（c2）**：`DashboardModel.getByIdOrSlug` 已 join 最新 chart 版本，给 tile payload 补 `chartConfig` 子集，前端删掉 tile 的 `useSavedQuery`——每次看板少 N 次 HTTP，顺带消灭颜色同步的额外预取（`useDashboardColorSyncMap.ts:100-103`）。

**注意**：`saved_chart.view` / `dashboard.view` 也进 Rudder，修后下游报表量会突降，需通知消费方。

**已知边界**：`useSavedQuery` 的 `isChartPage` 不进 queryKey，且 React Query `staleTime=30s` 与看板 tile 共用缓存——从看板 30 秒内点进图表页命中缓存不发请求，`chart_view` +0。接受（宁可少计），需要绝对数时用 `page_view` 的 `chart` 页对账。

**验收**：打开含 ≥3 tile 的看板（含多 tab）→ `chart_view = 0`、`dashboard_view = 1`，`query_executed` 仍按 tile 数产生；打开 `/saved/:uuid` → `chart_view` 恰好 +1 且带 `chart_name/chart_kind`；MCP 三工具、无头导出、弹窗 → `chart_view = 0`。

## 3. 后端事件缺 `user_email / user_name / org_name`

### 3.1 缺失分布（2 天数据）

| 事件 | 缺 user_email | 说明 |
|---|---|---|
| `user_logged_in` | **10/10（100%）** | 登录时缓存必冷；`identify()` 只发 profile_set 不预热 |
| `dashboard_view` (web) | 11/20（55%） | 看板通常是会话首条 → 冷 |
| `query_executed` (exploreView) | 12/18（67%） | 同上 |
| `chart_view` | 28/97（29%） | |
| `query_executed` (dashboardView) | 1/73 | tile 在 `dashboard_view` 之后几百 ms 才查 → 已预热 |
| `page_view` | 29/648 | 全是匿名会话（设计使然） |

每个用户的后端事件序列**都以 `.`（缺）开头**——冷启动签名。

### 3.2 根因

| # | 事实 | 证据 |
|---|---|---|
| **接线遗漏（最便宜修法）** | App 级中间件已把 `req.user.email`、`firstName+lastName` 写进 `umamiStore.userEmail / userName`，但 `LightdashAnalytics.track()` 构造 `UmamiMappingContext` 只透传 `client/path/userUuid`，`withUserProfile()` 不 import `getUmamiRequestContext`，只查 LRU | `App.ts:741-753`；`LightdashAnalytics.ts:1669-1697`；`UmamiAnalytics.ts:329-362` |
| 冷启动 fire-and-forget | `get()` 同步返回 null 并后台 load；下一条才命中。TTL 10 分钟、MAX 1000、每进程一份 | `userProfileCache.ts:18-19, 44-56` |
| `identify()` 不预热 | 只调 `umami.profile()` 发 profile_set | `LightdashAnalytics.ts:1639-1663` |
| `org_name` 根本没进 ALS | `SessionUser.organizationName` 现成但没写 | `common/src/types/user.ts:25` |
| **PAT 请求 ALS 无身份** | `allowApiKeyAuthentication` 是路由级中间件（在 `apiV1Router` 内，`App.ts:770`），而 ALS 回填在 `App.ts:746`——**鉴权之前**执行，此时 `req.user` 还是 undefined。MCP 代理 / CLI / 脚本的事件只能靠缓存或 payload | `controllers/authentication/middlewares.ts:100-142`；`routers/dashboardRouter.ts:12` |
| 同秒 hit/miss 单进程不可能 | 一个 `UmamiAnalytics` 持唯一 `UserProfileCache`；采样/去重只丢整条；`maybePushProfile` 二次 `get()` 无副作用 | `UmamiAnalytics.ts:63-64, 84-113`；`userProfileCache.ts:61-64` |

### 3.3 "33 秒内 hit → miss" 需要第二个进程

用户 50953ac8：16:49:24 `dashboard_view` 缺 → 同秒 `query_executed` 有 → **16:49:57 `dashboard_view` 又缺** → 18:06:53 起全有。TTL 未过期，单进程无法解释。候选：

- **滚动更新重叠**：replicas=1 但 `maxSurge 50%`、Service 是 **headless**（DNS 返回多个 Pod IP）、**无任何探针**（新 Pod 一启动就算 ready）→ 同一 session 的请求在新旧 Pod 间来回，新 Pod 缓存冷。
- **进程重启**清空缓存。
- ⚠️ **数据源待确认**：k8s-config `pre` 分支的 `lightdash-internal` 镜像是 `lightdash:2.7.3`（**不含任何 Umami 代码**，Umami 首次出现于 `65e99ed0c` / `v2.8.1-test.2`），且 internal 侧**没有任何 `UMAMI_COLLECT_*`** 配置（SopsSecret 只有 5 个键，无 UMAMI）。数据里的 `app_version=2.8.4` 说明实际跑的是更新的镜像——集群状态与仓库检出不一致，需 `kubectl -n <ns> get pods -o wide` + `rollout history` 核对，并与 16:49 时间窗对账。

### 3.4 修法（按投入产出）

| 优先 | 改动 | 覆盖 | 文件 |
|---|---|---|---|
| **1** | `UmamiMappingContext` 加 `userEmail/userName/orgName`，`track()` 从 ALS 透传；ALS 回填补 `orgName = req.user.organizationName`；`withUserProfile` 优先级 **ALS > LRU > 不写**，命中 ALS 且 `org_id` 已知时 `cache.set()` 预热 | cookie 会话的全部 web 事件（缺失主体） | `UmamiAnalytics.ts`、`LightdashAnalytics.ts`、`App.ts`、`mapping.ts` |
| **2** | 登录时预热：`UserService.identifyUser()`（有完整 `LightdashUser` 含 org）调 `userProfileCache.set()`。注意别吃掉 profile_set 的 `distinct_id\|UTC 月` 去重键 | `user_logged_in` 100% + 登录后首条 | `UserService.ts:181-196`、`userProfileCache.ts`（新增 `set()`） |
| **3** | TTL 10min → 60min，MAX 1000 → 5000 | 冷 miss 降约 6 倍 | `userProfileCache.ts:18-19` |
| **4** | PAT 的 ALS 回填挪到鉴权后（或在 `/api/v1` 路由上 `allowApiKeyAuthentication` 之后再回填一次） | MCP 代理 / CLI / 脚本的事件 | `App.ts`、鉴权链路（需回归 embed/JWT） |
| **5** | `user_logged_in` payload 直接带 email/name（白名单加 `userEmail/userName`） | 只补 1 种事件，优先级低于 2 | `mapping.ts`、`UserService.ts:652,1152` |

**不做**：
- **Redis / DB 共享缓存**——miss 的本质是 fire-and-forget，共享存储仍是异步 roundtrip，要么 await（破坏 `track()` 同步非阻塞契约，给每条事件加网络 IO），要么照样首条缺；且 `getUserDetailsByUuid` 本身就是查库。修 1+2+3 后再评估，大概率用不上。
- `track()` 变 async 等 30-50ms——160+ 调用点、阻塞业务主链路。
- 调用点散落带 email——被 1 覆盖。

## 4. 匿名会话（`bc30801d…` 类）

登录前 `distinct_id = anon:<installId>`，`compact()` 把 null 的 `user_*/org_*` 全部去掉——**属性不存在是设计使然**。副作用（设计文档 §3 已写）：同一人当天多算 1 UV、多 1 条会话。

要合并需要把 Umami `/api/send` 返回的 session cache 透传回适配层（`collect.*` 侧改动），收益是 UV 不虚高。统计时用 `--exclude-anon` 或 `is_authenticated=true` 过滤即可，**P2**。

## 5. 其他观察

| 项 | 说明 |
|---|---|
| 根路径 `/` 落 `page=other`、`$title=其他` | 登录后首屏先 `/` 再重定向；`pageKey.ts` 对 `/` 无专属码值。可在 `pageTitle.ts` / `dims.json` 加 `root: 首页` 或直接不发 |
| `project_name` 100% 缺 | 前端路由只有 uuid，后端事件也未带；报表只能用 `project_id`（§8 已记） |
| `org_id` 有但 `user_email` 无 | `org_id` 来自 payload `organizationId`，`user_email` 只来自缓存——这是"缓存 miss"的签名，可与 `distinct_id='server'`（PAT 无 ALS 身份且 payload 无 userId）区分 |
| 时间戳秒级 | Umami `created_at` 无毫秒，"同秒"≠"同请求"；判断重复要靠 props 哈希而非时间 |
| `lightdash-internal-mcp` 代理不发 `Lightdash-Request-Method` | 修法在另一个仓库：代理侧加头（如自定义 `mcp` 值并扩展 `isRequestMethod`），或至少让 `client` 能区分 `mcp` 与 `api` |

## 6. 实施顺序建议

1. **P0-a** 前端 `page_view` 幂等键改语义页标识 + 三处 replace 加判断 + provider 单测（§1.3）
2. **P0-b** 后端 `chart_view` / `dashboard_view` 显式 opt-in（§2.4）；同步改 `umami-analytics.md` §4 / §4.5 / §7.1 的口径描述
3. **P1** ALS 兜底 + 登录预热 + TTL 拉长（§3.4 的 1/2/3，可一个 PR）
4. **核对** 集群实际镜像 / 环境变量 / 重启记录，决定是否需要 PAT 回填（§3.4 的 4）和 Redis
5. **P2** 匿名会话合并、`/` 码值、MCP 代理加头

每步上线后用 `umamiq audit` 复检：`$AppViewScreen / page_view ∈ [0.98, 1.02]`、同 props 重复组 = 0、`user_logged_in` 含 email ≥ 95%、`chart_view / page_view(chart) ≈ 1`。

## 7. 实施记录

已全部落地在 `fix/bugs`（4 个提交），独立审查（`reviewer`）后补修 4 处：

| 审查发现 | 处置 |
|---|---|
| `useExplorerRoute` 把 `location` 放进 deps，会抹掉 merge query 的 `?merge=` | **已修**：location 改走 render 期 ref，不进 deps；保留"只抑制连续相同目标"的 ref 守卫 |
| ALS 分支在 `org_id` 未知时也 `cache.set()`，会让首条 `profile_set` 缺 `org_id` 并被月去重锁死 | **已修**：`resolvedOrgId` 为 null 时跳过预热，交给后台 `load()` |
| 移动端 / 窄窗口深链看图走 `MinimalSavedExplorer`，未计 | **已修**：加 `isChartPage` + 后端 `client === 'web'` 双重校验排除无头截图 |
| `SchedulerTask` 定时推送、MCP 预检、数据应用生成、创建回读仍计 `dashboard.view` | **已修**：四处传 `{ trackView: false }` |

验证：后端 9 suites / 90 用例、前端 `umami/` 4 files / 83 用例全绿；26+ 改动文件定向 lint 0 error；前后端 typecheck 0 error。
未做：`useExplorerRoute` 守卫的单测（hook 依赖 redux store，成本高）；`addChartViewEvent`（UI 浏览数）口径另行产品决定；PAT 请求 ALS 回填顺序；匿名会话合并。

三路并行只读调研（herd run `2026-12-01_umami-event-audit`，报告在 `~/.pi/agent/herd/runs/`）：
`pv-duplicate.md`（前端重复根因）、`chart-view-source.md`（调用链与方案）、`profile-cache-miss.md`（缓存 / 进程拓扑 / PAT 鉴权顺序）、`review-scoped.md`（定向审查）。
