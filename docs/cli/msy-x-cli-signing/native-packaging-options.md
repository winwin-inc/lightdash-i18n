# 原生打包方案评估：msy-x-cli → 分平台单文件原生可执行文件

> 状态：**调研记录（原始输出）**，2026-12-21。结论以同目录 [README](./README.md) 为准。文中「A/B/C/D 道」指四路调研（A 平台规则·未取得结果、B 签名采购、C 原生打包、D 证据审计），「主控」指汇总人；【已核实】/【估算】/【未核实】为调研时的标注；文件行号对应当时仓库（`main` @ `d1f95f80d`，所涉文件与 `dev` 一致）。


> 状态：调研完成（只读；未改仓库、未安装任何工具；临时文件仅 `/tmp`）｜ 日期：2026-12-21
> 口径：**已核实** = 本机命令输出或本次抓取到的文档原文；**未核实** = 需 M0 实测或待拿到豆包脚本/规则原文；**估计** = 基于公开数据的推算。

## 0. 一句话结论

**现在不走原生。** 先把「原生签名不适用 + 证据包」交出去（A/B 道），同时用 2 天做 M0 可行性 spike（Node SEA 三平台构建 + 重签 + 验签命令跑通）作为后备。只有出现 §4.1 的触发条件才启动完整路线；若启动，技术选 **Node SEA（Node 26 LTS 基座，内置 `--build-sea`）**，投递选 **(iii) 薄安装器 tgz + postinstall 从我方 CDN 下载并验签**，连接器 `install` 命令保持不变。

---

## 1. 基线事实（已核实）

| 项 | 值 | 来源 |
|---|---|---|
| bundle 形态 | 单文件 CJS，首行 `#!/usr/bin/env node`，1,129,699 B；`gzip -9` 后 202,455 B；tgz 212,035 B | `packages/msy-x-cli/dist-msy-x/stage/dist/index.js:1`；本机 `stat` / `gzip -c \| wc -c` |
| 启动 | `node -e ''` 0.02 s；`node index.js --version` 0.06 s（本机 WSL，Node v26.12.0，各 3 次） | 本机 `/usr/bin/time` |
| Node 基座体积 | Node 26.12.0 linux-x64 `bin/node` = **150,275,912 B** | 本机 `ls -la "$(command -v node)"` |
| 运行时依赖面 | 仅 Node 内置模块：`node:fs/promises`(7) `node:path`(5) `node:crypto`(3) `node:os`(1) `node:http`(1) `node:fs`(1) `node:child_process`(1) + commander 的 `events`/`child_process`/`path`/`fs`/`process`；全局 `fetch`、`AbortSignal.timeout`、`TextDecoder/TextEncoder`、`URL`、timers `.unref()` | `index.js:923-927, 5483, 11616, 14862, 14996` |
| 动态加载 | 1 处 `import("node:crypto")`（pkce-challenge 5.0.0），Node ≥ 20 下被 `globalThis.crypto ??` 短路、**不求值**；无 `require(变量)`、无 `eval(`、无 `process.dlopen`、无 `worker_threads`/`vm` | `index.js:5614-5616`；grep 结果 §检查记录 |
| 代码生成 | 1 处 `new Function`（ajv 6.12.6） | `index.js:18646`（模块头 18570） |
| 子进程 | `spawn`（xdg-open / wslview / open / powershell / 浏览器 exe；detached、stdio ignore、unref）`index.js:14978`；`spawnSync("reg", …)`（Windows 默认浏览器）`index.js:14902`；commander 的 `childProcess.spawn` 是 executable-subcommand 死代码 `index.js:1789-1796` | grep |
| 本机回环 HTTP | `node:http` `createServer` + `listen(0, "127.0.0.1")` | `index.js:15035, 15102` |
| 入口守卫 | `if (require.main === module) main(process.argv)` | `index.js:28188` |
| 发布清单 | `dependencies: {}`、无 lifecycle scripts、`bin.ms-x = dist/index.js`、`engines.node >=20` | `scripts/pack-cli.mjs:131-145` |
| 分发 | CDN tgz（匿名、`immutable`）+ **同源** `.sha256` | `scripts/upload-cli-tgz-to-cdn.sh:74,132`；`design.md §4` |
| CI | GitHub Actions `ubuntu-latest`、`node-version: '20'`（Node 20 已于 2026-03 EOL） | `.github/workflows/release-msy-x-cli.yml:14,27`；https://nodejs.org/en/about/previous-releases |
| 连接器规则 | Linux 命中项只能是 npm 安装命令；包内不得含 CLI 二进制 | `docs/cli/msy-x-cli-design.md:429,432` |
| npm 账号 | 尚无（「拿到 npm 账号后：npm publish」） | `docs/cli/msy-x-cli-dev-plan.md:299` |
| 豆包连接器运行位置 | 审核在 Linux 沙箱；线上有 Windows 客户端用户（0.3.4 根因：「Windows 线上 … 豆包连接器无限重试」） | `dev-plan.md` 上线记录；commit `60df38aea` |

