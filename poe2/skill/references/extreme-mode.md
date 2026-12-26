# PoE2 xQc Mode (`pob2 extreme`, Beta) — Reference

> **Beta (xQc Mode)**: single-daemon read-only local optimization (~1-2 min, ~4K-7K tokens, zero source mutation); multi-subagent clients may optionally fan out on top for cross-archetype deep research (outer loop drives token cost). Feedback welcome.
>
> **【xQc 模式（公测中）】**：CLI 约 1-2 分钟只读光速打底（仅约 4K-7K Tokens，不改原档）；支持多子代理的客户端可在此之上并发多路深挖跨流派更优解（仅多路并发深研明显耗额度），欢迎试用并反馈误判。

- **底层（CLI 本体）**：单 Daemon 本地只读演算，约 1–2 分钟光速打底、仅输出约 4K–7K Tokens，原档 SHA-256 零篡改，自动产出多档优化底稿与红字雷区清单。
- **上层（可选多子代理并发深挖）**：支持多子代理的 AI 客户端可在此只读底稿之上并发拉起多路子代理，同步搜天梯、比双服市集、拆未模拟机制寻找跨流派更优解（单跑底层很省额度，仅多路并发深研才会明显消耗 Token）。

## 1. Command Signature

```powershell
pob2 extreme [source] [--clipboard] [--target <slot>] [options]
  [source] | --clipboard            # Optional direct URL/@file/share-code/XML (ephemeral slot when --target & --apply omitted)
  --autonomous                      # Explicit user-authorized bypass past core red-text gate (keeps NEEDS-IN-GAME-CHECK)
  --profile <budget|balanced|endgame|boss|all>   # Default: all (Pareto frontier across all 4 tiers)
  --budget-div <n>                  # Optional Divine Orb budget ceiling
  --overcap <n>                     # Default: 15 (elemental overcap floor)
  --chaos-floor <n>                 # Default: 75 (chaos resistance floor)
  --max-rounds <n>                  # Default: 3 (1..10)
  --max-seconds <n>                 # Default: 180 (wall-clock circuit breaker)
  --inject-allocates <slot:n1,n2>   # Repeatable; injects missing Megalomaniac Allocates into isolated __shadow
  --override-json <file|json>       # Optional userOverrides (confirmedAffinities / sustainConfirmed / replacedDesecratedSlots / bypassVetoIds)
  --allow-in-game-unverified        # Default off; separates SURVIVED vs NEEDS-IN-GAME-CHECK
  --export-format <code|build|poe2db> # Repeatable/comma-separated; code & build stay 100% offline (poe2db rejected under --offline)
  --apply                           # Commit chosen surviving tier to --target (pushes undo stack; default off keeps source SHA-256 untouched)
  --apply-tier <budget|balanced|endgame|boss> # Optional explicit tier to commit when --apply is set
  --realm <intl|tw|cn>              # Realm for 0-API offline securable tradeLink on surviving unique swaps (default: intl)
  --json                            # Clean stdout JSON (schemaVersion: "1.0", experimental: true)
  --out-dir <path>                  # Deterministic artifacts: extreme-base.xml, extreme-cand-<tier>.xml/.code.txt/.build, veto-ledger.json, extreme-replay.log
```

## 2. 7-Phase Single-Daemon CoW Pipeline

