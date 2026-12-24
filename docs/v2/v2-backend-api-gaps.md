# 上游 2.57.0 后端 API 缺口盘点（Controllers 层）

> **状态：已定档**（2026-12-23 盘点 → 产品签核）
>
> 本文是"上游有、fork 没有"的后端 API/Controller 盘点。**§4.1 是权威结论**：
> 18 项里：1 项已实施、3 项值得补（合并为 2 个交付）、1 项暂缓、12 项本仓不处理、1 项保持现状。
> §2 的「价值/成本」是初判依据，§3 是逐项证据，**冲突时以 §4.1 为准**。

---

## 1. 背景与基线表

| 字段 | 值 | 说明 |
|------|-----|------|
| 对齐水位（窗口终点） | 上游 Lightdash **2.57.0** | tag `2.57.0` → commit `62ce87b9f0f4e296ccdb8f318a06e9f7ce937f5e`（`chore(release): 2.57.0`） |
| 迁移窗口起点 | 上游 **0.2513.0** | commit `cd92a8be36bcb7c3d15580906a720efa92ea3dbd`（`chore(release): 0.2513.0`） |
| 上游对照 commit | `62ce87b9`（仓库 `/home/yzqzy/projects/lightdash`） | 本文所有上游路径均以 `git show 2.57.0:<path>` 读取；上游工作区 HEAD 是 3.554.0，**未采用** |
| 本仓产品版本 | **2.8.14**（根 `package.json`） | 与上游版本号体系不同（见 `docs/v2/README.md`） |
| 本仓工作分支 | `feat/cli-as-code-p0`（HEAD `2f1ff59`） | 盘点期间未切分支、未改任何代码 |
| 本仓后端目录 | `packages/backend/src/controllers/`（41 个文件） | 上游同名目录在 2.57.0 有约 59 个文件 |
| 盘点范围 | 18 个上游 controller 文件 | 全部位于上游开源目录 `packages/backend/src/controllers/`，**无一位于** `packages/backend/src/ee/controllers/` |
| EE 判定方法 | 目录归属 + 文件内 `FeatureFlags` / `CommercialFeature` / `isFeatureEnabled` grep | 18 个文件内均**无**任何 feature flag 引用 → 控制器层全部 OSS；个别能力在 service 层依赖外部 SaaS（Postmark / Linear）或 EE 语义（Direct Access） |

### 1.1 盘点方法

1. `git show 2.57.0:packages/backend/src/controllers/<file>` 读取上游实现，提取 `@Route` 前缀、路由方法、`@OperationId`、license/EE 标记。
2. 在 fork 全仓（`packages/backend/src`、`packages/common/src`、`packages/frontend/src`）按关键词与 HTTP 路径做等价实现搜索，区分"完全缺失 / 已有等价实现 / 部分实现"。
3. 对 fork 的"部分实现"逐条列出缺什么。

> 关键结论前置：**本次 18 项中，有 1 项已被 fork 等价实现（invite links）、1 项大部分等价（git files）、3 项部分实现（organization design / pull requests / scheduler destinations），其余为真缺失。**

---

## 2. 分级汇总表

> ⚠️ 本表「结论」列是**初判**（按上游价值 + 通用 BI 场景）。**最终结论见 §4.1 定档表**——
> 有 11 项在定档时被判为「本仓不处理」，以 §4.1 为准。

| # | 模块 | 上游缺口 | fork 现状 | 价值 | 成本 | 结论 |
|---|------|---------|-----------|------|------|------|
| 1 | Favorites | `favoritesController.ts`（收藏） | **前端已就绪，后端缺失** | 高 | 中（1 迁移 + model + service + controller） | **建议补齐（P0）** |
| 2 | Organization Settings | `organizationSettingsController.ts`（组织级设置） | 完全缺失（只有 org 基础信息） | 中高 | 中高（新表 + service + 鉴权回落 + 前端面板） | **建议补齐（P1）** |
| 3 | Warehouse Connect | `warehouseConnectController.ts`（CLI 凭据投递） | 完全缺失 | 中高（配合本仓 CLI 主线） | 中（新表 + service + CLI 联动） | **建议补齐（P1）** |
| 4 | Git Files | `gitFilesController.ts`（仓库文件浏览/改写） | 部分实现 | 中 | 中高 | **建议补齐（P1，与 #11 合并做）** |
| 5 | Pull Requests | `pullRequestsController.ts`（write-back PR 列表） | 部分实现（只有创建） | 中 | 中 | **建议补齐（P1，与 #4 合并做）** |
| 6 | Compile Logs | `projectCompileLogController.ts`（dbt 编译日志） | 完全缺失 | 中 | 中（新表 + model + service） | **建议补齐（P1）** |
| 7 | Dbt Sources | `projectDbtSourcesController.ts`（多 dbt 源） | 完全缺失 | 低中 | 高（3 迁移 + dbt 连接模型改造） | 建议暂缓 |
| 8 | GeoJson Proxy | `geoJsonProxyController.ts` | 完全缺失（`secureFetch` 工具已在 fork） | 低中 | 低（后端），但前端无 geojson 能力 | 建议暂缓（等前端地图需求） |
| 9 | Funnel | `funnelController.ts`（事件漏斗查询） | 完全缺失 | 低中 | 中高（含 common 类型 + 前端） | 建议暂缓 |
| 10 | Impersonation | `impersonationController.ts`（管理员模拟用户） | 完全缺失 | 低中 | 中（session 扩展 + 审计 + 权限） | 建议暂缓 |
| 11 | Organization Design | `organizationDesignController.ts`（组织设计包） | **表/类型已存在，model+service 是 stub，无 controller** | 中 | 高（实现 stub + CRUD + 打包） | 建议暂缓（绑定 Data Apps/EE） |
| 12 | Email Whitelabel | `emailWhitelabelController.ts`（邮件品牌/域名白名单） | 完全缺失 | 低 | 中高（新表 + Postmark 域名验证） | 建议暂缓（国内用自有 SMTP） |
| 13 | File（持久化下载） | `fileController.ts`（S3 流式下载） | 部分（本地 `/tmp` CSV 下载） | 低中 | 中高（S3 + 前端下载链路改造） | 建议暂缓 |
| 14 | Scheduler Constants | `schedulerConstants.ts`（destinations 白名单） | 参数无校验（更宽松） | 低 | 极低 | 建议暂缓（可选一行校验） |
| 15 | Prompt | `promptController.ts`（onboarding 提示词） | 完全缺失 | 低 | 低 | **明确不做**（内容仅 1 个 md） |
| 16 | Linear | `linearController.ts`（Linear 集成） | 完全缺失 | 低 | 高（外部 SaaS + OAuth + 表） | **明确不做**（国内基本不用 Linear） |
| 17 | User Avatar | `userAvatarController.ts`（用户头像） | 完全缺失 | 低 | 中（新表 + 图片处理依赖） | **明确不做** |
| 18 | Invite Links | `inviteLinksController.ts` | **已有等价实现**（router 版） | — | 低 | **暂缓**（仅差无密码 activate 端点） |

