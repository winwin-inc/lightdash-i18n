# 本机亲测记录（补充原生打包方案的未实测项）

> 状态：**调研记录（原始输出）**，2026-12-21。结论以同目录 [README](./README.md) 为准。文中「A/B/C/D 道」指四路调研（A 平台规则·未取得结果、B 签名采购、C 原生打包、D 证据审计），「主控」指汇总人；【已核实】/【估算】/【未核实】为调研时的标注；文件行号对应当时仓库（`main` @ `d1f95f80d`，所涉文件与 `dev` 一致）。


> 日期 2026-12-21｜环境：WSL Linux x64，Node v26.12.0｜只读调研，临时文件在 `/tmp`（已清理，可按下方命令 2 分钟内复现）

## 1. Node SEA 可行性（对应 C 道 M0 的未实测项）

对象：`packages/msy-x-cli/dist-msy-x/stage/dist/index.js`（0.3.4，单文件 CJS bundle，1,129,699 B），**零改动**。

```bash
# /tmp/msy-sea
cp .../stage/dist/index.js ./index.js
echo '{ "main": "index.js", "output": "sea-prep.blob", "disableExperimentalSEAWarning": true }' > sea-config.json
node --experimental-sea-config sea-config.json          # Wrote single executable preparation blob（1,129,733 B）
cp "$(readlink -f "$(which node)")" ./msy-x-sea          # 150,275,912 B
npx --yes postject msy-x-sea NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
./msy-x-sea --version && ./msy-x-sea auth status && ./msy-x-sea doctor
```

| 项 | 结果 |
|---|---|
| 注入 | exit 0，产物 151,456,960 B，`ELF 64-bit … x86-64 dynamically linked` |
| `--version` | `msy-x 0.3.4`，exit 0 |
| `auth status` | `{"logged_in":false,"site":"x","authMode":"oauth","expiresAt":null,"scope":null}`，exit 0（stdout 契约不变） |
| `doctor`（`MSY_X_SITE_URL` 覆盖） | `{"ok":true,…}`，环境变量覆盖仍生效 |
| 启动耗时（`--version`，各 5 次） | `node index.js` 98–102 ms；SEA 95–106 ms（无回归） |
| 入口守卫 `require.main === module`（index.js:28188） | **SEA 下为 true**（有输出即证明）——C 道的兼容性疑点已消除 |
| 压缩体积 | `xz -9` 27,276,092 B；`gzip -9` 41,537,272 B（对比现在的 JS tgz 212,035 B） |
| `strip` 注入后的二进制 | **段错误（exit 139）**——不要 strip，改用官方发行版 node 作基座 |

### 交叉注入（Linux 宿主 → Windows PE）

- 基座：官方 `node-v26.12.0-win-x64.zip/node.exe`（105,300,296 B，`PE32+ executable (console) x86-64`），来源 npmmirror。
- 同一个 blob 注入：exit 0，产物 106,556,416 B；blob 字节在 PE 中逐字节存在（python 校验 True）；postject 提示 `The signature seems corrupted!` ——注入使 OpenJS 原签名失效，**必须重签**（与指南「重签后的文件」口径一致）。
- **未验证**：该 exe 能否在 Windows 上运行（本机无 Windows/wine）。macOS 基座未测。
- `node --help` 确认本机 Node 26.12.0 已有 `--build-sea`（无需 postject 的新路径），本次未测。

## 2. 先例：字节官方 `@bytedance/doubao-cli` 2.41.1 的分发形态

- npm 元数据：`bin.doubao = scripts/run.cjs`，`engines.node >=18`，`scripts.postinstall = node scripts/install.cjs`，无 dependencies；`os: [win32, darwin, linux]`，`cpu: [x64, arm64]`。
- tgz：14,672 B，8 个文本文件（LICENSE、scripts/{install,run,runtime,update}.cjs、artifacts.json、package.json、README.md），**无原生文件**。
- `scripts/install.cjs`：按 `win32-x64 | darwin-arm64 | linux-x64` 从 HTTPS 地址下载原生产物（要求 URL 为 HTTPS 且不含账号密码），用 `artifacts.json` 内固定的 64 位十六进制 **SHA-256** 校验（`verifyChecksum`），解包后校验运行时 `doubao.exe` / `doubao`。
- 即「薄安装器 + postinstall 二次下载 + 固定哈希校验」＝C 道方案 (iii)。安装器内**未见**公钥签名逻辑（信任根是 npm 包完整性 + 包内固定的 SHA-256）。
- 注意：这是豆包自有 CLI 产品，不是按 §4.6 过审的连接器，**不能当作审核口径的证据**，只能作为投递形态的参考实现。

## 3. A 道（平台规则）失败后的定向补查

- 公开渠道**查不到**指南原文或同款配置样例：
  - `web_search` → Exa 429（主控与 worker 均命中）。
  - DuckDuckGo HTML、Bing（`"statusMatchRegex"`、`"verify_cli_signature"`、+豆包）：0 有效结果（Bing 只返回无关词典页）。
  - grep.app API：返回非 JSON（不可用）。
  - npm registry 全文搜索 `statusMatchRegex`：0 个包。
- 结论：该指南是登录态文档（飞书），平台规则原文只能靠内部渠道拿到；**不再重试**（同类环境性失败已 2 次）。
- 仓库内可佐证「连接器在哪执行」的证据：`docs/cli/msy-x-cli-dev-plan.md:231`（0.3.4 根因：Windows 线上 `%APPDATA%\msy-x\config.yaml` 缺 `auth` 键 → 连接器无限重试）→ **豆包 Windows 桌面端会在用户本机执行 CLI**；`docs/cli/msy-x-cli-design.md:101`（豆包沙箱实测）→ 审核侧有 Linux 沙箱。macOS 是否本地执行：未知。
