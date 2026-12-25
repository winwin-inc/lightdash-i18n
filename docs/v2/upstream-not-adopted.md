# 上游能力「不处理」清单（决策记录，非待办）

> **状态：生效中**（2026-12-23 建立；随上游升级持续追加）
>
> **这份文档是决策记录，不是 backlog。** 列在这里的能力**已评估并决定不实现**，
> 后续任何人（人或 agent）再遇到同一议题时，**先查本表**，命中即直接跳过，不要重新排期、不要再写方案。
>
> 重新评估的唯一条件写在每行的「重启触发条件」列；未命中触发条件时一律按「不处理」执行。
>
> 口径：**本 fork = 中文自托管 BI**，凡与「上游云端能力 / 海外 SaaS / EE 商业版 / 本仓无对应场景」相关的上游能力，默认不移植。

## 1. 后端 API（上游 2.57.0 有、本仓不做）

> 逐项证据与分级见 [`./v2-backend-api-gaps.md`](./v2-backend-api-gaps.md) §4.1 / §4.3（该文 §4.1 为权威定档表）。

| 能力 | 不处理原因（本仓事实） | 重启触发条件 |
|---|---|---|
| Organization Settings（组织级设置表） | 本仓运行参数以 env + k8s ConfigMap 为**单一事实源**；再加组织表会出现两处配置、谁生效说不清 | 明确需要「按组织差异化 queryLimit / csvCellsLimit」 |
| Dbt Sources（多 dbt 源） | 本仓模型是「一个 Lightdash 项目 = 一个 dbt 项目」 | 业务要在一个 Lightdash 项目里接多个 dbt 源 |
| GeoJson Proxy | 前端**零 geojson 使用**，后端先做等于空转 | 前端出现地图下钻 / 自定义 geojson 需求 |
| Funnel（上游事件漏斗查询） | 本仓 funnel 是**图表类型**（`ChartType.FUNNEL`），与上游事件漏斗不是一回事；本仓无埋点事件流 | 接入埋点/事件数据源 |
| Impersonation（管理员模拟用户） | 要扩 session + 审计 + 权限，**安全面 > 收益**；运维代查用管理员 PAT | 客户明确要求「管理员代查用户视角」且能接受审计改造 |
| Organization Design（组织设计包） | model/service 都是 stub 且绑 Data Apps / EE | 决定做品牌主题体系 |
| Email Whitelabel | 依赖 Postmark 域名验证（海外 SaaS，国内不可用），本仓走自有 SMTP | 改用支持域名验证的邮件服务且客户要求 |
| File（S3 持久化下载） | 本仓已有导出链路 + `S3_ENDPOINT`（可指 OSS）+ CDN/OSS 方案 | 导出体积/时长超出当前方案上限 |
| Scheduler Constants | 本仓不做白名单校验（语义更宽松），不构成缺陷 | 出现非法投递目标导致的事故 |
| Prompt（onboarding 提示词接口） | 上游只有 1 个 onboarding 提示词，内容面过窄 | 要做提示词/模板管理体系 |
| Linear 集成 | 海外 SaaS，国内无客户；本仓已有钉钉备份通道 | 有 Linear 客户 |
| User Avatar | 装饰性；新表存二进制 + 图片处理依赖，收益低于成本 | 头像成为核心体验诉求 |
| Invite Links 的「免密码 activate」端点 | 本仓已等价实现（`routers/inviteLinksRouter.ts` + `registerOrActivateUser` 链路） | — |

## 2. v2 迁移窗口（0.2513 → 2.57）已判定不迁

> 背景与逐条取舍见 [`./v2-changelog-high-value-backlog.md`](./v2-changelog-high-value-backlog.md) §1.1、§5、§7。

