# 证据包清单与缺口审计（msy-x-cli「原生签名不适用」路线）

> 状态：**调研记录（原始输出）**，2026-12-21。结论以同目录 [README](./README.md) 为准。文中「A/B/C/D 道」指四路调研（A 平台规则·未取得结果、B 签名采购、C 原生打包、D 证据审计），「主控」指汇总人；【已核实】/【估算】/【未核实】为调研时的标注；文件行号对应当时仓库（`main` @ `d1f95f80d`，所涉文件与 `dev` 一致）。


> 类型：只读审计（未改仓库文件；临时文件仅写入 `/tmp`）
> 审计基线：`<仓库根目录>`，HEAD `d1f95f80d`
> 被审计产物：`packages/msy-x-cli/dist-msy-x/msy-x-cli-0.3.4.tgz`（本机构建）与公网 CDN 同版本对象（已下载至 `/tmp` 复核）
> 说明：`verify_cli_signature.py` 与提审模板本机仍不可得，涉及脚本字段/格式处一律标「待拿到脚本后核实」。

---

## 1. 验收对照

| 验收项 | 状态 | 具体证据 |
|---|---|---|
| 1) 读 6 个指定文件并还原 tag→构建→打包→冒烟→上传真实步骤，标注 `path:line` | met | 见 §2；6 个文件均已读，步骤与行号见表 |
| 2) 将 §4.6「原生签名不适用」要求逐项映射，并对本地 tgz 与 stage/index.js 实跑并粘贴原样输出 | met | 见 §3 映射表与 §3.1–§3.8 命令实测输出；另下载 CDN 实际 tgz 做对照 |
| 3) 缺口与风险清单（同源 sha、install URL 无校验、Node 运行时、ajv `new Function`、系统命令拉起、npm 签名不替代、等） | met | 见 §4（9 条，均含严重度、依据、应对） |
| 4) 最小加固建议（只列建议与大纲，不实现） | met | 见 §5（模板固定 sha256、provenance 可行性评估、CDN immutable、release-evidence 脚本命令级大纲） |
| 约束：只读、不改项目文件、临时文件仅在 `/tmp` | met | 未编辑任何仓库文件；临时目录 `/tmp/msy-x-evidence`、`/tmp/msy-x-cdn-src`、`/tmp/msy-x-prefix`、`/tmp/msy-x-npm-cache` |

> 对共享上下文 §2 的抽样复核发现 3 处需修正/补充，见 §2.3。

---

## 2. 真实发布链路还原（tag → 构建 → 打包 → 冒烟 → 上传）

### 2.1 全链路步骤表

| # | 步骤 | 位置（文件:行号） | 实际动作 | 能否直接作为审核证据 |
|---|---|---|---|---|
| 1 | 改版本并打 annotated tag | `scripts/bump-msy-x-cli-version.mjs:73-80`、`:94-96` | 同步 `packages/msy-x-cli/package.json` 与 `src/lib/version.ts` 的 `CLI_VERSION`，commit 后打 `msyx-v<ver>`；若 tag 已存在则拒绝（`:60-66`） | 可证明「固定版本 ↔ tag ↔ 源码」对应关系；但 commit SHA 未写入证据包 |
| 2 | 推送 tag 触发流水线 | `scripts/bump-msy-x-cli-version.mjs:99`；`.github/workflows/release-msy-x-cli.yml:6-7` | `git push origin msyx-v<ver>` 触发 GitHub Actions（`msyx-v*`） | Workflow run URL 可作为来源证据（尚未写入提审材料） |
| 3 | 安装依赖（CI） | `.github/workflows/release-msy-x-cli.yml:18-32` | checkout@v4、pnpm/action-setup@v4、setup-node@v4（node 20, cache pnpm）、`pnpm install --frozen-lockfile --prefer-offline` | 可证明依赖由 lockfile 冻结；但 actions 仅按 tag 固定（`:19,22,25,167`），非 commit SHA |
| 4 | 校验 tag 与 package.json 版本一致 | `.github/workflows/release-msy-x-cli.yml:34-56` | 解析 `VERSION=${GITHUB_REF_NAME#msyx-v}`，semver 校验，且必须等于 `packages/msy-x-cli/package.json` 的 version，否则失败 | **是**：证明发布物版本被强制绑定到 tag 与源码 |
| 5 | 构建 + 打包自包含 tgz | `.github/workflows/release-msy-x-cli.yml:58-61`；`packages/msy-x-cli/package.json:28` | `pnpm -F msy-x-cli build`（tsc）后 `pnpm -F msy-x-cli pack:tgz` → `packages/msy-x-cli/scripts/pack-cli.mjs` | 是（构建入口可追溯） |
| 5a | esbuild 单文件 CJS bundle | `packages/msy-x-cli/scripts/pack-cli.mjs:66`、`:96-116`、`:123-128` | 入口 `dist/index.js` → `dist-msy-x/stage/dist/index.js`；`bundle:true, platform:'node', target:'node20', format:'cjs'`；有 warning 即失败；首行必为 `#!/usr/bin/env node` | **是**：产物形态由脚本强制约束，任何 native/额外资源都会改变形态或触发校验 |
| 5b | 生成发布清单（dependencies 固定空） | `packages/msy-x-cli/scripts/pack-cli.mjs:130-142` | 仅写 name/version/license/description/bin/main/engines/publishConfig/files/dependencies:`{}`；复制 README.md | **是**：tgz 内 `package/package.json` 的 `dependencies:{}`、无 `scripts`（无 pre/postinstall） |
| 5c | 自包含冒烟（无 node_modules 祖先、隔离 env） | `packages/msy-x-cli/scripts/pack-cli.mjs:146-186` | 临时目录只放 `dist/index.js`，清 `MSY_X_*`/`NODE_*`，HOME 指临时目录；跑 `--version` / `--help` / `auth status`（首键 `logged_in`） | **是**：证明运行时不缺外部模块 |
| 5d | npm pack + 移入 dist-msy-x | `packages/msy-x-cli/scripts/pack-cli.mjs:189-231` | stage 目录 `npm pack --silent`，校验文件名必须等于 `<name>-<version>.tgz` | 是 |
| 5e | 计算 sha256 并写 `.sha256` | `packages/msy-x-cli/scripts/pack-cli.mjs:233-245` | `createHash('sha256')` 写 `<hex>  <filename>` 并 stdout 输出 `sha256=` | **是**：本机 `.sha256` 可 `sha256sum -c`，但 CI 实际值以 step summary 为准（`docs/cli/msy-x-cli-dev-plan.md:240`） |
| 6 | CI 冒烟：清单 dependencies 必须为空 | `.github/workflows/release-msy-x-cli.yml:71-79` | 解出 tgz 内 `package/package.json`，`Object.keys(JSON.parse(raw).dependencies ?? {})` 非空即 exit 1 | **是**：直接证明「依赖」项为空 |
| 7 | CI 冒烟：tgz 文件清单仅 3 项 | `.github/workflows/release-msy-x-cli.yml:80-82` | `tar -tzf "${TGZ}" \| sort \| diff - <(printf 'package/README.md\npackage/dist/index.js\npackage/package.json\n')` | **是**：任何额外文件（含原生二进制/资源）即失败 |
| 8 | CI 冒烟：空缓存 `--offline` 安装 + `--version`/`--help`/`doctor` | `.github/workflows/release-msy-x-cli.yml:83-92` | `npm i -g --prefix /tmp/msy-x --cache /tmp/msy-x-npm-cache --offline`，断言 `--version` 等于 `msy-x ${VERSION}`、`--help` 含 `auth`、`doctor` 本地项通过 | **是**：证明安装 0 次 npm 源请求、无运行时依赖下载 |
| 9 | 计算公开安装 URL | `.github/workflows/release-msy-x-cli.yml:96-107` | 固定路径 `msy-x/cli/msy-x-cli/${VERSION}/msy-x-cli-${VERSION}.tgz`，base 默认 `https://img0.banmahui.cn` | **是**：URL 口径确定且与上传脚本输出强校验（`:135-140`） |
| 10 | 上传 OSS/CDN | `.github/workflows/release-msy-x-cli.yml:109-140`；`scripts/upload-cli-tgz-to-cdn.sh:62-70,74,92-103,126-176,178` | 重新生成 `.sha256`，上传 tgz（`Cache-Control:public, max-age=31536000, immutable`、`Content-Type:application/gzip`）与 `.sha256`（text/plain）；同版本对象已存在则拒绝覆盖（`:126-128`、`:158-160`） | **部分**：上传行为可审计；`ossutil` 是运行时从公网下载且未校验哈希（`:92-103`），对象是否真正不可变需查 OSS 配置/响应头 |
| 11 | CDN 匿名 HEAD 冒烟 | `.github/workflows/release-msy-x-cli.yml:142-164` | 3 次重试 `curl -sSI`，要求 HTTP 200 且 `content-type: application/gzip` | **是**：证明可匿名安装前提；未校验 sha256 |
| 12 | 挂 GitHub Release | `.github/workflows/release-msy-x-cli.yml:166-175` | 上传 `msy-x-cli-*.tgz` 与 `*.tgz.sha256` 到对应 tag Release | **部分**：是第二个托管副本，但 `.sha256` 仍与 tgz 同一次 CI 产出、非独立可信来源 |
| 13 | 写 step summary | `.github/workflows/release-msy-x-cli.yml:177-195` | 从本地 `.sha256` 取 hex 写入 GitHub Actions step summary（版本、tag、sha256、安装 URL、OSS bucket/prefix/对象路径） | **是（当前唯一权威 CI sha 记录）**：但仅存在于 Actions 运行页面，未进入提审材料/连接器配置 |