---

## 2. A. 打包技术比较

### 2.1 Node SEA 按 Node 版本的可用性

| Node 线（状态，2026-12-21） | SEA 能力 | 能否做基座 |
|---|---|---|
| v20（EOL 2026-03） | `useSnapshot`/`useCodeCache`（20.6.0）、`node:sea` API（20.12.0）；仅 `--experimental-sea-config` + postject | 否（EOL；当前 CI 却在用） |
| v22 LTS（22.24.0，维护期） | `sea.getAssetKeys`（22.20.0）；无 `--build-sea` | 可（postject 路线），不推荐 |
| v24 LTS（24.24.0） | 文档变更记录**未列出** `--build-sea` 回移 → 需 postject 路线 | 可，不推荐 |
| v25（EOL 2026-03-31） | **`--build-sea` 在 25.5.0 引入** | 否（EOL） |
| **v26 LTS（26.15.1）** | `--build-sea` 可用；VFS 26.9.0（Stability 1.0，本方案不需要） | **推荐** |
| v27 Alpha | 年度发布制，Alpha | 否 |

来源：https://nodejs.org/api/single-executable-applications.html（History 段）、https://nodejs.org/en/about/previous-releases。整篇 SEA 文档标注 **`Stability: 1.1 - Active development`**（`doc/api/single-executable-applications.md:24`，main 分支）。

### 2.2 总表

| 维度 | **Node SEA**（`--build-sea` / postject） | Bun `build --compile` | Deno `compile` | pkg | nexe |
|---|---|---|---|---|---|
| 现状（2026-12-21） | Node 内置，Stability 1.1；`--build-sea` v25.5.0+；postject **1.0.0-alpha.6（2023-05-19 后未发版）** | Bun **v1.5**（2026-12-18）；`--trim` / AOT 标 experimental | Deno **v2.9.9**（2026-12-07）；`--bundle` / `--engine quickjs` experimental | **已弃用**：5.8.1 为最后版本，仓库归档（最后提交 2024-01-02「Deprecate pkg」） | 5.0.0-beta.4；最后提交 2026-03-04（仅刷依赖）；README 预编译包停在 v3.3.3 |
| 运行时 | **真实 Node，与今天完全一致** | JavaScriptCore + Bun 自带 Node 兼容层 | V8 + Rust（denort）+ Node 兼容层 | Node 18 基座（已 EOL） | Node 15/16 时代预编译，或自行编译 |
| 产物体积 | ≈ 基座 node + 1.1 MB：Linux x64 ≈ **150 MB**（实测 150,275,912 B）；压缩传输估 40–50 MB（估计） | = bun 运行时副本：文档给出 CLI 47.4 MB、JIT 14.1 MB、Intl 10.5 MB（Linux x64），整体 100 MB 级（估计）；`--trim` 可减（experimental） | 100 MB 级（估计，未核实） | 40–50 MB（估计） | 取决于基座 |
| Linux CI 交叉产出 win / mac | **文档明确支持**跨平台生成，但 `useCodeCache` / `useSnapshot` 必须为 false；`executable` 指向目标平台 node 二进制。Node CI 只测 Windows / macOS arm64 / Linux（**macOS x64 未测**；Alpine、s390x 不支持）。postject 为 wasm 实现，宿主无关（PE 资源 / Mach-O segment / ELF note）。内置注入在 Linux 写 PE/Mach-O：**未实测** | 全部 8 个 target 从任意宿主（含 musl）；`--windows-icon` 等元数据 flags 交叉编译时不可用（`hideConsole` 除外） | 全部 6 个 target 从任意宿主（Windows ARM64 自 2.9.3） | 支持（跨架构需 QEMU 或 `--no-bytecode`） | 支持，需自行编译 Node |
| 启动耗时 | 与今天同量级（同运行时；本机 0.06 s）；无 code cache 时每次解析 1.1 MB | 估 10–20 ms（未实测）；`--bytecode` 可再降 | 估 20–40 ms（未实测） | 快 | — |
| child_process / 动态 require | **原生支持**：内置模块 `require`/`import()` 均可；文件系统模块需 `createRequire`（我们不需要） | 兼容层实现 `node:child_process`（`spawn` 特性 1.8 MB）；常量 `import("node:…")` 会被构建跟随 | 兼容层实现；编译期须给 `--allow-run` 等权限 | 支持 | 支持 |
| 是否标准可执行文件 | **是**：PE `RT_RCDATA` 资源 / Mach-O section+segment / ELF note，均为格式标准嵌入方式 | 是（Bun 自行拼接运行时副本） | 是（denort + 嵌入数据） | 是 | 是 |
| 签名支持 | 注入后原签名失效 → **必须重签**：Node 文档步骤 4「Sign the binary」：macOS `codesign --sign -`（仅 ad-hoc 示例）、Windows `signtool sign /fd SHA256`；Developer ID 需自己加身份。Linux 无内嵌签名 → 签名清单方案 | 文档只给 macOS：`codesign --deep --force -vvvv --sign …` + JIT entitlements（「Codesign support requires Bun v1.2.4 or newer」）；Windows 需自行 `signtool`（文档未写，未核实） | macOS 默认 ad-hoc，可 `codesign -s "Developer ID Application: …"` 重签；Windows `signtool sign /fd SHA256`；无内置签名 flag | 自带 ad-hoc | 需自行签 |
| 长期维护成本 | **低**（Node 官方，随 LTS 换基座；但仍是实验特性） | 中（第三方运行时迭代快；行为差异需持续回归） | 中（同上 + 权限模型编译期固化） | 不可用 | 不可用 |
| macOS 公证影响 | V8 需 `allow-jit` / `allow-unsigned-executable-memory`（Electron 同款，公证可过）；Developer ID + `notarytool` + `stapler` | 需更宽 entitlements（文档建议含 `disable-library-validation`、`allow-dyld-environment-variables`、`disable-executable-page-protection`）；公证可过但 hardened runtime 被削弱，评审可能追问 | 与 SEA 同量级（V8） | — | — |
| 审核面备注 | `execArgvExtension` 默认 `"env"`：`NODE_OPTIONS` 仍可注入运行参数（与今天 node 一样）；可设 `"none"` 收紧 | `bun build --compile` 产物**保留完整 bun CLI**：`BUN_BE_BUN=1` 即变成 bun 运行时（可跑任意 JS / 装包），并读 `BUN_OPTIONS`；`--trim` 才移除（experimental）。评审易被质疑 | 编译产物只跑内嵌程序，权限固化（面最小） | — | — |

