# 更新日志

> **版本号规则说明**：
>
> -   开发环境更新小版本号（如 v0.2092.1, v0.2092.2）
> -   生产环境上线更新次要版本号（如 v0.2092, v0.2093）
> -   自 **v2.0** 起产品主版本独立编号

## v2.9.4 (2026-12-29)

> 本版主题：**`tableVizConfig.limit` 只接受正整数（内置 MCP 与 AI agent 共用 schema）**。
> 基于 v2.9.3，无数据库迁移。

-   **fix(common)：`tableVizConfigSchema.limit` 改为 `.int().min(1)`**
    -   之前 `limit: 0` / 负数 / 小数都能通过校验，再被 `getValidAiQueryLimit` 当成「未传」而静默取服务端
        上限，调用方拿到与请求无关的行数；现在作为参数错误直接拒绝，缺省请显式传 `null`
    -   影响 `run_metric_query`（内置 MCP）与 AI agent 的 table viz 工具；行为变化仅限非法 `limit`
    -   测试：common jest 5/5，backend 共用方 3 套件 35/35
-   **工程**
    -   `msy-x-cli` 同步发布 `0.3.7`（阻断类 payload 不再误报「无法确认完整性」）；
        独立 MCP 包同步发布 `2.6.0`（`run_saved_chart` / `run_dashboard_tiles` 补 limit 描述，见 `CHANGELOG-mcp.md`）

## v2.9.3 (2026-12-29)

> 本版主题：**内置 MCP 截断元数据的补齐与修正（v2.9.2 之后一轮独立评审的 follow-up）**。
> 基于 v2.9.2，无数据库迁移。

-   **fix(mcp)：chart 工具 `appliedLimit` 计入表计算并补 `structuredContent`**
    -   `run_saved_chart` / `run_dashboard_tiles` 算单元格预算时漏了 `tableCalculations`，与
        `ProjectService.metricQueryWithLimit` 口径不一致：含表计算且单元格预算先于 rowLimit 生效时
        `appliedLimit` 偏大、`truncated` 在真实上限处可能为 false（线上 `csvCellsLimit=1e7` 下几乎不触发，
        但回报值必须与 SQL 一致）
    -   两个工具补 `structuredContent`（与 JSON 文本同源），`limit` 描述写入数值上限
    -   `requestedLimit` 统一为「有限正数才算显式请求」：0 / 负数按未传处理，与 v1 网关口径一致
    -   测试：jest 4 套件 50/50（新增表计算单元格预算、`limit=0` 两例）
-   **工程**
    -   `msy-x-cli` 同步发布 `0.3.6`（`dashboards run --tile` 过滤后按保留磁贴重算 `rowCount / truncated`，
        不再被整板的 truncated 误告警）；独立 MCP 包的描述文案修正随下次发版带出，本次不打 mcp tag

## v2.9.2 (2026-12-29)

> 本版主题：**与 v2.9.1 内容完全一致（内置 MCP 查询结果截断不再静默）**，重新发版。
> 原因：v2.9.1 的镜像构建 workflow 卡住未完成；v2.9.1 不上线，部署请使用 v2.9.2。基于 v2.9.0，无数据库迁移。

## v2.9.1 (2026-12-29)
## v2.9.1 (2026-12-29)

> 本版主题：**内置 MCP（`/api/v1/mcp`）查询结果截断不再静默，并修正 `run_metric_query` 忽略调用方 `limit` 的 bug**。
> 基于 v2.9.0，无数据库迁移。

-   **fix(mcp)：内置 MCP 查询回传截断元数据并修正 limit 被覆盖**
    -   现象：`run_metric_query` 只回一段 CSV 代码块，没有行数 / 截断标记；显式传超过上限的 `limit`
        直接报错；且调用方要 `limit: 10` 时实际返回最多 1000 行（上限）——`runMiniMetricQuery` 固定传
        `csvLimit: maxLimit`，被 `ProjectService.metricQueryWithLimit` 整个覆盖
    -   改法：共享实现拆出 `runRunMetricQueryDetailed`（`text / rowCount / requestedLimit / appliedLimit /
        truncated`），`appliedLimit` 与 `metricQueryWithLimit` 同口径按 `csvCellsLimit` 折算；MCP 路径对显式超限
        改为预裁剪到 `maxQueryLimit`（默认 1000，`AI_COPILOT_MAX_QUERY_LIMIT`）并回报**原始** `requestedLimit`，
        `structuredContent` 回传四字段，`truncated=true` 时在 CSV 后追加中文提示块；`csvLimit` 改为调用方校验后的
        `metricQuery.limit`，小 `limit` 不再被放大
    -   同步补齐：`run_semantic_metric_query` / `run_saved_chart` / `run_dashboard_tiles` 回传
        `requestedLimit` / `appliedLimit`（tiles 顶层补 `truncated`），`limit` 参数描述写入数值上限
    -   影响：AI agent 路径（`runRunMetricQuery`）行为不变，显式超限仍抛错；`msy-x-cli` ≥ 0.3.5 据此在
        无元数据时也会告警
    -   测试：jest 4 套件 55/55（新增 `runMetricQuery`、`McpService.runMetricQuery` 用例）
-   **工程**
    -   独立 MCP 包同步发布 `mcp-v2.5.10`（v1 网关同样回传四字段，详见 `CHANGELOG-mcp.md`）；
        `msy-x-cli` 同步发布 `0.3.5`

## v2.9.0 (2026-12-25)

> 本版主题：**修复自定义维度使用 `${TABLE}` 引用的图表打开图表编辑器整页崩溃**。
> 基于 v2.8.17，无数据库迁移。

-   **fix(frontend)：图表编辑器不再因自定义维度 `${TABLE}` 引用崩溃**
    -   现象：看板「RYGEKS 价格指数总览」中「异动清单 · 一级类目」「类目指数月度快照（全国·最新发布月）· 1 级类目」
        两张图在看板里渲染正常，但打开图表编辑器整页崩溃，报
        `contains an invalid reference: TABLE. References must be fully qualified`
    -   成因：自定义维度 SQL 里的 `${TABLE}` 是服务端支持的当前表别名（`compileDimensionReference` 专门处理），
        前端 `selectMissingCustomDimensions` 却把它当作 `table.field` 引用解析并抛错，左侧字段树随之进入
        ErrorBoundary（上游 PR #17224 引入，上游同样存在）
    -   改法：新增 `customDimensionReferences` 工具与后端语义对齐——`${TABLE}` 视为始终有效的当前表别名，
        不带表名的 `${field}` 按维度所属表解析；字段树与自定义维度弹窗共用，弹窗不再把合法的
        `${TABLE}` / `${field}` 判为无效引用
    -   影响：已保存的 `${TABLE}` 写法无需改动即可正常打开与编辑
    -   测试：新增 14 个单测（修复前可复现崩溃）

## v2.8.17 (2026-12-25)

> 本版主题：**颜色同步改按共现分组着色，修复大看板（上千已知系列名）下运行时类目全部塌缩同色**。
> 基于 v2.8.16，无数据库迁移。

-   **fix(frontend)：颜色同步不再做全看板全局唯一去重**
    -   现象：图表默认 9 色板下，已保存系列名达 1126 个（品牌分析等）后，全局去重/避让耗尽候选色，
        运行时注册的类目名（能量饮料等）被压成同一个兜底色，标准图与自定义图同名不同色
    -   改法：known 表继续按共现分组着色；运行时可见系列集合改用 `assignColorSyncGroup` 注册——
        新名字只避开其共现邻居色，组内已有撞色时重分配；已有名字颜色保持不变
    -   取舍：同一图内共现的名字互斥、同名跨图/跨 Tab 同色；不要求全看板唯一（不同图可复用颜色）
    -   测试：新增「上千已知名 + 9 色板下运行时小组不塌缩」回归用例

## v2.8.16 (2026-12-25)

> 本版主题：**看板颜色同步恢复跨图 / 跨 Tab 同名同色**。
> 基于 v2.8.15，无数据库迁移。

-   **fix(frontend)：看板颜色同步改用看板合并表作为唯一取色来源**
    -   现象：开启「同步图表颜色」后，同一类目在自定义图与标准图（三级 / 四级类目趋势、图例）中颜色不同；
        v2.8.15 只修了图内撞色，跨图/跨 Tab 同名仍可能不同色
    -   成因：v2.8.12/13 起两通道按本图容量分配，preferred 只用已保存配置提取的 known 表（常缺运行期
        透视系列名），各图分别避让导致同名落色不同
    -   改法：known + 运行时追加的看板合并表作为唯一取色来源；新增 `dedupeColorAssignments` 保证 known
        表全表颜色唯一；`assignVisibleChartColors` 支持 `acceptPreferredOutOfPalette`，表内颜色（含
        生成色）原样继承；标准图与自定义图共用同一份合并表，本图分配只给尚未注册的名字兜底
    -   配色顺序：优先使用当前看板色板原色，看板总系列名超出色板容量后超出部分使用生成色；切色板时整表
        重置
    -   文档：`docs/visualization/vega-lite-dashboard-color-sync.md`、
        `docs/visualization/chart-color-sync-optimization.md`

## v2.8.15 (2026-12-24)

> 本版主题：**补齐上游 2.57 的 v2 接口与内容即代码 CLI，并修复自定义图表颜色同步撞色**。
> 预发验证 tag：`v2.8.15-test.1` / `v2.8.15-test.2`（内容见下方条目）。
> 含两条数据库迁移，容器启动时由 `docker/prod-entrypoint.sh` 自动执行 `migrate-production`，无需手工迁移。

-   **feat(api)：补齐上游 2.57 的 8 个 v2 端点** —— 内容回收站 5 个、查询历史、筛选器候选值、项目默认值
-   **feat(backend)**：favorites 收藏接口、compile-logs 编译日志、git 写回（仓库文件浏览/删除 + PR 列表）
-   **feat(cli)：内容即代码 P0/P1** —— `lightdash delete` / `lightdash diff` / `lightdash upload --validate`、`export-as-code-schema`
-   **fix(frontend)：自定义图表颜色同步按本图分配** —— 开启「同步图表颜色」后 Vega-Lite 自定义图多个系列同色
    （按类目排名的条形图里 5 根柱子一个颜色）：Vega 通道改为与标准图同一套 `assignVisibleChartColors` 规则，
    看板基准色能继承就继承、其余本图内两两不同；raw≠展示值时按同字段展示值继承饼图颜色。
    详见 `docs/visualization/vega-lite-dashboard-color-sync.md` §2.2
-   **fix**：常规内容列表排除软删空间下的子内容；AsyncQueryService 测试编译回归修复

## v2.8.15-test.2 (2026-12-24)

> 待上线 / 验证 tag（预发验证用，分支 `feat/upstream-257-gaps`）。
> 与 `v2.8.15-test.1` 内容完全相同，仅因 test.1 的镜像构建卡住未产出，重新打 tag 触发构建。
> 含两条数据库迁移，容器启动时由 `docker/prod-entrypoint.sh` 自动执行 `migrate-production`，无需手工迁移。

## v2.8.15-test.1 (2026-12-24)

> 待上线 / 验证 tag（预发验证用，分支 `feat/upstream-257-gaps`）。含两条数据库迁移，容器启动时自动执行。

-   **feat(api)：补齐上游 2.57 的 8 个 v2 端点**
    -   内容回收站：`POST /content/{uuid}/delete`、`POST /content/bulk-action/{uuid}/delete`、`GET /content/deleted`、`POST /content/{uuid}/restore`、`DELETE /content/{uuid}/permanent`
    -   查询历史：`GET /projects/{uuid}/query/history`（读既有 query_history 表）
    -   筛选器候选值：`POST /projects/{uuid}/query/field-values`
    -   项目默认值：`GET/PUT /projects/{uuid}/defaults`（本轮只落库与暴露，查询链路尚未读取）
-   **feat(backend)：favorites 收藏接口、compile-logs 编译日志、git 写回（仓库文件浏览/删除 + PR 列表）**
-   **feat(cli)：内容即代码 P0/P1** —— `lightdash delete` / `lightdash diff` / `lightdash upload --validate`、`export-as-code-schema`
-   **docs**：v1/v2 接口缺口定档 + 上游能力「不处理」清单
-   **fix**：常规内容列表排除软删空间下的子内容；AsyncQueryService 测试编译回归修复

## v2.8.14 (2026-12-23)

> 本版主题：**v2.8.13 的续修——另一看板切换 Tab 仍卡**。该看板每张图系列不多（取色不是瓶颈），
> 但 tile 数多、每次切换都是面板整体重挂，首次挂载成本里的筛选规则回填成了大头。

-   **性能：筛选规则 tileTargets 回填按 tile 计算（对外无变化）**
    -   成因：每个图表 tile 都对全部 tile 做一次 `backfillDashboardFilterRulesTileTargets`——把所有
        tile 的字段 flatMap 成大数组、每条规则线性 `find`、再为每条规则算出所有 tile 的默认
        目标；随后 `getDashboardFilterRulesForTile` 只读本 tile 那一条。trace 测得每次切换 388ms
    -   改法：新增 `getDashboardFilterRulesForTileWithBackfill`，字段按 `fieldId` 建一次索引
        （保留首个匹配，与原 `find` 顺序一致），默认目标只为本 tile 解析；两个 per-tile hook
        改为单次调用
    -   与旧路径 `toStrictEqual` 逐字段等价（含 disabled 类目、`needsExplicitTileOverride`、
        `undefined` map、重复 fieldId 跨 tile），新增等价性测试，`filters.test.ts` 39/39
    -   记录：`dashboard-tabs-in-memory` 在线上为关闭（ConfigMap 未配），切换 = 面板卸载 + 重挂，
        v2.8.13 的「切 Tab 不重渲染图表」在线上暂无面板可保留；是否开启待测试环境验证

## v2.8.13 (2026-12-23)

> 本版主题：**看板切换 Tab 卡顿**（品牌分析反馈）。v2.8.12 修掉了「任何重渲染都整图重建」
> 这个放大器，本次用线上 Performance trace 定位到真正的大头：系列取色的色差计算。

-   **性能：切换 Tab 不再卡顿（对外有变化）**
    -   现象：第二次切到「品牌分析」整页冻住 4.4s；第一次切不卡，别的看板也不卡
    -   成因：trace 里 3.8s 在系列取色 `pickAvoidingColor` → `ciede2000`——每条系列的
        候选色都要和全部已用色算 CIEDE2000，复杂度 O(系列数²)，品牌 × 类目展开后
        一张图几百条系列；而切 Tab 会让两个面板的全部图表 tile 重渲染
        （`TabGridPanel` 把 `isActive` 当重渲染条件、`handleAddTiles` 依赖 `activeTab`），
        整体重算被一并触发。只有同时开了「同步图表颜色」且系列极多的看板会命中，
        所以别的看板不卡；第一次切过去取色成本随数据到达分批发生，第二次挤在同一任务
    -   改法：色差按色对缓存（以 Lab 身份为 key，结果逐位一致）；显隐样式拆到
        `TabPanelShell` 自己订阅 activeTab，切 Tab 不再重渲染图表子树；
        `handleAddTiles` 引用稳定；Tab 类目初始化的跳过分支不再每次都产生新对象
    -   Layout/Paint 全程仅 0.27s，重绘不是瓶颈，不改隐藏方式
    -   排查记录与复验步骤：`docs/dashboard/dashboard-tab-switch-perf-investigation.md`
-   **开发：agent 协作规则精简（不影响生产）**
    -   移除 herd 多 agent 规则与 `commits.md`，提交流程改用工作台共享 skill `commit`

## v2.8.12 (2026-12-22)

