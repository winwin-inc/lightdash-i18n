# 文档索引

本仓 `docs/` 下的设计稿、排查记录与运维手册。**按主题分目录，不按时间分**；新文档请放到对应子目录，不直接堆在 `docs/` 根下。

| 目录                                   | 内容                                    |
| -------------------------------------- | --------------------------------------- |
| [`ops/`](./ops/)                       | 运维、部署、接入、环境问题处理          |
| [`cli/`](./cli/)                       | 本仓 CLI（看板跨环境同步）与内容即代码  |
| [`dashboard/`](./dashboard/)           | 看板筛选器、看板复制、dbt 侧配套方案    |
| [`visualization/`](./visualization/)   | 自定义图表（Vega-Lite）、图表颜色、表格 |
| [`mcp/`](./mcp/README.md)              | Lightdash MCP 服务（接入 / 上线 / 权限）|
| [`v2/`](./v2/README.md)                | V2 上游对齐迁移、发版说明、交测清单     |
| [`v2/upstream-not-adopted.md`](./v2/upstream-not-adopted.md) | **上游能力「不处理」清单（决策记录）**：已评估决定不实现的能力 + 原因 + 重启触发条件，后续评估直接跳过 |
| [`v3/`](./v3/README.md)                | V3 上游对齐评估（2.57 → 3.208 窗口）    |
| [`features/`](./features/)             | 其他产品能力（可见性范围、操作日志）    |
| [`dev-tooling/`](./dev-tooling/)       | 本地开发/编码工具链增强                 |

---

## ops/ — 运维与部署

| 文档 | 说明 |
|------|------|
| [分支管理](./ops/branch-manage.md) | `main` / `dev` / `feat/*` 与上游同步分支的约定 |
| [本地前端调试线上环境](./ops/local-frontend-debug-production.md) | 本地 Vite 连线上后端；代理与打包/CDN 的关系 |
| [CDN + OSS 改造方案](./ops/cdn-oss-integration-plan.md) | 静态资源上 CDN、上传走 OSS 预签名（完整方案） |
| [CDN + OSS 执行摘要](./ops/cdn-oss-integration-plan-executive.md) | 同上，给决策/评审看的短版 |
| [自托管：关闭官方遥测](./ops/self-hosted-disable-official-telemetry.md) | 硬关闭 RudderStack / PostHog 等外发 |
| [产品埋点：接入 Umami](./ops/umami-analytics.md) | 自建 PV/UV 与业务事件：链路、口径、实现与验收（**已实施**，v2.8.4 起上线；事件/属性/页面码值以生成的上报清单为准） |
| [Umami 上报清单（生成）](./ops/umami-reporting-catalog.md) | 事件白名单、属性白名单、页面码值、`client` 码值、`profile_set` 键——由 `scripts/gen-umami-catalog.ts` 从代码执行生成，`pnpm check:umami-catalog` 校验一致（**已实施**） |
| [Umami 埋点数据质量审计](./ops/umami-analytics-audit.md) | 线上数据暴露的问题：`page_view` 成对重复、`chart_view` 被看板 tile 污染、后端事件缺用户属性——根因（文件:行号）与修法（**已实施**，`fix/bugs`） |
| [collect.dev 适配层 IP 转发问题反馈](./ops/umami-collect-ip-forwarding-issue.md) | 同一用户被拆成多条会话、hostname 全为 localhost——两侧代码级结论与修法（**已闭环**：适配层修 XFF 解析，Lightdash 修 `$url` 绝对 URL） |
| [埋点环境变量（k8s-config）](./ops/umami-analytics-k8s-config.md) | ConfigMap + SopsSecret 交接单，含 token 处理与回滚（**待配置**） |
| [OIDC 登录/退出三种方式](./ops/oidc-logout-modes.md) | 本地退出 vs IdP 会话，静默重登怎么避免 |
| [组织管理员：OIDC 用户开通 API](./ops/org-admin-users-provision.md) | 预开通 + 绑定 `openid_identities`（单个 / 批量） |
| [大数据量导出（CSV/XLSX）优化](./ops/csv-export-performance.md) | 反馈原文、耗时构成与根因、已实施改动与实测值、产物一致性回测、后续可评估事项（**部分已实施**） |
| [查询性能优化方案](./ops/query-performance-plan.md) | 四件代码层能做的事（count 查询、连接复用、分页索引、导出复用）+ 数据层边界（**草案**） |
| [数仓查询超时后上游没有取消](./ops/warehouse-query-cancel.md) | 客户端超时只断 socket、MCP 把“还在跑”报成失败的机制与修复（**已实施**） |
| [导出与 API 分进程（scheduler 独立 Deployment）](./ops/export-scheduler-split.md) | 同一镜像换启动参数把 graphile worker 拆出去；k8s 清单、迁移竞争与验证步骤（**暂不实现**） |
| [一键导出整个看板（按 Tab 分 Excel）](./ops/dashboard-xlsx-export-plan.md) | 按 Tab 分文件的实现、性能成本与上线前待办（另两种布局已删除）（**已实现**） |
| [看板导出：Tab 筛选器生效 + 筛选器常量列 + 布局收口](./ops/dashboard-export-tab-filters.md) | 导出链路应用 Tab 筛选器、筛选器作为常量列前置到产物行首、布局选项整体删除的实施说明（**已实施**） |
| [report-server ⇄ Lightdash 空间授权排查与修复](./ops/report-server-lightdash-space-auth.md) | `is_auth`/`is_auth_project` 乐观标记导致「授权看似成功但用户无权限」；接口契约、判别 SQL、修复补丁（**排查结论／修复待开发**） |
| [fix-duplicate-chart-slugs.sql](./ops/fix-duplicate-chart-slugs.sql) | 重复 chart slug 的人工修复步骤（migration 注释里引用） |

