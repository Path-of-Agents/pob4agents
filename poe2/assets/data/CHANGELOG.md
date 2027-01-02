# Changelog (`pob4agents2` / `pob2`)

## v0.3.3
<!-- announce -->

### 中文

- **零模型双首屏验牌短卡与默认输出瘦身边界统一**：
  - **零模型双首屏验牌短卡（`--card vet|self-fix`）**：新增 `VetFacts` 四态 Zod 契约、两级消融（`<=3` 探针）、`<=3072B` 完整卡 / `<=1800B` QQ 精简投影（零 URL 脱敏）、`pob2 load/diagnose --card [vet|self-fix] --card-format md|qq|json`、MCP 精简 `vetCard` 与 `CE01..CE08` 黄金夹具；`output_slim.ts` 透传二段 `SameEnemySustained` / `conditionDependency` / `scenarioDelta`，同步 `CONTRACT.md` 并在 `@pob4agents/core` 统一 `isChaosInoculationFromStats`（#525）。
  - **国服通货解析、短卡入口与 `intake` 闸门脱敏**：`poecurrency_cn.ts` 支持国服 `poecurrency.top` JSON 数组根与 `currency_unit=c`（混沌石）锚点解析；在 `SKILL.md` 第 3 节顶部突出 `pob2 load <src> --card vet|self-fix [--card-format md|qq]` 并同步 `guide_tool.ts`；在默认及 `--section`/`--fields` 的 `load --intake` Markdown 中隐藏原始 `gateKey` 与 `--red-text-ack` / `red_text_ack`，同时保留 `--json` 的 `redTextGate.gateKey`（#526）。
  - **全命令默认输出瘦身边界统一**：通过 `@pob4agents/analyzer/slim` 统一 `audit` / `diagnose`、重型 `data` 查询、`data supports` / `skills supports`、`tree`、`skills` 与 `config` 的默认输出瘦身边界（体积下降 25%–81%）；严守不裁剪 `redTextGate`、告警、侍从提醒与异常引擎诊断，精确报告 `truncatedCount` 并提供 `--full` 恢复全量输出（#523）。
- **交易链路、三段脱水、国服底材与架构维护**：
  - **交易求解、三段脱水与数据缺口加固**：加固 `relax_link` 硬性 `and` 下限（抗性/属性/精魂永不放宽，解码校验回滚），将残余抗性补齐上限收紧至 45%，强制单次 Search POST 上限配严格短链回退并标记未实算 `recommend` 命中；新增二段 `SameEnemySustained` 脱水，以中性措辞解耦条件依赖（`conditionDependency`）与场景差值（`scenarioDelta`）；在 `shopping` 补充 `isLineage` / 高 Roll 暗金 / 国服消耗品物价提醒；为 `build_planner_tree` 增加多武器组过渡防编造护栏、为 `compare_prereqs` 增加拓扑穿戴顺序校验，并修复异灵之体展示与判定（`Chaos 100% (CI)` / `chaosImmune: true, chaosTarget: 0`）（#524）。
  - **国服 1.0 缺失底材官译补齐（Fixes #515）**：为 `Primed Quiver`（「精工箭袋」）及同批仅台服记录的 1.0 底材补充经验证的国服底材映射（`VERIFIED_CN_TW_BASE_OVERRIDES` 接入 `data-pipeline` / `check_drift`）（#519）。
  - **Daemon RPC 单源与运行时维护**：统一 Daemon RPC schema SSOT、强类型分发、Bridge 超时与 MCP 缓存 schema（#518）；精简 `#32905` Lua 护盾并守卫 `<0.28.0` 引擎；清理零消费者 re-export 并刷新 `mechanics_facts.json` 过期行。
- **社区贡献**：
  - 感谢 @crazydb911 新增可选多语言离线 Ground 参考包（#500）。
  - 感谢 @MYTH-D817 新增实验性裂地猛击（Earthshatter）期望 DPS 估算（#501）。
  - 感谢 @lifan-builds 为多权重游客 Trade2 查询增加逐组 min/max 边界校验（#507）。
  - 感谢 @liuzhanhao-923 支持对比辅助与武器端元素解放命中，并解析每次冰冻触发的元素解放与双触发 DPS 估算（#513 / #521）。
  - 感谢 @L61 修复在联系 Daemon 前即拒绝不支持的 `spirit --apply`（#514）。
- 发布日期：`2027-01-02`；引擎、汉化包与 13 项发版资产布局不变：`PoB2 v0.28.1`（`60e8e7c4`，branch `master`），`PobTools-zh v1.8.17` / `data-30`。

### English

