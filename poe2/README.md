# pob4agents2（p4a2，`pob2`，流放之路 2）

**简体中文** | [English](README_EN.md)

专为 AI Agent 打造的无头 Path of Building 2，支持 PoE2 `0.5.5+`：国服 WeGame 免密分享链接导入、`pob2 craft` 做装概率与 MDP 路线、涂灌与符文/灵魂核心帕累托榜、抗性补满留余量（绝不三抗配平）、精魂背包以及锁定一口价（`securable`）的三服市集工具。

`pob2` 以纯 TypeScript 构建，面向 5 大平台（Windows x64、macOS arm64/x64、Linux x64/arm64）打包为独立单文件可执行程序（Node SEA），**用户机器无需安装 Python 或 Node.js**（旧版 Python 包与 PyPI `pob4agents2` 已停止维护，终端发行包绝不混装双运行时）。

流放之路 1 请用 `pob`，见[仓库首页](../README.md)。

## 1. 安装 `pob2`

所有官方安装通道都会自动校验 `SHA256SUMS.txt` 与 Ed25519 签名（`SHA256SUMS.txt.sig`）：

- **Windows x64（一键脚本）**：
  ```powershell
  irm https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.ps1 | iex
  ```
- **Windows x64（Scoop）**：
  ```powershell
  scoop bucket add pob https://github.com/Path-of-Agents/pob4agents
  scoop install pob2
  ```
- **macOS / Linux（arm64 & x64）**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.sh | bash
  ```

> [!TIP]
> **国内环境优先走官方 GitCode 源（`https://gitcode.com/exilemoulei/pob4agents`）**
> 国内环境安装与初始化 `pob2` 建议直接优先使用 GitCode 源（同样强校验 Ed25519 `.sig` 签名与 `SHA256SUMS.txt`）：
> - Windows：`$env:POB2_SOURCE="gitcode"; irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex`，装完执行 `pob2 bootstrap --source gitcode`
> - macOS / Linux：`POB2_SOURCE=gitcode curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash`，装完执行 `pob2 bootstrap --source gitcode`
>
> **不要以「能打开 GitHub 网页或 raw 链接」去推断 GitHub Release 大包的下载速度**：小清单文件可能秒过，但几十 MB 的 Release 压缩包容易卡死超时，切到 GitCode 源通常数十秒内即可完成。
>
> 自 **`poe2-v0.1.3+`** 起，每次 `poe2-v*` 发版都会同步两个瘦身归档到 GitCode Release——`pob2-engine.zip`（约 5.0 MB，无头 PoB2 引擎）与 `pob2-zh-pack.zip`（约 4.3 MB，PobTools-zh 桥接与汉化）——引擎初始化与更新也可全程不请求 GitHub。**注意版本边界**：现网 `poe2-v0.1.2` 尚未包含这两个归档，在 `0.1.2` 上初始化引擎若直连 GitHub 受阻，仍需配合 `--proxy` / `POB2_PROXY`、`--mirror` / `POB2_GITHUB_MIRROR` 或 `--from-dir`。
>
> 若使用本地代理或 GitHub 反代前缀，运行前设置 `POB2_PROXY`（如 `http://127.0.0.1:7890`）或 `POB2_GITHUB_MIRROR`（切勿填入 GitCode 仓库首页地址）。

**Windows 客户端受限沙箱（如 DSH）排障**：若执行 `irm`/`curl` 连国内源也报「接收时发生错误」或 `SEC_E_NO_CREDENTIALS (0x8009030e)`，系沙箱拦截了系统 Schannel TLS 凭据，修改 `POB2_RUNTIME_DIR` 无效；直接切换为完整权限，或在系统普通 PowerShell 中完成一键安装后再回到客户端继续使用。

## 2. 初始化引擎并挂载 Agent Skill

安装完成后依次执行这 3 条命令：

```bash
pob2 bootstrap
pob2 setup --global
pob2 status
```

国内零 GitHub 直连命令（**`poe2-v0.1.3+` 正式生效**）：

```bash
pob2 bootstrap --source gitcode       # 等价于 POB2_SOURCE=gitcode pob2 bootstrap
pob2 update --source gitcode          # 从 GitCode 拉取双归档更新引擎
pob2 update --check --source gitcode  # 仅检查更新
```

需要指定发版标签时，可设置 `POB2_RELEASE_TAG=poe2-vX.Y.Z`。

要用预览引擎试算符文结界，先保存构筑并运行 `pob2 stop`，再运行 `pob2 bootstrap --source github --engine-ref df551300d039b920fb5306e5d1aa77bf4a2a6afb`，然后重新导入构筑。这是上游的开发版本。切回稳定引擎时，重复上述步骤并改用 `--engine-ref master`。引擎会保持停在该 `--engine-ref`，直到后续运行不带 `--engine-ref` 的 `pob2 update` 才会切回稳定版；更新时若要继续留在预览版本，请再次传入相同的 `--source github --engine-ref <提交哈希>`。

