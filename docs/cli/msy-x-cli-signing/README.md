# msy-x-cli × 豆包：CLI 发布物签名要求评估

> 状态：**草案（评估结论，待豆包确认）**，2026-12-21，对应 msy-x-cli 0.3.4。
>
> **结论：维持现状**——继续用纯 JS 的 npm tgz + 环境自带的 Node 运行时，不改打包、不买证书；提审时走指南的「原生签名不适用」并附证据。前提是先向豆包确认这个口径（见 §5）。原始调研记录见文末附件；背景见 [msy-x-cli 设计文档](../msy-x-cli-design.md) §4、§10。

## 1. 事情是什么

豆包通知：CLI 类型的连接器提审时要补「数字签名」，依据是《豆包 Plugin / 连接器 / MCP Apps 接入指南》§4.6（飞书文档，需登录）。要求针对的是**原生可执行文件**：Windows 的 Authenticode 签名、macOS 的 codesign + Developer ID 证书、Linux 的公钥签名清单。

## 2. 指南原文（§4.6，摘自群内截图）

> CLI 连接器提审时，按支持的操作系统和架构验签，覆盖最终执行的原生程序和实际加载的原生依赖，包括二次下载或重签后的文件。记录固定版本、发布物来源、可信来源提供的预期 SHA-256，以及实际文件和验签结果。
>
> - **Windows**：用 Authenticode 验证嵌入式签名，结果需为 `Valid`。
> - **macOS**：用 `codesign` 验证全部架构切片及 Developer ID Application 证书链；ad-hoc 签名不通过。
> - **Linux**：用独立可信公钥验证签名清单，再比对实际 ELF 的 SHA-256。
>
> npm registry 签名和包哈希不能替代原生验签。缺签、无效或文件不一致记 `FAIL`；缺证据或验证环境记 `BLOCKED`。确无原生文件的，在模板中标「原生签名不适用」，并附包文件、依赖和运行时下载的核查证据。
>
> 验签脚本：下载附件，用 Python 3.11+ 运行；输入示例见脚本开头。脚本仅校验指定文件，不安装或运行 CLI。也可提交等效的原生工具输出。
>
> `python verify_cli_signature.py release.zip --spec release.json --out result.json`

附件 `verify_cli_signature.py`（42.10 KB）和提审模板**尚未拿到**；「不适用」在模板里怎么填、`release.json` 的格式，都要拿到后再核对。

## 3. 为什么现在不用签

| 事实 | 依据 |
|---|---|
| 发布物是纯文本：tgz 里只有 `package.json`、`dist/index.js`、`README.md` | `tar -tzvf` 实测；CI 断言文件清单只有这 3 项 |
| 没有原生文件：无 `.exe/.dll/.node/.so/.dylib/.wasm`，文件头扫描无 ELF / MZ / Mach-O | [证据审计](./evidence-gap-audit.md) §3.3 |
| 没有依赖、没有安装脚本：清单 `dependencies: {}`，无 `scripts` | tgz 内 `package.json` |
| 运行时不下载代码：`fetch` 只访问站点 MCP / OAuth；`child_process` 只出现在登录时拉起系统浏览器，以及 commander 一处未使用的外部子命令代码 | [证据审计](./evidence-gap-audit.md) §3.5 |
| 真正执行的原生程序是 `node`，由豆包环境提供，发布物不捆绑、不下载 | 清单 `engines.node >= 20` |
| 这个形态已经在豆包上跑着 | 审核侧 Linux 沙箱（设计文档 §4）；Windows 线上（[开发计划](../msy-x-cli-dev-plan.md) 0.3.4 上线记录） |

Authenticode 和 codesign 签的是可执行文件，tgz 里的 JS 文本没有可签的对象。指南恰好给了这种情况的处理方式：标「原生签名不适用」。

## 4. 怎么处理：提审交什么

### 4.1 表单里填什么（以 0.3.4 为例）

| 字段 | 值 | 备注 |
|---|---|---|
| 包名 / 版本 | `msy-x-cli` / `0.3.4` | 由 `msyx-v<版本>` tag 触发发布 |
| 发布物地址 | `https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.3.4/msy-x-cli-0.3.4.tgz` | 匿名可读 |
| 预期 SHA-256 | `9524e4c6cdaa203bbda0119e801850b0c86195572cb669baf8789e97fa5baf37` | CI 产出；与[开发计划](../msy-x-cli-dev-plan.md)的发布记录、CDN 上的 `.sha256` 一致 |
| 运行时 | Node.js ≥ 20，由执行环境提供 | 发布物不捆绑、不下载 |
| 原生签名 | 不适用（无原生文件） | 附下列证据 |

**哈希只用线上值。** 本机重新打包的 tgz 哈希不一样（esbuild 会把 `node_modules` 相对路径写进 bundle 注释），拿本机产物去提审会对不上。

### 4.2 证据清单

| 要求 | 现有证据 | 怎么产出 |
|---|---|---|
| 包文件 | tgz 仅 3 个文件，全为文本 | `tar -tzvf msy-x-cli-0.3.4.tgz`；解包后 `file` |
| 依赖 | 清单 `dependencies: {}`、无 `scripts`；CI 断言 + 空缓存 `--offline` 安装冒烟 | `tar -xzOf <tgz> package/package.json`；发布工作流「Smoke test packed tgz」步骤 |
| 运行时下载 | bundle 内无 `process.dlopen`、无 `eval(`、无下载逻辑 | 对 `dist/index.js` grep；完整命令与输出见[证据审计](./evidence-gap-audit.md) §3 |
| 固定版本、来源、哈希 | tag ↔ 版本断言；CI step summary 记 sha256；GitHub Release 附 tgz + `.sha256` | `.github/workflows/release-msy-x-cli.yml`；[开发计划](../msy-x-cli-dev-plan.md)的版本表 |