> 本版主题：**品牌五力图的三处看板问题——切筛选卡死、默认颜色偏移、多选类目不联动**，
> 外加导出表头规则与界面对齐。

-   **修复：类目筛选器多选时，改父级后子级不收窄（对外有变化）**
    -   成因：级联逻辑只取 `values[0]`——第一个值在候选里就整条不动，范围外的值一直留着；
        父级多值时子级候选用第一个值查询；写回时多值被压成单值
    -   子级候选按父级全部选中值一次请求（`EQUALS` 多值编译为 `IN`），再逐级向下
        （二级 → 三级 → 四级）
    -   子级取值：仍在候选里的选中值全部保留（顺序不变），不在的去掉；全部被去掉才取
        候选第一个。单选行为不变
    -   集团 / 品牌 / 商品等绑定字段仍是「按原选中个数补齐」，仅改为按父级全部值查询、
        向下带全部值
    -   新增 `categoryFiltersMultiValues.test.ts` 18 例，既有 129 例保持通过
-   **修复：看板图表默认颜色与编辑页不一致，切换筛选后还会变（对外有变化）**
    -   成因：看板保留的历史 pivot 系列被筛掉后标记 `isFilteredOut`，但取默认色时仍占
        调色板位置，真正渲染的系列整体后移
    -   取色只统计真正渲染的系列；仅影响「未开颜色同步且未手动选色」的默认色，
        颜色同步与手动选色的优先级不变
    -   有偏色的图会变回与编辑页一致
    -   新增 `utils.fallbackColors.test.ts` 6 例
-   **性能：看板切换筛选时不再整图重建**
    -   图例提示对象每次渲染都是新引用，`eChartsOptions` 跟着变，每张已挂载的图
        （含隐藏 Tab）都做一次 `setOption(notMerge)` 全量重建；改为引用稳定
-   **修复：导出表头与界面表头规则对齐（对外有变化）**
    -   自定义列名里固化的「表名 」前缀先剥掉，仅勾选「显示表名」时加回；
        CSV / XLSX / Google Sheets / 透视导出共用同一规则，每条链路只应用一次
    -   定时推送 / 看板导出的 XLSX 补传 `showTableNames`；透视导出勾选「显示表名」时
        无自定义列名的字段也带表名
    -   表格列配置：切换「显示表名」不再把「表名 字段」写进自定义列名
    -   结果区下载 / Google Sheets 上传：有 join 才带表名，与结果表表头一致
-   **开发：本地 dev 代理对远程后端复用连接（不影响生产）**
    -   共用 keep-alive 连接池、启动预热、请求超时；缓解办公网到线上后端新建连接丢包
        导致的本地页面加载慢

## v2.8.11 (2026-12-22)

> 本版主题：**v2.8.10 的续修——看板切换筛选后，图例改名又回落成默认名**（品牌五力图反馈）。
> v2.8.10 修的是首帧时序；这次是换分组值后属于另一条系列，重建不继承改名。

-   **修复：看板切换筛选（换一个分组值）后，图例从改过的名字回落成默认「[分组值] 指标名」（对外有变化）**
    -   成因：改名写在那一条系列上（系列 = 指标 × 分组值）。换分组值后是另一条系列，
        `mergeExistingAndExpectedSeries` 只在 简单 ↔ 单条分组 之间携带改名，逐值 pivot →
        新分组值不继承
    -   新增 `withInheritedSeriesNames`：某指标当前只渲染一条系列、且该指标下带改名的系列
        名字一致时，显示该改名（不加前缀）
    -   只在 `useEchartsCartesianConfig` 渲染层解析，不写回配置、不落库；展开出多条、
        改名不一致、基准线指标都不处理，行为不变
    -   同时展示多个分组值时维持现状：改过名的那条显示改名，其余显示默认名
    -   已知局限：一张图同时对比多个分组值、且只给其中一个起了名字时，筛到别的分组值
        单独展示会显示这个名字
    -   新增 `utils.rebuildSeriesType.test.ts` 9 例（切换筛选、来回切换、多分组值、
        改名不一致、隐藏系列、基准线、按指标隔离）

## v2.8.10 (2026-12-21)

> 本版主题：**v2.8.9 的补完——看板图例改名在每次加载时仍然丢失**（品牌五力图反馈）。
> v2.8.9 修的是「保存系列为简单系列」的形态，而线上真实形态是已展开的 pivot 系列，
> 丢失点在另一处：首帧时序。

-   **修复：带改名的分组系列在看板上每次加载都显示默认「[分组值] 指标名」，刷新无效（对外有变化）**
    -   成因：看板 tile 在结果就绪后才挂载 `VisualizationProvider`，而校验透视维度用的
        `lastValidResultsData` 在 effect 里才写入、晚一帧。首帧 `pivotKeys` 为 undefined，
        重建 effect 以非透视形态跑一次：保存的 pivot 系列 id 对不上被整体丢弃，重建成无改名的
        简单系列；下一帧 `pivotKeys` 就绪再重建回 pivot 系列，改名已经没了（类型/值标签按
        field 携带所以还在，所以看起来「只有图例不对」）。编辑页非透视视图同理，从该状态
        保存会把改名永久丢掉
    -   `VisualizationProvider`：校验透视维度优先用当前 `resultsData.metricQuery`（挂载时即已
        就绪），再回退 `lastValidResultsData`，消除首帧空 pivotKeys
    -   `getGroupUserPropertiesFromExistingSeries`：expected 是简单系列且该 field 存量只有一条时
        也携带 `name`（pivot → 简单 1:1），与 v2.8.9 的简单 → pivot 规则配合，来回重建无损
    -   新增 `utils.rebuildSeriesType.test.ts` 2 例（pivot → 简单 → pivot 全程保留；多条分组值
        不映射）；用线上真实配置 + 查询结果在 hook 层复现并验证

## v2.8.9 (2026-12-21)

> 本版主题：**看板图例改名的两处修复**（品牌五力图反馈）。仍是「编辑页正常、看板不对」这一类：
> 用户配置在看板重建系列时被静默丢弃，这次丢的是改名。

-   **修复：编辑页给系列改名后，看板图例仍显示默认「[分组值] 指标名」（对外有变化）**
    -   现象：柱线混合图在编辑页把两个系列改名为「销售额 / 销售额同比」，保存后看板图例仍显示
        `[康师傅] 集团_销售额` / `[康师傅] 集团_销售额同比`
    -   根因：与 v2.8.8 同源——保存时 series 未按分组展开，看板按分组重建系列时 id 对不上走重建分支，
        而重建只在基准线哨兵场景携带 `name`（改名被视为逐分组值的系列级意图），没有区分「存量是逐值 pivot
        系列」与「存量是未展开的简单系列」；后者的改名其实是针对整个指标的
    -   `getGroupUserPropertiesFromExistingSeries` 新增规则：携带源是无 pivotValues 的简单系列、且该 field
        在 expected 里只展开出一条时携带 `name`；展开出多条时不带（同名会让 ECharts 图例合并成一个开关）；
        逐值 pivot 存量 → 新分组值仍不继承，既有规则不退化
    -   新增 `utils.rebuildSeriesType.test.ts` 5 例。历史图表只要保存配置里改名还在，发布后看板下次加载
        即生效，无需重新编辑；仅当 tile 只展示一个分组值（如带 `集团` 筛选）时携带
-   **修复：编辑页首帧可能清空已保存的透视配置（pivotConfig）**
    -   根因：`VisualizationProvider` 把 `usePivotDimensions` 的输出直接推给 `onPivotDimensionsChange`，
        该 hook 的入参在首帧（`lastValidResultsData` 尚未写入）为 undefined，`validPivotDimensions` 随之
        为 undefined；此时 `resultsMatchEditingQuery` 已为 true，推出的 undefined 让 `SET_PIVOT_FIELDS([])`
        把 `pivotConfig` 置空，并在下次保存时落库
    -   `usePivotDimensions` 抽出纯函数 `getValidPivotDimensions` / `resolvePivotDimensionsPropagation`，
        推送改为用 `resultsMatchEditingQuery` 已确认的那份 `resultsData.metricQuery` 校验
        `dirtyPivotDimensions`；稳态下与旧逻辑等价，看板 tile / MinimalSavedExplorer 不传回调、零影响
    -   新增 `usePivotDimensions.test.ts` 10 例

## v2.8.8 (2026-12-17)

> 本版主题：**看板图表与日期筛选的两处修复**（品牌CT 开发环境反馈）。两处都是「编辑页正常、看板不对」
> 的同一类问题：用户配置在某一层被静默丢弃。

-   **修复：柱线混合图保存后看板上全变折线（对外有变化）**
    -   根因：保存时 series 未按「分组」展开（无 pivotValues），看板上按分组重建系列时 id 对不上，
        `mergeExistingAndExpectedSeries` 走重建分支，而重建只携带 hideMetricName / label / smooth 等，
        不携带 `type`，重建出的系列整体回落到 `series[0]` 的类型（柱线图 → 两条折线，百分比标签却还在）
    -   重建时按 field 携带 `type`（与 `areaStyle` 成对覆盖）及 `yAxisIndex`——三者与 label / smooth 一样
        是面板按 Y 轴字段组级配置的用户意图，不随分组值变化；同源修正存量顺序 [BAR, LINE] 时折线被打成
        BAR、BAR 系列继承 series[0] 面积样式、双轴 yAxisIndex 在看板丢失
    -   新增 `utils.rebuildSeriesType.test.ts` 6 例（修复前 4 红）
-   **修复：日期筛选查看者改值后动态上限失效（对外有变化）**
    -   现象：「在之间」月粒度筛选首次打开时结束月按动态上限置灰；改起始月后置灰消失，可选到上限之外
    -   根因：查看模式 `writeFixed` 剥掉 `settings.dateRange` 让下游按字面量用查看者选的值，而
        `resolveRuleBounds` 只在 `mode === 'dynamic'` 时施加「跟随数据更新」上限 / rolling 下限，剥掉后走固定
        分支只剩静态 min/max（没配）→ 上限与下限一起失效（chip 展示 / 查询钳制同样丢上限）；单值「是」与
        跨 tab 同步接收方走同一条「只剥不冻结」路径
    -   新增 `freezeDynamicDateBoundsForViewer`：settings 仍在时先解析动态边界，再剥 settings、清约束字段、把边界
        按 `YYYY-MM-DD` 写回 `minAllowedDate/maxAllowedDate`（MONTH/QUARTER 可精确 round-trip）。不新增字段、不改
        `resolveRuleBounds` 的 mode 语义，存量看板行为不变；冻结只在查看者会话规则上，刷新 / revert 即恢复动态
    -   粒度：显式参数 > 规则 `dateRangeGranularity` > 单值动态回退 MONTH（EQUALS 规则不带粒度，singleDate 动态
        默认只在月字段提供），且不把粒度写回规则
    -   三处改调：「在之间」picker、单值「是」picker、跨 tab `applySelectionValues`；新增
        `DateFilterInputs.dateBounds.test.tsx` 组件回归 2 例（修复前均红）
-   **工程**：`cartesianChartConfig/utils.ts` 既有 2 处 `no-use-before-define` 与 prettier 漂移清理；
    修正重建携带函数返回类型（`Series.type` 必选 → `Partial<Pick>`），`pnpm -F frontend typecheck` 通过

## v2.8.7 (2026-12-02)

> 本版主题：**埋点：非浏览器路径的画像补全与 MCP 打标**；另修复共享空间弹窗分页。prod 侧会话随机拆分 / hostname 全为 localhost
> 已在 v2.8.6 与适配层 `ccba8f0` 闭环（见 `docs/ops/umami-collect-ip-forwarding-issue.md`）；本版补齐 PAT / MCP / CLI /
> 定时任务这类**不登录路径**的后端会话画像，并让外部 lightdash-mcp 的查询能与普通 API 分开统计。
>
> **tag 说明**：首次推送的 `v2.8.7`（`64b85f443`）构建已手动取消，随后删除远端 tag 并在本提交上重新打同一版本号；
> 镜像与 OSS `static/2.8.7/` 以本次构建为准。

-   **埋点：画像缓存冷启后立即补推 profile_set（对外有变化）**
    -   根因：`maybePushProfile` 在 LRU 未命中时直接返回，只能等同一用户在**同一副本**上的下一条事件；
        PAT / MCP / CLI 用户不登录、prod 双副本各自冷启 → 后端会话长期没有 `user_name / org_name`
        （prod 上 3 个 MCP 用户的会话无名字，只能在库里查）
    -   `UserProfileCache.inFlight` 改为 `Map<uuid, Promise>`，并发 miss 共享同一次解析；`get()` 新增
        `onLoaded` 回调，解析完成后立即沿用触发事件的 `client / time / anonymousId` 走原 `pushProfile`
        （每用户每月去重、空画像检查全部复用，回调异常只 debug）
-   **埋点：`query_context=mcp` 时 `client` 打成 `mcp`**
    -   外部 lightdash-mcp 用用户 PAT 调 `/api/v1/projects/…`（非内置 `/api/v1/mcp`），`requestContext`
        按路径判不出而回落 `api`；prod 上 `client=api` 的 `query_executed` 与 `query_context=mcp` 数量完全重合
-   **文档**：prod 适配层网段修复（Pod/CNI `10.141.0.0/16`）与历史碎片清理记录
    （`umami-collect-ip-forwarding-issue.md`）；`umami-analytics.md` §4.3 画像口径与 `client` 码值来源同步
-   **修复：共享空间弹窗分页页码点击无效（对外有变化）**
    -   根因：`PaginateControl` 只在传入 `onPageChange` 时才接上页码点击，但页码按钮无论如何都渲染；
        共享空间的用户 / 组列表只传了箭头回调 → 页码看着能点、点了没反应
    -   `onPageChange` 改为必填（TS 编译期拦住漏接线的调用方）；共享空间两个列表与查询警告弹层
        （同样漏传）一并补上；新增 `PaginateControl.test.tsx` 5 例

## v2.8.6 (2026-12-01)

> 本版主题：**埋点 hostname 修正**（Umami 会话 hostname 全为 localhost）。`v2.8.6-test.1` 预发验证通过
> （预发复测：浏览器 + 后端会话 hostname 均为 `x.pre.banmahui.cn`，不再拆会话）。另含生成式埋点上报清单与一致性校验（`pnpm docs:umami-catalog` / `check:umami-catalog`）。

-   **埋点：`$url` 改为绝对 URL，修复会话 hostname 全是 localhost（对外有变化）**
    -   根因：前端 `$url` 是模板路径（相对）、后端 track 事件没有 `$url`；适配层只从 `$url` 取 hostname，Umami 以 `https://localhost` 兜底
    -   前端 `$url = location.origin + 模板路径`（仍不含 uuid / 凭据）；后端 track 事件补 `$url = SITE_URL`（只有 origin）；`profile_set` 不带
    -   同日 collect.dev 适配层修复了 XFF 取第一段导致的会话随机拆分（Lightdash 侧无需改动）；结论见 `docs/ops/umami-collect-ip-forwarding-issue.md`

## v2.8.5 (2026-12-01)

> 本版主题：**埋点数据质量修复**（v2.8.4-test.1 预发验证通过）。审计与根因见 `docs/ops/umami-analytics-audit.md`。

-   **埋点：`page_view` 按语义页去重**
    -   幂等键从 `location.key` 改为 `toPageEvent` 的语义页标识；React Router 对 replace 到相同 URL 也生成新 key，
        看板挂载时的 dateZoom 同步 effect 曾导致同一页整包重发（多 tab 看板 3~4 条 PV）
    -   看板 dateZoom / explore / 指标目录三处无条件 `navigate(replace)` 加"参数有变才导航"；
        explore 的 location 走 ref 不进 deps，避免抹掉 merge query 的 `?merge=`
