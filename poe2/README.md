# pob4agents2（p4a2，`pob2`，流放之路 2：降临 1.0）

**简体中文** | [English](README_EN.md)

专为 AI Agent 打造的无头 Path of Building 2，当前 1.0 现网基线已全面对齐《流放之路 2：降临》**1.0《瓦尔克拉斯征服者》（*Conquerors of Wraeclast*）正式版**，内置 PoB2 正式版 **`v0.28.1`**（`60e8e7c4`，原生 `TreeData/1_0`）与 **`PobTools-zh v1.8.17 / data-30`** 汉化桥接。

你不用自己敲任何命令，也不用折腾 Python 或 Node.js。只要在 AI 对话窗里贴一个角色或构筑链接，它就会用本地 PoB2 引擎把真实伤害、防御、精魂和装备词缀算透，再帮你挑出提升最稳的天赋路线、做装方案与市集一口价装备。

`pob2` 以纯 TypeScript 构建，面向 5 大平台（Windows x64、macOS arm64/x64、Linux x64/arm64）打包为独立单文件可执行程序（Node SEA），**用户机器无需安装 Python 或 Node.js**（旧版 Python 包与 PyPI `pob4agents2` 已停止维护，终端发行包绝不混装双运行时）。

流放之路 1 请用 `pob`，见[仓库首页](../README.md)。

---

## 快速上手（3 步开聊）

1. **让 AI 一键装好**（国内环境不用折腾代理，直接走官方 GitCode 源几十秒就能装完）：
   > 我要安装 Path-of-Agents/pob4agents 的流放之路 2 版本（`pob2`），国内环境请直接走官方 GitCode 源，帮我把引擎和 Skill 都装好。
2. **彻底退出并重启你的 AI 客户端**，再新开一个对话窗，让命令与 Skill 同时生效。
3. **把角色链接发给它**：
   - **国服玩家**：直接在 WeGame 里生成角色分享链接贴进对话框，**免登录、免抓 Cookie**（已完整适配 1.0 隐藏任务被动哈希）。
   - **国际服 / 台服玩家**：贴 `poe.ninja`、`pobb.in` 或 `poe2db.tw` 链接即可；手里只有 PoB2 导出码时存成 `.txt` / `.xml` 文件再发路径，避免整段长码塞满对话。

---

## 核心能力（1.0 正式版对齐）

| 常见痛点 | `pob2` 在背后替你算什么 |
| :--- | :--- |
| **1.0 新职业与完整六章开荒** | 覆盖全部 **10 职业 / 27 升华**（含新增的**决斗者**：骑士 *The Knight* / 武器大师 *The Master at Arms*，支持第 3 武器套；**暗影**：刺客 *The Assassin* / 潜行者 *The Infiltrator*）与完整六章战役，支持塔盾 / 纹章盾 / 圆盾（圆盾赋予招架）三分类盾牌与新基底。 |
| **天赋规划与构筑分享** | `pob2 tree plan` 一站式完成 1.0 天赋剪枝、全局核心点/最小轮盘 ROI 与 63 珠宝槽（半径 `-30%`）体检；支持 3 武器套分配与清理（`pob2 tree weapon-set clear`），并可一键导出 `poe2db.tw` 分享链接（`pob2 export --share poe2db`）。 |
| **构筑脱水审计与未模拟红字** | 全部 65 张离线机制事实卡（`pob2 ground --verify`）已核销至 `1.0.0`：同步中毒 4 秒、点燃 5 秒、Exposure `-30%`、元素结界 5,000 上限、`CalcTriggers.lua` 元宝石触发率建模，并诚实标出 PoB2 尚未模拟的红字机制（如拥抱黑夜 / 夜卫、雨淞、维金化形）。 |
| **做装概率与买/做决策** | `pob2 craft plan-v2` / `next-v2` 结合 1.0 做装规则（50% 物品品质硬上限、破裂 `Essence of the Breach`、破溃宝珠 `>=4` 可分裂且渎灵不可分裂、法杖/长杖/聚能器 `+法术` 与权杖 `+召唤` 宝石等级均已迁为前缀、法杖/长杖/聚能器 `more` 伤害前缀）给出成本、概率与止损点，并对照三服即时一口价市集。 |
| **抗性、精魂、6 栏咒符与异界** | 抗性按“补满留余量”求解（绝不三抗配平）；精魂背包同步 9 种重做 *Rite of the Passage* 灵体与最多 6 栏咒符上限；异界覆盖 75 点重做核心异界树、巅峰 3 点、石板策略、50 字符内引路石正则与丝克玛圣物拼盘。 |

