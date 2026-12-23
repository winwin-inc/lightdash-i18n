# Git 写回补齐：仓库文件浏览 / 删除 + PR 列表

**已实施**（2026-12-23）

本仓（Lightdash fork，产品版本 2.8.14）的 git 写回能力原本只能「建分支 → 改文件 → 提 PR」，缺「浏览/删除仓库文件」和「列出 PR」两个环节，as-code 写回闭环不完整。本轮在既有 `GitIntegrationService` 上补齐这两块，**只做后端**，未做前端页面。

上游参考：`lightdash` 2.57.0（commit `62ce87b9f0f4e296ccdb8f318a06e9f7ce937f5e`）的
`packages/backend/src/controllers/gitFilesController.ts`、
`packages/backend/src/controllers/pullRequestsController.ts`
及其对应的 `GitIntegrationService` / `PullRequestsService`。

---

## 1. 新增接口

全部挂在既有 git 接口族前缀下（**不新建 controller**，沿用
`packages/backend/src/controllers/gitIntegrationController.ts`，
路由前缀 `/api/v1/projects/{projectUuid}/git-integration`）。

| 方法     | 路径                                                   | 说明                                   |
| -------- | ------------------------------------------------------ | -------------------------------------- |
| `GET`    | `/api/v1/projects/{projectUuid}/git-integration/branches/{branch}/files?path=<path>` | 浏览仓库：路径是文件返回内容，是目录返回条目；`path` 省略时列出仓库根目录 |
| `DELETE` | `/api/v1/projects/{projectUuid}/git-integration/branches/{branch}/files` | 删除仓库文件（body：`path`、`sha`，可选 `message`） |
| `GET`    | `/api/v1/projects/{projectUuid}/git-integration/pull-requests` | 列出写回产生的 PR / MR              |

既有路由（未改动）：`POST /git-integration/pull-requests/custom-metrics`、
`POST /git-integration/pull-requests/custom-dimensions`、`GET /git-integration/branches`。

请求/响应类型定义在 `packages/common/src/types/gitIntegration.ts`（在既有类型上扩展，未另起平行类型）：

- `GitFileEntry`、`GitFileOrDirectory`（判别联合：`directory` / `file`）
- `GitPullRequest`、`GitPullRequestState`
- `ApiGitFileOrDirectoryResponse`、`ApiGitFileDeletedResponse`、`ApiGitPullRequestsResponse`

### 响应样例

```jsonc
// GET .../files?path=models/lightdash
{
  "status": "ok",
  "results": {
    "type": "directory",
    "entries": [
      { "name": "my_model.yml", "path": "models/lightdash/my_model.yml", "type": "file", "size": 120, "sha": "abc123" }
    ]
  }
}

// GET .../files?path=models/lightdash/my_model.yml
{
  "status": "ok",
  "results": { "type": "file", "content": "version: 2\n...", "sha": "abc123", "path": "models/lightdash/my_model.yml" }
}

// DELETE .../files
{ "status": "ok", "results": { "deleted": true } }

// GET .../pull-requests
{
  "status": "ok",
  "results": [
    {
      "title": "Adds `new_metric` custom metric",
      "url": "https://github.com/owner/repo/pull/12",
      "number": 12,
      "state": "open",          // open | closed | merged
      "createdAt": "2026-12-21T10:00:00Z",
      "headBranch": "lightdash-john-doe-a1b2",
      "baseBranch": "main",
      "author": "octocat"       // null when the provider does not report it
    }
  ]
}
```

---

## 2. 鉴权口径

沿用本仓既有的 git 接口鉴权，**没有引入新的鉴权方式**：

- **HTTP 层**：读接口用 `@Middlewares([allowApiKeyAuthentication, isAuthenticated])`；
  删除接口额外带 `unauthorisedInDemo`（与既有写回接口一致，写操作在 demo 环境禁用）。
- **能力层**（在 `GitIntegrationService` 内，与既有 `createPullRequest` 同源）：
  - 读（`listFiles` / `listPullRequests`）：`view` `Project`（`organizationUuid` + `projectUuid`），
    不满足 → `ForbiddenError`。
  - 写（`deleteFile`）：`manage` `CustomSql`（与 `createPullRequest` 完全相同的判定），
    不满足 → `ForbiddenError`。
- **Git 凭证**：新增私有方法 `getRepoCredentials(user, projectUuid)`，其 token 解析逻辑
  **完全复用**既有 `getGitProps`（已把 `getGitProps` 重构为调用它，行为不变）：
  - GitHub：先取组织级 GitHub App installation token（`getInstallationId` + `getOrUpdateToken`），
    取不到则回落到项目配置的 personal access token；
  - GitLab：只支持项目 personal access token。
  - provider 抽象沿用既有 `clients/github/Github.ts` 与 `clients/gitlab/Gitlab.ts`
    （新增 `getFileOrDirectory` / `deleteFile` / `listPullRequests`，
    GitLab 另加 `getDirectoryContents`），鉴权方式与既有 `getFileContent` / `updateFile` 一致
    （GitHub user token / GitLab `PRIVATE-TOKEN`）。
- 缺项目 / 缺 git 配置时沿用既有行为：`getProjectRepo` 抛 `ParameterError`，
  无可用 token 抛 `ParameterError`（与既有写回路径一致，未改成 `NotFoundError`）。

---

## 3. 删除的引用保护（取舍）

