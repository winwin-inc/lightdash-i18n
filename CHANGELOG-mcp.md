# @lightdash/mcp 更新日志

> 本包版本独立于主站产品版本。与主站 `CHANGELOG.md` 并列于仓库根目录；主站日志不再收录 MCP 专用变更。

## v2.6.0 (2026-12-29)

> 本版主题：**查询类工具的行数上限全面可见**。功能代码与 v2.5.10 一致，本版补齐 chart 类工具的参数说明；
> 次版本号升至 2.6 以标记「截断不再静默」这一行为契约（`structuredContent` 四字段）正式稳定。

-   **文档 / 描述**
    -   `run_saved_chart` 的 `limit`、`run_dashboard_tiles` 的 `limitPerTile` 补参数描述（默认值、超限钳制、
        `structuredContent.truncated` 标记），两个工具描述追加单次行数上限说明（运行时 `LIGHTDASH_MAX_LIMIT`）
    -   `pageSize` 描述修正：不止 `run_metric_query`，`run_saved_chart` 同样提供；后端上限 2500 为默认值
        （`LIGHTDASH_QUERY_MAX_PAGE_SIZE` 可覆盖）

## v2.5.10 (2026-12-29)

-   **工程**
    -   与 v2.5.9 代码内容一致（查询结果截断不再静默，见下条）。v2.5.9 的 tag 误打在 `fix/bugs` 线上，
        其镜像内置的 `@lightdash/common` 落后于 `dev`；v2.5.10 从 `dev` 打，`common` 与主站 v2.9.1 一致。
        部署请使用 v2.5.10，v2.5.9 不上线

## v2.5.9 (2026-12-29)

> 本版主题：**查询结果截断不再静默**。基于 2.5.8；上限值本身不变（`LIGHTDASH_MAX_LIMIT` 默认 5000，由部署 ConfigMap 决定），本版只负责把截断"报出来"。

-   **修复**
    -   `run_metric_query` / `run_semantic_metric_query` 的 `structuredContent` 新增 `rowCount` / `requestedLimit` / `appliedLimit` / `truncated`（= 返回行数 ≥ 实际生效上限），`full` 与非 `full` 模式都带；`truncated=true` 时在 `content` 末尾追加一条中文提示块（CSV 首块逐字节不变）。背景：网关按 `LIGHTDASH_MAX_LIMIT` 静默 clamp `limit`，实测 `limit=20000` 只回 5000 行且无任何标记，调用方直接对返回行求和会低估
    -   `run_dashboard_tiles` 每个磁贴与顶层同样回报 `requestedLimit` / `appliedLimit` / `truncated`（顶层 `truncated` = 任一磁贴达到上限）；`run_saved_chart` 补传 `requestedLimit` / `appliedLimit`
    -   `limit` / `pageSize` 参数描述与工具描述写入运行时上限；`pageSize` 注明是异步轮询的每页行数（后端默认上限 2500），不改变总行数

## v2.5.3 (2026-11-02)

-   **调优**
    -   预检拒绝文案按 `clientUse.scopeApplied` 分流：受控角色（客户使用模式 + 查看者 / 交互式查看者）只说「没有这张数据表的权限 / 请联系客服开通权限」，不再说「该表不存在」，也不再抛看板 / 白名单 / 用户属性等内部术语；非受控角色明确区分「没权限」与「没这张表 / 未索引」
    -   新增 `authorization_unavailable`：客户使用模式白名单取不到授权数据（`rpc_error` / 无邮箱分支）时提示"授权服务不可用，稍后重试"；判定优先于"没权限 / 表名不对"（这类故障下 `/explores` 与目录会被一起清空，否则客户会被误报）
    -   预检拒绝路径绕过缓存重查一次（`forceFresh`）：刚开通看板 / 刚修好用户属性后立即生效，不再被 5 分钟分类缓存判死
    -   `scopeApplied` 未知（老后端 / 未带 projectUuid）时走中性口径："看不到这张表，可能没权限、表名不对或未索引"，不再断言"不是权限问题"
    -   `no_run_metric_query` 补可执行路径（改用 `run_saved_chart` / `run_dashboard_tiles`，或把角色改为交互式查看者）
    -   看板类阻断文案统一为「结论 + 归属」两行结构，第二行固定 `下一步：`；配置类提示补「约 60 秒内生效」；权限类提示带 `associatedCount`
    -   面向调用方的文案不再出现内部开关（移除 `note: MCP_DASHBOARD_STRICT` 与「强制看板模式」字样），统一为「还没有绑定任何看板，需要先绑定看板才能查询」；客户侧统一收敛为「你的账号没有这张数据表的权限 / 请联系客服开通权限」，去掉「可能表名不对」「开放计划」这类推测与模糊表述
-   **新功能**
    -   `get_my_access` 新增 `clientUse` 诊断（`scopeApplied` / `restrictedRole` / `status` / `effectiveProjectRole` / `reason`，不含看板元数据），客服可据此判断"是没授权还是没挂看板"
    -   `getAuthenticatedUser` REST 封装支持 `?projectUuid=`（仅用于拿 `clientUse` 诊断）
