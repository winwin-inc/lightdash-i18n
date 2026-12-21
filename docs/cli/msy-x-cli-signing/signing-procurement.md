# 签名采购调研：中国大陆企业三平台原生代码签名落地

> 状态：**调研记录（原始输出）**，2026-12-21。结论以同目录 [README](./README.md) 为准。文中「A/B/C/D 道」指四路调研（A 平台规则·未取得结果、B 签名采购、C 原生打包、D 证据审计），「主控」指汇总人；【已核实】/【估算】/【未核实】为调研时的标注；文件行号对应当时仓库（`main` @ `d1f95f80d`，所涉文件与 `dev` 一致）。


- 调研日期：2026-12-21（UTC），价格与政策均按 2026 年页面抓取结果记录。
- 适用假设：中国大陆、持有营业执照的法人企业，要为自己的 CLI 做 Windows / macOS / Linux 三平台原生代码签名，满足 [README](./README.md) §2 的豆包指南 §4.6。
- 币种与换算：原币种标注；文中「≈ CNY」按 **1 USD ≈ 7.2 CNY（估算，2026-12，仅作预算参考）**。
- 证据纪律：**【已核实】**＝本次抓取到官方页面原文/可复核数据；**【估算】**＝页面未公开或抓取失败，按已见价格/市场区间给出；**【未核实】**＝缺证据，需人工/供应商确认。
- 先说明一个对本项目的关键事实：`msy-x-cli` v0.3.4 是**纯 JS 单文件 bundle，无任何原生文件**（[README](./README.md) §3）。按豆包 §4.6「确无原生文件的，在模板中标『原生签名不适用』，并附包文件、依赖和运行时下载的核查证据」，**现状不需要买任何代码签名证书**。下文回答的是任务假设的「若发布原生二进制/安装包」场景，供后续做原生 CLI 或分平台包时决策。

---

## 1. Windows Authenticode

### 1.1 OV 与 EV 的差异【已核实】

| 维度 | OV（Organization Validation） | EV（Extended Validation） |
|---|---|---|
| 验证内容 | 企业合法存在、地址、电话回拨、域名邮箱等组织验证 | 更严格的扩展验证（企业身份+运营状况） |
| 内核驱动签名（`.sys`/UEFI 等） | 不支持 | **必须**；Windows Hardware Dev Center 要求 EV |
| 显示发布者 | 显示公司名，消除「未知发布者」 | 同左，验证等级更高 |
| 私钥存储 | 2023-06 起同 EV，必须 FIPS 硬件（token/HSM） | 必须 FIPS 硬件（token/HSM/云 HSM） |
| SmartScreen 即时信誉 | **无**（且 EV 自 2024 起也不再即时豁免） | **无**；OV/EV 均按签名身份+下载量逐步积累 |
| 价格 | 低 | 高（约高 30%–70%） |

来源：
- SSL.com 对比页：<https://www.ssl.com/certificates/code-signing/>（「Storage requirement: Hardware token, HSM, or eSigner」「Kernel-mode driver signing: OV=No, EV=Yes」「EV and OV are treated equally since March 2024」SmartScreen 说明；OV 页 FAQ「since 2024, Microsoft no longer grants EV-signed binaries immediate SmartScreen reputation」<https://www.ssl.com/products/software-integrity/code-signing/ov/>）
- Sectigo FAQ：<https://www.sectigo.com/ssl-certificates-tls/code-signing>（EV 是 Microsoft 驱动提交要求；「Since 2024, Microsoft no longer gives EV-signed files instant SmartScreen reputation」）
- GlobalSign FAQ：<https://support.globalsign.com/code-signing/code-signing-faq>（EV 才能访问 Windows Hardware Developer Center；Windows 默认 Gatekeeper 类同逻辑见 macOS 节）
- 沃通 OV Pro / EV 页面：<https://www.wosign.com/Products/OV_CodeSigning_Pro.htm>、<https://www.wosign.com/Products/ev_codesigning_pre.htm>

**结论**：普通 CLI 的 `.exe`/`.msi` 安装包或原生二进制选 **OV 即可满足 §4.6「Authenticode Valid」**；只有做内核驱动、UEFI、LSA 或企业采购明确要求 EV 时才需要 EV。不要为「SmartScreen 秒过」买 EV——2024 年后已无即时信誉。

### 1.2 2023-06 起硬件密钥要求与 CI 影响【已核实】

- CA/Browser Forum Code Signing Baseline Requirements 自 **2023-06-01** 起要求：代码签名私钥必须生成并存储于 **FIPS 140-2 Level 2 或 Common Criteria EAL 4+ 及以上的硬件**（HSM/硬件 token），**私钥不可导出**（不能再用可导出的 `.pfx` 文件在 CI 里直接签名）。
  - SSL.com：「Hardware-backed private keys per the June 2023 key storage mandate」「Private keys cannot be exported. Must be stored on a FIPS 140-2 validated hardware token, eSigner cloud HSM, or supported cloud HSM」——<https://www.ssl.com/products/software-integrity/code-signing/ov/>
  - DigiCert FAQ：「Requiring key pairs for code signing certificates to be generated and stored exclusively in a Hardware Security Module (HSM) that meets or exceeds FIPS 140-2 Level 2 or Common Criteria EAL 4+ standards」「Reducing maximum validity from 39 months to 460 days」——<https://www.digicert.com/signing/code-signing-certificates>
  - Sectigo：「As of June 1, 2023 Code Signing certificates are: Installed on a Sectigo token and shipped securely / Available as a download to be installed on the customer's own HSM ... must be FIPS-compliant and support externally verifiable key attestation」——<https://www.sectigo.com/ssl-certificates-tls/code-signing>
- **2026 年新变化（重要，影响采购和续期）**：证书最长有效期进一步缩短到约 **459/460 天（≈15 个月）**，且多年度方案改为**每年重新签发一张证书 + 重新交付/配置硬件**：
  - Sectigo：自 2026-02-23 起最长 459 天；多年期产品每年发新证书+新 FIPS 设备——同上。
  - WoSign 文章：自 2026-03-01 起 Ballot CSC-31 生效，代码签名证书最长 459 天——<https://www.wosign.com/wenda/5857.html>（标题与摘要来自 <https://www.wosign.com/tag/codesign/>；正文本次未抓取到）
  - GlobalSign：2025-12-26 后只发 1 年（366 天）证书，续期可最多 460 天——<https://www.globalsign.com/en/code-signing-certificate>、<https://support.globalsign.com/code-signing/code-signing-faq>
- **对 CI 的直接影响**：
  1. 传统 `base64(pfx) → 写入 secret → signtool /f cert.pfx` 的 GitHub Actions 做法**不合规/不可行**（没有可导出私钥）。
  2. 要么把云 HSM/托管签名接入 CI（推荐），要么自建 HSM/云 HSM（Azure Key Vault / Google Cloud KMS / AWS CloudHSM）并做 CA 的密钥 attestation（费用与周期更高）。
  3. 每年证书/硬件到期，CI 变量、证书指纹、KeyLocker/eSigner 凭据都需要年度轮换；证书有效期 459 天，流水线需提前 1–2 个月提醒续期。

### 1.3 可自动化的云签名 / HSM 方案