### 2.3 与本 bundle 的逐项兼容性

| bundle 特性（行号） | SEA | Bun | Deno |
|---|---|---|---|
| 全部依赖已打成单文件 CJS | ✅ 正是 SEA 要求的形态（文档：「module loading does not read from the file system」） | ✅ 直接作入口 | ⚠️ CJS 入口能否作 `deno compile` 入口，未核实 |
| `require("node:…")` 21 处 + 非 `node:` 前缀内置模块（commander） | ✅ | ✅ | ✅（兼容层） |
| `import("node:crypto")`（5616） | ✅ 文档：「`import()` can be used to dynamically load built-in modules in both CommonJS and ESM」；且 Node ≥ 20 不求值 | ✅ | ✅ 预期可行，未核实 |
| `new Function`（18646） | ✅ | ✅（但阻断 `--trim` 体积优化与 `--disallow-code-generation-from-strings`） | ✅ |
| `require.main === module`（28188） | ⚠️ 文档只保证注入脚本的 `require` **有 `require.main`**，`=== module` **未实测**；若为 false，入口加 SEA 分支（≤ 2 行） | ✅ 文档明确：「use `import.meta.main` or `require.main === module`」 | 未核实 |
| `__filename` / `__dirname` | 只出现在 commander 注释（2548 / 2566），运行时不用；SEA 下 = `process.execPath` | 可用 | 可用 |
| `process.argv` | SEA：`[execPath, execPath, …]`（文档「Repeats argv[0] at position 1」），commander 跳过前两项 ✅ | ✅ | ✅ |
| `spawn`（detached, ignore, unref）/ `spawnSync("reg")` | ✅ 真实 Node | ✅ 兼容层 | ✅ 兼容层，需 `--allow-run` |
| `node:http` 回环服务 | ✅ | ✅（基于 Bun.serve） | ✅ |
| 全局 `fetch` + SSE 流式解析（MCP Streamable HTTP） | ✅ undici，与今天一致 | ⚠️ Bun 原生 fetch；SSE 流式行为、代理环境变量的处理与 Node 不同（均未核实），**未实测**。SDK 仓历史 issue：#709「bun environment failed to compile」（已关）、#1269「Non-Node environment support (Bun, Deno…)」（已关，v2）；当前 1.17.x 线状态未核实 | ⚠️ Rust hyper 实现（2.9.x 发布说明的 `ext/fetch` 条目可证）；代理 / TLS 配置项与 Node 是否一致未核实，未实测 |
| `fs` 原子写 + `O_EXCL` 锁 + 0600 | ✅ | ✅ | ✅ 需 `--allow-read/--allow-write` |
| ExperimentalWarning | 默认向 stderr 打一行；`disableExperimentalSEAWarning: true` 或 `execArgv: ["--no-warnings"]` 可关；不影响 stdout 契约 | — | — |