---

## 3. 逐项详述

### 3.1 favoritesController —— 建议补齐（P0）

**上游实现**
- 路径：`packages/backend/src/controllers/favoritesController.ts`（tag 2.57.0）
- 路由（`@Route('/api/v1/projects/{projectUuid}/favorites')`）：
  - `GET /api/v1/projects/{projectUuid}/favorites`（`getFavorites`）
  - `PATCH /api/v1/projects/{projectUuid}/favorites`（`toggleFavorite`，body `ToggleFavoriteRequest{contentType,contentUuid}`）
- 鉴权：`allowApiKeyAuthentication, isAuthenticated`
- EE：否（OSS controller）。上游 service `packages/backend/src/services/FavoritesService/FavoritesService.ts` 支持 `ContentType.SPACE / CHART / DASHBOARD / DATA_APP`，并依赖 `UserFavoritesModel` + EE 的 `DirectAccessService`。
- 新增表：上游迁移 `packages/backend/src/database/migrations/20260217150000_add_user_favorites_table.ts`（`user_favorites`，唯一键 `user_uuid+content_type+content_uuid`）。

**fork 现状**：**完全缺失（后端）**。证据：
- `packages/backend/src/controllers/` 下无 favorites 文件；全仓 `grep -rni "favorite" packages/backend/src` 命中 0 个文件。
- 但 **fork 前端已经实现并调用该 API**：
  - `packages/frontend/src/hooks/favorites/useFavorites.ts:7` → `GET /projects/${projectUuid}/favorites`
  - `packages/frontend/src/hooks/favorites/useFavoriteMutation.ts:11` → `PATCH /projects/${projectUuid}/favorites`
  - 消费点：`packages/frontend/src/features/apps/components/AppHeader.tsx:53`、`packages/frontend/src/features/apps/components/FavoritePersonalDataAppModal.tsx:39`、`packages/frontend/src/pages/SavedApps.tsx:61`（`FavoritesProvider`）
- 类型已在 common：`packages/common/src/types/favorites.ts`（`ToggleFavoriteRequest` / `ApiFavoriteItems` / `ApiToggleFavorite`）。

**价值**：高。这是**已经存在的功能断点**——Data Apps 页的"收藏"按钮必然报 404，补后端即可点亮既有 UI。

**成本**：中。1 个迁移（`user_favorites`）+ `UserFavoritesModel` + `FavoritesService` + controller + `pnpm generate-api`。注意：上游 `FavoritesService` 依赖 EE `DirectAccessService`，fork 按既定策略"EE 解绑不做"（见 `docs/v2/v2-changelog-high-value-backlog.md` §1.1），实现时以 fork 现有 `SpacePermissionService` + 资源直读权限判定替代，不引入 Direct Access。前端 0 改动。

**结论**：**建议补齐（P0）**——唯一"前端已上线、后端空白"的缺口，收益/成本比最高。

---

### 3.2 organizationSettingsController —— 建议补齐（P1）

**上游实现**
- 路径：`packages/backend/src/controllers/organizationSettingsController.ts`
- 路由（`@Route('/api/v1/org/settings')`）：`GET`（`GetOrganizationSettings`）、`PATCH`（`UpdateOrganizationSettings`）
- EE：controller 层 OSS。设置项定义在 `packages/common/src/types/organizationSettings.ts`：`oidcLinkingEnabled`、`oidcToEmailLinkingEnabled`、`supportImpersonationEnabled`、`semanticLayerPgwireEnabled`、`scheduledDeliveryExpirationSeconds(+Email/Slack/MsTeams/GoogleChat)`、`queryLimit`、`csvCellsLimit`、`corsAllowedDomains`。
- 新增表：上游迁移 `20260526133422_create_organization_settings_table.ts`（`organization_settings`，与 organizations 1:1，列可空=继承 env），后续 `20260528103533_add_support_impersonation_to_organization_settings.ts`、`20260601072726_add_exporting_settings_to_organization_settings.ts`。

**fork 现状**：**完全缺失**。证据：
- fork 无 `/api/v1/org/settings` 路由；`packages/backend/src/controllers/organizationController.ts` 只有 `@Route('/api/v1/org')`（:56）的 `GET`（:65）/ `PUT`（:86）/ `PATCH`（:119）组织基础信息，无 settings 概念。
- fork 无 `organization_settings` 表、无 `OrganizationSettingsModel`（上游有 `packages/backend/src/models/OrganizationSettingsModel.ts`）。
- fork 的 `packages/backend/src/ee/database/migrations/20251009132725_add_ai_organization_settings.ts` 是 **AI 组织设置**（另一回事，见 `packages/backend/src/ee/services/AiOrganizationSettingsService.ts`）。