-   **埋点：`chart_view` 仅图表独立页触发**
    -   `SavedChartService.get()` 默认不 track；只有 `GET /saved/:uuid` 带 `X-Lightdash-Chart-Page: 1`
        且 `client=web` 时才记。看板 tile / 弹窗 / MCP / 无头截图复用同一方法但不发头 → 不计
        （此前打开一个看板 = N 条 `chart_view`）
    -   `dashboard.view` 同理：`getByIdOrSlug()` 默认 track，MCP 工具 / 预检 / 数据应用生成 /
        定时推送 / 创建回读传 `{ trackView: false }`（此前 MCP 遍历看板曾每秒刷 `dashboard_view`）
-   **埋点：后端事件接上 ALS 画像**
    -   `track()` 透传 ALS 已有的 `userEmail/userName/orgName`，`withUserProfile` 优先级 ALS > LRU；
        此前每用户每 10 分钟首条事件必缺属性，`user_logged_in` 100% 缺 email
    -   登录时预热 LRU；TTL 10min → 60min，上限 1000 → 5000
-   **注意**：`saved_chart.view` / `dashboard.view` 也进 Rudder，本版后下游报表量会下降（口径修正，非故障）
-   **命令行工具 msy-x-cli 0.3.2（tag `msyx-v0.3.2`）**
    -   修重复 `--filter` / `query flat --sort` 只保留最后一个（静默缩小查询范围）；必填值选项漏写值
        （含全局 `--project` / `--out` 等）直接退 2，不再把下一个选项当成值查数
    -   JSON 参数兼容单引号写法 `{'a':1}`（PowerShell 5.1 / Node `spawn(.cmd, {shell:true})` 会剥双引号、
        丢空串参数，单引号不受影响）；引号被吞时 hint 指路 `--file` / `--%`；空值写 `--opt=`
    -   `query` / `charts run` 结果被服务端截断时 stderr 告警（`--quiet` 关闭）

## v2.8.4 (2026-11-30)

> 本版主题：**产品埋点接入自建 Umami 正式上线**（v2.8.2-test.1 预发验证通过后合并）。
> 同时包含 v2.8.3 未单独记段的内容：msy-x-cli 0.2.8（发请求前预刷新过期凭证）。

-   **埋点：接入公司自建 Umami（PV/UV + 业务事件）**
    -   自托管已硬关官方遥测，数据只发内网 `collect.*` → Umami；后端配置 `UMAMI_COLLECT_*`
        （端点/project/token 齐全且 `ENABLED` 为真）才启用，**默认零外发**，`health` 把配置下发给前端
    -   前端：一次导航只发 1 个请求（`page_view` + `$AppViewScreen` 一包双发），`profile_set` 低频单发；
        未登录页也上报（`anon:<installId>`），凭据类路由一律模板化不进埋点
    -   后端：16 个事件白名单镜像（看板/图表 view、查询、导出、MCP、登录、权限与高危操作等）+
        后端 `profile_set`（每用户每月 1 条，写服务端会话属性）；画像未就绪时不发
    -   MCP 调用可区分客户端：`mcp_tool_call` 记录 `mcp_client`（`X-Lightdash-Client` 头优先）；
        msy-x-cli 侧发头改动待随 0.2.9 发布生效，此前旧 CLI 记为 `unknown`
-   **部署配套（k8s-config）**：内部站 prod 已预接 4 个非密键（`UMAMI_COLLECT_TOKEN` 待运维经
    SopsSecret 补齐后 rollout restart 生效）；对外站 prod 配置待加
-   **文档**：`docs/ops/umami-analytics.md`（方案与口径）、`docs/ops/umami-analytics-k8s-config.md`（部署交接）
-   **修登录后偶发跳 msy-x-cli 授权页（对外体验）**：登录页把回跳地址存
    `localStorage['redirectUrl']` 只写不清、不校验，CLI 设备码登录留下的
    `/api/v1/oauth/authorize` 会在之后无参数登录（如登出后的
    `/login?reauthenticate=true`）被重放；改为只接受站内页面路径且读取即一次性
    消费，CLI 当次登录不受影响（回跳由后端 session `returnTo` 承载）
-   **OIDC 回调失败可观测性**：失败日志补 hostname / session 是否含 pending 授权请求 /
    returnTo / query 关键字段，线上可区分「state 丢失」与「IdP 拒绝」
-   **工程**：修复 `pnpm -F backend typecheck` 的 TS5069（typecheck 配置
    `incremental: true`，无运行时影响）；msy-x-cli 0.3.0/0.3.1（授权早期失败不崩进程、
    回调监听错误路径与站点锁文件名加固）

## v2.8.2 (2026-11-26)

-   **修 OAuth 令牌自省（`/api/v1/oauth/introspect`）的 `iat` 偏差（对外有变化）**
    -   `iat` 原来写死为 `exp - 3600`，只有 access token 有效期恰好是 1 小时才正确；一旦用
        `AUTH_OAUTH_SERVER_ACCESS_TOKEN_LIFETIME` 调长（例如 4h/8h），`iat` 就会偏 3~7 小时，
        用 `iat` 推算签发时间/剩余寿命的客户端会算错。现改为按**配置的有效期**反推
        （`OAuthService.accessTokenLifetimeSeconds`，默认 3600）
    -   `token_type` 由 `access_token` 改为 `Bearer`，与 `/api/v1/oauth/token` 及 RFC 7662 一致
    -   `/api/v1/oauth/token` 成功时新增一条 `OAuth token issued` 日志（`grantType` / `clientId` /
        `hasRefreshToken`，**不记令牌本身**）。排障用途：若日志里没有 `grant_type=refresh_token`
        记录，说明客户端**没有发起刷新**，而是拿过期 token 直接调用

-   **说明（非本次改动）**：access token 有效期默认仍是 1 小时、refresh token 14 天，均可通过
    `AUTH_OAUTH_SERVER_ACCESS_TOKEN_LIFETIME` / `AUTH_OAUTH_SERVER_REFRESH_TOKEN_LIFETIME` 调整；
    服务端刷新时会**轮换 refresh token**（旧值立即失效），客户端必须保存每次返回的新 refresh token

## v2.8.2-test.1 (2026-11-26)

> 验证 tag（`v2.8.2-test.1`），本版主题：**产品埋点接入自建 Umami**。
> v2.8.1 已上线的 MCP 变更（`list_dashboards` 项目级列举、`list_dashboard_explore_map`、
> 工具数 25 → 26）本版只是合并同步代码，不重复列出。

-   **埋点：接入公司自建 Umami（PV/UV + 业务事件）**
    -   自托管已硬关官方遥测，这里把数据只发到内网 `collect.*` → Umami；后端配置 `UMAMI_COLLECT_*`（端点/project/token 齐全且 `ENABLED` 为真）才启用，**默认零外发**，`health` 把配置下发给前端
    -   前端：一次导航只发 1 个请求（`page_view` + `$AppViewScreen` 一包双发），`profile_set` 低频单发
    -   后端：16 个事件白名单镜像 + 后端 `profile_set`（每用户每月 1 条，写服务端会话属性：`user_uuid`/`user_email`/`org_id`/`client`/`env`）；画像未就绪时**不发**，避免占掉整月去重键
    -   事件属性补齐：看板/图表 view 补 slug/名称/空间；权限、PAT、登录补 `organizationId`；定时任务标记 `client=scheduler`
    -   MCP 调用可区分客户端：`mcp_tool_call` 记录 `mcp_client`（`X-Lightdash-Client` 头或 MCP `clientInfo.name`），可区分 msy-x / claude / cursor / 豆包
-   **埋点修复与打磨**
    -   `profile_set` 用下发的 `environment`；`profile_set` 增加 `source` 标记（web / server）
    -   后端画像改为直读缓存，避免高频事件缺名字
    -   登录 `identify` 也补服务端会话画像（此前只有浏览器侧）
-   **文档**：`docs/ops/umami-analytics.md`（方案与报文口径）、`docs/ops/umami-analytics-k8s-config.md`（部署交接）
-   **同步合并**：`dev`（含 v2.8.1 的 MCP 变更与「升版本号必须走 bump-* 脚本」的发版规范）

## v2.8.1 (2026-11-26)

-   **内置 MCP：看板可以一次拿全（对外有变化）**
    -   背景：客户权限按看板开通，之前 `list_dashboards` 的 `spaceUuid` 是必填，要按 space 逐个枚举（26 个 space = 26 次调用，约 38s），而且私有 space 不出现在 `list_spaces` 里，那些已授权的看板必漏
    -   现在 `list_dashboards` 的 `spaceUuid` 可选：**省略即项目级列出当前用户可见的全部看板**（一次调用）；权限判定完全沿用 `ContentService.find`（项目 CASL、space 可见性、客户使用模式白名单），没有新增过滤分支；顺带修掉私有 space 已授权看板被漏掉的问题
    -   返回仍是分页的（`pageSize` 默认 50、上限 100），看板多时需翻页

-   **内置 MCP：新增 `list_dashboard_explore_map`（看板 ↔ 数据表映射，对外有变化）**
    -   背景：只有「看板/图表 → 表」单向，没有「表 → 哪些看板用了」的入口；查一张表被哪些看板引用，只能靠 space 枚举 + 逐磁贴读 chart 再回查，成本极高
    -   新工具一次返回项目内「当前用户可打开的看板」用到的全部（看板, 数据集）对：传 `exploreName` 就是「这张表被哪些看板用了」，不传就是整个项目的双向映射；每条含看板 uuid/名称/slug/space/浏览器 URL
    -   权限：与 `getDashboardContexts` 共用同一份过滤实现（CASL + space access + 客户使用模式白名单），未新增第二套判断；`associatedCount` 是权限过滤前的看板数，用来区分「没配看板」与「没权限」
    -   统计口径与既有的 dashboard 上下文反查一致：只算看板最新版本的磁贴、只算图表最新版本里的 explore（已删除图表/看板不计入）
    -   主站 MCP 工具数 25 → 26；独立包 `packages/lightdash-mcp`（v1，已计划退役）未同步该工具

-   **命令行工具（msy-x-cli 0.2.7，本版发布）**
    -   `msy-x dashboards list` 的 `--space` 改为**可选**：省略时一次列出项目内当前用户可见的全部看板；仍保留 `--space <spaceUuid>` 只看某个空间
    -   新增 `msy-x dashboards map [--table <exploreName>] [--dashboard <uuid|slug>]`：看板 ↔ 数据表映射，`--table` 走服务端按表反查，`--dashboard` 只在本地收窄
    -   `msy-x doctor --remote` 的期望工具数 25 → 26（与主站一致），文案不再硬编码数量
    -   兼容性：新 CLI 打旧镜像时，`dashboards list` 省略 `--space` 会收到明确的替代提示（先 `spaces list` 后加 `--space`，或用 `search --type dashboard`），不会静默失败
    -   安装/升级：`npm i -g https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.2.7/msy-x-cli-0.2.7.tgz`

## v2.8.0 (2026-11-24)

-   **内置 MCP 工具下线：`list_verified_content`（对外有变化）**
    -   背景：豆包侧工具评测反馈该工具「调用失败」。该工具依赖「内容认证」功能，而本站点从未提供这个功能，它只能恒定返回 `{error, supported:false, hint}` 这种没有数据的响应；以 `error` 开头的响应体还会让客户端与 AI 直接判成故障，属于纯噪声
    -   主站 MCP 工具数 26 → 25：移除该工具及其 scope 授权项，`get_mcp_docs` 的工具清单同步。`tools/list` 会少这一个工具，其余工具的名称、入参与返回结构不变
    -   需要「已认证内容清单」的调用方请改用 `list_charts` / `list_dashboards`（分页与 `full` 语义一致），或按关键词用 `find_charts` / `find_dashboards`
    -   独立包 `packages/lightdash-mcp`（v1，走 REST 接口）不受影响；历史文档中的该工具按当时记录保留并加注下线说明

-   **命令行工具（msy-x-cli 0.2.4，已发布）**
    -   下线 `msy-x verified` 子命令：它唯一的映射就是被删掉的那个工具，服务端不再提供后命令必然失败。命令数 37 → 36
    -   `msy-x doctor --remote` 的 `tools-catalog` 期望工具数 26 → 25：镜像清单不一致时仍会 `warn` 并列出新增/缺失的工具名
    -   安装/升级：`npm i -g https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.2.4/msy-x-cli-0.2.4.tgz`。未升级的 0.2.3 及更早客户端执行 `verified` 会报工具不存在（该命令本就取不到数据，影响有限）
    -   配套文档同步：CLI README / 使用手册 / 设计稿、豆包技能 `references/cli.md`

-   **命令行工具（msy-x-cli 0.2.6，已发布）**
    -   修复「登录正常、自动刷新必然失败」：SDK 的 `refreshAuthorization` 在没有授权服务器元数据时会拼 `new URL('/token', 授权服务器 URL)`，把 `/api/v1/oauth` 整段路径丢掉，请求实际打到 `{site}/token`（404）；0.2.5 因此只能手工重新登录。现刷新前先按 RFC 9728 → RFC 8414 发现授权服务器，把 `metadata`（含 `token_endpoint`）传给 SDK；发现不到才按 Lightdash 约定兜底 `{site}/api/v1/oauth/token`，元数据发现给的是 4s **总**预算（持锁硬上界 4s+20s=24s，小于锁过期 30s），失败只回落约定端点、不影响「暂时失败保留凭证」的分类
    -   登录流程复用同一套发现逻辑（新增 `discoverAuthorizationServer` / `conventionalAuthorizationServerMetadata`），发现失败时不再退回站点根 `/authorize` `/register` `/token`
    -   修复「刷新与新登录并发时新凭证被覆盖或删除」：登录侧此前不拿刷新锁，刷新「重读配置 → 写回」的窗口里登录落盘会被刷新结果覆盖（清空动作同理会删掉新登录）。现抽出 `src/auth/configLock.ts`，`auth login`（PAT / 浏览器 OAuth / 扫码）与 `auth logout` 的写凭证动作与刷新共用同一把站点锁，均在锁内重读后再写
    -   安装/升级：`npm i -g https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.2.6/msy-x-cli-0.2.6.tgz`（tag `msyx-v0.2.6` 已推送，由 CI 产出 tgz 并挂 GitHub Release）。0.2.5 及更早版本「登录能成功、自动刷新必然失败只能重新登录」，建议升级

## v2.7.9 (2026-11-23)

-   **透视表导出：表头与合计行重构（对外有变化）**
    -   背景：客户导出透视表后在 Excel 里得到 2 行表头（第 1 行透视值、第 2 行行维度名 + 指标名），手工拍平/合并后出现「集团压在月份上、后面像整体左移一列」；同时查实两处真缺陷，会让表头与数据列错位
    -   **CSV（含定时推送、Google Sheets 追加）改为单行表头**，与非透视 CSV 终于一致：数据列 = 各级透视值用 ` - ` 连接后接指标 label（`今麦郎 - 市场份额`，两级为 `今麦郎 - 包装水 - 市场份额`；`metricsAsRows` 时只有透视值），行合计列 = `Total - <指标>`，行维度列沿用字段 label
    -   **XLSX 改为多行表头 + 真合并单元格**：透视维度名单独一行横跨所有数据列、行维度名纵向合并、透视值按连续段横向合并；打开即标准透视表头，不再需要手工拍平。顺带修复「XLSX 表头样式在 commit 之后设置、实际从未写入文件」的问题
    -   修复表头错位根因：SQL 透视路径的取值列改为一次不可变排序后同时驱动表头与数据列（原为原地排序，表头与数据列可能不同序）；缺透视值时补占位单元格、表头行数固定，杜绝「表头行比数据列短」；水平合并改为按表头前缀的连续等值段计算，不再信任分组总数，避免合并区间相交导致导出 500
    -   导出补「列合计」行：开启列合计的图表，CSV 与 XLSX 在数据行后追加合计行（首列 `Total`，数据列取列合计，行合计列留空；`metricsAsRows` 每指标一行）；此前合计值只在页面上可见、导出拿不到
    -   修复表格视图列合计行整体右移：合计值此前用透视列全下标取值（宽度只有数据列数），导致数字落到行维度列下、末几列空白
    -   防护：把透视表的**最后一个可见行维度**也隐藏时，数据层抛可读的 `ParameterError`（原本在 retrofit 深处抛 `UnexpectedIndexError` 且难理解），列配置里该维度的隐藏开关置灰并给出中英文提示
    -   **兼容性注意**：按行号解析透视 CSV 的老脚本/老模板需调整（表头由 2 行变 1 行，且列名格式为 `<透视值> - <指标>`）；数据行内容与列顺序不变。XLSX 因增加透视维度名行，表头块由 2 行变 3 行

