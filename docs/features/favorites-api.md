# 收藏（favorites）接口

> 状态：**已实施**（2026-12-23，分支 `feat/favorites-api`）
> 背景：上游 Lightdash 2.57 窗口引入收藏能力，本 fork 的前端 UI（Data App 星标、个人应用收藏弹窗）已随之内置，但后端接口缺失，点星标必然 404。本轮补齐后端，前端零改动。

## 1. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v1/projects/{projectUuid}/favorites` | 返回当前用户在项目下的收藏列表 |
| `PATCH` | `/api/v1/projects/{projectUuid}/favorites` | 切换收藏，body `{ contentType, contentUuid }` |

`contentType` 取 `ContentType`：`chart` / `dashboard` / `space` / `data_app`。

对应前端调用点：
- `packages/frontend/src/hooks/favorites/useFavorites.ts`
- `packages/frontend/src/hooks/favorites/useFavoriteMutation.ts`
- 消费入口 `packages/frontend/src/providers/Favorites/FavoritesProvider.tsx`（只取 `item.data.uuid` 集合）、`packages/frontend/src/features/apps/components/AppHeader.tsx`（星标按钮）

## 2. 数据模型

新表 `user_favorites`（迁移 `packages/backend/src/database/migrations/20261223100000_add_user_favorites_table.ts`）：

| 列 | 说明 |
|---|---|
| `user_favorite_uuid` | 主键 |
| `user_uuid` | 用户，外键 `users` 级联删除 |
| `project_uuid` | 所属项目，外键 `projects` 级联删除 |
| `content_type` | `chart` / `dashboard` / `space` / `data_app` |
| `content_uuid` | 内容 uuid |
| `created_at` | 收藏时间 |

约束：`unique(user_uuid, content_type, content_uuid)`；索引 `(user_uuid, project_uuid)`。

## 3. 权限口径（fork 版，裁掉上游 EE 依赖）

1. 项目可见性：`projectModel.getSummary` + `user.ability.cannot('view', subject('Project', project))` → `ForbiddenError`。
2. 空间可见性：`spaceModel.find({ projectUuid })` + `spaceModel.getUserSpacesAccess` + `hasViewAccessToSpace`（与 `PinningService` 同口径）得到 `allowedSpaceUuids`。
3. 分类判定：
   - **图表**：slug 解析为 uuid（`savedChartModel.get`）；要求属于本项目，且所在空间可见；图表若属于某个看板（无独立空间）则按所属看板的空间判定。
   - **看板**：`dashboardModel.getByIdOrSlug(uuid, projectUuid)`；要求属于本项目且空间可见。
   - **空间**：必须在 `allowedSpaceUuids` 内。
   - **Data App**：`appModel.getApp(appId, projectUuid)`；`space_uuid` 非空 → 该空间需可见；为空（个人应用）→ 项目可见即可，与 fork 现有 app 列表口径一致。
4. GET 侧同样按上述规则过滤，用户无权看到的内容不会出现在收藏列表。

### 与上游的差异（裁剪说明）

| 上游做法 | 本 fork 做法 | 原因 |
|---|---|---|
| `DirectAccessService.findSharedWithMeUuids` 直接授权内容 | 不移植 | 本 fork 未移植 EE Direct Access，改为纯空间权限判定 |
| `SpacePermissionService.resolveAccess` / `getAccessibleSpaceUuids` | `SpaceModel.getUserSpacesAccess` + `hasViewAccessToSpace` | fork 现有权限设施 |
| 个人应用（personal app）一律拒绝收藏 | **支持收藏** | fork 的 UI 入口就是 Data App 星标 + 个人应用收藏弹窗 |

## 4. 代码位置

| 层 | 文件 |
|---|---|
| 实体 | `packages/backend/src/database/entities/userFavorites.ts` |
| 迁移 | `packages/backend/src/database/migrations/20261223100000_add_user_favorites_table.ts` |
| Model | `packages/backend/src/models/UserFavoritesModel.ts` |
| Service | `packages/backend/src/services/FavoritesService/FavoritesService.ts` |
| Controller | `packages/backend/src/controllers/favoritesController.ts` |
| 注册 | `packages/backend/src/models/ModelRepository.ts`、`packages/backend/src/services/ServiceRepository.ts`、`packages/backend/src/@types/knex-tables.d.ts` |
| 单测 | `packages/backend/src/services/FavoritesService/FavoritesService.test.ts`（10 例） |

## 5. 已知边界

1. 迁移尚未在真实数据库执行（沙箱无库），上线前需跑 `pnpm -F backend migrate` 并实测 GET/PATCH。
2. `getFavoriteApps` 依赖 `app_versions` 关联取最新版本；没有任何 version 的 app 不会出现在收藏列表（收藏写入本身成功）。
3. 收藏项的 `pinnedListUuid` / `pinnedListOrder` 固定为 `null`——收藏与置顶列表是两套数据（与上游一致）。
4. 个人应用可见性按「项目可见即可」，与 fork 现有 app 列表一致；若后续要收紧为「仅创建者/管理员」，需追加 `created_by` 判定。

## 6. 相关文档

- 上游缺口盘点与分级：`docs/v2/v2-backend-api-gaps.md`（在 `feat/cli-as-code-p0` 分支上，合入后可见）
- 上游对照：Lightdash tag `2.57.0`（commit `62ce87b9f0f4e296ccdb8f318a06e9f7ce937f5e`）的 `favoritesController.ts` / `FavoritesService.ts` / `UserFavoritesModel.ts`