**价值**：中高。自托管多租户最实用的三个旋钮都在这里：按组织的**查询行数上限**、**CSV/Excel 导出单元格上限**、**CORS 域名白名单**，以及 OIDC 账号自动关联开关（企业 SSO 场景必需）。

**成本**：中高。新表 + `OrganizationSettingsService` + model + controller + **鉴权层回落逻辑**（`null` 继承 env，env 解析要改）+ 前端组织设置页（可只做后端）。逐字段接入 env 的回落会触及 `packages/backend/src/config/parseConfig.ts` 与鉴权中间件，改动面比"加个表"大。

**结论**：**建议补齐（P1）**，建议**分期**：先落 `queryLimit` / `csvCellsLimit` / `corsAllowedDomains` 三项（业务最痛），`oidcLinking*` 与调度投递过期时间放第二期。

---

### 3.3 warehouseConnectController —— 建议补齐（P1，与 CLI 主线绑定）

**上游实现**
- 路径：`packages/backend/src/controllers/warehouseConnectController.ts`
- 路由（`@Route('/api/v1/warehouse-connect')`）：
  - `POST /code`（`CreateWarehouseConnectCode`，需登录）— 铸造短时效一次性连接码
  - `POST /deposit`（`DepositWarehouseConnection`，**故意不鉴权**，连接码即 bearer 凭据，由 CLI 调用）
  - `POST /claim`（`ClaimWarehouseConnectCode`，需登录）— 取回 CLI 投递的仓库凭据
- EE：controller 层 OSS；service `packages/backend/src/services/WarehouseConnectService/WarehouseConnectService.ts` 负责过期清理（定时任务）。
- 新增表：上游有对应迁移（连接码持久化，含过期删除）。

**fork 现状**：**完全缺失**。证据：
- `grep -rn "WarehouseConnect" packages/backend/src` 只命中 `warehouseConnection`（仓库连接配置字段，如 `packages/backend/src/services/ProjectService/ProjectService.ts:840-945`），**没有** connect-code 机制。
- fork 无 `WarehouseConnectService`、无相关表。

**价值**：中高。**与本仓当前主线 `feat/cli-as-code-p0` 直接相关**：CLI 需要一条"用户在网页点确认 → CLI 拿到仓库连接信息"的免密通道，避免把凭据写进命令行/配置文件。对自托管交付（客户现场配置）尤其有用。

**成本**：中。新表 + `WarehouseConnectService` + controller（3 个端点）+"连接码过期清理"定时任务（fork 有 node-cron 基础设施）。前端只需一个"生成连接码"按钮（可选）。CLI 侧需配套改动（跨仓协同）。

**结论**：**建议补齐（P1）**，与 CLI 主线一起排。

---

### 3.4 gitFilesController —— 建议补齐（P1，需裁剪）

**上游实现**
- 路径：`packages/backend/src/controllers/gitFilesController.ts`
- 路由（`@Route('/api/v1/projects/{projectUuid}/git')`）：
  - `GET /branches`（`listGitBranches`）
  - `GET /branches/{branch}/files`（`getGitFileOrDirectory`）
  - `PUT /branches/{branch}/files`（`saveGitFile`）
  - `DELETE /branches/{branch}/files`（`deleteGitFile`）
  - `POST /branches`（`createGitBranch`）
  - `POST /branches/{branch}/pull-request`（`createGitPullRequest`）
- EE：OSS controller；底层 GitHub/GitLab 客户端在 OSS。
- 上游 service 方法：`listBranchesForProject` / `getFileOrDirectory` / `saveFile` / `deleteFileFromRepo` / `createBranchFromSource` / `createPullRequestFromBranch`。

**fork 现状**：**部分实现**。证据：
- fork 有 `packages/backend/src/controllers/gitIntegrationController.ts`，`@Route('/api/v1/projects/{projectUuid}/git-integration')`（:29）：
  - `POST /pull-requests/custom-metrics`（:44）、`POST /pull-requests/custom-dimensions`（:78）— **write-back 创建 PR 已有**
  - `GET /branches`（:108，`listBranches`）— **分支列表已有**
- fork `packages/backend/src/services/GitIntegrationService/GitIntegrationService.ts` 已有：`getBranches`（:880）、`static createBranch`（:126）、`updateFile`（:283）、`createPullRequest`（:529）、`getPullRequestDetails`（:165）、`createPullRequestFromSql`（:768）。
- **缺**：仓库文件浏览（读目录/读文件）、删除文件、以指定源分支建分支并提 PR 的完整语义。

**价值**：中。是 "Content-as-Code / Git write-back"（backlog P1 项，见 `docs/v2/v2-changelog-high-value-backlog.md` §4）后端侧的一半。

**成本**：中高。建议**裁剪**：先做 `GET /branches`（已有，直接暴露）+ `PUT /branches/{branch}/files` + `POST /branches/{branch}/pull-request`（write-back 闭环），文件浏览/删除留后。

**结论**：**建议补齐（P1，裁剪版）**，与 3.5 合并为一个"Git write-back 收口"批次。

---

### 3.5 pullRequestsController —— 建议补齐（P1，与 3.4 合并）

**上游实现**
- 路径：`packages/backend/src/controllers/pullRequestsController.ts`
- 路由：`GET /api/v1/projects/{projectUuid}/pull-requests`（`listPullRequests`，支持 `page`/`pageSize`）
- EE：OSS controller；service 读上游新增表 `pull_requests`（上游迁移 `20260531213013_add_pull_requests_table.ts`，后续 `20260612160001_add_summary_to_pull_requests.ts`；EE 侧还有 `20260531220000_add_pull_request_uuid_to_ai_writeback_thread.ts` 等）。
- EE 迁移提示：上游把 PR 记录与 **EE AI write-back thread** 关联，fork 无 AI write-back，此部分不需要。