#### DigiCert（含 KeyLocker）【已核实 + 部分估算】
- **KeyLocker**：DigiCert 云的代码签名私钥生成与存储服务，**FIPS 140-2 Level 3**，替代硬件 token；下单代码签名证书时选择 **KeyLocker 作为 provisioning method**，自动开通 DigiCert ONE 账号——<https://docs.digicert.com/en/digicert-keylocker.html>
- DigiCert 代码签名页说明可选 **DigiCert cloud HSM storage / DigiCert token / 自有合格 HSM**，并支持 GitHub 等 CI/CD 集成、SMCTL/API 自动打时间戳——<https://www.digicert.com/signing/code-signing-certificates>
- 价格【已核实页面文本，档位对应关系未确认】：页面抓取到两档 12 个月自动续订：**US$44/月/证书，订阅 US$696.00/年（≈CNY 5,000/年）**；**US$62/月/证书，订阅 US$972.00/年（≈CNY 7,000/年）**。抓取文本未明确两档各是 OV 还是 EV（合理推断低价为 OV、高价为 EV，但**未核实**）。KeyLocker 是否单独收费页面未标明，**需询价确认**。
- 采购周期：企业验证通常数个工作日（第三方页面 3–5 工作日推荐，见 SSL.com 对比；DigiCert 自身 SLA 未抓到）+ 电话核验；云 HSM 开通后无需等 token 邮寄。
- CI 接入：Windows runner 安装 DigiCert Software Trust Manager / SMCTL 与 KeyLocker KSP，用 DigiCert ONE API key/OAuth 凭据调用 `signtool`（`/csp` 指向 KeyLocker KSP，或 SMCTL 直接签名）；Linux 也可通过 API/容器签名，但 Authenticode 签名推荐 Windows runner。**具体命令与凭据格式以 DigiCert 文档为准（未实测）**。

#### SSL.com eSigner【已核实（价格/接入）+ 证书价估算】
- 产品：**eSigner for Code**，云端 FIPS 140-2 Level 3 HSM，支持 IV/OV/EV 四类证书；CI/CD 侧通过 **eSigner CKA**（Windows 组件，封装 `signtool.exe`）或 **CSC API** 调用；官方列出 GitHub Actions / Jenkins / Azure DevOps / CircleCI / GitLab CI / TeamCity 集成——<https://www.ssl.com/products/software-integrity/signing-service/>
- **eSigner 订阅价【已核实】**：Tier 1 **US$15.00/月**（240 次签名、1 个凭据）；Tier 2 US$63.75/月（1,200 次、5 凭据）；Tier 3 US$131.25/月（3,600 次、9 凭据）；Tier 4 US$187.50/月（12,000 次、13 凭据）；月付/年付可选（年付省 >25% 月费），新证书前 30 天免费——同上页面。按 Tier 1 月付约 **US$180/年（≈CNY 1,300/年）**。
- 证书本身价格【估算】：SSL.com 页面价格由 JS 动态加载，本次抓取未拿到 OV/EV 标价；按公开市场与 eSigner 档位估算 **OV ≈ US$200–350/年（≈CNY 1,400–2,500）**、**EV ≈ US$300–500/年（≈CNY 2,200–3,600）**；需在结账页确认。
- 其他【已核实】：YubiKey **US$379/个**；自备云 HSM 需 CA key attestation：GCP HSM US$75、Azure Key Vault/Managed HSM US$75、AWS CloudHSM US$1,275；加急验证（2 工作日）**+US$599**；标准验证 3–5 天，需企业注册文件、协议、对登记电话的**回拨核验**——<https://www.ssl.com/products/software-integrity/code-signing/ov/>
- 采购周期：标准验证 3–5 工作日；加急 2 工作日；eSigner 30 天免费试用后开始计费。

#### GlobalSign【部分已核实 + 价格估算】
- 支持 **USB Token / HSM 实现**（HSM 不提供，需自备）；支持 **Azure Key Vault**、**AWS CloudHSM** 签发/签名集成；证书只发给合法注册组织；2025-12-26 后只发 1 年（366 天）证书——<https://www.globalsign.com/en/code-signing-certificate>、<https://support.globalsign.com/code-signing/code-signing-faq>
- 价格页抓取时价格字段为动态渲染（显示「From • / year」），**未拿到公开标价**；【估算】OV ≈ US$350–600/年，EV ≈ US$600–950/年（≈CNY 2,500–4,300 / 4,300–6,800）。
- ❌ **USB Token 不支持通过 RDP 远程使用**（FAQ 明确：token 必须插在本机；远程签名取决于密钥存储方式）→ token 方案不适合 GitHub hosted runner；必须选 HSM/云 HSM 或自建签服务器。
- GlobalSign 没有像 eSigner/KeyLocker 那样成熟的托管云签名服务抓取证据；自动化建议用其 **Azure Key Vault/AWS CloudHSM 签发** 或自建签名网关。

#### Sectigo【已核实（产品/价区间）+ 云签名限制】
- 产品：OV / EV 代码签名证书；HSM Code Signing（可签发到**客户自有 HSM**，支持 Luna、YubiKey、Google Cloud KMS、Fortanix、YubiHSM 2、nShield；需 key attestation）；标准产品免费寄送 token，**每个年度新证书+新 token**（2026-02-23 后）——<https://www.sectigo.com/ssl-certificates-tls/code-signing>
- 价格【已核实区间】：**US$536.25/年起（选 5 年期方案时）**，更短期限和 EV 更贵；1 年期【估算】US$600–750/年（≈CNY 4,300–5,400/年）。
- **云签名**：Sectigo 页面**未见到托管云 HSM 签名服务**（只有「自有 HSM」方案），因此 CI 自动化要么自建云 HSM/签服务器，要么选 DigiCert/SSL.com；待向 Sectigo 销售确认是否有托管云签名产品。
- 采购周期：企业验证 + token 邮寄；Sectigo FAQ 明确验证三要素：企业合法存在、企业域邮箱、**对登记电话的回拨核验**；周期【估算】3–7 工作日 + 国际邮寄 2–5 天。

#### Azure Trusted Signing（现已更名 Artifact Signing）——**中国大陆企业不可用（Public Trust）**【已核实】
- 微软官方文档：Artifact Signing 是微软托管签名服务，证书生命周期自动管理，FIPS 140-3 Level 3 HSM；Basic SKU（5,000 次签名/月、1 个每种证书配置）、Premium SKU（100,000 次/月、10 个配置）——<https://learn.microsoft.com/en-us/azure/artifact-signing/overview>、<https://azure.microsoft.com/en-us/pricing/details/trusted-signing/>（价格数字动态渲染未抓到；市场常见报价 Basic US$9.99/月、Premium US$99.99/月【估算/未核实】）。
- **地域限制（决定性问题）**：Public Trust 证书**只面向**美国、加拿大、欧盟、英国、澳大利亚、新西兰、日本、韩国、新加坡、瑞士、挪威、以色列的组织；Individual 仅限美国/加拿大；**Private Trust 不受此限**——<https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart>（Prerequisites 的 Note）。中国大陆注册主体**不在 Public Trust 名单内**，因此不能拿它给 Windows Authenticode 做公信签名。Private Trust 只能用于企业内部信任，不满足 §4.6 的公共 `Valid` 验签。
- 身份验证：仅 Azure 门户提交，组织验证需 1–30 个工作日（可能补件）——同上。
- 结论：**排除**；不要把它列入中国大陆主体的采购候选。