### 2.2 可作为审核证据的步骤（结论）

- **强证据**：tag↔版本断言（`:34-56`）、`dependencies` 为空断言（`:71-79`）、tgz 文件清单严格 3 项（`:80-82`）、空缓存 `--offline` 安装 + 命令冒烟（`:83-92`）、`pack-cli.mjs` 的 bundle 参数/无 warning/首行 shebang 校验（`pack-cli.mjs:96-128`）、`npm pack` 文件名断言（`:189-231`）。
- **弱证据/需补强**：sha256 仅由同一 CI 产出并写入 step summary、`.sha256` 随对象上传同源 CDN、install URL 本身不含校验；CDN HEAD 只验 200 与 content-type，不验哈希。

### 2.3 对共享上下文 §2 的抽样复核（含修正）

| 上下文陈述 | 复核结果 | 依据 |
|---|---|---|
| tgz 内仅 3 文件、`dependencies:{}`、无 scripts、`bin.msy-x=dist/index.js` | **证实** | §3.1 输出（本地与 CDN tgz 均一致） |
| 包内无 `.node/.dll/.so/.dylib/.exe/.wasm` | **证实（需注意字符串误报）**：二进制 magic 扫描均无 ELF/MZ/Mach-O/zip；`.exe` 仅出现在浏览器路径解析正则（`index.js:14891,14895`），`.node` 仅出现在 esbuild 路径注释（`:5605,5607`） | §3.5、§3.7 输出 |
| 无 `process.dlopen`、无 `eval(` | **证实** | §3.5 输出 |
| bundle 内含 ajv 的 `new Function` | **证实**：全 bundle 仅 1 处 `new Function(`，位于 `index.js:18646`（ajv 代码生成校验器，静态拼接源码） | §3.5 输出 + `sed -n '18635,18665p'` |
| `child_process` 只用于 (a) 拉起浏览器、(b) **SDK 内部的 Node 子进程工具** | **修正**：实际两处 require：`commander` 的外部子命令启动器（`index.js:924`，spawn 在 `:1789,1791,1796`，msy-x 未用该路径）与 `openBrowser`（`:14862`，`spawnSync("reg")` 在 `:14902`，`spawn(command)` 在 `:14962`）。bundle 内**未找到** `StdioClientTransport`；未找到 SDK 子进程工具 | §3.5 输出 + `grep -n 'StdioClientTransport\|stdio'` |
| bundle 1,129,699 B（本机） | **补充**：本机 stage bundle 1,129,699 B；**CDN 实际 0.3.4 tgz 内 bundle 为 1,120,963 B**，二者仅 esbuild 模块路径注释/键不同（448 行差异） | §3.7、§3.8 输出 |
| 本地 sha `be5697…`；dev-plan 公布/CI sha `9524e4…` | **证实并实测**：本地产物 `be5697…`；CDN 实际 tgz 与 CDN `.sha256`、`docs/cli/msy-x-cli-dev-plan.md:231` 均为 `9524e4…`。差异原因与 `docs/cli/msy-x-cli-dev-plan.md:240` 描述一致 | §3.2、§3.7 输出 |
| CDN 匿名可读、immutable 缓存 | **部分修正**：匿名 200 + `application/gzip` 证实；但实际 HEAD **未返回 `Cache-Control`**，且 `x-oss-version-id: null` / `x-oss-object-type: Normal`（未见版本/WORM 迹象）。上传脚本确实请求写 `Cache-Control: public, max-age=31536000, immutable`（`scripts/upload-cli-tgz-to-cdn.sh:74,131,138,163,166`），但 CDN 实际响应头未体现 | §3.7 输出 |

---

## 3. §4.6「原生签名不适用」逐项证据映射表

### 3.0 总表