**fork 现状**：**部分实现**。
- fork 能**创建** PR：`packages/backend/src/controllers/gitIntegrationController.ts:44,78`；但**没有列表 API**。
- fork 无 `pull_requests` 表（`grep -rn "pull_request" packages/backend/src/database/migrations/*.ts` 无命中）。

**价值**：中。write-back 的可审计列表（谁在什么时候改了哪些指标），对"多环境发布"交付模式有实际价值。

**成本**：中。新表（可裁剪字段）+ model + service + 1 个 GET controller；写入侧在 `GitIntegrationService.createPullRequest` 处补落库。

**结论**：**建议补齐（P1，与 3.4 合并）**。

---

### 3.6 projectCompileLogController —— 建议补齐（P1）

**上游实现**
- 路径：`packages/backend/src/controllers/projectCompileLogController.ts`
- 路由（`@Route('/api/v1/projects/{projectUuid}/compile-logs')`）：
  - `GET /`（`getProjectCompileLogs`）— 支持 `pageSize/page/sortBy/sortDirection/triggeredByUserUuids/source`；`source` 取值 `cli_deploy | refresh_dbt | create_project | project_connection_form`
  - `GET /job/{jobUuid}`（`getProjectCompileLogByJob`）
- EE：OSS controller；表名 `project_compile_log`（上游 `packages/backend/src/database/entities/projectCompileLog.ts:8`），model `packages/backend/src/models/ProjectCompileLogModel.ts`、service `packages/backend/src/services/ProjectCompileLogService/`。

**fork 现状**：**完全缺失**。
- fork 无 `project_compile_log` 表（`grep -rn "compile_log" packages/backend/src/database/migrations/*.ts` 无命中）。
- fork 虽有 `packages/backend/src/controllers/projectOperationLogController.ts`（`@Route('/api/v1/projects/{projectUuid}/operation-logs')`，表 `project_operation_logs`，迁移 `20260915100000_create_project_operation_logs_table.ts`），但那是**内容操作审计**，不是 dbt 编译日志，不能替代。

**价值**：中。dbt 编译失败是自托管客户最高频的求助原因之一；有结构化编译日志（触发人、来源）后，运维排查从"翻日志文件"变成"查接口"。

**成本**：中。新表 + model + service + controller；写入侧要在 fork 的项目编译入口（`refresh_dbt` / 建项目 / 连接表单 / CLI 部署）补埋点。

**结论**：**建议补齐（P1）**，可与运维排障工具一起做。

---

### 3.7 projectDbtSourcesController —— 建议暂缓

**上游实现**
- 路径：`packages/backend/src/controllers/projectDbtSourcesController.ts`
- 路由（`@Route('/api/v1/projects/{projectUuid}/dbt-sources')`）：`GET /`、`POST /`、`GET /{uuid}`、`PATCH /{uuid}`、`DELETE /{uuid}`
- EE：OSS controller；service `packages/backend/src/services/ProjectDbtSourcesService.ts` 注释写明用途："管理项目连接的**附加** dbt 源（PROD-7484），主源由项目自身 `dbt_connection` 决定，只读列出、不可增删"。
- 新增表：上游 3 个迁移：`20260630140000_add_project_dbt_sources.ts`、`20260816190000_add_primary_dbt_source_identity_to_projects.ts`、`20260824120000_add_dbt_source_warehouse_location.ts`。

**fork 现状**：**完全缺失**（fork 的 dbt 连接模型是单源 `dbt_connection`）。

**价值**：低中。只有在客户确实存在"一个 Lightdash 项目挂多套 dbt 项目"的场景才有价值，本仓暂无此类需求反馈。

**成本**：**高**。3 个迁移 + 主源身份改造 + `projects` 表字段变更 + 仓库连接复用逻辑 + 前端项目设置页。

**结论**：**建议暂缓**，等出现多 dbt 源的真实需求再立项。

---

### 3.8 geoJsonProxyController —— 建议暂缓

**上游实现**
- 路径：`packages/backend/src/controllers/geoJsonProxyController.ts`
- 路由：`GET /api/v1/geojson-proxy?url=...`（`getGeoJson`）
- EE：OSS controller；内部用 `packages/backend/src/utils/secureFetch/secureFetch.ts`（HTTPS 强制、SSRF 防护、10MB 上限、30s 超时）。

**fork 现状**：**完全缺失**，但**基础设施已在**：
- fork 已有 `packages/backend/src/utils/secureFetch/secureFetch.ts`，且已被 EE 代码使用（`packages/backend/src/ee/services/AppGenerateService/dependencyGuards.ts:20,119`）。
- fork **前端完全没有 geojson 能力**（`grep -rni "geojson" packages/frontend/src` 无命中）。

**价值**：低中。代理本身能绕过 CORS 拉外部 geojson，但 fork 前端没有对应可视化，后端接口单独上线没有用户价值。国内自托管场景（行政区划 geojson 需自建服务）确实常见，但应随前端地图能力一起排。

**成本**：后端极低（一个 controller + 复用 secureFetch）；**前端成本高**（地图图层 + 数据源配置 UI）。

**结论**：**建议暂缓**，等前端提出"自定义地图 geojson"需求时一起做（后端可先行，成本近乎为零）。

---

### 3.9 funnelController —— 建议暂缓

**上游实现**
- 路径：`packages/backend/src/controllers/funnelController.ts`
- 路由（`@Route('/api/v1/projects/{projectUuid}/funnel')`）：
  - `GET /event-names`（`GetFunnelEventNames`，参数 `exploreName`/`eventDimensionId`/`timestampFieldId`，扫描最近 30 天取去重事件名）
  - `POST /query`（`RunFunnelQuery`，body `FunnelQueryRequest`）
- EE：OSS controller；service `packages/backend/src/services/FunnelService/FunnelService.ts`（在数仓上跑漏斗 SQL，`warehouseSqlBuilderFromType`）。
- 注意：fork 的 "funnel" 是**另一种东西**——`packages/backend/src/database/migrations/20240619090032_add-funnel-chart-type.ts` + `packages/frontend/src/components/LightdashVisualization/VisualizationConfigFunnel.tsx`，属于已有图表类型；上游这个是**事件级转化漏斗分析**，两者不冲突也不等价。