## cli/ — CLI 与内容即代码

| 文档 | 说明 |
|------|------|
| [本仓 CLI 使用流程](./cli/cli-standalone-usage.md) | 安装指定版本、`download` / `upload`、校验 |
| [看板 YAML 与同步说明](./cli/dashboard-sync-current-cli-usage.md) | 本仓 YAML 扩展字段、权限、与官方 CLI 的差异 |
| [as-code 往返覆盖矩阵](./cli/as-code-coverage.md) | 按 CHANGELOG 盘点看板/图表/筛选器哪些能力能往返、哪些不进 as-code |
| [内容即代码开发闭环实施计划](./cli/content-as-code-dev-plan.md) | 图表/看板 as-code：CLI + 服务端校验 + MCP 写工具（**部分已实施**：P0 CLI `upload --validate`/`delete`/`diff`、P1 schema 导出已落地） |
| [msy-x-cli 设计文档](./cli/msy-x-cli-design.md) | **对外 · 自包含**：命令面、鉴权、输出与退出码、豆包 CLI 连接器契约（0.1.0） |
| [msy-x-cli 使用手册](./cli/msy-x-cli-usage.md) | **对外 · 自包含**：安装、OAuth / PAT 登录、站点切换、常用命令、排错（0.1.0） |
| [msy-x-cli 开发计划](./cli/msy-x-cli-dev-plan.md) | **内部**：包结构、分阶段任务、测试、发版流程与 CDN 基线 |
| [msy-x-cli × 豆包：授权链路修复](./cli/msy-x-cli-doubao-auth-flow.md) | 弹门户页 → 弹授权页：OIDC 未登录时存下授权请求并跳官网首页自动拉起登录，登录后回跳授权端点（**代码已提交，待预发验证**） |
| [msy-x-cli × 豆包：CLI 发布物签名要求评估](./cli/msy-x-cli-signing/README.md) | 纯 JS npm 包无原生文件：维持现状，提审走「原生签名不适用」并附证据（**草案，待豆包确认**）；附证据审计、签名采购调研、原生打包备选方案 |

## dashboard/ — 看板筛选器与看板能力

筛选器几条线有强关联，**改代码前先看 `dashboard-filter-flow-overview.md`**（全流程 + 功能保全清单）。