| 要求（§4.6） | 现有证据（文件:行号） | 产出证据命令（可直接复制） | 缺口 | 建议 |
|---|---|---|---|---|
| **包文件**：无原生程序/原生依赖，发布物为纯 JS 文本 | `packages/msy-x-cli/scripts/pack-cli.mjs:96-116`（esbuild CJS、node20、无 native）、`:123-128`（首行 shebang）；`.github/workflows/release-msy-x-cli.yml:80-82`（tgz 严格 3 文件）；实测 tgz 清单 3 项、magic 扫描无 ELF/MZ/Mach-O | `tar -tzvf msy-x-cli-0.3.4.tgz`；`tar -xzOf … package/package.json`；`file` + python magic 扫描（§3.1/§3.4） | 证据需固化成随提审提交的附件/URL；`.exe`/`.node` 字符串命中需在材料中说明是正则/注释，避免初审误判 | 把 §3.1/§3.4/§3.5 输出固化进 release-evidence 产物，并对 `new Function`/`.exe` 附「非原生文件」说明 |
| **依赖**：运行时依赖为空，无安装脚本 | `packages/msy-x-cli/scripts/pack-cli.mjs:130-142`（`dependencies:{}`，不写 scripts）；`.github/workflows/release-msy-x-cli.yml:71-79`（CI 断言）、`:83-92`（空缓存 `--offline` 安装）；`docs/cli/msy-x-cli-dev-plan.md:114`、`:311` | `tar -xzOf msy-x-cli-0.3.4.tgz package/package.json` + `grep -nE 'scripts\|install\|dependencies'`；`npm i -g --prefix /tmp/msy-x-prefix --cache /tmp/msy-x-npm-cache --offline ./…tgz`（§3.1/§3.6） | 源码 `package.json` 仍有 7 个 `dependencies`（`packages/msy-x-cli/package.json:30-38`），已被 bundle 内联；材料需说明「源码 deps 已冻结进 bundle，发布清单为空」；npm `--offline` 只证明不访问 registry，不证明所有依赖版本可追溯（lockfile + commit 需附） | 提审材料附 `pnpm-lock.yaml` 对应 commit SHA 与 bundle 内依赖版本清单（esbuild 注释含 `commander@9.5.0` 等） |
| **运行时下载**：不下载可执行代码/native 依赖 | `packages/msy-x-cli/scripts/pack-cli.mjs:146-186`（隔离环境自包含冒烟）；`.github/workflows/release-msy-x-cli.yml:83-92`；bundle 实测：无 `process.dlopen`/`eval(`/WebAssembly；`fetch(` 仅 2 处（`index.js:15558,15562`，SDK HTTP transport）；`node:http` 仅用于回环回调 server（`:14996,15035,15102`）；`child_process` 仅 commander 外部子命令（`:924,1789-1796`）与拉起系统浏览器（`:14862,14902,14962`）；URL 仅站点 MCP/OAuth 与 schema 注释（§3.5） | §3.5 的 grep 命令组；`grep -oE 'https?://…' index.js \| sort -u`；运行时冒烟命令（§3.6） | 指南要求「包括二次下载或重签后的文件」：本方案无二次下载，但 `new Function`（ajv）与系统浏览器拉起命令可能被扫描器报为动态执行/外部进程，需主动说明 | 在提审说明中逐条对应 `child_process`/`fetch`/`new Function` 命中行，并注明 `auth login` 可用 `MSY_X_NO_BROWSER=1` 禁用拉起；无任何下载代码路径 |
| **固定版本** | 源码 `packages/msy-x-cli/package.json:2-3`（name/version 0.3.4）；tgz 清单 `package.json` `"version":"0.3.4"`；workflow `:34-56` 强制 tag=package.json；`docs/cli/msy-x-cli-dev-plan.md:231`（0.3.4 记录）；`docs/cli/msy-x-cli-usage.md:3,12` | `node -p "require('./packages/msy-x-cli/package.json').version"`；`tar -xzOf … package/package.json \| grep version`；`git tag --points-at <commit>`（§3.1） | 尚未把「被审版本对应的 commit SHA + tag + Actions run URL」写入提审模板；本地 HEAD `d1f95f80d` 与 0.3.4 发布 commit 需确认（本次未核 tag 指向） | 提审模板固定四项：版本、tag、commit SHA、CI run URL；发布证据由 CI 生成而非本机 |
| **发布物来源** | 分发地址：`docs/cli/msy-x-cli-usage.md:12`；URL 规则：`.github/workflows/release-msy-x-cli.yml:101-107`；上传/不覆盖：`scripts/upload-cli-tgz-to-cdn.sh:126-139,158-166`；GitHub Release：workflow `:166-175`；仓库 remotes 实测：`origin github.com:winwin-inc/lightdash-i18n.git`、`aliyun codeup.aliyun.com:msy/fe/msy-x-fe.git` | `curl -fsSI https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.3.4/msy-x-cli-0.3.4.tgz`；`curl -fsS …tgz.sha256`；`sha256sum /tmp/…tgz`（§3.7） | 来源证据需标注「哪个 commit/CI run 产出」；ossutil 运行时下载未校验（`upload-cli-tgz-to-cdn.sh:92-103`）；GitHub repo 公开性未核实（API 限流） | 每次发布在 step summary/发布记录写入 Actions run URL + commit SHA；修掉 `ossutil` 下载校验或预装 |
| **预期 SHA-256（可信来源）** | CI 权威值：workflow `:183` 从 `.sha256` 读取并写入 `${GITHUB_STEP_SUMMARY}`（`:190`）；发布记录：`docs/cli/msy-x-cli-dev-plan.md:231`（0.3.4 = `9524e4c6…`）；同源副本：`scripts/upload-cli-tgz-to-cdn.sh:62-70,137-139` 把 `.tgz.sha256` 上传到同一 CDN 同目录 | `curl -fsS https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.3.4/msy-x-cli-0.3.4.tgz.sha256`；`sed -n '231p' docs/cli/msy-x-cli-dev-plan.md` | **核心缺口**：`.sha256` 与 tgz 同源（同 CI、同 OSS bucket/CDN 目录），不满足「独立可信来源提供的预期 SHA-256」；提审模板目前未固定该值 | 由独立渠道（豆包提审模板字段、内部签发的发布单、GitHub Actions step summary 固定链接/截图）固定预期 SHA-256；材料中把「预期」与「实际」分两栏并注明获取渠道 |
| **实际文件** | 本地产物：`packages/msy-x-cli/dist-msy-x/msy-x-cli-0.3.4.tgz` + `.sha256`（实测 `be5697…`）；CDN 实际对象（实测 `9524e4…`，与 docs/dev-plan 及 CDN `.sha256` 一致）；`sha256sum -c` 本地 OK | `sha256sum msy-x-cli-0.3.4.tgz`；`sha256sum -c msy-x-cli-0.3.4.tgz.sha256`；从提审安装 URL 下载后 `sha256sum`（§3.2/§3.7） | 本地重打产物与 CI 产物**哈希不同**（esbuild 写入 node_modules 相对路径，`docs/cli/msy-x-cli-dev-plan.md:240`；实测 448 行路径差异）；若提交本机值会与线上不一致；且本地 bundle 泄漏构建路径 `../../../lightdash-i18n-feat-umami-analytics/…` | 提审材料只写 CDN/CI 值；对下载文件现场执行 `sha256sum` 并与预期值逐字比对；建议消除路径注释差异使构建可复现 |

### 3.1 tgz 文件清单、manifest、sha256（本地产物，原样输出）

命令：
```bash
cd packages/msy-x-cli/dist-msy-x
ls -l msy-x-cli-0.3.4.tgz msy-x-cli-0.3.4.tgz.sha256
cat msy-x-cli-0.3.4.tgz.sha256
sha256sum msy-x-cli-0.3.4.tgz
sha256sum -c msy-x-cli-0.3.4.tgz.sha256
tar -tzvf msy-x-cli-0.3.4.tgz
tar -xzOf msy-x-cli-0.3.4.tgz package/package.json
```