材料里要主动说明两处容易被扫描器误报的地方：bundle 有 1 处 `new Function`（ajv 按 JSON Schema 生成校验函数，`dist/index.js:18646`）；登录时会调系统命令拉起浏览器（`xdg-open` / `open` / `reg`）。

## 5. 需要向豆包确认的问题

1. **运行时算谁的。** 纯 JS 的 npm 包（无原生文件、运行时不下载代码）走「原生签名不适用」能否直接过审？「最终执行的原生程序」在这里是豆包环境里的 `node`，是否需要我方覆盖？
2. **按哪些系统验签。** 指南写的是「按支持的操作系统」。开发计划的 0.3.4 上线记录显示 Windows 上的豆包连接器读的是用户本机配置；macOS 是否也本地执行？
3. **哈希认什么来源。** 现在的 `.sha256` 和 tgz 放在同一个 CDN，不算「可信来源」；在提审表单里填固定值是否就够？
4. **模板和脚本。** 请提供 `verify_cli_signature.py` 和提审模板，确认「不适用」的填法与 `release.json` 格式。

公开渠道没查到这份指南和平台规则原文（搜索引擎、npm 搜索无结果，代码搜索工具当时不可用），只能走内部渠道。

## 6. 现有证据的缺口

| 缺口 | 严重度 | 应对 |
|---|---|---|
| `.sha256` 与 tgz 同源（同一次 CI、同一个 CDN 目录），不满足「可信来源」 | 高 | 预期哈希写在提审表单里，不从 CDN 自证 |
| 连接器配置的 `install` 只有 `npm install -g <url>`，不带任何校验 | 高 | 问平台是否支持哈希字段；不支持则在材料里如实声明 |
| Node 运行时不归我方签名 | 中高 | 材料写明边界（见 §5 第 1 条） |
| `new Function`、系统浏览器拉起可能被扫描器误报 | 中 | 附命中行上下文说明 |
| 本机重打的包与线上哈希不同，且 bundle 注释里带本机工作区名 | 中 | 只用 CI 值；后续让构建可复现 |
| CDN 响应头没有 `Cache-Control`、`x-oss-version-id: null`：上传脚本设了 immutable，但存储层未落实 | 中 | OSS 开版本控制 / 保留策略，发布后断言响应头 |
| 上传脚本运行时下载 `ossutil` 不校验哈希；Actions 只按大版本 tag 引用 | 中 | 预装或校验；固定到 commit SHA |

详见[证据审计](./evidence-gap-audit.md) §4。

## 7. 备选：打成原生可执行文件

**只在豆包不接受豁免时才走**（或产品本来就想免 Node 安装）。Windows 上连接器在用户本机执行，所以一旦走这条路，Windows 证书大概率躲不掉。

- **技术：Node SEA，不改代码。** 本机实测把现有 bundle 注入 `node` 副本后，`--version` / `auth status` / `doctor` 输出与 Node 版一致，启动耗时无回归。详见[本机亲测记录](./local-probe-results.md)。
- **体积：** Linux 基座 151 MB、Windows x64 基座 106 MB（未压缩；现在的 tgz 是 207 KB），压缩后约 30–40 MB（估算）。注入后原签名失效，必须重签；注入后的文件不能 `strip`。
- **投递：** 薄安装器 tgz + `postinstall` 从我方 CDN 下载并校验 SHA-256，连接器 `install` 命令不用改。字节官方的 `@bytedance/doubao-cli` 2.41.1 就是这个形态。
- **成本（调研估算）：** Windows OV 代码签名证书约 ¥3,588/年起；Apple Developer Program $99/年（需要邓白氏编码）；Linux 密钥对免费。有邓白氏编码约 3–7 个工作日，没有约 2–4 周。
- **未验证：** Windows 产物只验证了能在 Linux 上打出来，没验证能运行；macOS 基座没测；豆包沙箱是否允许 `postinstall` 未知。

技术比较、投递方案对比、里程碑与验收见[原生打包方案](./native-packaging-options.md)，证书采购细节见[签名采购调研](./signing-procurement.md)。

## 8. 顺带发现

- 发布工作流用 Node 20 构建 tgz（`.github/workflows/release-msy-x-cli.yml:27`），Node 20 已过维护期（日期未在本机复核）。
- 线上 0.3.4 的 bundle 注释里带 CI 相对路径，本机构建会写入本机工作区名。

两项都不影响本次结论，建议另开任务处理。

## 附件

| 文件 | 内容 |
|---|---|
| [证据审计](./evidence-gap-audit.md) | 发布链路还原、§4.6 逐项证据映射（含命令与原始输出）、缺口清单、加固建议 |
| [签名采购调研](./signing-procurement.md) | Windows / macOS / Linux 三平台签名证书的费用、周期、材料、CI 接入 |
| [原生打包方案](./native-packaging-options.md) | Node SEA / Bun / Deno / pkg / nexe 比较、投递方案对比、里程碑与验收 |
| [本机亲测记录](./local-probe-results.md) | Node SEA 可行性实测、`@bytedance/doubao-cli` 分发形态、公开渠道补查 |