-   **CLI 内容同步（as-code）：跨环境覆盖看板失败的根因修复（对外有变化）**
    -   修复「跨环境覆盖看板时 `upload` 报 `Something went wrong`（500）」的根因：`resolveDashboardTabs` 先按 uuid、再按 slug 兜底匹配。当两个环境的 Tab slug 发生漂移（源环境中间插入新 Tab，后续 slug 整体后移）时，源环境某个 Tab 按 slug 兜底命中的既有 Tab uuid，可能正是另一个源 Tab 自带的 uuid，导致两个 Tab 解析成同一个 uuid，下游 promote diff 抛异常、上传整体 500。现让强 uuid 匹配先占位，slug 兜底若命中已被占用的 uuid 则降级为新 Tab 并给出警告；仅 slug 漂移的 Tab 仍保留原 uuid，常规改名不受影响
    -   修复 `download` 分页时「关联图表静默丢失」：下载看板按 `MAX_DOWNLOADS_AS_CODE`（默认 100）分页，图表 slug 归集原先每页覆盖一次，只有最后一页的图表被收集；看板超过一页时，前几页看板后续会被 `upload --include-charts` 盖成空 tile。现改为跨页累加
    -   修复上传统计「同一资源被数两遍」：看板 upsert 响应会把该看板的全部图表与空间以 `no changes` 回报，此前被叠加进计数，出现 `charts created: 58` 与 `charts skipped: 58` 并存的误导输出。现每个上传阶段只统计自己那类资源，仅额外保留「空间被创建」的可见性
    -   服务端 warnings 不再被静默丢弃：Tile 图表缺失、`ownerEmail` 无效等提示此前只存在于响应体，CLI 只读 action 计数。现在逐条打印；`PromotionChanges` 同时补上可选的 `warnings` 字段
    -   注意：CLI 侧两处修复（分页累加、统计与 warnings）需更新 CLI 到 `cli-v2.2.2`；服务端 Tab uuid 修复随主站镜像生效

## v2.7.8 (2026-11-20)

-   **看板整体导出（新功能）**
    -   背景：客户在原平台有「一键下载整个看板全部数据」的高频功能；本次在看板页恢复导出入口，CSV 与 XLSX 双格式落地，产物形态对齐客户样例——zip 内**每个 Tab 一个 xlsx**，每个 xlsx 内**每个图一个 sheet**
    -   产物边界：无 Tab 看板或只导出一个 Tab 时直接给单个 .xlsx（不再套 zip）；CSV 只有一张图有数据时直接给 .csv，多份才打 zip；空产物（筛选后无数据/合不出 sheet）统一报可本地化错误，不再产出空 zip
    -   命名：XLSX sheet 名、zip 内文件名与失败提示一律优先用 tile 自定义标题（为空才回退图表名），避免出现与看板对不上的「Copy of …」；sheet/zip 条目名去重改为大小写不敏感并剥首尾空白/单引号（符合 Excel 规范，避免解压互相覆盖）
    -   导出弹窗：与图表「导出数据」同一套控件（选项卡 → 文件格式 CSV/XLSX → 值 格式化/原始 → 行数限制 表格/所有/自定义），限制项按 ChangeCsvResults 权限展示；CSV 改走 `POST /dashboards/:uuid/exports` 并支持选择 Tab（与 XLSX 共用同一份选择）；图片页签仅在实例启用 headless browser 时出现
    -   Tab 筛选器生效：导出按「全局 + 该 Tab」筛选器合并后生效并按 tile 收敛（与页面查询一致），解决「导出数据看不出属于哪个时间/类目」的问题；每张表行首追加筛选器常量列（列名=筛选器名，值=该 Tab 生效取值，按界面语言格式化），CSV 与 XLSX 行为一致；SQL 图表 tile 同样按 Tab 过滤
    -   布局收口：移除「XLSX 输出」三选一布局选项，固定「每个 Tab 一个文件（ZIP）」（该选项从未上线，无需兼容）；合并工作簿保留合并单元格、冻结窗格与筛选设置
    -   定时交付：看板定期交付复用同一导出链路，邮件附件按产物真实扩展名处理 zip，无 Tab 磁贴按界面语言显示「未分组」
    -   失败不再静默：逐图记录导出失败的图表清单并写进 job 完成行，交付渠道（邮件/Teams 等）展示失败图表名；进度写入 job details（done/total/当前 Tab/当前图），前端轮询并实时刷新 toast
    -   护栏与性能：手动导出受累计行数额度约束（`DASHBOARD_EXPORT_MAX_TOTAL_ROWS`，默认 50 万行，超限整次失败并清理中间文件；定时交付保持原有截断语义并透传 truncated 标记）；导出任务专属超时 `SCHEDULER_EXPORT_JOB_TIMEOUT`（默认 30 分钟）；逐 tile 并发限流、流式 zip 打包与压缩级别调优、合并工作簿跳过 S3 往返（keepTempFile），80MB 级 xlsx 的看板可稳定完成
    -   边界修复一批：zip 上传 ENOENT 竞态（下载页签固定显示 .xlsx）、CSV zip 写入失败不再让任务永久挂起、临时文件定时清理补 catch 避免 unhandled rejection、XLSX 布局默认值污染、失败图表提示用图表名、模板行尾统一 CRLF
-   **CLI 内容同步（as-code）：SQL 图表下载省略空描述**
    -   `SqlChart.description` 库内可空，此前 `download` 会原样写出 `description: null`（不影响可用性但 YAML 不干净）；现下载无描述时省略该字段，上传缺省回写 null 保持库内语义，lint schema 接受 `description: null`；随 CLI 2.2.1 发布
-   **构建稳定性（内部）**
    -   backend 生产构建排除测试文件；common/frontend/backend 构建与 typecheck 提高 Node 堆，避免 Docker 构建 OOM

## v2.7.7 (2026-11-20)

-   **CLI 内容同步（as-code）：下载/上传链路修复**
    -   修复 `download` 写出非法 null 导致「lint 报错 + upload 失败」：看板 `config`、图表/看板 `description` 在库内为可空列，老内容取到 NULL 时曾原样写进 YAML；现归一为字段缺省，新下载不再产出 `config: null`
    -   修复「看板含 Tab 级筛选器时 lint 能过、upload 400」：下载端按可移植设计剥掉规则 `id`，而上传的运行时校验把 `id` 当必填，请求在校验层就被拒；现让上传的 `tabs`/`config` 走与 `filters`/`tiles` 相同的宽松处理，`config: null` 也归一为缺省
    -   修复图表上传拒绝 `dashboardSlug: null`：lint schema 本就允许该写法（图表不属看板），上传类型只接受字符串，形成「lint 绿、上传 400」；现上传接受并归一为缺省
    -   存量 YAML 无需修改：lint 与上传都容忍旧的 `config: null` / `description: null`
    -   注意：lint 用的 schema 编译进 CLI bundle，要拿到 lint 侧修复需更新 CLI 版本
-   **CLI 内容同步：Tab 级联引用可移植**
    -   修复筛选器跨 Tab 级联字段 `parentTabUuid` 在下载时未转 slug、上传时未转回 uuid，导致跨环境同步后级联引用悬空；现在导出/导入双向转译，跨环境同步后级联仍成立
    -   新增可读别名 `parentTabSlug`：上传两个名字都认（同时存在以 `parentTabUuid` 为准，别名消费后不落库），`download` 仍只输出 `parentTabUuid`，存量文件与旧后端不受影响；lint schema 两种写法都接受
-   **CLI 内容同步：看板负责人可按邮箱同步**
    -   `ownerEmail` 此前只导出、上传被忽略；现在上传按邮箱在当前组织解析成员并设为看板负责人（创建与更新两条路径），邮箱不存在时给警告并跳过，不阻断上传；负责人未变化不重复写
-   **CLI 内容同步：字段静默吞掉的问题收敛**
    -   `verified`：本 fork 无内容校验功能，该字段不往返；上传遇到时明确提示 `Ignored verified: content verification is not available on this instance`（看板走响应 warnings，图表走服务端日志），不再静默忽略
-   **CLI 内容同步：能力覆盖回归**
    -   新增覆盖矩阵文档 `docs/cli/as-code-coverage.md`：按 CHANGELOG 盘点看板/图表/筛选器哪些能力可往返、哪些转译后往返、哪些不进 as-code
    -   补三层回归测试：字段往返（筛选器分组/范围/级联、表格分组/分页/排序、冻结列/列宽/条件格式）、lint schema、上传运行时校验；并补看板 YAML 说明（筛选器与图表能力、null 口径、`parentTabSlug` 别名）

## v2.7.6 (2026-11-19)

-   **看板颜色同步：根因修复后重新合入（重要）**
    -   背景：该功能在 v2.7.5 期间回退到 v2.7.4 行为（切调色板后部分系列取不到色板色、同图撞色）；v2.7.6 修复根因后恢复，色板规格收敛为 14 色
    -   根因一（同图出现两条一样的线）：`visibleColorKeys` 把**不渲染的历史透视系列**也算进容量——看板实测 `visibleKeys = 147` 而真正渲染只有十几条（147 个 key 里混着「(永叔公)290g土磨坊麻油白腐乳」这类与当前过滤矛盾的历史品种）。147 个 key 吃光 20 色板与扩展变体后落进「只要求不重复」的兜底，产出 `#ebec13` / `#eceb13`（RGB 相距 1.4）这类肉眼同色的线
    -   根因二（"蓝色太接近 / 紫色太接近"）：色差用 RGB 欧氏距离，与人眼脱节——`#00FF00/#00FF40` 是 ΔE00 2.52 却 RGB 64，阈值 45/60 全部放过；`expandPalette` 的同色相明暗变体（ΔE00 2.5–13）也被当成"分得开"
    -   根因三：`hueCandidateAt` 第 12 个候选是 12×30°=360° 回绕，与基色 ΔE00 只有 2.1–4.1，且不同基色会收敛到同一格（`#ECEC13` 同时是 `#FFFF00` 第 12 与 `#8000FF` 第 5 个候选）
    -   修复一：`collectVisibleColorKeys` 只统计真正渲染的系列（过滤 `isFilteredOut`），`pivotDetails` 去重；DEV 下 `window.__msyColorSync` 暴露 `renderedSeriesCount` / `skippedFilteredOutCount`，容量口径漂移会告警
    -   修复二：`colorDifference` 换 CIEDE2000（导出签名不变，hex→Lab 缓存），阈值 45/60 → ΔE00 12/15；主题色段改两趟（先取与已用色 ΔE ≥ 12 的色板色，无解才退回任一无重复色板色），容量内仍只出色板原色
    -   修复三：`expandPalette` 每基色变体 4→2 且色相错开；`hueCandidateAt` 去掉 360° 回绕；兜底改 216 网格 max-min + 阶梯阈值（<40→12、40–79→8、≥80→5），**永不返回 ΔE < 5**
    -   色板规格统一：除「图表默认」（ECharts 原生 9 色）外，其余预设一律 **14 色** = 12 色系各 1 + 黑 + 灰（「一个色系一个」的物理上限；20 色必然同族重复），数据矩阵两两 ΔE00 ≥ 20.0；各预设旧 20 色登记进 `legacyColors`
    -   旧看板迁移：新增 `reconcileColorPalette`，读路径把命中 `legacyColors` 的已保存色板换成当前色值（保存后落库），否则换了色值老看板仍画旧色
    -   范围：标准图表 / 饼图 / 自定义图表（Vega-Lite）跨图、跨 Tab 同系列同色；SQL 图表不参与；同步范围仍由「选择图表」白名单决定
    -   已知边界：单图系列数 > 14 时超出部分用生成色（与色板任意色 ΔE00 ≥ 12，但不是色板原色），且该图不再与其它图共享同名色（本图可读性优先）
    -   测试：`palettePresets.test.ts`（14 色规格、色族上限、ΔE 闸门、legacy 对账）、`hashColorAssignment.test.ts`（147/240 系列回归、两趟色板、确定性）、`collectVisibleColorKeys.test.ts`（147→14）

## v2.7.5 (2026-11-18)

-   **内置 MCP：修复扫码登录在多副本下失效（重要）**
    -   现象：`msy-x auth login --qr` 手机扫码后约 50% 概率报 `Invalid Code`（`The code "XXXX-XXXX" is not valid.`），或换 token 时报 `invalid_grant`
    -   根因：RFC 8628 设备码会话此前存在 `oauthRouter` 的**进程内存 Map** 里，代码注释假设「后端单实例」；实际生产 `lightdash` / `lightdash-internal` 均为 `replicas: 2` + headless Service，CLI 的 `POST /device` 与手机的 `GET /device/activate` 会落到不同 pod，查不到 code。CLI 与手机浏览器无共同 cookie，粘滞会话无法解决
    -   修复：新增迁移 `oauth2_device_codes` 表，设备码会话改存 Postgres，四个端点全部走共享存储；`expires_at` 用 `TIMESTAMPTZ` 与 `now()` 比较，避免无时区列在非 UTC 会话时区下误判过期
    -   顺带收紧：批准/拒绝改为原子 `UPDATE ... WHERE status='pending' AND expires_at > now()`（并发双批准只成功一次）；换 token 改为先原子标 `consumed` 再签发（先消费后签发阶段失败会回退为 `authorized` 并返回 500 `server_error`，下一轮轮询可重试，无需重新扫码）；四个设备码 handler 补 try/catch → `next(error)`（Express 4 不会自动转发 async 拒绝，DB 异常此前会让请求悬挂而非 500）；`user_code` 由 DB UNIQUE 约束并冲突重试
    -   已知限制：`POST /device` 与 `/device/token` **无限流**，仅靠跨副本共享的「进行中会话 ≤ 1 万」全局上限（超出 429），建议入口网关按 IP 限速；`deleteExpiredDeviceCodes` 无批量上限（积压时单请求承担一次大 DELETE），列入后续工作
    -   部署注意：**先执行迁移再滚镜像**（新旧版本可共存，旧 pod 仍走内存，重启即丢）；迁移需在品牌站与内部站两个库各跑一次
-   **命令行工具（msy-x-cli）**
    -   设备码流程健壮性：`interval` 缺失/非法时回退 5s（此前 `NaN` 会退化成 0ms 热轮询）；`expires_in` 缺失时回退 10 分钟；`invalid_grant` 单独映射为「设备码无效或已过期」；5xx / 非 JSON 响应 / 网络抖动不再直接判终态，而是在 deadline 内继续轮询（网络类超时退 6，服务端类退 3）；`POST /device` 返回 404 时明确提示「站点不支持扫码登录（镜像需 ≥ 2.7.5）」，429 提示稍后重试
    -   `doctor --remote` 新增 `device-flow` 探测项：用未注册 client_id 探 `POST /device`，`400 unauthorized_client` 视为端点就绪，404 判 fail 并提示镜像版本要求