| 文档 | 说明 |
|------|------|
| [筛选器全流程与功能保全清单](./dashboard/dashboard-filter-flow-overview.md) | 全局/Tab 筛选、继承、重置的完整链路（入口文档） |
| [类目筛选器联动（单作用域）](./dashboard/category-filter-cascade.md) | 父子联动、默认值、`field/search` 口径 |
| [类目筛选器跨作用域级联（全局 ⇄ Tab）](./dashboard/category-filter-cross-scope-binding.md) | `parentScope` / `parentTabUuid` 模型 |
| [类目「父级有值、子级不联动」排查与计划](./dashboard/category-filter-not-cascading-diagnosis-plan.md) | 线上问题定位结论 + 分阶段实施（Stage 2 未实施） |
| [非类目字段绑定父级类目并自动解析候选值](./dashboard/dashboard-filter-bound-values-cascade.md) | 集团/品牌/商品等维度跟随类目重解析 |
| [筛选器无值时隐藏关联图表](./dashboard/dashboard-tile-visibility-empty-filter.md) | `hideTilesWhenEmpty` 开关、任何值候选探测、tile 隐藏派生与导出兼容（**已实施**） |
| [筛选 / 首屏性能排查](./dashboard/dashboard-filter-performance-investigation.md) | 慢在数仓往返还是前端渲染，逐条结论 |
| [切换 Tab 卡顿排查](./dashboard/dashboard-tab-switch-perf-investigation.md) | 线上 Performance trace 定位：4.4s 长任务里 3.8s 是系列取色 `pickAvoidingColor` 的 O(S²) CIEDE2000；切 Tab 重渲染 tile 是触发源；修法 P0-A 色差缓存 / P0-B 不重渲染 / P1 规模兜底（**已定位，未改代码**） |
| [看板筛选「自定义 SQL 维度」可行性](./dashboard/dashboard-custom-sql-dimension-filters-feasibility.md) | 评估 + 已落地范围（自定义分箱仍不含） |
| [看板复制深克隆图表资源](./dashboard/dashboard-duplicate-deep-copy-plan.md) | 复制后 tile/tab 引用重映射与资源隔离 |
| [集团筛选「任何值」与趋势图 TOP15（dbt）](./dashboard/集团筛选任意值与趋势图TOP15-dbt方案.md) | 两表方案背后的 dbt 建模约定 |

## visualization/ — 自定义图表、颜色与表格

| 文档 | 说明 |
|------|------|
| [自定义图表运行机制](./visualization/custom-viz-guide.md) | Vega-Lite 基础 + Lightdash 注入数据的方式（入口文档） |
| [Custom Viz 响应式（PC / Mobile 双 spec）](./visualization/custom-viz-responsive.md) | `lightdash.responsive.mobile` 与限制 |
| [Vega Spec Label 改写流程](./visualization/rewriteVegaSpecFieldLabels.flowchart.md) | `rewrite: true` 时中文 label → fieldId |
| [AI 模板图表生成 API](./visualization/chart-template-ai-generate-api.md) | 与算法服务的接口契约（**草案**） |
| [多图表图例颜色同步方案](./visualization/chart-color-sync-plan.md) | 开「同步图表颜色」后的确定性取色 |
| [颜色同步：废弃色差顺延](./visualization/chart-color-sync-optimization.md) | 旧分配器为何废弃、现状实现 |
| [条形图分组颜色重复修复](./visualization/chart-color-generation-fix.md) | 仅未开同步时的顺序调色板扩展 |
| [自定义图表跟随看板同步颜色](./visualization/vega-lite-dashboard-color-sync.md) | Vega-Lite 接入看板色板（设计/实现中） |
| [表格可视化体验优化批次（W1–W4）](./visualization/table-ux-optimization-plan.md) | 列宽拖拽（编辑落库 / 查看本地记住）、表头不折行、重置、冻列偏移（**已实施**） |
| [表格列宽可拖拽调整（W1 详版）](./visualization/table-column-resize-plan.md) | 分支/实现细节、上游 PR 对照与已知坑 |
| [表格滚动卡顿排查](./visualization/table-scroll-performance.md) | 平表虚拟化 / 透视表 v2（Canvas）现状与逐项结论 |
| [图表错误态诊断与可恢复](./visualization/chart-error-diagnostics-plan.md) | 图打不开时看不到字段/类型；判定链以 explore 为准（v2）、P0 三步拆分、embed/minimal 门控（**草案**） |

## v3/ — V3 上游对齐评估

| 文档 | 说明 |
|------|------|
| [上游 3.x 新功能评估](./v3/v3-upstream-evaluation.md) | 3.0 跳版性质（pre-aggregates 唯一破坏性变更）、2.57.0 → 3.208.0 新功能全景与 PR 对照、工具链差距、P0/P1/暂缓建议（**草案**） |
| [用户分组现状与上游增量](./v3/v3-user-groups-status.md) | **已实施（默认关闭）**：三层能力盘点、`GROUPS_ENABLED` 启用链、上游 3.179 常开后增量对照与决策建议 |

## v2/ — V2 上游对齐迁移

| 文档 | 说明 |
|------|------|
| [上游 2.57 后端接口缺口盘点](./v2/v2-backend-api-gaps.md) | fork 相对上游 2.57.0 缺失的后端 Controller 盘点与**最终定档**：已实施 / 值得补 / 不处理 / 保持现状（**已定档**，§4.1 为权威结论） |
| [上游 2.57 → 本仓 v2 接口缺口（43 条）](./v2/v2-api-gaps.md) | `/api/v2` 路由集合差对比：值得补 8 条（内容回收站/删除恢复、field-values、查询历史、项目默认值）、有等价 17 条不补、暂缓 13 条、EE 不处理 5 条（**已定档**） |

