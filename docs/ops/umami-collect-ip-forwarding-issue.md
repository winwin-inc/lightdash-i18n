# 【问题反馈】collect.dev 适配层 → insight.dev Umami：客户端 IP 间歇性未转交，同一用户会话被随机拆分

> **状态：已闭环（2026-12-01）**。IP 部分：适配层修复（umami-adapter `16f1ea2`，dev 13:21 部署，
> 按本文「附」复现步骤验证通过：新增恰好 2 条会话、地区有值）。hostname 部分：根因在
> Lightdash 侧（`$url` 相对/缺失），本仓已改为绝对 URL，见下「结论」。prod 两侧均未部署。
> 关联：[`umami-analytics-audit.md`](./umami-analytics-audit.md)（埋点数据质量审计）、[`umami-analytics.md`](./umami-analytics.md) §4.3（前后端各一条会话的设计）、§5.1（`$url` 口径）

## 结论（2026-12-01，代码级核对两侧仓库）

**1. IP 拆会话 —— 适配层修复，Lightdash 侧无需改动。**

- 适配层修复前只读 `X-Forwarded-For` 第一段（`16f1ea2^:adapter/app/main.py:167-169`）；
  阿里云 CLB 七层对 XFF 是「后插」，链路上任一层（企业代理 / VPN / 出口 SNAT）塞进来的
  内网地址排在第一段，就被当成了客户端 IP。修复后从右往左跳过可信网段取第一个不可信地址。
- Lightdash 后端 **不透传任何入站头**：`UmamiAnalytics.ts` 的 `fetch` 只设 `User-Agent` 与
  `Content-Type`，node-fetch 不会自带 XFF → 后端请求的 XFF 全部由出口链路（CLB/APISIX）构造，
  适配层问的「后端 node-fetch 是否透传了入站 XFF」答案是否。
- 浏览器侧第一段出现内网地址，与客户端本地是否经过 HTTP 代理 / VPN 一致（11:17~11:29 与
  11:43 两个窗口只有客户端网络路径在变），属客户端网络环境，适配层新逻辑已免疫。
- **prod 部署前必须核对**：umami-adapter `k8s/overlays/prod` 未覆盖 `TRUSTED_PROXY_CIDRS`，
  会沿用 dev 的 `10.200.0.0/16,172.16.0.0/16`；而 prod APISIX `real-ip` 用的是
  `172.16.0.0/16,10.141.0.0/16`（k8s-config master）。漏掉某一跳不会报错，会把 SNAT 地址当客户端 IP，
  等于把同一个 bug 带到 prod。

**2. hostname 全是 localhost —— 不是预发 BASE_URL 问题，是本仓 `$url` 口径问题，已修。**

- 预发 `SITE_URL=https://x.pre.banmahui.cn`（k8s-config `lightdash/lightdash-config.yaml:10`），配置正确。
- 适配层 `mapper.py:45,54`：`url = $url or "/"`，`hostname = urlparse(url).hostname or ""`，
  **不读** Origin/Referer/Host；相对路径或缺失时 hostname 为空，Umami `api/send`
  （v3.5.0 `route.ts:143-149,216`）以 `https://localhost` 为基准解析并落库 `hostname='localhost'`。
- 本仓此前：前端 `$url` = 模板路径（如 `/projects/:projectUuid/dashboards`，相对），后端 track 事件
  **完全没有** `$url` → 两边都落成 localhost。
- 修复：前端 `$url = location.origin + 模板路径`（仍不含 uuid/凭据）；后端 track 事件补
  `$url = SITE_URL`（只有 origin，不带 `req.path`）；`profile_set` 不带。
  **经本地代理 / 端口转发以 `http://localhost:xxxx` 访问时 hostname 仍会是 localhost**——那是真实
  访问域名，验证请直接走 `https://x.pre.banmahui.cn`。

**3. 历史错误数据：保留，不删。** 预发复测通过（2026-12-01 16:00 CST 起，浏览器 + 后端会话 hostname 均为
`x.pre.banmahui.cn`，不再拆会话）。之前的会话 hostname 为 localhost、12-01 11:17~11:29 的 5 条拆分会话，
事件本身（`page_view` / `dashboard_view` / `query_executed` …）都是真实使用记录，只是会话属性错了；
Umami 3.5 的 `DELETE /api/websites/{id}/sessions/{sessionId}` 会连带删掉会话下全部事件，不值得。
分析时按 `hostname != 'localhost'` 或时间边界过滤；若历史 hostname 维度必须正确，让运维在 Umami 库上
一次性 `UPDATE website_event SET hostname=<站点域名> WHERE website_id=… AND hostname='localhost'`（dev 站与内部站 prod 各自对应自己的域名），比删数据安全。

## 环境

| 项 | 值 |
|---|---|
| Umami dev | `https://insight.dev.banmahui.cn`，站点 `be597a95-d4d3-4fbc-9613-5de56bf18962`（msy-x-platform） |
| 上报入口 | `https://collect.dev.banmahui.cn/api/gp`（预发 `UMAMI_COLLECT_ENDPOINT`） |
| 上报方 | Lightdash 预发（镜像 `2.8.4-test.1`）：浏览器 `fetch` + 后端 `node-fetch`，均为 `application/x-www-form-urlencoded` |
| 日期 | 2026-12-01（Asia/Shanghai） |