-   **发版脚本**
    -   `scripts/bump-workspace-version.mjs` 跳过 `packages/msy-x-cli`：该包独立发版（`pnpm bump-msyx`），此前被主站版本连带 bump 成 `2.7.4`，与 `src/lib/version.ts` 的 `CLI_VERSION` 脱节
-   **设备码确认页中文化与登录方式提示**
    -   确认页（终端登录确认）、授权页、成功/失败提示页全部中文化；协议错误码（如 `invalid_grant`）保持英文，CLI 依赖它们
    -   确认页验证码下方按站点显示登录方式提示，三层判定：OIDC 端点域名关键词（IdP 直连）→ 内置自建 SSO 映射（线上品牌 `brandct.com` → 微信、品牌预发 `brand.pre.banmahui.cn` → 微信、内部平台 `admin.banmahui.cn` → 钉钉）→ 通用扫码提示；默认零配置，`LOGIN_HINT_WECHAT_DOMAINS` / `LOGIN_HINT_DINGTALK_DOMAINS` 可覆盖
    -   排查结论沉淀：微信内置 webview 的 session cookie 会在 OIDC 跨站跳转链上随机丢失，点「允许」时报 401，不能作为可靠的确认入口；引导用 PC 浏览器或移动端系统浏览器打开 `verification_uri_complete`
    -   测试：`oauthRouter` 14 个用例 + `resolveDeviceLoginHint` 10 个单测
-   **文档**
    -   `docs/cli/msy-x-cli-design.md` 补 §6.4 设备码（扫码）登录契约（端点、会话存储、有效期、失败语义、部署前提）与 `device-flow` 探测说明；补充确认页文案/登录提示机制与微信 webview 已知限制

## v2.7.4 (2026-11-17)

-   **内置 MCP：修复查询工具判别键丢失（重要）**
    -   `run_metric_query` / `search_field_values` 此前会必然失败：MCP 兼容层为了客户端友好把 AI schema 的 `type` 判别键从下发的 inputSchema 剥掉，但这两个工具的 handler 复用共享实现、又用含必填 `type` 的原始 schema 二次解析
    -   修复方式：透传前补回判别键（新增 `withToolDiscriminator`），并加回归测试与源码级守门；`customMetrics` / `tableCalculations` / `filters` 等可空字段不受影响
    -   影响：升级后这两个工具恢复可用；未升级的镜像上 `msy-x query flat` / `values` 仍会报 `Invalid literal value`（CLI 已给出明确提示，`doctor --remote` 可直接探测）
-   **看板颜色同步：同图重复色修复**
    -   根因一：候选色用尽后兜底会**返回冲突色**——调色板 9 色 + 扩展色之后是固定 +30° 色相轮转，只能产生 12 个色相，第 13 次绕回；看板已占色较多时（`MIN_COLOR_DIFF=45` 下几乎全冲突）循环耗尽直接返回上一轮颜色，不同系列拿到同一个色值（实测 known=60 时 15 系列仅 7 种颜色）
    -   根因二：标准图渲染期只查「看板级色表」，未命中直接走 `getHashColor` 取模（9 色板对 15 系列必然撞，实测仅 5–6 种），且要等布局副作用注册后才纠正
    -   修复：候选色第 13 个起改用黄金角扩色相空间并轻微摆动饱和度/亮度，且**唯一性优先**（不再返回已用色）；标准图改为在渲染期用 `appendUnknownHashColors` 按**本图可见集**避让，已保存系列仍沿用看板映射
    -   阈值分层：主题色板仍按 45 使用（≤9 系列的小图颜色逐项不变），生成色（扩展色/色相旋转）改用 60——实测扩展 45 色最小间距只有 17.5，同色相明暗变体视觉上仍像同一个色
    -   容量保护：60 的有效容量约 16–19 色，看板已用色超过 20 时自动降级回 45，避免候选提前耗尽反而产出近似色（实测 known=30 时首图色差由 29 回升到 ≈45）
    -   已知限制：看板级色表是「整块看板避让」，图很多时（几十个运行期系列）单图色差仍会被挤到 15–35；根治需改为「只避让同图共现的邻居」并保持同名同色，属于后续独立改动
-   **看板**
    -   修复：筛选器「无值隐藏图表」触发后仍残留隐藏提示条
-   **扫码登录（OAuth 设备码流程）**
    -   后端新增 RFC 8628 设备码端点：`POST /api/v1/oauth/device` 申请 `device_code` + `user_code`；`GET/POST /api/v1/oauth/device/activate` 手机确认页（需登录态）；`POST /api/v1/oauth/device/token` 轮询换 token（含 refresh_token）
    -   设备会话内存存储，上限 1 万条、随申请清扫过期（10 分钟 TTL）；迁移预注册 `msy-x-cli` 公开客户端（`scope=mcp:read`，幂等插入）
    -   **现有 `authorize` / `token` / `introspect` / DCR 流程零改动**：浏览器授权与扫码并存
    -   CLI：`msy-x auth login --qr` 在终端打印二维码，手机（微信/相机）扫码确认即完成登录，凭证与浏览器 OAuth 同构、refresh 复用；**WSL2 且未配置 `$BROWSER` 时自动降级为扫码**并在 stderr 提示；`openBrowser` 优先读 `$BROWSER`（如 wslview）
-   **命令行工具**
    -   新增仓库内包 `msy-x-cli`（MCP 命令行客户端，独立发版，不进主站镜像）：当前 0.1.1，含 OAuth（DCR + PKCE + 扫码）/ PAT 登录、35 个任务化命令、`doctor` 自检与能力探测、`verified`、`--verbose` 请求日志；已发布到 CDN `msy-x/cli/msy-x-cli/0.1.1/`
    -   豆包 Plugin 增加 CLI 连接器通道（`com.doubao/cli.json` + 技能说明 + 发布前自检规则）
    -   dbt CLI（`lightdash`）已单独发版 2.2.0：新增 `sql`、`run-chart`、`warehouse-catalog`、`config` 四件套与 `export-chart-image`
-   **文档**
    -   新增 `docs/cli/msy-x-cli-design.md` 与 `docs/cli/msy-x-cli-usage.md`（对外自包含），内部发版与 CDN 基线见 `docs/cli/msy-x-cli-dev-plan.md`

## v2.7.3 (2026-11-12)

-   **看板筛选器：无值隐藏图表（hideTilesWhenEmpty）**
    -   规则级开关：筛选器无值时隐藏依赖它的磁贴；未开启该开关的看板行为完全不变（含 as-code 往返、引用检查与审计）
    -   审计与还原白名单、导出路径加固；补 as-code round-trip 与组件回归测试
-   **日期可选范围约束（延续 v2.7.2 能力）**
    -   数据可用日放开为规则级配置 `dataAvailableFromDay`（缺省 4 号，1–28 校验）：前端展示 / 钳制 / 校验与后端定时推送解析共用同一配置
    -   单值月份「是」接入可选范围约束（与「在之间」同构互斥）；动态默认改为可配置「N 个可用月前」
    -   动态模式默认开启「按数据更新限制最晚」；约束编辑器 UI 收敛（模式 Radio 上提、单位改静态后缀、tooltip 联动 `{{day}}`）
-   **CLI（dbt / 内容同步）**
    -   补齐 6 个命令：`sql`、`run-chart`、`warehouse-catalog`、`config set-project` / `list-projects` / `get-project` / `unset-project`
    -   新增 `export-chart-image`（REST + CLI）：把已部署图表导出为 PNG
-   **修复**
    -   ⓘ 帮助图标不可见（MantineIcon 传 `dimmed` 时把字面量写进 svg stroke，非法颜色导致图标空白）
    -   月份「是」默认值缺少分节标题；数据可用日相关 tooltip 未跟随输入值联动；说明文案颜色与开关行不对齐
-   **文档**
    -   新增仓库提交信息规范（`.agents/rules/commits.md`）

## v2.7.2 (2026-11-11)

-   **看板筛选器：日期可选范围约束（近 N 个整月滚动窗口）**
    -   「在之间」日期筛选器（月粒度）新增可选范围约束：最早可选＝最近 N 个整月（N 可配置 1–120，默认 12），最晚可选＝最近可用整月（4 号数据可用规则）；约束随数据更新逐月自动滚动，月历中范围外月份置灰，不再出现「选了没数据的月份」
    -   配置按默认值模式互斥：动态日期模式仅显示「按数据更新限制最早/最晚」跟随配置；固定日期模式仅显示静态最早/最晚日期——跨模式字段混用在保存时自动清理，杜绝查询口径错乱
    -   字段归属隔离：运行时按模式消费边界，保存剥离跨模式残留；URL / 分享链接覆盖不再丢失动态默认配置
    -   保存期校验：滚动下限缺最晚边界拒绝保存、固定默认值越界拦截、动态默认采用从宽口径（每月 1–3 号不再误拦标准动态默认）
    -   跨 tab 筛选器关联：取值同步按接收方自身窗口钳制后写回，不同筛选器互不干扰、越界值不交叉泄露；重复同步不触发多余取数
    -   操作日志 / as-code / swagger 生成物已同步新字段
-   **图表：基准线圆点跟随粗细**
    -   勾选「显示符号」的基准线，数据点圆点直径＝2 倍线宽（min 6），粗细调整时圆点同步放大；仅基准线系列生效，普通系列不变
-   **修复**
    -   timestamp 类型区间钳制保留时间部分，不再截断成日期
    -   NOT_IN_BETWEEN 不做可选范围校验（排除语义不钳制）
    -   跨 tab 同步：先按接收方边界钳制再剥离动态默认，钳制不再失效
    -   约束编辑器 UI：最早/最晚开关文案区分（按数据更新限制最早/最晚）、tooltip 折行限宽 280、动态状态内联小字（动态：xx – xx）、N 输入框缩小（44×26）、分区空白收紧
-   **内置 MCP**
    -   查询工具返回行扁平化（v1 对齐，明细见 `CHANGELOG-mcp.md`）
-   **文档**
    -   新增 `docs/features/tab-date-range-constraint.md`（方案与决策记录）；v3 上游评估文档目录

## v2.7.1 (2026-11-10)

-   **内置 MCP：受控角色权限层对齐 v1 独立包**（`feat/mcp-unified-backend`，默认关闭，开启见 `docs/mcp/mcp-builtin-deploy.md` §7）
    -   查询预检：explore 不可查时按「受控角色 / 非受控角色」两套中文文案拒绝（含授权服务不可用、查看者不支持临时查询等四类原因）；5 分钟分类缓存 + 阻断路径绕缓存重查，进程内直调（clientUse 诊断走 DashboardService，不再 HTTP）
    -   强制看板模式（`MCP_DASHBOARD_STRICT`，默认 false）：查数工具必须解析出已验证的看板上下文（显式 uuid 归属校验 / 唯一关联看板自动解析 / 多候选要求选择），五类结构化阻断 payload 与 v1 逐字一致；`MCP_DASHBOARD_CONTACT` 自定义联系文案
    -   行级口径：guard / 看板自身的 uuid・slug・name 传入查询执行，dbt `sql_filter` 引用看板 slug 的行级权限不再按 NA 跳过；非 strict 下 explore 需要看板上下文时同样自动解析（对齐 v1）
    -   `get_my_access`：每项目新增 `clientUse` 诊断（scopeApplied/restrictedRole/status/effectiveProjectRole/reason，不含看板清单/手机号），顶层暴露 `dashboardStrict` / `dashboardContact`；受控角色「查不到表」文案不再误报「表不存在」
    -   覆盖工具：run_metric_query / run_semantic_metric_query / search_field_values / run_saved_chart / run_dashboard_tiles（预检 + 门控 + 上下文传递），只读图表看板工具（看板类 403/404 结构化映射）
    -   工程：模块级缓存加 1000 条上限；独立评审交叉验证（文案逐字一致）；新增 64 例单测；CI/镜像无需改动，预发 compose 已补变量

## v2.7.0 (2026-11-10)

> 累积 v2.6.6 ~ v2.6.9 与 v2.7.0 同批发布，生产以 v2.7.0 为落点（v2.6.8-test.x 为预发测试版本）。MCP 包级变更明细见 `CHANGELOG-mcp.md`，此处只收产品级条目。

-   **内置 MCP 服务（v2）正式可用**
    -   统一 MCP 服务内置主站：`/api/v1/mcp` 单端点提供全部 26 个工具（目录 / 语义查询 / 看板 / 图表 / 内容等），`MCP_ENABLED=true` 即启用，`false` 可单独关停回滚
    -   认证二选一：Personal Access Token 或 OAuth（含 scope 校验）；无状态项目上下文 + 显式项目覆盖 + 路由级 scope 门控
    -   安全修复（上线审查 M1/M3/M2）：authorize 强制客户端 scope、GET SSE 门控；OAuth grant 改为 scope 交集而非整体拒绝；`prompts/list` 改经 `server.registerPrompt` 配置表单修复
    -   默认项目四级回退链：调用方不传项目时按用户上下文回退到唯一项目
    -   修复 oauth2_clients scopes 迁移在 PostgreSQL 上的操作符解析错误（`migrate:latest` 必失败，改用 `array_append`）
-   **图表：指标基准线系列修复**（含 v2.6.6 / v2.6.7 已上线部分 + 本次补修）
    -   渲染层形态归一：逐值 / 哨兵系列一律坍缩为一条参考线，多条基准线相互独立；基准线退出图例、不参与堆叠
    -   看板与编辑页一致：改名、自定义色、隐藏指标名、值标签等组级视觉属性在看板重建系列时全部携带，不再出现「编辑页正常、看板回落原始指标 ID / 丢值标签」
    -   勾选「作为基准线」时重置并隐藏「隐藏指标名」（合并参考线标签恒为指标名）；系列面板基准线组固定分组布局，改名行不再跳位
    -   tooltip 行序：值排序开启时按**当前 x 点**的数值排序（此前按全部 x 值总和的全局顺序），基准线参与排序
-   **探索页性能**
    -   面板开合导致的组件重挂不再触发后台重查（`refetchOnMount` 关闭）；自动查询加 300ms 去抖，连续编辑只发最后一次请求；手动 Run 不受影响
-   **修复**
    -   未安装 GitHub App 的组织打开探索页不再报 404（`/api/v1/github/config` 未安装时正常返回 `enabled: false`）
-   **工程**
    -   `.agents/` 协作规则补全：分支模型、聚焦测试结案规则、跨层 bug 排障路径

## v2.6.5 (2026-11-06)

-   **折线图：指标基准线**
    -   指标可勾选「作为基准线」：加粗渲染（线宽/实线虚线可调）、隐藏符号、层级高于普通系列，并完全退出图例（tooltip 保留数值）；仅折线/面积图生效，切换为柱状/散点后自动恢复普通系列
    -   layout 新增 `baselineFieldIds` / `baselineStyle`（可选、向后兼容），chart-as-code 生成物已同步
    -   分组产生的多条基准线按 x 轴合并为一条，系列面板不再显示哨兵前缀；基准线支持数据点符号配置
    -   分组系列名可隐藏指标名，分组标题展示分组维度——「销售额市占率（按 产品名称 分组）」
-   **图表错误诊断（P0）**
    -   图表打不开时不再只显示一句后端英文原文：中文摘要点名失效字段，附图表类型与分组字段清单（失效标红 + origin 徽标），技术详情收进折叠区
    -   看板 tile 同步展示紧凑摘要与弹窗详情；embed/minimal（定时截图/邮件）门控下不渲染字段清单
    -   类型门控：权限 / 404 / 限额 / 缺参数错误不展示字段清单，避免泄露 schema
    -   附带修复：explore 加载失败时错误被丢弃导致看板永久骨架屏，现显示真实错误