- **Zero-Model Dual-First-Screen Vet Short Card & Unified Default Output Slimming**:
  - **Zero-model dual-first-screen vet short card MVP (`--card vet|self-fix`)**: added the four-state `VetFacts` Zod contract, two-level ablation (`<=3` probes), `<=3072B` full card / `<=1800B` QQ compact projection with zero-URL sanitization, `pob2 load/diagnose --card [vet|self-fix] --card-format md|qq|json`, MCP compact `vetCard`, and `CE01..CE08` golden fixtures; passed through Stage 2 `SameEnemySustained` / `conditionDependency` / `scenarioDelta` in `output_slim.ts`, synced `CONTRACT.md`, and unified `isChaosInoculationFromStats` in `@pob4agents/core` (#525).
  - **CN pricing array-root parsing, `--card` guidance & intake gate sanitization**: updated `poecurrency_cn.ts` to parse CN `poecurrency.top` JSON array-root payloads and `currency_unit=c` (Chaos Orb) anchors; highlighted `pob2 load <src> --card vet|self-fix [--card-format md|qq]` at the top of `SKILL.md` section 3 and synced `guide_tool.ts`; hid raw `gateKey` and `--red-text-ack` / `red_text_ack` in default and `--section`/`--fields` `load --intake` Markdown while preserving `--json` `redTextGate.gateKey` (#526).
  - **Unified default output slimming boundary**: unified default output slimming across `audit`/`diagnose`, heavy `data` queries, `data supports`/`skills supports`, `tree`, `skills`, and `config` via `@pob4agents/analyzer/slim` (25%–81% size reduction); never trims `redTextGate`, warnings, Squire alerts, or abnormal engine diagnostics, reports exact `truncatedCount`, and restores full output via `--full` (#523).
- **Trade Hardening, Stage 2 Dehydration, CN Base Mappings & Maintenance**:
  - **Trade solver, Stage 2 dehydration & data-gap guards**: hardened `relax_link` hard `and` floors (res/attr/spirit are never relaxed, with decode-verify rollback), capped residual resistance fill at 45%, enforced a 1 Search POST cap with strict short-link fallback while marking un-simulated `recommend` hits; added Stage 2 `SameEnemySustained` dehydration decoupling condition dependency vs. scenario delta with neutral wording; enriched `shopping` with `isLineage` / high-roll unique / CN consumable pricing warnings; guarded `build_planner_tree` against multi-Set transition fabrication, added topological `compare_prereqs` equip-order checks, and fixed Chaos Inoculation handling (`Chaos 100% (CI)` / `chaosImmune: true, chaosTarget: 0`) (#524).
  - **Verified CN 1.0 base mappings (Fixes #515)**: added verified CN base mappings for Primed Quiver (`精工箭袋`) and sibling TW-only 1.0 bases, wiring `VERIFIED_CN_TW_BASE_OVERRIDES` into `data-pipeline` and `check_drift` (#519).
  - **Daemon RPC SSOT & runtime maintenance**: unified daemon RPC schema SSOT, typed dispatch, bridge timeouts, and MCP cache schema (#518); slimmed the `#32905` Lua shield and guarded `<0.28.0` engines; removed zero-consumer re-exports and refreshed stale lines in `mechanics_facts.json`.
- **Community Contributions**:
  - Thanks to @crazydb911 for adding the optional multilingual offline Ground reference pack (#500).
  - Thanks to @MYTH-D817 for adding the experimental Earthshatter expected-DPS estimate (#501).
  - Thanks to @lifan-builds for validating per-group min/max bounds on multi-weight guest Trade2 queries (#507).
  - Thanks to @liuzhanhao-923 for comparing support and weapon Elemental Discharge hits, resolving Discharge per Freeze use, and estimating dual-trigger DPS (#513 / #521).
  - Thanks to @L61 for rejecting unsupported `spirit --apply` before contacting the daemon (#514).
- Release date: `2027-01-02`; engine, Chinese pack, and 13-asset release layout are unchanged: `PoB2 v0.28.1` (`60e8e7c4`, branch `master`) and `PobTools-zh v1.8.17` / `data-30`.

## v0.3.2
<!-- announce -->

### 中文

- **永恒珠宝 Zero-LUT 纯 LuaJIT 运行期护盾与 Slice 2 全链路闭环**：
  - **Zero-LUT `TinyMT32` 运行期自动退位护盾与核心核联动**：新增纯 LuaJIT FFI `TinyMT32` 永恒珠宝运行期护盾（`poe2_timeless_*.lua` 与 `node_power_isolated.lua`，零 35 MiB LUT 体积膨胀），实时模拟「英雄的悲歌（`Heroic Tragedy`）」37 个大点与「不朽之恨（`Undying Hate`）」29 个大点 + 25 条深渊亵渎覆盖大点（`AbyssJewelHistoricOverrideNotable`）；自带 `1_0` 树指纹 fail-closed 守卫，未来上游 PoB2 PR #3194 到位后自动退位；联动 `notable_batch_eval` / `tree_topology_kernel` / `get_tree_state` / `node_power_isolated`；`tree_viz` 按插槽、征服者与种子严格隔离展示征服节点与 `[亵渎]` 徽章，并在护盾激活时软退役笼统 `R-01`（#510）。
  - **永恒珠宝 Slice 0 前置修复（多语言导入、CoW 与可视化半径）**：补齐 25/25 深渊历史覆盖大点 EN/CN/TW 真源表；修复 WeGame 国服「被抑制」/ 台服「被征服」、富链接与 `Historic` 页脚及全属性节点解析；补齐 `d2core` 历史大点哈希映射与富链接剥离；修复 CoW `limitDisabled` 还原与 `compare_slots` Timeless 路由，并将 `tree_viz` 中 `undying_hate` 默认半径修正为 `very_large`（#504）。
- **发版前全链路精度加固（Historic 限 1、可视化直出、多行插槽与繁中检索）**：
  - **`Limited to: 1 Historic` 预同步**：在 `PassiveSpec:BuildAllDependsAndPaths` 执行前按 `CalcSetup.lua` `orderedSlots` 口径预同步 `item.jewelData.limitDisabled`（尊重 `ignoreJewelLimits`），杜绝双 Historic 珠宝在加载或 `what-if equip` 中叠加生效，且卸载前序珠宝后剩余合法永恒珠宝立即恢复征服与亵渎大点（#511）。
  - **`tree_viz` 活引擎永恒珠宝覆盖层全路径可达**：在 `tree view`（`live_slot` 及 `--jewel <socket>:<family> --target <slot>`）、`tree jewel-radar --include-timeless|--families ... --viz` 与 `tree plan|prune --viz` 中直出已装备永恒珠宝实算征服大点与 `[亵渎]` 徽章（同时保持 `timelessSeedLutFabricated: false` 与未装备/跨家族 `[R-01]` 隔离）；新增 `--jewel` `heroic_tragedy` / `ht` 别名并修复 `From Nothing` 重复叠加（#511）。
  - **多行 `Sockets: J` 累加与繁中 `ground` 回退**：同步修复 `item inspect`（`mod_matcher.ts`）与 `rune rank`（`socket_rules.ts`）对尾随 `Sockets: J` 的累加解析，不再清零工匠符文孔计数；在 `han_fold` 补充 `昇->升`、修正 `線->线`（U+7EBF），并放宽 `ground` 在直接检索命中参考条目但 `cards=0` 时仍走繁中运行时回退与去重合并（修复 `pob2 ground "心靈昇華"` 漏检全部 3 张机制卡）（#511）。
- **社区贡献与依赖维护**：
  - 感谢 @crazydb911 为 `pob2 instill lookup` 与 `pob2 ground` 支持接入本机 `zh-rTW` 繁体中文运行时索引（零污染简中真源）（#492）。
  - 感谢 @lifan-builds 修复 Trade2 物品文本渲染以保留插槽与嵌符文头（`Sockets: S` / `Rune:` / `Sockets: J`）、修复尾随 `Sockets: J` 清零工匠孔计数，并补充 `ATTRIBUTION.md`（#502）。
  - 感谢 @liuzhanhao-923 修复实验性 `blueflame.ts` 元素解放伤害在转换与「获得额外」前解析基础伤害（#503）。
  - 升级 `/poe2` 2 项开发依赖补丁（`@biomejs/biome 2.6.12`、`@modelcontextprotocol/node 2.1.3`）（#499）。
- 发布日期：`2026-12-30`；引擎、汉化包与 13 项发版资产布局不变：`PoB2 v0.28.1`（`60e8e7c4`，branch `master`），`PobTools-zh v1.8.17` / `data-30`。

### English

- **Zero-LUT LuaJIT Timeless Jewel Runtime Shield & Slice 2 End-to-End Support**:
  - **Zero-LUT `TinyMT32` self-retiring runtime shield & kernel integration**: added a pure LuaJIT FFI `TinyMT32` Timeless Jewel runtime shield (`poe2_timeless_*.lua` and `node_power_isolated.lua`, zero 35 MiB LUT bloat) simulating 37 `Heroic Tragedy` notables, 29 `Undying Hate` notables, and 25 Abyss desecrated override notables (`AbyssJewelHistoricOverrideNotable`); includes a fail-closed `1_0` tree-fingerprint guard and automatic retirement once upstream PoB2 PR #3194 lands; integrated across `notable_batch_eval`, `tree_topology_kernel`, `get_tree_state`, and `node_power_isolated`; `tree_viz` scopes conquered notables and desecrated badges strictly by socket, conqueror, and seed while soft-retiring the blanket `R-01` warning when active (#510).
  - **Timeless Jewel Slice 0 foundations (i18n, import, CoW & tree-viz radius)**: added the 25/25 Abyss historic notable EN/CN/TW source table; fixed WeGame CN (`被抑制`) / TW (`被征服`), rich-link stripping, `Historic` footer, and all-attribute node handling; added `d2core` historic notable hash mapping and rich-link stripping; fixed CoW `limitDisabled` restoration and `compare_slots` Timeless routing, and corrected the default `tree_viz` radius for `undying_hate` to `very_large` (#504).
- **Pre-Release Precision Hardening (Historic Limit Sync, Live `tree_viz`, Multi-Line `Sockets: J` & `zh-TW` Grounding)**:
  - **`Limited to: 1 Historic` pre-sync**: synchronized `item.jewelData.limitDisabled` ahead of `PassiveSpec:BuildAllDependsAndPaths` matching `CalcSetup.lua` `orderedSlots` and `ignoreJewelLimits` semantics, preventing dual Historic stacking across build loads and `what-if equip` while immediately restoring the sole remaining legal Timeless jewel when the earlier socket is removed (#511).
  - **Reachable live Timeless `tree_viz` overlays & `heroic_tragedy` support**: wired live equipped Timeless conquered notables and `[亵渎]` badges into `tree view` (`live_slot` and `--jewel <socket>:<family> --target <slot>`), `tree jewel-radar --include-timeless|--families ... --viz`, and `tree plan|prune --viz` while keeping `timelessSeedLutFabricated: false` and strict `[R-01]` isolation for unequipped or cross-family overlays; added `heroic_tragedy`/`ht` aliases and fixed `From Nothing` keystone overlay deduplication (#511).
  - **Multi-line `Sockets: J` accumulation & `zh-TW` `ground` fallback**: aligned `item inspect` (`mod_matcher.ts`) and `rune rank` (`socket_rules.ts`) to accumulate `Sockets:` headers so trailing `Sockets: J` lines never reset artificer rune socket counts; added `昇->升` and fixed `線->线` (U+7EBF) in `han_fold`, and allowed `runGroundZhTwFallback` whenever `direct.cards.length === 0` (even on partial reference hits) with deduplicated merging, restoring all 3 Mind Over Matter cards for `pob2 ground "心靈昇華"` (#511).
- **Community Contributions & Maintenance**:
  - Thanks to @crazydb911 for adding local `zh-rTW` runtime dictionary lookup to `pob2 instill lookup` and `pob2 ground` with zero contamination of the Simplified Chinese SSOT (#492).
  - Thanks to @lifan-builds for preserving socket and socketed rune headers (`Sockets: S` / `Rune:` / `Sockets: J`) in Trade2 item text rendering, fixing trailing `Sockets: J` resetting artificer socket counts, and updating `ATTRIBUTION.md` (#502).
  - Thanks to @liuzhanhao-923 for fixing experimental `blueflame.ts` Elemental Discharge damage resolution to resolve base damage sources before conversion and gain-as-extra (#503).
  - Upgraded 2 `/poe2` dev/runtime patch dependencies (`@biomejs/biome 2.6.12`, `@modelcontextprotocol/node 2.1.3`) (#499).
- Release date: `2026-12-30`; engine, Chinese pack, and 13-asset release layout are unchanged: `PoB2 v0.28.1` (`60e8e7c4`, branch `master`) and `PobTools-zh v1.8.17` / `data-30`.

## v0.3.1
<!-- announce -->

### 中文

- **功能与体验升级**：
  - **`pob2 extreme` 二期本地闭环与离线单槽暗金探针**：支持 `pob2 extreme [source] | --clipboard` 免前置 `load`（走自动回收临时槽，严格保护 `main` 源槽零污染）、`--export-format code|build|poe2db`（默认 JSON 瘦身 `<=24 KB`，`--full` 透全量）及显式 `--apply` / `--apply-tier`（纳入 `slotHistory` 支持 `undo`）；P3 落地 `tree prune -> rank-wheels/steiner` 活引擎 CoW 释点增配，P5 串联 `fix-gaps` 与抗 Darkness/Rage 的 `spirit` 救险重排；新增离线单槽暗金探针（过滤 `{enchant}`/`Desecrated`/`Twice Corrupted`/`Mirrored`/`isSocketBound`/技能承载槽与核心暗金，P5 跨槽互斥防双戒同名、限 1 符文与 2H+Weapon 2 冲突，修正 `Spear` 1H 与 `Bow+Quiver` 合法性）与 0-API 离线 `securable` 交易链接（#482 / #484）。
  - **既有命令原位多查扩展与输出瘦身**：新增 `pob2 data --queries @q.json | -`（1 MiB 边界与非法键提示）及可重复 `-q`、`pob2 item inspect --slots` 单次多槽合并审计、`pob2 trade search` 内置中英文词条名到 Trade2 stat ID 解析（锁定 `securable`）与 `--fields` 可用路径提示；常规 JSON 输出默认瘦身至 `<=15.4 KB`（附 `truncatedCount` / `suggestedFields` 与 `--full` 逃生口）；清理 `--help` 裸错误码并优化 `SKILL.md` / `references/*.md` 分层（#478 / #480 / #484）。
  - **骑士侍从防误砍护栏与 `poe.ninja` 上游缺口说明**：为 `Esteemed Mentor` / `Summon Squire` 落地轻量跨命令防误砍护栏，覆盖 `diagnose` / `load --intake`（告警置顶防预算截断）、`compare`（区分 `main` / `ref` / `main & ref`）、`what-if` / `--variants`（CoW 过渡检测与去重）及 `trade`（0 额外 RPC，支持 `shopping-list --build-file` 离线检测）；细化 `[squire-6slot-missing]` 提示，说明 `poe.ninja` 上游缺失原因及 PoB2 XML / `pobb.in` / `d2core` 替代导入路径（#486 / #495）。
- **做装求解器与性能架构**：
  - **深渊循环揭露三件套、动态 `addsTags` 排池与常规杠杆闭环**：`ssp_v2` / `mdp` 补齐 `addsTags` 动态元素排池与 6 类法杖/长杖异元素异常后缀排池、破裂非目标载体保护与 `plan-v2` / `next-v2` 确定性「Why A beats B」次优对比；闭环 `Omen of Light` 可逆重揭、精确 `abyssMarkSide` 与裸/结晶 `Essence of the Abyss` 零误伤替换、`Sinistral/Dextral Necromancy + Omen of Abyssal Echoes` 双挂组合，以及破裂底常规/高阶/完美混沌、`Omen of Greater Exaltation` 逐抽重算与 `Sinistral/Dextral Erasure`（三端精度对齐 `< 1e-12`）（#488 / #493）。
  - **做装位掩码索引与预编译目录缓存**：`packages/craft` 词缀池切换动态多字 `Uint32Array` 位掩码与热循环零分配重构（`normalAddProbs` 35.6x、`desecrateProbs` 11.1x、MDP 20.9x）；`packages/analyzer` 新增版本 + V8 + 5 份资产 SHA-256 键控的 `v8.serialize` 预编译 `craft_catalog` 磁盘缓存（冷加载 `92.26ms -> 26.87ms`，3.43x）（#494）。
  - **Daemon 按需弹性只读 `worker_threads` LuaJIT 算力池**：在候选数 `>= 24` 且空闲内存 `>= 2.5 GiB` 时为 `node_power` / `eval_node_paths` / `eval_unallocated_notables` / `eval_compare_slots` / `rank_supports` 按需拉起最多 2 路只读副本（含主路最多 3 路，实测 1.55x–3.72x 加速，与串行基线 100% 位级等价），60s 空闲 TTL 自动回收 RSS，支持构筑/修订变更淘汰与异常静默降级（#496）。
- **精度加固与缺陷修复**：
  - **引擎 CoW、计算口径与 XML 护栏**：修复 `unique_rank_kernel.lua` 武器自带技能继承、护符/药剂真实槽位 CoW 与 300 项盲截；引擎直出 `CooldownRecoveryMod`/`CooldownOverride` 保留负 CDR；CoW 引用计数抑制 `AddUndoState` 消除 `+163 MB` 泄漏并保留空珠宝槽 `pbURL`；脱水主注水比切换真实 `asLoaded` 并全仓对齐叠加分伤 MoM `min(100, shared + perType)`；XML 属性引号内 `>` 规范转义并全仓切换线性引号感知扫描（清零裸 `indexOf(">")` 与 `[^>]*`）；`item db --search` 接入活引擎 `UniqueDB`；补全离线 Trade2 高频词条并修正 `p3_unique_probe` 阴影基线、MDP 满侧裸完美精华破裂扣除与 `BRIDGE_RPC_READ_ONLY_METHODS`（#481 / #484 / #497）。
  - **国服 1.0 官译、`ground` 精度与输入校验**：补全 `ModVeiled` 亵渎精魂保留官译（隔离「阿曼娜姆之」与「守魂者」）、13 护符基底、WeGame 10 对同名中文底材消歧、`#32905` 纠缠实相与 101 个非涂灌大点及「护甲粉碎」别名，新增 `[UNPARSED-MOD-MAY-AFFECT-FLOOR]`；`ground` 短语/标题优先加权并新增 1.0 神殿事实卡与纯离线免锁，`RED-TEXT-GATE` `rc=0` 软横幅按槽折行；`config` 基于 `ConfigOptions.lua` 动态校验返回 `POE2-INVALID-FIELD` + Top-3 候选；单设 `POB2_RUNTIME_DIR` 时读路径安全回退默认引擎目录，只读启动不再隐式改写全局 skill 目录（#478 / #479 / #484 / #486）。
  - **发版后卫生项与跨平台稳定性**：修复 Linux `multi_engine_state_isolation` 随机目录名碰撞；加固 `file_lock` 存活 PID 永不抢占与提交前续租校验、`updater` 按引擎目录 32 槽 LRU、`atlas` 创生去重与离线代理策略、`data rune --limit 500` 单源上限、`pob2 changelog` 纯文本防重复标题及 MCP `ground` 512B 极小预算降级；刷新 `mechanics_facts.json` 8 处过期 `v0.23.1` 引擎表述至 `v0.28.1`（#486 / #487）。
- **社区贡献与依赖维护**：
  - 感谢 @crazydb911 修复 `item inspect` 对 PoB2 `Crafted: true` 标头、`{prefix}`/`{suffix}` 标签与未掷骰范围词缀的解析（#489）。
  - 感谢 @lifan-builds 修复 Trade2 结构化词缀对象实测数值读取与本地重排打分（#483）。
  - 升级 `/poe2` 7 项 TypeScript 工具链与运行依赖（`@biomejs/biome 2.6.11`、`typescript 7.1.2`、`@modelcontextprotocol/{core,server} 2.6.0`、`koffi 3.5.1`、`@babel/parser 8.1.9`、`@babel/types 8.1.8`）（#485）。
- 发布日期：`2026-12-28`；引擎、汉化包与 13 项发版资产布局不变：`PoB2 v0.28.1`（`60e8e7c4`，branch `master`），`PobTools-zh v1.8.17` / `data-30`。

### English

- **Features & UX**:
  - **`pob2 extreme` Phase 2 closed loop & offline single-slot unique probe**: added direct `pob2 extreme [source] | --clipboard` without a prior `load` (using an auto-reclaimed temp slot while keeping `main` untouched under `Invariant I1`), `--export-format code|build|poe2db` (slimmed to `<=24 KB` by default with `--full` opt-out), and explicit `--apply` / `--apply-tier` integrated with `slotHistory` undo; P3 adds live CoW `tree prune -> rank-wheels/steiner` reallocation and P5 chains deterministic `fix-gaps` with Darkness/Rage-safe `spirit` rescue; added an offline single-slot unique probe (skipping `{enchant}`/`Desecrated`/`Twice Corrupted`/`Mirrored`/`isSocketBound`/skill-carry/core uniques, enforcing cross-slot mutex for duplicate rings, limit-1 runes and 2H+Weapon 2, and fixing `Spear` 1H and `Bow+Quiver`) plus 0-API offline `securable` trade links (#482 / #484).
  - **In-place multi-query flags & default JSON slimming**: added `pob2 data --queries @q.json | -` (1 MiB cap and valid-key hints) plus repeatable `-q`, `pob2 item inspect --slots` single-shot multi-slot audit, `pob2 trade search` built-in CN/EN stat-name-to-ID resolution (locked to `securable`), and `--fields` `availableFields` hints; slimmed default JSON outputs to `<=15.4 KB` (`truncatedCount` / `suggestedFields` + `--full` escape hatch); stripped raw error literals from `--help` and reorganized `SKILL.md` / `references/*.md` (#478 / #480 / #484).
  - **Knight Squire anti-pruning guardrail & `poe.ninja` upstream gap clarity**: rolled out a lightweight `Esteemed Mentor` / `Summon Squire` guardrail across `diagnose` / `load --intake` (pinned above budget trims), `compare` (`main` / `ref` / `main & ref` attribution), `what-if` / `--variants` (CoW transition tracking and dedup), and `trade` (0 extra RPCs, offline `shopping-list --build-file`); clarified `[squire-6slot-missing]` with the upstream `poe.ninja` gap reason and PoB2 XML / `pobb.in` / `d2core` workarounds (#486 / #495).
- **Crafting Solvers & Performance**:
  - **Abyss desecration cycle trio, dynamic `addsTags` pool locking & conventional levers**: wired dynamic `addsTags` elemental pool locking, 6 wand/staff cross-element ailment suffix locks, fractured carrier-slot protection, and deterministic "Why A beats B" runner-up comparisons into `ssp_v2` / `mdp` (`plan-v2` / `next-v2`); closed the Abyss desecration cycle (`Omen of Light` reversible clear/re-desecrate, exact `abyssMarkSide` with zero-collateral raw/crystallised `Essence of the Abyss`, and `Sinistral/Dextral Necromancy + Omen of Abyssal Echoes`) plus fractured-base raw/Greater/Perfect Chaos, two-draw `Omen of Greater Exaltation`, and `Sinistral/Dextral Erasure` (`< 1e-12` 3-way parity) (#488 / #493).
  - **Bitmask pool indexing & precompiled `craft_catalog` disk cache**: switched `packages/craft` affix pools to dynamic multi-word `Uint32Array` bitmasks with zero-allocation hot loops (`normalAddProbs` 35.6x, `desecrateProbs` 11.1x, MDP 20.9x); added a version + V8 + 5-asset SHA-256 keyed `v8.serialize` precompiled `craft_catalog` cache in `packages/analyzer` (cold load `92.26ms -> 26.87ms`, 3.43x) (#494).
  - **On-demand elastic read-only `worker_threads` LuaJIT pool in the daemon**: scales up to 2 read-only replicas (3 lanes total, 100% bit-identical to serial baseline, 1.55x–3.72x speedup) for `node_power`, `eval_node_paths`, `eval_unallocated_notables`, `eval_compare_slots`, and `rank_supports` when candidates `>= 24` and free RAM `>= 2.5 GiB`, with 60s idle TTL RSS reclamation, build/rev invalidation, and silent serial fallback (#496).
- **Precision Hardening & Bugfixes**:
  - **Engine CoW, calculation parity & XML shields**: hardened `unique_rank_kernel.lua` with dual-track weapon skill carry, real charm/flask CoW slots, and removal of the 300-item alphabetical cutoff; preserved negative CDR via engine-direct `CooldownRecoveryMod`/`CooldownOverride`; eliminated a `+163 MB` CoW undo leak and preserved empty jewel `pbURL`; switched dehydration ratios to true `asLoaded` and aligned split-MoM `min(100, shared + perType)` with `CalcDefence.lua`; escaped quoted `>` in XML attributes and replaced residual bare `indexOf(">")` / `[^>]*` scans with quote-aware scanning; wired `item db --search` to live `UniqueDB`; backfilled offline Trade2 core stats and fixed `p3_unique_probe` shadow baselines, MDP full-side naked Perfect Essence fracture deduction, and `BRIDGE_RPC_READ_ONLY_METHODS` (#481 / #484 / #497).
  - **CN 1.0 l10n, `ground` precision & input validation**: completed official CN `ModVeiled` desecrated spirit translations (strictly isolating `of Amanamu` from `Soulkeeper`), 13 charm bases, WeGame 10 ambiguous CN base disambiguations, `#32905` Entwined Realities, 101 non-anoint notables, and the `护甲粉碎` tree alias, plus `[UNPARSED-MOD-MAY-AFFECT-FLOOR]`; improved `ground` phrase/title ranking with a 1.0 Shrine fact card and lock-free pure-offline execution, folded `RED-TEXT-GATE` `rc=0` soft banners per slot; added dynamic `ConfigOptions.lua` validation (`POE2-INVALID-FIELD` + Top-3 suggestions); fixed read-path engine fallback under isolated `POB2_RUNTIME_DIR` and stopped read-only commands from silently rewriting global skill folders (#478 / #479 / #484 / #486).
  - **Post-v0.3.0 hygiene & cross-platform reliability**: fixed the Linux `multi_engine_state_isolation` lowercase-directory collision flake; hardened `file_lock` (`livePidStaleSec: Infinity`, pre-commit renewal check), `updater` 32-engine LRU state store, `atlas` Genesis dedup/offline proxy handling, single-source `data rune --limit 500` caps, plain-text `pob2 changelog` `## vX.Y.Z` headings, and MCP `ground` 512B budget fallback; updated 8 stale `v0.23.1` engine notes in `mechanics_facts.json` to `v0.28.1` (#486 / #487).
- **Community Contributions & Maintenance**:
  - Thanks to @crazydb911 for fixing `item inspect` parsing of PoB2 `Crafted: true` headers, `{prefix}`/`{suffix}` tags, and unrolled modifier ranges (#489).
  - Thanks to @lifan-builds for fixing Trade2 structured modifier rolled-value extraction and local reranking scoring (#483).
  - Upgraded 7 `/poe2` TypeScript dependencies (`@biomejs/biome 2.6.11`, `typescript 7.1.2`, `@modelcontextprotocol/{core,server} 2.6.0`, `koffi 3.5.1`, `@babel/parser 8.1.9`, `@babel/types 8.1.8`) (#485).
- Release date: `2026-12-28`; engine, Chinese pack, and 13-asset release layout are unchanged: `PoB2 v0.28.1` (`60e8e7c4`, branch `master`) and `PobTools-zh v1.8.17` / `data-30`.

## v0.3.0
<!-- announce -->

### 中文

- **Breaking Change — 移除 Windows 无版本别名压缩包（14 -> 13 项资产）**：按 `poe2-v0.2.22` 下线预告，正式移出 `pob4agents2-windows-x64.zip`（发行包由 14 资产 / 12 行 `SHA256SUMS.txt` 精简为 13 资产 / 11 行 `SHA256SUMS.txt`），全线统一使用带版本号的 `pob4agents2-0.3.0-windows-x64.zip`、官方安装脚本或 Scoop（#476）。
- **引擎升级至 PoB2 `v0.28.1`（`60e8e7c4`）与 PoE2 1.0.1 底材/天赋树全链路对齐**：升级引擎 pin 与支持上限至 `v0.28.0` -> `v0.28.1`（纳入 `ChargedStaff` `ModFlag.Quarterstaff`、`CalcDefence` 空值保护、`CalcSetup` env 释放、`Runemastered Reckoner Jacket` 改名与 `Queen's Procession` 技能「女王冲锋」/「女王進軍」）；全链路适配盾牌/长杖拆分为 `Tower Shield` / `Crest Shield` / `Targe` / `Buckler` / `Quarterstaff`（1,882 底材零错位、副手对比与符文回退对齐 `ItemsTab.lua`、骑士侍从格挡与招架规则）；无损刷新 1.0.1 `tree_1_0.lua.gz`（5,459 节点 100% `stringId`）及全部 6 份 SSOT 资产；修复 1.0.1 涂油 `node_id` 复用串名（`9609 Prospero's Pact` 恢复官译「普洛斯彼罗契约」），神谕者「纠缠实相」1260 半径护盾在新引擎上优雅自动退役（#460 / #463 / #468）。
- **PoE2 1.0 异界天赋树轻量版（`pob2 atlas`）**：新增离线三树压缩资产（异界主树+6 赛季子树 281 节点 / 47 多选、创生之树 248 节点 / 5 分支、异界大师树 36 节点与 707 项 CX 目录）与纯 TS 包 `@pob4agents/atlas`；上线 `pob2 atlas inspect|choices|route`（支持 `--atlas-allocated` 创生动态点数上限、`poe2db` v6 `base64url` 分享链编解码、双服实时汇率与 47 项多选期望排行及负期望避坑红牌，并严格遵守双服隔离、`POB2_OFFLINE` 与代理透传）（#472 / #474）。
- **官方中文术语统一（Wave 1 全量收口 W1-1~W1-4）**：做装与全量 CLI 命令接通国服官译并清零历史台服混用与静默转简；升级 `pob2 data translate` 覆盖全部 9 个实体域 + `--domain stat`、批量 `-q`、显式 `NO_CN` 与 `--export --json`，隔离搜索别名与 `officialAliases`；`zh-CN` Markdown 文本自动附带零正则 O(n) Trie `[国服官译锚定]` 尾注（`--json` / `en` / `zh-TW` 零注入）；远程 MCP 全 10 工具同步接入 `lang`（`zh-CN` / `zh-TW` / `en`）与 `structuredContent.termGlossary` 官译锚定（#466 / #471）。
- **共享起点职业出门天赋（Wave B）**：`pob2 data tree` 新增 `--class <职业/升华>` 参数，默认透出 175 处 `isSwitchable` 变体节点摘要并支持按变体名称/词缀搜索；6 组共享起点节点在 JSON 透出 `classesStart` 数组、Markdown 显式渲染共享职业标牌（如 `[Class Start (shared: Duelist / Mercenary)]`）（#469）。
- **蓝焰护腕 / 霜焰 / 元素解放官方事实卡与社区实验回放模块**：`mechanics_facts.json` 新增 3 张经 PoB2 `v0.28.1` 源码验证的 `official` 机制事实卡（67 -> 70，覆盖核心机制、最终伤害类型门禁与 6 类常见死锁/苦寒之意陷阱，严格隔离未模拟的「鲜血印记」门禁）与 14 条确定性引擎探针（国服官译别名全命中）；并合入社区贡献者 @liuzhanhao-923 在 `@pob4agents/solvers` 贡献的零依赖单目标异常消耗实验回放原语 `replayBlueflame` 与 `dischargeDamage`（基于实机逐帧录像验证并在 `unverified-mechanics.md` 记录未证实边界，默认不接入 CLI 伤害输出）（#457 / #473 / #475）。
- **Lua 引擎精度加固、全量回归修复与远程 MCP 升级**：
  - Lua 精度与实测修复：CI 免疫透出 `chaosMaxHit=nil` + `chaosImmune=true` 并展示「免疫 (CI)」，`support_rank_kernel` 修复多段/召唤子技能 0-delta 快路径回退与多组 `includeInFullDPS` 全局口径，`trade_eval_items` 换装保留自带技能辅助；修复 `tree jewel-radar` / `diagnose --node-power` 色码 / `rune rank` 上限 / `data unique` 变音符折叠（`Mjolner -> Mjölner`） / `what-if tree --remove` / 3 套武器组余点与 `set_gem` 报错（#465）。
  - 多引擎状态隔离与回归收口：`update_state.json` 按规范化引擎目录独立持久化并加跨进程短文件锁（`.update_state.lock`），`update --check` 引入 `update_available` 状态分离引擎版本与 CLI release tag；保留神谕者未分配基石孤儿裁剪保护；`Tower Shield`/`Crest Shield`/`Targe` 符文默认映射到 `Weapon 2`、`rune list --limit` 放宽至 `>=500`；侍从 6 槽 `[squire-6slot-missing]` 告警置顶防预算截断；刷新神谕者 `#32905` 参考摘要至 `Very Large Radius (1260)` 并清理做装 `0.5.5` 陈旧文案（#467 / #470）。
  - 远程 MCP 协议增强：全 10 工具升级 `content` + `structuredContent` 双轨回执与原型键脱敏，`poe2_inspect_build` 新增轻量 `views[] <= 3` 共享上下文组合查询，`ground` 工具支持 24,000B 至 512B 极小预算分级结构化降级（#471）。
- **CI、安全与依赖更新**：PoE2 工作流 macOS runner 切换至 `macos-26` 并落地 PR 去重与内联单测（#461）；升级 `hono` 至 `4.13.28`（#462）；更新 CodeQL Actions 依赖（#313）。
- 引擎与汉化包：`PoB2 v0.28.1`（`60e8e7c4`，branch `master`），`PobTools-zh v1.8.17` / `data-30`；发版资产精简为 13 项（11 行 `SHA256SUMS.txt` + `.sig`）。

### English

- **Breaking Change — dropped the Windows unversioned alias zip (`14 -> 13` release assets)**: following the `poe2-v0.2.22` deprecation notice, `pob4agents2-windows-x64.zip` is no longer published (reducing release assets from 14 to 13 and `SHA256SUMS.txt` from 12 to 11 entries). Use the versioned `pob4agents2-0.3.0-windows-x64.zip`, the official installer scripts, or Scoop (#476).
- **Engine upgraded to PoB2 `v0.28.1` (`60e8e7c4`) and full PoE2 1.0.1 base/tree alignment**: bumped the engine pin and minor-version ceiling through `v0.28.0` to `v0.28.1` (bringing in `ChargedStaff` `ModFlag.Quarterstaff`, `CalcDefence` nil guards, `CalcSetup` env cleanup, `Runemastered Reckoner Jacket` rename, and `Queen's Procession`); adapted the entire stack to the upstream shield/staff split (`Tower Shield` / `Crest Shield` / `Targe` / `Buckler` / `Quarterstaff` across 1,882 bases, off-hand slot comparison, `ItemsTab.lua`-aligned rune fallbacks, and Knight Squire block/parry rules); refreshed `tree_1_0.lua.gz` (5,459 nodes, 100% `stringId`) and all 6 SSOT assets; fixed 1.0.1 anoint `node_id` reuse collisions (`9609 Prospero's Pact` restored), while the `Entwined Realities` 1260-radius preview shield retires gracefully on `v0.28.0+` (#460 / #463 / #468).
- **PoE2 1.0 Atlas Passive Tree lite (`pob2 atlas`)**: added 4 deterministic offline assets (Core Atlas + 6 mechanic subtrees with 281 nodes / 47 choices, Genesis Tree with 248 nodes / 5 branches, Atlas Masters with 36 nodes, and a 707-item CX catalog) and the pure-TS `@pob4agents/atlas` package; launched `pob2 atlas inspect|choices|route` with `--atlas-allocated` dynamic Genesis point caps, `poe2db` v6 `base64url` share codec, live INTL/CN currency exchange pricing, 47-choice EV rankings with negative-EV warnings, and strict realm isolation / `POB2_OFFLINE` / proxy passthrough (#472 / #474).
- **Official Chinese terminology unification (Wave 1 complete, W1-1..W1-4)**: switched crafting and CLI output to official CN game translations, removed remaining TW leaks and silent Traditional-to-Simplified fallbacks; upgraded `pob2 data translate` across all 9 entity domains + `--domain stat`, batch `-q`, explicit `NO_CN`, and `--export --json` while separating search aliases from `officialAliases`; added a zero-regex O(n) Trie `[国服官译锚定]` footnote to `zh-CN` Markdown output (zero injection on `--json` / `en` / `zh-TW`); wired `lang` (`zh-CN` / `zh-TW` / `en`) and `structuredContent.termGlossary` across all 10 remote MCP tools (#466 / #471).
- **Shared-start class passive variants (Wave B)**: added `--class <class/ascendancy>` to `pob2 data tree`, exposed prototype-safe `switchVariants` summaries and variant-aware keyword search across all 175 `isSwitchable` nodes, and added `classesStart` JSON arrays plus shared-start labels (e.g. `[Class Start (shared: Duelist / Mercenary)]`) for the 6 shared-start groups (#469).
- **Blueflame Bracers / Frostflame / Elemental Discharge official fact cards & community experimental replay module**: added 3 `v0.28.1` source-verified `official` fact cards to `mechanics_facts.json` (67 -> 70, covering core mechanics, final-damage-type gates, and 6 common deadlock/Bitter Cold traps while quarantining unmodeled Bloodmarked gating) plus 14 deterministic engine probes and official CN search aliases; merged `@liuzhanhao-923`'s zero-dependency experimental single-target ailment-consumption replay primitives (`replayBlueflame` and `dischargeDamage`) in `@pob4agents/solvers` with frame-by-frame in-game verification and unverified boundaries recorded in `unverified-mechanics.md` (kept decoupled from default CLI DPS) (#457 / #473 / #475).
- **Lua precision hardening, regression fixes & remote MCP upgrades**:
  - Lua precision & field-tested bugfixes: Chaos Inoculation emits `chaosMaxHit=nil` + `chaosImmune=true` ("Immune (CI)"), `support_rank_kernel` falls back to full recalculation on 0-delta multi-part/minion fast paths and respects multi-group `includeInFullDPS`, and `trade_eval_items` preserves linked supports when swapping skill-granting gear; fixed `tree jewel-radar` occupied-socket/dedup/net-delta reporting, PoB2 color codes in `diagnose --node-power`, `rune rank` 28-item truncation, `data unique` diacritic folding (`Mjolner -> Mjölner`), `what-if tree --remove`, 3-weapon-set leftover points, and `set_gem` errors on item-granted skills (#465).
  - Multi-engine isolation & regression cleanup: partitioned `update_state.json` per normalized engine directory with a short cross-process file lock (`.update_state.lock`), added `update_available` to decouple engine versions from CLI release tags in `update --check`; kept unallocated-keystone orphan pruning protection for Oracle; mapped `Tower Shield`/`Crest Shield`/`Targe` runes to `Weapon 2` by default and raised `rune list --limit` to `>=500`; pinned `[squire-6slot-missing]` warnings ahead of budget truncation; refreshed Oracle `#32905` reference text to `Very Large Radius (1260)` and cleaned stale `0.5.5` crafting copy (#467 / #470).
  - Remote MCP enhancements: upgraded all 10 tools to dual-track `content` + `structuredContent` with prototype-key stripping, added lightweight `views[] <= 3` to `poe2_inspect_build`, and added tiered structured degradation down to a 512B budget in `ground` (#471).
- **CI, security & dependency updates**: moved PoE2 macOS CI/release runners to `macos-26` with PR deduplication and inline tests (#461); bumped `hono` to `4.13.28` (#462); updated CodeQL GitHub Actions (#313).
- Engine & Chinese pack: `PoB2 v0.28.1` (`60e8e7c4`, branch `master`), `PobTools-zh v1.8.17` / `data-30`; release layout trimmed to 13 assets (11 `SHA256SUMS.txt` entries + `.sig`).

## v0.2.24
<!-- announce -->

### 中文

- **归一化抄作业差距定位器（`pob2 compare`）**：新增 `--normalize-config` 双边 `PinnacleSustained` 脱水拆解；基于单会话 Lua CoW 落地逐槽装备归因 Top 3（覆盖 279/279 双手/弓基底真源与原子武器对、`CalcPerform` 属性需求与顺序穿戴、`Grants Skill` 延续及武器组归属），同步输出激活前置与硬门槛差值卡并联动 `[stale-pre-1.0-build]`（#456）。
- **PoE2 1.0 游戏内 Build Planner `.build` 导出**：新增纯 TS `pob2 export --format build`（支持 `--merge-stages` 与 `--write-game-dir`），遵循 `weapon_set 0..3`、`Flask1 slot_x 0..7`、5,422 节点 `stringId` 校验、中文默认省略 `unique_name`，并支持 Windows `SHGetKnownFolderPath` 与 Linux Proton 游戏目录定位（#450）。
- **MoM 生存全链路与自退役防御红牌探针**：补齐 MoM 全链路 `M-01..M-06`（摘要/Baseline 透出 MoM 维、100% MoM 消除 `chaos_2x_es_and_poison_bypass` 误报、底盘单调性与 `tree prune` 保护蓝池/回蓝/吸纳、MoM 装备消融/牺牲打分纳入魔力与回蓝且非 MoM 零回归、live CoW 主/补救循环双查基线与上一步断崖）；新增零硬编码通用自退役未映射防御 `stat` 红牌探针（严守 `R-06` 零假 EHP，过滤纯计时噪点与非激活武器组），并补充 MoM 静态 `TotalEHP` 盲区说明（#455）。
- **通用天赋树可视化与方位地标**：新增 `pob2 tree view`（支持 `--last` / `--diff` / `--jewel` / `--nodes` / `--class` / `--ascendancy` / `--html` / `--svg` / `--poe2db` / `--open` / `--json`）；`tree plan|prune|jewel-radar|route|steiner` 持久化最近场景、支持 `--viz` 与 Layer 0 12 钟点中文方位地标，并补齐 `isSwitchable` 职业解析与 SVG 坐标护栏（#451）。
- **`pob2 extreme` 极限模式加固与 0 精魂 Buff 辅助挖掘**：根治 9 项核心缺陷（`SHADOW_SUBZERO_RES` 分元素实算拦截反转/穿透涂油、非暴构筑 `Controlled Destruction` 与 CoC/EO 隔离、最小达标阶补抗符文与限 1 灵核保护、通用 `\bduration\b` 剪枝保护、清屏手感折损 `feelTradeoff` 提示、固定内部间隔不受 CDR 缩放 + 实盘/活跃武器组 CDR 提取、技能变体/孤立辅助组与翡翠代理诊断）；P3 接入基于 PoB2 `v0.27.0` `sup_*.lua` 的零硬编码「0 精魂常驻 Buff 辅助池」挖掘（`support_rank_kernel.lua` `keepMainSocketGroup: true`、P4 `G4_CLIFF` 精魂门禁、P5 跨组同名辅助去重及 CoW 负精魂回滚）；落地数据驱动主技能校准（真实 `game-store` 目录识别 `Arctic Armour` 等常驻保命技，不再误卡 10× 门槛）、严格 `O(n)` 流式迭代 `I1` XML 规范化哈希与 `extreme-mode.md` 护栏（#449 / #453 / #454）。
- **1.0 词缀池对账与未测权重诚实降级（Fixes #440）**：修复 `ModItem.lua` PoE2 1.0 词缀池对账（前后缀隔离判重、全底材 0 权重退市清除、既有及单匹配 `null mod_id` 刷新与翻边权重清零）；补齐 v1 `CraftMdpSolver` 未测权重目标 `recommendation="unmeasured"` 与 `null` 成本返回（封死 `1e6` 哨兵泄漏，修正 `craft for-slot` `[UNMEASURED]` 展示）；修正 `golden-parity` 暴击词缀 ID 并增存在性门禁（#452）。
- **远征祝福拆离、旧任务 XML 迁移与符文限额**：终局远征祝福（`LogbookQuestRune*`）拆离常规主线任务告警；旧 `poe.ninja` `<Config>` 任务 XML 自动迁移至 `v0.27.0` 任务树节点；提取 `ModRunes.lua` `limit_id` 并在求解器落地通用限额约束；校准两层「xQc 模式（公测）」定位文案（#447）。
- **全局输出字节上限护栏（`--max-output-bytes`）**：新增全局可选 `--max-output-bytes <n>` 单次输出字节上限护栏（默认关闭），统一在 JSON / Markdown / 纯文本（含 `help` / `--help` / `--version`）按含末尾换行的精确 UTF-8 字节数校验；超限以结构化 `POE2-OUTPUT-BUDGET`（退出码 `1`）拒绝输出且不截断破坏 JSON，显式 `--out <file>` 写盘豁免，同步修复 `ground --verify` 与 `status` 退出码透传（致谢 @sdwjh）（#446）。
- **神谕者「纠缠实相（Entwined Realities）」1.0.1 超大范围跳点模拟**：支持 PoE2 1.0.1 神谕者升华节点「纠缠实相（Entwined Realities）」新的 Very Large（1260）范围跳点模拟——在 1.0 活引擎内置自退役覆写护盾（不影响全局 `jewelRadius` 珠宝半径、上游 PoB2 实装后自动退役，支持 `POB2_DISABLE_ENTWINED_REALITIES_SHIELD=1` 关闭开关），同步对齐离线天赋树拓扑、路由、校验与可视化全链路；仅在已分配该节点且启用预览时输出 1 行透明提示，完整隔离兼容 `0_4`/`0_5` 历史版本树（#458）。
- 引擎 pin、汉化包与 14 项发版资产布局不变：PoB2 `v0.27.0`（`fe64d19f`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`（Windows 无版本别名包 `pob4agents2-windows-x64.zip` 本版继续保留）。

### English

- **Normalized build-comparison gap locator (`pob2 compare`)**: added `--normalize-config` bilateral `PinnacleSustained` de-fluffing breakdown; single-session Lua CoW per-slot gear attribution Top 3 (covering 279/279 two-handed/bow base ground truth and atomic weapon pairs, `CalcPerform` attribute requirements and ordered equipping, `Grants Skill` continuity and weapon-set ownership), paired with activation-prerequisite and hard-threshold diff cards plus `[stale-pre-1.0-build]` integration (#456).
- **PoE2 1.0 in-game Build Planner `.build` export**: added pure-TypeScript `pob2 export --format build` (`--merge-stages`, `--write-game-dir`) adhering to `weapon_set 0..3`, `Flask1 slot_x 0..7`, 5,422-node `stringId` validation, Chinese default `unique_name` omission, and Windows `SHGetKnownFolderPath` / Linux Proton game-directory resolution (#450).
- **MoM survival pipeline and self-retiring defense red-card probe**: completed MoM pipeline `M-01..M-06` (MoM dimension in summary/Baseline, eliminating `chaos_2x_es_and_poison_bypass` false positives at 100% MoM, chassis monotonicity and `tree prune` protection for mana pool/regen/recoup, MoM gear ablation/sacrifice scoring factoring mana and regen with zero non-MoM regression, and live CoW main/remediation dual cliff checks against baseline and previous step); added a zero-hardcoding self-retiring unmapped defensive `stat` red-card probe (strict `R-06` zero fake EHP, filtering timer noise and inactive weapon sets) and documented the static MoM `TotalEHP` blind spot (#455).
- **Passive-tree visualization and clock-face anchors**: added `pob2 tree view` (`--last` / `--diff` / `--jewel` / `--nodes` / `--class` / `--ascendancy` / `--html` / `--svg` / `--poe2db` / `--open` / `--json`); `tree plan|prune|jewel-radar|route|steiner` persist the last scene and support `--viz` plus Layer 0 12-o'clock Chinese directional anchors, with `isSwitchable` class resolution and SVG coordinate guardrails (#451).
- **`pob2 extreme` hardening and zero-spirit buff support mining**: fixed 9 core defects (per-element `SHADOW_SUBZERO_RES` blocking inverted/penetration anoints, isolating `Controlled Destruction` and CoC/EO on non-crit builds, minimum-tier resist runes and limit-1 soul-core protection, generic `\bduration\b` prune protection, clear-feel `feelTradeoff` warnings, fixed internal intervals exempt from CDR scaling plus live/active weapon-set CDR extraction, and skill-variant / orphan-support / emerald-proxy diagnostics); P3 adds zero-hardcoding "0-spirit persistent buff support pool" mining from PoB2 `v0.27.0` `sup_*.lua` (`support_rank_kernel.lua` `keepMainSocketGroup: true`, P4 `G4_CLIFF` spirit gate, P5 cross-group duplicate-support dedup and CoW negative-spirit rollback); added data-driven main-skill calibration (recognizing persistent defensive skills like `Arctic Armour` via `game-store` instead of tripping the 10× floor), strict `O(n)` streaming `I1` XML canonicalization hashing, and `extreme-mode.md` guardrails (#449 / #453 / #454).
- **PoE2 1.0 affix-pool reconciliation and honest unmeasured-weight fallback (Fixes #440)**: fixed `ModItem.lua` 1.0 affix reconciliation (prefix/suffix-isolated dedup, retiring 0-weight affixes across all bases, refreshing existing and single-match `null mod_id` rows, and zeroing flipped-side weights); v1 `CraftMdpSolver` now returns `recommendation="unmeasured"` and `null` cost for unmeasured targets (sealing the `1e6` sentinel leak and fixing `craft for-slot` `[UNMEASURED]` output); fixed `golden-parity` crit affix IDs with an existence gate (#452).
- **Logbook boon decoupling, legacy quest XML migration and rune limits**: decoupled endgame expedition boons (`LogbookQuestRune*`) from campaign quest warnings; auto-migrated legacy `poe.ninja` `<Config>` quest XML into `v0.27.0` quest tree nodes; extracted `ModRunes.lua` `limit_id` into generic solver limit constraints; calibrated the two-tier "xQc Mode (beta)" copy (#447).
- **Global output byte-budget guardrail (`--max-output-bytes`)**: added an opt-in global `--max-output-bytes <n>` single-response byte cap (off by default) enforced uniformly across JSON, Markdown and plain text (including `help` / `--help` / `--version`) using exact UTF-8 byte counts including trailing newlines; oversized outputs fail with structured `POE2-OUTPUT-BUDGET` (exit code `1`) without truncating or corrupting JSON, explicit `--out <file>` writes are exempt, and `ground --verify` / `status` exit-code passthrough is fixed (thanks @sdwjh) (#446).
- **Oracle `Entwined Realities` 1.0.1 Very Large radius simulation**: added PoE2 1.0.1 Oracle ascendancy `Entwined Realities` Very Large (1260) jump-radius simulation across a self-retiring live Lua shield (leaves global `jewelRadius` untouched, retires automatically once upstream PoB2 ships the update, and supports the `POB2_DISABLE_ENTWINED_REALITIES_SHIELD=1` opt-out) and the offline passive-tree topology, routing, validation and visualization pipeline; emits a 1-line transparent notice only when the node is allocated and the preview override is active, with strict `1_0` isolation so `0_4`/`0_5` trees stay unaffected (#458).
- The engine pin, Chinese pack and 14-asset release layout are unchanged: PoB2 `v0.27.0` (`fe64d19f`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30` (the Windows unversioned alias zip `pob4agents2-windows-x64.zip` is kept for this release).

## v0.2.23
<!-- announce -->

### 中文

- **引擎升级至 PoB2 `v0.27.0`（数据契约变更）**：内嵌引擎 pin 由 `v0.26.0` 升至 `v0.27.0`（`fe64d19f`，branch `master`），`tree_1_0.lua.gz` 同步为 5,443 节点（100% `stringId`、19 个 `isQuestReward` 任务奖励节点、移除 `37084<->58815` 穿墙边与废弃 Warband 顶层节点）；全链路优先读取新的 `tree_nodes` 双 ABI 并兼容老用户原地升级时残留的旧 `Data/QuestRewards.lua`，不再丢失 19 个剧情天赋节点；同步接入 `Data/Affinities.lua`、`ModBloodmarked`、`RenamedBases_1_0`、`CharmEmpowerments`、`ModRunes.lua` 原生 `limit = 1` 与 `base_deal_no_damage`，更新器收紧 `0.27.x` 次版本升级守卫并拒绝回退到更旧的 `master`（#402 / #416 / #420）。
- **【高度实验性 / Experimental】原生 7 阶段极限模式 `pob2 extreme`**：**该功能为高度实验性（Experimental）功能，会狂爆消耗 Token / 额度，建议仅在额度重置前使用**（`pob2 extreme --help`、启动横幅与 Skill 文档均已醒目提示）。基于单 Daemon 串行 CoW 落地 P0–P6 全流程：首尾 SHA-256 源槽位零污染校验、隔离降级、真实主技能/辅助/单孔符文/天赋挖掘与确定性 7-Gate 否决账本、分档叠装与每档候选 XML 导出（`extreme-base.xml` / `extreme-cand-<tier>.xml` / `veto-ledger.json`）；实跑后修复满 5 辅助原地替换、缺宝石 `nameSpec` 改写、`mainSocketGroup` 校准、孤儿符石/物品与静默早停等问题（#427 / #430 / #439 / #441）。
- **PoE2 1.0 官方中文术语纯度与 Lua 单源**：废除意译许可改为官译零篡改并新增 `pob2 data translate`，补齐 1.0 升华 260/260、基石 38/38、涂油 960/960 与 1,855/1,857 底材；清零 `wegame_runes_gems` 620 条台服字段污染并上线 CI 纯度门禁；Lua 引擎层单源接入国服 1.0 官方词表（Gems 100%、Keystones 100%、Notables 99.3%、Ascendancy 100%）并移除 `zh-CN` 静默台服转简回退；`data translate` 改为直读随包 SSOT（#404 / #406 / #434）。
- **苍白王谕与亲和档位**：锁定 `苍白王谕` / `蒼白君主的號令` 官译与 97/97 词条中译，亲和审计展开全部已解锁档位并复用统一红字闸门，补齐 `data unique` / `ground` 离线查询命中（#428）。
- **共享起点职业天赋变体与 1.0 珠宝半径**：离线树、求解器与分析图按职业和升华解析 `isSwitchable` 变体，活引擎拓扑优先读 `spec.nodes`（修复 `Abyssal Lich`）；珠宝半径改由 `tree_1_0.lua.gz` 校准（修正偏大 1.43× 的旧半径），并新增零网络天赋树可视化底座（单文件交互 HTML / SVG 与离线 PoB2DB 编解码）（#405 / #410）。
- **做装与装备数据护栏**：1.0 三服剪贴板线性解析（换界石、`Grants Skill`、`Ctrl+Alt+C`、内联区间）与 `Astrid's Creativity` / `Serle's Triumph` 合法性修复；下线 6 个已移除预兆、`Greater` 通货地板校准至 44、解封 `Mageblood`；暗金专属 `*Verisium*` 底材全链路拦截与机制卡同步；清理 499 件暗金历史词缀泄漏并保留多变体暗金；统一 EN/TW/CN 多层底材前缀剥离（#407 / #415 / #416 / #417）。
- **核心求解器、导出与稳定性**：修复 `items --full` 等 Markdown 丢失 `{enchant}` / `{rune}` 行、`fix-gaps` 假绿灯、`spirit` 误荐 `Archmage`、`tree weapon-set` 越界与剪枝保护承重桥/活跃机制节点，以及 `export --xml` 16K 截断；统一 `CLEAR` / `BLOCKED` / `ACKNOWLEDGED` / `AUTONOMOUS` 红字闸门状态机与通用自退役 `baseFlags` 探针；`what-if config --set` 影子覆写与 JSON 脱敏；修复 `getCachedJson` 瞬态分类、`BridgePool` 独占关闭、`xml_splice` 安全拼接、`H.with_batch_gc` 批 GC 与 650 MiB 空闲 RSS 回收（#419 / #422 / #429 / #435）。
- **WeGame/d2core 与导入体验**：修复升华 `VariantOverride` 漏导与中文多行词缀裂行、解封 `pob.codes`、补齐保真闸门与 `[stale-pre-1.0-build]` 预警、`poe2db` 重复技能组清洗与 `WS3` 精魂负值自愈；新增单次导入分诊 `pob2 load --intake`（5.5 KB stdout 预算）与 `pob2 diagnose --include <sections>` 分段投影（#423 / #437）。
- **市集与推荐**：完成 `@pob4agents/market` 全链路收口（双繁中本地化对齐、极性过滤、Guest 降级与 CF 错误分类、CX realm 隔离缓存）；`trade recommend` 接入加权排序并并行拉取 league / 元数据；国服 `poe.game.qq.com` 网关自动剥离顶层 `sort` 键防 HTTP 400（致谢 @sdwjh）（#425 / #431）。
- **性能、包结构与工具链**：CLI 惰性路由与 `--version` / `--help` 短路、内置 SSOT 免运行期 Zod 解析、`tree_1_0` 版本键 V8 图缓存；`instill rank` 跳过 `BuildAllDependsAndPaths` 走轻量批打分（864 大点 6,880 项 0 漂移，耗时 -55.8%、峰值内存 -68.3%）；抽离 `@pob4agents/game-store`、`build-import`、`market` 包；新增每日/每周上游 Canary 探针工作流；`SKILL.md` 新增「不猜 BD」红线与面板偏差定位四步法，并修复 YAML frontmatter `description` 引号（致谢 @sdwjh）（#408 / #411 / #412 / #413 / #414 / #426 / #432 / #435 / #436 / #441 / #442）。
- 汉化包不变：`PobTools-zh` `v1.8.17` / `data-30`。资产维持 14 项（Windows 无版本别名包 `pob4agents2-windows-x64.zip` 本版继续保留）。

### English

- **Engine upgraded to PoB2 `v0.27.0` (data-contract change)**: the bundled engine pin moves from `v0.26.0` to `v0.27.0` (`fe64d19f`, branch `master`) and `tree_1_0.lua.gz` is synced to 5,443 nodes (100% `stringId`, 19 `isQuestReward` quest-reward nodes, the `37084<->58815` wall-crossing edge and the retired top-level Warband node removed). Every consumer now prefers the new `tree_nodes` dual-ABI path and tolerates a stale `Data/QuestRewards.lua` left behind by an in-place upgrade, so the 19 quest-reward passive nodes are no longer dropped; `Data/Affinities.lua`, `ModBloodmarked`, `RenamedBases_1_0`, `CharmEmpowerments`, native `ModRunes.lua` `limit = 1` and `base_deal_no_damage` are wired in, the updater tightens its `0.27.x` minor-upgrade guard and refuses downgrades to an older `master` (#402 / #416 / #420).
- **【Highly Experimental】 native 7-phase `pob2 extreme` mode**: **this is a highly experimental feature that burns Tokens / quota aggressively, so use it only right before a quota reset** (flagged in `pob2 extreme --help`, the startup banner and the Skill docs). Built on a single-daemon serial copy-on-write pipeline covering P0–P6: SHA-256 source-slot zero-pollution checks at both ends, isolated degradation, real main-skill/support/single-socket-rune/tree-mining steps with a deterministic 7-Gate veto ledger, tiered gear stacking and per-tier XML exports (`extreme-base.xml` / `extreme-cand-<tier>.xml` / `veto-ledger.json`); post-run hardening fixed full 5-support in-place replacement, `nameSpec` rewrites of missing gems, `mainSocketGroup` calibration, orphan runes/items and silent early stops (#427 / #430 / #439 / #441).
- **PoE2 1.0 official Chinese terminology purity and Lua single source**: replaced free translation with zero-tampering official names and added `pob2 data translate`, backfilled 1.0 ascendancies 260/260, keystones 38/38, oils 960/960 and 1,855/1,857 base types; purged 620 TW-field pollution rows in `wegame_runes_gems` with CI purity gates; the Lua engine reads the official CN 1.0 vocabulary from a single source (Gems 100%, Keystones 100%, Notables 99.3%, Ascendancy 100%) and the silent TW-to-CN fallback is removed; `data translate` now loads the bundled SSOT directly (#404 / #406 / #434).
- **Pale Sovereign's Demand and affinity tiers**: locked the official CN/TW names plus 97/97 localized affinities, the affinity audit expands every unlocked tier and reuses the unified red-text gate, and `data unique` / `ground` offline lookups hit (#428).
- **Shared-start class passive variants and 1.0 jewel radius**: offline trees, solvers and analysis graphs resolve `isSwitchable` variants per class and ascendancy while live topology reads `spec.nodes` first (fixing `Abyssal Lich`); jewel radius is calibrated from `tree_1_0.lua.gz` (correcting the 1.43× oversized legacy radius), and a zero-network tree-visualization base (single-file interactive HTML/SVG plus offline PoB2DB codec) is added (#405 / #410).
- **Crafting and item-data guardrails**: linear trilingual 1.0 clipboard parsing (waystones, `Grants Skill`, `Ctrl+Alt+C`, inline ranges) and `Astrid's Creativity` / `Serle's Triumph` legality fixes; retired 6 removed omens, calibrated the `Greater` currency floor to 44 and unblocked `Mageblood`; unique-only `*Verisium*` base guardrails across the stack with mechanics cards synced; cleaned historical affix leakage across 499 uniques while keeping multi-variant uniques; unified EN/TW/CN stacked base-prefix stripping (#407 / #415 / #416 / #417).
- **Core solvers, export and stability**: fixed Markdown losing `{enchant}` / `{rune}` rows in `items --full`, the `fix-gaps` false green light, `spirit` recommending `Archmage` wrongly, out-of-range `tree weapon-set`, pruning protections for load-bearing bridges and live mechanic nodes, and the 16K `export --xml` truncation; unified the `CLEAR` / `BLOCKED` / `ACKNOWLEDGED` / `AUTONOMOUS` red-text gate state machine and the self-retiring `baseFlags` probe; shadow `what-if config --set` overrides with JSON redaction; fixed `getCachedJson` transient classification, `BridgePool` exclusive/close waiters, safe `xml_splice` splicing, batched `H.with_batch_gc` GC and idle 650 MiB RSS recycling (#419 / #422 / #429 / #435).
- **WeGame/d2core and import flow**: fixed ascendancy `VariantOverride` drops and multi-line Chinese affix splitting, unblocked `pob.codes`, added the fidelity gate and `[stale-pre-1.0-build]` warning, deduplicated `poe2db` skill groups and self-healed negative `WS3` spirit; added single-shot `pob2 load --intake` (5.5 KB stdout budget) and `pob2 diagnose --include <sections>` composite triage (#423 / #437).
- **Market and recommendations**: completed `@pob4agents/market` (dual-Traditional-Chinese localization alignment, polarity filters, Guest degradation and CF error classes, realm-isolated CX cache); `trade recommend` now uses weighted ranking and fetches league metadata in parallel; the CN `poe.game.qq.com` gateway strips the top-level `sort` key to avoid HTTP 400 (thanks @sdwjh) (#425 / #431).
- **Performance, package layout and tooling**: lazy CLI routing with `--version` / `--help` short-circuits, runtime-Zod-free bundled SSOT parsing and a version-keyed v8 `tree_1_0` graph cache; `instill rank` skips `BuildAllDependsAndPaths` via light scoring (864 notables, 6,880 items, zero drift, -55.8% time, -68.3% peak memory); extracted `@pob4agents/game-store`, `build-import` and `market` packages; added the daily/weekly upstream Canary workflow; added the "don't guess the build" guardrail and deviation-localization method to `SKILL.md` and quoted its YAML frontmatter `description` (thanks @sdwjh) (#408 / #411 / #412 / #413 / #414 / #426 / #432 / #435 / #436 / #441 / #442).
- The Chinese pack is unchanged: `PobTools-zh` `v1.8.17` / `data-30`. The 14-asset layout is kept, including the Windows unversioned alias zip `pob4agents2-windows-x64.zip` for this release.

## v0.2.22
<!-- announce -->

### 中文

- **Breaking Change**：`pob2 relic plan` 在未传入 `--pool` 时不再使用本地假设池排盘，仅返回 Trade2 立即购买（`securable`）搜索链接与查询载荷。
- **下线预告**：本版已先移出 4 个 POSIX 无版本别名包（发版资产由 `18` 精简至 `14`，非 Windows 包同时移除 `koffi.node` 与废弃 `CpuWorkerPool`）；**Windows 无版本别名包（`pob4agents2-windows-x64.zip`）将于下一版本（`14 -> 13`）正式移出**，请改用带版本号资产（`pob4agents2-v<ver>-windows-x64.zip`）、官方安装脚本或 Scoop。
- **PoE2 1.0 装备词缀池与做装修复（#393 / #395）**：`data-pipeline` 新增 PoB2 `Data/ModItem.lua` 对账补齐 26 类底材 364 条 PoE2 1.0 缺失常规前后缀（含单手锤/双手锤/剑/护身符 `+X to Maximum Rage` 等）；修复 `pob2 item inspect` 与做装求解器未知词缀跨池判边、空槽封顶及暗金装 `0P/0S` `Unique Modifiers` 展示；`ModItem.lua` 零权重补录目标在 `craft odds` / `plan` / `plan-v2` 中诚实降级为 `unmeasured` 并透出 `[UNMEASURED_TARGET_WEIGHT]` 说明。
- **知识卡时效清零（#398）**：在 `schema` / `game-data` / `data-pipeline` 接入可选公历 ISO 日期字段 `review_date`，为全部 66 张内置机制卡补齐 `review_date: "2026-12-19"`，`pob2 knowledge status` 的 `unknownAge` 由 `66` 清零至 `0`。
- **CLI / MCP / Skill 体验与边界修复（#363 / #364 / #365 / #369 / #372 / #378 / #387）**：
  - 物品与宝石品质上限统一收口至 `50%`，MCP 补齐 WS3/`set3` 支持与环境变量隔离，Skill 瘦身并清除过期 `0.5.5` 文案；
  - `tree_diff` 补齐 `<WeaponSet3>` / `allocMode=3` 对比，`tablet inspect` 接入跨游戏拦截与剪贴板脱敏，`tree route` 补全幂等/武器大师边界与 `--validate` 退出码，`relic` 求解器加入同构折叠与节点上限防卡死；
  - `pob2 data gem` 改为精确 > 前缀 > 子串稳定排序（解决 `Spark --limit 2` 等碰撞），`pob2 data companion` 无引擎警告改印真实 CLI flags，`pob2 craft plan-v2` / `next-v2` 对高价 `min_clicks` 路线补充性价比提示；
  - Skill 安装与刷新不再在目录中留 `.bak`（用户自改备份至 `<runtime>/backups/skills/<time>/`），`--offline` / `POB2_OFFLINE=1` 跳过技能检查与升级提示，升级提示精简为 stderr 单行指引；`what-if` / `craft` / `--bricks-file` 越界与损坏参数统一返回 `POE2-INVALID-ARGS`，`setup --all` 遇不安全目标全量回滚零写入。
- **发布包完整性、更新器与 GitCode 镜像加固（#362 / #367 / #374 / #376 / #381 / #386 / #394 / #396）**：Release 压缩包新增闭合文件清单 `sea-files.txt` 并在打包与安装解包双向校验；发版 CI 对全部平台 SEA 二进制执行 `sea-e2e`；SEA 代码缓存隔离 `NODE_OPTIONS`；更新全程持有并每分钟续租引擎锁；GitCode 发版后短时 HTTP 403 自动等待重试（每 20s 最多 8 分钟）并修正 4 份 README 的 macOS/Linux 镜像安装命令。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- **Breaking Change**: `pob2 relic plan` without `--pool` no longer runs local packing against a synthetic pool and now returns only Trade2 Instant Buyout (`securable`) search links and query payloads.
- **Deprecation Notice**: This release trims 4 POSIX unversioned alias tarballs (reducing release assets from `18` to `14`, and removing `koffi.node` on non-Windows plus the retired `CpuWorkerPool`); the **Windows unversioned alias zip (`pob4agents2-windows-x64.zip`) will be removed in the next release (`14 -> 13`)** — please switch to versioned archives (`pob4agents2-v<ver>-windows-x64.zip`), the official installer scripts, or Scoop.
- **PoE2 1.0 affix pools & crafting fixes (#393 / #395)**: `data-pipeline` reconciles PoB2 `Data/ModItem.lua` to backfill 364 missing PoE2 1.0 regular affixes across 26 base classes (including `+X to Maximum Rage` on maces/swords/amulets); fixed `pob2 item inspect` and solver open-slot caps, cross-pool side lookup, and `0P/0S` `Unique Modifiers` display for uniques; zero-weight `ModItem.lua` targets now degrade honestly to `unmeasured` with `[UNMEASURED_TARGET_WEIGHT]` across `craft odds` / `plan` / `plan-v2`.
- **Knowledge card review dates (#398)**: wired optional Gregorian ISO `review_date` across `schema`, `game-data`, and `data-pipeline`, and backfilled `review_date: "2026-12-19"` on all 66 bundled mechanics cards (`pob2 knowledge status` `unknownAge` drops from `66` to `0`).
- **CLI, MCP, and skill improvements (#363 / #364 / #365 / #369 / #372 / #378 / #387)**:
  - Unified item and gem quality caps to `50%`, added MCP WS3/`set3` support and env isolation, slimmed skill docs and removed stale `0.5.5` copy;
  - Added `<WeaponSet3>` / `allocMode=3` support in `tree_diff`, cross-game blocking and clipboard redaction in `tablet inspect`, `tree route` idempotency/Master-at-Arms guards and `--validate` exit codes, and isomorphism folding + node cap in the relic solver;
  - Fixed `pob2 data gem` ranking (exact > prefix > substring), `pob2 data companion` missing-engine warning flags, and added a cost-efficiency note for high-cost `min_clicks` routes in `craft plan-v2` / `next-v2`;
  - Skill install/refresh no longer writes `.bak` files in place (user edits back up under `<runtime>/backups/skills/<time>/`), `--offline` / `POB2_OFFLINE=1` skips skill and upgrade checks, upgrade hints emit a single stderr line, out-of-range `what-if` / `craft` / `--bricks-file` inputs return `POE2-INVALID-ARGS`, and `setup --all` rolls back cleanly on unsafe targets.
- **Release integrity, updater & GitCode mirror hardening (#362 / #367 / #374 / #376 / #381 / #386 / #394 / #396)**: closed archive file list `sea-files.txt` verified at pack and install time; all release binaries verified by `sea-e2e` before packing; `NODE_OPTIONS` isolated from SEA code cache; updater holds and renews the engine lock every minute; GitCode post-release HTTP 403 auto-retries (every 20s up to 8 min) and macOS/Linux mirror install commands fixed across all 4 READMEs.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.21
<!-- announce -->

### 中文

- 新增免 Daemon 的多武器组约束排树与校验命令 `pob2 tree route`：支持 `--class` / `--ascendancy` / `--from` / `--shared` / `--ws1` / `--ws2` / `--ws3` / `--ws-cap` / `--forbid` / `--auto-promote-bridges` / `--validate` / `--xml-snippet`、多阶段 `--spec`、`--live` 与 `--apply` / `--active-spec`，主树与升华子图各自连通，武器组严格禁止跨组串扰与禁用节点，万兵之主 3 套自动遵守 30 点上限。
- 升级 `pob2 tree steiner`：支持内置 `tree_1_0.lua.gz` 离线 `--from <ids|class>`、`--forbid`、`--weapon-set-eligible` 与批量 `--spec`，并修复 live 默认 Markdown 未打印 `addedNodeIds` 与 `unreachableTargets` 的问题。
- `[tree-disconnected]` 告警正文直接列出被精确丢弃的节点 ID（前 20 个 + 超出计数）及 `WS1` / `WS2` / `WS3` 分布；新增 `<15ms` 免 Daemon 的 `pob2 data tree --id <id1,id2,...> [--neighbors]` 节点批量反查（含武器组资格、中译与无向邻居）。
- 支持原子批量应用整套天赋树：`tree route --apply`（含多 `--spec` 与 `--active-spec`）与 `what-if apply` 单 spec `tree.replace` 全量 XML 回滚，`DAEMON_PROTOCOL_VERSION` 升至 `5`。
- 同步更新 `poe2/skill/SKILL.md`、`references/audit-and-whatif.md` 与 `docs/guides/commands.md`。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- Added the daemon-free multi-weapon-set constrained tree router and validator `pob2 tree route`: `--class` / `--ascendancy` / `--from` / `--shared` / `--ws1` / `--ws2` / `--ws3` / `--ws-cap` / `--forbid` / `--auto-promote-bridges` / `--validate` / `--xml-snippet`, multi-phase `--spec`, `--live` and `--apply` / `--active-spec`; the main tree and ascendancy subgraphs each stay connected, weapon sets are strictly blocked from cross-set leakage and forbidden nodes, and Master at Arms 3-set builds automatically respect the 30-point cap.
- Upgraded `pob2 tree steiner` with offline `--from <ids|class>` against the bundled `tree_1_0.lua.gz`, `--forbid`, `--weapon-set-eligible` and batch `--spec`, and fixed live default Markdown omitting `addedNodeIds` and `unreachableTargets`.
- The `[tree-disconnected]` warning body now prints the exact dropped node IDs (first 20 plus an overflow count) and their `WS1` / `WS2` / `WS3` distribution; added a `<15ms` daemon-free `pob2 data tree --id <id1,id2,...> [--neighbors]` batch node lookup with weapon-set eligibility, Chinese names and undirected neighbours.
- Atomic whole-tree batch apply: `tree route --apply` (with multiple `--spec` and `--active-spec`) and `what-if apply` single-spec `tree.replace` with full XML rollback; `DAEMON_PROTOCOL_VERSION` bumps to `5`.
- Updated `poe2/skill/SKILL.md`, `references/audit-and-whatif.md` and `docs/guides/commands.md`.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.20
<!-- announce -->

### 中文

- 新增 PoE2 1.0 暗影黑暗（Darkness）与怒火（Rage）/ 勇气（Valour）情绪池冲突全链路护栏：L0 规则真源（`schema` + `core/guardrails/emotion_conflict*`）覆盖情绪池互斥、`Embrace the Night`（Nightguard）与假阳性排除、`Inner Rage` 转化桥接分类、6 个主动产怒火技能、含 `Medved's Felling` 在内的产怒火辅助、15 条 1.0 Trade2 产怒火 stat 与线性双语 / 百分比怒火回复匹配。
- 新增 `Heart of the Well`（泉井之心）1.0 双路径索引：`mechanics_facts.json` 第 66 张 1.0 机制卡（5 条真引擎探针 + 中文别名 + `skill/references/` 说明），并运行期展开 `Generated.lua` / `ModVeiled.lua` 73 条 `Heart of the Well` 词缀与 `poe2db_reference.json.gz` 离线兜底（主译名「泉井之心」）。
- `diagnose` / `audit` 零额外 RPC 接通真实 1.0 被动树与活跃玩家装备/珠宝（仅药剂/护符槽判 `active === false`，`Meginord's Girdle` 按 `Str >= 200` 分层预警）并同步 CLI / MCP 输出；`skills supports` 与 `trade`（`link` / `search` / `recommend`）在纯 TS 层自动过滤/标红产怒火项并提供 `--include-rage`，`status.option = "securable"` 仍硬锁。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- Added full-stack PoE2 1.0 Darkness vs Rage / Valour emotion-pool conflict guardrails: an L0 rule source of truth (`schema` + `core/guardrails/emotion_conflict*`) covering pool mutual exclusion, `Embrace the Night` (Nightguard) and false-positive exclusion, `Inner Rage` conversion-bridge classification, 6 active rage-generating skills, rage-generating supports including `Medved's Felling`, 15 PoE2 1.0 Trade2 rage stats and linear bilingual / percent rage-recovery matching.
- Added the dual-path `Heart of the Well` (泉井之心) PoE2 1.0 index: the 66th 1.0 mechanics card in `mechanics_facts.json` (5 real-engine probes, Chinese alias and a `skill/references/` note), plus runtime expansion of 73 `Heart of the Well` modifiers from `Generated.lua` / `ModVeiled.lua` with an offline `poe2db_reference.json.gz` fallback.
- `diagnose` / `audit` now connect the real 1.0 passive tree and active player gear/jewels with zero extra RPC (only flask/charm slots are checked for `active === false`, and `Meginord's Girdle` warns in tiers at `Str >= 200`), projected through CLI and MCP; `skills supports` and `trade` (`link` / `search` / `recommend`) filter or flag rage-generating entries in the pure TS layer with `--include-rage`, while `status.option = "securable"` stays hard-locked.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.19
<!-- announce -->

### 中文

- 新增 PoE2 骑士升华侍从（`Summon Squire`）Phase 1 导入与检视支持：暗黑核 `d2core` 多变体 6 槽 `squireGear` 与多主动技能组完整导入；国服 WeGame `AscendancySkills`「召唤侍从」嵌套技能无损还原，含 CN/TW 别名与缺失装备显式提示；`poe.ninja` 与 PoB2 XML 往返及降级提示。
- 侍从装备以独立非激活 `[Squire]` `<ItemSet>` 零污染存储；`pob2 items --squire` 与 `load` / `items` / `skills` / `summary` / `diagnose` / `audit` 均可展示（含盾/双手招架 AI 防御循环轻提示与 Phase 1 未独立建模 DPS 的诚实提示）；`sets` / `switch-set` 防误切隔离。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- Added PoE2 Knight ascendancy Summon Squire (Phase 1) import and inspection: full `d2core` multi-variant 6-slot `squireGear` with multi-active-skill-group import; lossless WeGame `AscendancySkills` "召唤侍从" nested-skill restore with CN/TW aliases and explicit missing-gear notices; `poe.ninja` and PoB2 XML round-trips with downgrade hints.
- Squire gear is stored zero-pollution in a separate inactive `[Squire]` `<ItemSet>`; shown by `pob2 items --squire` and `load` / `items` / `skills` / `summary` / `diagnose` / `audit` (with shield/two-hand parry AI defence-loop hints and an honest note that Phase 1 does not model its DPS separately); `sets` / `switch-set` guard against accidental switches.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.18
<!-- announce -->

### 中文

- 统一 `@pob4agents/core` 的 EN/CN/TW 不可变尾行分类（含 PoE2 1.0 `Twice Corrupted` / `双重腐化` / `雙重汙染` 等），跨包复用于 `instill rank --ignore-corrupted`、`clipboard_parser`、`socket_rules`（`applyAnointToAmuletRaw` / `applyRunesToItemRaw`）与 `red_text_rules`，修补 `Twice Corrupted` 项链涂油漏检。
- WeGame 1.0 物品授予技能 `Compose Requiem`（`CrossbowRequiemAmmoPlayer`）补齐 `谱写镇魂曲` / `安魂之奏` 多路径 locale overlay 与离线兜底，消除导入时的 `Unknown gem (active): 谱写镇魂曲` 告警与 `pob2 data gem` 零命中。
- `pob2 trade search` / `trade link` 的 `--stat-filter` 在精确命中 0 条或同 `stat_*` 族多前缀时复用双向同义词表并做线性 O(n) 区间拆分精确解析（如 `最大生命`、`最大生命>=80`、`# 生命上限` 自动折叠到 `explicit.stat_3299347043`），跨族与 `value_option` 冲突仍保持 fail-closed。
- 离线精简快照（`source === "fixture"`）下 `pob2 trade stats` 显式输出 `partialCatalog: true`、`warnings` 与 Markdown 提示，避免误把缺项当成不存在。
- 发版流水线：`release-poe2.yml` 的 Scoop 清单自动更新 job 与 macOS `xcode-27` 安装测试解耦（`needs: [prepare, publish, installer]`），`gh pr merge` 加固为 5 次退避重试、`origin/main` 确定性重建、语义化版本防降级、`CLOSED` 早停与统一触发 GitCode 同步。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- Unified immutable trailing-line classification (including PoE2 1.0 `Twice Corrupted` / `双重腐化` / `雙重汙染`) in `@pob4agents/core` and reused it across `instill rank --ignore-corrupted`, `clipboard_parser`, `socket_rules` (`applyAnointToAmuletRaw` / `applyRunesToItemRaw`) and `red_text_rules`, fixing the missed `Twice Corrupted` amulet anoint detection.
- Added multi-path locale overlays and an offline fallback for the WeGame 1.0 item-granted skill `Compose Requiem` (`CrossbowRequiemAmmoPlayer`, `谱写镇魂曲` / `安魂之奏`), removing the import-time `Unknown gem (active): 谱写镇魂曲` warning and the `pob2 data gem` zero-hit case.
- `--stat-filter` in `pob2 trade search` / `trade link` now reuses the bidirectional synonym table and a linear O(n) range splitter for exact resolution when there is no exact hit or several prefixes in the same `stat_*` family (e.g. `最大生命`, `最大生命>=80`, `# 生命上限` fold to `explicit.stat_3299347043`), while cross-family and `value_option` conflicts stay fail-closed.
- Under the offline slim snapshot (`source === "fixture"`), `pob2 trade stats` now explicitly emits `partialCatalog: true`, `warnings` and a Markdown notice so missing entries are not mistaken for nonexistent ones.
- Release pipeline: the Scoop manifest auto-update job in `release-poe2.yml` is decoupled from the macOS `xcode-27` installer test (`needs: [prepare, publish, installer]`), and `gh pr merge` is hardened with 5 backoff retries, deterministic `origin/main` rebuild, semantic-version downgrade protection, early `CLOSED` exit and unified GitCode sync triggering.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.17
<!-- announce -->

### 中文

- 新增单次 Lua `eval_unallocated_notables` 批算，`tree plan`（2,728ms，覆盖 Near/Mid/Far 消除 5 跳漏扫）与全量 `instill rank`（864 涂油 2,604ms，零前 20 盲砍，新增 `--ignore-corrupted` 标 `[hypothetical]`）共享；修复 `nodePowerMaxDepth` 状态还原与 `TotalDPS` / `CombinedDPS` 口径；`rune rank` 的防具/盾/法器槽未指定 `--metric` 时默认 `TotalEHP`（含 MCP）；补齐 `tree jewel-radar` / `tree weapon-set` Markdown 表格并支持 1.0 武器大师 3 套 `30/30/30`；3 条真引擎 live 测试接入 `ci-ts.yml`（20 文件 65/65 0-skip）。
- `data unique` 接入 `zhToUnique` 897 条、`u.mods` 正文与 `poe2db_reference`，并给 1.0 缺词缀暗金 `trade search` 指引；`data tree` 中文术语扩展并可选运行期 `PobTools-zh` `passives.json` 查表（`怒火` 召回 6 → 77 节点）；批量 `ground -q` 自动紧凑摘要（5 词 37,702 → 9,602 字）并单条隔离 `Haste` / 跨游戏陷阱；`d2core notes` 默认在 12,000 字以内附章节目录并支持 `--full`；国服 `trade stats` 按 `stat_*` 折叠 8 种变体并补中英同义词对齐（`最大生命` 命中 `explicit.stat_3299347043` #1）。
- 热 Daemon 同槽 `committedCode` 幂等快路径（重载 2,927ms → 1.2ms，含 `--force` 与全写路径/非只读 `bridge_rpc` 失效）以及在线 WeGame 常驻指纹化有界缓存（2,115.4ms → 1.8ms）；`diagnose` 数据驱动过滤已选子项的 1.0 多选升华占位父节点出 `[CORE]`、过滤 `<100` 或 `<5% Life` 微弱 ES 混沌预警误报，默认 Markdown 体量降 32.1%。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- A shared single-pass Lua `eval_unallocated_notables` batch powers both `tree plan` (2,728ms, covering Near/Mid/Far with the 5-hop gap closed) and full `instill rank` (864 instills in 2,604ms, no blind top-20 cut, new `--ignore-corrupted` labelled `[hypothetical]`); `nodePowerMaxDepth` state restore and `TotalDPS` / `CombinedDPS` semantics are fixed; `rune rank` defaults armour/shield/focus slots without `--metric` to `TotalEHP` (including MCP); `tree jewel-radar` / `tree weapon-set` gain Markdown tables and 1.0 Weapon Mastery 3-set `30/30/30` support; three real-engine live tests are wired into `ci-ts.yml` (20 files, 65/65, 0 skipped).
- `data unique` uses the 897-entry `zhToUnique`, `u.mods` text and `poe2db_reference`, and points 1.0 mod-less uniques at `trade search`; `data tree` expands Chinese terms and can optionally consult the runtime `PobTools-zh` `passives.json` (`怒火` recall 6 -> 77 nodes); batch `ground -q` auto-compacts summaries (5 terms 37,702 -> 9,602 chars) with per-term isolation for `Haste` / cross-game traps; `d2core notes` stays under 12,000 chars with a section index and adds `--full`; CN `trade stats` folds the 8 `stat_*` variants and aligns Chinese/English synonyms (`最大生命` hits `explicit.stat_3299347043` #1).
- A warm-daemon same-slot `committedCode` idempotent fast path (reload 2,927ms -> 1.2ms, with `--force` and write-path admission/non-read-only `bridge_rpc` invalidation) and a resident fingerprinted bounded online WeGame cache (2,115.4ms -> 1.8ms); `diagnose` data-drives filtering of unselected 1.0 choice-ascendancy placeholder parents out of `[CORE]`, drops `<100` / `<5% Life` micro-ES chaos-warning noise, and shrinks default Markdown output by 32.1%.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.16
<!-- announce -->

### 中文

- `pob2 update`、`pob2 setup --refresh-existing` 与 `install-poe2.ps1` / `install-poe2.sh` 升级后会自动同步刷新本机已部署的非软链 `pob2` Skill 副本，避免旧版技能文档残留。
- 修复 `trade link` / `trade recommend --slot` 对黄装全槽的静默崩盘：`trade_kernel.lua` 兼容 PoB2 0.26.0 裸 Lua table 并补齐 `captured_err`，`LONG_RPC_METHODS` 与 `timeoutMs` 全链路透传，`recommend` 补上候选升级表与 `luaEvaluated` 诚实告警。
- 修复 `pob2 ablate` 四连环崩盘：正确解包 `WhatIfMetricDelta`、兼容 `group.gems`、`FullDPS=0` 时回退 `CombinedDPS`，并用 `eval_node_paths mode="remove"` 批量卸点（191 个节点由 109s 压至 804ms）。
- `what-if` 支持主技能切换（`mainSocketGroup` / `mainActiveSkill`）与 `--set3`、1.0 `Weapon 1/2 Set 3` 槽位；WeGame 1.0 选项授予技能（如 `Sand of the Dunes` #30726）去重并默认挑选主技能；修复 `pob2 compare ref` 命名槽位。
- `pob2 skills supports` 改用 PoB2 原生轻量 `calcs.getMiscCalculator`（230 颗辅助由 24.4s 超时压至 791ms，提速 34.5 倍，误差 0.0000），加入跨组非 FullDPS 保护、`LONG_RPC_METHODS` / `timeoutMs` 透传与按技能标签相关度预排截断，并把 `ablate_live_engine.test.js` 接入 CI live 清单。
- 补齐 Skill 自动刷新闭环：人类模式启动期检测全局 Skill 漂移并同步刷新，Scoop `bucket/pob2.json` 增加 `post_install` / `pre_install` 自动刷新钩子，安装脚本自身也新增回归自检；README 与 `SKILL.md` 补充 PoE2 实测机制库 Cookbook（`cookbook.moulei.win`）入口与投稿触发规则（`pob2 cookbook draft` 生成预填确认链接），并在 `cookbook` / `ground` / `knowledge` 输出中加入发现提示。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- `pob2 update`, `pob2 setup --refresh-existing` and `install-poe2.ps1` / `install-poe2.sh` now auto-refresh deployed non-symlinked `pob2` Skill copies after upgrading, so stale skill docs do not linger.
- Fixed the silent crash of `trade link` / `trade recommend --slot` on every rare slot: `trade_kernel.lua` tolerates PoB2 0.26.0 bare Lua tables and `captured_err`, `LONG_RPC_METHODS` and `timeoutMs` pass through end to end, and `recommend` gains a candidate upgrade table plus the honest `luaEvaluated` warning.
- Fixed four chained `pob2 ablate` crashes: correct `WhatIfMetricDelta` unpacking, `group.gems` lookup, `FullDPS=0` falling back to `CombinedDPS`, and `eval_node_paths mode="remove"` batch removal (191 nodes cut from 109s to 804ms).
- `what-if` now supports main skill switching (`mainSocketGroup` / `mainActiveSkill`) with `--set3` and 1.0 `Weapon 1/2 Set 3` slots; WeGame 1.0 option-granted skills (such as `Sand of the Dunes` #30726) are deduplicated with a default main skill pick; `pob2 compare ref` named slots are fixed.
- `pob2 skills supports` moves to PoB2's native lightweight `calcs.getMiscCalculator` (230 supports cut from a 24.4s timeout to 791ms, 34.5x faster, 0.0000 error), adds cross-group non-FullDPS protection, `LONG_RPC_METHODS` / `timeoutMs` passthrough and tag-relevance pre-ranking truncation, and wires `ablate_live_engine.test.js` into the CI live list.
- Completed the Skill auto-refresh loop: human-mode startup detects and refreshes drifted global Skill deployments, the Scoop manifest `bucket/pob2.json` gains `post_install` / `pre_install` refresh hooks, and the installers gain their own regression self-tests; READMEs and `SKILL.md` surface the PoE2 in-game-verified Mechanics Cookbook (`cookbook.moulei.win`) with a contribution trigger rule (`pob2 cookbook draft` generates a pre-filled link), and `cookbook` / `ground` / `knowledge` output adds discovery hints.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.15
<!-- announce -->

### 中文

- 新增通用 Trade2 `stat|option` 复合词缀与嵌套 `value.option` 筛选底座：`pob2 trade stats <query>` 离线/缓存双语查表（标量 ID、`stat|option` 复合 ID、`value.option` 条目，可加 `@option` 简写）；`trade search` / `trade link` 支持可重复 `--stat-filter`（复合 ID、`@option` 简写、数值区间或双语查表，未命中或歧义时 fail-closed 给出候选）、`--stat-group and|count|not`、`--stat-min-match` 与 `--no-slot-mods`，暗金槽位默认自动附带 100% 精确显式选项词缀，全程硬锁 `securable`。
- 加入 PoE2 1.0 苍白王谕（`Pale Sovereign's Demand`）97 条官方亲和系统：新增离线 SSOT 资产 `affinity_catalog.json.gz` 与三服 `trade2_meta` 的 97 条复合词缀（`manifest.json` 为 32 Lua / 16 data / 48 项）；`pob2 item inspect` 支持 EN/CN/TW 亲和识别（消除 `[T1 unknown]`）与在线 `--slot` 构筑摘要；`diagnose` / `audit` 增加零额外开销的全身激活装备 Tag 计件（含 WS2 `Weapon 1/2 Swap` 与 WS3 `Weapon 1/2 Set 3`，单件每 Tag 至多 +1）、3/5/7 档解锁与构筑冲突预警（`Rakiata's Flow`、`Original Sin`、`Primal Hunger`、`Chaos Inoculation`）。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- New generic Trade2 `stat|option` compound and nested `value.option` filtering foundation: `pob2 trade stats <query>` does an offline/cached bilingual stat lookup (scalar IDs, `stat|option` compound IDs, `value.option` entries, addressable with the `@option` shorthand); `trade search` / `trade link` accept repeatable `--stat-filter` (compound IDs, `@option` shorthands, value bounds or bilingual text, failing closed with up to 5 candidates when unmatched or ambiguous), `--stat-group and|count|not`, `--stat-min-match` and `--no-slot-mods`, and unique slots automatically attach 100% exact-matched explicit option stats, with `securable` still hard-locked.
- Added the PoE2 1.0 Pale Sovereign's Demand 97-Affinity system: a new offline `affinity_catalog.json.gz` SSOT asset and the 97 compound stats in all three realms' `trade2_meta` (`manifest.json` at 32 Lua / 16 data / 48 entries); `pob2 item inspect` recognizes EN/CN/TW affinities (no more `[T1 unknown]`) plus an online `--slot` build summary, and `diagnose` / `audit` gain zero-extra-cost active-gear Tag counting across the whole build (including WS2 `Weapon 1/2 Swap` and WS3 `Weapon 1/2 Set 3`, at most +1 per Tag per item), 3/5/7-tier unlock tracking and build conflict warnings (`Rakiata's Flow`, `Original Sin`, `Primal Hunger`, `Chaos Inoculation`).
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.14
<!-- announce -->

### 中文

- `trade link` / `trade search` / `trade recommend` 不再默认强锁 `exalted` 币种：新增 `--currency any|exalted|chaos|divine`，省略 `--currency` 时保持查询里的 `price.option`（`--query` 同时接受 `{ query, sort }` 与裸内部对象并保留 `value.option` / filter），`--currency any` 清掉 `price.option`，`status.option = "securable"` 仍硬锁。
- `trade search/link --slot <UniqueJewel>` 读 Daemon 的暗金名与基底并按 `--realm` 双语本地化，无 Daemon 时给出明确的类别锁定链接；Trade2 请求新增 HTTP 429 有界退避重试与 `X-Rate-Limit-*-State` 兜底解析。
- `item inspect` 剥离 EN/CN/TW 的 `Runic Ward:` 防御头泄漏；修复 `{desecrated}` 普通池误判，合法腐化 `Omen of Putrefaction`（6/6 全渎灵）稀有装豁免；合成 PoB2 `Data/Skills/other.lua` 引擎独有的 `Triggered*Player` 武器触发技能（如 `Crater` / 陨坑 L18 + 5 辅助），消除 WeGame `load` 的 `Unknown gem (active)` 误报并接入 `pob2 data gem`。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- `trade link` / `trade search` / `trade recommend` no longer hard-lock `exalted` by default: new `--currency any|exalted|chaos|divine`; omitting `--currency` keeps any `price.option` in the query (`--query` accepts both `{ query, sort }` and the bare inner object and preserves `value.option` / filters), `--currency any` clears `price.option`, and `status.option = "securable"` stays hard-locked.
- `trade search/link --slot <UniqueJewel>` reads the daemon's unique name and base and localizes them for `--realm`, emitting an explicit category-locked link without a daemon; Trade2 requests gain bounded HTTP 429 backoff retry and `X-Rate-Limit-*-State` fallback parsing.
- `item inspect` strips the EN/CN/TW `Runic Ward:` defence header leak, fixes the `{desecrated}` normal-pool misclassification and exempts legitimately desecrated `Omen of Putrefaction` (6/6 full-desecrated) rares, and synthesizes engine-only `Triggered*Player` weapon trigger skills from PoB2 `Data/Skills/other.lua` (for example `Crater` L18 + 5 supports), removing the WeGame `load` `Unknown gem (active)` false warning and wiring them into `pob2 data gem`.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.13
<!-- announce -->

### 中文

- 新增离线辅助宝石匹配：`pob2 data supports "<技能>"` 复用 PoB2 `CalcTools` RPN 与有界 `addSkillTypes` 不动点求解子技能可用辅助，支持 `--part` / `--only-part` / `--all-parts` / `--exclude-part` / `--require-type` / `--lineage` / `--tier` / `--family` / `--with-supports` / `--include-unobtainable`，并可用 `--by "<辅助>"` 反向查询它挂到哪些技能。
- 新增实时辅助宝石排名：`pob2 skills supports` 走守护进程零残留 CoW 批量试算（红字门控，普通优先分层候选池最多 400 颗），按同组 `gemFamily` 与全构筑 Lineage / 精魂唯一性约束，标出 `[Spirit Overflow]` 与零增益 / 零 EHP 提示，并校验回滚后零漂移。
- 修复 `unique_rank_kernel` 的确定性隐患：按稳定排序键排序候选、档位扫描不再受 `pairs` 迭代顺序影响、NaN 差值归零；新增两张 1.0 机制卡（物品稀有度 IIR 影响通货掉落 / 负 IIR 刷白装基底；丝克玛试炼荣誉抗性 75% 软上限与 90% 硬上限、1.0 Ward 命中扣荣誉、Zarokh 圣物数量）。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- New offline support-gem matcher: `pob2 data supports "<skill>"` reuses PoB2 `CalcTools` RPN with a bounded `addSkillTypes` fixed point to list supports usable by each sub-skill, accepting `--part` / `--only-part` / `--all-parts` / `--exclude-part` / `--require-type` / `--lineage` / `--tier` / `--family` / `--with-supports` / `--include-unobtainable`, plus `--by "<support>"` for the reverse lookup.
- New live support-gem ranking: `pob2 skills supports` runs zero-residue CoW batch evaluations through the daemon (behind the red-text gate, normal-first stratified pool up to 400), enforces same-group `gemFamily` and build-wide Lineage / Spirit uniqueness, flags `[Spirit Overflow]` with zero-gain / zero-EHP notes, and verifies zero post-restore drift.
- Hardened `unique_rank_kernel` determinism: candidates are now sorted by a stable sort key so slot scans no longer depend on `pairs` iteration order, and NaN deltas collapse to zero; added two 1.0 fact cards (Item Rarity IIR scaling currency drops / negative IIR normal base farming; Trial of the Sekhemas Honour Resistance 75% soft / 90% hard cap, 1.0 Ward hits causing Honour loss, Zarokh relic quantity).
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.12
<!-- announce -->

### 中文

- `pob2 data gem` 默认过滤 89 颗 PoE2 1.0 已移除 / 不可获取的宝石残留（83 颗非血脉 `Tier=0` 旧辅助，加 6 颗 PoB2 `v0.26.0` 穿透绝版项 `Brutus' Brain`、`Catha's Brilliance`、`Alignment I`、`Alignment II`、`Refutation`、`Catharsis`）；命中的条目在 JSON / Markdown 输出中显式标注 `[1.0已移除/不可获取]`，新增 `--include-unobtainable` 显式开关可连同标注一起包含它们。全部活血脉辅助、`Tier=0` 主动技能与老构筑导入兼容保持不变。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- `pob2 data gem` now filters 89 PoE2 1.0 removed / unobtainable gem leftovers by default (83 non-Vaal `Tier=0` legacy supports plus the 6 PoB2 `v0.26.0` penetration remnants `Brutus' Brain`, `Catha's Brilliance`, `Alignment I`, `Alignment II`, `Refutation`, `Catharsis`); affected entries carry an explicit `[1.0已移除/不可获取]` label in JSON / Markdown output, and the new `--include-unobtainable` switch opts them back in with labels. Every live Bloodline support, `Tier=0` active skill and legacy build import stays unchanged.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.11
<!-- announce -->

### 中文

- 官方 SoulCores 元数据轻映射表：新增可复现管线命令 `sync-soul-cores`（严格以 GGG 官方游戏数据导出 `RePoE2 base_items.min.json` 为上游，并与 PoB2 `v0.26.0` `Data/ModRunes.lua` 1:1 交叉校验含 `Legacy of Mjölner -> Legacy of Mjolner` 变音符归一化），在 `rune_instill_catalog.json.gz` 落地 `soul_core_metadata_to_en`（`318/318` 符文/灵魂核心/雕像满覆），接入 `pnpm data-pipeline` 离线漂移门禁与 `GameDataStore -> d2core` 运行时消费链。

- 新增暗黑核（`d2core.com`）PoE2 构筑导入：`pob2 load` / `pob2 import` 支持 `/poe2/planner?bd=<id>[&var=N]` 链接，含 URL 解析、CloudBase 客户端、富文本与多形态变体 XML 转换、装备/技能/天赋/珠宝条目与物品授予技能等级传播，跳过隐藏底材属性并修正技能预算。
- 新增 `pob2 notes <d2core_url>` 免引擎直读全量附注与默认评论区，支持 `--var <N>`、`--no-comments`、`--section <id>`；`poe2/` 技能与命令文档同步补充 d2core 参数与护栏说明。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- Official SoulCores metadata SSOT map: added reproducible `sync-soul-cores` pipeline command (sourced strictly from official GGG game-data extraction `RePoE2 base_items.min.json`, cross-validated 1:1 against PoB2 `v0.26.0` `Data/ModRunes.lua` with `Legacy of Mjölner -> Legacy of Mjolner` diacritic canonicalization), persisted `soul_core_metadata_to_en` (`318/318` runes/soul cores/idols) in `rune_instill_catalog.json.gz`, wired offline drift verification into `pnpm data-pipeline`, and connected `GameDataStore` to the `d2core` importer.

- New d2core.com (暗黑核) PoE2 build import: `pob2 load` / `pob2 import` accept `/poe2/planner?bd=<id>[&var=N]` links with URL parsing, a CloudBase client, rich-text and multi-variant XML conversion, item/skill/passive/jewel entries and item-granted skill level propagation, skipping hidden base stats and refining the skill budget.
- New `pob2 notes <d2core_url>` reads the build guide notes and default comments directly without the engine (`--var <N>`, `--no-comments`, `--section <id>`); the `poe2/` skill and commands docs document the d2core flags and guardrails.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.10
<!-- announce -->

### 中文

- 离线 SSOT 吸收 `PobTools-zh v1.8.17` / `data-30` 与 PoB2 `v0.26.0`（非回退合并，新增可复现管线命令 `absorb-zh-pack`）：`poe2_en_bases` 新增 `Prospero's Coin`（`1,856 -> 1,857`），`poe2_craft_l10n` 补齐 `zh_to_base` +125 条繁中底材、`zh_stat_templates` +128 条词缀模板；`wegame_runes_gems` 补齐最后 1 颗缺繁中的宝石 `Cloak of Darkness`（`影蔽防护`，简繁双 1,244/1,244 满覆，同 `isSupport` 汉折叠碰撞仍 35 条零新增，保留 PR #305 对 PoE1 `（辅）` 后缀的治理）；`rune_instill_catalog` 补齐符文繁中 `301 -> 318/318`、符文简中 `305 -> 318/318`、精魂辅助简中 `29 -> 33/33`；`wegame_cn_stat_patch` 补齐 3 条 1.0 繁中暗金并安全跳过冲突项；`han_fold.json` 已覆盖 Unicode 18.0.0 Unihan（2,810 条），无需变更。
- PoE2 1.0 开服 Day 3 实网刷新：国服官市 `trade2:refresh-cn -- --live --write` 吸收 `static` 647/647 对齐、词缀模板 `3,182 -> 3,441`（+265 新增，含 6 条去重归入 `poe2_craft_l10n`）、底材 +1（`zh_to_base` 3,530）、暗金 +7（`zh_to_unique` `890 -> 897`）、涂灌 `877 -> 956/960`（+79）；`sync-poe2db-l10n` 复核 0 缺口；三服 `trade2_meta` 静态快照刷新至 1.0 Day 3（`intl` 1,101 / `tw` 1,037 / `cn` 1,078 词条，0 断裂语义意图）。
- `modsview_weights.json.gz` 只读探查：实测 `poe2db.tw` 上 1.0 新增职业底材（`One_Hand_Swords`、`Daggers`、`Traps`）仍为未实测占位权重（`max_DropChance = 1`），严守 R-10 不编造权重，保持既有 `modsview_weights.json.gz` 不变。
- 微瑕收尾：WeGame 预先中止错误标签对齐为 `GetShare`，并补充 `Decay` 繁中碰撞跳过说明。

- 机制速查卡（`mechanics_facts`）59/59 条全部复核并升到 1.0.0（PoB2 v0.26.0 探针），`poe2/` 公开文档同步对齐 1.0.0 与既有发布基线。
- `tablet inspect` 的词缀槽位计数与制作池满槽上限对齐（合并混合词缀并强制槽位不变量）；`pob2 data tree` 改为检索完整 1.0 天赋树（Lua 兜底加固、解锁标签与 `-uses` 词干）。
- 新增 4 张 1.0 机制卡（Necrotic Poison、Decay、Gas Cloud、Max Charges，累计 63/63）；ground 默认 patch 对齐 `1.0.0`，并消除低分噪音误召回（cookbook 查询索引缓存让热查询进入 15ms 内；纯停用词短语不再绕过标题与 cookbook 匹配）。
- 修复 BridgePool 命名槽位 LuaJIT 进程无界泄漏导致 OOM 的问题：8 GB 虚拟机连续加载 18 个以上构筑会耗尽内存。现在默认只保留 4 个活槽并按 LRU 驱逐（`POB2_MAX_LIVE_SLOTS` 可调）、等待 child 退出，daemon 会自动 rehydrate 被驱逐的槽位，`export` 无需重启即可直接出结果。
- 引擎 pin 与汉化包不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- Non-regressively absorbed `PobTools-zh v1.8.17` / `data-30` and PoB2 `v0.26.0` into offline SSOT via a new deterministic `absorb-zh-pack` pipeline command: `poe2_en_bases` adds `Prospero's Coin` (`1,856 -> 1,857`), `poe2_craft_l10n` gains +125 Traditional bases in `zh_to_base` and +128 clean `zh_stat_templates`, `wegame_runes_gems` fills the last missing Traditional gem `Cloak of Darkness` (`影蔽防护`, reaching 1,244/1,244 CN & TW with same-`isSupport` Han-folded collisions unchanged at 35 and PR #305 PoE1 suffix guards intact), `rune_instill_catalog` reaches 318/318 CN & TW runes and 33/33 CN spirit supports, `wegame_cn_stat_patch` adds 3 PoE2 1.0 TW uniques while safely skipping conflicts, and `han_fold.json` (Unicode 18.0.0 Unihan, 2,810 entries) stays unchanged.
- PoE2 1.0 launch Day 3 live refresh: CN Trade2 `trade2:refresh-cn -- --live --write` aligns 647/647 static items, merges `3,182 -> 3,441` stat templates (+265 new, with 6 deduplicated into `poe2_craft_l10n`), +1 base (`zh_to_base` 3,530), +7 uniques (`zh_to_unique` `890 -> 897`), and `877 -> 956/960` (+79) instills; `sync-poe2db-l10n` confirms zero remaining CN/TW gem, rune, or reference card gaps; tri-realm `trade2_meta` fixtures refresh to 1.0 Day 3 (`intl` 1,101 / `tw` 1,037 / `cn` 1,078 stats, zero broken normative intents).
- Read-only `modsview_weights.json.gz` audit: live `poe2db.tw` ModsView data for new 1.0 item classes (`One_Hand_Swords`, `Daggers`, `Traps`) still carries placeholder `max_DropChance = 1` weights, so `modsview_weights.json.gz` is kept unchanged per R-10.
- Minor polish: aligned pre-aborted WeGame share-fetch error label to `GetShare` and documented the `Decay` TW collision skip in regression tests.

- All 59/59 `mechanics_facts` cards are verified to 1.0.0 (PoB2 v0.26.0 probes) and the public `poe2/` docs are aligned to 1.0.0 and the existing release baseline.
- `tablet inspect` affix slot counts now match the craft pool slot cap (hybrid mods merged, slot invariants enforced), and `pob2 data tree` searches the full 1.0 passive tree (hardened Lua fallback, unlock tags and `-uses` stems).
- Four new 1.0 mechanics cards (Necrotic Poison, Decay, Gas Cloud, Max Charges; 63/63 in total); the ground default patch is aligned to `1.0.0` and low-score noise recall is eliminated (a cached cookbook query index brings warm queries under 15ms, and pure-stopword phrases no longer bypass title and cookbook matching).
- The BridgePool named-slot LuaJIT process leak that exhausted 8 GB VMs after loading 18+ builds is fixed: at most 4 live slots are kept by default with LRU eviction (`POB2_MAX_LIVE_SLOTS` tunable) and child-exit waiting, the daemon rehydrates evicted slots automatically, and `export` answers without a restart.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.9
<!-- announce -->

### 中文

- WeGame 1.0 导入不再丢失战役任务奖励节点：16 个隐藏的 `QuestFlagRewardPassive*` 哈希此前被当作未知节点丢弃并触发 `[tree-disconnected]`。现在 9 个固定奖励映射回 PoB2 的 `QuestRewards` 布尔项，自动恢复 +100 精魂、三抗、生命/魔力等奖励；另外 7 个在 WeGame API 中回报为 `null` 的多选奖励会被无损剥离，并在导入结果里显式告警提示到 Config 核对。
- `pob2 export --share poe2db` 与 MCP `poe2_export_build` 检测到非空 `<WeaponSet3>` 时发出结构化告警（PoE2DB 不识别第三武器组）；新增无副作用的 `--drop-weapon-set 1|2|3`（MCP `drop_weapon_set`）在导出时剥离指定武器组，以及 `pob2 tree weapon-set clear <1|2|3> [--apply]` 清理某个武器组的独占节点、overrides 与珠宝插槽（默认 dry-run，`--apply` 才落盘且可撤销）。
- 修复点数统计缺陷：PoB2 免费 Weapon Mastery 节点（`isFreeAllocate`）不再被计入 WS1/WS2 各 30 点上限，3 武器组的武器大师（Master at Arms）`Ascendancy` 点数也不再被 WS3 错位覆盖（`poe2_points_shield.lua`、`weapon_set_abi.lua` 与 TS 侧 O(n) 扫描归一化）。
- 修复暗金物品（如 `Heart of the Well`）被误判为可制作物品而报 `Desecrated 4/1` 与稀有词缀槽位上限违例的问题。
- 引擎 pin 与汉化包保持不变：PoB2 `v0.26.0`（`3d6df1a6`，branch `master`），`PobTools-zh` `v1.8.17` / `data-30`。

### English

- WeGame 1.0 imports no longer drop campaign quest reward nodes: the 16 hidden `QuestFlagRewardPassive*` hashes were previously discarded as unknown passives and triggered `[tree-disconnected]`. The 9 fixed rewards now map back to PoB2 `QuestRewards` booleans and restore +100 Spirit, resistances, life/mana and the rest; the 7 multiple-choice rewards that the WeGame API reports as `null` are stripped losslessly with an explicit import warning to check Config.
- `pob2 export --share poe2db` and the MCP `poe2_export_build` tool now emit a structured warning when `<WeaponSet3>` is non-empty (PoE2DB does not understand a third weapon set); new side-effect-free `--drop-weapon-set 1|2|3` (MCP `drop_weapon_set`) strips one weapon set on export, and `pob2 tree weapon-set clear <1|2|3> [--apply]` removes a weapon set's exclusive nodes, overrides and jewel sockets (dry-run by default, `--apply` commits with undo support).
- Point accounting fixes: PoB2 free Weapon Mastery nodes (`isFreeAllocate`) no longer count against the 30-point WS1/WS2 caps, and with 3 weapon sets the Master at Arms `Ascendancy` points are no longer overwritten by WS3 (`poe2_points_shield.lua`, `weapon_set_abi.lua` and an O(n) TS scanner normalization).
- Unique items (such as `Heart of the Well`) are no longer misreported as craftable and flagged with `Desecrated 4/1` and Rare affix slot cap violations.
- The engine pin and Chinese pack are unchanged: PoB2 `v0.26.0` (`3d6df1a6`, branch `master`) and `PobTools-zh` `v1.8.17` / `data-30`.

## v0.2.8
<!-- announce -->

### 中文

- 引擎升到 PoB2 正式版 `v0.26.0`（`3d6df1a6`，branch `master`，+7 个上游提交）：符文 rolled 值保留、删除 stat set 导致的崩溃修复、1.0 导入与 `CharacterSkillDisplayMods` / `ItemTools.getDefaultSkills`、多选变体节点导入、符咒 flat Guard、CI 修复与 Release `0.26.0` 清单。引擎包版本为 `0.26.0+dev.3d6df1a66009`，实测保留 `PoE2/Data/CharacterSkillDisplayMods.lua`。
- 自更新防降级：新增回归测试，确认 `0.26.0+dev` 瘦身 pin 不会被远端 `master` 的 `0.26.0` 覆写，`PobTools-zh` 汉化仍可独立更新，上游出 `0.26.1` 后自动放行，旧的 `0.25.0+dev` pin 也能干净升级。
- 汉化补齐 `data-30` 的职业别名：Knight（断罪骁骑）、Infiltrator（潜伏者）的繁转简映射，职业与升华名解析走同一套 `resolvePoe2ClassOrAscendancyEn`。
- 业务代码本版只含上述适配；`assets/manifest.json` 仍 45 项（30 Lua + 15 data），汉化包仍为 `v1.8.17` / `data-30`。

### English

- The engine moves to PoB2 official `v0.26.0` (`3d6df1a6`, branch `master`, 7 upstream commits): rune rolled values preserved, the deleted stat set crash fixed, 1.0 import plus `CharacterSkillDisplayMods` / `ItemTools.getDefaultSkills`, multiple-choice variant node import, charm flat Guard, CI fixes and the `0.26.0` release manifest. The engine bundle reports `0.26.0+dev.3d6df1a66009` and keeps `PoE2/Data/CharacterSkillDisplayMods.lua` in the slim pack.
- Self-update downgrade protection: a new regression test proves the `0.26.0+dev` archive pin is not overwritten by the remote `master` `0.26.0`, `PobTools-zh` still updates independently, upstream `0.26.1` unblocks automatically, and legacy `0.25.0+dev` pins upgrade cleanly.
- The Chinese `data-30` class aliases are filled in: Knight (`断罪骁骑`) and Infiltrator (`潜伏者`) fold from Traditional to Simplified, with class and ascendancy names resolved through the same `resolvePoe2ClassOrAscendancyEn`.
- Beyond those adaptations the application code is unchanged; `assets/manifest.json` stays at 45 entries (30 Lua + 15 data) and the Chinese pack stays at `v1.8.17` / `data-30`.

## v0.2.7
<!-- announce -->

### 中文

- 引擎 pin 前进到 PoB2 `dev` `78a76495`（+11 个上游提交）：Living Bomb、连字符宝石、Hand Wraps、1.0 宝石补充、多选变体描述、`GetVirtualScreenSize` 迁入 `Launch.lua`、Knight / Master at Arms 文案、附加攻速、1.0 Brutality、`baseFlags` 与不可达升华跳过。随 `GetVirtualScreenSize` 迁移，`headless_runner.lua` 补上无头兜底（旧引擎继续走 `Modules/Common.lua`，`78a76495` 及以后走 `Launch.lua`）；未选中的多选变体描述也不会再被红字探针误报。
- 非神谕构筑不再看得见、也不会被推荐神谕的隐藏天赋：197 个 `The Unseen Path`（节点 5571）隐藏点（含 42 个核心大点，例如 `45422 Anger Management`）在 `tree jewel-radar`、`tree plan` / `rank-wheels` / `steiner` / `weapon-set`、`diagnose --node-power`、`instill rank`、`what-if tree` 全链路硬排除；同一套数据驱动守卫还治理了另外 28 个条件解锁和原生 `1_0` `variantRequirement` 节点（例如 `60267 The Cup Runneth Over`、Master at Arms 战团点 `15234 Molten Offering`），零硬编码节点表。
- 正向保护：已点亮 5571 的神谕构筑照常计算与推荐这些点；`what-if tree` 对不满足前置的分配会明确拒绝并给出前置或变体原因，且不留 CoW 残留。
- `assets/manifest.json` 因新增 `tree_unlock_constraint.lua` 升到 45 项（30 Lua + 15 data）；汉化包仍为 `v1.8.17` / `data-30`（按上游最新自动发现）。

### English

- The engine pin moves to PoB2 `dev` `78a76495` (11 upstream commits): Living Bomb, hyphenated gems, Hand Wraps, more 1.0 gems, multiple-choice variant descriptions, `GetVirtualScreenSize` moved into `Launch.lua`, Knight / Master at Arms wording, added attack speed, 1.0 Brutality, `baseFlags`, and skipping unreachable ascendancy nodes. With that move, `headless_runner.lua` gains a headless fallback (engines before `78a76495` keep `Modules/Common.lua`, `78a76495` and later use `Launch.lua`), and unselected multiple-choice variant descriptions are no longer misreported as red text.
- Non-Oracle builds no longer see or get recommended Oracle's hidden passives: the 197 hidden `The Unseen Path` (node `5571`) points, including 42 notables such as `45422 Anger Management`, are hard-excluded across `tree jewel-radar`, `tree plan` / `rank-wheels` / `steiner` / `weapon-set`, `diagnose --node-power`, `instill rank` and `what-if tree`; the same data-driven guard also covers the other 28 conditional `unlockConstraint` and native `1_0` `variantRequirement` nodes (for example `60267 The Cup Runneth Over` and the Master at Arms warband node `15234 Molten Offering`), with no hardcoded node tables.
- Positive protection: Oracle builds that have allocated `5571` keep computing and recommending those nodes as before, while `what-if tree` now rejects an allocation that misses its prerequisite and states the prerequisite or variant reason, leaving no CoW residue.
- `assets/manifest.json` rises to 45 entries (30 Lua + 15 data) because of the new `tree_unlock_constraint.lua`; the Chinese pack stays at `v1.8.17` / `data-30` (auto-discovered from upstream latest).

## v0.2.6
<!-- announce -->

### 中文

- 汉化包跟进上游重启后的第一份大版本：`pob2-zh-pack.zip` 现在装 PobTools-zh `v1.8.17` + `data-30`（PoE2 `1.0.0.3.2` 繁中），相对 `data-29` 新增物品条目 458、技能石 1,668、天赋 600、暗金 287、PoB 手册 1,274、`stats_by_id` 4,251 条；`zh-rCN` 的 9 个文件与 `data-29` 一致，简中侧无回归。
- 因为上游把 `minApp` 提到 `1.8.17`，装 `1.8.16` 的老用户不会自动升到 `data-30`，本版就是给他们递上去的那一版；新装用户直接拿到 `v1.8.17` / `data-30`。
- `bridge.lua` 新增 1 个 RPC（`loadout_op`，要求 PoB2 ≥ 0.25.0），我们的引擎 pin `868135ae` 已满足，零冲突。
- 引擎与业务代码本版未改动：`pob2-engine.zip` 仍是 `0.25.0+dev.868135ae474e`。

### English

- The Chinese pack picks up the upstream's first major drop after resuming: `pob2-zh-pack.zip` now ships PobTools-zh `v1.8.17` + `data-30` (PoE2 `1.0.0.3.2` Traditional Chinese), which adds 458 item entries, 1,668 gems, 600 passives, 287 uniques, 1,274 PoB manual lines and 4,251 `stats_by_id` rows over `data-29`; the nine `zh-rCN` files are unchanged from `data-29`, so the Simplified side has no regression.
- Because upstream raised `minApp` to `1.8.17`, installs still on `1.8.16` will not auto-advance to `data-30`; this release is the one that hands it to them, while fresh installs go straight to `v1.8.17` / `data-30`.
- `bridge.lua` gains one RPC (`loadout_op`, which requires PoB2 >= 0.25.0); our engine pin `868135ae` already satisfies it, with no conflicts.
- The engine and the application code are untouched in this release: `pob2-engine.zip` stays at `0.25.0+dev.868135ae474e`.

## v0.2.5
<!-- announce -->

### 中文

- WeGame 分享链接导入：解析不出来的中文技能组不再丢掉——原始技能名与整条已镶嵌辅助连法会完整写进构筑的 Author Notes（缺失的等级/品质优雅省略，零辅助不写连字符），已识别技能上挂的未识别辅助连同连法上下文也一并保留，且绝不覆盖已有的 Notes 内容。
- 1.0 宝石后缀修复：`元素穿透`（Elemental Penetration）此前查不到，是因为 `wegame_runes_gems` 沿用了 PoE1 的「（辅）/ 辅助」后缀；现在由 poe2db.tw 覆盖层修掉这类 PoE1 后缀，并加了同 `isSupport` 的 Han 折叠碰撞守卫。顺带修好 `燃烧`、`朽坏`（繁中 `衰敗` 与 `Corrosion` 撞车故安全跳过）、`黑暗之蚀` 与 `Combo Finisher I/II` 的繁中；同 `isSupport` 碰撞仍是 25 条、零新增。真机 `1.0` WeGame 导入实测 35/35 技能全部映射、0 个 `Unknown gem`。
- WeGame 接口 `error_code=8000014` 现在最多重试 3 次（共 4 次尝试，500 / 1000 / 1500 ms 退避），只对该业务码重试；永久业务码与非 200 响应不重试，并且尊重 `AbortSignal` 与总超时预算。
- CI：live Nightguard 审计测试挂进真引擎 RPC 门禁，`Nightguard` 改名后的行为由 CI 持续盯住。
- 引擎 pin 与汉化包与 0.2.4 相同（同一上游 dev 提交、`data-29`），本版只含应用侧修复。

### English

- WeGame share-link imports no longer drop skill groups they cannot resolve: the raw Chinese skill name and its full socketed support link are written into the build's Author Notes (missing level/quality omitted gracefully, no dash for zero-support groups), unrecognised supports attached to recognised skills keep their link context too, and any existing Notes content is never overwritten.
- 1.0 gem suffix repair: `元素穿透` (Elemental Penetration) could not be looked up because `wegame_runes_gems` carried PoE1 `（辅）/ 辅助` suffixes; the poe2db.tw overlay now strips those PoE1 suffixes behind a same-`isSupport` Han-folded collision guard. `燃烧`, `朽坏` (Traditional `衰敗` skipped because it collides with `Corrosion`), `黑暗之蚀` and the Traditional `Combo Finisher I/II` labels are repaired as well; same-`isSupport` collisions stay at 25 with none added. A live `1.0` WeGame import maps 35/35 gems with zero `Unknown gem` warnings.
- The WeGame API `error_code=8000014` is now retried at most 3 times (4 attempts total, 500 / 1000 / 1500 ms backoff) and only for that business code; permanent codes and non-200 responses are never retried, and `AbortSignal` plus the total timeout budget are respected.
- CI: the live Nightguard audit test now runs inside the real-engine RPC gate, so the `Nightguard` rename stays covered.
- The engine pin and the Chinese pack are unchanged from 0.2.4 (same upstream `dev` commit, `data-29`); this release carries application-side fixes only.

## v0.2.4
<!-- announce -->

### 中文

- 引擎 pin 前进到 PoB2 `dev` `868135ae474ee4014a32e3bd6a4a1d7a6e1ad4e9`（相对上一版 +7 个上游提交）：1.0 基础陷阱打造（新增 `trap` 武器类型与 `sword` 符文键）、暗金盾牌授予技能恢复、无来源修饰符导致的 breakdown 崩溃修复、1.0 交易分类修正、角色导入时未识别技能与辅助的报出，以及 `Darkness` 改成 `Nightguard` 的改名。
- `Nightguard` 改名适配：`Embrace the Night` / `Nightguard` 桥接 `reservedNightguard` 并保留旧 `reservedDarkness` 回退，严格由 `ConfigOptions.lua` 门控、与暗影系 `Darkness` 零串扰；快照只在 `Nightguard > 0` 时输出 `Nightguard` / `ReservedNightguard` / `UnreservedNightguard`，其余快照逐字节不变；旧构筑 XML 里的 `reservedDarkness` 会被自动迁移到新字段。
- 1.0 交易与符文对齐：`f1` / `f2` 分类落为 `flask.life` / `flask.mana`，1H/2H 剑同时接受 `sword` 键，1.0 的 `weapon.trap` / `flail` / `spear` / `talisman` 等分类全部走通用路径。
- 国服官市次日增量（Trade2 day-2）：静态表 `647 / 647` 对齐，词缀模板 `2,941 -> 3,182`（+241），暗金 `zh_to_unique` `868 -> 887`（+19），Instill `862 -> 877`（+15），底材 `base_en_to_cn` `116 -> 124`（+8），PoE2DB 繁中技能石补 6 条；`poe2/assets/data/` 总量 1,574,717 B / 2,097,152 B 预算内。
- 1.0 天赋树在真引擎上复验：`get_tree_topology` 返回 `1_0` / 4,987 节点 / 66 珠宝孔，珠宝半径按上游 `PassiveTreeJewelDistanceMultiplier=0.84` 动态缩放；上游仍未修 Time-Lost 重叠半径，`poe2_timelost_overlap_shield.lua` 继续生效。

### English

- The engine pin moves to PoB2 `dev` `868135ae474ee4014a32e3bd6a4a1d7a6e1ad4e9` (7 upstream commits since the previous release): basic 1.0 trap crafting (a new `trap` weapon type plus the `sword` rune key), granted skills restored on unique shields, the crash on modifiers without sources in breakdowns, the 1.0 trade-category fix, unrecognised skills and supports reported on character import, and the `Darkness` to `Nightguard` rename.
- `Nightguard` adaptation: `Embrace the Night` / `Nightguard` bridge to `reservedNightguard` with the legacy `reservedDarkness` fallback, strictly gated by `ConfigOptions.lua` and kept clear of the Shadow `Darkness`, while snapshots emit `Nightguard` / `ReservedNightguard` / `UnreservedNightguard` only when `Nightguard > 0` so every other snapshot stays byte-identical; existing build XML carrying `reservedDarkness` is migrated automatically.
- 1.0 trade and rune alignment: `f1` / `f2` map to `flask.life` / `flask.mana`, 1H/2H Swords also accept the `sword` key, and 1.0 categories such as `weapon.trap` / `flail` / `spear` / `talisman` all flow through the generic paths.
- Official CN Trade2 day-2 increment: static tables align `647 / 647`, stat templates `2,941 -> 3,182` (+241), unique `zh_to_unique` `868 -> 887` (+19), instills `862 -> 877` (+15), bases `base_en_to_cn` `116 -> 124` (+8) and six more Traditional Chinese PoE2DB gems filled in; `poe2/assets/data/` sits at 1,574,717 B of its 2,097,152 B budget.
- 1.0 passive tree re-verified on the real engine: `get_tree_topology` reports `1_0` with 4,987 nodes and 66 jewel sockets, jewel radii scale dynamically from upstream `PassiveTreeJewelDistanceMultiplier=0.84`, and since upstream still has not fixed the Time-Lost overlap radius, `poe2_timelost_overlap_shield.lua` stays active.

## v0.2.3
<!-- announce -->

### 中文

- 引擎钉到 PoB2 `dev` 的 `3a815eba`：1.0 天赋树补回深渊巫妖（Abyssal Lich）缺失的可切换升华节点选项（#2760），这类构筑的升华点分配与导出不再丢节点。
- 国服 Trade2 物品命名接入可复现的双源汉化管线（#300）：导入国服交易链接时按随包发布的简中词条与唯一物品对照解析属性名，不再依赖外部手工补丁。

### English

- Engine pinned to PoB2 `dev` `3a815eba`: the 1.0 passive tree regains the switchable Abyssal Lich ascendancy node options it was missing (#2760), so those builds keep every allocated ascendancy point.
- CN Trade2 item naming runs through the deterministic dual-source localization pipeline (#300): importing a CN trade link resolves stat and unique names from the shipped CN fixtures instead of external hand patches.

## v0.2.2

### 中文

- 引擎钉到 PoB2 `dev` 的 `76a451c4`，把 1.0 导出之后暴露的一串问题一并带进包：被 1.0 导出弄坏的触发器计算恢复正常（#2747）、技能石 / 搜索 / Charm Limit 的五处崩溃不再触发（#2745）、底材隐含技能导出纠正（#2744）、新盾类符文数据补齐（#2748）。
- 1.0 汉化跟进 poe2db.tw：`wegame_runes_gems` 与 `poe2db_reference` 的简繁缺口一次补完（宝石 `zh_cn` 301→0、`zh_tw` 299→7，符文 `zh_cn` 33→0、`zh_tw` 17→0，参考卡 `nameZh` 312→0），后续同步走新增的可复现管线（#298）。

### English

- Engine pinned to PoB2 `dev` `76a451c4`, pulling the post-1.0-export fixes into the bundle: trigger calculations broken by the 1.0 export work again (#2747), the five skill gem / search / Charm Limit crashes no longer fire (#2745), base item implicit skill export is corrected (#2744), and rune data for the new shield types is filled in (#2748).
- 1.0 localization follows poe2db.tw: `wegame_runes_gems` and `poe2db_reference` lose their CN/TW gaps in one pass (gems `zh_cn` 301 -> 0, `zh_tw` 299 -> 7; runes `zh_cn` 33 -> 0, `zh_tw` 17 -> 0; reference `nameZh` 312 -> 0), and future syncs run through the new reproducible pipeline (#298).

## v0.2.1
<!-- announce -->

### 中文

- 开服热修：默认 `--source github` 下，`pob2 bootstrap` / `pob2 update` 与守护进程的 update RPC 改走 Ed25519 签名的 Release 双包，不再现场依赖上游 `manifest.xml` 拼装；`--engine-ref` 与 `POB2_USE_RELEASE_BUNDLES=0` 保留为逃生口（#292）。
- 交易查询更少踩坑：`pob2 trade search --query` 保留调用方自定义 `sort`（`securable` 仍硬锁），`tw` / `cn` 的暗金与基底名跨服自动转译，`--query @file` 与 `trade price --file` 会剥掉 UTF-8 BOM（#293）。
- 1.0 导入与载入修复：Split Personality 不再把断开起点的树裁回原职业起点；`zh-rCN/stats.json` 两处错译加固防污染；WeGame `From Nothing` 泛化单行翻译、`Megalomaniac` 告警与解析、5 项 P1 漏译词缀、灵核与 2 颗 1.0 辅助宝石一并补齐（#296）。
- 引擎钉到 PoB2 `dev` 的 `63297b17`（含 #2741 恢复干净 `TreeData/0_5/tree.lua`、#2737 与 `mainSkill` 双层加载崩溃护盾），`pob2 diff` 的 `pointsBefore` / `pointsAfter` 键序确定，CI 增加真引擎 0-skip 门禁（#295）。
- 内容侧：菜谱 12 条机制卡按 1.0 源码复验抬戳（`staleByPatch` 12 → 0），PoE2DB 1.0 离线核心机制参考卡 1,211 条进 `pob2 ground` SSOT 并纠偏 `Mageblood` 的 1.0 规则（#291、#294）；README 与 PoE1 / PoE2 Skill 补上 `p4a` / `p4a2` / `pob4agents2` 别名与触发词。

### English

- Launch hotfix: under the default `--source github`, `pob2 bootstrap` / `pob2 update` and the daemon update RPC now consume the Ed25519-signed release bundle pair instead of assembling from the upstream `manifest.xml` on the spot; `--engine-ref` and `POB2_USE_RELEASE_BUNDLES=0` remain as escape hatches (#292).
- Fewer trade dead ends: `pob2 trade search --query` keeps a caller-supplied `sort` (`securable` stays hard-locked), `tw` / `cn` unique and base names are translated across realms, and `--query @file` plus `trade price --file` strip the UTF-8 BOM (#293).
- 1.0 import and load fixes: Split Personality no longer prunes a disconnected-start tree back to the original class start; two mistranslations in `zh-rCN/stats.json` are shielded against contamination; the WeGame `From Nothing` over-generic single-line translation, `Megalomaniac` warnings and parsing, five P1 missing mods, soul cores and two 1.0 support gems are filled in (#296).
- Engine pinned to PoB2 `dev` `63297b17` (including the clean `TreeData/0_5/tree.lua` restore from #2741 and the #2737 / `mainSkill` double-load crash shield), `pob2 diff` emits deterministic `pointsBefore` / `pointsAfter` key order, and CI gained a real-engine zero-skip gate (#295).
- Content side: all 12 cookbook mechanics cards are re-verified on 1.0 source (`staleByPatch` 12 -> 0), 1,211 PoE2DB 1.0 offline core-mechanics reference cards land in the `pob2 ground` SSOT with the `Mageblood` 1.0 rule corrected (#291, #294), and the README plus the PoE1 / PoE2 skills pick up the `p4a` / `p4a2` / `pob4agents2` aliases and trigger words.

## v0.2.0
<!-- announce -->

### 中文

- 引擎打包改成钉上游提交，不再等 PoB2 `master` 发版：`pob2-engine.zip` 现在直接取自 PoB2 `dev` 的 `dcfa74d1`（PoE2 1.0.0 完整游戏数据导出 #2725 及其后续修正），包内带自洽的 `PoE2/manifest.xml` 与 `PoE2/.pob2_upstream_pin.json`（`version=0.25.0+dev.dcfa74d121b8`）。引擎包由 6,601,182 B 变为 7,263,520 B（1,287 个文件），发版侧与客户端读同一份 pin，`poe2/apps/cli/engine-upstream.json` 是唯一真源。
- 版本戳正式解锁到 1.0：`TARGET_GAME_PATCH` 与默认树版本改为 `1.0.0` / `1_0`（analyzer 版本戳、core 天赋树选择、lua-bridge 树发现三处一致），运行期的 1.0 天赋树覆盖层随之自退场（`tree10OverlayRetired`），引擎里原生的 `TreeData/1_0/tree.lua` 直接生效，不再需要叠加。
- 1.0 游戏数据真正进包：`Data/Misc.lua` 已是 1.0 数值（点燃 5 秒、中毒 4 秒、流血 8 秒且玩家首次 5 秒、流血伤害每分钟 1800‰），机制计算与事实卡不再按 0.5.5 的旧值猜。
- 菜谱 12 条机制卡按 1.0 复验抬戳：`patch_verified` 统一为 `1.0.0`，证据取自 PoB2 `dev` `dcfa74d1` 的 `文件:行` 与 `pn-1.0.0` 补丁说明，而不是仅凭 `TreeData/1_0` 在场推断。`meta-energy-trigger-rate-unsimulated` 因 1.0 已由 `Modules/CalcTriggers.lua` 完整模拟转为 `upstream_fixed`（active 13 → 12、`staleByPatch` 12 → 0），其余 11 条结论在 1.0 口径下仍成立并按新数值改写正文（盾墙基础攻时 `1.25s → 1.0s`、横冲直撞怒气 `5 → 4/秒` 与约 `+6% more`、`Slim Mace 1.45 APS` vs `Morning Star 1.35 APS`、虚空魅影禁获蓝球与前 `500ms` 减伤）；绑定资产 `assets/data/mechanics_cookbook.json.gz` 与 `assets/manifest.json` 同步重建。
- 老用户升级不会被旧引擎拽回去：从 0.24.0 / 0.25.0 升到本版之后，`pob2 update` 面对上游 `master` 的 0.25.0 会三重拦截（天赋树时代、archive pin、semver），`--json` 输出里能看到 `engineDowngradeBlocked` 与跳过原因，中文包照常增量更新；等上游 `master` 发布高于 0.25.0 且带 `TreeData/1_0` 时自动解冻；`--force` 或显式 `--engine-ref` 可手动覆盖，`--from-dir` 会保留 `.pob2_upstream_pin.json`。
- 1.0 内容一并合入：WeGame 1.0 珠宝半径与词缀类型、Runic Ward、第三套武器组、Chakra 符文与 6 个护符（#285），Trade2 1.0 元数据、8 位永恒征服者与 1.0 stat ID 正则（#288），以及 1.0 Lua ABI 与 SSOT 刷新（#287）。
- 逃生口：发版与本地打包都可 `-f engine_ref=manifest` / `--engine-ref manifest` 回到旧的 `master` manifest 模式；汉化数据可用 `--zh-data-tag` / `zh_data_tag` 钉版（默认仍自动前进到已签名的 `data-<n>`，本版为 `data-29`）。

### English

- Engine packing is now pinned to an upstream commit instead of waiting for a PoB2 `master` release: `pob2-engine.zip` is taken directly from PoB2 `dev` at `dcfa74d1` (the PoE2 1.0.0 full game-data export #2725 plus its follow-up fixes) and carries a self-consistent `PoE2/manifest.xml` alongside `PoE2/.pob2_upstream_pin.json` (`version=0.25.0+dev.dcfa74d121b8`). The engine bundle grows from 6,601,182 B to 7,263,520 B (1,287 files); the release side and the client read the same pin, with `poe2/apps/cli/engine-upstream.json` as the single source of truth.
- The version stamp is unlocked to 1.0: `TARGET_GAME_PATCH` and the default tree version become `1.0.0` / `1_0` (consistent across the analyzer stamp, the core tree selection and lua-bridge tree discovery), so the runtime 1.0 tree overlay retires itself (`tree10OverlayRetired`) and the engine's native `TreeData/1_0/tree.lua` takes effect directly.
- The 1.0 game data is really in the bundle: `Data/Misc.lua` now carries the 1.0 values (ignite 5s, poison 4s, bleeding 8s with a 5s player first hit, 1800 per-mille bleeding damage per minute), so mechanics and fact cards stop guessing from the old 0.5.5 numbers.
- All 12 cookbook mechanics entries are re-verified on 1.0 and stamped `patch_verified: "1.0.0"`, each backed by `file:line` evidence from PoB2 `dev` `dcfa74d1` and the `pn-1.0.0` patch notes instead of inferring the patch from `TreeData/1_0` being present. `meta-energy-trigger-rate-unsimulated` becomes `upstream_fixed` because `Modules/CalcTriggers.lua` now simulates Meta Energy end to end (active 13 -> 12, `staleByPatch` 12 -> 0), while the other 11 conclusions still hold and are rewritten to 1.0 numbers (Shield Wall base attack time `1.25s -> 1.0s`, Rampage rage `5 -> 4/s` with roughly `+6% more` damage, `Slim Mace 1.45 APS` vs `Morning Star 1.35 APS`, and Hollow Form's no-Power-Charge and first-`500ms` damage rules); the bound `assets/data/mechanics_cookbook.json.gz` and `assets/manifest.json` are rebuilt to match.
- Existing installs cannot be dragged back to the old engine: after upgrading from 0.24.0 / 0.25.0, `pob2 update` blocks upstream `master` 0.25.0 through three guards (tree era, archive pin, semver) and reports `engineDowngradeBlocked` plus the skip reason in `--json`, while the Chinese pack keeps updating incrementally. It unfreezes automatically once upstream `master` publishes above 0.25.0 with `TreeData/1_0`; `--force` or an explicit `--engine-ref` overrides it by hand, and `--from-dir` preserves `.pob2_upstream_pin.json`.
- 1.0 content lands with it: WeGame 1.0 jewel radii and mod types, Runic Ward, the third weapon set, Chakra runes and 6 charms (#285), Trade2 1.0 metadata with 8 Timeless conquerors and 1.0 stat-ID regexes (#288), plus the 1.0 Lua ABI and SSOT refresh (#287).
- Escape hatches: releases and local packing can both go back to the legacy `master` manifest mode with `-f engine_ref=manifest` / `--engine-ref manifest`, and the Chinese data can be pinned with `--zh-data-tag` / `zh_data_tag` (the default still walks forward to signed `data-<n>` releases, `data-29` for this build).

## v0.1.19
<!-- announce -->

### 中文

- 汉化数据跟上上游 1.0：`pob2-zh-pack.zip` 与客户端自更新现在会顺序前进到已签名的 `data-<n>`（`data-28` → `data-29`），不再被 `v1.8.16` 清单里钉死的 `dataTag: data-28` 卡住。`data-29` 是 PobTools-zh 第一份真正面向 PoE2 `1.0.0.1` 的汉化数据，补进 267 条打造、渎灵与情绪词缀的繁體中文，并校正 Time-Lost 半径珠宝的措辞。
- 前向探测最多前进 16 步，每一份 `data-<k>` 清单都要通过 ECDSA P-256 验签、`tag`/`line` 身份核对与文件名加 SHA-256 校验才会被采用；任何一份不过关就停下并保留已核验的上一份（失败即封闭），`404` 或 `minApp` 高于当前版本才算正常停步，临时网络与 HTTP 抖动不会冲掉已核验基线。
- 发版侧同源：`pob2-engine.zip` / `pob2-zh-pack.zip` 打包脚本用同一套顺序前进与失败即封闭规则解析上游，`--self-test` 补上真实回环 HTTP 用例，覆盖前进步进、`minApp` 门控、坏签名、重放与身份不符、503 响应。

### English

- The Chinese pack follows upstream 1.0 data: `pob2-zh-pack.zip` and the client self-updater now walk forward to signed `data-<n>` releases (`data-28` → `data-29`) instead of stopping at the `dataTag: data-28` pinned inside the `v1.8.16` manifest. `data-29` is the first PobTools-zh dataset aimed at PoE2 `1.0.0.1`, adding 267 Traditional Chinese crafting, desecrated and emotion mod labels and correcting the Time-Lost radius jewel wording.
- Forward probing is capped at 16 steps, and every `data-<k>` manifest must pass ECDSA P-256 signature verification, a `tag`/`line` identity check and filename plus SHA-256 validation before it is used; anything that fails stops the walk and keeps the last verified baseline (fail-closed), while a `404` or a `minApp` above the current version ends it cleanly and transient transport or HTTP errors never discard a verified baseline.
- The release side matches: the `pob2-engine.zip` / `pob2-zh-pack.zip` packers resolve upstream with the same forward walk and fail-closed rules, and `--self-test` gained real loopback HTTP cases covering the advance, the `minApp` gate, bad signatures, replay and identity mismatches, and 503 responses.

## v0.1.18
<!-- announce -->

### 中文

- 引擎升级到 PoB2 master `0.25.0`：`pob2-engine.zip` 现在直接带原生 `TreeData/1_0`（1.0 天赋树 `tree.lua` 2,800,245 B），不再需要运行期覆盖层，引擎包由 6,181,566 B 增大到 6,601,182 B。
- 同一份构建在 PoB2 `0.23.1` / `0.24.0` / `0.25.0` 上都能跑（双 ABI 兼容）：Time-Lost 重叠盾与其他 Lua 桥不再假定 `calcs.buildModListForNode` 只有 4 个参数（`0.25.0` 新增了第 3 个 reuse 参数，桥按引擎实际签名调用）；武器套探针改读 `activeItemSet.weaponSet`（1|2|3，包含 1.0 的第三套），旧引擎自动回落到 `useSecondWeaponSet`；`pob2 ground --verify` 不再仅凭 `TreeData/1_0` 在场就判定为 1.0 全量解包（上游 `Data/Misc.lua` 仍是 0.5.5，混合解包会被如实标注）。
- 1.0 内容一并进仓：官方 PoE2DB build-share 导出（#276）、2026-12-11 NZT 官方补丁说明勘误（#277）、带可追溯事实的 1.0 补丁说明存档（#278）、技能文案清洗与风险措辞修正（#279）、`pob2 tree plan` 验收缺陷修复与 LaunchServer 引擎闸门（#280、21770a15）、PoB2 0.25.0 双 ABI 适配（#281）。
- 明确不在本版：`version_stamp` 仍是 0.5.5 / 树 `0_5`；1.0 版本标记要等 12/12 完整 1.0 客户端解包后才解锁；中文包继续锁定冻结的 PobTools-zh `v1.8.16` / data-28。

### English

- The engine is upgraded to PoB2 master `0.25.0`: `pob2-engine.zip` now ships native `TreeData/1_0` (the 1.0 passive tree `tree.lua`, 2,800,245 B) instead of relying on a runtime overlay, which grows the engine bundle from 6,181,566 B to 6,601,182 B.
- One build now runs on PoB2 `0.23.1` / `0.24.0` / `0.25.0` (dual ABI compatibility): the Time-Lost overlap shield and the other Lua bridges no longer assume the old four-argument `calcs.buildModListForNode` (`0.25.0` adds a third reuse parameter, and the bridges call whatever signature the engine actually carries); weapon-set probes read `activeItemSet.weaponSet` (1|2|3, covering the 1.0 third set) with `useSecondWeaponSet` kept as the legacy fallback; and `pob2 ground --verify` no longer treats the mere presence of `TreeData/1_0` as a fully unpacked 1.0 game (upstream `Data/Misc.lua` is still 0.5.5, and hybrid unpacks are reported as such).
- The 1.0 content carried in: the official PoE2DB build-share export (#276), the 2026-12-11 NZT official patch-notes corrections (#277), the 1.0 patch-notes archive with traceable facts (#278), the skill copy sweep and risk wording fixes (#279), the `pob2 tree plan` acceptance fixes plus the LaunchServer engine gate (#280, 21770a15), and the PoB2 0.25.0 dual ABI adaptation (#281).
- Explicitly not in this release: `version_stamp` stays at 0.5.5 / tree `0_5`; the 1.0 version-stamp unlock still waits for the full 1.0 client unpack on 12/12; and the Chinese pack stays pinned to the frozen PobTools-zh `v1.8.16` / data-28.

## v0.1.17
<!-- announce -->

### 中文

- 新增一站式 `pob2 tree plan`：一次给出四段结论——安全修剪与废点清理（空珠宝孔 → 枯枝 → 低 ROI 绕路，受保护的生命/防御/属性分支单独标注）、按引擎真实 `node_power` 排序的全局核心天赋（`balanced` 合并 `CombinedDPS` 与 `TotalEHP`，其余指标按具体 stat 百分比打分，并按距离近 ≤4 / 中 5–9 / 远 ≥10 分档，远处建议改用 `pob2 instill` 或跳跃珠宝而不是硬走）、近期最高 ROI 星团（最小有效大点包批量实算，标注 `[1.0 +1pt Socket]` 与 `[1.0 +1pt Bridge Socket]`）、珠宝孔 ROI 红绿灯（基于 PoB2 `Data/ModJewel.lua` 稀有珠宝模板的 `[Proxy Benchmark]`，六大专精零未解析行，混合池如实标注，并对高跑路成本发出 `[High Travel Cost Warning]`）。默认 `diagnose` 与 `tree inspect` 只在确有废点时追加 1–2 行树健康提示，不额外发起 RPC。
- 引擎侧适配 1.0 拓扑：新增批量写时复制内核 `eval_node_paths` 与严格 RPC 契约（一次批算 add/remove 与 `extraModLines`，支持武器套 `allocMode`、重复 id 去重、逐候选错误隔离与零残留克隆），`pob2 tree rank-wheels` 改用引擎实算评分；求解器新增 1.0 精确 Steiner 收缩（>2,200 节点天赋树仍是毫秒级精确解）、多根 `From Nothing` 桥接的割点与悬挂子树剪枝、嵌套安全子枝去重，默认 `maxClusterSize` 由 6 提到 14，并对属性、元素抗上限、`SpiritUnreserved`、生命/法力保留与 EHP/DPS 掉落做硬护栏（`[Defense/Spirit/Attr protected]`）。
- `pob2 ground --verify` 的探针改为感知 1.0 树覆盖层，`knowledge status` 同时披露当前生效的天赋树版本；对无法解析的 proxy 珠宝词缀行给出告警而不是静默计分。
- 1.0 复查硬化：`pathofexile.com` 上未标版本的天赋树链接现在会明确提示 PoE1/PoE2 共用前缀，并在引擎可用时按节点命中率（<50%）追加 `[CROSS-GAME WARNING]`（合法 PoB2 导出不会被拦）；显式 `1.0.0` 链接遇到没有 `TreeData/1_0` 的引擎会直接报 `POE2-IMPORT-ERROR`，不再静默退回 `0_5`；同时加固凭证脱敏，并支持识别游戏内构筑规划导出的 `.build` JSON。
- 补上上一版的两处交付缺口：`pob2 summary` / `pob2 diagnose` 的人类可读文本末尾现在会打出与 `--json` 完全同源的 `[待复核] <reviewReason>` 过渡边界说明（`0_5` 构筑的文本输出逐字节不变）；`bootstrap --from-dir` 的离线 seed 报错与三份文档写明必须把 `pob2-engine.zip` 与 `pob2-zh-pack.zip` 解压到同一目录（`PoE2/` 与 `Data/bridge` 必须同时在场，POSIX 另需 `bin/luajit`，SEA 安装从执行体旁 `runtime/bin/luajit` 取用），`--target-dir` 也补进了 `bootstrap --help`。

### English

- New one-stop `pob2 tree plan`: four sections in one call — safe prune and waste cleanup (empty sockets, then dead twigs, then low-ROI detours, with protected life/defence/attribute branches called out separately), global core passives ranked by engine-real `node_power` (`balanced` merges `CombinedDPS` and `TotalEHP`, every other metric scores concrete stat percentages, tiered into near ≤4 / mid 5–9 / far ≥10 with a hint to use `pob2 instill` or jump jewels instead of walking), nearest high-ROI wheels (minimal effective notable packages batch-evaluated for real, tagged `[1.0 +1pt Socket]` and `[1.0 +1pt Bridge Socket]`), and a jewel-socket ROI traffic light (`[Proxy Benchmark]` built on PoB2 `Data/ModJewel.lua` rare-jewel templates with zero unparsed lines across the six archetypes, hybrid pools labelled, and a `[High Travel Cost Warning]` where walking costs too much). Default `diagnose` and `tree inspect` append only 1–2 tree-health lines when waste really exists, with no extra RPCs.
- Engine-side 1.0 topology support: a zero-residue batch copy-on-write `eval_node_paths` kernel with a strict RPC contract (batched add/remove plus `extraModLines`, weapon-set `allocMode`, duplicate-id deduplication, per-candidate error isolation, cloning that leaves no residue), with `pob2 tree rank-wheels` now scored by the engine; the solver gains exact 1.0 Steiner contraction (still exact and sub-millisecond on >2,200-node trees), articulation-point and pendant-subtree pruning for multi-root `From Nothing` bridges, nested safe sub-branch deduplication, a default `maxClusterSize` raised from 6 to 14, and hard guardrails on attributes, elemental resistance caps, `SpiritUnreserved`, life/mana reservations and EHP/DPS drops (`[Defense/Spirit/Attr protected]`).
- `pob2 ground --verify` probes are now overlay-aware for the 1.0 tree and `knowledge status` also discloses which passive tree version is active; proxy jewel modifier lines that cannot be parsed are reported instead of silently scored.
- 1.0 review hardening: an unversioned `pathofexile.com` passive-tree URL now says plainly that PoE1 and PoE2 share that prefix, and — when the engine is available — prepends `[CROSS-GAME WARNING]` below a 50% node-hit rate without ever blocking a valid PoB2 export; an explicit `1.0.0` link against an engine without `TreeData/1_0` now raises `POE2-IMPORT-ERROR` instead of silently falling back to `0_5`; credential redaction is hardened and in-game Build Planner `.build` JSON is now recognised.
- Two delivery gaps from the previous release are closed: the human-readable `pob2 summary` / `pob2 diagnose` text now ends with the very same `[待复核] <reviewReason>` transition boundary the `--json` envelope carries (`0_5` build text stays byte-identical), and the `bootstrap --from-dir` offline-seed error plus all three docs now state that `pob2-engine.zip` and `pob2-zh-pack.zip` must be extracted into the same directory where both `PoE2/` and `Data/bridge` exist (POSIX additionally needs `bin/luajit`, which a SEA install takes from `runtime/bin/luajit` next to the binary); `--target-dir` is now listed in `bootstrap --help`.

## v0.1.16
<!-- announce -->

### 中文

- 同步 PoE2 1.0 官方天赋树：`1_0` 树共 5,425 节点 / 1,326 大点 / 38 基石 / 67 珠宝孔，覆盖 10 个既有职业与 Duelist（Master at Arms、Knight）、Shadow（Assassin、Infiltrator）4 个新升华；珠宝半径统一 `-30%`，并补 67 孔珠宝雷达。1.0 英文机制卡、做装、红字与 Skill / MCP 规则一并全量对齐。
- 新建构筑默认落到 `1_0` 天赋树；既有 `0_5` 构筑照常运行，导入导出与诊断结果均不受影响。
- 打包与让位：`tree_1_0.lua.gz`（263,634 B）随 `assets/data` 打进全部 5 平台产物，运行期原子解压到内容寻址独立缓存并经 `POB2_TREE_1_0_LUA_PATH` 交给引擎，零写入上游 `engine/PoE2/`；一旦引擎目录出现原生 `TreeData/1_0/tree.lua`，覆盖层自动静默退场、不再注入任何环境变量。
- 过渡边界：1.0 宝石、装备与约 15.8% 新增天赋词缀的 ModParser 行待开服后客户端完整解包补齐（`poe2-v0.2.0`），`1_0` 构筑诊断会自动打 `[待复核]` 过渡边界说明。

### English

- The PoE2 1.0 official passive tree is in: 5,425 nodes, 1,326 notables, 38 keystones and 67 jewel sockets, covering the 10 existing classes plus 4 new ascendancies (Duelist's Master at Arms and Knight, Shadow's Assassin and Infiltrator); jewel radius is a uniform `-30%` and a 67-socket jewel radar is included. The 1.0 English mechanics cards, crafting, red-text warnings and Skill / MCP rules are aligned in the same pass.
- New builds default to the `1_0` tree; existing `0_5` builds keep running unchanged, with imports, exports and diagnoses unaffected.
- Packaging and hand-off: `tree_1_0.lua.gz` (263,634 B) ships inside `assets/data` in all five platform artifacts, is unpacked at runtime into an atomically written, content-addressed cache and handed to the engine through `POB2_TREE_1_0_LUA_PATH`, writing nothing into the upstream `engine/PoE2/`; as soon as the engine directory carries a native `TreeData/1_0/tree.lua`, the overlay retires silently and injects nothing.
- Transitional bound: 1.0 gems, items and roughly 15.8% of new passive ModParser lines wait for the full post-launch client unpack (`poe2-v0.2.0`), and `1_0` build diagnoses flag that boundary with `[待复核]`.

## v0.1.15

### 中文

- `ground` 支持原生批量查询：`pob2 ground -q "<词1>" -q "<词2>"`（`-q` / `--query`，最多 10 个自动去重），MCP 侧对应 `poe2_ground({ queries: [...] })`。一次调用返回逐词 `hit`/`miss` 状态、`missedQueries`、`hitQueryCount` 与 `activeEnginePatch`，结果在词间公平分配后按引用完整性裁剪；与位置参数或 `--verify` 混用即拒绝，超出 10 词提示分批。紧凑预算下批量元数据不再被截断丢弃。另需注意：`ground` 之后的 `-q` 是 `--query` 的简写，要安静输出请用 `--quiet` 或把 `-q` 放在 `ground` 之前。
- 新增版本落差止损规则（token guard）：技能文档与 MCP 下发指令都要求，当工具返回的 `enginePatch` / `activeEnginePatch` 低于玩家提问的版本时，新版本专属内容跨主题查 1–2 次无果即停手标 `[PoB2未模拟]`，改用玩家提供的 PN/截图推演，不再换近义词空转。同时把「慢命令必须单跑」的适用范围收紧到真正会拉起 Daemon 的命令（含 `ground --verify`），无 Daemon 的 `ground` 与 `data` 允许串跑，多词查询优先走原生批量。
- 修掉 GGG 限流头记到错误策略键的根因：`X-Rate-Limit-*` 规则、当前命中数与 `Retry-After` 过去按响应头里的 policy 名（`trade-search-request-limit` / `trade-fetch-request-limit`）落盘，而发请求前读的是调用方键（`search` / `fetch`），服务器的惩罚与已用计数因此从未被下一次请求看到，冷却期内仍会继续发包。现在一律并入调用方键，search 与 fetch 各补了回归用例。
- 同一处还修掉一个反向隐患：只带 `X-Rate-Limit-<rule>-State` 而没有对应限值头的响应，过去会把默认滑动窗口整体替换成空限值、让限流形同关闭；现在只有在至少一条规则带真实限值时才替换策略并重锚状态时间戳，`Retry-After` 仍单独生效。
- Trade2 的通用 `code 2` 不再注销会话：`/fetch` 阶段只有 HTTP 401/403、`code 8` 或带登录/授权措辞的 `code 2` 才算会话被拒，未知词缀、非法查询一类纯查询错误只把当次调用降级成 L0，本地配置的 cookie 继续有效。
- 会话过期判定与 `/search` 契约对齐：`/search` 与 `/fetch` 共用同一分类器，`code 2` 的登录/授权措辞覆盖英文与简繁中文（「未登录」「请先登录」「登录已过期」「未授权」），错误文本先脱敏、折成单行并按 240 码点截断后才写进 `warnings[]`。多批取回中后续批次失败时不再丢弃已成功批次，返回部分 L1 条目并在 `warnings[]` 写明保留条数与请求条数；一条都未取到才降级 L0。

### English

- `ground` gains native batch queries: `pob2 ground -q "<term1>" -q "<term2>"` (`-q` / `--query`, up to 10 deduplicated terms), mirrored by MCP `poe2_ground({ queries: [...] })`. One call returns per-term `hit`/`miss` status, `missedQueries`, `hitQueryCount` and `activeEnginePatch`, with results shared fairly across terms and then trimmed under referential integrity; mixing batch terms with positionals or `--verify` is rejected, and more than 10 terms returns a split-the-batch hint. Batch metadata is no longer the first thing dropped when the response has to fit a tight budget. Note that after `ground`, `-q` is shorthand for `--query`; for quiet output use `--quiet` or put `-q` before `ground`.
- New version-lag stop-loss rules (token guard): the skill docs and the MCP-delivered instructions now both require that, when the tool's `enginePatch` / `activeEnginePatch` is lower than the patch the player asked about, content specific to the newer version is dropped after 1-2 misses across topics and marked `[PoB2未模拟]`, falling back to the player's patch notes or screenshots instead of rotating through synonyms. The "slow commands must run alone" rule is narrowed to the commands that really bring up the Daemon (including `ground --verify`); daemon-free `ground` and `data` may be chained, and multi-term lookups should use the native batch form.
- Fixes the root cause behind GGG rate-limit headers landing under the wrong policy key: the `X-Rate-Limit-*` rules, current hit counts and `Retry-After` were stored under the policy name in the response header (`trade-search-request-limit` / `trade-fetch-request-limit`), while the pre-request check reads the caller's key (`search` / `fetch`), so the server's penalty and hit counts were never seen by the next request and the client kept sending through an active timeout. Everything now merges into the caller's key, with regression tests for both the search and fetch policies.
- The same code fixes the opposite hazard: a reply carrying `X-Rate-Limit-<rule>-State` without the matching limit header used to replace the default sliding windows with empty limits, quietly switching rate limiting off. Policy rules are now replaced only when at least one parsed rule carries real limits (and only then is the state timestamp re-anchored); `Retry-After` still applies on its own.
- A generic Trade2 `code 2` no longer expires the session: during `/fetch` only HTTP 401/403, `code 8`, or a `code 2` whose message carries login/authorization wording counts as a rejected session, while pure query errors (unknown stat filter, invalid query) only degrade that single call to L0 and leave the configured cookie alive.
- Session-expiry detection now matches the `/search` contract: `/search` and `/fetch` share one classifier, `code 2` login/authorization wording covers English and Simplified/Traditional Chinese ("未登录", "请先登录", "登录已过期", "未授权"), and error text is redacted, folded to one line and bounded to 240 codepoints before it reaches `warnings[]`. When a later batch of a multi-batch fetch fails, the listings from earlier successful batches are kept and `warnings[]` states how many of the requested ids survived; only a total miss still degrades to L0.

## v0.1.14

### 中文

- 仓库搬到 `Path-of-Agents/pob4agents`：四个安装脚本、`bucket/pob.json` 与 `bucket/pob2.json`、PoE1 与 PoE2 的自更新常量、发版工具链、Issue 模板与全部 README/文档里的 GitHub 侧地址一次性改到新 slug，不再依赖旧路径的 301 重定向（旧名一旦被新仓占用，重定向即永久失效）。GitCode 镜像侧仍指向 `gitcode.com/exilemoulei/pob4agents`，不重建、不弃用。
- `poe1` 的官方构建标记（`guardrails/warnings.py` 的 `_RELEASE_MARK`）按新的 manifest 与下载基址常量重新计算，避免搬仓后新装用户三天后被告知「非官方构建」；`install.ps1` 内嵌的中文首装提示同步换成新地址并保持纯 ASCII。
- Trade2 元数据改为实时取：`leagues` 不再走磁盘缓存，新区/新挑战联赛立刻可见；物品与词缀仍按 TTL 缓存，任一项取到陈旧数据即不复用（不再静默回退到 stale_cache）。`pob2 trade recommend` 输出补一行快照时间戳，标注该结果是 live point-in-time、不可缓存或复用。
- 新增敌方抗性反转反协同审计：识别「把敌人抗性堆成负值以吃暴露/穿透」与正抗性收益互斥的构筑写反情形，纯 DoT 构筑与阈值以下不误报。
- 品质断点审计新增负向协同条目（`negativeSynergies`）：暴露类品质在存在抗性反转时按 `lower_quality_or_0q` 报出，并标注品质来源是固有品质还是古灵异质品质。
- 引擎侧新增 `enemy_resist_probe.lua`，`builds inspect` 与 MCP 的 inspect/diagnose 投影在既有 24 KB / 2.5 KB 预算内透出敌方抗性与 statSet 可见性；新的真引擎用例已并入 `ci-ts.yml` 的 live 引擎门禁。

### English

- The repository moved to `Path-of-Agents/pob4agents`: all four installers, `bucket/pob.json` and `bucket/pob2.json`, the PoE1 and PoE2 self-update constants, the release tooling, the issue templates and every README/doc reference now point at the new slug instead of relying on the old path's 301 redirect (which dies for good if the old name is ever reused). The GitCode mirror side still targets `gitcode.com/exilemoulei/pob4agents` and is neither rebuilt nor retired.
- The PoE1 official-build mark (`_RELEASE_MARK` in `guardrails/warnings.py`) is recomputed from the new manifest and download-base constants, so users are not told their build is unofficial three days after installing it; the embedded Chinese welcome tip in `install.ps1` carries the new address and the file stays pure ASCII.
- Trade2 metadata is fetched live: `leagues` no longer goes through the disk cache, so a new league or challenge league is visible immediately; items and stats keep their TTL cache, and any stale result is no longer reused (no silent `stale_cache` fallback). `pob2 trade recommend` now prints a snapshot timestamp marking the result as a live point-in-time that must not be cached or reused.
- A new enemy resistance inversion anti-synergy audit flags builds where pushing enemy resistance negative for exposure/penetration contradicts positive-resistance scaling; pure-DoT builds and values below the threshold are not reported.
- Quality-breakpoint audits gain negative-synergy entries (`negativeSynergies`): exposure-type quality is reported with `lower_quality_or_0q` when resistance inversion is present, tagged with whether the source is inherent or Gemling alternate quality.
- The engine side adds `enemy_resist_probe.lua`; `builds inspect` and the MCP inspect/diagnose projections surface enemy resistances and statSet visibility inside the existing 24 KB and 2.5 KB budgets, and the new real-engine test joins the live-engine gate in `ci-ts.yml`.

## v0.1.13

### 中文

- 修掉 PoE2 技能品质误报的根因：古灵军团（Gemling Legionnaire）升华专属的异质品质 `altQualityStats`（`Advanced Thaumaturgy`）不再被混进技能固有品质，`pob2 skills` 把 `inherent Q` 与仅在升华生效时的 `gemling alt Q` 分开列出，未点升华时该组恒为 0 并标注未激活。
- 补齐弩弹与多效果宝石：解析 `additionalGrantedEffectId1..N` 并对隐藏子效果做反向聚合，`Ice Shards`、`Galvanic Shards` 一类此前丢掉固有品质的宝石现在固有与异质品质都能正常报出。
- 品质断点审计（`quality_breakpoints`）修正：动态 `engine_lua` 规则加载后不再回退到内置整数品质表；异质品质断点按 `useAltGemQualityStats` 门控并标 `[Gemling: Advanced Thaumaturgy]`；存在外部品质加成（如 `Paragon +5%`、`Skill Gem Quality +2%`）时按 `effectiveQuality` 计算跳变与增量，不再漏报或误报。
- 引擎侧（`agent_probes.lua` + Lua bridge）透出 `useAltGemQualityStats` 与受激活技能组约束的 `effectiveQuality`；天赋树扫描识别 `isMultipleChoiceOption`，覆盖升华小点 `Skill Gem Quality` 与常规大点 `Paragon`，并区分 `[Gemling Alt Quality Unlock]` 与 `[Quality Bonus]`。
- CLI / MCP / Skill 文档同步：`pob2 data gem` 分开固有品质与古灵异质品质，MCP 投影在 24 KB 与 2.5 KB 预算内保留 `active` / `source` 标记，`audit-and-whatif` 修正 `1% MORE` 措辞（实际指武器/护甲品质）并补古灵异质品质的边界说明。
- 菜谱新增 `hollow-form-shield-wall-mainhand-aps` 条目（空形 + 盾墙主手攻速实测），整包重建为 13 条。

### English

- Fixes the root cause behind PoE2 skill-quality misreporting: Gemling Legionnaire ascendancy-only `altQualityStats` (`Advanced Thaumaturgy`) are no longer merged into inherent skill quality; `pob2 skills` lists `inherent Q` and `gemling alt Q` separately, and the latter stays at 0 and is marked inactive unless the ascendancy node is taken.
- Crossbow ammo and multi-effect gems are covered: `additionalGrantedEffectId1..N` are parsed and hidden sub-effects aggregated through a reverse lookup, so gems such as `Ice Shards` and `Galvanic Shards` that previously lost their inherent quality now report both inherent and alternate quality.
- Quality-breakpoint audits (`quality_breakpoints`) are corrected: the builtin integer quality table is no longer used as a fallback once dynamic `engine_lua` rules are loaded; alternate-quality breakpoints are gated on `useAltGemQualityStats` and tagged `[Gemling: Advanced Thaumaturgy]`; jumps and deltas are computed against `effectiveQuality` when external quality bonuses (for example `Paragon +5%`, `Skill Gem Quality +2%`) are present, so they are neither missed nor invented.
- The engine side (`agent_probes.lua` plus the Lua bridge) now exposes `useAltGemQualityStats` and an active-group-guarded `effectiveQuality`; tree scanning recognises `isMultipleChoiceOption` and collects both ascendancy small `Skill Gem Quality` nodes and regular `Paragon` notables as external quality sources, distinguishing `[Gemling Alt Quality Unlock]` from `[Quality Bonus]`.
- CLI, MCP and skill docs are kept in step: `pob2 data gem` separates inherent from Gemling alternate quality, MCP projections keep the `active` / `source` markers inside the 24 KB and 2.5 KB budgets, and `audit-and-whatif` corrects the `1% MORE` wording (it is weapon/armour quality) and adds the Gemling alternate-quality boundary.
- A new cookbook entry, `hollow-form-shield-wall-mainhand-aps`, records the Hollow Form plus Shield Wall main-hand attack-speed measurements; the bundle is rebuilt at 13 entries.

## v0.1.12

### 中文

- 菜谱（Cookbook）落地：PoE2 机制条目以单一真源随包内置（`assets/data/mechanics_cookbook.json.gz`，首批 9 条实测范例、整包 12 条），`pob2 knowledge` 直接报出条目总数与 active / needs_reverify / stale / upstream_fixed / retired 分布及证据等级，`diagnose`、`ground` 与 MCP 工具一并接入，机制结论不再只靠模型记忆。
- 菜谱投稿收紧到 v2 契约：未知字段与原型污染键、占位实体名、`severity=gate` 缺 gate 问题、`advisory` 反而带 gate 问题、机制类条目缺 `https` 证据链接、导流域名等一律拒绝，并对全字段做注入扫描；`pob2 cookbook draft` 在本地校验草稿并生成预填确认链接，MCP `poe2_submit_cookbook` 只在玩家确认后提交，`submitted_via` 由签名令牌决定，公开侧无法伪造成 `mcp_agent`。
- 新增独立菜谱站点 `@pob4agents/pob2-cookbook`：无登录浏览与投稿，白皮书式排版，中英切换与关键词搜索、分类 / 严重度 / 版本 / 状态筛选在禁用 JS 时仍可用；表单带签名令牌、蜜罐、最小填写时间与限流，`/internal/agent-submissions` 只接受回环地址并拒绝任何代理转发头。
- craft v2 求解器加固：`ssp_v2` 升级为 29-bit 超图，纳入 Catalysing / Greater Exalt、Abyss Mark 与魔法种子套利，输出决策树并可用 `verify-playbook` / `emulate` 复算；新增 `--open-prefix`、`--open-suffix`、`--magic-seed-buyout`、`--catalyst-refill-cost` 与 `plan-v2 --auto-target`。
- Boss 系 omen 现在按基底门控（仅武器与首饰，法杖、箭袋排除），`Omen of Catalysing Exaltation` 的品质权重改为 20% 上限之后按每点品质 0.12 分段，与实机模拟器的命中率一致；任何依赖品质的概率都封顶为 `empirical_estimate`，不再当作确定值报。
- 新增 Solved Exile 的 PoE2 构筑分享链接导入，带重定向与页面脚本扫描加固。
- 显式 `--engine-ref` 现在跨源真正生效：本地状态记录引擎来源，ref 与来源都匹配才复用缓存；旧版 Runic Ward 计算改为三态探针（快路径 → `CalcDefence.lua` 指纹 → fail-closed 未知），给出明确诊断而不是静默算错。

### English

- Cookbook lands: PoE2 mechanics entries ship inside the package as a single source of truth (`assets/data/mechanics_cookbook.json.gz`, 9 measured exemplars out of 12 entries), `pob2 knowledge` reports the entry count plus active / needs_reverify / stale / upstream_fixed / retired breakdown and evidence tiers, and `diagnose`, `ground` and the MCP tools consume the same entries instead of relying on model memory alone.
- Submissions are held to the v2 contract: unknown and prototype-pollution keys, placeholder entity names, a `severity=gate` entry without a gate question, an `advisory` entry carrying one, mechanics entries without an `https` evidence link, and guide-farm domains are all rejected, with anti-injection scanning across every field; `pob2 cookbook draft` validates a draft locally and emits a pre-filled confirmation link, and MCP `poe2_submit_cookbook` submits only after the player confirms, with `submitted_via` taken from the signed token so public clients cannot spoof `mcp_agent`.
- A standalone cookbook site, `@pob4agents/pob2-cookbook`: no-login browsing and submission, editorial white-paper layout, Chinese/English switching, keyword search and category / severity / patch / status filters that still work without JavaScript; the form carries signed one-time tokens, a honeypot, a minimum fill time and rate limits, and `/internal/agent-submissions` accepts loopback peers only and rejects every reverse-proxy forwarding header.
- The craft v2 solver is hardened: `ssp_v2` becomes a 29-bit hypergraph covering Catalysing / Greater Exalt, Abyss Mark and magic-seed arbitrage, emits a decision tree and can be re-checked with `verify-playbook` / `emulate`; new `--open-prefix`, `--open-suffix`, `--magic-seed-buyout`, `--catalyst-refill-cost` and `plan-v2 --auto-target`.
- Boss omens are now gated by base type (weapons and jewellery only; sceptres and quivers excluded), and `Omen of Catalysing Exaltation` weight is a piecewise curve of 0.12 per point of quality past the 20% cap, matching the live emulator hit rates; any quality-dependent odds are floored at `empirical_estimate` instead of being reported as certain.
- New Solved Exile PoE2 build-share import, with hardened redirect and page-script scanning.
- An explicit `--engine-ref` now really takes effect across sources: the local state records the engine source and the cache is reused only when both ref and source match; legacy Runic Ward calculations go through a three-state probe (fast path → `CalcDefence.lua` fingerprint → fail-closed unknown) and report a clear diagnostic instead of silently mis-computing.

## v0.1.11

### 中文

- 远程 MCP 服务端注入防幻觉规则，并新增 `poe2_get_guide` 专题指导（audit / craft / trade / mechanics）；`diagnose` 投影压到 24 KiB 以内，长响应不再被客户端整体截断。
- `inspect` 返回更完整的原文：天赋、技能与套装视图按投影预算分级裁剪，关键原文不再被整段砍掉。
- 红字疑似条目聚合为一条并联动 ConfigOptions 开关：`coreSuspects` 原文与其对应开关一并给出，仍需人工确认后才落盘，不自填 `red_text_ack`。
- 多套装试算：`poe2_what_if(action='switch_set')` 可按 `itemSets` / `skillSets` / `specs` / `configSets` 切换并对比切换前后差异，切换失败按快照回滚并校验恢复后的摘要。
- 导入器 WeGame granted-skill 等级前缀正则改为线性匹配（修掉 CodeQL 多项式回溯告警 97），实际捕获内容不变。
- 依赖升级：TypeScript 组 3 项、GitHub Actions 组 2 项。

### English

- The remote MCP server now injects anti-hallucination rules and a `poe2_get_guide` topic guide (audit / craft / trade / mechanics); `diagnose` projections stay under 24 KiB, so clients no longer truncate long responses wholesale.
- `inspect` returns fuller raw text: tree, skill and set views are trimmed against a projection budget instead of losing whole passages.
- Red-text suspects are aggregated into a single entry linked to its ConfigOptions switches, with the `coreSuspects` raw text listed beside them; nothing is written back until it is explicitly confirmed, and `red_text_ack` is never auto-filled.
- Multi-set trials: `poe2_what_if(action='switch_set')` switches `itemSets` / `skillSets` / `specs` / `configSets` and diffs before and after, rolling back to a snapshot and re-verifying the restored digest when a switch fails.
- The importer's WeGame granted-skill level prefix regex is now linear (resolves CodeQL alert 97, js/polynomial-redos) with unchanged capture behaviour.
- Dependency bumps: the TypeScript group (3) and the GitHub Actions group (2).

## v0.1.10

### 中文

- 远程 MCP 服务端返回 413 时，会先把被拒的请求体读完再结束响应：用 chunked 上传超大 body 的客户端不会再撞上连接被重置，而是稳定读到 413 与 JSON 错误体（此前 Node 在响应结束时拆连接，把对端仍在写的字节变成写侧 ECONNRESET）。
- 这个读空动作带着 8 MiB / 5 秒上限，超限立即断开，不会为恶意请求无限读盘；回归用例覆盖了限速写入的客户端与写侧零错误。

### English

- The remote MCP server now drains a rejected request body before it ends the response: clients that stream an oversized chunked body no longer hit a connection reset and reliably read the 413 with its JSON error body (Node used to tear the socket down on response finish, turning bytes the peer still had queued into a write-side ECONNRESET).
- That drain is bounded at 8 MiB / 5 s and disconnects the moment it is exceeded, so a hostile request cannot keep it reading forever; regression tests cover a paced writer and assert zero write errors.

## v0.1.9

### 中文

- 未翻译中文词缀不再被当成小问题：`pob2 diagnose` 把这类词缀升格为 CORE 级告警，并标注它疑似影响的属性方向（生命 / 抗性 / 回复 / 速度等），同时收紧误报、修掉同名双戒被去重吞行的问题。
- `pob2 item inspect` 对暗金与专属词缀未命中基底工艺池的情况改写提示文案：说明该词缀只是不在基底工艺池里，而不是没参与 PoB2 计算，避免误导。
- WeGame 与精魂链路继续加固：来源切套时给出精魂提示，终局角色主线补上 100 精魂的透明引导（含 `what-if apply --target` 槽位与 `list_config` 读取失败防护），`pob2 spirit` 的辅助宝石精魂保留拆分与 Lua 探针覆盖一并补齐。
- 导入写回 XML 时补全实体转义与非 ASCII / 控制字符防护，PoB2 worker 不再因异常字符解析失败；带语言前缀的 poe2db.tw PoB 链接（如 `/cn/`、`/tw/`）现在也能直接导入。

### English

- Untranslated Chinese modifiers are no longer treated as a minor note: `pob2 diagnose` promotes them to a CORE-level warning, names the stat direction they likely affect (life, resistances, recovery, speed and so on), tightens false positives, and stops a duplicate-name ring pair from swallowing a line.
- `pob2 item inspect` now words unique and exclusive affixes that miss the base craft pool correctly: the modifier simply is not in that pool, it is not excluded from PoB2's calculation.
- The WeGame and Spirit paths are hardened further: source switching explains the Spirit cost, endgame characters get transparent guidance for the 100 Spirit main line (including the `what-if apply --target` slot and a guard for `list_config` read failures), and `pob2 spirit` keeps support-gem Spirit reservation split out with fuller Lua probe coverage.
- XML written back by the importer now escapes entities and guards non-ASCII and control characters, so the PoB2 worker no longer fails to parse them; poe2db.tw PoB links with a language prefix (`/cn/`, `/tw/`) import directly.

## v0.1.8

### 中文

- 国服 Trade2 词典对齐：补齐国服符文/灵核/雕像译名（280/287）、装备基底（1,762/1,768）与符文灌注目录（875/875，含 `闪电风暴`），Issue #220 实测的国服符文与灵核现已全部可识别。
- 新增国服词缀增量补丁 SSOT（`wegame_cn_stat_patch.json.gz`，68.8 KiB）：覆盖 2,562 条 0/1 占位符词缀与 830 条离线国服暗金名，`Against the Darkness` 549 条离线/在线全通；统一 `also grant`、`grant:`、`have`、`bonded:` 的加号归一化，简繁精确键消歧并过滤繁中脏碎片，曝晒元素词保真，`Runic Ward` 保持引擎原样拼写。
- 多行词缀解析加固：支持 3/2 行前向滑窗（`The Adorned`、`无根之源` 拆行零告警、87/88 繁中多行词缀、萨满/非萨满双行 `Bonded:` 与隐式续行合并，防止 PoB2 错吸显式词缀），星团复合前缀递归与魔法基底最长子串后缀回退。
- 装备内嵌珠宝导出：按 PoB2 12 个装备部位 × 6 槽导出独立 `<Item>` 并绑定对应 `Jewel Socket`（覆盖手套、腰带等内嵌珠宝），端到端真 PoB2 联调确认属性准确计入。
- CI 覆盖率门禁：新增离线 SSOT 覆盖率门禁与 `live-engine` 真引擎全量覆盖率作业（`pass=1, fail=0, skipped=0` 强断言）。

### English

- Trade2 CN dictionaries aligned with the official realm: WeGame rune/soul-core/idol names (280/287), equipment bases (1,762/1,768) and the rune instill catalog (875/875, including `Lightning Storm`) are filled in, so every rune and soul core reported in Issue #220 now resolves.
- New lightweight CN stat patch SSOT (`wegame_cn_stat_patch.json.gz`, 68.8 KiB): 2,562 zero/one-placeholder stats and 830 offline CN unique names are covered, `Against the Darkness` passes all 549 offline and online cases, plus-sign normalization for `also grant`, `grant:`, `have` and `bonded:` is unified, simplified and traditional keys disambiguate exactly, traditional-Chinese fragments are filtered out, exposure element words survive, and `Runic Ward` keeps the engine spelling.
- Multiline stat parsing hardened: 3/2-line forward windows cover `The Adorned` and `无根之源` with no warnings, 87 of 88 traditional-Chinese multiline stats, and shaman/non-shaman two-line `Bonded:` plus implicit continuation merging without letting PoB2 absorb explicit stats; cluster compound prefixes recurse and magic bases fall back to longest-substring suffixes.
- Equipment jewel sockets export natively: each of PoB2's 12 equipment slots and 6 sockets becomes its own `<Item>` bound to the matching `Jewel Socket` (gloves, belts and the like), verified end-to-end against a live PoB2 for accurate stat accounting.
- CI coverage gates doubled: an offline SSOT coverage gate plus a `live-engine` full-coverage job with a hard `pass=1, fail=0, skipped=0` assertion.

## v0.1.7

### 中文

- 远程 MCP v2 服务：新增可独立部署的 PoE2 MCP 服务器，兼容 MCP `2026-07-28` 与 `2025-11-25` 两代客户端，内置 OAuth 2.1 多租户、引擎池与只读结果缓存；工具集扩到 8 个，新增 `what-if` 写回与 `poe2_export_build`，握手与工具调用分别限流，Gemini 等无状态客户端可直接接入。
- WeGame 导入继续加固：修好自带技能绑定与任务奖励对齐、复合余项占位符、护符/状态/珠宝元数据与翻译缓存，补齐 TW Ranger / Shadow 起点矛盾、`stats.json` 精确冲突与珠宝半径计分守卫。
- PoE2 1.0 预备：core、analyzer、solvers、importers 全量适配 1.0 数据结构与武器基底名词，新增 1.0 武器类型并解除第二武器栏位的交易槽绑定；缺半径的 From Nothing 珠宝不再让载入崩溃，引擎 Lua 报错会点名文件、行号与函数。
- 汉化与引擎维护：跟进上游 PobTools-zh `v1.8.16` 汉化包，GitHub 更新模式可直接刷新汉化；新增 `--engine-ref` 指定引擎版本；引擎文件被截断时自愈，GitCode 桶地址自动加缓存穿透参数。
- 安装与性能：`install-poe2.ps1` 在 PowerShell 5.1 下不再刷下载进度条；MCP 与 Lua 桥接层加入 LuaJIT GC/RSS 回收、按引擎与天赋树版本隔离缓存，长时间高频调用更稳。

### English

- Remote MCP v2 server: a separately deployable PoE2 MCP server that speaks both the `2026-07-28` and `2025-11-25` protocols, with OAuth 2.1 multi-tenancy, a built-in engine pool and a read-only result cache; the tool set grows to eight, adding `what-if` write-back and `poe2_export_build`, handshakes and tool calls are rate limited separately, and stateless clients such as Gemini work out of the box.
- WeGame imports keep getting harder to break: granted skills bind correctly and stay aligned with quest rewards, composite remainder placeholders, charm/state/jewel metadata and the translator cache all hold, and TW Ranger/Shadow starting-point contradictions, exact `stats.json` conflicts and jewel radius scoring are now guarded.
- PoE2 1.0 preparation: core, analyzer, solvers and importers are adapted to 1.0 data and weapon base nouns, new 1.0 weapon types are supported and weapon 2 is unbound from its trade slot; From Nothing jewels without a radius no longer crash the load, and engine Lua errors name the file, line and function.
- Localization and engine upkeep: the upstream PobTools-zh `v1.8.16` pack is followed and can be refreshed from GitHub update mode, `--engine-ref` pins an engine version, truncated engine files heal themselves, and GitCode bucket URLs are cache-busted.
- Install and performance: `install-poe2.ps1` no longer spams the PowerShell 5.1 download progress bar, and the MCP and Lua bridge layers recycle LuaJIT GC/RSS and scope caches by engine and tree version for steadier long high-frequency use.

## v0.1.6

### 中文

- 做装求解器升级到 CraftSolver v2：新增独立超图 SSP v2 引擎与 jackpot 单一真值源，`pob2 craft plan-v2` / `next-v2` 按阶段编排多步制作路径并接 Trade2 实时查价（含 `securable` 定价），旧版 `craft` 查询行为零回归。
- WeGame 导入修复：自带技能（granted skills）正确绑定 `source` 并与 `questRewards` 对齐，补齐 `customMods` 空集回退、复合余项占位符与多行任务点累计/分层取消，护符禁用与 `what-if` 非派生字段不再丢失，charm/state/jewel 元数据保留。
- 安全与只读加固：清零 65 条历史 TypeScript CodeQL 告警（多项式 ReDoS 改为 O(n) 线性扫描器、读写原型污染守卫），Lua 探针与 CoW 刷新增加守卫，`update --check` 与引擎检查严格零写盘。
- 引擎与 CI：新增 Linux 真实 PoB2 引擎 CI 作业，强化 Spirit RPC 与精简清单路径校验，CI 引擎缓存未命中时强制 bootstrap，窗口/护符状态陷阱修正。
- 发布通道：正式版 `poe2-v*` Release 发布后自动接管仓库 `/releases/latest`（预发布与草稿仍保持 `--latest=false`），PoE1 安装脚本与自更新链路改为读取 `bucket/pob.json`，两轨发布互不干扰。

### English

- CraftSolver v2: a standalone hypergraph SSP v2 engine with a jackpot SSOT now backs `pob2 craft plan-v2` / `next-v2`, which orchestrate multi-step crafting paths by stage and price them live through Trade2 (`securable` included); legacy `craft` queries behave exactly as before.
- WeGame import fixes: granted skills bind their `source` correctly and line up with `questRewards`; empty `customMods` fallbacks, composite remainder placeholders, and multi-line quest point accumulation/cancellation are fixed, charm disabling and non-derived `what-if` fields are preserved, and charm/state/jewel metadata survives the round trip.
- Security and read-only hardening: all 65 historical TypeScript CodeQL alerts are cleared (polynomial ReDoS replaced with O(n) linear scanners, prototype-pollution guards on read and write); Lua probes and CoW flushing gained guards; `update --check` and engine checks are strictly zero-write.
- Engine and CI: a new Linux live PoB2 engine CI job, stricter Spirit RPC and slim-manifest path validation, forced bootstrap when the CI engine cache misses, and window/charm state trap fixes.
- Release channel: stable `poe2-v*` releases now take over the repository's `/releases/latest` after publishing (prereleases and drafts stay `--latest=false`), while the PoE1 installers and self-updater read `bucket/pob.json`, so the two tracks no longer compete.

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