`deleteFile` 的保护口径：**禁止在「项目部署所用的分支」上删除**，其他分支放行。

- 判定分支 = 项目 dbt 连接里配置的分支（`getProjectRepo().branch`，即 `mainBranch`）。
- 在该分支上删除 → `ForbiddenError`，提示改用特性分支 + PR 合并。
- 理由：项目编译产物直接来自该分支上的 dbt 文件；Lightdash 写回产物（as-code YAML、
  `models/lightdash/**` 下由 Lightdash 创建的 SQL/YML）也在同一分支上。直接删除会让已部署内容
  在下一次编译时缺失/报错。特性分支 + PR 评审是本仓写回流程本来的保护手段。

**明确没有做的事**（取舍记录）：

- 没有维护「Lightdash 写回产物文件清单」并据此禁止删除。理由：本仓没有 PR/产物台账
  （见第 4 节），write-back 产物就是仓库里的普通文件，靠分支保护 + PR 评审即可覆盖；
  维护清单需要新增持久化，超出本轮范围。
- 没有删除前的内容快照 / 回滚兜底。删除是 provider 侧的一次 commit，误删只能靠 git 历史回滚。
- 也没有校验被删文件是否仍被其它 as-code 资源引用——本仓没有引用图，无法判断，
  这一点在文档中显式记为已知边界。

---

## 4. 与上游的差异（裁剪项）

| 上游 2.57 能力                       | 本仓处理                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `GET /projects/{uuid}/git/branches`  | 已有等价物 `GET /git-integration/branches`（未动）                                                                |
| `GET .../files`（文件/目录）          | 实现为 `GET /git-integration/branches/{branch}/files`                                                             |
| `PUT .../files`（写文件）             | **未实现**：本仓已有 `updateFile` / `createPullRequest` 写回链路，单独开放任意文件写入会绕过「建分支 + PR」流程 |
| `POST .../branches`（建分支）        | **未实现**：同上，写回流程内部建分支                                                                             |
| `POST .../pull-request`（从分支提 PR） | **未实现**：同上                                                                                                |
| `DELETE .../files`（删文件）          | 实现为 `DELETE /git-integration/branches/{branch}/files`                                                         |
| `GET /projects/{uuid}/pull-requests`  | 实现为 `GET /git-integration/pull-requests`；**数据来源不同**，见下                                                  |
| 上游 `SourceCode` 能力项 / 受保护分支 | 本仓没有 `SourceCode` subject 与 protected branch 概念，改用 `Project`(view) + `CustomSql`(manage) 与「部署分支」判定 |
| 上游 `PullRequestsModel`（DB 台账）   | **未引入**。上游 PR 列表来自数据库台账（`pull_requests` 表），本轮不碰 `database/`、不新增 migration，改由 provider API 实时解析 |

PR 列表的筛选口径：只返回 **写回分支** 产生的 PR —— 源分支以 `lightdash-` 开头
（写回建分支的命名约定：`lightdash-<user>-<nanoid4>`），结果按 `createdAt` 倒序。
非写回分支的普通 PR（如 `chore/bump-dependencies`）不返回。

---

## 5. 已知边界

1. **PR 列表只反映仓库里现存的 PR**：没有数据库台账，被关闭/删除的 PR 不再出现，
   也没有「Lightdash 写回产生」的权威记录。
2. **单次拉取上限**：GitHub `pulls.list` 与 GitLab `merge_requests` 均取 `per_page=100`，
   不做分页；仓库 PR 超过 100 个时只返回最近 100 个（GitLab 的 MR 按 iid 倒序，
   GitHub 按更新时间）。GitLab 目录列举做了分页（`per_page=100`，最多 10 页 = 1000 条）。
3. **GitLab 目录条目 `size` 恒为 0**：GitLab tree API 不返回 blob 大小，仅供展示，不参与任何判定。
4. **`sha` 由调用方提供**：删除接口要求调用方传入文件 `sha`（先 `GET .../files` 拿到），
   GitHub 用它做乐观锁，GitLab 用作 `last_commit_id`；`sha` 不匹配时 provider 会报错。
5. **GitHub Enterprise / GitLab 自建域名**：沿用既有 `hostDomain` 参数传递，行为与既有写回接口一致。
6. **无前端**：本轮只有后端接口，前端仓库浏览页 / PR 列表页未实现。
7. **OpenAPI 未重新生成**：按纪律未执行 `pnpm generate-api`，需由主控统一生成。

---

## 6. 代码位置

| 文件                                                    | 变更                                            |
| ------------------------------------------------------- | ----------------------------------------------- |
| `packages/common/src/types/gitIntegration.ts`            | 新增文件 / 目录 / PR 相关类型                    |
| `packages/backend/src/clients/github/Github.ts`          | `getFileOrDirectory` / `deleteFile` / `listPullRequests` |
| `packages/backend/src/clients/gitlab/Gitlab.ts`          | `getFileOrDirectory` / `getDirectoryContents` / `deleteFile` / `listPullRequests` |
| `packages/backend/src/services/GitIntegrationService/GitIntegrationService.ts` | `getRepoCredentials`（抽取）+ `listFiles` / `deleteFile` / `listPullRequests` |
| `packages/backend/src/controllers/gitIntegrationController.ts` | 三个新路由                                  |
| `packages/backend/src/services/GitIntegrationService/GitIntegrationService.test.ts` | 新增 8 个聚焦单测                            |