-   **表格图**
    -   新增「表头悬停显示字段描述」图表级开关
    -   修复列配置（列名/隐藏/冻结/宽度）被误清空并落库的问题
-   **筛选器**
    -   下拉框新增「添加所有匹配项」与「清空」操作
-   **工程**
    -   新增 `.agents/` 协作规则：聚焦测试纪律与多 agent 派发/验收流程

## v2.6.4 (2026-11-05)

-   **看板导出：按 Tab 分工作簿**
    -   XLSX 支持按 Tab 分工作簿（ZIP 内每个 Tab 一个 xlsx）；CSV 导出同样支持选择 Tab，与 XLSX 共用同一份选择
    -   恢复看板导出入口，按实例能力隐藏图片页签；SQL 图表 tile 按 Tab 过滤
-   **定时交付**
    -   定期交付表单新增「按 Tab 分工作簿（ZIP）」选项；sheet 名去重并补截断标记
-   **稳定性与性能**
    -   看板导出真正限流、zip 打包改流式；合并布局改读本地中间文件不再回拉 S3；透视 xlsx 支持 keepTempFile
    -   合并工作簿保留合并单元格、冻结窗格与筛选设置
    -   记录导出中失败的图表并在交付渠道展示失败清单（提示带图表名），不再静默丢弃
    -   修复 XLSX 布局默认值污染与下载路径重复收口按 Tab 分工作簿

## v2.6.3 (2026-11-04)

> 累积同批发布的 v2.5.9 / v2.6.0 / v2.6.1 / v2.6.2 / v2.6.3，生产以 v2.6.3 为落点，中间版本未单独上线。

-   **稳定性：导出不再把服务搞挂**
    -   结果分页读的连接泄漏：`body.pipe(createGunzip())` 被 `destroy()` 时只断开解压流，S3 源响应继续挂着（默认 30 分钟），每翻一页泄漏一个 OSS 连接；攒满 Node 默认的 50 个 socket 后所有 S3 请求排队，表现为"查询转圈、重启就好、几小时后复发"。现在解压流销毁时一并销毁源流，并把源流错误转发给读侧
    -   截断导出（`streamJsonlData` 只 `close()` 不销毁源流）与 SQL runner 流式结果接口（`pipe(res)` 在客户端断开后不清理）的同类泄漏
    -   上传失败不再杀死进程：上传流补 `error` 监听（此前会成为未捕获异常直接退出）；失败时中止分片上传、销毁 gzip 流，不再留半截对象
    -   `finally` 里的 `close()` / `sshTunnel.disconnect()` 加 catch，避免 `unhandledRejection` 终止进程
-   **导出内存：100 万行不再 OOMKilled**
    -   CSV 导出改为 `pipeline` 真背压：写端（S3 上传）满时暂停读取结果文件，内存不再随行数线性增长
    -   关键修正：`@aws-sdk/lib-storage` 只在 `done()` 时才读 `params.Body`，而导出是"先写完整份再 close"，因此上传改为**开始写入时就启动**；否则背压会在 64 KB 处永久等待（实测：只写不消费的 PassThrough 在 114,688 字节处 `write()` 返回 false，`done()` 之后 200 ms 内被读空）
    -   透视导出按内存预算 `EXPORT_MAX_PIVOT_CELLS`（默认 200 万格，实测约 257 B/格）钳制，并按透视**输出列数**（受 `maxColumnLimit` 限制）计算，超出仍按既有 `truncated` 语义截断并提示
-   **兼容性**
    -   导出产物（CSV / XLSX）不再被 gzip：`RESULTS_JSONL_GZIP` 只作用于结果 JSONL，避免 `.csv` 对象带 `Content-Encoding: gzip` 时脚本 / Excel 拿到二进制；`.jsonl` 产物仍跟随该开关
-   **清理与健壮性**
    -   看板多文件导出的 `/tmp/<id>.zip`、透视 CSV 的临时文件补齐删除路径；`unlink` 失败只告警，不再产生未捕获拒绝
    -   背压等待不再每轮挂一个监听器（1M 行曾堆出上千个 error 监听）；去掉 Node 26 在输入 EOF 后调用会抛 `ERR_USE_AFTER_CLOSE` 的 `lineReader.pause()`
-   **工程**
    -   修掉 backend 自己的 eslint 规则报错（`no-throw-literal`）；`EXPORT_MAX_PIVOT_CELLS` 补进 docker-compose 白名单与导出文档
    -   新增回归用例：上传必须在 `close()` 之前启动、透视预算按输出列宽计算、sink 失败不挂死、gzip 与明文导出逐字节对拍

## v2.5.8 (2026-11-03)

-   **Bug 修复**
    -   查询超时改为**让数仓自己取消**：`statement_timeout` 与客户端 `query_timeout` 共用同一个 deadline。此前客户端超时只断开 socket，数仓上的 SQL 仍在跑，继续占用连接槽与实例查询内存（Hologres `HGERR_code 53200` 的成因）；`SET statement_timeout` 失败只告警，不影响查询
    -   MCP 轮询预算用尽时报「查询仍在运行、请不要重复提交」，而不是报失败（避免 agent 换写法重试，把同一条聚合叠成两三条查询）
-   **工程**
    -   新增 [`docs/ops/warehouse-query-cancel.md`](./docs/ops/warehouse-query-cancel.md)：机制、修复与配套运维动作

## v2.5.6 (2026-11-03)

-   **调优**
    -   结果中间文件（对象存储上的 JSONL）支持 gzip，开关 `RESULTS_JSONL_GZIP`（默认关闭）：17 列 10 万行 34 MB → 4 MB。只压中间文件，导出给用户的 CSV / XLSX 仍是明文，读取时自动解压，存量明文文件照常读
    -   非透视 XLSX 关闭共享字符串表、行改为数组写入：17 列 59.3 → 37.8 µs/行，70 万行约 41 秒 → 26 秒；单元格数值与数字格式不变
-   **稳定性**
    -   非透视 CSV 增加行数上限 `EXPORT_MAX_ROWS`（默认 100 万，与 `LIGHTDASH_QUERY_MAX_LIMIT` 一致）。命中上限时前端提示，文件名带 `incomplete_results-`，不会静默少数据
-   **工程**
    -   docker-compose 透传 `RESULTS_JSONL_GZIP`、`EXPORT_MAX_ROWS`（compose 用显式 environment 列表，不写进容器读不到）
    -   新增回归用例：gzip 与明文读取一致性、gzip / 明文导出 CSV 逐字节对比、截断产物为完整导出的前缀、XLSX 单元格值与 `numFmt`
    -   部署侧（k8s）：容器加资源上限、任务超时 20 分钟、日志级别降为 info、对象存储走内网。详见 [`docs/ops/csv-export-performance.md`](./docs/ops/csv-export-performance.md)

## v2.5.5 (2026-11-03)

-   **调优**
    -   导出时不再为每个单元格重建数字 / 日期格式化器：数值格 18–33 µs → 0.7–1.7 µs，带时区的日期格 52–58 µs → 2.5 µs。20 列数据整行 288 → 22 µs（约 13 倍）；13.5 万行仅格式化这一段约 39 秒 → 3 秒，70 万行约 202 秒 → 15 秒
    -   金额、百分比等格式表达式按内容缓存（XLSX 每个单元格都会调用）：货币格约 70 µs → 2 µs
    -   透视表导出 CSV 改为边读边写，去掉整串字符串与两次整体复制，峰值内存降 50–70%；透视 XLSX 改为流式写盘，列宽由扫全表改为采样
-   **Bug 修复**
    -   导出不再无限转圈：查询与任务轮询加 20 分钟上限，超时给出提示；导出提示显示已处理秒数
    -   导出完成但拿不到文件地址时明确报错（此前静默失败）
    -   看板筛选器新增「不可清空」配置，删除「按类目筛选器配置」入口
    -   筛选器 popover 不再自动聚焦取值控件，避免一打开就展开取值下拉
    -   筛选器「应用」按钮在草稿未变化时也可点击（只关面板，不写数据）
    -   移动端与编辑态筛选器弹窗限高内滚，修复编辑弹窗无法滚动
-   **工程**
    -   导出产物一致性回测：数值格式 2852 组逐字节比对、7 个时区 × 21 个时间点、透视 CSV 全量对比
    -   重新生成 TSOA 产物与 as-code schema（新增 `clearable`）

## v2.5.2 ~ v2.5.4 (2026-11-02)

-   **新功能**
    -   跨 Tab 继承扩展到普通字段：`时间` / `区域` 这类各 Tab 分属不同模型表的同名列，按列名视为同一个筛选器，改一处其余 Tab 一起跟随（此前只有类目能继承）
    -   非类目筛选器可绑定父级类目：`集团` / `品牌` / `包装类型` / `商品名称` 等字段可以「跟随父级筛选器」，父级类目变化（含跨 Tab 继承）后按实际数据自动校正取值——有效值保留、无效值取候选、多选保留交集并补齐到原个数（商品 5 个仍是 5 个）
    -   自动校正可见：被自动调整的筛选器 pill 上显示魔法棒标记，悬浮可看被替换前的原值；用户手改 / 重置 / 进入编辑模式后标记消失
    -   表格列宽可拖拽：表头不再折行；编辑模式拖动列宽会随图表保存，列配置面板显示像素值并可一键重置（看板 / 查看模式宽度固定，不可拖）
    -   维度支持按自定义值顺序排序（业态排序）：排序面板新增「自定义」，候选值取自数据库实际取值，按排好的顺序出结果；空值位置仍单独可选，看板会保留配置
    -   看板筛选器父级绑定支持多级链：`类目` → `集团` → `品牌` → `商品` 可以逐级联动，不再只支持一层父子
-   **Bug 修复**
    -   修复非类目筛选器配置里仍展示「类目层级」，容易被误设导致该筛选器被当成类目（自动解析 / 同级继承 / 重置为首值）的问题；现在只对类目字段展示，其余字段改用「跟随父级筛选器」
    -   修复「跟随父级」场景下父级断链会把用户已选值清空的问题（现在保留原值）
    -   修复解析期间用户手改筛选器会被晚到的自动解析回滚（写回改为按筛选器 id 合并）
    -   修复编辑模式未作废在途解析、自动值可能被保存进看板定义
    -   修复自动解析写回在缓存命中时的竞态误拒（写回改回函数式更新）
    -   修复多级链里同字段多作用域导致环检测失效、改上级后下游不跟随
    -   修复列宽在「取消」或切换历史版本后仍残留拖拽结果的问题
-   **调优**
    -   自动解析只在打开的 Tab 执行，未激活 Tab 零请求；解析无变化时也会记录「已处理签名」，避免每次改筛选器 / 切 Tab 重复跑整条链
    -   「时间」这类普通字段的跨 Tab 继承保持零额外请求（只同步取值，切过去再解析）
-   **工程**
    -   看板上下文接口返回权限过滤前的 `associatedCount`（供 MCP 强制看板模式使用，详见 [`CHANGELOG-mcp.md`](./CHANGELOG-mcp.md)）
    -   OpenAPI 生成物重新对齐当前版本（此前停留在 2.1.7）
    -   版本号说明：2.5.1 之后曾误升到 2.6.0 并已回退，实际发版为 2.5.2 / 2.5.3 / 2.5.4，本日志不再出现 2.6.0

## v2.4.9 ~ v2.5.1 (2026-10-29)

-   **Bug 修复**
    -   修复移动端看板图表一直 loading：已拿到结果时不再被后台补数的 loading 挡住
    -   修复移动端 tabs / activeTab 未同步导致图表查询被永久禁用
    -   类目筛选器解析的兜底超时改为按作用域独立，避免一个筛选器超时把整页图表拖住
-   **调优**
    -   移动端看板筛选器与标签栏吸顶试做后在 2.5.1 回退，恢复原有布局与滚动表现

## v2.4.8 (2026-10-29)

-   **新功能**
    -   看板筛选器跨 Tab 继承：在一个 Tab 选定类目或时间后，切到其它 Tab 会自动沿用同一取值并参与过滤；原本「任何值」的筛选器被继承后会自动启用
    -   类目层级识别增强：同一套类目列冗余在多张模型表时，按类目层级或字段名识别为同一个筛选器，跨 Tab 的父子联动可以正常传递
    -   时间筛选器按形态继承：字段、比较方式与粒度（含「近 N 个月」这类相对时间、动态默认）一致时才继承；目标 Tab 若使用「最近可用月」等动态默认，继承后转为具体取值
-   **Bug 修复**
    -   修复跨表类目字段不一致导致「父级变了、子级不跟随」
    -   修复 Tab 类目联动时筛选值不生效、筛选器长时间显示「更新中」
    -   修复重置筛选器后生效状态与动态日期默认未还原、可能被后台联动覆盖的问题
-   **调优**
    -   只解析当前打开的 Tab：未打开的 Tab 不再后台预先查询，切换 Tab 明显更快（一次类目调整的查询量由十几个降到 3~4 个）
    -   类目联动只重算受影响的下级层级，上级不再重复查询

## v2.4.3 ~ v2.4.7 (2026-10-28)

-   **新功能**
    -   自定义图表（Vega-Lite）跟随看板同步颜色：写定的颜色、条件色、折线覆盖色与复合视图均参与同步，开启后由看板配色统一接管
    -   看板深度复制：复制看板时同时复制其中的图表与 SQL 图表（不再与原图共享），并正确处理标签页、筛选器与图表的归属关系；含权限校验与失败回滚
    -   看板滚动时筛选器与标签栏吸顶（参数行一并吸顶）
    -   添加筛选器时只展示当前标签页引用的数据集字段与 SQL 列
    -   查看模式下筛选器取值可跨标签页继承（初版）
    -   Markdown 卡片保留段落内换行
-   **Bug 修复**
    -   修复类目筛选器下级不跟随上级联动、首屏图表重复查询
    -   修复类目联动时查询条件丢失导致查不到数据
    -   修复看板上下文串项目导致行级权限失效
    -   修复自定义图表配色：调色板下拉打不开、同步后出现同色、排序与空值分类颜色、调色板变更后图例未刷新
    -   修复后端构建失败
-   **调优**
    -   图表资源与派生数据按需加载，首屏加载更快
-   **工程**
    -   包版本历经 2.4.3 ~ 2.4.7

## v2.3.6 ~ v2.4.2 (2026-10-23)

-   **新功能**
    -   客户使用模式（client-use 受限角色）内容可见性：空间范围统一为「看板驱动」口径，空间可见性改为「可见内容 + 祖先」
    -   补齐客户使用模式在空间 / 图表列表、搜索、热门、评论入口的 scope 过滤
    -   新增客户使用模式内容范围诊断（`useMyContentScope`）并补齐置顶内容过滤；白名单加缓存
    -   客户使用模式下限制 content-as-code 导出的看板 / 图表 / 空间
    -   类目筛选器重置与客户使用模式内容范围联动
-   **Bug 修复**
    -   修复客户使用模式空间查询 raw 数组绑定导致的 500
    -   修复类目筛选器被自动清空且无法恢复的回归；恢复 `disabled` 既有语义并区分「误清空」与「未配置」
    -   看板跑数改用服务端看板上下文，并补齐 SQL 图表权限校验
    -   收紧看板筛选器取值的 explore 白名单，并区分跨项目错误文案
-   **文档**
    -   新增 client-use 受限角色内容可见性设计说明（`docs/features/client-use-viewer-content-scope.md`）
    -   补充看板筛选器取值收紧的回滚方式说明
-   **工程**
    -   包版本历经 2.3.6 / 2.3.7 / 2.3.8 / 2.4.0 / 2.4.1 / 2.4.2

