# 上游 2.57.0 → 本仓 v2 接口缺口（43 条，已定档）

> **状态：已定档**（2026-12-23）
>
> 范围：只统计 `/api/v2`（上游 2.57.0 的 v2 路由 vs 本仓），不含 v1 端口。
> 方法：从两边 `packages/backend/src/generated/routes.ts` 提取 `/api/v2` 路径，把 `:param` 归一成 `{}` 后做集合差。
> 基线：本仓 `feat/2026-12-23`（32 条）⊂ 上游 tag `2.57.0`（75 条，commit `62ce87b9f0`）；上游当前 3.554.0 已有 123 条（v3 窗口，另评）。
> 本仓 32 条**全部是上游 2.57 的子集**，没有 fork 自造 v2 路径；缺口 43 条。
> 相关清单：v1 后端 Controller 缺口见 [`./v2-backend-api-gaps.md`](./v2-backend-api-gaps.md)；「不处理」总表见 [`./upstream-not-adopted.md`](./upstream-not-adopted.md)。

---

## 1. 结论总表

| 分类 | 条数 | 处置 |
|---|---|---|
| A. 本仓无等价、价值明确 | **8** | ✅ **已实施**（2026-12-24，见 §2） |
| B. 有等价实现（v1 / 路径命名差异） | **17** | **不补**，已能覆盖（见 §3） |
| C. 低价值 / 管理向 / 新域 | **13** | **暂缓**（见 §4） |
| D. EE 已定不做 | **5** | **不处理**（见 §5，已入不处理清单） |

---

## 2. 已实施（8 条，2026-12-24）

> 实现落在 `feat/2026-12-23` 分支：回收站 5 端点见 [`../features/content-recycle-bin-api.md`](../features/content-recycle-bin-api.md)，
> 查询历史/候选值见 [`../features/query-history-field-values-api.md`](../features/query-history-field-values-api.md)，
> 项目默认值见 [`../features/project-defaults-api.md`](../features/project-defaults-api.md)。

### 2.1 内容删除 / 回收站 / 恢复（5 条）

本仓目前只有 v1 的**硬删除**（`DELETE /api/v1/saved/{uuid}`、`/api/v1/dashboards/{uuid}`、空间删除），
**没有回收站、没有恢复、没有永久删除**。误删即丢，内容治理缺一环。

| 端点 | 作用 | 价值 |
|---|---|---|
| `DELETE /api/v2/content/{projectUuid}/delete` | 软删除单个内容（进回收站） | 高 |
| `POST /api/v2/content/bulk-action/{projectUuid}/delete` | 批量软删除 | 高 |
| `GET /api/v2/content/deleted` | 回收站列表 | 高 |
| `POST /api/v2/content/{projectUuid}/restore` | 从回收站恢复 | 高 |
| `DELETE /api/v2/content/{projectUuid}/permanent` | 永久删除 | 高 |

> 依赖新表（上游有对应迁移），补之前先评估与现有 `deleted_at` 语义的关系。

### 2.2 查询辅助（3 条）

| 端点 | 作用 | 价值 | 备注 |
|---|---|---|---|
| `POST /api/v2/projects/{projectUuid}/query/field-values` | 筛选器候选值搜索 | 中高 | 本仓无对应 API；MCP 的 `search_field_values` 可复用同一 service |
| `GET /api/v2/projects/{projectUuid}/query/history` | 查询历史 | 中 | 本仓 v1 只有「图表版本历史」(`/saved/:chartUuid/history`)，不是查询历史 |
| `GET /api/v2/projects/{projectUuid}/defaults` | 项目默认值 | 中 | 本仓无对应 |

---

## 3. 有等价实现 → 不补（17 条）