**fork 现状**：**完全缺失**。`packages/common/src` 无 `FunnelQueryRequest` / `ApiFunnelQueryResponse`（grep 无命中）。

**价值**：低中。属于埋点/行为分析能力，与"经营 BI"主线不重合。

**成本**：中高。common 类型 + service（数仓 SQL 生成、转化窗口单位换算）+ controller + 前端漏斗配置 UI。

**结论**：**建议暂缓**。

---

### 3.10 impersonationController —— 建议暂缓

**上游实现**
- 路径：`packages/backend/src/controllers/impersonationController.ts`
- 路由（`@Route('/api/v1/impersonation')`）：`POST /start`（`StartImpersonation`）、`POST /stop`（`StopImpersonation`）
- EE：controller 层 OSS，但语义是**支持团队代客操作**，且受组织级开关 `supportImpersonationEnabled` 约束（见 3.2 的 org settings）。实现落在 `packages/backend/src/services/UserService.ts`（上游 `startImpersonation` 约 :4181），写 session `req.session.impersonation` 并做 `emitAuthAuditEvent` 审计。

**fork 现状**：**完全缺失**。fork 的 `impersonat` 命中只有 EE 支持上报（`packages/backend/src/ee/services/SupportService/SupportService.ts`、`packages/backend/src/ee/controllers/supportController.ts` 的 `POST /api/v1/support/share`），**不是**模拟登录。

**价值**：低中。对自托管交付方（我方实施人员）排查"用户看不到某个看板"很有用；但属于**运维便利**，非客户功能。

**成本**：中。session 结构扩展 + 权限判定（仅管理员/支持角色）+ 审计日志 + 前端"以谁的身份查看"提示条 + 需先有 3.2 的 org 开关（否则权限模型没有落点）。

**结论**：**建议暂缓**（若要留后门排障能力，可只做内部只读"以用户身份查看"并强制审计，不入正式 API）。

---

### 3.11 organizationDesignController —— 建议暂缓（依赖 Data Apps / EE 收口）

**上游实现**
- 路径：`packages/backend/src/controllers/organizationDesignController.ts`
- 路由（`@Route('/api/v1/org/designs')`）：`GET /`、`GET /{designUuidOrSlug}`、`GET /{designUuidOrSlug}/package`（下载包）、`POST /`（创建）、`PUT /package`（导入包）、`PATCH /{designUuidOrSlug}`、`DELETE /{designUuidOrSlug}`、`DELETE /default`、`POST /{designUuidOrSlug}/default`（设默认）、`POST /{designUuidOrSlug}/files`（上传文件）
- EE：controller 在 OSS 目录，但设计包服务于 **Data Apps / AI 生成 App** 场景，与 EE 生态强绑定。

**fork 现状**：**部分实现（且是 stub）**——这是本次盘点中最需要说明清楚的一项：
- **表已存在**：fork 迁移 `packages/backend/src/database/migrations/20260519130129_create_organization_designs.ts`（`organization_designs` + `organization_design_files`）。
- **类型已存在**：`packages/common/src/ee/designs/types.ts`（含 `ApiOrganizationDesignResponse`）。
- **model 是 stub**：`packages/backend/src/models/OrganizationDesignModel.ts:1` 注释 `// STUB: Organization designs not fully ported`，`getDesign`/`getActiveDesign`/`getDesignByUuid`/`findInOrganization`/`getDefault` 全部 `return null`（:5-29）。
- **service 是 stub**：`packages/backend/src/services/OrganizationDesignService/OrganizationDesignService.ts:1` 注释 `// STUB: ...`，类体为空（:6-8），`buildOrganizationDesignPackage` 直接 `return null`（:30-33）。
- **DI 是 stub 依赖**：`packages/backend/src/ee/index.ts:68-69` 注释 `// STUB deps until OrganizationDesign / SpacePermission / ExternalConnection are ported`。
- fork 的实际用途：为 EE `AppGenerateService` 提供类型形状（`packages/backend/src/ee/services/AppGenerateService/designSandboxCopy.ts:11`、`readDesignForDownload.ts:12`）。
- **无 controller**：fork 无 `/api/v1/org/designs` 任何路由。

**价值**：中。组织级品牌/主题包（logo、字体、主题变量）对"给客户做品牌化 BI 门户"有商业价值；但 fork 侧的落点（Data Apps / 生成式 App）当前是**本批不做**（`docs/v2/v2-changelog-high-value-backlog.md` §1.1 "Data Apps Sandbox / generate … 本批不做 / 暂缓"）。

**成本**：高。需把两个 stub 变成真实实现（DB 读写 + S3 文件打包/导入导出）+ 完整 CRUD + 文件上传 + 默认设计切换。

**结论**：**建议暂缓**，绑定 Data Apps 决策；若客户提出"品牌主题"诉求再单独立项（届时可以只做"组织 logo + 主题变量"的最小版，不做完整设计包）。

---

### 3.12 emailWhitelabelController —— 建议暂缓

**上游实现**
- 路径：`packages/backend/src/controllers/emailWhitelabelController.ts`
- 路由（`@Route('/api/v1/org/{organizationUuid}/email-whitelabel')`）：`GET /`、`PUT /`（`SetupEmailWhitelabel`）、`POST /verify`（DNS 校验）、`PATCH /`、`DELETE /`
- EE：controller 层 OSS，但 service `packages/backend/src/services/EmailWhitelabelService/EmailWhitelabelService.ts` 依赖 **Postmark**（`packages/backend/src/clients/Postmark/PostmarkClient.ts`）做域名验证/发送身份，且用 `FeatureFlags` 控制。
- 新增表：上游 `20260707120000_create_organization_email_domains.ts`（组织邮箱域名）。

