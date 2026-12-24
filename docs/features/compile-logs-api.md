# 项目 dbt 编译日志（compile logs）后端接口

**状态**：**已实施**（2026-12-23）

为每个项目的服务端 dbt 编译落一条历史日志，并提供查询接口。编译失败时可以从编译日志中直接看错误原因与当时的上下文（谁触发、什么来源、dbt/warehouse 类型），不再需要现场复现。上游 Lightdash 2.57 有对应实现（`project_compile_log` 表 + `projectCompileLogController`），本 fork 按本仓真实编译链路做了裁剪与落地。

## 接口

基路由：`/api/v1/projects/{projectUuid}/compile-logs`（`packages/backend/src/controllers/projectCompileLogController.ts`，TSOA；OpenAPI 需统一重新生成）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/v1/projects/{projectUuid}/compile-logs` | 分页列表，支持过滤与排序 |
| `GET` | `/api/v1/projects/{projectUuid}/compile-logs/{jobUuid}` | 按 job uuid 取单条（即编译时 `jobs` 表的 job uuid） |

### 列表查询参数

- `pageSize` / `page`：分页（`KnexPaginate`，走 `packages/backend/src/database/pagination`）
- `sortBy`：`created_at` | `compilation_source`（默认 `created_at`）
- `sortDirection`：`asc` | `desc`（默认 `desc`）
- `triggeredByUserUuids`：触发人 uuid，逗号分隔
- `source`：编译来源，取值见下

## 权限口径

`projectModel.getSummary(projectUuid)` + `ability.cannot('view', subject('Project', project))` → 抛 `ForbiddenError`（同 `PinningService` 口径）。两个接口都是只读，所以只要求项目 **view** 权限，不要求 manage/update。支持 session、PAT/API key 与 service account（`allowApiKeyAuthentication` + `isAuthenticated`，服务层用 `createAuditedAbility(account)`）。

## 数据模型

表 `project_compile_log`（迁移 `20261224090000_add_project_compile_logs_table.ts`）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `project_compile_log_id` | uuid PK | |
| `organization_uuid` | uuid，FK organizations，CASCADE | |
| `project_uuid` | uuid，FK projects，CASCADE | |
| `user_uuid` | uuid 可空，FK users，SET NULL | 触发人（用户删除后保留日志） |
| `job_uuid` | uuid 可空，FK jobs，SET NULL | 关联编译 job |
| `created_at` | timestamp，默认 now | |
| `compilation_source` | string | 编译来源枚举，见下 |
| `status` | string | `success` / `error` |
| `dbt_connection_type` | string 可空 | 编译时项目的 dbt 连接类型 |
| `request_method` | string 可空 | `CLI` / `WEB_APP` / `BACKEND` 等（区分 CLI 触发与页面触发） |
| `warehouse_type` | string 可空 | 编译时项目的 warehouse 类型 |
| `report` | jsonb 可空 | `{ errorMessage, modelsCount, modelsWithErrorsCount }` |

索引：`(project_uuid, created_at)`、`job_uuid`、`created_at`。

类型在 `packages/common/src/types/projectCompileLog.ts`（`ProjectCompileLog`、`ProjectCompileLogInsert`、`CompilationSource`、`CompilationLogStatus`、`ApiProjectCompileLogResponse`、`ApiProjectCompileLogsResponse` 等），已从 `packages/common/src/index.ts` 导出。Model：`packages/backend/src/models/ProjectCompileLogModel.ts`；Service：`packages/backend/src/services/ProjectCompileLogService/`。

## 编译来源枚举（本仓实际存在的路径）

上游的 `cli_deploy` 在本仓**不存在**（`lightdash deploy` 在本地完成 dbt 编译后直接 `PUT /explores` 推送编译结果，不触发服务端编译），故未收录。实际取值 4 个：

| 取值 | 调用路径 |
| --- | --- |
| `refresh_dbt` | `POST /api/v1/projects/{uuid}/refresh`（`projectController.refresh`）→ `ProjectService.scheduleCompileProject` → `SchedulerClient.compileProject` → `SchedulerTask.compileProject` → `ProjectService.compileProject`。web 刷新按钮与 CLI `lightdash refresh`（`request_method=CLI`）都走这里 |
| `project_connection_form` | 保存项目设置 / warehouse 连接表单 → `ProjectService.updateProjectInProject` → `SchedulerClient.testAndCompileProject` → `SchedulerTask.testAndCompileProject` → `ProjectService.testAndCompileProject` |
| `create_project` | 项目创建即编译：`ProjectService.createProjectWithCompile`（新建项目成功后落一条 success 日志）；预览项目 `createPreview` → `scheduleCompileProject` |
| `initial_setup` | 实例初始化时的首次编译：`InstanceConfigurationService` → `scheduleCompileProject` |

来源通过 `CompileProjectPayload.compilationSource`（scheduler payload，`packages/common/src/types/scheduler.ts`）一路透传，避免靠 `requestMethod` 反推。

## 落日志的挂点

- `ProjectService.compileProject`：成功 / 失败各写一条（错误信息取自异常 message）
- `ProjectService.testAndCompileProject`：同上
- `ProjectService._create`（新建项目）：仅在项目创建成功后写一条 success 日志

写日志失败只记 error 日志、不抛错，不影响编译本身（同 `ProjectOperationLogService.record` 的做法）。成功时 `report` 存最小摘要：`modelsCount`（explores 数）与 `modelsWithErrorsCount`，在 `refreshTablesAndProjectConfig` / `compileAllExplores` 结果里可得；编译未走到该步骤时为 `null`。

## 已知边界与未做的事

- **新建项目编译失败不会落日志**：编译发生在项目行创建之前，`project_compile_log.project_uuid` 对 projects 有外键，无项目可挂（只记录成功后的首次编译）。
- **CLI deploy 不产生服务端编译日志**（本地编译直推 explores，见上）。
- `compileProject` 抢锁失败（项目正在编译，`AlreadyProcessingError`）不落日志，只写 legacy job 错误。
- 报告里没有每步耗时、单 model 级错误明细（如需可扩展 `report` jsonb，无需迁移）。
- 未做前端界面、未生成 OpenAPI（`pnpm generate-api` 由主控统一执行）、日志无保留期清理任务（如需可参照 operation-logs 的 purge 接口）。
- 单测：`packages/backend/src/services/ProjectCompileLogService/ProjectCompileLogService.test.ts`（权限/查询/404，mock model）与 `packages/backend/src/models/ProjectCompileLogModel.test.ts`（knex-mock-client）。
