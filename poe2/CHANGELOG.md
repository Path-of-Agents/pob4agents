# Changelog (`pob4agents2` / `pob2`)

## v0.1.5

### 中文

- 修复精简引擎缺天赋树数据导致 `pob2 load` 崩溃：`Classes/PassiveTree.lua` 在缺少 `TreeData/<ver>/tree.lua` 且 `main.allowTreeDownload == nil` 时 `page` 为 nil，载入任何含旧 `<Spec>`（缺省 `treeVersion` 取 `0_1`）的构筑即报 `attempt to index local 'page' (a nil value)`。精简引擎清单与上游打包脚本现保留全部 `TreeData/<ver>/(tree|sprites|assets).lua`（继续剔除贴图与 `tree.json`），清单键改用 null-prototype 记录并拦截前导斜杠与 UNC 路径。
- 已有安装自动自愈：`pob2 update` 发现本地精简文件缺失或 `manifest.xml` 缺失/损坏时绕过 `pobManifestEtag` 的 304 缓存重新下载落盘（兼容 flat 与 nested 引擎布局），并补齐 `</PoBVersion>` 闭合标签校验与 TreeData 文件 SHA-1 校验。
- 运行时兜底与可见告警：`poe2_shields.lua` 在 `main:LoadTree` 拦截缺失树版本并回退到最新可用树（文件补齐后清理过时回退缓存），诊断随 `load_build_file` / `tree_data` / `set_active_spec` 返回，默认 `pob2 load` Markdown 会透出 `[engine]` 提示并引导执行 `pob2 update`。
- 稳定化：`updater` 中触发 CodeQL ReDoS 告警的两处多项式正则改为 O(n) 解析；新增精简清单与 ETag 自愈、`parseSlimManifest` 与 `parsePobManifest` 一致性、残缺 slim 真引擎回退等回归测试。

### English

- Fixed the `pob2 load` crash on slim engines whose passive tree data was stripped: `Classes/PassiveTree.lua` left `page` nil when `TreeData/<ver>/tree.lua` was missing and `main.allowTreeDownload == nil`, so loading any build that carries an older `<Spec>` (missing `treeVersion` defaults to `0_1`) failed with `attempt to index local 'page' (a nil value)`. Both the slim engine manifest and the upstream packing script now keep every `TreeData/<ver>/(tree|sprites|assets).lua` (textures and `tree.json` are still stripped), use null-prototype records for manifest lookups, and reject leading-slash and UNC paths.
- Existing installs self-heal on `pob2 update`: when local slim files are missing or `manifest.xml` is missing or corrupt, the cached `pobManifestEtag` 304 is bypassed and the files are downloaded and written again (works for both nested and flat engine layouts), with `</PoBVersion>` closure and TreeData SHA-1 checks.
- Runtime fallback with a visible warning: `poe2_shields.lua` intercepts missing tree versions in `main:LoadTree`, falls back to the newest available tree (clearing the stale fallback cache once files appear), attaches diagnostics to `load_build_file` / `tree_data` / `set_active_spec`, and default `pob2 load` Markdown now prints an `[engine]` hint pointing at `pob2 update`.
- Hardening: the two polynomial regular expressions that tripped the CodeQL ReDoS alert in `updater` were replaced with an O(n) parser; added regression tests for the slim manifest and ETag self-heal, `parseSlimManifest`/`parsePobManifest` parity, and the partial-slim real-engine fallback.

## v0.1.4

### 中文

- 修复 GitCode 冷缓存自投毒：`raw.gitcode.com` 一律不再发 `HEAD`（改 `GET` / 1 字节 `Range` 预检），「HTTP 200 但 0 字节」按瞬态网络错误做三次有界退避重试，冷节点首跑 `pob2 bootstrap --source gitcode` 不再报 `not valid JSON`；空目录 `pob2 update --check --source gitcode` 直接返回 `bootstrap_missing` 不再触发整包下载，`--cli --source gitcode` 的 `releasesUrl` 改指国内 GitCode Releases。
- 引擎真值纠偏与降误报：精魂明细去重、双武器组共用/重复精魂不再虚报超支；`Reverie` 常驻生命药水时豁免 `Herbalism` 并给联动提示；非萨满构筑无 `Fox Idol` 时 `Bonded:` 彻底静默，常规防御护符红字默认静默；`skill/SKILL.md` 增加「不按 PoE1 机制脑补」红线。
- 只读与更新链加固：`deep_audit_probe.lua` 防御空 `mod_db`，`tree_topology_kernel.lua` 跨版本只读并如实暴露半径还原失败，`cow_derived_cache` 拆分与 `direct_calc` 护盾；`pob2 items` 默认保留副手 `valid`，修好 Giant's Blood 双持双手武器副手提示；`pob2 regex waystone --target` 校验相邻参数；`updater` 收敛 GitCode 双归档状态与流式下载上限（防 OOM），并发限流中继与源提示加固，镜像脚本改为先下后删。
- 中文用户默认全中文输出：`zh-CN` / `zh-TW` 下 Markdown 优先渲染已有的 `*Zh` 中文名（`inspect_slim`、`tree_topology`、`items`、`skills`、红字来源等），缺省安全回退英文；`skill/SKILL.md` 要求纯中文汇报。
- CI 提速：收紧 `release-poe2.yml` 的 PR 触发路径，常规 PR 走拆分后的 `ci-ts` 快速门禁，不再跑 SEA/macOS 矩阵。