---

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
> - macOS / Linux：`curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | POB2_SOURCE=gitcode bash`，装完执行 `pob2 bootstrap --source gitcode`
>
> **不要以「能打开 GitHub 网页或 raw 链接」去推断 GitHub Release 大包的下载速度**：小清单文件可能秒过，但几十 MB 的 Release 压缩包容易卡死超时，切到 GitCode 源通常数十秒内即可完成。
>
> 每次 `poe2-v*` 发版均会将两个瘦身归档同步到 GitCode Release——`pob2-engine.zip`（无头 PoB2 `v0.28.1` 引擎）与 `pob2-zh-pack.zip`（`PobTools-zh v1.8.17 / data-30` 桥接与汉化）——引擎初始化与更新全程不请求 GitHub。
>
> 若使用本地代理或 GitHub 反代前缀，运行前设置 `POB2_PROXY`（如 `http://127.0.0.1:7890`）或 `POB2_GITHUB_MIRROR`（切勿填入 GitCode 仓库首页地址）。

**Windows 客户端受限沙箱（如 DSH）排障**：若执行 `irm`/`curl` 连国内源也报「接收时发生错误」或 `SEC_E_NO_CREDENTIALS (0x8009030e)`，系沙箱拦截了系统 Schannel TLS 凭据，修改 `POB2_RUNTIME_DIR` 无效；直接切换为完整权限，或在系统普通 PowerShell 中完成一键安装后再回到客户端继续使用。

**macOS 浏览器手动下载压缩包排障**：主推上方 `install-poe2.sh` 一键脚本（`curl` 下载不带隔离属性，不会触发 Gatekeeper 拦截）。若通过浏览器手动下载并解压 `pob4agents2-<version>-macos-arm64.tar.gz`（或 `x64`）遇到「无法验证开发者 / 已损坏」提示，请对整个解压目录递归清除隔离属性（压缩包根目录平铺了 `pob2` 与内置 `runtime/bin/{luajit,lua-utf8.so}`，务必用 `-dr` 作用在整个目录而非单个二进制）：

```bash
xattr -dr com.apple.quarantine <解压目录>
# 例：xattr -dr com.apple.quarantine ~/Downloads/pob4agents2-<version>-macos-arm64
```

---

## 2. 初始化引擎并挂载 Agent Skill

安装完成后依次执行这 3 条命令：

```bash
pob2 bootstrap          # 国内环境优先：pob2 bootstrap --source gitcode
pob2 setup --global
pob2 status
```

国内零 GitHub 直连命令：

```bash
pob2 bootstrap --source gitcode       # 等价于 POB2_SOURCE=gitcode pob2 bootstrap
pob2 update --source gitcode          # 从 GitCode 拉取双归档更新引擎与汉化包
pob2 update --check --source gitcode  # 仅检查更新
```

需要指定发版标签时，可设置 `POB2_RELEASE_TAG=poe2-vX.Y.Z`；需要针对特定上游分支或提交测试引擎时，可在 `pob2 stop` 后通过 `pob2 bootstrap --source github --engine-ref <ref>` 切换（重新运行不带 `--engine-ref` 的 `pob2 update` 即可切回默认稳定基线）。

- **引擎与更新**：`pob2 bootstrap` 自动下载精简版 PoB2 `v0.28.1` 计算引擎与 `PobTools-zh v1.8.17 / data-30` 汉化桥接（支持 `--source gitcode`、`--proxy`、`--mirror <url>` 或 `--from-dir "<本地目录>"` 离线导入；`--target-dir <dir>` 可指定安装目录）；如默认数据目录被杀软或沙箱拦截，将 `POB2_RUNTIME_DIR` 指向当前工作区可写目录即可。**离线 seed 必须两包合并**：把 `pob2-engine.zip` 与 `pob2-zh-pack.zip` 解压到**同一个目录**，该目录要同时含 `PoE2/` 与 `Data/bridge`（缺少任一项都会以 `Offline PoE2 seed directory is invalid or incomplete` 中止），再运行 `pob2 bootstrap --from-dir <该目录>`。POSIX（Linux / macOS）离线 seed 还需 `bin/luajit`，使用 SEA 安装时会自动复用二进制旁的 `runtime/bin/luajit`。`pob2 update` 增量更新引擎与汉化包；仅确认 CLI 自身是否有新版可跑 `pob2 update --check --cli`（读 `bucket/pob2.json`，不碰引擎、不启动守护进程）。
- **弱网与公益镜像调优**：
  - `pob2 bootstrap --mirror <mirror_url>`（或 `POB2_GITHUB_MIRROR`）默认会自动探测 `raw.githubusercontent.com` 能否直连——直连通时引擎原始文件直接走 `raw`，避免把高并发小文件打给公益镜像触发 HTTP 429；如需强制关闭直连探测，设置 `POB2_RAW_DIRECT=0`。
  - `POB2_DOWNLOAD_CONCURRENCY=<1..16>` 控制下载并发（默认 `12`）。遇 HTTP 429 时会自动解析 `Retry-After` / 指数退避并降档；中断重跑时 `.staging` 会按 SHA-1 自动断点续传，大包采用 25 秒空闲读超时。