1. **P0 Snapshot & Hygiene**: SHA-256 locks `--target` (Invariant I1: zero mutation); strips synthetic `*(Supports)` / `removed="true"` clone groups on isolated `__shadow`; preserves `{enchant}`/`{rune}`/`Catalyst`/`Runic Ward`/`Twice Corrupted`/`isSocketBound`; flags empty `Megalomaniac` metadata and applies `--inject-allocates`.
2. **P1 Pre-Flight Self-Audit**: Reuses unified `RedTextGate` + `baseFlags` probe, offline-vs-engine missing gem detection (`engineMissingGems[]`), `LOCKED_BRIDGE` bridge protection, `classMaxWeaponSets` (2 vs Duelist Master at Arms 3), universal trigger/interval frequency model (`minUseTime` & `avgActive = min(limit, duration / spawnInterval)`), `BuildSemanticProfile` (`ProxyJewel`), `HardFloorsMet`, and Verisium Anvil `LevelReq <= 55` alerts.
3. **P2 Native Shadow Configs**: Constructs `SHADOW_SUBZERO_RES`, `SHADOW_BOSS`, and `SHADOW_CLEAR` using strictly native PoB2 Config keys (Invariant I2: zero hidden `--custom-mods`).
4. **P3 Serial Candidate Mining**: Mines supports under shadow configs, single-socket runes/soul cores/idols, amulet instills, tree prune -> positive `rank-wheels`/`steiner` re-allocation (`tree_swap`), occupied-socket-aware jewels, and offline single-slot unique upgrades (`UniqueDB` only, skipping protected `{enchant}`/`Desecrated`/`Twice Corrupted`/`Mirrored`/`isSocketBound`/core-unique slots, with 0-API `securable` `tradeLink` and **zero** live `/api/trade2` network calls; `priceSnapshot.enabled` is always `false`).
5. **P4 7-Gate Adversarial Veto**: Deterministic veto ledger across `G1_ILLUSION`, `G2_TAG_LOCK`, `G3_LEGALITY`, `G4_CLIFF`, `G5_AFFINITY`, `G6_COST_REALISM`, and `G7_TRUE_DPS` (with transparent `--override-json` audit trail).
6. **P5 Joint Stacking & Cliff Re-Check**: Greedy + backtracking tier stacking honoring 3-prefix rare caps, `limit=1` Lineage/unique caps, deterministic `fix-gaps` remediation (attribute respec, single-socket resist/attr/spirit runes, jewelry catalysts) + `buildTags`-filtered `spirit` knapsack rescue/repacking (Darkness-vs-Rage safe, `spiritUnreserved >= 0`), and `<2%` convergence / `--max-rounds` / `--max-seconds` circuit breakers.
7. **P6 Pareto Report, Offline Export & Optional `--apply`**: Emits clean `--json` (`schemaVersion: "1.0"`) or Markdown report with two-tier xQc Mode (Beta) banner, optional `--export-format code|build|poe2db` (`code`/`build` 100% offline; `poe2db` rejected under `--offline`), optional explicit `--apply` (`--apply-tier`) pushing onto `pob2 undo` history, safe placeholder notes for engine-missing 1.0 gems, and full Invariant I8 secret/token redaction.

## 3. 上层多子代理并发用法提示与硬护栏（Optional Client Fan-Out）

- `pob2 extreme` CLI 本体严格单 Daemon 本地只读运行，**不会**自行拉起任何子代理或联网发包。
- 仅在支持多子代理的 AI 客户端、且用户明确要求深度跨流派寻优时，可在 `pob2 extreme --out-dir <dir>` 产出的只读底稿（`extreme-base.xml`、`extreme-cand-*.xml`、`veto-ledger.json`）之上并发分派只读子代理（例如同步调研天梯构筑、对比国际服/国服 `securable` 市集价差、拆解 `NEEDS-IN-GAME-CHECK` 未模拟机制）。
- 并发研究全程以底稿与报告为输入，**严禁**写回或污染原始构建槽位（`--target` 保持 SHA-256 零篡改）；所有最终改动仍需玩家确认后再落地。
- **衍生 XML 回灌全量硬校验红线**：任何手工或子代理生成的衍生 XML，在进入最终对比矩阵或向玩家推荐前，必须回灌 `pob2` 完成全量硬校验——包括角色等级合法天赋点数上限、天赋树 BFS 连通零孤岛、3 前缀 + 3 后缀词缀池与职业切换点合法性、苍白王谕（Pale Sovereign's Demand）亲和档位、`isSocketBound` 与限 1 镶嵌物约束；未过校验的构筑草案严禁入表。
- **MoM 生存防坑红线**：100% Mind over Matter（MoM）构筑严禁把 `LifeUnreserved` 当成一击线而建议牺牲大额魔力池（如拔除关键精魂光环或牺牲胸甲平盾/高魔前缀）；严禁仅凭未计入未映射护卫层、魔力残片溢出或持续回蓝吸纳的静态 `TotalEHP`，建议砍掉护卫层或核心回蓝节点。
- **终局先祖探险日志恩赐（Logbook Boons）红线**：严禁将终局先祖探险日志恩赐（Logbook Boons）当作默认“免费白嫖”写死进全部分支的精魂与抗性溢抗达标前提；如某方案依赖特定恩赐，必须显式单列前置假设并给出无恩赐基线。