### English

- Fixed the GitCode cold-cache self-poisoning: `raw.gitcode.com` never gets a `HEAD` request any more (plain `GET` or 1-byte `Range` probe instead), and "HTTP 200 with 0 bytes" is retried as a transient network error with three bounded backoff attempts, so a cold-node first run of `pob2 bootstrap --source gitcode` no longer fails with `not valid JSON`; `pob2 update --check --source gitcode` in an empty directory now returns `bootstrap_missing` instead of downloading the whole engine, and `--cli --source gitcode` points `releasesUrl` at the domestic GitCode Releases page.
- Engine truth fixes and fewer false positives: Spirit breakdowns are de-duplicated and shared or duplicated Spirit across dual weapon sets no longer reports a bogus over-spend; a constant `Reverie` Life Flask exempts `Herbalism` with a linked hint; non-Shaman builds without `Fox Idol` keep `Bonded:` completely silent and ordinary defensive Charms go quiet by default; `skill/SKILL.md` gains a "do not guess PoE1 mechanics" red line.
- Read-only and update-chain hardening: `deep_audit_probe.lua` guards an empty `mod_db`, `tree_topology_kernel.lua` stays read-only across versions and surfaces radius-restore failures, `cow_derived_cache` is split out with a `direct_calc` shield; `pob2 items` keeps the offhand `valid` flag by default, fixing the Giant's Blood two-handed offhand hint; `pob2 regex waystone --target` validates adjacent flags; `updater` tightens GitCode dual-archive state, streaming download limits (OOM guard), limiter relay and source hints, and the release mirror script downloads before it deletes.
- Fully Chinese output for Chinese users: under `zh-CN` / `zh-TW` Markdown renders existing `*Zh` names first (`inspect_slim`, `tree_topology`, `items`, `skills`, red-text sources and more) with a safe English fallback; `skill/SKILL.md` now requires reporting in Chinese.

## v0.1.3

### 中文

- 弱网安装加固：`--mirror` 下先探测 `raw.githubusercontent.com` 直连再决定是否走镜像；`.staging` 按 SHA-1 断点续传并原子落盘；HTTP 429/503 尊重 `Retry-After` 并动态降并发（12→4→2，可用 `POB2_DOWNLOAD_CONCURRENCY` 覆盖）；大包改 25 秒空闲读超时、元数据放宽至 18 秒，超时统一归为网络错误码。
- GitCode 全链路双归档：`pob2-engine.zip` 与 `pob2-zh-pack.zip` 随 `poe2-v*` 发布，纳入 `SHA256SUMS.txt` 与 Ed25519 验签；`pob2 bootstrap` / `pob2 update --source gitcode`（或 `POB2_SOURCE=gitcode`）零 GitHub 请求完成安装与更新，缺件或验签失败即中止。
- `pob2 ground --verify` 在未载入构筑且无冲突（`needs_review=0`、`unprobed>0`）时返回 0 并如实提示未探查数量，新增 `--strict` 恢复严格失败。
- 导入器对瞬时网络错误仅在 GET 上重试一次，不再作用于写操作。
- `pob2 items` Markdown 增加空槽位摘要；`pob2 tree` 的 rank-wheels 与 inspect Markdown 补齐表格行与点数拆解。
- `pob2 regex waystone` 静默忽略 `--target`；`skill/SKILL.md` 补充 5–8 条命令的收敛预算与红字门禁。

### English