#### 国内 CA（人民币报价、周期、材料）
- **沃通 WoSign**【已核实（产品/周期/一个标价）+ 估算其他】：
  - OV「标准代码签名证书 Pre」（GlobalSign 根）与「标准代码签名证书 Pro」（DigiCert 根）；EV「EV 代码签名证书 Pre」（GlobalSign 根）与「EV 代码签名证书 Pro」（DigiCert 根）——<https://www.wosign.com/Products/index.htm>
  - 公开标价：**「标准代码签名证书Pre」CNY 3,588.00**（购买页，2026-12-21 抓取；页面未标明年限/是否含 token，**需下单前确认**）——<https://buy.wosign.com/>
  - 周期：OV Pro 明确「一个工作日（特殊情况除外）」；EV Pre「5 个工作日左右」——<https://www.wosign.com/Products/OV_CodeSigning_Pro.htm>、<https://www.wosign.com/Products/ev_codesigning_pre.htm>
  - 材料：营业执照（支持中文/英文主体名称，中文字段可显示在证书 O 字段）、购买合同（下载草稿签署）、企业邮箱/电话核验等；证书为硬证书（USB token），免费时间戳 `http://timestamp.digicert.com`——同上。
  - 云签名：沃通资讯页有「代码签名证书的 Ukey 和云签名分别适合什么场景，怎么选」（<https://www.wosign.com/wenda/5854.html>，标题见 tag 页，正文抓取两次失败）→ **是否提供可 CI 自动化的云签名、价格多少：待确认**。
  - 其他估算：OV Pro（DigiCert 链）≈ CNY 4,000–5,000/年；EV ≈ CNY 5,000–8,000/年【估算，需询价】。
- **天威诚信 iTrusChina**【部分已核实 + 估算】：
  - 官网首页显示其代理 **DigiCert、GeoTrust、GlobalSign、vTrus** 等品牌，主营 SSL/TLS 与证书服务（本次抓到首页未列出代码签名独立报价）——<https://www.itrus.cn/>
  - 作为代理商可开人民币发票、中文合同/客服，是其相对直购海外 CA 的主要价值；代码签名产品与云签名接入需向销售确认。【估算】OV CNY 2,000–4,500/年，EV CNY 4,500–8,000/年；周期【估算】1–5 工作日（取决于上游 CA 验证）。
- **上海 CA（SHECA）**【仅页面级核实 + 估算】：
  - 官网列有数字证书、云 CA、身份认证等产品，本次未抓到代码签名独立产品页/报价——<https://www.sheca.com/>
  - 【未核实】其代码签名证书是否可直接用于 Windows Authenticode（根证书是否预置在 Windows 受信任根、是否走国际 CA 交叉链）；若无国际交叉链，可能不被公共 Windows 信任。**采购前必须要求 CA 出具可用于 Microsoft Authenticode 且 Windows 默认受信的样证与验证步骤**。【估算】若可用，价格区间同国内 OV/EV：OV CNY 1,500–4,000/年、EV CNY 4,000–8,000/年。
- **GDCA（数安时代）**【仅页面级核实 + 估算】：
  - 官网产品列表含「代码签名证书」（「防止软件被篡改、无限量签名应用软件、删除未知发布者安全警告」），但未抓到价格页——<https://www.gdca.com.cn/>
  - 同样需确认其根证书在 Windows 受信及 CI 云签名能力；【估算】价格区间与上同；周期【估算】1–5 工作日。

### 1.4 申请材料清单（汇总）
1. **营业执照**（中国大陆企业）；部分 CA 要求加盖公章的营业执照复印件/扫描件、法人身份证、经办人授权委托书。
2. **企业信息**：法定中英文名称、注册地址、联系电话（须能接通人工回拨核验；Sectigo/SSL.com 明确要求 callback）。
3. **企业域名邮箱**（如 `dev@yourdomain.com`）：Sectigo FAQ 要求证书发送/验证邮箱为组织自有域名邮箱。
4. **合同/协议**：沃通要求签购买合同；海外 CA 在线协议 + 订单确认。
5. **DUNS 邓白氏编码**：代码签名 CA 通常以营业执照+电话核验为主，**不强制 DUNS**（本次未找到 CA 强制 DUNS 的官方要求）；但 **Apple Developer 组织账号强制 DUNS**（见 §2），部分企业采购/微软生态也会用到。建议公司提前免费申请 DUNS 备用。
6. 若用自有 HSM：需 CA 的 key attestation（SSL.com 收费 US$75–1,275，或提供 attestation letter；Sectigo 要求 HSM 支持外部可验证密钥证明）。

### 1.5 SmartScreen 信誉（决策要点）【已核实】
- **EV 不再免 SmartScreen 警告**（Microsoft 2024 年起取消即时信誉）；OV/EV 都要靠**同一签名身份持续签名 + 下载量/无恶意报告**积累；换 CA、换公司名、换证书会重置或显著放慢积累；续期同身份通常恢复更快（「a few days or a few hundred clean downloads」级别）——SSL.com <https://www.ssl.com/products/software-integrity/code-signing/ov/>、Sectigo FAQ、WoSign <https://www.wosign.com/wenda/5272.html>（称 EV 有即时系统信任——**与 2024 后官方说法冲突，属过时营销口径，以 SSL.com/Sectigo/Microsoft 现状为准**）。
- 实操：第一次发布新证书仍可能弹「未知发布者/未识别应用」；坚持每个版本都用同一证书+ RFC3161 时间戳签名，不要签完再改文件。

### 1.6 Windows 签名与验证命令【命令来自 Microsoft 官方文档；未在本机执行（Linux 环境无 Windows）】
- 签名（本地/云 HSM 证书在 Windows 证书存储中时）：
  ```powershell
  signtool sign /fd SHA256 /td SHA256 /tr http://timestamp.digicert.com /a MyApp.exe
  ```
  - `/tr` = **RFC 3161 时间戳 URL**，`/td SHA256` = 时间戳摘要算法；新版 Windows SDK 要求必须显式给出 `/fd` 与 `/td`（缺省会报错/警告）。示例 `http://timestamp.digicert.com` 来自 Microsoft 文档；可换 DigiCert `http://timestamp.digicert.com` / `http://timestamp.sectigo.com` / GlobalSign/沃通提供的时间戳服务。
  - 证书在 KeyLocker/eSigner 等云 KSP 时，用对应提供商的 CSP/KSP 参数或其封装工具（如 eSigner CKA 的 `signtool` 包装），**不传 `/f` 导出的 PFX**。
- 验证：
  ```powershell
  signtool verify /pa /all /v MyApp.exe
  Get-AuthenticodeSignature -FilePath .\MyApp.exe | Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
  ```
  - `signtool verify /pa /all /v`：`/pa` 使用默认 Authenticode 验证策略（不使用驱动策略），`/all` 验证多签名，`/v` 详细输出；返回码 0 成功、1 失败、2 警告。
  - 豆包 §4.6 要求结果为 **`Valid`**（即 `Get-AuthenticodeSignature` 的 `Status -eq "Valid"`，或 signtool 退出码 0 且无错误）。
- 来源：<https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool>、<https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/get-authenticodesignature>

---

## 2. macOS：Apple Developer Program + Developer ID + 公证

### 2.1 Apple Developer Program（中国大陆企业）【已核实】
- **年费**：**US$99/年**（Apple 中国页面显示「年会费 99 美元」；Apple 说明以本地货币计价、地区可能不同；Enterprise Program US$299/年）——<https://developer.apple.com/cn/programs/>、<https://developer.apple.com/support/enrollment/>
- **组织开通材料**：
  - 合法法人实体（不接受 DBA/商号/分支机构）；
  - **D-U-N-S 邓白氏编码**（Dun & Bradstreet 9 位号；多数辖区免费申请；政府机构除外）；
  - 有法律约束力的授权人（创始人/高管/获授权的员工）；
  - 企业域名的工作邮箱；
  - 可公开访问且与公司关联的官网（社交主页/占位页不接受）；
  - 可能被要求提供**公证过的营业执照等商业文件**；若非法人本人申请，需提供可核实授权的推荐人——<https://developer.apple.com/support/enrollment/>
  - 另：Apple 账号需开启双重认证。