**fork 现状**：**完全缺失**。`grep -rni "EmailWhitelabel" packages/` 无命中；fork 邮件走自有 `packages/backend/src/clients/EmailClient/EmailClient.ts`（SMTP 模板体系）。

**价值**：低。对国内自托管客户，发信域名白名单化几乎无需求（普遍用自己的企业邮箱/SMTP，且国内 Postmark 类服务不可用）。

**成本**：中高。新表 + service + Postmark 客户端 + DNS 校验流程 + feature flag。

**结论**：**建议暂缓**（外部 SaaS 依赖不可接受，几乎确定不做）。

---

### 3.13 fileController —— 建议暂缓

**上游实现**
- 路径：`packages/backend/src/controllers/fileController.ts`
- 路由：`GET /api/v1/file/{fileId}`（`getFile`）—— 通过后端流式回传 S3 对象，附 `downloadToken` 鉴权，`Content-Disposition` 安全处理，10MB/30s 限制由 service 侧把握。
- EE：OSS controller；service `packages/backend/src/services/PersistentDownloadFileService/`。
- 设计意图（上游注释）："让**自托管**部署不必把内部 S3 兼容存储端点暴露给浏览器"。

**fork 现状**：**部分实现（实现路径不同）**。
- fork 有 `packages/backend/src/models/DownloadFileModel.ts` + `packages/backend/src/services/DownloadFileService/DownloadFileService.ts`，但下载走**本地磁盘**：
  - `packages/backend/src/routers/projectRouter.ts:77` `GET /api/v1/projects/csv/:nanoId`，从 `/tmp/` 读文件并 `res.sendFile`（:88-105）。
- fork 已有 S3 配置能力（`packages/backend/src/config/parseConfig.ts:664` `parseBaseS3Config`），但没有上游那套"持久化下载 URL + token + 流式代理"体系。

**价值**：低中。上游方案解决"多副本 k8s 下 `/tmp` 本地文件不可共享、且不能暴露 S3 端点"的问题——**这恰好是 fork 部署形态的痛点**（自托管多副本）。但改造成本不小，且属于部署架构议题。

**成本**：中高。新增持久化下载表 + S3 对象读写 + 前端下载链接生成链路全部切换。

**结论**：**建议暂缓**，改以**运维方案**解决（共享卷 / 保持单副本 / 前端直连对象存储），暂不动 API。

---

### 3.14 schedulerConstants.ts —— 建议暂缓（可选一行校验）

**上游实现**
- 路径：`packages/backend/src/controllers/schedulerConstants.ts`——不是 controller，是常量：
  ```ts
  export const VALID_SCHEDULER_RUN_DESTINATIONS = [
      'email', 'slack', 'msteams', 'gsheets', 'googlechat',
  ] as const;
  ```
- 被上游 `schedulerController.ts` 与 v2 `DashboardController` / `SavedChartController` 引用，用于校验 `?destinations=` 参数。

**fork 现状**：**部分实现（语义更宽松）**。
- fork `packages/backend/src/controllers/schedulerController.ts:64` 与 `:131` 直接 `destinations.split(',')`，**没有白名单校验**（非法值会被下传过滤，等价于静默忽略）。
- fork 无 `gsheets` / `googlechat` 目标（仅 email/slack/msteams，见同文件 :50, :113 注释）。

**价值**：低。纯入参校验，防误传。

**成本**：极低（复制常量 + 一处 `if`）。

**结论**：**建议暂缓**；若顺手，可作为 #14 附带的"5 分钟 hygiene 补丁"，但不必单独立项。

---

### 3.15 promptController —— 明确不做

**上游实现**
- 路径：`packages/backend/src/controllers/promptController.ts`
- 路由：`GET /api/v1/prompts/{name}`（`GetPrompt`），`Produces('text/markdown')`，返回 markdown 文本流。
- EE：OSS controller；service `packages/backend/src/services/PromptService/PromptService.ts` 实际只支持 **一个** prompt：`project-onboarding`（文件 `services/PromptService/prompts/projectOnboarding.md`），并替换 `<Lightdash instance URL>`、`<Server-compatible CLI version>` 占位符。

**fork 现状**：**完全缺失**（fork 无 `PromptService`；`grep -rn "PromptService\|getPromptService" packages/backend/src` 无命中）。fork 自己的 AI 提示词在 `packages/backend/src/ee/services/ai/prompts/` 下，与本功能无关。

**价值**：低。实质是"给 AI/CLI 用的项目上手提示词"下载端点，内容仅 1 个文件。

**成本**：低（一个 md + 一个 service + 一个 controller）。

**结论**：**明确不做**——内容面太窄，无法独立成能力；若将来做 AI 助手，应按 fork 自己的 AI 体系另起设计。

---

### 3.16 linearController —— 明确不做

**上游实现**
- 路径：`packages/backend/src/controllers/linearController.ts`
- 路由（`@Route('/api/v1/linear')`）：`GET /install`（302 到 Linear OAuth，PKCE）、`GET /oauth/callback`、`GET /`（`getLinearInstallation`）、`DELETE /uninstall`、`GET /teams`、`GET /projects`
- EE：controller 在 OSS 目录但**整体是商业集成**（源码多处标注 `// pragma: allowlist secret`），依赖 Linear SaaS 客户端 `packages/backend/src/clients/linear/Linear.ts`、表 `linear_app_installations`、配置项（client id/secret）与外部 OAuth。

**fork 现状**：**完全缺失**。`grep -rni "linear" packages/backend/src` 无命中；无客户端、无表、无配置项。

**价值**：低。Linear 是海外 SaaS，国内客户基本不用；本仓已有钉钉备份等更贴合国内需求的集成（见 `docs/v2/v2-qa-dingtalk-backup.md`）。

**成本**：高。外部 OAuth + 客户端 SDK + 安装表 + 回调路由 + 令牌刷新。

**结论**：**明确不做**。

---

### 3.17 userAvatarController —— 明确不做