## 现象

**间歇性**。同一用户（`distinctId=c2577615…`）在 **11:17 ~ 11:29** 期间产生的新会话 `country / region / city` 全为 `null`，且被拆成多条——11:29:40 与 11:29:41 相隔 1 秒、同为浏览器、各拆成一条。**11:43 复测恢复正常**：同一用户的事件落回原有会话、地区正常。

正常情况下每人应为 **2 条会话**（浏览器 + 后端各一，设计见 `umami-analytics.md` §4.3）；故障期间变成 **7 条**。

## 证据

今天该站点的会话（按时间）：

| 会话 ID 前缀 | 时间 | 来源 | 地区 | 事件数 | 状态 |
|---|---|---|---|---|---|
| `8eb89496` | 08:49 ~ 11:44 | 浏览器 | CN | 15 | 正常会话（含 11:43 复测的 5 条） |
| `20edc37f` | 11:16 ~ 11:44 | 后端 | CN-ZJ Hangzhou | 55 | 正常会话（含 11:43 复测的 33 条） |
| `844a0fd5` | 11:17:22 | 后端 | **null** | 8 | 异常拆分 |
| `7bb7edb5` | 11:17:29 | 后端 | **null** | 2 | 异常拆分 |
| `f40fa25c` | 11:17:29 | 浏览器 | **null** | 1 | 异常拆分 |
| `b395d989` | 11:29:40 | 浏览器 | **null** | 1 | 异常拆分 |
| `588d02b1` | 11:29:41 | 浏览器 | **null** | 1 | 异常拆分（与上一条相隔 1 秒） |

关键观察：

1. 7 条的 `distinctId` 相同（同一人）。
2. **11:43 复测**：浏览器 5 条 `page_view` 全部落回 `8eb89496`，后端 3 条 `dashboard_view` + 30 条 `query_executed` 全部落回 `20edc37f` → 客户端代码与出口在这段时间内**没有变化**。
3. 浏览器和后端在 11:17 ~ 11:29 **同时**出现 IP 丢失 → 问题在两者的**共同下游**（适配层 → Umami）。
4. 11:29:40 / 11:29:41 两条浏览器请求 1 秒内被拆成两个会话，说明 Umami 收到的不是"空 IP"，而是**每次不同的值**——最可能是适配层不同副本各自的 Pod IP 被当成了客户端 IP。
5. 顺带：所有会话 `hostname` 均为 `localhost`（包括浏览器端），真实域名未传递。

## 已排除（应用侧）

- 上报报文为 sensors 格式，**不含任何 IP 字段**；IP 完全依赖适配层转交。
- 预发 `UMAMI_COLLECT_ENDPOINT` 指向 `collect.dev.banmahui.cn`，与 insight.dev 配套，配置正确。
- 前端 `fetch`（`application/x-www-form-urlencoded` + keepalive）与后端 `node-fetch`（同格式）在故障窗口前后请求格式、路径均未变化。
- 预发 Pod 无 `HTTP_PROXY`，后端 fetch 无自定义 agent / lookup。

## 请排查

1. `collect.dev.banmahui.cn` 适配层**各副本**配置是否一致：是否都把入口给的客户端 IP 透传给 Umami（`X-Forwarded-For` / `X-Real-IP`），还是部分副本把自己 Pod IP 当客户端 IP 送出。
2. 11:17 ~ 11:29 与 11:43 两个窗口之间，适配层副本是否有变化（扩缩容 / 重启 / 滚动 / 节点漂移）；11:17:20 左右是否有 ingress 重载。
3. 适配层前面的 ingress / LB 是否稳定透传客户端 IP 到所有副本。
4. Umami dev 实例是否配置信任适配层的代理头（`trust proxy` / `CLIENT_IP_HEADER`），多副本间是否一致。
5. 适配层是否把请求中的 `hostname` 传给 Umami（当前全部为 `localhost`）。

## 期望

- 同一用户在同一网络环境下，浏览器 + 后端各只产生 **1 条会话**；
- 会话 `country / region` 稳定有值，不随请求随机变化；
- `hostname` 为真实访问域名。

## 对照

prod（`collect.banmahui.cn` → `insight.banmahui.cn`）为独立一套，Lightdash 侧会在正式上线后单独验证；若 prod 与 dev 配置一致，建议一并检查。

## 附：如何复现与验证

1. 在预发登录，连续打开 2~3 个看板、再进列表页（产生浏览器 `page_view` 与后端 `dashboard_view` / `query_executed`）。
2. 打开 `https://insight.dev.banmahui.cn/teams/50b49146-4de7-4f18-acd4-a2bcdcdd4d84/websites/be597a95-d4d3-4fbc-9613-5de56bf18962/sessions`。
3. 预期：Sessions 列表只新增 2 行（浏览器 Chrome/Windows + 后端 Linux），且"地区"列有值。若出现"地区"为空的行、或同一来源出现多行，即复现。
4. 也可用 API 核对单个会话：
   ```bash
   curl -s -H "Authorization: Bearer $UMAMI_TOKEN_TEST" \
     "https://insight.dev.banmahui.cn/api/websites/be597a95-d4d3-4fbc-9613-5de56bf18962/sessions/<sessionId>"
   # 看 country / region / city / hostname
   ```