- **开票**：Apple 页面写明「You can access invoices for your purchased products by viewing your account on the Apple Store Online」；**中国大陆通过 Apple Store Online 购买需增值税发票（fapiao）时，拨打 400-666-8800 联系支持专员**（信用卡表单购买则联系 Apple Developer Support 申请 invoice）——同上。Apple 中国官网开发者页面标价 99 美元，但结算实际人民币金额与发票类型以购买页/客服为准（【未核实】2026 人民币现价是否仍为 688 元/年，**不要直接按历史价报销**）。
- **周期**：DUNS 已有情况下，官方未承诺 SLA；【估算】组织审核通常 1–5 个工作日（常需电话/邮件补件）；若无 DUNS，免费申请 DUNS 通常【估算】1–2 周（加急服务收费）。会员审核通过后邮件引导付款，付款确认通常 24 小时内（页面说明）。

### 2.2 Developer ID Application 证书数量与限制【已核实】
- 每个账号最多 **5 张 Developer ID Application 证书** + **5 张 Developer ID Installer 证书**；需 **Account Holder** 角色创建；也支持 Cloud-managed certificates（管理员角色）——<https://developer.apple.com/help/account/certificates/create-developer-id-certificates/>
- 证书为 `.cer` + 本机私钥（可导出 `.p12` 进 CI secret；自行保护私钥与轮换）；证书吊销后已签 App 将无法安装/启动；会员过期后已签 App 仍可运行，但需续费才能为新版本签新证书（同上页面 FAQ）。
- Gatekeeper 对 macOS 默认策略**要求 Apple 签发的 Developer ID 证书**；其他 CA 的代码签名证书不能替代 Apple Developer ID 通过 Gatekeeper——GlobalSign FAQ 明确说明 <https://support.globalsign.com/code-signing/code-signing-faq>

### 2.3 公证（notarytool）与 Gatekeeper【工具链为 Apple 标准用法；官方文档页 JS 渲染，本次未抓全文】
- 官方入口：<https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution>（本次抓取提示页面为 JS 动态渲染）。
- 流程：
  1. 用 Developer ID Application 证书签名，开启 **Hardened Runtime**（`--options runtime`）并加安全时间戳（`--timestamp`）；签名需由内到外：先签所有内嵌 dylib/helper/可执行文件，再签外层 `.app`/bundle。
  2. 打包为 notarytool 接受的格式（`.zip` / `.pkg` / `.dmg`；裸 Mach-O 不能直接 staple）。
  3. `xcrun notarytool submit <archive> --wait`（用 App Store Connect API Key：`--key AuthKey_XXX.p8 --key-id XXX --issuer <uuid>`；或 `--apple-id/--password/--team-id`）。
  4. 成功后 `xcrun stapler staple <app|pkg|dmg>` 装订公证票据；`xcrun stapler validate` 复核。
- **必须在 macOS 上签名/公证**：`codesign`、`xcrun notarytool`、`stapler`、`spctl` 都是 macOS 专属工具（`notarytool` 随 Xcode 13+ 提供）。Windows/Linux 不能原生执行 `codesign`；因此 CI 需 **GitHub Actions `macos-*` runner**（或自建 Mac）。
- **universal binary 两个架构切片都要签**：`codesign` 对 universal Mach-O 会一次签所有架构，但必须验证所有切片；且实际加载的每个原生依赖（`.dylib`、helper、node 原生插件等）都要单独签名并验证；豆包 §4.6 要求「验证全部架构切片及 Developer ID Application 证书链；ad-hoc 签名不通过」。
- 示例命令（按 Apple 工具标准用法整理，未在本机验证，当前环境为 Linux）：
  ```bash
  # 签名（universal binary / app；内嵌依赖先签）
  codesign --force --options runtime --timestamp \
    --sign "Developer ID Application: <Company> (<TEAMID>)" \
    --identifier com.example.msyx MyApp.app

  # 验证：全部架构 + 严格 + 深度 + 详细
  codesign --verify --deep --strict --all-architectures -vvv MyApp.app
  codesign -dvvv --entitlements :- MyApp.app

  # Gatekeeper 执行评估（必须 accepted）
  spctl -a -vv -t execute MyApp.app

  # 公证 + 装订
  ditto -c -k --keepParent MyApp.app MyApp.zip
  xcrun notarytool submit MyApp.zip --key AuthKey.p8 --key-id <KEYID> --issuer <ISSUER> --wait
  xcrun stapler staple MyApp.app
  xcrun stapler validate MyApp.app
  ```
- 注意：对**裸 CLI 可执行文件**，票据装订（stapler）通常只支持 app bundle / pkg / dmg；单文件 CLI 若只 zip 发布，无法 staple，Gatekeeper 需联网查询公证记录。若豆包审核脚本只对裸二进制跑 `codesign`/`spctl`，建议同时提供 `.pkg`/`.dmg` 或把 CLI 放进 app bundle 并实测 `spctl -a -vv -t execute` 返回 `accepted`（**具体以拿到的 `verify_cli_signature.py` 为准，待核实**）。

---

## 3. Linux：「用独立可信公钥验证签名清单」的通行做法

### 3.1 方案对比
| 工具 | 密钥/签名算法 | 优点 | 缺点/风险 | 适用 |
|---|---|---|---|---|
| **minisign**（推荐） | Ed25519（`-E`）或默认 SLH-DSA（2.x） | 极简、单文件签名、跨平台、易写进验证脚本；README 给出完整命令 | 新版本 2.x 默认 SLH-DSA，旧版（≤0.12）不认；CI runner 需固定版本或用 `-E` Ed25519 | Linux 清单签名首选 |
| **cosign**（Sigstore） | 自管 ECDSA 密钥 或 OIDC keyless | 生态好、bundle 含透明日志；KMS/HSM 支持 | keyless 依赖 Fulcio/OIDC 与在线透明日志，**不是「固定独立公钥」**；自管密钥需自行分发公钥 | 若已有 Sigstore 体系；否则 minisign 更简单 |
| **GPG** | RSA/ECC | 通用、可发布公钥到 keyserver、企业都认 | 命令与密钥管理复杂、私钥保护/子密钥配置繁琐 | 有既有 GPG/发布签名流程时 |

- minisign README：<https://github.com/jedisct1/minisign>（原文：`minisign -G` 生成 `minisign2.pub`/`~/.minisign/minisign2.key`；旧版兼容用 `minisign -G -E` 生成 Ed25519 的 `minisign.pub`/`minisign.key`；签名 `minisign -S -m file.txt`；验证 `minisign -Vm file.txt -p minisign2.pub`；私钥不要提交/外泄）
- cosign 文档：<https://docs.sigstore.dev/cosign/signing/signing_with_blobs/>（`cosign sign-blob <file> --bundle bundle.sigstore.json`；带密钥 `cosign sign-blob --key cosign.key --bundle bundle.sigstore.json README.md`；CI 加 `--yes`）、<https://docs.sigstore.dev/cosign/verifying/verify/>（`cosign verify-blob`）