### 2.4 结论（A）

**选 Node SEA。** 它是唯一不换运行时的方案：bundle 已经是 SEA 想要的形态，兼容性风险点只有 `require.main === module` 一处（可 1 行兜底）。Bun / Deno 的收益（启动快几十毫秒、交叉编译更顺）对一个 0.06 s 启动的 CLI 没有意义，却把「运行时行为差异」引入 MCP SDK 的网络路径；Bun 产物还自带完整 bun CLI，是审核面上的减分项。pkg / nexe 不可用。

---

## 3. B. 「只能 npm 安装」约束下投递原生二进制

### 3.1 决定设计的事实

1. **npm 生命周期顺序**：`preinstall` → **链接 bin** → `install` → `postinstall`（`npm/cli` latest，`workspaces/arborist/lib/arborist/rebuild.js:150-172`）。postinstall 写入的文件会被**已创建**的 bin 链接指向，但 Windows 的 `.cmd` shim 内容在链接时已定型。
2. **`bin` 字段静态、无法按平台分叉**。Windows shim 规则（`npm/cmd-shim` 9.0.2，`lib/index.js:44-60`）：bin 文件**有 `#!` → 生成 `node 目标 %*`；无 `#!` → 直接 `"目标" %*`**（注释原话：「If not, then assume it's something that'll be compiled … and just call it directly」）；文件必须已存在（`stat`）才生成 shim。
3. POSIX 全局 bin 是符号链接（cmd-shim README：「On Unix systems, you should use a symbolic link instead」）。
4. 沙箱对 `postinstall` 的策略（`ignore-scripts`）、磁盘配额、是否允许大文件下载：**未核实**；现有发布物没有 scripts，**从未在沙箱跑过 lifecycle script**。
5. 指南原文点名「包括二次下载或重签后的文件」→ 二次下载是被预期、要求覆盖验签的形态，不是禁区（[README](./README.md) §2）。
6. 「包内不得包含 CLI 二进制」（`design.md:432`）是平台规则；原文与现行有效性待 A 道核对。

### 3.2 四方案对比

| 维度 | (i) 三平台二进制打进一个 tgz | (ii) 分平台 optionalDependencies 走 npm 源 | **(iii) postinstall 从我方 CDN 下载 + 验签** | (iv) 申请非 npm 安装方式 |
|---|---|---|---|---|
| 连接器 `install` 改动 | 无 | 改为 `npm i -g msy-x-cli@<ver>`；需先发布到 npmjs.org（**现在没有 npm 账号**） | **无**（仍是 `npm i -g <tgz URL>`） | 取决于平台 |
| 网络请求数 | 1（CDN tgz） | ≈ 6–9 次源请求（主包 packument + tgz、每个平台包 1 次 packument、命中平台 1 次 tgz、npm 自身更新检查；估计） | 1（CDN tgz）+ 3–4（CDN：二进制 `.gz`、清单、签名） | 1–2 |
| 下载 / 落盘体积 | tgz ≈ 120–150 MB（3 × 40–50 MB，估计）；解包 ≈ 450 MB；npm cache 再存一份 tgz | 主包 < 50 KB + 命中平台 40–50 MB | tgz ≈ 10 KB + 命中平台 40–50 MB | 40–50 MB |
| 失败面 | 大文件超时 / 配额；每台机器都下载另两个平台的载荷 | **依赖 npm 源可达性**（已知沙箱痛点：旧式 tgz 依赖 55 s、任一失败即装不上，`design.md:101`）；镜像同步延迟；npm 包体积上限未核实；需账号 + 公开发布 | 二次下载失败（重试 / 断点）；`ignore-scripts=true` 时不下载（需 fail-closed + 可读错误）；Windows 写 exe 触发 AV（Authenticode 缓解）；磁盘 | 平台排期不可控 |
| 验签覆盖 | tgz 内 3 个原生文件都要验（只执行 1 个） | 命中平台包内原生文件；「npm registry 签名不能替代原生验签」→ 仍需三平台原生签名 | 二进制 + 清单 + 签名；安装器内嵌 Ed25519 公钥，先验签清单、再比对 SHA-256、再落位（与指南 Linux 口径一致） | 同 (iii) |
| 审核风险 | **高**：直接撞「包内不得包含 CLI 二进制」；审核要验 3 个文件 | 中：换安装来源；包内含二进制同样撞规则 | **中低**：指南点名覆盖「二次下载」；需提交固定版本、来源 URL、可信来源的预期 SHA-256、实际哈希、验签结果 | 高（不可控） |
| 运行时免 Node | 否（除非再加 postinstall 选平台 → 退化成 (iii) 的无网络版） | 是，但 `bin` 仍需 postinstall 复制或 JS launcher（后者运行期要 Node） | **是** | 是 |
| 对现有 CI / 脚本改动 | pack 脚本重写 | 新增 npm 发布、账号 / token 管理、publish 步骤 | pack 拆「安装器 tgz」+「三平台原生产物 + 清单 + 签名」；upload 脚本扩多对象 | — |
| 结论 | 不推荐 | 不推荐 | **推荐** | 并行提出，不作为计划前提 |