**上游实现**
- 路径：`packages/backend/src/controllers/userAvatarController.ts`
- 路由：
  - `PUT /api/v1/user/me/avatar`（`UpdateMyAvatar`，原始图片字节，限 png/jpeg/webp，≤5MB，服务端裁剪缩放重编码）
  - `DELETE /api/v1/user/me/avatar`（`DeleteMyAvatar`）
  - `GET /api/v1/users/{userUuid}/avatar/{contentHash}`（`GetUserAvatar`，按内容哈希缓存）
- EE：OSS controller。
- 新增表：上游 `20260702120000_add_user_avatars.ts`（`user_avatars` 表存二进制 + `content_hash`，并给 `users` 加 `avatar_gradient` 列）。

**fork 现状**：**完全缺失**。`grep -rn "avatar" packages/backend/src/database/migrations/*.ts` 无命中；无 `user_avatars` 表；common 无 `ApiUserAvatarResponse`（grep 无命中）。fork 前端无头像上传 UI（`grep -rni "avatar" packages/frontend/src` 命中的都是 `UserAvatar` 之类的无关组件名）。

**价值**：低。头像属于社交化装饰，对 BI 交付无实质价值。

**成本**：中。新表 + 图片处理（sharp 类依赖）+ 三个端点 + 前端上传 UI。

**结论**：**明确不做**（如需头像，走企业微信/钉钉/OIDC 头像同步更划算）。

---

### 3.18 inviteLinksController —— 已等价实现（建议暂缓）

**上游实现**
- 路径：`packages/backend/src/controllers/inviteLinksController.ts`
- 路由（`@Route('/api/v1/invite-links')`）：
  - `GET /{inviteLinkCode}`（`GetInviteLink`）
  - `POST /{inviteCode}/activate`（`ActivateInviteLink`）— **免密码激活**并直接登录（`activateUserFromInviteWithoutPassword`）
  - `POST /`（`CreateInviteLink`）
  - `DELETE /`（`RevokeAllInviteLinks`）

**fork 现状**：**已有等价实现（实现路径不同）**。证据：
- `packages/backend/src/routers/inviteLinksRouter.ts`：`GET /:inviteLinkCode`（:11）、`POST /`（:30）、`DELETE /`（:52）——三个端点与上游语义一致（`getInviteLink` / `createPendingUserAndInviteLink` / `revokeAllInviteLinks`）。
- 挂载点：`packages/backend/src/routers/apiV1Router.ts:360` `apiV1Router.use('/invite-links', inviteLinksRouter)`。
- **"激活"能力 fork 也有**，只是路径不同：fork `packages/backend/src/controllers/userController.ts:102` `POST /api/v1/user`（`RegisterUser`）→ `packages/backend/src/services/UserService.ts:1249` `registerOrActivateUser` → :270 `activateUserFromInvite`（带 inviteCode 时走激活分支）。fork 前端 `packages/frontend/src/hooks/useInviteLink.tsx:15,38` 只用到 `GET /invite-links` 与 `POST /invite-links`。
- **差异**：上游多一个"免密码直接激活"的 `POST /invite-links/{code}/activate`（面向 OIDC/密码less 场景），fork 无此端点；fork 用统一注册端点承载"注册+激活"。
- 另外，fork 这条链是**手写 express router**，不在 TSOA/OpenAPI 规范内（`packages/backend/src/generated/routes.ts` 无 invite-links 条目）。

**价值**：低。功能已具备。

**成本**：低。

**结论**：**建议暂缓**——判定为"已实现"。若要补齐，只做两件小事：(1) 视需要加 `POST /invite-links/{code}/activate`；(2) 若希望进 OpenAPI 规范，可把 router 迁成 TSOA controller（属规范治理，非能力缺口）。两项都不构成排期理由。

---

## 4. 最终定档（2026-12-23 产品签核）

> 口径：按「**本 fork 自托管 BI 的真实需求**」逐项复核上游能力，**不以「上游有价值」为准**。
> 本节是权威结论，与上文 §2 的「建议补齐」初步判断冲突时**以本节为准**。
> 已实施项：Favorites（分支 `feat/favorites-api`，文档 `docs/features/favorites-api.md`）。

### 4.1 结论总表