### 3.2 「独立可信公钥」怎样才算独立可信（对照 §4.6）
- **签名清单与公钥分离**：CDN 上只放 `msy-x-cli-<ver>.tgz`、`SHA256SUMS`、`SHA256SUMS.minisig`（或 `.sig`/`.bundle`）；**公钥绝不放同一 CDN 目录或同一下载来源**（现状 `.sha256` 与 tgz 同源，不能算独立可信——[README](./README.md) §3 已指出）。
- **公钥指纹在三处以上独立渠道发布**：
  1. 提审表单/`release.json` 的 `expectedPublicKey`（固定公钥字符串/指纹，不随版本变）；
  2. 官网独立静态页（如 `https://<company-domain>/security/minisign.pub` 或公告页，与 CDN 域名不同、HTTPS）；
  3. 源码仓库（README/`KEYS/` 文件，最好在受保护分支/带签名 commit；仓库在 codeup 也可，给可访问链接）。
- **验签脚本内置期望公钥**（或比对 spec 中预期公钥），而不是信任下载到的 `.pub`；同时比对实际 ELF/包文件 SHA-256 与清单一致。
- 轮换：公钥变更需走公告并同时更新三处；私钥只存 CI secret（受保护环境、仅 tag 触发）或离线硬件；泄露即换钥并重签。

### 3.3 示例命令（按官方 README/文档整理，未在本机执行；本机仅装有 `gpg`，无 `minisign`/`cosign`）
```bash
# 1) 生成密钥（离线/安全环境；-E 用 Ed25519 兼容旧版 minisign）
minisign -G -E                      # 生成 minisign.pub / minisign.key（私钥设口令）
# 2) 生成清单并签名（CI 中）
sha256sum msy-x-cli-*.tgz > SHA256SUMS
minisign -S -m SHA256SUMS -s minisign.key -t "msy-x-cli vX.Y.Z"
# 3) 验证（审核方/用户；公钥来自独立渠道，不是 CDN）
minisign -Vm SHA256SUMS -p minisign.pub
sha256sum -c SHA256SUMS

# 备选：cosign 自管密钥
cosign generate-key-pair           # 生成 cosign.key / cosign.pub；CI 用 COSIGN_PASSWORD
cosign sign-blob --yes --key cosign.key --bundle SHA256SUMS.sigstore.json SHA256SUMS
cosign verify-blob --key cosign.pub --bundle SHA256SUMS.sigstore.json SHA256SUMS

# 备选：GPG
gpg --armor --detach-sign SHA256SUMS          # 生成 SHA256SUMS.asc
gpg --verify SHA256SUMS.asc SHA256SUMS
```
- 说明：豆包 §4.6 的 Linux 要求是「用独立可信公钥验证签名清单，再比对实际 ELF 的 SHA-256」。对纯 JS tgz，则无 ELF 可比对，走「原生签名不适用」并附包文件/依赖/运行时下载核查证据（[README](./README.md) §2）。

---

## 4. GitHub Actions 三平台矩阵：secrets / HSM 接入与常见坑

| 平台 | 签名方式 | 需要的 secrets / 凭据 | 常见坑 |
|---|---|---|---|
| **Windows** | 云 HSM：DigiCert KeyLocker（Windows runner + KeyLocker KSP/SMCTL）或 SSL.com eSigner CKA（Windows runner + `signtool` 包装/CSC API） | DigiCert ONE API key/OAuth client、证书/配置 ID；或 eSigner 用户名/密码 + TOTP secret + credential ID；时间戳 URL 无需密钥 | 不可导出 PFX → **不能**再用 `cert.pfx` secret；eSigner 需 2FA TOTP 且在 CI 里定时同步，凭据轮换/泄露风险高；eSigner Tier1 仅 240 次签名（配额/超额）；KeyLocker KSP 需安装且 runner 为 `windows-latest`；必须显式 `/fd SHA256 /tr ... /td SHA256`，时间戳失败默认只是 warning，需校验退出码/`verify` 结果，避免「签了但没时间戳」；Validation 需电话回拨，提前留联系人 |
| **macOS** | `codesign` 签 Developer ID（Hardened Runtime + timestamp）+ `notarytool` 公证（App Store Connect API Key `.p8`）+ `stapler` | 证书 `.p12` base64 + 密码；App Store Connect API key `.p8` + key-id + issuer（或用 Apple ID app-specific password）；Team ID | **必须 `macos-*` runner**（费用/分钟倍率高于 Linux；私有仓库 macOS 分钟数按更高倍率计费【未核实 2026 具体费率】）；需临时 keychain：`security create-keychain` → `security import` → `security set-key-partition-list` 否则会弹 UI 卡住；必须签所有架构切片和内嵌原生依赖（`--all-architectures` 验证）；公证等待时间长（`--wait` 需设 job timeout）；无 staple 的裸 CLI 在 Gatekeeper 下行为需实测；证书/会员年续期；只允许 tag 触发并放在受保护 environment，避免 PR 泄漏 secret |
| **Linux** | minisign/cosign 对 `SHA256SUMS` 签名并上传 | minisign 私钥（带口令）或 cosign 私钥 + `COSIGN_PASSWORD`；公钥放仓库/官网（非 secret） | 私钥泄露 = 任何人可伪造发布；`echo` 会打日志；签名必须覆盖**最终产物字节**，且在三平台构建完成后统一生成 `SHA256SUMS` 再签（不要每个矩阵 job 各自签部分清单）；keyless cosign 依赖 GitHub OIDC/透明日志，不等于固定的「独立可信公钥」，审核脚本若只认固定公钥会不通过；固定 minisign 版本避免 runner 默认 2.x SLH-DSA 与旧版不兼容 |
| **三平台共通** | 矩阵 job 产出 → 汇总 → 签章/公证 → 上传 CDN | 统一用 GitHub Environments + tag 保护；最小权限 `permissions: contents: read` | 不要把 CDN 同源 `.sha256` 当独立可信来源；GitHub Actions 缓存/工件重放；每次发布都记录证书指纹、时间戳、验证输出，便于 §4.6 留证；Windows 云签名服务需 runner 能出网访问 CA/HSM/TSA（企业代理/防火墙会阻断）；MFA 与凭据轮换是长期运维成本 |

---

## 5. 验收总表

> 币种：USD/CNY；年份：2026；标「估算」为未拿到公开准确价格的区间，最终以询价/结账页为准。汇率 1 USD ≈ 7.2 CNY（估算）。