## v2.3.5 (2026-10-20)

-   **Bug 修复**
    -   修复 S3 CDN 公共下载链接未编码导致的 400 错误（`buildPublicDownloadUrl`）
-   **工程**
    -   Volta Node 版本更新至 26.12.0

## v2.3.4 (2026-10-15)

-   **调优**
    -   调整 DashboardTabs 组件样式与结构，优化展示效果

## v2.3.2 ~ v2.3.3 (2026-10-14)

-   **新功能**
    -   表格 / 透视表支持隐藏维度，优化透视表列配置
    -   条件格式化：补充数值解析与比较逻辑；支持透视表条件格式化（合并行字段与列头信息）
    -   看板图表卡片新增全屏弹窗
    -   表格计算弹窗编辑模式判定与默认值调整（SQL / 模板 / 公式），补充删除 / 移除项文案翻译
-   **Bug 修复**
    -   恢复 TableCalculationModal 中 EditMode 枚举成员，修复 TS1005
-   **工程**
    -   包版本历经 2.3.2 / 2.3.3

## v2.3.1 (2026-10-12)

-   **新功能**
    -   组织管理员用户开通 API：`POST /api/v1/org/admin/users/provision` 与批量 `.../provision/batch`；按邮箱幂等创建/更新用户并绑定 OIDC（`issuer` 由服务端配置发现，`subject` 必填）；支持姓名、激活/校验、组织角色等；仅组织 admin（CASL manage OrganizationMemberProfile），含 last-admin 保护；审计事件 `user.provisioned` / `permission.updated`
    -   开通只处理组织成员与 OIDC 身份，不写入项目 ACL；项目权限仍走既有项目访问 API（详见 `docs/ops/org-admin-users-provision.md`）
-   **Bug 修复**
    -   图表更新弹窗占位符 i18n：`update_chart.search` → `select_placeholder`

## v2.3.0 (2026-10-10)

-   **新功能**
    -   Explore 查询权限允许列表：Catalog / Project / Dashboard / AsyncQuery 等服务联动；用户属性访问控制补充 explore 查询权限处理
-   **调优**
    -   多服务接入 `dashboardService` 以配合权限过滤
    -   简化静态资源 URL 重写逻辑；优化 DashboardService 权限过滤与错误信息

## v2.1.7 ~ v2.2.0 (2026-10-08)

-   **新功能**
    -   项目成员与用户组角色变更写入操作日志
    -   看板可见性增加 Admin RPC 配置检查
    -   禁用类目过滤规则的处理逻辑（含测试）
-   **调优**
    -   项目属性 `is_customer_use` 重命名为 `is_client_use`（含数据库迁移、前后端与文案）
    -   更新相关枚举类型定义

## v2.1.6 (2026-09-23)

-   **新功能（CLI）**
    -   CLI 跨环境同步看板；组织级 as-code 接口（自定义角色 / 用户 / 组）
    -   CLI 独立 tgz 打包、版本校验与标签处理；支持上传至 OSS/CDN
-   **文档（CLI）**
    -   CLI 独立使用流程、YAML / 权限 / 同步注意事项、项目 UUID、SQL 图下载、tgz 直装与私有库说明（后续 2.1.7 文档小补一并记此）
-   **新功能**
    -   数据应用：手动上传与生成脚本；上传解析与权限控制调整
    -   仪表板标签过滤器恢复
-   **Bug 修复**
    -   CLI 版本管理脚本错误提示修复
-   **工程**
    -   CLI 包版本升至 2.1.6 / 2.1.7

## v2.1.5 (2026-09-22)

-   **新功能**
    -   看板级未知名颜色追加，优化颜色分配

## v2.1.3 (2026-09-21)

-   **新功能**
    -   类目筛选：初始化与级联展示态，优化仪表板过滤器逻辑

## v2.1.2 (2026-09-20)

-   **新功能**
    -   看板颜色同步，提升图表颜色一致性
-   **调优**
    -   移除不再使用的类目相关 API，优化类目筛选器联动

## v2.0.9 ~ v2.1.0 (2026-09-15)

-   **新功能**
    -   项目操作日志：记录 / 查询 / 清除接口；摘要视图与资源类型过滤；按保留天数清除；看板信息进入摘要
    -   仪表板操作日志差异记录；过滤器操作日志；过滤器多项变更摘要；过滤器状态变更（禁用 / 排除值 / 只读 / 隐藏 / 允许操作符 / 输入模式）
    -   仪表板选项卡管理：更灵活的 Tab 切换
    -   仪表板过滤规则默认图块目标回填
-   **Bug 修复**
    -   修复项目操作日志、仪表板过滤器操作日志导入路径错误
-   **工程**
    -   新增唯一看板候选自动 resolved 脚本

## v2.0.4 ~ v2.0.8 (2026-09-11)

-   **新功能**
    -   ExcelService 支持 `YYYYMMDD` 格式日期处理
    -   月份筛选「是」支持上月（4 号显示）动态默认值
    -   内容模型配置增加软删除与验证字段
-   **调优**
    -   类目筛选器联动不再依赖「客户使用模式」，改为由 Admin API 配置控制
    -   health 增加 `hasAdminApi`，用于判断内部后台 API 是否可用
    -   客户使用模式仍仅负责 UI 收敛与 VIEWER 看板白名单，不再门控类目联动
    -   探索侧栏：支持收集祖先路径与树包含探索，改进分组展开与路由定位
-   **文档**
    -   明确 `get_saved_chart` 的 `chartKind` / `chartType` 及 `groups` 字段约定
  
## v2.0.3 (2026-09-10)

-   **调优**
    -   邮件推送模板品牌化与布局修复
-   **Bug 修复**
    -   补齐 soft-delete 迁移，修复 Data Apps 列表缺列 500
-   **文档**
    -   明确数据应用本版本暂不开放

## v2.0.2 (2026-09-09)

-   **新功能**
    -   公式表计算
    -   同期对比（PoP）
    -   透视冻列 / 合并重复行
    -   看板 Date Zoom（日 / 周 / 月）
    -   看板所有者与转让
    -   Excel 导出 / 定时推送：ZIP 或多 sheet 工作簿
    -   中文搜索 1 字可出结果；截图中文可读
    -   结果缓存（默认开启）
    -   数据集分组收纳（需配套 CLI deploy）
-   **管理员开关**（默认关，需环境变量打开）
    -   合并查询
    -   看板 Tab 内存
    -   锁定筛选
    -   时区
    -   数据应用入口（本版本不交付生成 / 沙箱）

## v2.0.1 ~ test.\* (2026-09)

-   **调优**
    -   版本切至 2.0.x
    -   预发试跑与交测文档

## v0.2111 ~ v0.2112.4 (2026-08 ~ 2026-09)

-   **新功能**
    -   表格 / 图表分页
    -   S3 下载增强
    -   结果缓存、合并查询、公式、同期对比、时区等 V2 能力逐步合入
-   **Bug 修复**
    -   自定义图表 resize
    -   图例双击
    -   表头与数值对齐

## v0.2109.5 ~ v0.2109.9 (2026-08)

-   **新功能**
    -   看板动态日期限制与校验
-   **Bug 修复**
    -   导出 pivot 泄漏
    -   Excel 数字空白格

## v0.2109.1 ~ v0.2109.4 (2026-08-12 ~ 2026-08-13)

-   **新功能**
    -   笛卡尔图（含堆叠条形）：时间粒度选项、轴线位置、反转堆叠系列以匹配 ECharts 绘制顺序
    -   自定义可视化：容器尺寸观察，增强尺寸稳定性
    -   前端 i18n：排序/筛选、权限提示、资源列表、登录过期与密码重置等
-   **Bug 修复**
    -   修复反转坐标轴时轴线显示配置问题
-   **调优**
    -   清理内部平台对外 Lightdash 文档 / Demo / GitHub 跳转与帮助入口

## v0.2108.1 ~ v0.2108.6 (2026-08-10 ~ 2026-08-12)

-   **新功能**
    -   自定义图表：增强尺寸稳定性与响应式布局
    -   笛卡尔图：单点时间轴、顶轴视觉覆盖
    -   图表导出支持自定义宽高比与像素比
-   **Bug 修复**
    -   修复筛选配置面板显示逻辑
-   **调优**
    -   优化多值过滤器，增加单值条件判断

## v0.2107.1 ~ v0.2107.9 (2026-07-31 ~ 2026-08-07)

-   **新功能**
    -   多选下拉显示上限提升至 500 条，日期选项倒序
    -   自定义图表 / 内置图表支持复制配置（Vega data 内联 / ECharts option）
    -   Excel 导出增强：格式化与单位提示
    -   看板「在之间」日期筛选支持切换日/月/季/年粒度
-   **Bug 修复**
    -   修复多选框单选后清空搜索值、搜索项定位问题
    -   修复重复 i18n 命名空间导致 AddButton 显示 key 原文
    -   CLI：对齐历史 lightdash-cli 的 dbt 依赖与 Node 18
-   **调优**
    -   优化透视表列宽处理；调整 DashboardFilter 下拉样式
    -   关闭官方 RudderStack / PostHog 遥测
-   **构建 / 工程**
    -   CLI 工具镜像按 mise 方案重建，仅推送带版本 tag
    -   重命名版本设置脚本，补充工作区版本更新脚本

## v0.2106.1 ~ v0.2106.7 (2026-07-29 ~ 2026-07-30)

-   **新功能**
    -   看板导出图片：比例 + 背景弹窗（16:9 / 9:16 / 4:3 / 3:4，白底 / 透明）
    -   多选过滤器批量操作按钮
    -   透视表最大列数限制提升至 150
-   **Bug 修复**
    -   修复 ExportResults 枚举值缺失导致构建失败
-   **调优**
    -   移除不必要的特性标志；简化排序按钮字段标签逻辑

## v0.2105.1 ~ v0.2105.7 (2026-07-22 ~ 2026-07-28)

-   **新功能**
    -   MCP Dashboard 上下文查询：语义查询支持注入 `dashboardUuid` / `projectUuid`
    -   日期过滤器支持「从开始月到最新月」
    -   宽透视条形图 ECharts 配置支持
-   **构建 / 工程**
    -   Lightdash MCP 与 Skills 升级至 0.3.1 ~ 0.3.4
    -   添加工作区版本设置脚本

## v0.2104.7 ~ v0.2104.8 (2026-07-13 ~ 2026-07-20)

-   **新功能**
    -   SVG 转 Base64，优化图像下载逻辑
-   **调优**
    -   移除 Dashboard 相关组件 `overflow: hidden`，避免内容被裁切

## v0.2104.1 ~ v0.2104.6 (2026-07-07 ~ 2026-07-13)

-   **新功能**
    -   图表系列排序：通用系列排序配置；堆叠条形图系列排序；线系列排序与图例顺序
    -   筛选器排除值合并与处理逻辑增强
    -   自定义图表：升级 Vega / Vega-Lite / react-vega；改为服务端模板库选择（移除本地 AI 生成）；模板插入跟随当前桌面/移动端 Tab
    -   表格列表搜索词写入 URL `?search=`，进入表与返回后保留搜索（本地输入 + 防抖同步，避免中文 IME 异常）
    -   看板筛选器标签移动端宽度限制，避免 pill 溢出
-   **Bug 修复**
    -   新增 `LightdashECharts` 封装，修复漏斗图 / 饼图 / 矩形树图等图表渲染问题
-   **调优**
    -   移除自定义可视化不必要的 composite 警告逻辑
-   **构建 / 工程**
    -   更新 `size-sensor` 至 1.0.3

## v0.2103.4 ~ v0.2103.6 (2026-06-15 ~ 2026-06-29)

-   **新功能**
    -   看板图表导出：支持自定义标签与表名显示
    -   图表堆叠系列排序与提示框值排序
    -   透视表列宽自动撑满及最大宽度配置
    -   筛选器允许操作符配置
    -   加载计数 / 项计数相关翻译与展示
-   **调优**
    -   优化图表系列生成逻辑（数据行与透视键判断）

## v0.2103.1 ~ v0.2103.3 (2026-06-11 ~ 2026-06-15)

-   **新功能**
    -   透视表：维度列宽保护、列头指标与维度值上下层级配置、单元格对齐方式
    -   透视表：行维度对齐配置；拖拽配置支持列/行维度（`DroppableIds`）
    -   CSV 下载支持显示表名选项
-   **Bug 修复**
    -   优化移动端 Y 轴标题与标签字体大小
-   **文档**
    -   添加现有 CLI 跨环境同步看板使用指南

## v0.2102.5 ~ v0.2102.9 (2026-06-10 ~ 2026-06-11)

-   **新功能**
    -   图表响应式配置：区分移动端与桌面端展示逻辑，筛选器下拉组件移动端适配
    -   柱状图最大宽度配置，支持桌面端与移动端分别设置
    -   饼图标签格式化，支持长文本换行/分行显示
    -   看板图块筛选匹配策略；看板上下文过滤器组件
    -   图表设置新增 `filledSymbol` 属性
-   **Bug 修复**
    -   修复 `ViewSqlChart` 中 `TabOption` 枚举语法错误
    -   优化网格 Y 轴显示逻辑；调整饼图标签位置与引导线长度
-   **调优**
    -   优化筛选器草稿与已应用状态的处理逻辑

## v0.2102.1 ~ v0.2102.4 (2026-06-02 ~ 2026-06-09)

-   **新功能**
    -   AI 模板图表生成 API 文档；复合图尺寸处理逻辑
    -   Lightdash MCP 与 Skills 升级至 0.2.x：语义/扁平指标查询工具、`valueFormat` 参数说明、`list_dashboards` / `list_charts` 工具
-   **调优**
    -   优化 `sanitizeSpecForExplore` 层过滤逻辑

## v0.2101.1 ~ v0.2101.9 (2026-05-29 ~ 2026-06-02)

-   **新功能**
    -   AI 图表模板：候选生成、预览、Vega 规范校验（支持选定维度/指标）；模板选择界面与策略描述优化
    -   图表模板服务 API 增强：兼容性检查、选择元数据、AI 元数据、客户端超时配置
    -   Lightdash MCP 与 Skills 升级至 0.1.6 ~ 0.2.0：OAuth 支持、看板相关工具、`isFieldInTable` 字段提取、多工具单元测试
    -   新增 `lightdash-chart-semantics` 技能与 MCP 工具清单脚本；技能包打包脚本 `pack-lightdash-skills.mjs`
-   **调优**
    -   MCP 启动配置日志增强（含 OAuth 信息）；重构 MCP 工具命名与内容搜索工具集
    -   更新 GitHub 客户端类型定义与路由器类型声明
-   **构建 / 工程**
    -   更新 `@types/express` 等依赖版本

## v0.2099.2 ~ v0.2099.9 (2026-05-08 ~ 2026-05-28)

-   **新功能**
    -   OIDC 登录强制重新认证（reauthenticate）；OIDC 联合注销（Federated Logout）
    -   图表模板服务及相关 API 支持
    -   前端 i18n 翻译更新与组件优化
-   **Bug 修复**
    -   Promote 看板时避免重复复制图表（增强 slug 去重脚本）
-   **文档**
    -   添加 OIDC 登录/退出三种方式说明文档

## v0.2099.1 (2026-04-30)

-   **新功能**
    -   看板筛选支持绑定图表已选的 Custom SQL 维度
    -   新增 `lightdash-charts-viewer`：独立图表查看器（ECharts 渲染与查询）、热力图及地图筛选相关页面与 API
    -   Lightdash MCP 服务与配套 Skills：HTTP 入口、Docker 构建与镜像 tag、工具注册与内容搜索、固化查询 SOP；项目 UUID 可选，环境变量统一为 `LIGHTDASH_PROJECT_UUID`
    -   根目录统一版本管理脚本（`bump-versions`），支持按包名升级版本；MCP / skills 分包版本与发布流程迭代