- Hardened weak-network installs: `--mirror` probes `raw.githubusercontent.com` directly first; `.staging` resumes by SHA-1 with atomic finalize; HTTP 429/503 honours `Retry-After` and steps concurrency down (12→4→2, override with `POB2_DOWNLOAD_CONCURRENCY`); large payloads use a 25s idle-read timeout, metadata 18s, and timeouts map to network error codes.
- Zero-GitHub GitCode path: `pob2-engine.zip` and `pob2-zh-pack.zip` ship with every `poe2-v*` release, covered by `SHA256SUMS.txt` and Ed25519 signatures; `pob2 bootstrap` / `pob2 update --source gitcode` (or `POB2_SOURCE=gitcode`) install and update without touching GitHub, failing closed on missing files or bad signatures.
- `pob2 ground --verify` exits 0 when no build is loaded and there are no conflicts (`needs_review=0`, `unprobed>0`) while reporting the unprobed count; the new `--strict` restores strict failure.
- The importer retries once on transient socket errors for GET only, never for writes.
- `pob2 items` Markdown gains an empty-slot summary; `pob2 tree` rank-wheels and inspect Markdown render table rows and point breakdowns.
- `pob2 regex waystone` silently ignores `--target`; `skill/SKILL.md` gained a 5–8 command triage budget and red-text gate discipline.

## v0.1.2

<!-- announce -->

### 中文

好的朋友们，这里是@流放降临-某雷，终于是把P4A2掏出来给大家了，这几天真是头疼得不行，最后总算是赶着点把它交到你们的手上
但目前这个版本可能会存在大量的问题，目前已知的：token消耗仍然比较高、pob的核心还没有完全优化好
如果你在使用中发现了任何问题，可以随时向我的b站私信或者是QQ/DC群里@mambot，严重bug出现的话bot会立刻处理，大部分情况下我在都会秒回
功能特性就不展开讲了，太多了实在，请看主页视频介绍，祝大家1.0开荒愉快，好好享受游戏！

- 新增 `pob2 update --check --cli`：不重装也能查到远端最新版本（读 bucket/pob2.json 渠道，不碰 /releases/latest）。
- 补齐 PoE2 三处 Lua 桥接接口（派生缓存清理、direct_calc、天赋树拓扑），并加固红字探针与 HTTP 桥。
- 修复 13 项实测缺陷：instill rank 净收益与 EHP 代价、summary/diagnose 的偏斜/闪避与防御摘要、锁死符文插槽跳过、tree prune 孤岛根、升华红字误报等。
- 默认 `--json` 大幅瘦身（config −99%、items −58%、summary −57%），新增 `--full` 回看完整输出；冷启动 `pob2 load` 并行预热更快。

### English

Hi everyone, this is @流放降临-某雷 — P4A2 is finally out and in your hands. These past few days were rough, but we got it delivered in the nick of time.
This build may still have plenty of rough edges. The ones we already know about: token usage is still on the high side, and the PoB core is not fully optimized yet.
If you run into any problem, DM me on Bilibili any time, or ping @mambot in the QQ/DC group — the bot deals with serious bugs right away, and I usually answer within seconds when I am around.
I will not walk through the feature list here, there is simply too much of it — see the video on the homepage. Happy 1.0 league start, and enjoy the game!

- New `pob2 update --check --cli`: check the latest published version without reinstalling (reads the bucket/pob2.json channel, never /releases/latest).
- Filled in three PoE2 Lua bridge interfaces (derived-cache clearing, direct_calc, tree topology) and hardened the red-text probe and HTTP bridge.
- Fixed 13 field-reported defects: instill rank net gain vs. EHP cost, deflection/evade and defense summary lines in summary/diagnose, socket-bound rune slots, tree prune island roots, ascendancy red-text false positives, and more.
- Much smaller default `--json` payloads (config −99%, items −58%, summary −57%) with a new `--full` for complete output; faster cold start via parallel `pob2 load` prewarm.

## v0.1.0

<!-- announce -->

### 中文

好的朋友们，这里是@流放降临-某雷，终于是把P4A2掏出来给大家了，这几天真是头疼得不行，最后总算是赶着点把它交到你们的手上
但目前这个版本可能会存在大量的问题，目前已知的：token消耗仍然比较高、pob的核心还没有完全优化好
如果你在使用中发现了任何问题，可以随时向我的b站私信或者是QQ/DC群里@mambot，严重bug出现的话bot会立刻处理，大部分情况下我在都会秒回
功能特性就不展开讲了，太多了实在，请看主页视频介绍，祝大家1.0开荒愉快，好好享受游戏！

### English

Hi everyone, this is @流放降临-某雷 — P4A2 is finally out and in your hands. These past few days were rough, but we got it delivered in the nick of time.
This build may still have plenty of rough edges. The ones we already know about: token usage is still on the high side, and the PoB core is not fully optimized yet.
If you run into any problem, DM me on Bilibili any time, or ping @mambot in the QQ/DC group — the bot deals with serious bugs right away, and I usually answer within seconds when I am around.
I will not walk through the feature list here, there is simply too much of it — see the video on the homepage. Happy 1.0 league start, and enjoy the game!