- **挂载 Skill**：`pob2 setup --global` 直接把内置的 [`skill/`](skill)（`SKILL.md` 及 `references/`）部署到各客户端技能目录（被手动改过的旧文件会先备份到运行目录的 `backups/skills/` 下，不留在技能目录里）。首次安装或变动 `PATH` 后，**请先彻底退出并重启客户端（如 DeepSeek Harness / 终端），再新开一个对话窗口**让命令与 Skill 同时生效：

| 客户端 | 部署目录 |
| :--- | :--- |
| Claude Code | `~/.claude/skills/pob2` |
| Codex / Antigravity / OpenCode / 通用 | `~/.agents/skills/pob2` |
| DeepSeek Harness (DSH) | `~/.dsh/skills/pob2` |

首次安装建议直接运行 `pob2 setup --global`（仅装当前工作区用 `pob2 setup`，两处同时安装用 `pob2 setup --all`）。后续通过 `install-poe2.ps1` / `install-poe2.sh`、Scoop 更新（`scoop update pob2`）、`pob2 update` 或 `pob2 setup --refresh-existing` 可刷新本机已安装的全局 Skill 副本（覆盖 `~/.agents`、`~/.claude`、`~/.dsh`、`~/.pi/agent`、`~/.codex`、`~/.gemini/antigravity`，自动跳过软链与源码仓，不会替未安装的客户端新建目录）；只读与常规 CLI 命令启动时不会隐式写入或覆盖全局 Skill 目录。

---

## 3. 常用命令

```bash
pob2 load <pobb.in / poe.ninja / poe2db.tw / WeGame 链接，或 @文件 / --clipboard>
pob2 diagnose
pob2 summary
pob2 items --squire              # 查看骑士升华侍从（Summon Squire）独立 6 槽装备与风险提示
pob2 tree plan                   # 1.0 一站式天赋规划（剪枝 / 轮盘 ROI / 63 珠宝槽体检）
pob2 export --share poe2db       # 导出 poe2db.tw 分享链接（可选 --drop-weapon-set 1|2|3）
pob2 craft plan-v2 --base "Gemini Bow" --ilvl 82 --want "T1 Physical Damage"
pob2 ground --verify             # 核验 65 张 1.0 离线机制知识卡（needs_review=0 返回 exit 0）
pob2 ground --verify --strict    # 严格模式：存在未探查条目或冲突时返回 exit 1
pob2 lang zh-CN                  # 可选 zh-CN / zh-TW / en
pob2 --help
```

三服市集检索硬锁即时一口价（`securable`），登录凭证仅从环境变量 `POB2_POESESSID`（国际/台服）或 `POB2_CN_POESESSID`（国服）读取，绝不写入命令行参数或日志。

`pob2 summary` / `pob2 diagnose` 的 `versionStamp` 中，`pob2Version` 是引擎自身版本号（如 `0.28.1`），`targetGamePatch` 是该引擎模拟的目标游戏补丁（如 `1.0`）。当载入的构筑树版本与当前引擎目标补丁不一致时，文本输出末尾会附加一行 `[待复核] <reviewReason>`，与 `--json` 的 `versionStamp` 保持同一来源。

---

## 4. 实测机制库（PoE2 Mechanics Cookbook）

PoB2 无法及时覆盖所有 1.0 实装细节，我们将游戏内实测确认过的 PoB2 算错或未模拟机制整理成了公开机制库：**[https://cookbook.moulei.win](https://cookbook.moulei.win)**。

- **免登录浏览**：直接打开网页就能查阅已知的 1.0 机制差异、复现方式与核验版本；`pob2` 本体也内置了对应的离线快照（`pob2 ground` / `pob2 diagnose` 纯离线读取，不联网）。
- **两种投稿方式**：如果你在游戏里实测出了新的 PoB2 算错或未模拟机制，既可以直接在网页提交，也可以在聊天里把实测经过告诉 Agent，让它运行 `pob2 cookbook draft` 做本地校验并生成预填确认链接，打开核对无误后一键提交即可。

---

## 文档与开源协议

- 文档总览（架构、全命令速查、Trade2 指南、未建模机制隔离表）：[`docs/README.md`](docs/README.md)
- 开发者与贡献指南：[`AGENTS.md`](AGENTS.md)、[`docs/ts-contributor-guide.md`](docs/ts-contributor-guide.md)
- 更新日志：[`CHANGELOG.md`](CHANGELOG.md)
- 开源协议：**`GPL-3.0-only`**，全文见 [`LICENSE`](LICENSE)，上游致谢与第三方声明见 [`ATTRIBUTION.md`](ATTRIBUTION.md)。