- **引擎与更新**：`pob2 bootstrap` 自动下载精简版 PoB2 计算引擎（支持 `--source gitcode`、`--proxy`、`--mirror <url>` 或 `--from-dir "<本地目录>"` 离线导入；`--target-dir <dir>` 可指定安装目录）；如默认数据目录被杀软或沙箱拦截，将 `POB2_RUNTIME_DIR` 指向当前工作区可写目录即可。**离线 seed 必须两包合并**：把 `pob2-engine.zip` 与 `pob2-zh-pack.zip` 解压到**同一个目录**，该目录要同时含 `PoE2/` 与 `Data/bridge`（只有 `PoE2/` 是缺汉化桥接，只有 `Data/bridge` 是缺引擎，两种情况都会以 `Offline PoE2 seed directory is invalid or incomplete` 中止），然后用 `pob2 bootstrap --from-dir <该目录>`。POSIX（Linux / macOS）的 seed 还要求 `bin/luajit`（即 `<该目录>/bin/luajit`）；用 SEA 安装时程序会直接从可执行文件旁的 `runtime/bin/luajit` 取，一般无需手动准备。`pob2 update` 增量更新引擎；只想确认 CLI 自己有没有新版跑 `pob2 update --check --cli`（读 `bucket/pob2.json` 的发布版本，不碰引擎、不启动守护进程；`--json` 输出 `cli: {current, latest, upToDate, releasesUrl}`，离线或读不到渠道时 `latest`/`upToDate` 为 `null`）。
- **弱网与公益镜像调优**：
  - `pob2 bootstrap --mirror <mirror_url>`（或 `POB2_GITHUB_MIRROR`）默认会自动探测 `raw.githubusercontent.com` 能否直连——直连通时引擎原始文件直接走 `raw`，不把高并发小文件打给公益镜像，避免触发 HTTP 429；如需强制关闭直连探测，设置 `POB2_RAW_DIRECT=0`。
  - `POB2_DOWNLOAD_CONCURRENCY=<1..16>` 控制下载并发（默认 `12`）。遇 HTTP 429 时会自动解析 `Retry-After` / 指数退避并降档；中断重跑时 `.staging` 会按 SHA-1 自动断点续传，大包采用 25 秒空闲读超时。
- **挂载 Skill**：`pob2 setup --global` 直接把内置的 [`skill/`](skill)（`SKILL.md` 及 `references/`）部署到各客户端技能目录（已修改过的旧文件会先备份为 `.bak`）。首次安装或变动 `PATH` 后，**请先彻底退出并重启客户端（如 DeepSeek Harness / 终端），再新开一个对话窗口**让命令与 Skill 同时生效：

| 客户端 | 部署目录 |
| :--- | :--- |
| Claude Code | `~/.claude/skills/pob2` |
| Codex / Antigravity / OpenCode / 通用 | `~/.agents/skills/pob2` |
| DeepSeek Harness (DSH) | `~/.dsh/skills/pob2` |

只装到当前工作区运行 `pob2 setup`，工作区和主目录同时安装运行 `pob2 setup --all`。

## 3. 常用命令

```bash
pob2 load <pobb.in / poe.ninja / WeGame 链接，或 @文件 / --clipboard>
pob2 diagnose
pob2 summary
pob2 craft plan --base "Gemini Bow" --ilvl 82 --want "T1 Physical Damage"
pob2 ground --verify             # 核验离线机制知识卡（未载入构筑且 needs_review=0 返回 exit 0）
pob2 ground --verify --strict    # 严格模式：存在未探查条目或冲突时返回 exit 1
pob2 lang zh-CN                  # 可选 zh-CN / zh-TW / en
pob2 --help
```

三服市集检索硬锁即时一口价（`securable`），登录凭证仅从环境变量 `POB2_POESESSID`（国际/台服）或 `POB2_CN_POESESSID`（国服）读取，绝不写入命令行参数或日志。

`pob2 summary` / `pob2 diagnose` 的 `versionStamp` 里，`pob2Version` 是引擎自身的版本号，`targetGamePatch` 是该引擎模拟的目标补丁（两者不是一回事）。构筑不在引擎模拟的目标补丁上时（例如 `1.0` 被动树遇上按 `0.5.5` 模拟的引擎），文本输出末尾会多出一行 `[待复核] <reviewReason>`，来源与 `--json` 的 `versionStamp` 完全相同；`0_5` 构筑的文本输出不受影响。

## 文档与开源协议

- 文档总览（架构、全命令速查、Trade2 指南、未建模机制隔离表）：[`docs/README.md`](docs/README.md)
- 开发者与贡献指南：[`AGENTS.md`](AGENTS.md)、[`docs/ts-contributor-guide.md`](docs/ts-contributor-guide.md)
- 更新日志：[`CHANGELOG.md`](CHANGELOG.md)
- 开源协议：**`GPL-3.0-only`**，全文见 [`LICENSE`](LICENSE)，上游致谢与第三方声明见 [`ATTRIBUTION.md`](ATTRIBUTION.md)。