| 方案 | 年费用（2026） | 采购周期 | CI 可自动化 | 风险 | 来源 URL |
|---|---|---|---|---|---|
| **DigiCert OV/EV + KeyLocker 云 HSM**（Windows） | 页面抓取 US$696/年 与 US$972/年两档（OV/EV 对应未在文本中确认；≈CNY 5,000 / 7,000）；KeyLocker 是否另收费未核实 | 企业验证约 3–5 工作日（估算）+ 电话回拨；云 HSM 无需寄 token | ✅ 强：KeyLocker FIPS 140-2 L3 + SMCTL/API + GitHub 集成；Windows runner 用 KSP | 价格动态、档位需确认；需管 DigiCert ONE 凭据；官方文档以英文为主；年续期 | https://www.digicert.com/signing/code-signing-certificates ; https://docs.digicert.com/en/digicert-keylocker.html |
| **SSL.com OV/EV + eSigner for Code**（Windows） | 证书 US$200–350（OV）/ 300–500（EV）【估算】；eSigner Tier1 US$15/月=US$180/年（240 次签名、1 凭据；年付省>25%）；合计 ≈US$380–530/年（OV，估算） | 标准验证 3–5 工作日；加急 2 工作日 +US$599；eSigner 前 30 天免费 | ✅ 强：eSigner CKA 封装 signtool（Windows runner）；Linux 可走 CSC API | 证书价页面未抓取需确认；TOTP 进 CI；签名次数配额/超额风险；云 HSM 凭据安全；无硬件 token | https://www.ssl.com/products/software-integrity/signing-service/ ; https://www.ssl.com/products/software-integrity/code-signing/ov/ |
| **GlobalSign OV/EV（token / HSM / Azure Key Vault）**（Windows） | OV US$350–600 / EV US$600–950【估算】 | 约 3–5 工作日【估算】；token 需邮寄 | ⚠️ 仅自备 HSM / Azure Key Vault / AWS CloudHSM 可自动化；USB token **不支持 RDP**、不能直接上 hosted runner | 无托管云签名产品（抓取未发现）；自建/云 HSM 另付费与配置成本；仅 1 年证书（366 天） | https://www.globalsign.com/en/code-signing-certificate ; https://support.globalsign.com/code-signing/code-signing-faq |
| **Sectigo OV/EV（token 或自有 HSM）**（Windows） | US$536.25/年起（5 年期方案价）；1 年期 US$600–750【估算】 | 约 3–7 工作日【估算】+ token 邮寄 2–5 天 | ⚠️ 仅自有 HSM（Luna/YubiKey/Google Cloud KMS/Fortanix/YubiHSM2/nShield）可自动化；未见托管云签名服务 | 2026-02 起每年新证书+新 token；无托管云签名需自建签服务器；EV/OV 均无 SmartScreen 即时信誉 | https://www.sectigo.com/ssl-certificates-tls/code-signing |
| **Azure Trusted Signing / Artifact Signing**（Windows） | 页面价格未渲染；市场常见 Basic US$9.99/月、Premium US$99.99/月【估算/未核实】 | 身份验证 1–30 工作日（Azure 门户） | ✅ 有 Azure 签名工具/GitHub Action，但 **Public Trust 不向中国大陆主体开放**（仅 US/CA/EU/UK/AU/NZ/JP/KR/SG/CH/NO/IL） | **中国大陆企业不可用于公共 Authenticode 信任**，直接排除；Private Trust 不满足 §4.6 | https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart ; https://learn.microsoft.com/en-us/azure/artifact-signing/overview ; https://azure.microsoft.com/en-us/pricing/details/trusted-signing/ |
| **沃通 WoSign OV Pre/Pro、EV Pre/Pro**（Windows，中国） | OV Pre 页面标价 **CNY 3,588**（年限/含 token 待确认）；OV Pro ≈CNY 4,000–5,000、EV ≈CNY 5,000–8,000【估算】 | OV Pro **1 个工作日**；EV Pre **约 5 个工作日**；硬证书/云签名待确认 | ⚠️ token 方案不适合 hosted runner；云签名文章存在但内容抓取失败，**待确认** | 依赖 DigiCert/GlobalSign 根；云签名自动化能力待确认；token 需本机签或自建签服务器；年续期 | https://www.wosign.com/Products/index.htm ; https://buy.wosign.com/ ; https://www.wosign.com/Products/OV_CodeSigning_Pro.htm ; https://www.wosign.com/Products/ev_codesigning_pre.htm |
| **天威诚信 iTrusChina**（Windows，中国代理） | OV CNY 2,000–4,500、EV CNY 4,500–8,000【估算】 | 1–5 工作日【估算】 | ⚠️ 取决于上游 CA（DigiCert/GlobalSign）的云 HSM 方案，需销售确认 | 代理商加价与套餐不透明；代码签名具体报价/云签名未公开；需确认人民币发票税率 | https://www.itrus.cn/ |
| **上海 CA（SHECA）**（Windows，中国） | OV CNY 1,500–4,000、EV CNY 4,000–8,000【估算】 | 1–5 工作日【估算】 | ❓ 未查到云签名/CI 文档 | **未核实**其代码签名根证书是否在 Windows 默认受信、是否可公共 Authenticode；需索取样证验证；云签名能力未知 | https://www.sheca.com/ |
| **GDCA 数安时代**（Windows，中国） | 同上【估算】 | 1–5 工作日【估算】 | ❓ 未查到云签名/CI 文档 | 同上：**未核实** Windows 公共受信根与 CI 云签名；需索取样证 | https://www.gdca.com.cn/ |
| **Apple Developer Program + Developer ID 证书 + notarytool**（macOS） | **US$99/年**（Apple 中国页显示 US$99；人民币现价与发票以购买页/400-666-8800 为准） | 有 DUNS：组织审核约 1–5 工作日【估算】，通过后当天可出证；无 DUNS：先免费申请 DUNS 约 1–2 周【估算】 | ✅ 可：GitHub `macos-*` runner 导入 p12 keychain + App Store Connect API key 跑 `notarytool` | 必须有 Apple Developer ID（其他 CA 不通过 Gatekeeper）；证书上限 5 张 Application + 5 张 Installer；年续费；macOS runner 分钟费率高；公证等待/网络；裸 CLI 无 staple 的 Gatekeeper 行为需实测 | https://developer.apple.com/support/enrollment/ ; https://developer.apple.com/help/account/certificates/create-developer-id-certificates/ ; https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution |
| **Linux：minisign（推荐）/ cosign 自管密钥 / GPG** | **免费**（软件及密钥自管） | <1 天 | ✅ 任意 Linux runner（或 macOS/Windows runner 安装工具） | 私钥泄露/公钥发布不独立会导致合规失败；minisign 2.x SLH-DSA 与旧版不兼容（用 `-E` Ed25519 或固定版本）；cosign keyless 不等于固定独立公钥 | https://github.com/jedisct1/minisign ; https://docs.sigstore.dev/cosign/signing/signing_with_blobs/ ; https://docs.sigstore.dev/cosign/verifying/verify/ |
| **GitHub Actions macOS runner（成本项，非证书）** | 包含在 GitHub 套餐分钟数内；私有仓库 macOS 倍率更高（2026 具体费率未核实） | 即时 | ✅ 三平台矩阵需 `windows-latest` / `macos-latest` / `ubuntu-latest` | 私有仓库分钟成本；macOS runner 队列与稳定性；secrets 泄露风险（用受保护 Environment + tag 触发） | https://docs.github.com/actions（通用；具体计费未抓取核实） |

---

## 6. 最小可行采购组合建议

### 组合 A：最快拿证 + 人民币发票（推荐给中国大陆主体，若目标是尽快过审）
- **Windows**：**沃通 OV 代码签名证书**（页面标价 CNY 3,588，1 个工作日签发；先向沃通确认云签名/CI 接入；若只能 token，则签名机/自建 Windows 签服务器放在内网，CI 走内网签名服务，仍是合法且可自动化方案）。或 **天威诚信代理 DigiCert OV + KeyLocker**（需要确认代理是否代售 KeyLocker 并支持 CI）。
- **macOS**：**Apple Developer Program US$99/年**（组织账号，提前准备/申请 DUNS）。
- **Linux**：**minisign**（免费），公钥指纹写入提审表 + 官网安全页 + 代码仓库。
- 预算合计：≈ **CNY 4,500–6,500/年**（沃通 OV 3,588 + Apple ≈CNY 712 + 可能的云签名/签名机成本；估算），另加 macOS runner 分钟费。
- 优点：人民币合同/发票、中文支持、签发快；风险：CI 云签名能力需确认，若只能 USB token 需自建一台 Windows 签名机暴露内网 API（成本/安全责任）。