输出：
```text
-rw-r--r-- 1 yzqzy yzqzy 212035 Dec 14 17:08 msy-x-cli-0.3.4.tgz
-rw-r--r-- 1 yzqzy yzqzy     86 Dec 14 17:08 msy-x-cli-0.3.4.tgz.sha256
be569782c857b5853d50aea0ebdeceffb6ceee2b42952da5b264ddef487ed0e5  msy-x-cli-0.3.4.tgz
be569782c857b5853d50aea0ebdeceffb6ceee2b42952da5b264ddef487ed0e5  msy-x-cli-0.3.4.tgz
msy-x-cli-0.3.4.tgz: OK
--- tar -tzvf ---
-rwxr-xr-x 0/0         1129699 1985-10-26 16:15 package/dist/index.js
-rw-r--r-- 0/0             454 1985-10-26 16:15 package/package.json
-rw-r--r-- 0/0           18032 1985-10-26 16:15 package/README.md
--- package.json ---
{
    "name": "msy-x-cli",
    "version": "0.3.4",
    "license": "MIT",
    "description": "马上赢 X 平台 MCP 命令行客户端（Streamable HTTP；OAuth DCR + PAT）",
    "bin": {
        "msy-x": "dist/index.js"
    },
    "main": "dist/index.js",
    "engines": {
        "node": ">=20"
    },
    "publishConfig": {
        "access": "public"
    },
    "files": [
        "dist/index.js",
        "README.md"
    ],
    "dependencies": {}
}
```

### 3.2 manifest 无 scripts / 依赖为空（原样输出）

命令：
```bash
rm -rf /tmp/msy-x-evidence && mkdir -p /tmp/msy-x-evidence/src
tar -xzf packages/msy-x-cli/dist-msy-x/msy-x-cli-0.3.4.tgz -C /tmp/msy-x-evidence/src
grep -nE 'scripts|install|dependencies' /tmp/msy-x-evidence/src/package/package.json
```

输出（仅 1 行命中 `dependencies`，即无 `scripts`、无 `install` 关键字）：
```text
20:    "dependencies": {}
```

源码侧对照：`packages/msy-x-cli/package.json:21-29` 有 `build/test/pack:tgz` 等脚本，但在 `packages/msy-x-cli/scripts/pack-cli.mjs:130-142` 生成的发布清单中被剔除，只保留固定白名单字段。

### 3.3 文件类型与原生 magic 扫描（原样输出）

命令：
```bash
file /tmp/msy-x-evidence/src/package/dist/index.js \
     /tmp/msy-x-evidence/src/package/package.json \
     /tmp/msy-x-evidence/src/package/README.md
python3 - <<'PY'
import os
for root,_,files in os.walk('/tmp/msy-x-evidence/src'):
  for f in files:
    p=os.path.join(root,f)
    d=open(p,'rb').read()
    print(p, 'len', len(d), 'ELF',d.find(b'\x7fELF'), 'MZ@0', d[:2]==b'MZ', 'MZany',d.find(b'MZ'), 'MachO',max(d.find(x) for x in [b'\xcf\xfa\xed\xfe',b'\xfe\xed\xfa\xcf',b'\xca\xfe\xba\xbe']), 'zip',d.find(b'PK\x03\x04'))
PY
```

输出：
```text
src/package/dist/index.js: Node.js script executable, Unicode text, UTF-8 text
src/package/package.json:  JSON text data
src/package/README.md:     Unicode text, UTF-8 text, with very long lines (409)
src/package/package.json len 454 ELF -1 MZ@0 False MZany -1 MachO -1 zip -1
src/package/README.md len 18032 ELF -1 MZ@0 False MZany -1 MachO -1 zip -1
src/package/dist/index.js len 1129699 ELF -1 MZ@0 False MZany -1 MachO -1 zip -1
```

### 3.4 bundle 原生扩展名与动态加载扫描（原样输出）

命令：
```bash
cd packages/msy-x-cli/dist-msy-x/stage/dist
wc -c index.js
grep -nE '\.(node|dll|so|dylib|exe|wasm)\b' index.js | head -20
grep -n 'process\.dlopen' index.js
grep -nF 'eval(' index.js
grep -nF 'new Function(' index.js
grep -nE 'WebAssembly|process\.binding|dlopen|node-gyp' index.js | head -20
```

输出（注意 `.node`/`.exe` 命中均为路径注释或 Windows 浏览器正则，不是原生文件）：
```text
1129699 index.js
--- native ext patterns ---
5605:// ../../../lightdash-i18n-feat-umami-analytics/node_modules/.pnpm/pkce-challenge@5.0.0/node_modules/pkce-challenge/dist/index.node.cjs
5607:  "../../../lightdash-i18n-feat-umami-analytics/node_modules/.pnpm/pkce-challenge@5.0.0/node_modules/pkce-challenge/dist/index.node.cjs"(exports2) {
14891:      const quoted = command.match(/^"([^"]+\.exe)"/i);
14895:      const bare = command.match(/^(\S+\.exe)/i);
27629:      const nodeVersion = deps.nodeVersion ?? process.versions.node;
rc=0
--- process.dlopen ---
rc=1
--- eval( ---
--- new Function ---
18646:          var makeValidate = new Function(
--- Function/eval/WebAssembly ---
(无输出)
```

`new Function` 上下文（`sed -n '18635,18665p' index.js`，节选）：
```js
sourceCode = vars(refVal, refValCode) + vars(patterns, patternCode) + vars(defaults, defaultCode) + vars(customRules, customRuleCode) + sourceCode;
if (opts.processCode) sourceCode = opts.processCode(sourceCode, _schema);
var validate;
try {
  var makeValidate = new Function(
    "self", "RULES", "formats", "root", "refVal", "defaults", "customRules", "equal", "ucs2length", "ValidationError", sourceCode
  );
```
（ajv 按 JSON Schema 用字符串拼接生成校验函数；bundle 内未见用户可控 schema 输入到该路径的调用，仍建议在材料中说明属静态 schema 编译。）

### 3.5 运行时下载 / 子进程 / 网络行为扫描（原样输出）

命令：
```bash
cd packages/msy-x-cli/dist-msy-x/stage/dist
grep -nE "child_process|spawnSync|spawn\(|execFile|execSync" index.js | head -40
grep -nE '\bfetch\(' index.js | head -20
grep -oE "require\([\"'][^\"']+[\"']\)" index.js | sort | uniq -c | sort -rn
grep -nE 'require\([^"'"'"']' index.js | head
grep -oE 'https?://[A-Za-z0-9._/@:-]+' index.js | sort -u
grep -nE 'curl|wget|unzip|\.tar\.gz|downloadBinary|downloadFile' index.js | head -20
grep -n 'require("node:http")' index.js
grep -nE 'createServer|127\.0\.0\.1' index.js | head -20
grep -n 'StdioClientTransport\|stdio' index.js | head -10
```