| 能力 | 不处理原因 | 重启触发条件 |
|---|---|---|
| EE 解绑：Direct Access / Homepage / Themes / Autopilot | EE 商业版语义，本仓无 EE 授权体系 | 决定做 EE 商业化 |
| Embed / 三方嵌入能力包 | 当前业务几乎无用 | 有嵌入场景与 token 体系设计 |
| Role Sets（多角色组合） | 与既有 customRoles / CategoryRpc 冲突 | 权限模型专项立项 |
| Pre-aggregates（预聚合） | EE 能力，破坏性变更风险 | 决定做 EE + 能处理 compile 指纹语义 |
| GuidedSetup UI（筛选器引导） | 语义核已移植，UI 收益低 | 筛选器配置成为主要卡点 |
| Date Zoom 增强（`dateZoomConfig` / ControlPills） | 与动态日期 + Tabs 易冲突，基础能力已够 | 业务要可配置粒度集合并接受冲突处理成本 |
| Chart / Content Slug 重命名 | 深链 / MCP / as-code 破坏面大 | 大量外链依赖 slug 且频繁改名 |
| Chart Types 全量、External Sources、Project Chart Types | 与本仓主线（as-code 同步）无关 | 产品规划明确纳入 |
| Data Apps Sandbox / generate 端到端 | Data Apps 尚未形成精品 | 决定把 Data Apps 做成精品 |
| Validator / Autopilot（EE 专项） | EE 依赖 | 同上 |
| echarts `timezoneShift` 完整实现 | 破坏面大（时区 MVP 已落地） | 时区精度成为硬需求 |
| 整仓 rebase / 对齐上游全量 migration | 仓库约定禁止，只做模块化移植 | — |
| 工具链全量追齐（Node 24 / pnpm 12 / TS7 / Playwright） | 只做入站适配水位 | 单独立项底座试跑 |
| AI / ai-agents / deep-research / managed-agent / ai-writeback | 上游主战场且强绑其云端 AI 计费；本仓有自研 MCP 另线 | 自研模型网关立项后另评估 |

## 3. v3 窗口（2.57 → 3.2xx）已判定不做

> 全景与 PR 对照见 [`../v3/v3-upstream-evaluation.md`](../v3/v3-upstream-evaluation.md) §2、§4。

| 能力 | 不处理原因 | 重启触发条件 |
|---|---|---|
| AI 全家桶（Composer / AI Agents / agent-identity / Autopilot 复核） | 强绑上游云端 AI 计费与模型网关 | 自研模型网关（豆包插件方向）立项 |
| Learn / Learn Sandbox（教程与沙箱） | 官方云获客导向，本仓无获客诉求 | 内部培训体系需要 |
| Embed（嵌入式 AI agent、服务端 PDF 导出） | 维持上轮口径「Embed 暂缓」 | 有嵌入客户与配额/只读 token 设计 |
| headless `packages/visualization` 图表引擎 | 牵动全部图表渲染，需独立专项 | 图表渲染一致性成为瓶颈 |
| SCIM / Role Sets | EE 口径 | 同 §2 |
| Review Requests（内容评审流） | 协作评审场景未成形 | 多人协作评审成为刚需 |
| Live Sources 的 Google/Meta 系连接器 | 国内无用 | 只保留「连接器框架」思路自研 |
| Chart Studio / Registry | 与本仓 as-code 主线重叠度低 | 产品规划纳入 |

## 4. CLI / 工具链范围外

> 明细见 [`../cli/content-as-code-dev-plan.md`](../cli/content-as-code-dev-plan.md) §2.4、§5.6（P2 裁剪清单）。

| 能力 | 处置 |
|---|---|
| `lightdash run-chart` / `lightdash sql` / `lightdash warehouse-catalog` | 本仓已有等价能力，不重复造；用 MCP 查询工具替代 |
| `lightdash apps …`（Data Apps 端到端） | EE，超出范围 |
| `--organization` / `--include-virtual-views` / `--chart-types` | 不做 |
| 独立内容资产仓（`lightdash-content-kit`）的分发方式（内部 npm / 制品库） | 起步用 git + 拷贝脚本，客户数 > 3 再议 |
| MCP 写工具（`mcp:write` scope） | 本轮不做（CLI 已覆盖写通道）；P3 保留待议 |

## 5. 维护规则

> **v2 接口缺口另见**：[`./v2-api-gaps.md`](./v2-api-gaps.md)（43 条已定档：值得补 8 / 有等价不补 17 / 暂缓 13 / EE 不处理 5）。那边的「不补 / 不处理」同样适用本表规则。


1. **新增决策一律追加到本表**，写明「能力 / 不处理原因 / 重启触发条件 / 日期 / 决策来源」，并同步在对应主题文档里改状态标注。
2. **上游升级评估（v2/v3/未来 v4 窗口）开工前，先 grep 本表**，命中即在评估结论里写「已在不处理清单，跳过」，**不要重新评估、不要写方案文档**。
3. 本表条目与专题文档结论冲突时，**以本表为准**；专题文档需在下一轮维护时对齐。
4. 命中「重启触发条件」时，从本表移除该行并在对应专题文档立项，**不要静默复活**。
5. 交测时对照本表：**命中本表的能力不算缺陷**，不要提缺陷单。