## features/ — 其他产品能力

| 文档 | 说明 |
|------|------|
| [受限角色内容可见性（client-use）](./features/client-use-viewer-content-scope.md) | viewer / interactive_viewer 的可见范围与排障对照（**已实施**） |
| [收藏（favorites）接口](./features/favorites-api.md) | 上游 2.57 收藏能力补齐：`user_favorites` 表 + GET/PATCH 接口 + fork 版空间权限口径（**已实施**） |
| [内容回收站（软删除/恢复）](./features/content-recycle-bin-api.md) | v2 content 的删除/批量删除/回收站列表/恢复/永久删除 5 个接口，软删除语义与权限口径（**已实施**） |
| [查询历史与筛选器候选值](./features/query-history-field-values-api.md) | `GET /query/history`（读既有 query_history 表）与 `POST /query/field-values`（筛选器候选值搜索）（**已实施**） |
| [项目默认值](./features/project-defaults-api.md) | `GET/PUT /projects/{uuid}/defaults`，本轮只落库与暴露、尚未在查询链路生效（**已实施**） |
| [Git 写回补齐：仓库文件浏览/删除 + PR 列表](./features/git-writeback-api.md) | `/git-integration` 下的仓库文件读写与 PR 列表接口、鉴权口径、删除的分支保护取舍与上游裁剪项（**已实施**） |
| [操作日志 + 使用分析导出 i18n](./features/operation-audit-log-plan.md) | migration、列表展示、清除接口（**待开发**） |
| [维度按自定义值顺序排序（业态排序）](./features/custom-sort-order-plan.md) | `SortField.valueOrder` + CASE 排名 SQL + 排序面板多值编辑器（**草案/待确认**） |
| [自建 MCP 服务与 OAuth 认证](./features/self-hosted-mcp-with-oauth.md) | **已实施**：从 Lightdash 内嵌实现抽离的复用要点——无状态 Streamable HTTP、双通道鉴权、`validateScope` 交集发放、三起真实事故根因、最小可运行骨架、自建 OAuth 客户端清单与抽离切分线 |
| [看板 Tab 级日期可选范围约束](./features/tab-date-range-constraint.md) | 各 tab 独立日期筛选器 + 滚动「近 N 个月」可选下限 + 范围外月份置灰（**草案/待确认**，含可行性与缺口调研） |
| [项目编译日志（compile logs）](./features/compile-logs-api.md) | `project_compile_log` 表 + 编译日志列表/单条接口、编译来源枚举与落日志挂点（**已实施**） |

## dev-tooling/

| 文档 | 说明 |
|------|------|
| [Claude Code 增强方案](./dev-tooling/claude-code-enhance.md) | 代码索引、规格驱动工作流、跨会话记忆的选型 |

---

## 维护约定

1. **新文档先选目录**：不确定就放到最接近的业务目录；纯历史记录放该目录即可，不要新建 `misc/`。
2. **交叉链接用相对路径**，移动文件后跑一次链接检查（见下）。
3. **文首写状态**：`已实施` / `待开发` / `草案` / `排查结论`，避免读者把历史方案当现状。
4. **不删历史**：已交付但仍有排障价值的方案保留并标状态；只有「纯跳转占位页」（如原 `docs/v2-*.md`）在正文索引接上后删除。
5. **根 `docs/` 只放本索引**，不再新增散落的 `.md`。
6. **上游能力先查「不处理清单」**：[`./v2/upstream-not-adopted.md`](./v2/upstream-not-adopted.md) 是决策记录而非待办——做上游对齐评估、抄上游能力、评估新需求时，**先 grep 该清单**，命中即跳过，不要重新排期、不要另写方案。命中「重启触发条件」才允许立项，且要从清单里显式移除该行。交测时命中清单的能力**不算缺陷**。

链接自检（无第三方依赖）：

```bash
python3 - <<'EOF'
import os, re
pat = re.compile(r'\[[^\]]*\]\(([^)\s]+)\)')
bad = []
for dp, _, fns in os.walk("docs"):
    for fn in fns:
        if not fn.endswith(".md"):
            continue
        p = os.path.join(dp, fn)
        for m in pat.finditer(open(p, encoding="utf-8").read()):
            t = m.group(1)
            if t.startswith(("http", "mailto:", "#")):
                continue
            tgt = os.path.normpath(os.path.join(dp, t.split("#")[0]))
            if t and not os.path.exists(tgt):
                bad.append(f"{p} -> {t}")
print("\n".join(bad) or "OK")
EOF
```