输出（节选关键行，完整结果见原始终端记录）：
```text
--- child_process refs ---
924:    var childProcess = require("child_process");
1789:            proc = childProcess.spawn(process2.argv[0], args, { stdio: "inherit" });
1791:            proc = childProcess.spawn(executableFile, args, { stdio: "inherit" });
1796:          proc = childProcess.spawn(process2.execPath, args, { stdio: "inherit" });
14862:    var node_child_process_1 = require("node:child_process");
14902:        const result = (0, node_child_process_1.spawnSync)("reg", args, {
14962:      const child = (0, node_child_process_1.spawn)(command, args(url), {
--- fetch refs ---
15558:      const base = fetchImpl ?? ((input, init) => fetch(input, init));
15562:      const base = fetchImpl ?? ((input, init) => fetch(input, init));
--- require calls distinct ---
      7 require("node:fs/promises")
      5 require("node:path")
      3 require("node:crypto")
      1 require("process")
      1 require("path")
      1 require("node:os")
      1 require("node:http")
      1 require("node:fs")
      1 require("node:child_process")
      1 require("fs")
      1 require("events")
      1 require("child_process")
--- URLs ---
http://127.0.0.1
http://127.0.0.1:
...（schema/文档注释：json-schema.org、tools.ietf.org、github.com/ajv-validator 等）
https://lightdash.banmahui.cn/api/v1/mcp
https://x.brandct.com/api/v1/mcp
--- download keywords ---
13827:    var CHAR_LEFT_CURLY_BRACKET = 123;
13829:    var CHAR_RIGHT_CURLY_BRACKET = 125;
（仅 csv-parse 变量名匹配，无下载逻辑）
--- node:http ---
14996:    var node_http_1 = require("node:http");
--- callback server ---
15035:      server = (0, node_http_1.createServer)((req, res) => {
15044:        const url = new URL(req.url ?? "/", "http://127.0.0.1");
15102:      server.listen(0, "127.0.0.1", () => {
--- Stdio transport ---
（仅 commander 与浏览器 spawn 的 stdio 选项命中，无 StdioClientTransport）
```

浏览器拉起分支定位（`sed -n '14860,14975p' index.js` 节选）：
```js
var LINUX_BROWSER_OPENERS = ["xdg-open", "wslview"];          // :14825
var WIN32_URL_ASSOC_KEY = "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice";
var regQuery = ... spawnSync("reg", args, ...)                // :14902
var browserCommand = ... (win32 -> resolveWindowsBrowserExe / powershell; darwin -> "open"; linux -> BROWSER 或 xdg-open/wslview)  // :14935-14953
var child = spawn(command, args(url), { stdio: "ignore", detached: true }) // :14962
```

网络端点：MCP 站点（用户配置/`--site` 的 `/api/v1/mcp`），OAuth 发现/注册/授权/令牌在站点 base 下（`index.js:15310-15365`、`:24913` device token），回环回调仅 `127.0.0.1`（`:15102,15105`）。

### 3.6 空缓存 `--offline` 安装冒烟（本机复跑，原样输出）

命令：
```bash
rm -rf /tmp/msy-x-prefix /tmp/msy-x-npm-cache
timeout 90 npm i -g --prefix /tmp/msy-x-prefix --cache /tmp/msy-x-npm-cache --offline --no-audit --no-fund ./packages/msy-x-cli/dist-msy-x/msy-x-cli-0.3.4.tgz
/tmp/msy-x-prefix/bin/msy-x --version
/tmp/msy-x-prefix/bin/msy-x --help | head -5
MSY_X_CONFIG=/tmp/none.yaml /tmp/msy-x-prefix/bin/msy-x auth status
```

输出：
```text
added 1 package in 421ms
install_rc=0
msy-x 0.3.4
version_rc=0
Usage: msy-x [options] [command]

马上赢 X 平台 MCP 命令行客户端（Streamable HTTP / OAuth DCR + PAT）
内置站点：x = https://x.brandct.com/api/v1/mcp（对外）、inner = https://lightdash.banmahui.cn/api/v1/mcp（内部）
未传 --site 时用配置文件里的 currentSite（全新安装默认 x）；两个站点都支持 OAuth 与 PAT，登录方式只看有无给 token
help_rc=0
{"logged_in":false,"site":"x","authMode":"oauth","expiresAt":null,"scope":null}
status_rc=0
```
（`added 1 package` 且 0 次 registry 访问，与 workflow `:85` 断言口径一致；CI 版还会跑 `doctor`。）

### 3.7 CDN 实际发布物核对（原样输出）

命令：
```bash
curl -fsS https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.3.4/msy-x-cli-0.3.4.tgz.sha256
curl -fsS --http1.1 -o /tmp/msy-x-cdn-0.3.4.tgz https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.3.4/msy-x-cli-0.3.4.tgz
sha256sum /tmp/msy-x-cdn-0.3.4.tgz
curl -fsSI --http1.1 https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.3.4/msy-x-cli-0.3.4.tgz
tar -tzvf /tmp/msy-x-cdn-0.3.4.tgz
```
输出：
```text
9524e4c6cdaa203bbda0119e801850b0c86195572cb669baf8789e97fa5baf37  msy-x-cli-0.3.4.tgz

9524e4c6cdaa203bbda0119e801850b0c86195572cb669baf8789e97fa5baf37  /tmp/msy-x-cdn-0.3.4.tgz

HTTP/1.1 200 OK
Server: Tengine
Content-Type: application/gzip
Content-Length: 211691
Connection: keep-alive
Date: Mon, 21 Dec 2026 07:11:22 GMT
x-oss-request-id: 6B28D11A4645C53335DC9489
x-oss-cdn-auth: success
Accept-Ranges: bytes
x-oss-object-type: Normal
x-oss-storage-class: Standard
x-oss-version-id: null
Content-MD5: 3Ysvxuuk1Sd4gnHI8jYSbQ==
x-oss-server-time: 32
Via: cache27.l2cn2601[...], cache68.l2cn2601[60,0], cache13.cn414[0,0,200-0,H], cache17.cn414[1,0]
ETag: "DD8B2FC6EBA4D527788271C8F236126D"
Last-Modified: Mon, 14 Dec 2026 09:12:05 GMT
x-oss-hash-crc64ecma: 5305321556579999395

-rwxr-xr-x 0/0         1120963 1985-10-26 16:15 package/dist/index.js
-rw-r--r-- 0/0             454 1985-10-26 16:15 package/package.json
-rw-r--r-- 0/0           18032 1985-10-26 16:15 package/README.md
```
CDN `.sha256` 响应头同样无 `Cache-Control`：
```text
HTTP/1.1 200 OK
Content-Type: text/plain
x-oss-cdn-auth: success
ETag: "3C37167DBA2BDF8474B3277FC737CE86"
Last-Modified: Mon, 14 Dec 2026 09:12:07 GMT
x-oss-object-type: Normal
x-oss-storage-class: Standard
x-oss-version-id: null
```
CDN bundle 扫描（与本地同口径）：
```text
size 1120963 ELF -1 MZany -1 MachO -1
new Function lines: [18646]
eval( lines: []
dlopen: -1
node_modules paths sample: [b'../../node_modules']
```
`docs/cli/msy-x-cli-dev-plan.md:231` 记录的 0.3.4 发布 sha 为 `9524e4c6cdaa203bbda0119e801850b0c86195572cb669baf8789e97fa5baf37`，与 CDN `.sha256` 和下载文件实测一致；本地重打产物 `be5697…` 与线上**不同**。