| 上游 v2 端点 | 本仓等价 | 说明 |
|---|---|---|
| `GET /api/v2/projects/{projectUuid}/dashboards/{dashboardUuid}` | `GET /api/v1/dashboards/{uuid}` | 单条详情，v1 已有 |
| `GET /api/v2/projects/{projectUuid}/saved/{chartUuid}` | `GET /api/v1/saved/{uuid}` | 单条详情，v1 已有 |
| `GET /api/v2/projects/{projectUuid}/dashboards/{dashboardUuid}/comments` | `GET /api/v1/comments/dashboards/...` | 看板评论 v1 已有 |
| `GET /api/v2/projects/{projectUuid}/validate`、`/validate/summary`、`/validate/{id}` | `GET/POST /api/v1/projects/{uuid}/validate`、`DELETE /validate/:validationId` | 校验能力等价，v2 只是拆了 summary |
| `POST /api/v2/projects/{projectUuid}/deploy`、`/deploy/{id}/batch`、`/deploy/{id}/finalize` | `/api/v1/dashboards/:uuid/promote`、`/saved/:chartUuid/promote` 等 | 发布能力等价 |
| `POST /api/v2/projects/{projectUuid}/query/{queryUuid}/calculate-total` | `POST /api/v1/projects/{uuid}/calculate-total`（及 `calculate-count` / `calculate-subtotals`） | 计算合计/小计等价 |
| `GET /api/v2/dashboards/{uuid}/schedulers`、`/schedulers/{id}/runs`、`GET /api/v2/saved/{uuid}/schedulers`、`/schedulers/{id}/runs` | `GET /api/v1/schedulers/:projectUuid/list`、`/api/v1/schedulers/:schedulerUuid`、`/api/v1/schedulers/:schedulerUuid/jobs` | 调度列表/运行记录 v1 可查（只是没有按 dashboard/chart 分组的 v2 形状） |
| `GET /api/v2/orgs/{orgUuid}/groups/code`、`/roles/code`、`/users/code` | `/api/v2/orgs/{orgUuid}/code/{groups,roles,users}` | **同一能力，路径命名不同**（本仓旧命名） |

> 这一类的处理原则：**不重写**。如果后续要把 API 收敛到 v2 形状，另立专项做适配层，不算缺口。

---

## 4. 暂缓（13 条，低价值 / 管理向 / 新域）

| 端点 | 为什么暂缓 |
|---|---|
| 角色分配 4 条：`POST /api/v2/projects/{uuid}/roles/assignments/user|group/{id}/set`、`POST /api/v2/orgs/{orgUuid}/roles/assignments/user/{id}/set`、`GET /api/v2/orgs/{orgUuid}/roles/{roleUuid}/assignees` | 权限管理向；自托管若不用自定义角色/组，价值低 |
| `GET /api/v2/dashboards/{uuid}/exports` | 导出记录；本仓已有导出链路，按需再评估 |
| `POST /api/v2/projects/{uuid}/query/compose-sql`、`/query/compose-merge-query` | 查询组合工具；本仓 CLI/SDK 已有组合能力，优先度低 |
| `GET /api/v2/projects/{uuid}/dataCatalog/metrics-with-time-dimensions` | 指标目录辅助（时间维度），使用面窄 |
| `GET /api/v2/feature-flag`（列表） | 本仓只有 `/api/v2/feature-flag/{featureFlagId}`；内部接口，列表形态无业务诉求 |
| Live Sources 4 条：`/api/v2/projects/{uuid}/query-sources`、`/query-sources/queries`、`/queries/status`、`/{id}/schema` | Live Sources 新域，已定「暂缓」（见不处理清单 v2 窗口相关条目） |

---

## 5. 不处理（5 条，EE 已定）

| 端点 | 原因 |
|---|---|
| `/api/v2/projects/{uuid}/direct-access/{contentType}/{contentUuid}/assignments`（及 `.../assignments/{userId}/{roleId}`） | EE Direct Access，本仓未建 EE 授权体系（不处理清单已登记） |
| `/api/v2/projects/{uuid}/pre-aggregates/dashboards/{uuid}/audit`、`/pre-aggregates/materializations`、`/pre-aggregates/stats` | EE Pre-aggregates（不处理清单已登记） |

---

## 6. 维护与复核

- 复核命令（可重复）：

```bash
cd lightdash-i18n
grep -o "'/api/v2[^']*'" packages/backend/src/generated/routes.ts | tr -d "'" \
  | sed 's/:[a-zA-Z]*/{}/g' | sort -u > /tmp/v2_fork.txt
git -C ../lightdash show 2.57.0:packages/backend/src/generated/routes.ts \
  | grep -o "'/api/v2[^']*'" | tr -d "'" | sed 's/:[a-zA-Z]*/{}/g' | sort -u > /tmp/v2_up257.txt
comm -23 /tmp/v2_up257.txt /tmp/v2_fork.txt   # 上游有、本仓没有
```

- **上游升级评估开工前**：与 [`./upstream-not-adopted.md`](./upstream-not-adopted.md) 一起查；已定「不补/不处理」的条目不要再排期。
- **实施顺序建议**：内容删除/回收站/恢复 → field-values → query history → defaults。
- 上一轮登记入口：`docs/README.md` v2 章节。