### 3.3 推荐方案 (iii) 的安装器设计要点

- **tgz 内容**：`package.json`（`bin: { "msy-x": "bin/msy-x.exe" }`、`scripts.postinstall`、`dependencies: {}`）、`scripts/postinstall.js`（零依赖，Node ≥ 20）、`bin/msy-x.exe`（**无 shebang 的占位文件**，内容是可读错误文案）、`README.md`、`LICENSE`。
  - Windows：无 shebang → `.cmd` 为**直接调用** → postinstall 用原生 exe 覆盖 `bin/msy-x.exe` 即可，shim 无需改。
  - POSIX：`<prefix>/bin/msy-x → …/bin/msy-x.exe` 符号链接 → 覆盖为 ELF + `chmod 0755`；文件名带 `.exe` 对 Linux/macOS 无影响。
- **postinstall 流程**：`process.platform/arch` → `linux-x64 | linux-arm64 | darwin-arm64 | darwin-x64 | win32-x64` → GET `<base>/<ver>/native/msy-x-<plat>.gz`（流式解压到临时文件、边写边算 SHA-256）→ GET 清单 `msy-x-<ver>.sha256` + 签名 `.sig`（Ed25519：`crypto.verify(null, manifest, publicKey, signature)`，公钥内嵌）→ 比对哈希 → `rename` 到 `bin/msy-x.exe` → `chmod`。任一步失败：非 0 退出（npm 判安装失败，fail-closed），stderr 单行 JSON 错误。
- **受限环境兜底**：`MSY_X_NATIVE=0` 退回纯 JS bundle（即今天的 tgz 形态，需 Node 运行）——覆盖 `ignore-scripts` 环境与回退。
- **回归项**：README §9 记录的 Windows `.cmd` 传参变形（PowerShell 剥引号）在「原生 exe + `.cmd` 直调」下仍经 cmd.exe，行为不变但须列入回归。
- **与指南的衔接**：验签脚本「仅校验指定文件，不安装或运行 CLI」→ 二次下载产物如何被脚本取到（是我们提供直连 URL + 预期哈希写进 spec，还是他们执行安装）**待拿到脚本后核实**。

---

## 4. C. 结论

### 4.1 触发条件（任一成立才值得走）

| # | 触发条件 | 判定方式 |
|---|---|---|
| T1 | 豆包不接受「原生签名不适用」（要求 CLI 连接器必须自带原生程序，或坚持「运行时 node 也须由我方签」） | 拿到 `verify_cli_signature.py` + 模板后，按 A/B 道证据包预跑 / 预沟通的结果 |
| T2 | 豆包沙箱 / 客户端不能保证 Node ≥ 20（安装期或运行期缺 Node） | 向豆包确认 runtime 版本；或 `versionCheck` 因 Node 缺失失败 |
| T3 | 产品本来就想要「免 Node 安装」给人用（降低分析师 / 交付门槛） | 产品决策 |
| T4 | 豆包明确要求原生签名且**只验 Linux 沙箱** | 可走「仅 Linux ELF + 签名清单」的最小原生路线（不需 Apple / Windows 证书，成本最低）；但「Linux 原生、其它平台纯 JS」的混合形态需评审认可 |

反向条件（现在都成立，所以不该动）：启动 0.06 s 无需优化；沙箱源问题已由自包含 tgz 根除；指南明确允许「原生签名不适用」；原生路线要新增三套签名基础设施（Apple Developer Program + Developer ID + 公证、Windows Authenticode 证书 + HSM/云签名、Linux 签名密钥与公钥发布），工程量估 2–3 周 + 采购等待（估计）。

### 4.2 推荐路线

- **技术**：Node 26 LTS 基座 SEA，`node --build-sea`，配置 `mainFormat: "commonjs"`、`useCodeCache: false`、`useSnapshot: false`、`disableExperimentalSEAWarning: true`、`execArgvExtension: "none"`。若基座必须用 Node 24 LTS，退回 `--experimental-sea-config` + postject 1.0.0-alpha.6。
- **构建**：Linux CI 交叉产出三平台（M0 验证）；失败则 macOS / Windows 各加原生 runner（GitHub 托管 macOS runner 分钟数 10×、Windows 2×，仓库私有则计费，估计）。
- **签名**：三平台各自重签；Linux 走「Ed25519 签名清单 + SHA-256 比对」（工具默认 `ssh-keygen -Y sign/verify`，备选 `cosign sign-blob/verify-blob`；最终以豆包脚本接受的格式为准）。
- **投递**：(iii)；同时向豆包提出 (iv)。

