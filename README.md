# pob4agents (p4a / p4a2)

**简体中文** | [English](README_EN.md)

[![Bilibili](https://img.shields.io/badge/Bilibili-%E4%BD%BF%E7%94%A8%E6%95%99%E5%AD%A6-FB7299?style=flat-square&logo=bilibili&logoColor=white)](https://www.bilibili.com/video/BV1ijyyzLEHM/)
[![Discord](https://img.shields.io/badge/Discord-%E5%8A%A0%E5%85%A5%E7%A4%BE%E7%BE%A4-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/tejgNrhjn)
![QQ群](https://img.shields.io/badge/QQ%E7%BE%A4-1062048472-12B7F5?style=flat-square&logo=qq&logoColor=white)

> [!TIP]
> **有问题随时来反馈！群内直接@mambot 就能第一时间收到**
> QQ 群：`1062048472` ｜ [加入 Discord 社群](https://discord.gg/tejgNrhjn)
> 
`pob4agents` 是专为AI打造的 [**PathOfBuilding**](https://github.com/PathOfBuildingCommunity/PathOfBuilding) 工具

玩家只要通过与AI agents对话导入构筑，就能让agent真的帮你跑一遍PoB

碰上不懂的还会去[编年史](https://poedb.tw)和[wiki](https://www.poewiki.net)，而不是和往常一样空口瞎编

它会给你诸多优化建议，还能按构筑缺口去市集找对你最有提升的装备，可以让它直接提供购买链接！

再把各部位存下的搜索结果离线算一遍，挑出那件最合适的装备

甚至还能把pob不支持的红色词条加入计算！

---

## 该怎么安装？

直接告诉你的agent：

> 我要安装 Path-of-Agents/pob4agents ，请帮我装好所有依赖，我要流放1/流放2的版本（或者都要也行！）

以后出新版本不用重装，直接让 agent 帮你更新 pob4agents 和 Skill 就行

## 什么是agent？

最常见的客户端有Deepseek Harness (DSH)、Codex (ChatGPT)、Claude Code

如果你不知道这是什么，去b站搜搜教程吧

## 我该怎么用？

> **先看实战演示**：[B 站教学视频 — AI 帮我云了个全屏 BD（pob4agents 使用讲解）](https://www.bilibili.com/video/BV1ijyyzLEHM/)

安装完成之后，新开对话窗，优先发你的 `poe.ninja`、国际服/国服官网角色链接或 `pobb.in` 分享链接，它都能认

手里只有 PoB 导出码的话，先存成本地 `.txt`/`.xml` 文件再报路径，**别把几万字导出码原文直接贴聊天框**（Agent 容易原样抄写，白烧一大截 Token）

（国服看下面导入 Cookie 的方法。另外官网接口拿不到盗贼和万神殿，记得确认下）

支持简体中文、繁体中文和英文——玩国际服繁体或者习惯看英文词条的，直接跟 agent 说“帮我切繁体 / 切英文”就行

尽量选择聪明点的模型（推荐Neon/Opus/Sol），不过你只有大肥鱼也没关系

**比较好用的实践套路**（视频里演示的核心思路）：

- **别空手聊，给它参考锚点**：有别人成型的 PoB、攻略帖（比如 Reddit 机制讨论）或实战视频，直接一起丢给它；喂的材料越扎实，它出的方案越靠谱
- **多告诉它核心机制，让它反问你**：说清你的角色是什么 BD、有哪些特别容易搞错的机制，让它多问问你，实测会让准确性大幅提升！
- **繁琐活交给它，你来做把关**：批量涂纹身、筛冷门升华和天赋、找装备平替都让它改完导回 PoB，你导入看一眼把不对劲的装备或配置指出来，让它继续调就行
- **想抄 ninja 作业，自己复制链接发给它**：它不会自己去爬榜，你挑几个顺眼的 `poe.ninja` 角色链接贴进去让它对比分析，又快又准

它会自动挤掉bd水分，还原真实数据

但有时候也会做得太过火，请务必确认一下

对话不宜跑太长，差不多到四五轮就建议新开一个窗口

跑不出来也不用急，poe是个很复杂的游戏，请多多反馈给我们

我们会尽量多做支持，争取让agent能理解大部分的bd

## 我想让它帮我找装备更精准

那你需要导入一下 POESESSID，这样才能让它功能全开（国服玩家想直接导官网角色，或者国际服角色设了私密，也一样需要）

### 导入方法：

在官网或交易网页上打开 F12，点击“应用”标签页，找到 储存 → Cookie，点进去找到 `POESESSID`，把那串值复制出来

- **国际服 / 台服玩家**：复制完直接发给你的 agent，**顺口说一句是流放 1 还是流放 2**，让它帮你配进对应的本机环境变量就行（流放 1 为 `POESESSID`，流放 2 为 `POB2_POESESSID`）
- **国服玩家（`poe.game.qq.com`）**：同理复制完发给 agent，**顺口说一句是国服 + 流放 1 还是流放 2**，让它帮你配进对应的本机环境变量（流放 1 为 `POE_CN_SESSID`，流放 2 为 `POB2_CN_POESESSID`）

> [!CAUTION]
> 千万不要把 POESESSID 发给别人，也别在直播或截屏里露出来！这相当于你的账号凭证，请谨慎保管。

---

## 致谢与开源协议

- **上游与灵感**：[**ianderse/pob-mcp**](https://github.com/ianderse/pob-mcp)（GPL-3.0）、[**shalayiding/POEMCP**](https://github.com/shalayiding/POEMCP)、[**Hsiung-Shao/PobTools-zh**](https://github.com/Hsiung-Shao/PobTools-zh)（中文化词库与早期无头桥接）、[**PathOfBuildingCommunity/PathOfBuilding**](https://github.com/PathOfBuildingCommunity/PathOfBuilding)、[**SnosMe/awakened-poe-trade**](https://github.com/SnosMe/awakened-poe-trade)（MIT，精简离线地图词缀、Boss 掉落池、非装备通货/命运卡词典及市集词缀极性与中文模板补丁，详见 [poe1/cli/NOTICES.md](poe1/cli/NOTICES.md)）。
- 感谢左手风月的poe2brain提供的大量灵感！（https://github.com/lifan-builds/poe2brain）
- **社区贡献**：
  - [**@ChangMenQAQ**](https://github.com/ChangMenQAQ)（[PR #1](https://github.com/Path-of-Agents/pob4agents/pull/1)）：官方交易搜索、丰收同阶转抗与工艺台词缀方案。
  - [**@restartgr**](https://github.com/restartgr)（[PR #2](https://github.com/Path-of-Agents/pob4agents/pull/2)、[PR #4](https://github.com/Path-of-Agents/pob4agents/pull/4)、[PR #6](https://github.com/Path-of-Agents/pob4agents/pull/6)）：面板“去水”分析、`--keep` 条件保留、构筑恢复校验、错误退出码与中英文文档润色。
  - [**@Capoouo**](https://github.com/Capoouo)（[PR #3](https://github.com/Path-of-Agents/pob4agents/pull/3)、[PR #30](https://github.com/Path-of-Agents/pob4agents/pull/30)）：永恒珠宝种子搜索、候选筛选及繁体中文输入等审计修复。
  - [**@luyahan**](https://github.com/luyahan)（[PR #31](https://github.com/Path-of-Agents/pob4agents/pull/31)）：公共基础模块重构与去重。
- **参与贡献**：请先读 [CONTRIBUTING.md](CONTRIBUTING.md)；参与 PoE2 纯 TypeScript Monorepo（`poe2/`）开发请直接看 [poe2/docs/ts-contributor-guide.md](poe2/docs/ts-contributor-guide.md)。
- **开源协议**：**GNU General Public License v3.0（GPL-3.0）**，详见 [LICENSE](LICENSE)。

---

## 给 AI Agent 的安装与配置指引（必读，人类用户可跳过）

本仓库包含两套物理隔离、可并存的 CLI：**流放之路 1（`pob`）** 与 **流放之路 2（`pob2`，完整说明见 [`poe2/README.md`](poe2/README.md)）**。两者使用不同的安装脚本、引擎与 Skill——**`install.ps1` / `install.sh` 不会安装 `pob2`**。

先确认用户要装 PoE1、PoE2 还是两个都要（若用户没说清，先问一句再动手），然后把对应版本的 **以下 4 步全部完成**，不要只装完 CLI 就结束：

> [!CAUTION]
> **安装防暴走红线（触发即停，严禁自行硬磕）**
> - **禁逆向与拆包**：严禁逆向宿主客户端（如解包 Electron `app.asar`）翻找 Skill 目录，严禁拆解 `pob` / `pob2` 可执行文件或重写下载器；不确定客户端 Skill 路径时直接问用户。
> - **网络失败快速熔断**：中文 / 中国大陆环境装 PoE2（`pob2`）请直接优先走下方官方 GitCode 安装源（`POB2_SOURCE=gitcode`）；无代理直连 GitHub 失败或卡顿超过 2 次立即停手——装 PoE2 切 GitCode 源，若仍受阻或装 PoE1（`pob` 暂无 GitCode 源），询问用户配置 `POB_PROXY` / `POB_GITHUB_MIRROR`（PoE2 对应 `POB2_PROXY` / `POB2_GITHUB_MIRROR`），或让用户手动下载后走 `pob bootstrap --from-dir` / `pob2 bootstrap --from-dir`；严禁自写本地代理、分片续传或长轮询下载脚本。
> - **权限被拒逃生路径**：仅在写入 `%LOCALAPPDATA%\pob4agents`（PoE1）或 `%LOCALAPPDATA%\pob4agents2`（PoE2）报 `WinError 5` / `Errno 13` / `EACCES`（多为杀毒软件或客户端沙箱拦截目录写权限）时，直接将 `POB_RUNTIME_DIR`（PoE1）或 `POB2_RUNTIME_DIR`（PoE2）设为当前工作区可写目录后重试，严禁尝试提权或绕过 `pob bootstrap` / `pob2 bootstrap`。
> - **Windows 沙箱 TLS 拦截逃生路径**：若在受限 Windows 客户端沙箱（如 DeepSeek Harness）中执行 `irm` / `curl` 访问多个站点（含国内源）均报「接收时发生错误」（`The underlying connection was closed: An unexpected error occurred on a receive`）或 `SEC_E_NO_CREDENTIALS (0x8009030e)`，说明沙箱拦截了 Windows Schannel TLS 凭证，改设运行目录无效。切勿反复排查网络——直接申请完全访问权限完成安装与挂载 Skill，或请用户在系统普通 PowerShell 窗口执行一键安装命令后再回到客户端。

### 1. 安装 CLI（PoE1 与 PoE2 分开安装，均无需 Python / Node.js）

所有官方安装脚本都会自动校验发布的 Ed25519 签名与 SHA256。

#### 流放之路 1（命令 `pob`）

- **Windows x64**：
  ```powershell
  irm https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install.ps1 | iex
  ```
- **macOS / Linux**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install.sh | bash
  ```

#### 流放之路 2（命令 `pob2`，详见 [`poe2/README.md`](poe2/README.md)）

中文 / 中国大陆环境请跳过下方 GitHub 直连命令，**直接优先使用下一节的 GitCode 官方安装源**（`$env:POB2_SOURCE="gitcode"` 搭配 `pob2 bootstrap --source gitcode`）；切勿因为能打开 GitHub 网页或 `raw.githubusercontent.com` 就推断 GitHub Release 大体积归档下载也会快。

- **Windows x64**：
  ```powershell
  irm https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.ps1 | iex
  ```
- **macOS / Linux**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.sh | bash
  ```
- **PoE2 实测机制库**：[https://cookbook.moulei.win](https://cookbook.moulei.win)（免登录浏览已知 PoB2 算错/未模拟的 1.0 机制，支持网页投稿或在聊天中用 `pob2 cookbook draft` 生成预填确认链接）。

#### 国内直连与 GitCode 镜像（按版本区分，切勿混用）

> [!WARNING]
> 不要把 GitCode 仓库首页地址（`https://gitcode.com/exilemoulei/pob4agents`）填进 `POB_GITHUB_MIRROR` 或 `POB2_GITHUB_MIRROR`——这两个变量只接受 GitHub 反代前缀，填仓库主页会拼出无效 URL。

- **PoE2（`pob2`，中文 / 中国大陆环境直接优先走官方 GitCode 安装源）**：直接运行下面命令安装 CLI，随后执行 `pob2 bootstrap --source gitcode` 初始化引擎（同样强校验 Ed25519 签名与 SHA256）：
  - **Windows x64**：
    ```powershell
    $env:POB2_SOURCE="gitcode"; irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex
    ```
  - **macOS / Linux**：
    ```bash
    curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | POB2_SOURCE=gitcode bash
    ```
  - **零 GitHub 引擎初始化与更新（`poe2-v0.1.3+` 正式生效）**：自 `poe2-v0.1.3` 起，每次 `poe2-v*` 发版都会将瘦身无头引擎 `pob2-engine.zip`（约 5.0 MB）与 PobTools-zh 桥接汉化包 `pob2-zh-pack.zip`（约 4.3 MB）写入 `SHA256SUMS.txt`、经 Ed25519 `.sig` 强校验并同步到 GitCode Release。国内环境可直接运行 `pob2 bootstrap --source gitcode`（或 `POB2_SOURCE=gitcode pob2 bootstrap`）、`pob2 update --source gitcode`、`pob2 update --check --source gitcode`，全程不请求 GitHub；需要固定版本时可加 `POB2_RELEASE_TAG=poe2-vX.Y.Z`。
  - **版本边界**：现网 `poe2-v0.1.2` 尚未包含上述两个归档；在 `0.1.2` 上初始化引擎若直连 GitHub 失败，仍需配合 `--proxy` / `POB2_PROXY`、`--mirror` / `POB2_GITHUB_MIRROR` 或 `--from-dir`。
- **PoE1（`pob`，暂未接入 GitCode 安装源）**：**不存在 `POB_SOURCE=gitcode`，切勿编造或尝试**。直连 GitHub 失败时，先询问用户本地代理地址并设置 `POB_PROXY`（如 `http://127.0.0.1:<端口>`）或 `POB_GITHUB_MIRROR` 后重试；引擎初始化失败走 `pob bootstrap --from-dir "<本地路径>"`。

后续升级：PoE1 运行 `pob self-update` + `pob setup --global`；PoE2 首次安装建议运行 `pob2 setup --global`，后续通过 `install-poe2` 脚本、Scoop 更新（`scoop update pob2`）、`pob2 update`（`poe2-v0.1.3+` 国内直连可加 `--source gitcode`；仅查 CLI 是否有新版用 `pob2 update --check --cli`）或人类模式启动期漂移检测均会自动刷新本机已安装的全局 Skill 副本。

### 2. 初始化本地 PoB 引擎与语言

按所装版本分别执行：

- **PoE1（`pob`）**：
  ```powershell
  pob bootstrap
  pob status
  ```
  - 需代理时加 `--proxy http://127.0.0.1:<端口>`；只要英文引擎、不装中文词典时加 `--no-zh`；若本机已有 `PobTools` 目录，可用 `pob bootstrap --from-dir "<本地路径>"` 离线导入。
  - Windows 采用精简原生 LuaJIT 托管引擎（无需 `pob-zh.exe` 或数百 MB 永恒珠宝 LUT 压缩包），macOS / Linux 独立版会自动使用内置或经 Ed25519 校验下载的预编译 LuaJIT 运行时，无需手动编译。
  - 默认显示语言为简体中文（`zh-CN`）。请按用户语言顺手切换：繁体用户运行 `pob lang zh-TW`，英文用户运行 `pob lang en`（支持简繁英离线秒切，也可用 `POB_LANG` 覆盖；引擎未带的语言会被拒绝）。
- **PoE2（`pob2`）**：
  ```powershell
  pob2 bootstrap          # 中文 / 中国大陆环境优先跑：pob2 bootstrap --source gitcode
  pob2 status
  ```
  - `pob2 bootstrap` 自动下载精简版 PoB2 计算引擎。中文 / 中国大陆环境在 `poe2-v0.1.3+` 上请直接优先运行 `pob2 bootstrap --source gitcode`（或 `POB2_SOURCE=gitcode pob2 bootstrap`）从 GitCode 拉取双归档；现网 `0.1.2` 或其他弱网环境配合 `--proxy http://127.0.0.1:<端口>`、`POB2_PROXY`、`--mirror <url>` / `POB2_GITHUB_MIRROR` 或 `--from-dir "<本地目录>"` 离线导入。
  - 使用 `--mirror` 时默认自动探测 `raw.githubusercontent.com` 直连分流（直连通时不把大量 `raw` 请求打给公益镜像，防止 429），中断后 `.staging` 会按 SHA-1 自动断点续传；详见下方排障环境变量。
  - 默认显示语言为简体中文（`zh-CN`），按需切换运行 `pob2 lang zh-TW` 或 `pob2 lang en`。
- 确认 `pob status` / `pob2 status` 返回版本与引擎就绪状态后再进入下一步。

### 3. 挂载 Skill（必做，不可跳过）

Skill 分别随 `pob` / `pob2` 一起发布，版本始终与对应 CLI 一致。按所装版本运行：

```powershell
pob setup --global    # 流放之路 1
pob2 setup --global   # 流放之路 2
```

它把对应 Skill（`SKILL.md` 及 `references/`）写入用户主目录下的技能目录（被改过的文件先备份：`pob` 备份为 `*.bak`，`pob2` 备份到其运行目录的 `backups/skills/`）：

| 客户端 | PoE1（`pob`）目录 | PoE2（`pob2`）目录 |
| :--- | :--- | :--- |
| Claude Code | `~/.claude/skills/pob` | `~/.claude/skills/pob2` |
| Codex / Antigravity / OpenCode / 通用 | `~/.agents/skills/pob` | `~/.agents/skills/pob2` |
| DeepSeek Harness (DSH) | `~/.dsh/skills/pob` | `~/.dsh/skills/pob2` |

只装到当前工作区运行 `pob setup` / `pob2 setup`，两处都装运行 `pob setup --all` / `pob2 setup --all`。后续所有《流放之路》1 / 2 构筑对话，必须先读取并遵守对应版本的 `SKILL.md`。

### 4. 收尾验收与用户 Cookie 安全规则

- **首次安装完成**：确认 `pob status` / `pob2 status` 正常、`pob setup` / `pob2 setup` 已完成后，**务必提醒用户先彻底退出并重启客户端（如 DeepSeek Harness / 终端，让新写入的用户级 `PATH` 生效），再新开一个对话窗口**让新装的 Skill 生效（DSH 等常驻进程不彻底重启不会刷新用户级 `PATH`，仅新开对话页仍可能找不到命令）。随后将以下作者首次安装提示**直接以正文完整原样转达给用户**（保留全部提示、链接与末尾的新开对话提醒，不要套代码块、不要删减改写，也不要额外重复总结）：
  > 本插件由b站@流放降临-某雷 维护，永久免费开源，喜欢的话来点个star或者关注吧！
  > 项目地址：https://github.com/Path-of-Agents/pob4agents
  > 这个插件能让你一句话：分析流放之路的角色链接/生成所有装备购买链接/估算角色造价，甚至还能支持pob红色无法计算的词条！
  > 它会强制要求AI用PoB里可以验证的真实数据说话，让它不能胡编乱造
  > 插件目前还不太完善，记得两件事：聊多了就开个新窗口，最好不要超过6轮对话，以及多给它一些补充信息，比如你玩的是什么bd/抄的谁的作业/有什么特殊机制，会很有帮助！
  > 还有更多强大功能等待你解锁，可以多问问它！
  > **安装完别在当前窗口直接聊 BD，请开启新对话进行使用！**
- **升级完成**：
  - **PoE1（`pob`）**：当用户要求更新 `pob4agents` 时，升级前先记录旧版本号（`pob --version`），再运行 `pob self-update`（或安装脚本）和 `pob setup --global`；随后将本次升级区间对应的更新说明（来自 `pob self-update` 输出、`pob changelog --since <旧版本号>`，或当旧版本早于 `pob changelog` 时直接读取 [`poe1/CHANGELOG.md`](poe1/CHANGELOG.md)）**直接以正文完整原样转达给用户**（保留全部条目、吐槽与末尾署名/star 提示，不要套代码块、不要删减改写，也不要额外重复总结）。
  - **PoE2（`pob2`）**：首次安装建议运行 `pob2 setup --global`；后续通过 `install-poe2` 脚本、Scoop 更新、`pob2 update`（`poe2-v0.1.3+` 国内直连可用 `pob2 update --source gitcode`）或人类模式启动期漂移检测均会自动刷新本机已安装的全局 Skill 副本，更新日志见 `pob2 changelog` 或 [`poe2/CHANGELOG.md`](poe2/CHANGELOG.md)。
  - 升级完成后，提醒用户新开一个对话窗口让新 Skill 生效（如变动了安装路径，先彻底退出并重启客户端再新开窗口）。
- **收到用户发来的 Cookie 时（PoE1 与 PoE2 环境变量名不同，严禁混写）**：

  | 版本 | 国际服 / 台服 | 国服（`poe.game.qq.com`） | 核验命令 |
  | :--- | :--- | :--- | :--- |
  | **PoE1（`pob`）** | `POESESSID`（国际服） | `POE_CN_SESSID`（或完整 `POE_CN_COOKIE`） | `pob status` |
  | **PoE2（`pob2`）** | `POB2_POESESSID`（国际 / 台服） | `POB2_CN_POESESSID` | `pob2 status` |

  - 写入本机用户级环境变量（Windows PowerShell：`[Environment]::SetEnvironmentVariable("<变量名>", "<值>", "User")`；macOS/Linux 写入 shell 配置文件），写完后同样提醒用户彻底退出并重启客户端让新环境变量生效。
  - **严禁**写入命令行参数、仓库文件或日志；**严禁**执行 `Get-ChildItem Env:` / `printenv` 等命令读取或打印环境变量；回复中不要复读明文。确认凭证是否生效只查 `pob status` / `pob2 status`。

<details>
<summary>备用安装方式（Scoop / PyPI / Releases 便携包）与文档索引（主流程卡住时展开）</summary>

### 备用安装方式

- **Windows Scoop**：
  ```powershell
  scoop bucket add pob https://github.com/Path-of-Agents/pob4agents
  scoop install pob    # 流放之路 1
  scoop install pob2   # 流放之路 2
  ```
- **PyPI 安装（仅限 PoE1，Python 3.11+；PoE2 为独立单文件且已停用 PyPI）**：
  ```powershell
  uv tool install pob4agents
  # 或 pip install pob4agents
  ```
- **GitHub Releases 便携包**：前往 [Releases](https://github.com/Path-of-Agents/pob4agents/releases) 下载对应平台压缩包（PoE1 为 `v*` 标签，PoE2 为 `poe2-v*` 标签，均附 `SHA256SUMS.txt` 与 Ed25519 签名 `SHA256SUMS.txt.sig`），解压后将含 `pob` / `pob2` 的目录加入 `PATH`。
- **macOS / Linux PoE1 源码编译兜底**：若预编译运行时不适配当前系统，可用 [`poe1/cli/packaging/build_posix_runtime.sh`](poe1/cli/packaging/build_posix_runtime.sh) 编译。

### 常用排障环境变量与仓库文档

- **PoE1（`pob`）常用环境变量**：`POB_LANG`（显示语言：`zh-CN` / `zh-TW` / `en`）、`POB_PROXY`（网络代理）、`POB_GITHUB_MIRROR`（GitHub 反代镜像前缀，替换文件时仍校验哈希/签名）、`POB_RUNTIME_DIR`（自定义引擎与运行数据目录；默认目录被杀软或沙箱拦截时改指工作区可写目录）、`POB_OFFLINE=1`（跳过更新检查）、`POESESSID`（国际服交易/私密资料）、`POE_CN_SESSID`（或 `POE_CN_COOKIE`，国服官网角色）。
- **PoE2（`pob2`）常用环境变量**：`POB2_SOURCE`（安装与引擎源：`github` / `gitcode`；`poe2-v0.1.3+` 起 `bootstrap`、`update`、`update --check` 均支持从 GitCode 拉取经 Ed25519 校验的 `pob2-engine.zip` + `pob2-zh-pack.zip`）、`POB2_RELEASE_TAG`（可选，指定发版 tag 如 `poe2-vX.Y.Z`）、`POB2_LANG`（显示语言：`zh-CN` / `zh-TW` / `en`）、`POB2_PROXY`（网络代理）、`POB2_GITHUB_MIRROR`（GitHub 反代镜像前缀；配合 `--mirror` 时默认自动探测 `raw.githubusercontent.com` 直连分流防 429）、`POB2_RAW_DIRECT=0`（关闭上述 `raw` 直连探测）、`POB2_DOWNLOAD_CONCURRENCY`（下载并发 `1..16`，默认 `12`；遇 429 自动按 `Retry-After` / 指数退避降档，`.staging` 按 SHA-1 断点续传，大包 25 秒空闲读超时）、`POB2_RUNTIME_DIR`（自定义引擎与运行数据目录；默认目录被杀软或沙箱拦截时改指工作区可写目录）、`POB2_OFFLINE=1`（跳过更新检查）、`POB2_POESESSID`（国际/台服市集）、`POB2_CN_POESESSID`（国服市集）。
- **PoE2 离线知识卡核验**：`pob2 ground --verify` 在未载入构筑且无冲突（`needs_review=0`）时返回 `exit 0`；需要拦截未探查条目或冲突时加 `--strict`（有未探查项或冲突时返回 `exit 1`）。
- 文档总目录：[`poe1/docs/README.md`](poe1/docs/README.md)
- 全部子命令与参数：[`poe1/docs/guides/commands.md`](poe1/docs/guides/commands.md)
- 交易搜索与工艺台细则：[`poe1/docs/guides/trade.md`](poe1/docs/guides/trade.md)
- PoE2（`pob2`）说明与文档：[`poe2/README.md`](poe2/README.md)、[`poe2/docs/README.md`](poe2/docs/README.md)（架构、全部子命令、Trade2 市集指南）
- 架构与贡献指南：[`CONTRIBUTING.md`](CONTRIBUTING.md)、[`AGENTS.md`](AGENTS.md)、[`poe2/docs/ts-contributor-guide.md`](poe2/docs/ts-contributor-guide.md)

</details>

---

## 社区贡献者与鸣谢

感谢每一位提交 PR、排查实机机制与打磨工程稳定性的社区伙伴（点击 GitHub ID 可直达主页）：

### 核心协作者

- [**@PythonShe**](https://github.com/PythonShe)：PoE2 纯 TypeScript 架构瘦身与拆包、`sea-e2e` 黑盒回归门禁、发版校验与稳定性重构。

### 社区贡献者（按时间倒序）

- [**@liuzhanhao-923**](https://github.com/liuzhanhao-923)：蓝焰护腕与元素解放异常回放实验模块及实机录像验证、元素解放基伤先于转换/获得额外结算修复、辅助与武器端命中对比及按冰冻触发的元素解放与双触发 DPS 估算。
- [**@L61**](https://github.com/L61)：在联系 Daemon 前即拒绝不支持的 `spirit --apply`。
- [**@lifan-builds**](https://github.com/lifan-builds)：修复 Trade2 结构化词缀实测数值读取与本地重排打分、保留 Trade2 物品文本插槽与嵌符文标头，以及多权重游客 Trade2 查询逐组 min/max 边界校验。
- [**@crazydb911**](https://github.com/crazydb911)：修复 `item inspect` 对 PoB2 `Crafted: true` 标头、`{prefix}`/`{suffix}` 标签与未掷骰范围词缀的解析，新增 `instill lookup` / `ground` 本机 `zh-rTW` 繁体中文运行时索引与可选多语言离线 Ground 参考包。
- [**@MYTH-D817**](https://github.com/MYTH-D817)：实验性裂地猛击（Earthshatter）期望 DPS 估算。
- [**@sdwjh**](https://github.com/sdwjh)：`--max-output-bytes` 输出上限、国服市集 `sort` 修复与 Skill 反臆测护栏。
- [**@wow121**](https://github.com/wow121)：GGG 限流响应头合并修复。
- [**@gio-XD**](https://github.com/gio-XD)：显式引擎引用与旧版 Ward 标记修复。
- [**@ChangMenQAQ**](https://github.com/ChangMenQAQ)：做装 v2 加固、知识核验与全量审计修复。
- [**@restartgr**](https://github.com/restartgr)：`pob2 trade link/recommend`、`tree prune` 生存保护与开荒流程。
- [**@Andychencn**](https://github.com/Andychencn)：Hypergraph SSP v2 做装引擎与 `plan-v2`/`next-v2`。
- [**@looperhuang**](https://github.com/looperhuang)：`pob weights` 实证权重探针与离线预算规划。
- [**@luyahan**](https://github.com/luyahan)：L0 公共底座去重重构。
- [**@Capoouo**](https://github.com/Capoouo)：繁中输入、更新哈希与离线守护进程修复。