### 组合 B：纯 CI 自动化最省心（无硬件、直接 GitHub Actions）
- **Windows**：**SSL.com OV + eSigner Tier1**（证书 ≈US$200–350【估算】 + US$180/年 = ≈US$380–530/年）；或 **DigiCert OV + KeyLocker**（≈US$696/年，企业级 SLA）。选 SSL.com 关键理由：eSigner CKA 官方支持 GitHub Actions，且 30 天免费试用可先跑通 CI；需确认中国大陆企业下单、跨境付款与发票（可能无中国增值税发票，需财务确认）。
- **macOS**：Apple Developer Program US$99/年。
- **Linux**：minisign 免费。
- 预算合计：≈ **US$480–630/年（≈CNY 3,500–4,500/年）**（选 SSL.com 方案，估算）。
- 风险：SSL.com 证书公开价未抓取需结账确认；eSigner Tier1 仅 240 次签名/月（对低频 CLI 发布足够）；TOTP secret 进 CI 需限制 workflow 权限；境外付款/发票问题。

### 组合 C：企业采购/长期合规（预算充足）
- **Windows**：DigiCert OV + KeyLocker（若未来做驱动再升 EV）；
- **macOS**：Apple Developer Program；
- **Linux**：minisign（离线私钥 + 受保护 CI secret）；
- 预算：≈ **US$800–1,100/年（≈CNY 5,800–8,000）**；优势是企业级支持、MFA/审计、多配置；仍建议用 GitHub Environment + tag 保护所有签名凭据。

**不建议**：
- ❌ Azure Trusted Signing/Artifact Signing（Public Trust 不覆盖中国大陆组织）；
- ❌ 任何「导出的 PFX 放 GitHub secret」方案（违反 2023-06 CA/B 硬件密钥要求，CA 也不应签发可导出私钥）；
- ❌ 只买 macOS 证书之外的第三方证书替代 Developer ID（Gatekeeper 不认）；
- ❌ 仅签 CDN 同源 `.sha256` 而不签独立公钥的清单（不满足 §4.6 Linux 条款）。

---

## 7. 从今天起最快多久能签出第一个合规版本

假设：公司有营业执照、企业域名邮箱和可接听电话；有一名开发可投入 CI 配置；CI 用 GitHub Actions。

### 情形 1：DUNS 编码已存在（最快，约 3–7 个工作日 / ≈1 周）
| 时间 | 动作 | 产出 |
|---|---|---|
| **D0 上午（并行）** | ① 向沃通/天威诚信/SSL.com 提交 Windows 代码签名申请（营业执照、法人/经办人信息、授权书、企业邮箱、联系电话）；② 提交 Apple Developer 组织注册（DUNS、官网、工作邮箱、授权人）；③ 本地生成 minisign 密钥对，官网/仓库放公钥页 | 三平台申请全部在途 |
| **D0–D1** | Linux：生成 `SHA256SUMS`，`minisign -S` 签名，仓库/官网/提审模板写入公钥指纹；CI Linux job 集成验签 | **Linux 当天可签出合规产物** |
| **D1–D2** | Windows：沃通 OV 约 1 工作日签发（电话回拨后）；若走 SSL.com 标准验证 3–5 工作日（加急 2 天 +US$599）；若走 DigiCert 约 3–5 工作日；配置云签名或内网签名机 + `signtool sign/verify` 进 CI | **Windows 最快 D1–D5 签出**（取决于 CA 与是否云签名） |
| **D1–D5** | Apple 组织审核（有 DUNS 通常 1–5 工作日【估算】）；通过后付款 US$99、创建 Developer ID Application 证书（Account Holder）；macOS runner 导入 p12 + App Store Connect API key，`codesign` + `notarytool submit --wait` + `stapler`，跑 `codesign --verify --deep --strict --all-architectures` 与 `spctl -a -vv -t execute` | **macOS D3–D5 签出并公证** |
| **D5–D7** | 三平台汇总 `SHA256SUMS` + 独立公钥验签证据、Authenticode 输出、Apple 公证/评估输出；按 §4.6 模板归档 | **第一个三平台合规版本，≈D5–D7** |

### 情形 2：DUNS 尚未申请（常见，约 2–4 周）
- 立即免费申请 DUNS（Dun & Bradstreet；多数辖区免费，Apple 官网明确说明——<https://developer.apple.com/support/enrollment/>）；同时先做 Linux（当天）+ Windows（1–5 工作日）签名，macOS 等 DUNS + 组织审核完成后补签。
- 时间线：Linux D0；Windows D1–D5；DUNS 约 1–2 周（【估算】）+ Apple 审核 1–5 工作日（【估算】）→ **macOS 约 D1–D3 周，全平台合规版本 ≈2–4 周**。
- 若公司已有 DUNS 但官网/企业邮箱不满足 Apple 要求（需公开可用且关联域名），补官网/邮箱会再多 1–3 天。

### 情形 3：必须走 EV 或自建 HSM（较慢）
- EV：验证 3–5 工作日（SSL.com 标准 3–5 天/加急 2 天 +US$599；沃通 EV Pre 约 5 工作日）+ token 邮寄（若不用云 HSM，国际邮寄 2–5 天或国内 1–3 天）→ Windows 约 1–2 周。
- 自建 HSM（Azure Key Vault/云 HSM + CA attestation）：额外 3–10 个工作日（估算）；不推荐作为首个版本路径。

**关键路径**：macOS 的 Apple 组织审核（DUNS）通常是全平台瓶颈；Windows 走沃通 OV 或 SSL.com eSigner 最快；Linux 当天可完成。**一切以拿到 `verify_cli_signature.py` 与提审模板后核对字段/格式为准**（[README](./README.md) §2：脚本与模板目前拿不到）。

---

## 8. 验收对照与事实/假设区分

| 验收项 | 状态 | 证据 |
|---|---|---|
| 1) Windows：OV/EV 差异、2023-06 HSM 要求、云签名方案与价格/接入、国内 CA 区间与周期、材料、SmartScreen、验证命令与 RFC3161 | **met（部分价格估算）** | §1.1–1.6；价格来源：DigiCert/SSL.com/Sectigo/WoSign 页面已核实；GlobalSign/国内其他 CA 标【估算】；Azure 不适格【已核实】 |
| 2) macOS：费用/开通/开票、Developer ID 证书上限、notarytool/Gatekeeper、macOS runner 必要性、universal 切片签名、验证命令 | **met** | §2；Apple 官方页面已核实费用/DUNS/发票电话/5 张上限；公证工具链为标准用法，Apple 文档页 JS 渲染未抓全文（标注） |
| 3) Linux：minisign/cosign/GPG 对比、公钥独立性做法、生成/签名/验签命令 | **met** | §3；minisign README 与 cosign 官方文档已抓取；GPG 命令基于本地 `gpg` 存在但未执行 |
| 4) GitHub Actions 三平台矩阵 secrets/HSM 接入与常见坑 | **met** | §4；基于各 CA 官方 CI 文档与 GitHub Actions 通用机制，标注未实测项 |
| 验收总表（方案/年费用/采购周期/CI/风险/来源 URL） | **met** | §5（价格均标年份/币种，估算已注明） |
| 最小可行采购组合建议 | **met** | §6（A/B/C 三组合 + 不建议项） |
| 最快时间线估算 | **met** | §7（DUNS 已有 3–7 工作日；无 DUNS 2–4 周；EV/HSM 更慢） |
| 只读、不改仓库 | **met** | 仅写入本报告；未改仓库文件 |