### 4.3 里程碑与验收

| 里程碑 | 内容 | 验收标准（全部满足） |
|---|---|---|
| **M0 可行性 spike（时间盒 2 天，不改发布流程）** | 用现有 `stage/dist/index.js`：① Linux 上 `node --build-sea` 产出 linux-x64 / win-x64 / darwin-arm64（必要时 postject）；② 三平台冒烟；③ 验证 `require.main === module`；④ 记录体积与启动；⑤ ad-hoc 重签 | ① 三平台产物在对应系统跑通 `--version` / `--help` / `auth status` / `doctor`（本地项），输出与 Node 版逐字一致；② `require.main === module` 为 true（否则入口改动 ≤ 2 行并复测）；③ `codesign --verify -vv`（ad-hoc）与 `signtool verify`（重签后）通过；④ 体积 / 启动数据回填本报告 |
| **M1 签名基础设施**（依赖 B 道采购） | Windows Authenticode（私钥在 HSM / 令牌或云签名）；Apple Developer Program + Developer ID Application + 公证凭据；Linux Ed25519 签名密钥（硬件密钥或 CI secret）；公钥发布在**独立可信位置**（官网 / 文档页，而非 CDN 同目录） | 三平台验签命令全部 PASS（见下）；macOS 公证 `Accepted` 且 `spctl` = accepted；Linux 清单或 ELF 篡改 1 字节后验签 FAIL |
| **M2 投递与安装器** | 方案 (iii)：安装器 tgz、postinstall、占位 bin、失败面；CI 冒烟改为「空缓存 `--offline` 安装 + 模拟二次下载」 | ① 三平台空缓存安装成功，日志含「signature: ok, sha256: ok」；② 篡改二进制 / 清单 / 签名任一 → 安装失败且不留可执行半成品；③ `--ignore-scripts` → `msy-x --version` 给出可读错误（或按 `MSY_X_NATIVE=0` 退回纯 JS）；④ Windows `.cmd` 直调 + README §9 引号用例不回归 |
| **M3 发布流程与证据包** | CI matrix + 重签 + 清单 / 签名 + `release.json` spec + 预跑 `verify_cli_signature.py`；upload 脚本扩多对象（gzip / octet-stream / text/plain）；原生产物放独立路径 `…/<ver>/native/` | ① CI 全绿；② `verify_cli_signature.py` 的 result.json 三平台全 `PASS`（脚本拿到后）；③ CDN 匿名 HEAD 200 + 正确 content-type；④ 回退演练通过 |
| **M4 提审与灰度** | 更新连接器配置（如需）+ 证据包提审 + 一个版本灰度 | 豆包审核通过；线上 `versionCheck` / `status` / `auth` 正常 |

三平台验签命令（提交等效原生工具输出）：

```bash
# Windows（PowerShell）—— Authenticode 结果需为 Valid
Get-AuthenticodeSignature .\msy-x.exe | Select-Object Status, StatusMessage, SignerCertificate
signtool verify /pa /all /v .\msy-x.exe

# macOS —— 全部架构切片 + Developer ID Application 证书链；ad-hoc 不通过
lipo -info ./msy-x
codesign --verify --all-architectures --strict --verbose=2 ./msy-x
codesign -dv --verbose=4 ./msy-x 2>&1 | grep -E 'Authority=Developer ID Application|TeamIdentifier|flags=runtime'
spctl -a -t exec -vv ./msy-x          # 公证后：accepted
xcrun stapler validate ./msy-x

# Linux —— 独立可信公钥验签清单 → 比对实际 ELF 的 SHA-256（格式以豆包脚本为准，待核实）
ssh-keygen -Y verify -f allowed_signers -I msy-x-cli -n msy-x-native \
  -s msy-x-<ver>-linux-x64.sha256.sig < msy-x-<ver>-linux-x64.sha256
sha256sum -c msy-x-<ver>-linux-x64.sha256

# 安装器内置校验（同一清单 / 签名）：postinstall 日志 "signature: ok, sha256: ok"
```

### 4.4 回退方案

- 原生产物与纯 JS tgz **并行保留一个版本周期**；连接器 `install` 指回任一已发布的纯 JS tgz URL（如 0.3.4）即回退，`versionCheck` / `status` / `auth` 契约不变。
- 安装器 fail-closed：验签失败 = 安装失败，不会留下可执行的半成品。
- 若豆包接受 (iv)，把 `install` 换成平台允许的直连下载；安装器 (iii) 作为非豆包用户通道继续保留。

---

## 5. 验收标准映射

