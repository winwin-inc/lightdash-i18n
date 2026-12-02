# 【问题反馈】collect.dev 适配层 → insight.dev Umami：客户端 IP 间歇性未转交，同一用户会话被随机拆分

> **状态：已闭环，dev / prod 两侧均已修复并验证（2026-12-01 ~ 12-02）**。IP 部分：适配层修复
> （umami-adapter `16f1ea2`，dev 13:21 部署，按本文「附」复现步骤验证通过：新增恰好 2 条会话、地区有值；
> prod 另有网段问题，`ccba8f0` 于 12-01 19:2x 生效，见结论 1「prod 补充」）。hostname 部分：根因在
> Lightdash 侧（`$url` 相对/缺失），本仓已改为绝对 URL（`37cf2fe4b`，`v2.8.6` 起），prod 内部站
> 12-01 18:07 起会话 hostname 已为 `lightdash.banmahui.cn`。历史碎片数据 12-02 已清理，口径见结论 3。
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
- **prod 补充（2026-12-01，已修）**：上面预判的风险在 prod 实际发生了。`16f1ea2` 镜像上线后 prod 仍
  间歇性拆会话：`k8s/overlays/prod` 确实未覆盖 `TRUSTED_PROXY_CIDRS`，沿用 dev 的 `10.200.0.0/16`，而 prod
  Pod/CNI 网段是 `10.141.0.0/16`。prod APISIX 访问日志 `$remote_addr` 既有 SNAT 后的节点 IP（`172.16.3.x`，
  在可信列表内 → 取到真实 IP），也有未 SNAT 的节点 CNI 网关（`10.141.4.1 / 7.1 / 9.1`，不在列表内 →
  被当成客户端 IP → 私网无地区），同一用户相邻两次请求落在不同路径就被拆成两条。
  修复 umami-adapter `ccba8f0`（12-01 19:2x `apply -k overlays/prod` + rollout restart）：overlay 补
  `TRUSTED_PROXY_CIDRS=127.0.0.1/32,10.141.0.0/16,172.16.0.0/16`；adapter 改为私网地址（RFC1918 等）
  一律不作客户端 IP，XFF 无公网候选时返回 `None`（不再回退直连对端 = APISIX Pod IP），CGNAT `100.64/10`
  保留为候选。效果：prod 最后一条地区为空的碎片在 19:11，之后 0 条。三个要记住的点：
  - overlay 里提交的镜像 tag **不是**线上真值：流水线 pin 只改工作区、不回写仓库，每次发版后仓库就落后
    一版，`ccba8f0` 把 tag 对齐到 `2026120116f1` 只是当时的一次性快照。**prod 永远不要手工
    `kubectl apply -k`**，会把线上回滚到仓库里的旧 tag。
  - `a421dd0`（12-01 19:38）删除了 Jenkinsfile 的 `Confirm Prod` input：main 分支现在构建完**直接部署 prod**，
    没有人工确认环节。
  - `ip=None` 时 adapter 不设 XFF，Umami 退到 socket 对端 = adapter Pod IP，「固定视角」成立的前提是
    `replicas: 1`，扩容或 Pod 重启后这个值会变；另外 None 会让同 UA 的用户合并进一条会话（有意取舍：
    稳定合并好过随机拆分）。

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

**3. 历史错误数据：按「有没有地区」分两类处置（2026-12-02 定稿并执行）。**

- **A 类 · 保留**：`hostname='localhost'` 但地区正常 —— 事件都是真实使用记录，只是 hostname 错。
  prod 内部站（`lightdash.banmahui.cn`，website `3b369999-…`）12-01 18:07 前共
  **46 会话 / 831 pageview / 1,293 事件**，一条未删；预发 / dev 站同理保留（预发 12-01 16:00 CST 起
  hostname 已为 `x.pre.banmahui.cn`，不再拆会话）。分析时按时间边界过滤：prod ≥ 12-01 18:07、
  预发 ≥ 12-01 16:00，或 `hostname != 'localhost'`。若历史 hostname 维度必须正确，让运维在 Umami 库
  一次性 `UPDATE website_event SET hostname=<站点域名> WHERE website_id=… AND hostname='localhost'`
  （v3.5.0 的 `hostname` 只落在 `website_event`，迁移 `09_update_hostname_region` 已把它从 `session`
  挪走；dev 站与内部站 prod 各自对应自己的域名）。
- **B 类 · 已删**：地区为空（`country` 为 null）的碎片会话 —— 客户端 IP 被解析成私网地址的产物，
  1 事件 / 1 会话、无法归属，没有分析价值。12-02 08:59 对 prod 内部站执行
  `DELETE /api/websites/{websiteId}/sessions/{sessionId}`（v3.5.0：事务内连带删 `website_event` /
  `event_data` / `session_data` / 回放 / 热图等，按 `websiteId + sessionId` 限定），共
  **25 会话 / 10 pageview / 55 事件**，时间 12-01 15:18 → 19:11（15 条在 `v2.8.6` 之前、10 条在 CIDR
  修复之前），25/25 返回 `200`。复核：总会话 97 → 72，A 类 46 / 831 / 1,293 原样，地区为空 0，
  已删 id 残留 0，修复后新碎片 0。dev 站 12-01 11:17~11:29 的 5 条碎片**未处理**，需要时同法清理。
- **以后的口径**：修复后 prod 出现地区为空的会话 = 链路上没找到公网 IP，应当接近 0；一旦再现是回归
  信号，先查原因，不要当垃圾静默删掉。
- 注意：用户级 env 里的 `UMAMI_TOKEN_PROD` 这把 key **带删除权限**（`canDeleteWebsite` 直接放行），别外泄。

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

## 对照：prod（`collect.banmahui.cn` → `insight.banmahui.cn`）

独立一套，2026-12-01 已验证，比 dev 多一层问题：

- Lightdash 侧埋点开在 **`lightdash-internal`**（内部站 `lightdash.banmahui.cn`，k8s-config `master`
  `84a6be92`，11-30 上线），`SITE_URL=https://lightdash.banmahui.cn` 配置正确；主站 `lightdash/` 未开。
- 12-01 ~18:07：会话 hostname 全为 `localhost`（当时镜像是 11-30 的 `v2.8.4`，不含 `37cf2fe4b`）；升级到
  `v2.8.6` 后 36 条会话 hostname 全部为 `lightdash.banmahui.cn`，分界干净。
- 适配层 prod 网段问题与修复见结论 1「prod 补充」；历史数据处置见结论 3。
- 适配层侧曾反馈「hostname=localhost 需 Lightdash 侧配 BASE_URL」，结论一致地**不是**配置问题：Lightdash
  没有 `BASE_URL`，前端 `$url` 取 `location.origin`，经端口转发以 `localhost` 访问时显示 localhost 属
  真实访问域名，已按本仓 `37cf2fe4b` 修复闭环。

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