| # | 模块 | 最终结论 | 依据（本仓事实） |
|---|---|---|---|
| 1 | Favorites | ✅ **已实施** | 前端 Data App 星标已上线调用，后端缺失即 404；已补齐 |
| 2 | Organization Settings | ❌ **不处理** | 本仓运行参数（`queryLimit` / `csvCellsLimit` 等）以 env + k8s ConfigMap 为单一事实源；再加一张组织表会出现「两处配置、谁生效说不清」，收益为零、运维成本为正 |
| 3 | Warehouse Connect | ⏸ **暂缓（需求触发再开）** | 本仓已有组织级凭据（`OrganizationWarehouseCredentialsModel`）+ CLI `create` 时的凭据通道，能覆盖「凭据入库」诉求；上游那套「管理员发连接码 → CLI 投递」是另一种交付模式，暂无对应场景 |
| 4 | Git Files | ⬜ **值得补（P2）** | 内容即代码的 git 写回闭环需要「浏览/删除仓库文件」；本仓 `GitIntegrationService` 已能建分支、改文件、提 PR，缺口明确且可控 |
| 5 | Pull Requests | ⬜ **值得补（P2，与 #4 合并做）** | 本仓只能建 PR 不能列 PR，写回闭环缺「回看变更」环节；与 #4 同属 git 集成，一次做完 |
| 6 | Compile Logs | ⬜ **值得补（P1）** | 本仓完全无 dbt 编译日志留存（`compile_log` 表不存在），dbt 编译/部署失败只能现场复现；只读排障接口，成本中等、收益直接 |
| 7 | Dbt Sources | ❌ **不处理** | 本仓模型是「一个 Lightdash 项目 = 一个 dbt 项目」，多源建模无需求，改造成本最高且无收益 |
| 8 | GeoJson Proxy | ❌ **不处理** | 前端无任何 geojson 使用（`packages/frontend/src` 零命中），后端先做等于空转 |
| 9 | Funnel | ❌ **不处理** | 本仓的 funnel 是**图表类型**（`ChartType.FUNNEL`），与上游「事件漏斗查询」不是同一件事；上游那套依赖埋点事件流，本仓无此数据源 |
| 10 | Impersonation | ❌ **不处理** | 需要扩展 session + 审计 + 权限，安全面显著大于收益；运维代查用管理员 PAT 即可 |
| 11 | Organization Design | ❌ **不处理** | 本仓 model/service 都是 stub 且绑 Data Apps/EE，backlog 已定「本批不做」 |
| 12 | Email Whitelabel | ❌ **不处理** | 依赖 Postmark 域名验证（海外 SaaS，国内不可用），本仓走自有 SMTP |
| 13 | File（S3 持久化下载） | ❌ **不处理** | 本仓已有导出链路 + `S3_ENDPOINT` 配置（可指 OSS）+ CDN/OSS 方案（`docs/ops/cdn-oss-integration-plan.md`），上游那套是同一问题的另一种解法 |
| 14 | Scheduler Constants | ❌ **不处理** | 本仓调度参数不做白名单校验（语义更宽松），不构成缺陷；补它只是 hygiene |
| 15 | Prompt | ❌ **不处理** | 上游只有 1 个 onboarding 提示词，内容面过窄 |
| 16 | Linear | ❌ **不处理** | 海外 SaaS 集成，国内无客户；本仓已有钉钉备份通道 |
| 17 | User Avatar | ❌ **不处理** | 装饰性；新表存二进制 + 图片处理依赖，收益低于成本 |
| 18 | Invite Links | ✅ **保持现状** | 本仓已等价实现（`routers/inviteLinksRouter.ts` + `registerOrActivateUser` 链路），仅差上游那个免密码 activate 端点，无业务诉求 |

### 4.2 剩下的活（3 项，含 1 个已实施）

```mermaid
flowchart LR
    done[已实施：Favorites]
    p1[P1：Compile Logs]
    p2[P2：Git Files + PR 列表]
    done --> p1 --> p2
```

| 顺序 | 项 | 分支 | 内容 | 验收 |
|---|---|---|---|---|
| 1 | Compile Logs | `feat/compile-logs` | `project_compile_log` 表 + model + `GET /projects/{uuid}/compile-logs` 与 `GET /projects/{uuid}/compile-logs/{jobUuid}` | 能查到最近一次 dbt 编译的日志与状态；空历史返回空列表而非报错 |
| 2 | Git Files + PR 列表 | `feat/git-writeback` | 补仓库文件浏览/删除 + `GET /projects/{uuid}/pull-requests`；沿用本仓 `GitIntegrationService` 既有鉴权与 provider 抽象，不引入上游 EE 依赖 | 建分支→改文件→提 PR→列 PR 闭环跑通；文件删除有引用保护 |

两项都**不涉及前端**，是纯后端只读/管理接口，风险低。

### 4.3 明确不处理清单（避免反复讨论）

> 下列能力**上游有、本仓不做**。交测勿当缺陷；上游升级时也**不需要**再评估。
>
> 本清单是 [`./upstream-not-adopted.md`](./upstream-not-adopted.md) 的一个子集（全量见该文档）。

- Dbt Sources（多 dbt 源）、GeoJson Proxy、Funnel（事件漏斗）、Impersonation、Organization Design、Email Whitelabel、File（S3 持久下载）、Scheduler Constants、Prompt、Linear、User Avatar、Organization Settings
- Invitation Links 的「免密码 activate」端点（本仓已有等价链路）

如果将来出现对应业务诉求（如「要按组织区分 queryLimit」「要做地图下钻」「要管理员代查」），再单独立项，不并入本轮。

---

## 5. 附：fork 侧"部分实现"证据索引

| 主题 | fork 证据 |
|------|----------|
| Favorites 前端已就绪 | `packages/frontend/src/hooks/favorites/useFavorites.ts:7`、`packages/frontend/src/hooks/favorites/useFavoriteMutation.ts:11`、`packages/frontend/src/features/apps/components/AppHeader.tsx:53`、`packages/common/src/types/favorites.ts` |
| Git write-back 已有 | `packages/backend/src/controllers/gitIntegrationController.ts:29,44,78,108`、`packages/backend/src/services/GitIntegrationService/GitIntegrationService.ts:126,283,529,880` |
| Invite links 已有 | `packages/backend/src/routers/inviteLinksRouter.ts:11,30,52`、`packages/backend/src/routers/apiV1Router.ts:360`、`packages/backend/src/controllers/userController.ts:102`、`packages/backend/src/services/UserService.ts:270,1249` |
| Organization Design 为 stub | `packages/backend/src/models/OrganizationDesignModel.ts:1`、`packages/backend/src/services/OrganizationDesignService/OrganizationDesignService.ts:1`、`packages/backend/src/ee/index.ts:68-69`、`packages/backend/src/database/migrations/20260519130129_create_organization_designs.ts` |
| Scheduler destinations 无校验 | `packages/backend/src/controllers/schedulerController.ts:64,131` |
| 下载走本地 /tmp | `packages/backend/src/routers/projectRouter.ts:77-105`、`packages/backend/src/models/DownloadFileModel.ts`、`packages/backend/src/config/parseConfig.ts:664` |
| secureFetch 已具备 | `packages/backend/src/utils/secureFetch/secureFetch.ts`、`packages/backend/src/ee/services/AppGenerateService/dependencyGuards.ts:20` |
| operation-logs ≠ compile-logs | `packages/backend/src/controllers/projectOperationLogController.ts:30`、`packages/backend/src/database/migrations/20260915100000_create_project_operation_logs_table.ts` |