-   **Bug 修复**
    -   Promote 看板时避免重复复制图表；增强 slug 去重相关脚本与流程
-   **构建 / 工程**
    -   CI：跳过 `mcp-v*` 标签触发的主站镜像构建
    -   `backend` 增加 `tsx` 依赖以支持脚本类任务

## v0.2098.9 (2026-04-13)

-   **新功能**
    -   看板日期筛选器支持配置「可选最早日期 / 可选最晚日期」，并将限制直接作用到日期选择控件
    -   日期范围配置支持按筛选粒度展示对应控件（日/月/季/年），与上方筛选输入保持一致
-   **Bug 修复**
    -   修复日期范围配置点击无弹层的问题，统一为可稳定弹出的日期选择器
-   **调优**
    -   抽离日期范围编辑逻辑为独立组件，降低 `FilterSettings` 复杂度并便于后续维护
    -   移除无效的「禁用多久之前/多久之后」配置项，简化筛选器配置

## v0.2098.8 (2026-04-13)

-   **新功能**
    -   月度日期输入本地化为中文常用格式（`YYYY年M月`）
-   **Bug 修复**
    -   修复看板筛选器编辑态下「应用」按钮误判（包含单值/多值切换、图表图块配置、禁用筛选器场景）
    -   修复排除项输入未提交（未回车）时点击应用不生效的问题

## v0.2098.7 (2026-04-13)

-   **新功能**
    -   看板筛选器支持排除指定选项值
-   **Bug 修复**
    -   修复筛选器在部分场景下「应用」按钮无法点击的问题
    -   修复折线图相关显示与交互异常问题
    -   修复表格总计显示异常问题

## v0.2098.6 (2026-04-03)

-   **Bug 修复**
    -   Excel 导出修复：防止维度值（如时间粒度字段）被误识别为数值并错误显示

## v0.2098.5 (2026-04-03)

-   **Bug 修复**
    -   Excel 导出修复：formatted 模式按配置时区格式化 `DATE/TIMESTAMP`

## v0.2098.4 (2026-04-03)

-   **新功能**
    -   查询结果导出支持按配置时区展示 `DATE/TIMESTAMP`

## v0.2098.3 (2026-04-03)

-   **配置**
    -   Lightdash 查询默认时区与容器对齐：未设置 `LIGHTDASH_QUERY_TIMEZONE` 时默认 `Asia/Shanghai`；Docker 镜像增加 `ENV LIGHTDASH_QUERY_TIMEZONE`（与构建参数 `tz` 一致）

## v0.2098.1 (2026-03-26)

-   **Bug 修复**
    -   看板筛选：区分已应用与已保存状态，修复「应用」按钮误判
    -   看板图表颜色同步按归一化键分配，避免同类别不同后缀多图异色

## v0.2097.2 ~ v0.2097.9 (2026-03-19 ~ 2026-03-25)

-   **新功能**
    -   看板图表颜色同步（实现与交互优化）
-   **Bug 修复**
    -   修复调色板用尽后误生成透明色、黑色的问题
    -   优化 `extractCategory`，支持更多类目标签分隔符

## v0.2097.1 ~ v0.2097.5 (2026-03-19 ~ 2026-03-20)

-   **Bug 修复**
    -   类目筛选器：联动后点击应用无效、手动修改后被联动覆盖；联动逻辑优化
    -   堆叠条形图：排序方向与配置不一致、看板中按值排序不生效
    -   复制看板时始终创建图表副本

## v0.2096.1 ~ v0.2096.6 (2026-03-18 ~ 2026-03-19)

-   **新功能**
    -   看板筛选器基于 `fieldLabel` 自动绑定、类目筛选器批量绑定
-   **Bug 修复**
    -   看板页面堆叠条形图值排序不稳定
    -   隐藏 OAuth `state mismatch` 对用户的错误提示

## v0.2095.1 ~ v0.2095.8 (2026-03-12 ~ 2026-03-17)

-   **新功能**
    -   透视表 VTable：列调整模式与滚动可见性优化
    -   增加 `dashboardUuid` 以保持看板上下文
    -   Jaeger 与 OpenTelemetry 追踪集成
    -   修复条形图分组渲染颜色重复问题
-   **Bug 修复**
    -   看板刷新后条形图 / 堆叠图系列值排序不稳定或不生效
    -   看板刷新时系列配置被覆盖
-   **调优**
    -   `PivotTableVTable` 条件格式处理逻辑优化

## v0.2094.6 ~ v0.2094.10 (2026-02-28 ~ 2026-03-12)

-   **新功能**
    -   基于 VTable 的透视表 v2，优化表格滚动性能
    -   筛选器支持隐藏（编辑模式下配置）
    -   下拉菜单鼠标移出收起交互优化
-   **调优**
    -   `Filter` / `AddFilterButton` 下拉与交互；移除无用依赖；表格滚动性能

## v0.2094.5 (2026-02-27)

-   **调优**
    -   优化 DashboardProvider 中 tab 切换逻辑，支持按顺序重定向

## v0.2094.4 (2026-02-26)

-   **新功能**
    -   添加 Vega Spec label 改写逻辑文档及实现

## v0.2094.3 (2026-02-24)

-   **新功能**
    -   添加条件格式化颜色应用选项，支持背景和字体
-   **Bug 修复**
    -   修复自定义图表配置依赖项
-   **调优**
    -   移除 ErrorBoundary 组件的 minHeight 属性
    -   简化 AboutFooter 组件，移除未使用的状态和多余的代码

## v0.2094.2 (2026-02-10)

-   **Bug 修复**
    -   数据透视表格式化处理
-   **调优**
    -   useInfiniteQueryResults 钩子加载状态逻辑优化

## v0.2094.1 (2026-02-10)

-   **新功能**
    -   CSP 支持额外 CDN 域名
    -   数据库迁移与 SQL 修复重复图表 slug
    -   DashboardService slug 生成与 promote 加载状态优化
-   **调优**
    -   前端代理与分页、可视化组件数据处理
    -   useInfiniteQueryResults 的 fetchMoreRows 逻辑优化
    -   图表与自定义可视化数据加载与尺寸计算
    -   移除 react-scan 等无用依赖

## v0.2093.1 (2026-01-20)

-   **新功能**
    -   CDN/OSS 集成：静态资源、文件上传、Dockerfile 与 CI
    -   API URL 封装与 base/history 修补
    -   自托管 Inter 字体与本地联调指南
-   **Bug 修复**
    -   自定义可视化数据与渲染、useColumns 判空
    -   OSS 兼容与 API/i18n 路径
    -   默认分页改为 1000
-   **调优**
    -   CustomVisualization memo 与性能
    -   HTML 静态资源 CDN 重写，CDN_PATH_PREFIX 改为 msy-x
    -   移除废弃工作流并收敛 Docker/CDN 配置

## v0.2092.16 (2026-01-20)

### 调优

-   隐藏看板图表标题中的过滤器悬停按钮，简化界面交互

## v0.2092.15 (2026-01-20)

### 调优

-   代码优化和性能改进

## v0.2092.12 (2026-01-20)

### 新功能

-   实现双轴图表的零轴对齐功能，通过计算最小值并调整轴配置，确保两个 Y 轴的零值位置对齐
-   优化移动端饼图外侧标签显示，允许标签超出容器显示，并优化引导线配置（缩短长度、使用平滑曲线、设置最小转角），防止标签和引导线超出屏幕

### Bug 修复

-   修复表格头部和尾部在 sticky 状态下的 z-index 显示问题，确保固定表头和表尾正确显示在内容之上

## v0.2092.9 (2026-01-20)

### 新功能

-   增强表格列宽度控制，支持自定义列宽、最大宽度和最小宽度配置
-   优化表格中条形图的展示效果，改进条形图在表格单元格中的渲染

### Bug 修复

-   修复表格列值范围计算问题，改进条件格式化的数值处理，过滤无效值并确保类型安全
-   修复 VisualizationBigNumberConfig 组件中的依赖项问题，优化性能

## v0.2092.1 (2026-01-12)

### 新功能

-   添加移动端响应式支持到筛选器输入组件，实现 useIsMobileDevice hook
-   为多选输入组件实现防抖功能，提升用户体验
-   添加微信小程序返回按钮并增强返回导航，支持 toast 通知提示

## v0.2091.60 (2026-01-08)

### 新功能

-   实现体验账户创建和管理功能，包括数据库和用户服务更新
-   增加小程序回退按钮，点击手动退回小程序

## v0.2091.59 (2026-01-07)

### 新功能

-   添加体验账户功能，包括数据库变更和用户界面更新

## v0.2091.58 (2026-01-05)

### 新功能

-   在 FilterSettings 组件中实现只读状态处理

### Bug 修复

-   在 AsyncQueryService 中添加流读取的错误处理，防止未处理的 promise 拒绝并确保资源清理

## v0.2091.57 (2026-01-05)

### 新功能

-   添加只读筛选器选项配置及翻译支持

### 调优

-   简化 S3CacheClient 中的超时源确定逻辑
-   简化 RenameService 中的正则转义处理

## v0.2091.56 (2026-01-04)

### 新功能

-   添加 S3 客户端请求超时配置，防止下载超时

### 调优

-   更新 S3 请求超时配置并升级 @smithy/node-http-handler 到 4.4.7 版本

## v0.2091.55 (2026-01-04)

### 调优

-   添加用户访问管理的角色别名，改进 ProjectAccess 组件的翻译处理

## v0.2091.54 (2025-12-31)

### 调优

-   改进 EmbedDashboard、Dashboard 和 MinimalDashboard 组件的加载状态处理
-   简化 MinimalDashboard 的错误处理，移除冗余检查并返回一致的加载消息

## v0.2091.49 (2025-12-31)

### 新功能

-   实现 MobileLayout 组件，支持移动端路由和微信小程序返回导航处理

### 调优

-   简化微信小程序返回导航逻辑，移除未使用的 hook
-   更新 ForbiddenPanel 组件，使用 NoDashboardPermission 组件，并在相关组件中禁用 AI 组织设置请求

## v0.2091.48 (2025-12-30)

### 调优

-   添加微信小程序返回导航处理，改进看板错误处理

## v0.2091.47 (2025-12-25)

### 新功能

-   为大数字可视化添加布局方向选项
-   实现堆叠柱状图系列按总值排序功能
-   添加图表系列的工具提示排序功能
-   实现双轴图表的零轴对齐，通过计算最小值并调整轴配置
-   增强饼图和柱状图的移动端响应式，允许外部标签溢出并调整布局参数
-   改进 Vite watch 配置，优化移动端图表标签处理和布局调整

### Bug 修复

-   恢复 SimplePieChart 组件的加载和空状态，提升用户体验

## v0.2091.46 (2025-12-24)

### Bug 修复

-   修复字段名正则转义中可能为 null 的值，防止运行时错误

### 调优

-   增强 DashboardProvider 类目过滤初始化逻辑，支持客户使用模式并保留过滤配置
-   从 useDashboardFilters 中移除 resetDashboardFilters，简化代码逻辑
-   更新 ForbiddenPanel 和 Mobile 组件，优化组件结构

## v0.2091.45 (2025-12-24)

### 调优

-   增强正则处理逻辑，优化移动端 UI 组件，提升用户体验

## v0.2091.44 (2025-12-23)

### 调优

-   简化 DashboardService 类目过滤逻辑，应用到所有用户，只有当用户缺少 email 或 mobile 时才返回空列表
-   简化 Page 组件标题渲染逻辑，提升代码清晰度和一致性

## v0.2091.43 (2025-12-23)

### 调优

-   更新应用标题和翻译，统一品牌标识为马上赢 X

## v0.2091.42 (2025-12-22)

### Bug 修复

-   修复 API token 请求看板接口权限过滤问题

### 调优

-   更新品牌标识，从 Lightdash 统一更新为马上赢 X
-   简化无权限面板组件并更新访问权限相关翻译

## v0.2091.41 (2025-12-20)

### 新功能

-   增加看板无权限页面

### Bug 修复

-   增加对移动端/PC 链接转换，避免出现错误页面
-   无类目看板配置展示处理

### 调优

-   权限判断逻辑优化，使用接口获取看板权限，不再使用底层类木权限表
-   版本号脱离 lightdash ，采用自主版本，优化底部 footer 展示，目前和版本号一致
-   客户使用模式下，支持管理员权限展示空间列表
-   历史用户，增加自动加入组织并处理默认角色

## v0.2091.35 (2025-12-04)

### Bug 修复

-   移动端 select 选择器多选导致页面移动
-   PC 端点击浏览全部看板，存在数据丢失，空白页面问题

## v0.2091.32 (2025-12-02)

### Bug 修复

-   低版本浏览器内核兼容处理
    -   引入 polyfill、兼容低版本 API，处理编译 target，降低打包版本
    -   Object.hasOwn、正则命名捕获组 (?...)、class static block 等页面错误

### 调优

-   移动端 tab 选中样式处理
-   微信 webview 环境下，回退事件特殊处理
-   微信 webview 环境下，隐藏 headler 和 navbar

## v0.2091.28 (2025-11-26)

### 新功能

-   lightdash 支持配置关联类目和父级筛选器

### Bug 修复

-   客户使用模式下，根据用户权限，默认筛选项处理
-   客户使用模式下，可以看到非当前权限之外的类目

### 调优

-   lightdash 变量增加默认值处理
    -   dashboardSlug、dashboardName 如果处于非看板中，默认为 NA
-   看板页面筛选器等接口统一增加 dashboard 相关变量

## v0.2091.24 (2025-11-24)

### 调优

-   移动端全局筛选器展示逻辑调整
    -   之前存在 tab 页面的时候，不展示全局筛选器，目前移除这个限制

## v0.2091.23 (2025-11-21)

### 新功能

-   增加 lightdash 运行时变量 user.dashboardSlug、user.dashboardName

### Bug 修复

-   修复导入/导出/复制看板筛选器及状态丢失问题

### 调优

-   "客户使用模式" 支持管理员查看看板详情（最后编辑、浏览量等参数）

## v0.2091.16 (2025-11-17)

### 新功能

-   增加看板列表权限控制处理
    -   使用 user_dashboard_category 表关联查询权限
    -   开启 "客户使用模式"，并且是查看者权限才会使用表关联处理

## v0.2091.15 (2025-11-14)

### 新功能

-   增加 "客户使用模式"，项目管理页面可以开启
    -   标记客户使用的项目，会隐藏部分内容，参考丽慈 问题记录

### Bug 修复

-   表格数据下载失败问题记录（tab 页面筛选器条件丢失）

### 调优

-   移动端/PC 图片自适应功能支持
-   饼图配置，自定义格式化配置支持

## v0.2091.13 (2025-11-14)

### Bug 修复

-   数据格式化配置，图片不同步问题修复
-   csv 下载中文乱码问题修复
-   filter 筛选器遗留问题修复
-   根据配置隐藏登录页无用文案，采用 loading 方式
    -   自定义 AUTH_OIDC_CLIENT_FORCE_REDIRECT 变量，开启 oidc 客户端强制重定向

## v0.2091.12 (2025-10-30)

### 新功能

-   增加 S3 上传前缀配置，使用 S3_PATH_PREFIX 进行配置

## v0.2091.5 (2025-10-20)

### 新功能

-   合并 lightdash 最新代码
-   支持 tab 页面筛选器

### Bug 修复

-   vega 图表下载失败问题修复
-   升级 echarts 版本，解决饼图下载失败问题
-   登录重定向，跳转地址缓存处理