| 任务要求 | 状态 | 证据 |
|---|---|---|
| A：覆盖 SEA + postject / Bun / Deno / pkg / nexe；各 Node 版本稳定性；Linux 交叉产出；注入后重签 | met | §2.1、§2.2；来源：nodejs.org SEA 文档（Stability 1.1；`--build-sea` v25.5.0；跨平台生成与平台支持段落）、Bun `docs/compiler/{executables,size,compatibility}.mdx`（oven-sh/bun main）、Deno compile 文档、pkg README、nexe / postject 仓库 |
| A：体积 / 宿主 / 启动 / 兼容 / 签名 / 维护 / 公证影响 | met | §2.2（估计值均已标注） |
| B：四方案逐项比较（体积 / 请求数 / 失败面 / 审核风险 / 改动量） | met | §3.2 |
| C：触发条件、推荐路线、里程碑与验收（含三平台验签命令）、回退 | met | §4 |
| 核对工具现状与版本号 | met（部分） | 已核实：Node v26.15.1 / v24.24.0 发布页、Bun v1.5、Deno v2.9.9、postject 1.0.0-alpha.6、pkg 5.8.1、nexe 5.0.0-beta.4、npm/cmd-shim 9.0.2；**未核实**：npm 包体积上限、Bun Windows 签名文档、Deno CJS 入口、`--build-sea` 注入实现细节 |
| 不安装任何工具、不改仓库 | met | 仅读取与 `/tmp` 写入；`bun`/`deno`/`postject` 本机均不存在，未安装 |
| 实测 SEA / Bun / Deno 产物体积与启动 | not checked | 任务禁止安装工具；相关数字为估计，交 M0 |
| 豆包验签脚本 / spec 的格式 | not checked | 脚本未拿到（[README](./README.md) §2） |

**文件改动**：无（仅本报告）。**阻塞**：无。**下一步**：由主控决定是否排 M0 spike（2 天）；M0 前置依赖「是否需要原生」的判定（A/B 道结论）。

---

## 结论

1. **现在不走原生。** 纯 JS tgz 无原生文件，指南允许「原生签名不适用」；原生路线要新增三套签名基础设施 + 2–3 周工程（估计），收益不明确。
2. 触发条件只有四个：T1 豆包不接受「不适用」；T2 环境无 Node ≥ 20；T3 产品要免 Node；T4 只验 Linux（可走最小原生路线）。任一成立才启动。
3. 技术选 **Node SEA（Node 26 LTS，内置 `--build-sea`）**：唯一不换运行时的方案，bundle 已是它要求的形态；SEA 仍是 Stability 1.1。
4. Bun / Deno 不选：运行时行为差异进入 MCP SDK 网络路径，收益（快几十毫秒）无意义；Bun 产物还自带完整 bun CLI，是审核减分项。pkg 已归档、nexe 停滞，均不可用。
5. 投递选 **(iii) 薄安装器 tgz + postinstall 从 CDN 下载并验签**：连接器 `install` 命令零改动，是指南点名覆盖的「二次下载」形态；安装器内嵌 Ed25519 公钥，先验签清单再比对 SHA-256。
6. 占位 bin 必须是**无 shebang** 的 `bin/msy-x.exe`：Windows 得到直接调用的 `.cmd`，POSIX 得到符号链接，postinstall 覆盖后两端都生效（依据 npm/cmd-shim 9.0.2 与 Arborist 脚本顺序）。
7. (i) 撞「包内不得含二进制」且体积 3 倍；(ii) 重新引入 npm 源依赖且当前没有 npm 账号；(iv) 排期不可控，只并行提出。
8. 最大未知数是**沙箱是否允许 lifecycle script**（现有发布物从未跑过 postinstall）与**豆包脚本如何取到二次下载产物**，两项都要在 M2 前核实。
9. 顺带发现：CI 用 Node 20（已 EOL）打 tgz；`.sha256` 与 tgz 同源。两者不阻塞本结论，但建议主控记入 D 道。
10. 建议先排 2 天 M0 spike 作为后备，不进发布流程。

## 未解决 / 需人工确认

- 豆包验签脚本 `verify_cli_signature.py` 与提审模板未拿到：Linux「签名清单」接受的格式（minisign / SSHSIG / GPG / cosign / 自定义）与二次下载产物的取证方式 —— 待拿到后核实。
- 「Linux 命中项只能是 npm 安装命令」「包内不得包含 CLI 二进制」的原文与现行有效性（A 道）；前者是否允许 `--registry` 等参数。
- 豆包沙箱 / 客户端是否允许 npm lifecycle script（`ignore-scripts`）、磁盘配额、是否会验 Windows / macOS 客户端上的原生文件（决定是否必须买 Apple / Windows 证书，还是只走 T4 的 Linux 路线）。
- SEA 在 Linux 宿主上用 `--build-sea` 写 PE / Mach-O 的实际可用性；`require.main === module` 在 SEA 下的取值 —— 均 M0 实测。
- Bun / Deno 下 `@modelcontextprotocol/sdk` 1.17.x 的 Streamable HTTP（fetch + SSE 流式）行为 —— 仅在改选 Bun / Deno 时才需要实测。
- `--build-sea` 的注入实现细节（是否与 postject 同源）未在源码中定位到；npm registry 单包体积上限未核实。
- 采购项（证书类型、HSM / 云签名、Apple 开发者账号主体）归 B 道；GitHub 托管 runner 计费倍率与仓库可见性未核实。

