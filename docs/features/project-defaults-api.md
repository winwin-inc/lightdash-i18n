# 项目默认值（project defaults）后端接口

**状态**：**已实施**（2026-12-24）

上游 Lightdash 2.57 有 `ProjectDefaults`（项目级默认设置）并在 `projects` 表新增 `project_defaults`（jsonb）列存储，本 fork 按同一契约补齐了后端接口。

> ⚠️ **本轮只落库与暴露，尚未在查询链路生效。**
> 本 fork 的查询生成链路（explore 编译 / 过滤器 / column totals）**不会读取**这两个默认值，因此写入 `case_sensitive` / `column_totals` 目前**不会改变任何查询行为**。真正生效还需要后续单独一轮改动（见文末「还需要什么」）。

## 接口

基路由：`/api/v2/projects/{projectUuid}/defaults`
控制器：`packages/backend/src/controllers/v2/ProjectDefaultsController.ts`（TSOA，OpenAPI 需统一重新生成）

| 方法 | 路径 | 说明 | 返回 |
| --- | --- | --- | --- |
| `GET` | `/api/v2/projects/{projectUuid}/defaults` | 读取项目默认值 | `ApiSuccess<ProjectDefaults \| null>` |
| `PUT` | `/api/v2/projects/{projectUuid}/defaults` | 整体替换项目默认值 | `ApiSuccess<undefined>` |

请求体（`PUT`）与响应体（`GET`）共用 `@lightdash/common` 的类型（**本 fork 已定义，不要改 common**）：

```ts
// packages/common/src/types/projectDefaults.ts
export type ProjectDefaults = {
    case_sensitive?: boolean;
    column_totals?: boolean;
};
```

- `GET` 未设置过默认值时返回 `results: null`（数据库列为 NULL）。
- `PUT` 是**整体替换**语义（不是 merge）：请求体里没写的字段在库里就不存在了。
- `PUT` 只接受 `ProjectDefaults` 形状的 body；TSOA 会在生成 OpenAPI 时做 schema 校验。

示例：

```bash
curl -H "Authorization: ApiKey $LDPAT" \
  "$SITE_URL/api/v2/projects/$PROJECT_UUID/defaults"

curl -X PUT -H "Authorization: ApiKey $LDPAT" -H 'Content-Type: application/json' \
  -d '{"case_sensitive": false, "column_totals": false}' \
  "$SITE_URL/api/v2/projects/$PROJECT_UUID/defaults"
```

## 权限口径

| 接口 | 要求 | 实现 |
| --- | --- | --- |
| `GET` | 项目 **view**（可见性） | `projectModel.getSummary(projectUuid)` + `account.user.ability.cannot('view', subject('Project', { projectUuid, organizationUuid }))` → `ForbiddenError` |
| `PUT` | 项目 **update**（可管理项目的成员） | `projectModel.getSummary(projectUuid)` + `user.ability.cannot('update', subject('Project', { projectUuid, organizationUuid }))` → `ForbiddenError` |

- 鉴权中间件：`GET` 用 `allowApiKeyAuthentication` + `isAuthenticated`；`PUT` 额外加 `unauthorisedInDemo`（demo 模式下禁止写）。
- 与本仓既有的 `replaceProjectParameters`（同文件 `ProjectService.ts`）口径一致：`update` 能力对应项目 editor/admin 级别的管理能力。
- 读接口用 `Account`（session / PAT / service account 均可），写接口用 `SessionUser`（`req.user`）。

## 数据模型与 jsonb 存取

- 迁移：`packages/backend/src/database/migrations/20261224100000_add_project_defaults_to_projects.ts`
  给 `projects` 表加 `project_defaults` jsonb 可空列（`up` / `down` 都做了 `hasColumn` 幂等保护）。
- 实体：`packages/backend/src/database/entities/projects.ts`
  `DbProject.project_defaults: ProjectDefaults | null`，并加入 `UpdateDbProject` 的可选字段列表。
- Model：`packages/backend/src/models/ProjectModel/ProjectModel.ts`
  - `findProjectDefaults(projectUuid): Promise<ProjectDefaults | null>` —— 读 `project_defaults` 列；项目不存在或列为 NULL 都返回 `null`。
  - `updateProjectDefaults(projectUuid, projectDefaults): Promise<void>` —— **写入时直接绑定普通对象**（`update({ project_defaults: projectDefaults })`），由 pg 驱动负责 JSON 序列化；**不要**自己 `JSON.stringify` 成字符串再存，否则会写成 jsonb 字符串而不是 jsonb 对象。与既有的 `setTableGroups` 写法一致。
  - 更新影响 0 行（项目不存在）时抛 `NotFoundError`。

## 已知边界

1. **未在查询链路生效**（本轮核心边界）：写入的值只是被存下来并被 API 读出来；过滤器大小写敏感性、结果表 column totals 的默认行为**不会**因此改变。
2. `PUT` 是替换而非合并，调用方需要把完整的目标状态一次性提交。
3. 没有 `PATCH`、没有单字段删除接口；清空默认值需要提交一个空对象 `{}`（落库为 `{}`，而不是 `null`）。
4. 目前只有 API，没有任何前端入口；OpenAPI 规范需要主控统一 `pnpm generate-api` 后才会包含这两个接口。
5. `project_defaults` 未纳入项目 yaml（`lightdashProjectConfig`）的导入/导出链路。
6. 迁移只做了静态校验（环境无 psql / docker），未在真实库上执行过。

## 还需要主控做什么

- 执行 `pnpm generate-api` 生成 TSOA 路由与 OpenAPI（`packages/backend/src/generated/**` 由主控统一生成，本轮按要求未执行）。
- 在真实数据库上执行迁移并做一次接口冒烟。
- 若要文档索引可见，需要主控在 `docs/README.md` 补一行（本轮按要求未改）。

## 还需要下一轮做什么（让默认值真正生效）

- 查询生成链路读取 `case_sensitive`（字符串过滤器默认大小写敏感）与 `column_totals`（结果表是否默认计算列合计），并把值透传到 explore/查询编译参数；
- 前端查询构建器读取 `GET` 结果作为默认值，并提供设置入口；
- 若需要，用 yaml 配置项（如 `project_defaults:`）覆盖/初始化该列。