### 3.8 本地 vs CDN 差异定位（原样输出）

```text
--- local path comment sample ---
37:// ../../../lightdash-i18n-feat-umami-analytics/node_modules/.pnpm/commander@9.5.0/node_modules/commander/lib/error.js
74:// ../../../lightdash-i18n-feat-umami-analytics/node_modules/.pnpm/commander@9.5.0/node_modules/commander/lib/argument.js
195:// ../../../lightdash-i18n-feat-umami-analytics/node_modules/.pnpm/commander@9.5.0/node_modules/commander/lib/help.js
--- cdn path comment sample ---
37:// ../../node_modules/.pnpm/commander@9.5.0/node_modules/commander/lib/error.js
74:// ../../node_modules/.pnpm/commander@9.5.0/node_modules/commander/lib/argument.js
195:// ../../node_modules/.pnpm/commander@9.5.0/node_modules/commander/lib/help.js
--- diff line count ---
448
```
差异均为 esbuild 写入的模块路径注释/`__commonJS` 键（`docs/cli/msy-x-cli-dev-plan.md:240` 已说明原因），不是功能差异；但足以改变 tgz sha256，且本地 bundle 泄露构建工作区名 `lightdash-i18n-feat-umami-analytics`。

---

## 4. 缺口与风险清单

| # | 缺口 / 风险 | 严重度 | 依据（文件:行号 / 实测） | 应对 |
|---|---|---|---|---|
| 1 | **`.sha256` 与 tgz 同源（同一 CI、同一 OSS bucket/CDN 目录）**，不满足 §4.6「可信来源提供的预期 SHA-256」 | 高 | `scripts/upload-cli-tgz-to-cdn.sh:62-70,137-139`；workflow `:183-195` 只把同一 `.sha256` 写 summary；CDN 实测两者同目录同源 | 预期 hash 经独立渠道固定：提审模板字段/发布单/带时间戳的邮件或工单；证据包注明「预期值来源」与「实际值下载命令」，不要用 CDN `.sha256` 自证 |
| 2 | **连接器配置的 install URL 不带任何校验**：`npm install -g <url>` 不比对 hash；平台规则 Linux 只能 npm 安装命令（`docs/cli/msy-x-cli-design.md:429`） | 高 | `docs/cli/msy-x-cli-design.md:412-420`（install 配置无 sha 字段）；`docs/cli/msy-x-cli-usage.md:12,23`（手工校验才给 sha256sum） | 先向平台确认 cli.json 是否支持 hash/完整性字段；不支持则在提审材料声明「平台安装不校验、我方以固定版本+模板固定 SHA-256+独立验证记录」；长期走 npm 签名源或平台内置 allowlist（需平台确认） |
| 3 | **Node 运行时由沙箱/执行环境提供，其签名不归我方**：我方发布物无原生文件，真正执行的 `node` 二进制来自环境 | 中高（审核口径） | `docs/cli/msy-x-cli-design.md:486`（不提供分平台二进制，需 Node ≥20）；`docs/cli/msy-x-cli-usage.md:3`；tgz 实测无 native；`packages/msy-x-cli/scripts/pack-cli.mjs:130-142` 不捆绑 Node | 材料明确写「原生签名不适用」的理由：发布物=纯 JS 文本 + 空依赖 + 无运行时下载；Node 由豆包沙箱提供，请审核方确认平台侧负责 Node 供应链；若平台要求对原生运行时验签，则超出本方案，需转原生分发评估（见 C 报告） |
| 4 | **bundle 内 ajv 的 `new Function`** 可能被扫描器误报为动态代码执行 | 中（扫描器误报）/ 低（实际风险） | `index.js:18646`（全 bundle 唯一一处；`eval(` 0 处、`process.dlopen` 0 处、无 WebAssembly/`process.binding`） | 材料附命中行上下文（JSON Schema 静态编译）；如仍被拦，评估 ajv standalone 预编译（改构建脚本，本次不实现）或向审核方提交误报说明/扫描白名单 |
| 5 | **浏览器拉起使用系统命令**（`xdg-open`/`wslview`/`open`/`powershell`/`reg`），`child_process` 命中可能被当成「外部原生依赖」 | 中 | `index.js:924,1789-1796`（commander 外部子命令，非主路径）；`:14825,14848-14962`（openBrowser）；`docs/cli/msy-x-cli-usage.md:37-44`（可用 `MSY_X_NO_BROWSER=1` 降级为打印链接/`--qr`） | 证据包说明：仅用户触发 `auth login` 时调用系统已有浏览器/注册表查询，不随包分发、不下载、不含凭据；无桌面环境走 `MSY_X_NO_BROWSER=1` 或 `--qr`；附命中行与调用点 |
| 6 | **npm registry 签名 / 包哈希不能替代原生验签**（若误把 npm provenance/registry integrity 当作 §4.6 证据会被判不满足） | 高（证据适用性） | §4.6 原文要求原生验签；当前 workflow **无 npm publish**（只做 OSS/CDN + GitHub Release，workflow `:109-175`）；`docs/cli/msy-x-cli-dev-plan.md:297-299` 仅提到「拿到 npm 账号后 publish」 | 提审材料不要把 npm 签名/包哈希写成原生验签；npm provenance 仅作附加供应链证据；主证据仍是「无原生文件 + 空依赖 + 无运行时下载 + 固定 SHA-256」 |
| 7 | **本机重打产物与线上哈希不同，且本地 bundle 泄漏构建路径**（可复现性/证据混淆） | 中 | 本地 `be5697…` vs CDN `9524e4…`；448 行路径注释差异；`docs/cli/msy-x-cli-dev-plan.md:240` 已声明「sha256 以 CI 为准」；`index.js:37` 出现 `../../../lightdash-i18n-feat-umami-analytics/` | 提审材料只使用 CI/CDN 值；下载后现场算实际 SHA-256 并留输出；建议后续在固定容器路径/CI 构建，或消除 esbuild 注释中的相对路径，使本地与 CI 字节一致 |
| 8 | **构建/上传供应链未完全固定**：Actions 按 tag 引用（`@v4`/`@v2`）非 commit SHA；`upload-cli-tgz-to-cdn.sh` 运行时从公网下载 `ossutil64` 且无校验 | 中 | workflow `:19,22,25,167`；`scripts/upload-cli-tgz-to-cdn.sh:92-103`（`curl -fsSL` 下载后直接 `chmod +x`） | actions 固定到 commit SHA；ossutil 预装或校验其 sha256 后再执行；发布 job 只用受保护环境 + 最小权限 |
| 9 | **CDN 对象「immutable」在响应头/存储层未被实证**：脚本设置 immutable 元数据，但线上 HEAD 无 `Cache-Control`，`x-oss-version-id: null`、`x-oss-object-type: Normal`；同版本不覆盖仅靠脚本检查 | 中 | `scripts/upload-cli-tgz-to-cdn.sh:74,126-128,131-139,158-166`；§3.7 HEAD 实测无 `Cache-Control`、version-id null | 在 OSS 侧开启版本控制 + WORM/保留策略，或 bucket policy 拒绝同名对象覆盖；确认 CDN 回源保留 `Cache-Control`；发布后把 HEAD 响应头纳入证据包 |