## 检查记录

**本机命令（全部只读）**

- `ls`/`read`：（调研任务文件）；`docs/cli/msy-x-cli-design.md`（全文）、`dev-plan.md`（全文）、`usage.md §1/§8`、`doubao-auth-flow.md §1`；`packages/msy-x-cli/scripts/pack-cli.mjs`、`package.json`；`.github/workflows/release-msy-x-cli.yml`；`scripts/upload-cli-tgz-to-cdn.sh`；`packages/msy-x-cli/README.md`（grep）—— 命中。
- bundle 检查（`stage/dist/index.js`，1,129,699 B / 28,203 行）：`grep` 内置模块 `require(...)` 分布；`import(`（1 处，5616）；`new Function(`（18646）；`require.main`（28188）；`__filename/__dirname`（仅注释）；`process.dlopen|worker_threads|vm`（0）；`fetch(`（2）+ `globalThis.fetch`（2）；`child_process` 用法（14862/14902/14978；commander 1789-1796 死代码）；`createServer/listen`（15035/15102）；`new Function` 模块头（18570 ajv）—— 命中。
- 体积/启动：`stat` tgz 212,035 B；`gzip -9` 202,455 B；`node --version` v26.12.0；`ls -la` node 150,275,912 B；`/usr/bin/time` `node -e ''` 0.02 s、`--version` 0.06 s（各 3 次）；`auth status` 非 TTY 输出 `{"logged_in":false,…}` 退 0 —— 命中。
- `git log -- packages/msy-x-cli docs/cli/msy-x-cli-dev-plan.md`：0.3.4 commit `60df38aea`（Windows 线上根因）—— 命中。
- 本机工具存在性：`bun`/`deno`/`postject`/`codesign`/`signtool`/`minisign`/`cosign` 均未安装；`gpg` 存在 —— 未安装任何工具。

**网络核对（fetch_content / curl）**

- 命中：`https://nodejs.org/api/single-executable-applications.html`（全文）；`https://nodejs.org/en/about/previous-releases`；`https://nodejs.org/dist/v26.15.1/`（体积参考）；`https://docs.deno.com/runtime/reference/cli/compile/`；`https://raw.githubusercontent.com/nodejs/node/main/doc/api/single-executable-applications.md`（Stability 行）、`src/node_sea.cc`、`lib/internal/main/run_main_module.js`；`https://raw.githubusercontent.com/oven-sh/bun/main/docs/compiler/{executables,size,compatibility}.mdx`（经 GitHub HTML 列目录定位）；`https://github.com/denoland/deno/releases`（v2.9.9）；`https://github.com/oven-sh/bun/releases`（v1.5）；`https://github.com/vercel/pkg`（README 弃用声明）；`https://github.com/nexe/nexe`；`https://github.com/nodejs/postject`；`https://github.com/npm/cmd-shim`（`lib/index.js:44-60`）；`https://raw.githubusercontent.com/npm/cli/latest/workspaces/arborist/lib/arborist/{rebuild,reify}.js`（脚本顺序 150-172）；`https://github.com/modelcontextprotocol/typescript-sdk/issues?q=is:issue+bun`（32 条，#709/#1269）。
- 环境性失败：`web_search` → Exa 429（1 次，按 检索限流处理约定 改走直链）；`api.github.com` → 403 rate limit（curl 1 次诊断 + fetch_content 2 次）；`bun.sh/docs/compile/bundles` fetch 失败（fetch_content 2 次 + curl 1 次，超过「最多 2 次」1 次，随后改用 oven-sh/bun 仓库内文档源文件成功）；`duckduckgo.com/html`、`bing.com/search`、`github.com/oven-sh/bun/tree/main/docs/compile` fetch 失败各 1 次（未重试，改走 GitHub HTML 列目录 + raw）；`nodejs.org/dist/index.json` curl 000（改用目录页）。`raw.githubusercontent.com` 偶发 SSL_ERROR_SYSCALL，重试后均 200。
- 未命中（404）：oven-sh/bun 旧文档路径 `docs/compile/*.md`、`docs/cli/build.md`；npm/cli `lib/node_modules/@npmcli/arborist/...`（正确路径为 `workspaces/arborist/...`）；`@npmcli/bin-links` 源码（独立仓库，未抓；POSIX 符号链接行为引用 cmd-shim README）；Node 源码中 `--build-sea` 注入实现文件未定位到。