**已验证事实 vs 假设**：
- 已验证：CA/B 硬件密钥与 459/460 天有效期、SSL.com eSigner 价格与验证周期、DigiCert KeyLocker 功能与页面价格数值、Sectigo 价格起点与验证三要素、GlobalSign 仅 1 年证书与 RDP 限制、Azure Public Trust 地域不含中国大陆、Apple US$99/DUNS/发票 400 电话/5 张证书上限、minisign 与 cosign 官方命令。
- 估算/未证实：SSL.com 证书本体价格、GlobalSign 价格、国内 CA（除沃通 OV Pre 标价）价格与周期、沃通云签名能否 CI、上海 CA/GDCA 的 Windows 公共受信与云签名能力、DigiCert 两档价格与 OV/EV 的对应关系、KeyLocker 是否另收费、Apple 中国人民币现价与具体发票类型、GitHub macOS runner 2026 具体费率、豆包验签脚本对裸二进制/清单的具体格式要求。
- 假设：企业可接受境外美元付款（组合 B）或可开人民币发票（组合 A）；CI 使用 GitHub Actions hosted runners；无既有 HSM。

---

## 结论（≤10 条）
1. **现状 `msy-x-cli` 是纯 JS、无原生文件**，按豆包 §4.6 可走「原生签名不适用 + 核查证据」，**当前无需采购证书**；本报告方案仅在引入原生二进制/安装包时启用。
2. **Windows 普通 CLI 选 OV 即可**；EV 只在需要内核驱动/企业强制时购买，且 2024 年后 EV 不再有 SmartScreen 即时信誉。
3. **2023-06 起代码签名私钥必须存 FIPS 硬件且不可导出 PFX**；CI 必须用云 HSM（KeyLocker/eSigner）或自建 HSM/内网签名机，传统 PFX secret 方案作废。
4. **2026 年起证书有效期 ≤459/460 天**，多年度采购变成每年新证书 + 新硬件/重配置，需把续期纳入运维。
5. **Azure Trusted Signing / Artifact Signing 的 Public Trust 不覆盖中国大陆组织**（仅列出的 12 个国家和地区），直接排除；Private Trust 不满足公共验签。
6. **可自动化成熟度**：SSL.com eSigner（Tier1 US$15/月、240 次签名、GitHub Actions 官方集成）和 DigiCert KeyLocker（FIPS 140-2 L3、SMCTL/KSP）最强；Sectigo/GlobalSign 主要靠自有 HSM/Azure Key Vault；国内沃通/天威诚信有人民币发票与快签发优势，但云签名 CI 能力需确认。
7. **macOS 无替代**：必须 US$99/年的 Apple Developer Program 组织账号（需 DUNS、官网、企业域名邮箱），最多 5 张 Developer ID Application 证书，必须在 macOS/macOS CI runner 上 `codesign` + `notarytool` 公证，其他 CA 证书不能过 Gatekeeper。
8. **Linux 推荐 minisign（`-E` Ed25519）签 `SHA256SUMS`**，公钥指纹必须与发布物分离、在提审表 + 官网 + 仓库三处发布并固定进验签；cosign 自管密钥/GPG 可作备选，keyless cosign 不等于固定独立公钥。
9. **最小可行组合**：Windows 选「沃通 OV（CNY 3,588 起，需确认云签名）+ 内网签名机」或「SSL.com OV + eSigner（≈US$380–530/年，估算）」；macOS US$99/年；Linux minisign 免费；总预算约 CNY 3,500–6,500/年（估算）。
10. **最快时间线**：DUNS 已有 → 约 **3–7 个工作日**（Linux 当天、Windows 1–5 天、macOS 1–5 天并行）；DUNS 未申请 → 约 **2–4 周**；最终以拿到豆包 `verify_cli_signature.py`/模板核对字段为准。

## 未解决 / 需人工确认
1. **豆包 `verify_cli_signature.py` 与提审模板**未拿到：Linux 清单文件名/公钥格式（minisign/cosign/GPG 哪种）、Windows 是否要求 `signtool` 特定输出、macOS 是否对裸 CLI 要求 `pkg/dmg` 或只需 `codesign`/`spctl` 输出，均**待拿到脚本后核实**。
2. **沃通云签名**能否用于 GitHub Actions（仅看到文章标题，正文两次抓取失败）：需向沃通销售确认产品名、报价与 API/CKA 接入方式。
3. **天威诚信代码签名报价、上海 CA/GDCA 根证书 Windows 公共受信与 CI 云签名能力**：需人工询价并索取样证。
4. **SSL.com 证书本体价格、GlobalSign 公开价、DigiCert 两档价格与 OV/EV 对应、KeyLocker 是否另收费**：需登录/结账页或销售确认（本报告已标估算）。
5. **Apple 中国大陆人民币现价与增值税发票类型**：Apple 页面只写 US$99 与 400-666-8800 申请 fapiao，实际人民币金额/专票能否开具需联系 Apple 客服确认。
6. **GitHub Actions 2026 macOS runner 计费倍率**未抓取核实；若私有仓库高频发布需单独核算 CI 成本。
7. 本次未能直接抓取 CA/B Forum 官方 BR PDF（`cabforum.org` fetch 失败），硬件密钥/有效期要求依据 DigiCert、SSL.com、Sectigo、GlobalSign、WoSign 多个 CA 页面相互印证；如需合规存档建议补官方 PDF。

## 检查记录
- 读取共享上下文与任务：`read （调研任务说明）`、`instruction.md`、`plan.md`、`progress.md`、`meta.json`（只读）。
- `web_search` 尝试 2 次（4+4 查询）：均命中 Exa 429 限流/fetch failed；按 检索限流处理约定 改用 `fetch_content` 直抓 Bing 搜索结果与官方页面（Bing 对中文查询/带引号查询多次返回无关结果，随后改用官方站点直链；DuckDuckGo HTML 一次 fetch failed）。
- 成功抓取的官方页面：DigiCert KeyLocker 文档与代码签名页、SSL.com 代码签名对比/OV/eSigner 页、Sectigo 代码签名页、GlobalSign 代码签名页与 FAQ 页、WoSign 产品索引/OV Pro/EV Pre/新闻页/购买首页/tag 页、iTrusChina 首页、GDCA 首页、SHECA 首页、Azure Artifact Signing overview/quickstart/pricing、Microsoft SignTool/Get-AuthenticodeSignature 文档、Apple Developer 中国 program 页/support enrollment/certificates help、minisign GitHub README、cosign sign-blob/verify 文档。
- 失败/受限：`cabforum.org`（fetch failed）、Apple notarization 文档与 Apple Platform Security 页（JS 渲染/fetch failed）、WoSign 5854/5857 正文（fetch failed，仅标题可见）、SSL.com 证书价格（JS 动态）、GlobalSign 价格（动态渲染）、Azure 价格数字（动态渲染）、Bing 中文搜索（结果异常）、DDG HTML（fetch failed）、`curl` 直连（exit 35 SSL 连接失败，环境限制）。
- 本地命令：`which minisign cosign gpg codesign signtool` → 仅 `/usr/bin/gpg` 存在；`date -u` → `2026-12-21T07:17:12Z`。
- **未运行**：`signtool`、`codesign`、`notarytool`、`spctl`、`minisign`、`cosign` 的任何签名/验签命令（本机为 Linux 且缺工具；均为文档级用法整理，已在正文标注未执行）。
- 文件变更：仅创建/写入本报告 `（调研任务说明）`；未修改仓库或其它报告。