---

## 5. 最小加固建议（只列建议与大纲，不实现）

### 5.1 提审模板固定 SHA-256（最小改动）

模板建议字段（以 0.3.4 为例）：

| 字段 | 填写示例 | 来源要求 |
|---|---|---|
| 包名/版本 | `msy-x-cli` / `0.3.4` | `packages/msy-x-cli/package.json:2-3`、tgz manifest |
| 发布物 URL | `https://img0.banmahui.cn/msy-x/cli/msy-x-cli/0.3.4/msy-x-cli-0.3.4.tgz` | workflow `:101-107` |
| 预期 SHA-256 | `9524e4c6cdaa203bbda0119e801850b0c86195572cb669baf8789e97fa5baf37` | **独立可信渠道**：提审前由发布负责人从 CI step summary/发布单固定，不在安装时从 CDN 同源取 |
| 实际 SHA-256 | 审核环境/CI 下载后 `sha256sum msy-x-cli-0.3.4.tgz` 输出 | release-evidence 产物 |
| 来源证据 | Actions run URL + commit SHA + tag `msyx-v0.3.4` | workflow `:6-7,34-56` |
| 「原生签名不适用」理由 | 纯 JS 文本、无 native、`dependencies:{}`、无 runtime 下载；Node 由平台提供 | §3 |

### 5.2 `npm publish --provenance` 可行性评估（仅建议）

- 现状：workflow **未发布 npm**，只上传 OSS/CDN 与 GitHub Release（`.github/workflows/release-msy-x-cli.yml:109-175`）；`docs/cli/msy-x-cli-usage.md:24` 明确安装不访问 npm 源；`docs/cli/msy-x-cli-dev-plan.md:311` 记录豆包沙箱访问 npm 源慢且不稳（旧式 tgz 安装 55 s），0.3.3 起改为自包含避免访问 npm 源。
- 可行性要点（待核实）：
  1. provenance 需要 CI 有 `id-token: write` 且 npm 侧配置 trusted publisher；当前 workflow permissions 只有 `contents: write`（`:11-14`）。
  2. provenance 的 source repository 需为受支持的公开源码托管（GitHub Actions 场景通常要求公开 GitHub repo）；本仓 remotes 同时存在 `origin github.com:winwin-inc/lightdash-i18n.git` 与 `aliyun codeup.aliyun.com:msy/fe/msy-x-fe.git`（`git remote -v` 实测），但 GitHub 仓库可见性因 API 限流**未核实**（`api.github.com` 返回 rate limit exceeded）。若源码只在 codeup 私有仓，provenance 无法诚实绑定源码来源，需先在 GitHub 公开镜像或放弃 provenance 声明。
  3. 即使可行，§4.6 明确规定「npm registry 签名和包哈希不能替代原生验签」；且用户侧仍是 `npm install -g <CDN tgz>`，provenance 只在 npm registry 分发路径生效。因此只能作为**附加证据**，不能替代 §4.6 的原生签名/不适用证据。
- 结论建议：不优先投入；如做，仅作为发布侧附加审计，并在材料中明确其不替代 §4.6 要求。

### 5.3 CDN 对象 immutable 加固

- 已具备：上传脚本拒绝同版本覆盖（`scripts/upload-cli-tgz-to-cdn.sh:126-128,158-160`），并请求 `Cache-Control: public, max-age=31536000, immutable`（`:74,131,138,163,166`），`Content-Type: application/gzip`（`:132`）。
- 实测缺口：线上 HEAD 无 `Cache-Control` 头、`x-oss-version-id: null`、`x-oss-object-type: Normal`（§3.7）。
- 建议：OSS bucket 开启版本控制 + 保留策略/WORM，RAM 策略拒绝 `PutObject` 覆盖同 key；检查 CDN 回源是否透传 `Cache-Control`；发布后用 `curl -fsSI` 断言 200 + `Cache-Control: …immutable` + sha256 校验并归档响应头。
- 另：将 `ossutil` 下载改为校验固定 sha256 或预装（`upload-cli-tgz-to-cdn.sh:92-103`）。

### 5.4 `scripts/release-evidence` 命令级大纲（只列大纲，不实现）

建议新增只读证据脚本（例如 `scripts/release-evidence.sh <tgz> [--expected-sha <hex>] [--outdir <dir>]`），产物固定为 `evidence.json` + `evidence.md` + 原始命令输出 `.txt`，任何断言失败非 0 退出：

1. **输入与元信息**：`git rev-parse HEAD`、`git describe --tags --exact-match`、`node -v`、`npm -v`、`sha256sum tgz`；记录 CI run URL（环境变量可选）。
2. **完整性**：`sha256sum -c <tgz>.sha256`；如提供 `--expected-sha`，断言实际 sha 与预期严格相等并把「预期值来源」写入报告。
3. **tgz 清单白名单**：`tar -tzf tgz | sort | diff - <(printf 'package/README.md\npackage/dist/index.js\npackage/package.json\n')`。
4. **manifest 断言**：解出 `package/package.json`，校验 `name=msy-x-cli`、`version` 匹配 tag、`bin.msy-x=dist/index.js`、`engines.node>=20`、`dependencies=={}`、`scripts` 不存在。
5. **解包与文件类型扫描**：`find` + `file`；Python 扫描 ELF/MZ/Mach-O/zip magic 与 native 后缀（带 allowlist 说明已知误报行：`.exe` 正则 `index.js:14891,14895`、`.node` 路径注释）。
6. **bundle 行为扫描**：`grep -nF 'process.dlopen'`（须 0）、`eval(`（须 0）、`new Function(`（允许仅 ajv 1 处，附上下文）、`require(` 白名单（仅 node 内置/本地模块）、`fetch(`/`child_process`/`http` 命中行归档。
7. **离线安装冒烟**：新临时目录 + 空 cache 执行 `npm i -g --prefix … --cache … --offline --no-audit --no-fund ./tgz`，断言 `--version`、`--help`、`auth status` 首键 `logged_in`、`doctor` 退出码 0。
8. **CDN 核对（可选）**：下载同一 URL 到临时文件，计算 `sha256sum` 与预期对比，保存 `curl -fsSI` 响应头（验 200、`application/gzip`、`Cache-Control`）。
9. **输出**：生成 `evidence.md`（映射 §4.6 各要求 + 每项命令与原始输出 + 缺口/豁免说明）与 `evidence.json`（机器可读 hash、版本、commit、断言列表、时间戳），供提审直接引用。

---

## 结论

