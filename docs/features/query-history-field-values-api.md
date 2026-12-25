# v2 查询历史与筛选器候选值接口

**已实施**（2026-12-24）

本文件描述 v2 查询 API 新增的两个接口：

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/v2/projects/{projectUuid}/query/history` | `GET` | 查询历史（分页） |
| `/api/v2/projects/{projectUuid}/query/field-values` | `POST` | 筛选器候选值搜索（异步） |

两个接口都挂在既有的 `QueryController`（`packages/backend/src/controllers/v2/QueryController.ts`）上，
鉴权沿用该文件既有写法：`@Middlewares([allowApiKeyAuthentication, isAuthenticated])`。

> 注意：本次改动**没有**运行 `pnpm generate-api`，OpenAPI 规范需要在控制器变更后由主控统一重新生成。

---

## 1. `GET /api/v2/projects/{projectUuid}/query/history`

### 1.1 请求

Query 参数：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `page` | number | `1` | 页码，从 1 开始 |
| `pageSize` | number | `25` | 每页条数，服务端上限 `100` |
| `status` | `QueryHistoryStatus[]` | 空 | 按状态过滤，可重复传参（`ready` / `error` / `pending` / `cancelled`） |
| `context` | `QueryExecutionContext[]` | 空 | 按执行上下文过滤（如 `explore`、`sqlRunner`、`filterAutocomplete`） |
| `triggeredBy` | string | 空 | 触发者（注册用户的 user uuid）；不传时只看自己的运行记录 |
| `search` | string | 空 | 模糊匹配编译后的 SQL 或 explore 名 |
| `createdAfter` | ISO date string | 空 | 只返回该时刻（含）之后创建的记录 |
| `createdBefore` | ISO date string | 空 | 只返回该时刻（含）之前创建的记录 |

日期参数是 ISO 字符串，解析失败直接返回 `ParameterError`（不会被静默忽略）。

### 1.2 响应

```jsonc
{
  "status": "ok",
  "results": {
    "data": [ /* QueryHistory[] */ ],
    "pagination": {
      "page": 1,
      "pageSize": 25,
      "totalPageCount": 3,
      "totalResults": 62
    }
  }
}
```

`data` 的每一项就是 common 里已有的 **`QueryHistory`** 类型
（`packages/common/src/types/queryHistory.ts`），字段与本仓 `query_history` 表一一对应：

| `QueryHistory` 字段 | `query_history` 列 | 说明 |
| --- | --- | --- |
| `queryUuid` | `query_uuid` | 查询 uuid，也是拉取结果的 key |
| `createdAt` | `created_at` | 创建时间（列表按此倒序） |
| `createdBy` / `createdByUserUuid` / `createdByAccount` | `created_by_user_uuid` / `created_by_account` | 注册用户写在 `created_by_user_uuid`，匿名/JWT 账号写在 `created_by_account` |
| `organizationUuid` / `projectUuid` | `organization_uuid` / `project_uuid` | 归属 |
| `context` | `context` | 执行上下文（`QueryExecutionContext`） |
| `status` | `status` | `QueryHistoryStatus` |
| `metricQuery` | `metric_query` | 语义查询的 metric query（JSONB） |
| `compiledSql` | `compiled_sql` | 编译后的 SQL |
| `fields` | `fields` | 字段元信息（JSONB） |
| `requestParameters` | `request_parameters` | 发起查询时的请求参数（JSONB），可用于「重跑」 |
| `parameters` / `usedParameters` | `used_parameters` | 本次实际生效的参数 |
| `totalRowCount` / `warehouseExecutionTimeMs` / `error` | 同名列 | 结果行数 / 仓库耗时 / 错误信息 |
| `cacheKey` | `cache_key` | 结果缓存 key |
| `pivotConfiguration` / `pivotValuesColumns` / `pivotTotalColumnCount` | 同名列 | 透视相关 |
| `resultsFileName` / `resultsCreatedAt` / `resultsUpdatedAt` / `resultsExpiresAt` | 同名列 | 结果文件（S3）信息与过期时间 |
| `columns` / `originalColumns` | 同名列 | 结果列（透视前 / 后） |
| `warehouseQueryId` / `warehouseQueryMetadata` | 同名列 | 仓库侧查询 id 与元信息 |
| `defaultPageSize` | `default_page_size` | 默认分页大小 |

### 1.3 数据来源与过滤维度

数据直接来自本仓已有的 **`query_history` 表**
（实体：`packages/backend/src/database/entities/queryHistory.ts`），
**没有新表、没有迁移**。写入方是 `AsyncQueryService` 执行查询时的既有逻辑
（`AsyncQueryService.executeAsyncQuery` → `queryHistoryModel.create/update`），
所以这个接口读到的就是「这个仓已经在记的东西」。

新增的读取方法：`QueryHistoryModel.listByProjectUuid()`
（`packages/backend/src/models/QueryHistoryModel/QueryHistoryModel.ts`），
沿用该文件既有的 knex 风格，顺序为 `created_at desc, query_uuid desc`，
支持以下过滤维度：

- **project**：`project_uuid = ?`（始终生效，跨项目不可见）
- **triggeredBy / createdBy**：两列分开过滤——
  `created_by_user_uuid = ?`（注册用户）与 `created_by_account = ?`（匿名 / API key 账号）
- **status**：`status in (...)`
- **context**：`context in (...)`
- **时间范围**：`created_at >= ?` / `created_at <= ?`
- **search**：`compiled_sql ILIKE %s%` 或 `metric_query->>'exploreName' ILIKE %s%`

分页是「先 count 再取页」，返回 `page` / `pageSize` / `totalPageCount` / `totalResults`。

### 1.4 权限模型

- Service 层要求调用者对项目有 `view Project` 能力，否则 `ForbiddenError`。
- **默认只返回调用者自己触发的运行记录**（与上游 2.57 「My query history」一致）：
  注册用户按 `created_by_user_uuid`，匿名账号按 `created_by_account`。
- 显式传 `triggeredBy=<user uuid>` 时，列表扩大到该用户的记录（仍然限定在同一个项目内）。

---

## 2. `POST /api/v2/projects/{projectUuid}/query/field-values`

### 2.1 请求体

复用 common 已有的 `ExecuteAsyncFieldValueSearchRequestParams`
（`packages/common/src/types/fieldValueSearch.ts`）：

```jsonc
{
  "table": "orders",            // explore base table 或 join alias
  "fieldId": "orders_status",   // 维度 id
  "search": "shipped",          // 候选值包含该字符串
  "limit": 50,                  // 可选，默认 50
  "filters": { "and": [] },     // 可选，附加过滤条件（and filter group）
  "forceRefresh": false,        // 可选，绕过结果缓存
  "invalidateCache": false,     // 可选，作废结果缓存
  "parameters": {}              // 可选，项目参数
}
```

### 2.2 响应

```jsonc
{
  "status": "ok",
  "results": {
    "queryUuid": "…",        // 异步查询 uuid
    "valueFieldId": "orders_status",  // 实际取值的维度 id
    "labelFieldId": null     // 本 fork 没有 autocomplete label 维度，恒为 null
  }
}
```

和这个 API 家族里的其它查询一样，**接口只负责发起查询**：
候选值本身通过 `GET /api/v2/projects/{projectUuid}/query/{queryUuid}`（分页读结果）
或 `GET /api/v2/projects/{projectUuid}/query/{queryUuid}/results`（流式读）获取。

### 2.3 实现落点与理由

落点：`AsyncQueryService.executeAsyncFieldValueSearch()`
（`packages/backend/src/services/AsyncQueryService/AsyncQueryService.ts`）。

流程：

1. 校验 `Project` 的 `view` 能力、`limit` 必须是正整数、`filters` 必须是 and filter group。
2. 复用 **`ProjectService._getFieldValuesMetricQuery`**（本仓既有逻辑，
   `AsyncQueryService extends ProjectService`，因此可以直接调用，**没有改动 ProjectService**）：
   - 按 `table` 找 explore（先 base table，再 join alias；join alias 时把 `fieldId` 里的表名替换成 base table）
   - 校验字段存在且是维度
   - 组装 metric query：维度 = 目标字段，filters = `INCLUDE [search]` + `NOT_NULL`，
     额外把调用方传入的、且存在于该 explore 中的过滤条件拼进去
   - sort = 目标维度升序，limit = 请求的 limit（上限由 `lightdashConfig.query.maxLimit` 兜底）
3. 把这个 metric query 交给 **`executeAsyncMetricQuery`** 执行。

**为什么复用 `executeAsyncMetricQuery`，而不是照抄上游 2.57 那套独立的
`prepareMetricQueryAsyncQueryArgs + executeAsyncQuery` 流程？**

- 本仓 `AsyncQueryService extends ProjectService`，`_getFieldValuesMetricQuery` 已经是既有能力，
  复用它就等于把「候选值搜索」的语义完全对齐到 MCP 的 `search_field_values` /
  v1 的 `searchFieldUniqueValues`，不会再出现两套「拼 metric query」的规则漂移。
- `executeAsyncMetricQuery` 已经处理好了：explore 权限校验、client-use 白名单
  （`assertExploreAllowedForAdhocQuery`）、用户属性过滤、时区、参数合并、SQL 编译、
  结果缓存与缓存失效、worker / scheduler 调度、analytics 埋点。
  候选值搜索复用它，等于免费拿到上面这一整套行为，且不会漏掉任何一条。
- 上游那套独立流程里还有一大块是本 fork 根本没有的能力
  （`filterAutocomplete` 静态候选值、`optionsFromDimension` 换源 explore、
  `labelDimension`），照抄进来只会得到一堆走不到分支的死代码。
- 契约类型 `ExecuteAsyncFieldValueSearchRequestParams` / `ApiExecuteAsyncFieldValueSearchResults`
  已经在 common 里写好并导出，不需要再动 common。

### 2.4 与 v1 / MCP 的差异

| | v2 `/query/field-values` | v1 `searchFieldUniqueValues` / MCP `search_field_values` |
| --- | --- | --- |
| 返回 | 异步：queryUuid + 值字段 id | 同步：直接返回候选值 |
| 看板上下文（`sql_filter` 行级权限） | 不支持（未透传 dashboard 上下文） | 支持（会解析并校验看板上下文） |
| 探索白名单 / client-use 范围 | 走 `executeAsyncMetricQuery` 的既有校验 | v1 自己的 allow-list 校验 |

---

## 3. 已知边界

1. **没有重新生成 OpenAPI**：`packages/backend/src/generated/**` 未更新，需要主控在收尾时执行
   `pnpm generate-api`。
2. **路由顺序**：`GET /history` 必须声明在 `GET /{queryUuid}` 之前，
   否则 `history` 会被当成 `queryUuid` 匹配（本次已按上游做法放在类首）。
3. **query history 的 `request_parameters` 记录的是等价 metric query**：
   候选值搜索最终走的是 `executeAsyncMetricQuery`，因此 `query_history.request_parameters`
   里存的是该 metric query 的请求参数（`{context, query: metricQuery}`），
   而不是上游那种独立的 field value search 参数。搜索词本身以 `INCLUDE` 过滤条件的形式
   保留在 metric query 里，可以重放。
4. **`labelFieldId` 恒为 `null`**：本 fork 没有 filter autocomplete 的 label 维度配置。
5. **`triggeredBy` 只支持注册用户的 user uuid**：匿名 / API key 账号没有可分享的 user uuid，
   这类账号只能看到自己的记录。
6. **field value search 不透传看板上下文**：调用方无法指定 dashboard，
   因此 dbt `sql_filter`（行级权限）在这条路径上按 NA 处理（同 v2 其它接口）。
7. **`search` 是 SQL 模糊匹配**（`ILIKE`），没有全文检索索引，数据量大时是顺序扫描。
8. **`filters` 只做顶层形状校验**（必须是 and filter group）：
   不在 explore 里的过滤字段会被丢弃，并在 service 日志里打印 warning
   （沿用 `_getFieldValuesMetricQuery` 的既有行为）。
9. **common 未改动**：本次没有新增 common 类型，
   `packages/common/src/types/queryHistoryList.ts` **没有创建**，
   `packages/common/src/index.ts` **不需要**新增 export。
   查询历史的分页响应类型定义在 backend：
   `packages/backend/src/services/AsyncQueryService/types.ts` → `QueryHistoryListResult`。
