# 内容软删除 / 回收站 / 恢复 后端 API

**状态**：**已实施**（2026-12-24）

对应上游 Lightdash 2.57 的 soft delete / recycle bin 能力，本 fork 按裁剪口径落地：
只支持 **chart / dashboard / space** 三类内容进入回收站，data_app 不支持。

## 接口（5 个 v2 端点）

控制器：`packages/backend/src/controllers/v2/ContentController.ts`
（鉴权沿用该文件既有中间件：`allowApiKeyAuthentication` + `isAuthenticated`，用户取 `req.user`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v2/content/{projectUuid}/delete` | 软删除单个内容（body: `ApiContentActionBody<ContentActionDelete>`，`item = {uuid, contentType, source?}`） |
| POST | `/api/v2/content/bulk-action/{projectUuid}/delete` | 批量软删除，逐条执行；无权/不存在的条目进入 `skipped`，响应 `{ deletedCount, skipped }`（类型 `ContentBulkSoftDeleteResults`，因 common 冻结，声明在 ContentService.ts 内） |
| GET | `/api/v2/content/deleted` | 回收站列表，query：`projectUuids`（必填）、`page`、`pageSize`、`search`、`contentTypes`、`deletedByUserUuids`；返回 `ApiDeletedContentResponse`（`DeletedContentSummary[]`，按 `deleted_at` 倒序分页） |
| POST | `/api/v2/content/{projectUuid}/restore` | 恢复（body: `ApiRestoreContentBody`，`item = {uuid, contentType}`），清空 `deleted_at` / `deleted_by_user_uuid` |
| DELETE | `/api/v2/content/{projectUuid}/permanent` | 永久删除（body: `ApiPermanentlyDeleteContentBody`），对已软删的行做**物理删除**；未软删的行不可通过此接口硬删 |

契约类型来自 `@lightdash/common` 的 `softDelete.ts`（本轮 common 冻结，未改动）。

## 软删除语义

- 落库方式：在内容行上打 `deleted_at`（timestamp，可空）+ `deleted_by_user_uuid`（uuid，可空）。
  两列**已存在**：本分支此前已合入上游的 5 个 soft-delete 迁移
  （`20260205132424_add_soft_delete_to_saved_queries` / `20260205192030_add_soft_delete_to_dashboards`
  / `20260206064344_add_soft_delete_to_saved_sql` / `20260206163809_add_soft_delete_to_spaces`
  / `20260206092529_add_soft_delete_to_scheduler`，均含两个 partial index）。
  **本轮未新建迁移**（重复加列无意义），仅补齐了实体的类型声明
  （`entities/savedCharts.ts` / `dashboards.ts` / `spaces.ts` / `savedSql.ts`）。
- 涉及的表：chart 按 uuid 自动路由到 `saved_queries`（dbt explore 图表）或
  `saved_sql`（SQL 图表）；dashboard → `dashboards`；space → `spaces`。
- 双重防护：软删除只更新 `deleted_at IS NULL` 的行；恢复 / 永久删除只作用于
  `deleted_at IS NOT NULL` 的行。落空时抛 `NotFoundError`（区分「不存在或已删」与「不在回收站」两种文案）。
- 普通内容列表（`GET /api/v2/content`，`ContentModel.findSummaryContents`）已把
  UNION ALL 包进子查询并统一加 `WHERE deleted_at IS NULL`，软删除的内容不再出现在常规列表。
  `ContentFilters.deleted` 为 true 时不加该过滤（与上游一致，data_app 配置原有逻辑不受影响）。

## 权限口径

沿用本仓 ContentService 既有的可见性判定：

1. 项目级：`projectModel.getSummary` + `user.ability.cannot('view', subject('Project', …))` → `ForbiddenError`；
   回收站列表按 `getAllByOrganizationUuid` + `ability.can('view', Project)` 交集过滤项目。
2. 空间级（删除/恢复/永久删除）：`spaceModel.getUserSpacesAccess(user.userUuid, [spaceUuid])`
   + `hasViewAccessToSpace(user, space, access)`，无权抛 `ForbiddenError`。
   空间类内容的空间即其自身（已软删的空间行仍可解析）。

注意：这是**查看级**口径（比上游「逐服务 delete 校验」宽松）。如需收紧为编辑/删除级，
应在上层再叠加 `ability` 的 `delete` 判定，本报告已在交付说明中列出。

## 裁剪口径与级联策略

- **data_app 不进回收站**：删除请求收到 `data_app` 直接抛
  `ParameterError('Data apps are not supported by the recycle bin in this build')`；
  回收站列表查询也不会产生 data_app 分支。
- **空间级联（保守策略）**：删除空间只软删空间行本身，**不动**其下的图表/看板；
  恢复同理（子内容从未被软删，无需恢复）。上游 2.57 的级联计数语义本仓没有，
  代码注释中已写明该取舍。
- **看板内嵌图表不进回收站**：挂在 dashboard 下的图表（`space_id`/`space_uuid` 为空）
  没有归属空间，删除/恢复/列表均排除，删除时抛 `ParameterError`（提示应删除所属看板）。

## 已知边界

- 图表恢复/永久删除按 uuid 在 `saved_queries` 与 `saved_sql` 两表顺序探测，先命中先处理。
- 回收站列表按项目过滤（用户可见项目交集），**不做**空间级可见性过滤——已软删内容所在的
  空间本身可能已被删除，空间过滤会导致列表不稳定；上游 2.57 同样只做项目级 gate。
- 永久删除只删内容行本身（与现有 `SavedChartModel.delete` / `SpaceModel.deleteSpace`
  的硬删口径一致），不清理版本表/校验记录等关联数据（依赖既有外键行为）。
- 删除空间后，其子内容仍会出现在常规内容列表中（本层未做「父空间已删则隐藏子内容」，
  上游在 chart/dashboard 配置里有该过滤）；如需要可后续在各 content configuration 中补
  `whereNull(spaces.deleted_at)`。
- 本轮未运行 `pnpm generate-api`，OpenAPI 产物由主控统一生成。

## 测试

- `packages/backend/src/models/ContentModel/ContentModel.softDelete.test.ts`（13 用例，knex-mock-client）
- `packages/backend/src/services/ContentService/ContentService.softDelete.test.ts`（8 用例，jest mock）

运行：

```bash
cd packages/backend
TZ=UTC ../../node_modules/.bin/jest --config jest.config.dev.js \
  src/models/ContentModel/ContentModel.softDelete.test.ts \
  src/services/ContentService/ContentService.softDelete.test.ts
```