1. msy-x-cli 0.3.4 的发布物是**纯 JS 文本**：tgz 严格 3 文件、`package/dist/index.js` 为 UTF-8 JS、无 ELF/MZ/Mach-O 等 native magic、无 `.node/.dll/.so/.dylib/.exe/.wasm` 实际文件（仅正则/路径注释误命中）。
2. 发布清单 `dependencies: {}` 且无 `scripts`（无 pre/postinstall）；本机空缓存 `--offline` 安装成功（`added 1 package in 421ms`），`--version`/`--help`/`auth status` 正常。
3. 运行时无代码下载：无 `process.dlopen`、无 `eval(`、无 WebAssembly、无动态 `require(变量)`、无下载逻辑；`fetch` 仅访问站点 MCP/OAuth，`node:http` 仅回环回调服务，`child_process` 仅 commander 外部子命令与系统浏览器拉起。
4. 唯一 `new Function(` 在 `index.js:18646`（ajv 静态 schema 代码生成），需在材料中主动说明，避免扫描器误报。
5. **线上实际 0.3.4 产物 sha256 = `9524e4c6cdaa203bbda0119e801850b0c86195572cb669baf8789e97fa5baf37`**（CDN 下载文件、CDN `.sha256`、dev-plan `:231` 三者一致）；本地重打产物为 `be5697…`，差异仅 esbuild 模块路径注释（448 行），提审**只能用 CI/CDN 值**。
6. 现有 CI 可直接出证据的强项：tag↔版本断言、dependencies 为空断言、3 文件清单 diff、`--offline` 冒烟（workflow `:34-92`）、step summary 写 sha256（`:177-195`）。
7. **最大缺口**：`.sha256` 与 tgz 同源 CDN/同一 CI，不是独立可信来源；连接器 install URL 也无任何 hash 校验；提审模板尚未固定预期 SHA-256。
8. Node 运行时由豆包沙箱提供、其签名不归我方；需在「原生签名不适用」说明中明确审核边界，并附纯 JS/空依赖/无下载证据。
9. CDN「immutable」仅有上传脚本意图，线上 HEAD 未见 `Cache-Control` 且 `x-oss-version-id: null`，需在存储侧落实并复核响应头。
10. npm registry 签名/包哈希不替代 §4.6 原生验签；当前 workflow 也未做 npm publish；`--provenance` 受 codeup/GitHub 可见性约束且只宜作附加证据。

---

## 未解决 / 需人工确认

1. **`verify_cli_signature.py` 与提审模板仍不可得**：证据包字段名、提交格式、是否支持「原生签名不适用」的附件结构均待拿到脚本/模板后核实（尤其是否要求 `release.json`/`result.json` 固定字段）。
2. **审核方是否接受「Node 运行时由平台沙箱提供、不归发布方签名」**：需与豆包审核口径确认；若要求原生运行时验签，则本路线不成立，转[原生打包方案](./native-packaging-options.md)的原生分发评估。
3. **平台 cli.json 是否支持包哈希/完整性字段**：`docs/cli/msy-x-cli-design.md:412-420,429` 未见相关字段，且 Linux 命中项只能是 npm 安装命令；若支持，可直接在连接器配置固定 SHA-256。
4. **GitHub 仓库可见性未核实**：`api.github.com/repos/winwin-inc/lightdash-i18n` 被限流（1 次尝试后停止），npm provenance 可行性待人工确认；源码主托管在 codeup。
5. **0.3.4 发布对应 commit/tag 指向未核对**：本次仅核对文件与线上产物哈希；提审前需确认 `msyx-v0.3.4` tag 指向的 commit SHA 与 Actions run URL。
6. **CDN 响应头未显示 `Cache-Control` 的原因**：需查 OSS 对象元数据与 CDN 缓存配置（可能为回源/缓存策略导致），并确认是否所有节点一致。
7. **独立可信 SHA-256 渠道选型**：需发布方决定用「提审模板固定 + 内部发布单/邮件/工单」还是提供 CI run 固定链接截图；仅靠 CDN `.sha256` 不满足「可信来源」。

---

## 检查记录

**读取文件（全量）**
- `.github/workflows/release-msy-x-cli.yml`（195 行）
- `scripts/upload-cli-tgz-to-cdn.sh`（179 行）
- `scripts/bump-msy-x-cli-version.mjs`（99 行）
- `packages/msy-x-cli/scripts/pack-cli.mjs`（245 行）
- `docs/cli/msy-x-cli-usage.md`（312 行）
- `docs/cli/msy-x-cli-dev-plan.md`（327 行）
- 补充核对：`packages/msy-x-cli/package.json`、`docs/cli/msy-x-cli-design.md:403-451,479-492`、根 `package.json:159-167`

**执行命令与结果**
- `tar -tzvf`、`tar -xzOf … package/package.json`（本地 tgz、CDN tgz）：命中 3 文件；manifest `dependencies:{}`，无 scripts/install 关键字（`grep -nE 'scripts|install|dependencies'` 仅 1 行）。
- `sha256sum` / `sha256sum -c`：本地 `be5697…` OK；CDN 下载 `9524e4…`，与 CDN `.sha256` 及 dev-plan `:231` 一致。
- `file` + Python magic 扫描（解包后 3 个文件）：全为文本/JSON；ELF/MZ/Mach-O/zip 均未命中（`-1/False`）。
- bundle 扫描（本地 1,129,699 B；CDN 1,120,963 B）：`process.dlopen` 未命中；`eval(` 未命中；`new Function(` 命中 1 处（行 18646，ajv）；`WebAssembly|process.binding|node-gyp` 未命中；`require(` 仅 12 类内置/本地模块；`fetch(` 2 处；`child_process` 2 处 require（commander、openBrowser）；`StdioClientTransport` 未命中。
- 离线安装冒烟：`npm i -g --prefix /tmp/msy-x-prefix --cache /tmp/msy-x-npm-cache --offline …` 成功（421ms），`--version`=`msy-x 0.3.4`，`--help` 正常，`auth status` 输出首键 `logged_in`。
- CDN `curl -fsSI`：HEAD 200、`Content-Type: application/gzip`、`Content-Length: 211691`、`x-oss-version-id: null`、无 `Cache-Control`；`.sha256` 对象同样无 `Cache-Control`、`Content-Type: text/plain`。
- 本地 vs CDN bundle `diff`：448 行差异，均为 esbuild 模块路径注释/键（本地 `../../../lightdash-i18n-feat-umami-analytics/node_modules` vs CDN `../../node_modules`）。
- 仓库状态：`git status --short` 无输出（未修改项目文件）；HEAD `d1f95f80d`。

**环境性失败与重试（已按 ≤2 次停止）**
- 首次 `curl` 下载 CDN tgz 报 `SSL_ERROR_SYSCALL`（curl exit 35）；改用 `--http1.1` 重试 1 次成功。CDN `.sha256` 与 HEAD 均一次成功。
- `api.github.com/repos/winwin-inc/lightdash-i18n` 返回 API rate limit exceeded（1 次尝试后未再试），GitHub 仓库可见性未核实。
- `web_search` 未调用（本任务无需外部检索）。

**未运行项与原因**
- 未运行 `pytest`/`python verify_cli_signature.py`：脚本未拿到且审核方固定调用为提纲，无需本地执行。
- 未调用 `pnpm build`/`pack:tgz` 重打包：只读审计且避免对仓库产生构建产物；已有产物与 CDN 产物均可直接检查。
- 未执行任何发布/上传/安装器修改操作。