-   **工程**
    -   包版本自 2.3.2 直接升至 2.5.3（与主站 2.5.x 对齐；无 2.4.x / 2.5.0 ~ 2.5.2 独立发版）

## v2.3.2 (2026-10-13)

-   **调优**
    -   看板上下文多候选时改为按 name→slug→uuid 排序后取第一个（不再随机）；完整 `candidates` 仍返回，可显式传 `dashboardUuid`

## v2.3.0 ~ v2.3.1 (2026-10-10)

-   **新功能**
    -   会话缺失时返回更明确的原因提示信息
    -   支持 `LIGHTDASH_PUBLIC_SITE_URL`，用于对外链接 / 公共站点基址
    -   查询工具侧增加 explore 可查询性校验（`assertExploreQueryable`），与用户属性 / explore 查询权限联动
-   **文档**
    -   新增马上赢 X 平台 MCP 智能体上手指南（结构、链接、`get_my_access` 用法与临时查询被拒说明等多轮修订）

## v2.1.8 ~ v2.2.1 (2026-10-08)

-   **新功能**
    -   新增 `get_my_access` 工具：返回当前 PAT 的组织角色、项目能力及可查表
-   **调优**
    -   `get_my_access`：默认不返回表名单，需传 `includeExplores=true` 才返回可查表
-   **文档**
    -   新增 MCP 工具与权限对照文档（`docs/mcp/mcp-tools-permissions.md`）及 `get_my_access` 说明
-   **工程**
    -   包版本历经 2.1.8 / 2.1.9 / 2.2.1

## v2.0.8 ~ v2.0.9 (2026-09-14)

-   **调优**
    -   引入统一的 stderr 日志记录，优化 HTTP / 会话 / 工具注册路径的日志输出
-   **文档**
    -   明确 `get_saved_chart` 的 `chartKind` / `chartType` 及 `groups` 字段约定
-   **工程**
    -   包版本自 0.4.x 对齐升至 2.0.8 / 2.0.9（与主站 v2 编号对齐）

## v0.3.7 ~ v0.4.3 (2026-08-25)

-   **新功能**
    -   会话路由重构，支持多会话并发；兼容会话支持与相关日志
    -   新增内置文档工具及相关使用说明
    -   会话管理相关配置及监控指标说明；JSON body 解析错误处理与请求日志
-   **文档**
    -   新增 Lightdash MCP 客户端使用规范；文档索引清理与链接调整
-   **Bug 修复**
    -   修复错误处理中间件的参数命名问题

## v0.3.5 ~ v0.3.6 (2026-08-24)

-   **新功能**
    -   多用户并发支持及内存防护机制
    -   重构会话管理逻辑，添加会话所有者哈希

## v0.3.1 ~ v0.3.4 (2026-07-22)

-   **新功能**
    -   MCP Dashboard 上下文查询：语义查询支持注入 `dashboardUuid` / `projectUuid`
    -   增强工具描述与错误处理；工作区版本设置脚本

## v0.2.2 (2026-06-08)

-   **文档**
    -   查询工具补充 `valueFormat` 参数说明及相关测试
-   **调优**
    -   顶层 limit 覆盖等查询参数测试补强

## v0.2.1 (2026-06-03)

-   **工程**
    -   包版本升至 0.2.1（与 skills 同步）

## v0.1.9 ~ v0.2.0 (2026-06-02)

-   **新功能**
    -   语义 / 扁平指标查询工具（文档与示例）；`metricQueryToolArgs` 测试与实现更新

## v0.1.8 (2026-06-01)

-   **新功能**
    -   新增 `list_dashboards` / `list_charts` 工具及文档与测试

## v0.1.6 ~ v0.1.7 (2026-05-27)

-   **新功能**
    -   OAuth 支持及相关配置
-   **调优**
    -   启动配置日志增强（含 OAuth 信息）

## v0.1.2 ~ v0.1.5 (2026-05-26)

-   **新功能**
    -   看板相关工具扩充；`isFieldInTable` 字段提取
    -   新增 `lightdash-chart-semantics` 技能与 MCP 工具清单脚本
-   **调优**
    -   多工具单元测试补齐

## v0.1.1 (2026-04-30)

-   **新功能**
    -   Lightdash MCP 初版能力收束：HTTP 入口、Docker 构建与镜像 tag、模块化工具注册与内容搜索、固化查询 SOP
    -   项目 UUID 可选，环境变量统一为 `LIGHTDASH_PROJECT_UUID`；启动时打印配置日志
-   **工程**
    -   统一版本管理脚本（`bump-versions`）支持按包名升级；MCP / skills 分包版本与发布流程；CI 跳过 `mcp-v*` 标签触发的主站镜像构建
    -   包版本自 0.0.1 / 0.0.2 升至 0.1.1
