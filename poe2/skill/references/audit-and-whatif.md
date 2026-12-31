# PoE2 `1.0` Build I/O, Audit, CoW What-If, Solvers & Lifecycle Reference

## 1. Input Hygiene & Build I/O
- **Long Share Codes / XML (`> 4,096` chars)**: Never paste inline or rewrite into a temp file. Use `pob2 load --clipboard`, `pob2 load @build.xml`, or `pob2 import -`.
- **Supported Sources**: `pobb.in`, `poe2db.tw`, `poe.ninja/poe2` (character `/builds/...`, `/profile/...`, `/pob/<id>`; fallback: `Copy PoB Code` + `--clipboard`), `solvedexile.com` (`/u/<handle>/<slug>` or `/b/<id>`; fallback: press `C` + `--clipboard`), `d2core.com` (`?bd=<id>[&var=N]`; daemon-free notes via `pob2 notes <d2core_url> [--var N] [--no-comments] [--section id]`), `maxroll`, passwordless CN WeGame link, local XML (`@file`), or share code.
- **WeGame & Missing Files**: Report all WeGame `warnings` verbatim (never claim lossless import). Stop after 1 `not found` on local paths and ask the user.
- **Single-Command Rule & Read-only exemption**: Never chain daemon-touching or slow commands (`load`, `import`, `diagnose`, `what-if`, `item inspect`, `trade recommend`, `ground --verify`) with `;` or `&&`. **Read-only exemption**: daemon-free `pob2 ground` (without `--verify`) and `pob2 data` (`<15 ms`) MAY chain with `;`, and multi-term queries should use native batch `pob2 ground -q "<k1>" -q "<k2>"` (1..10 terms, deduplicated). Prefer default Markdown, finish initial triage in 5–8 steps (`item inspect` max 1–2 slots), never dump `--json` to `/tmp/*.json` for script parsing, and narrow truncated dumps via `--fields`/`--section`.
- **Version-Gap Cross-Topic Stop-Loss**: Per-concept 2-lookup stop-loss (`[PoB2未模拟]`); if `enginePatch` lags the user's patch, stop after **1–2 total lookups** across new-patch topics once they return 0 hits, mark `[PoB2未模拟]`, and reason from user-supplied notes/screenshots.
- **Core Read Commands**:
  ```powershell
  pob2 load <source> [--target main|compare] | pob2 import <source> [--load] [--xml-out out.xml]
  pob2 diagnose [--target main] [--overcap 20] [--chaos-floor 0] [--node-power] [--all-red] [--section S] [--fields F]
  pob2 summary [--target main] [--section S] [--fields F] | pob2 audit [--target main] [--overcap 20] [--chaos-floor 0] [--all-red]
  pob2 compare [REF_SLOT|REF_SOURCE] [--normalize-config] [--slot-gaps] [--ref-target ref] [--target main] | pob2 diff <source> [--target main]
  # `--normalize-config` aligns both builds under `PinnacleSustained` (`rawRatio = configInflationRatio x normalizedRatio`), runs single-session Lua CoW per-slot Top 3 gear attribution (atomic 2H/1H+Offhand pairs, `unmetRequirements` gating, item-granted skill carry, WS1/WS2/WS3 respect), and attaches the prerequisite diff card (gem levels/quality, level/passives, Spirit shortfall, missing buffs/curses, `[stale-pre-1.0-build]`).
  pob2 items [--squire] [--slot S] [--include-raw] | pob2 skills [supports ...] | pob2 tree | pob2 config | pob2 notes [<d2core_url> [--var N] [--no-comments] [--section S]]
  pob2 export [--format code|xml|build] [--xml] [--merge-stages] [--write-game-dir] [--share poe2db [--lang en|zh-CN|zh-TW]] [--drop-weapon-set 1|2|3]
  # Pure in-game `.build` JSON: run `pob2 export --format build --out <file.build>` WITHOUT `--json` (`--json --out` writes the CLI JSON envelope `{ok, game, ...}`, not raw `.build` JSON).
  pob2 tree weapon-set clear <1|2|3> [--apply] [--target main] # Dry-run by default (strip WS3 before poe2db.tw sharing)
  pob2 data --queries @q.json [--realm intl|tw|cn] [--limit 5] [--full] # <15ms cross-domain offline batch (<=25 queries; inline JSON or `-` stdin)
  pob2 data <gem|unique|mod|base|rune|companion|translate|tree|supports> -q "<t1>" -q "<t2>" [--limit 5] [--full] # <15ms single-domain multi-query batch
  pob2 data tree [<kw>] [--id <id1,id2,...> [--neighbors]] [--class <name>]  # <15ms daemon-free search/ID lookup (switchVariants, classesStart, WS eligibility, neighbors)
  pob2 ground "<kw>" [--category C] [--limit 5]                # <15ms daemon-free single grounding
  pob2 ground -q "<k1>" -q "<k2>" [--category C] [--limit 5]   # <15ms daemon-free batch grounding (1..10 terms; forbids --verify)
  ```
- `--section`/`--fields` project read responses (invalid paths exit `1`, `POE2-INVALID-FIELD` with `details.availableFields` listing up to 40 1st/2nd-level field paths); `redTextGate` always survives projection on `diagnose`/`audit`.

## 1.5 PoB2 Red-Text / Unsimulated Mechanic Gate (Plan A Protocol)
1. **Phase 1 (Recon)**: Run `pob2 load` + `pob2 diagnose` (`--all-red` only when needing inactive weapon-set `lowRelevance` lines).
2. **When `redTextGate.required === true`**:
   - **Inspect / Health-Check**: Output one report separating "PoB2 原生实算基线" and "PoB2 红字 / 未模拟影响清单（来源、字面机制、影响方向）" plus core confirmation reminder; never fabricate multipliers.
   - **Optimize / Regear / Tree / Trade / Craft**: **STOP IMMEDIATELY** before calling `trade recommend`, `tree plan|prune`, `what-if`, `craft for-slot`, `skills supports`, `instill rank`, `rune rank`, or `fix-gaps`. Present baseline, `coreSuspects` (max 3), and `confirmPrompts` to confirm actual trigger behavior and locked core uniques/passives.
3. **Phase 2 (After User Confirmation)**: Lock confirmed core uniques/passives (`tree prune --protect <ids>`, skip locked slots), pass `--red-text-ack <gateKey>`. Only run `what-if config --custom-mods "<txt>"` when explicitly requested, always preserving `hypothetical: true` / `[用户假设推演，非 PoB2 原生实算]`.
   - **Enemy-Side Mod Hard Ban (`wont-do E-01`)**: `customMods` injects strictly into player `modList` and ignores `enemyModList` (`ConfigOptions.lua:2280-2296`); never put monster/map mods into `--custom-mods`.

### 1.5.1 偏差定位四步法（PoB2 面板 ≠ 国服面板时）
当同一角色的 **PoB2 面板** 与 **国服游戏自己的面板** 对不上时，按顺序走，不要跳步：
1. **mod 级 tabulate**：用 `pob2 item inspect`（或 `--full` 的 `items`）把两边逐条 mod 摊平，按 stat 文本对齐，找出**只在一侧出现**的 mod 行。
2. **算术闭合**：对差值字段做一次算术还原（哪个 mod 的数值 × 哪个乘区能凑出差值）。凑不出来的差值不要归给任何一条 mod。
3. **交叉验证**：换一个口径再验一次（`pob2 what-if` 换装同族装备 / `pob2 ablate` 摘掉可疑来源）。两次口径一致才认定是 PoB2 侧差异。
4. **三分类定责**：把每条差异归到 **① PoB2 引擎侧**（不回灌、不改上游数据）、**② PoB2 未建模**（走 §1.5 红字/未模拟清单，标 `[PoB2未模拟]`）、**③ 本地数据侧**（词典/基底/quest 喂错，改数据并复跑闸门）。
   - 判定"PoB2 引擎侧"必须有**受控实验**证据（改一个因子、其余固定、差值按预期移动）；只有单角色观测**不足以**定责。
   - 角色专属的差值数字（例："life +218"）**只进本地报告**，不进 `mechanics_facts.json` 这类全局事实卡。

## 1.6 JSON Envelope, Exit Codes & CLI Migration
- **Envelope**: `rc=0`: `{"ok":true,"game":"poe2",...}`; `rc=1`: `{"ok":false,"game":"poe2","errorKind":"...","code":"POE2-...","error":"..."}`.
- **Common `rc=1` Codes**: `POE2-REQUEST-ERROR`, `POE2-INVALID-ARGS`, `POE2-INVALID-FIELD`, `POE2-NO-BUILD`, `POE2-UNKNOWN-BASE`, `POE2-CROSS-GAME-BLOCK`, `POE2-NO-OP`, `POE2-CLI-MIGRATION`, `POE2-RUNTIME-DIR-PERMISSION`, `POE2-INPUT-TOO-LARGE`, `POE2-INVALID-CLIPBOARD`, `POE2-OFFLINE-BLOCKED`, `POE2-OUTPUT-BUDGET`.
- **Output Budget**: add `--max-output-bytes <n>` to bound what one answer may cost; over the budget the command refuses with `POE2-OUTPUT-BUDGET` (exit `1`), writes nothing, and its `hint` lists the top-level keys to re-run with `--section`.
- **Engine Failure (`rc=5`)**: Recover via `pob2 status --no-start`, `pob2 stop`, or `pob2 bootstrap`.
- **Migration**: `uniques` -> `item db` | `rank-instill` -> `instill rank` | `what-if <equip|tree|skill|config|set|apply>` | `craft --want` (never `--target`, which selects daemon slot).

## 2. CoW Zero-Residue What-If
All `what-if` subcommands run in an in-memory CoW snapshot (`applied=false`) and roll back by default; pass `--apply` to persist (`pob2 undo`/`redo` to revert). No-ops fail fast (`POE2-NO-OP`, exit `1`). Always relay any non-empty `restoreFallback` verbatim.
```powershell
pob2 what-if equip --slot "Weapon 1" (--item-text "<txt>" | --item-file f | --unequip) [--weapon-swap] [--apply] # WS1/WS2/WS3 slots ("Weapon 1 Set 3"); shorthand: --unequip "Body Armour"
pob2 what-if tree --tree-node <id> [--alloc-mode 0|1|2|3] [--attribute-node <id> --attribute str|dex|int] [--apply]
pob2 what-if skill [--main-socket-group G] [--main-active-skill A] [--gem-group G [--gem-index I] [--gem-level N] [--gem-quality Q] [--gem-enabled true|false] [--set1 true|false] [--set2 true|false] [--set3 true|false]] [--apply]
pob2 what-if config [--level N] [--config-key K --config-value V] [--custom-mods "<txt>"] [--apply]
pob2 what-if set (--list | [--item-set ID] [--skill-set ID] [--spec-id <N>] [--config-set ID] [--apply])
pob2 what-if apply (--spec '{"config":{"level":95},"tree":{"replace":{"shared":[...],"ws1":[...],"ws2":[...]}}}' | --ops '[...]' | --spec-file f) [--apply]
```

## 3. Core Solvers (`fix-gaps`, `spirit`, `instill`, `rune`, `tree`)
```powershell
pob2 fix-gaps [--overcap 20] [--chaos-target 75] [--apply]       # 5-stage attr & res cap+overcap (NEVER equalizes ele res)
pob2 spirit [--target main] [--full-repack] | pob2 spirit --budget 220  # Read-only Spirit planning for deficits or persistent buffs
pob2 instill rank [--metric M] [--budget N] [--limit 15] | pob2 instill lookup "<kw>" | pob2 instill bridge "<emotion>"
pob2 rune rank --slot S [--type T] [--base B] [--shaman] | pob2 rune inspect "<name>" # --type auto-maps armour/Focus/Shield/Tower Shield/Crest Shield/Targe/Buckler/Quiver
pob2 tree plan [--target main] [--metric CombinedDPS|TotalEHP|balanced] [--max-points 12] [--limit 8] [--viz]
pob2 tree prune [--max-cluster 14] [--protect <ids>] [--include-unsafe] [--viz] | pob2 tree rank-wheels [--metric M] [--max-points 12]
pob2 tree steiner --targets <ids> [--from <ids|class>] [--forbid <ids>] [--weapon-set-eligible] [--spec <json|@file>] [--viz]
pob2 tree route --class Duelist --ascendancy "Master at Arms" --shared <ids> --ws1 <ids> --ws2 <ids> --ws3 <ids> [--auto-promote-bridges] [--validate] [--xml-snippet] [--active-spec <n>] [--apply] [--viz]
pob2 tree view [--last] [--diff] [--jewel <socketId>:<tier>]... [--nodes <csv>] [--class <C>] [--ascendancy <A>] [--html [path]] [--svg [path]] [--poe2db] [--open] [--json]
```
- **Passive Tree Visualization Harness (`pob2 tree view` / `--viz`)**: `tree plan|prune|jewel-radar|route|steiner` auto-persist `<runtime>/last_tree_scene.json`, append compact Layer 0 text anchors (`clock/sector/ring/nearest notable`) in Markdown without breaking `--json`, and accept `--viz` to render local HTML immediately. Pass `className`/`ascendClassName` (auto-carried from live/routed scenes or `--class`/`--ascendancy`) so all 175 `isSwitchable` nodes render with accurate class text.

  | Tier | Flag / Output | Best For | Notes |
  | --- | --- | --- | --- |
  | **Layer 0** | Default Markdown anchors | Fast chat localization (`clock · sector · ring · nearest notable`) | Zero browser/file overhead; appended automatically |
  | **Tier 1** | `tree view --html [path] --open` | Diff (red/green), dual-ring Controlled Metamorphosis, multi-jewel overlap hotspots, multi-tab plans, WS1–WS3 | Self-contained offline HTML (`<512 KB`, zero external URLs); local non-UNC `.html`/`.htm` only; argv-only `--open` (non-symlink `.html`/`.htm`/`.svg` or `https://`) |
  | **Tier 2** | `tree view --svg [path]` | Tight focused 2-column static vector (focus crop + minimap + CN legend) | Pure TS, zero headless browser, finite-coord guarded; local non-UNC `.svg` only |
  | **Tier 3** | `tree view --poe2db` | Shareable PoE2DB URL | Online non-WS3 full builds reuse `shareBuildToPoe2Db`; else offline `encodePoe2DbTreeUrl` v6/v7 (advises `--html --open` when `recommendLocalHtml=true`) |
- **Daemon-Free Multi-WS Tree Routing (`pob2 tree route`)**: Runs offline against bundled `tree_1_0.lua.gz` (`<30ms`); prefer it + `pob2 data tree --id <ids> [--neighbors]` over hand-crafting `<Spec>` XML. Enforces Shared connectivity, Ascendancy isolation, pairwise disjoint `WS1/WS2/WS3`, WS-eligibility filtering (Keystone, Jewel Socket, `containJewelSocket`, Ascendancy, Start, Mastery, MultipleChoice, anoint-only, locked `unlockConstraint`), and auto-cap (default `24/2-set`; `30/3-set` only with `#50042` `Manifold Master` in `shared`/`from` or `--ws-cap`; `--ws3` requires `#50042`).
  - **Strict `--spec` JSON Schema (NO `level` field)**: Validated with `z.strictObject` — any unrecognized key (such as `level`) fails with `POE2-INVALID-ARGS`.
    - Batch (`1..16` stages): `{ class?, ascendancy?, forbid?, wsCap?, autoPromoteBridges?, validate?, activeSpec?, stages: [{ title?, class?, ascendancy?, from?, shared?, ws1?, ws2?, ws3?, forbid?, wsCap?, autoPromoteBridges?, validate? }] }`. Single-stage `--spec` accepts one stage object directly.
    ```json
    {"class":"Duelist","ascendancy":"Master at Arms","activeSpec":2,"stages":[
      {"title":"Act3","shared":[54447,12345],"ws1":[21001],"ws2":[21002]},
      {"title":"Endgame","shared":[54447,12345,67890],"ws1":[21001],"ws2":[21002],"ws3":[21003],"autoPromoteBridges":true}
    ]}
    ```
    Preview with `pob2 tree route --spec @stages.json`, then commit atomically with `--apply`.
  - **Spec Flags (`--apply`)**:
    - `--spec-title "<name>"`: sets `<Spec title>` on single-stage routes. Multi-stage `--spec` requires non-empty `stages[i].title` (matches existing `<Spec>` by title idempotently and appends unmatched titles) unless `--create-spec` is set.
    - `--spec-index <N>`: 1-based existing `<Spec>` to overwrite (single-stage only; **forbidden** with `--create-spec` or multi-stage `--spec`). Omitting both overwrites the active `<Spec>`.
    - `--create-spec`: appends new `<Spec>` block(s) instead of overwriting (cannot combine with `--spec-index`).
    - `--active-spec <N>`: 1-based `<Tree activeSpec>` activated after commit (overrides batch JSON `activeSpec`; clamped to `1..totalSpecs`).
  - **`--validate` Exact-Set Semantics**: Inserts **zero** intermediate path nodes (no Steiner routing). Validates exact sets (`resolved.rootIds ∪ shared`, `ws1`, `ws2`, `ws3`) for unknown IDs, BFS connectivity from starts, overlaps (`shared_ws_overlap`/`ws_overlap`), `ascendancy_mismatch`, WS eligibility/locks (`ineligible`), and `wsCap` (`overCap`), reporting `droppedIfLoaded`; exits `rc=1` (`POE2-INVALID-ARGS` + `details`) on failure.
  - **`--live` Root Semantics**: Queries daemon `tree` on `--target` to seed default `from` (`allocatedNodes`), `class`, and `ascendancy` (overridable by explicit flags/JSON). In routing mode `mainSeeds` are nodes in `from` connected to class starts; omit `--live` to stay daemon-free with `--class`.
- **Shared-Start Classes & `isSwitchable` Starting/Ascendancy Nodes (PoE2 `1.0`)**: PoE2 `1.0` pairs 12 tree origins onto 6 shared `ClassStart` roots — `#50986` (`Duelist` / `Mercenary`), `#44683` (`Shadow` / `Monk`), `#47175` (`Marauder` / `Warrior`), `#50459` (`Ranger` / `Huntress`), `#54447` (`Witch` / `Sorceress`), and `#61525` (`Templar` / `Druid`). Nearby starting passives (plus Lich/Abyssal Lich ascendancy nodes) share the same node IDs and swap name/stats dynamically via `isSwitchable` (`options[curClassName]`, then `options[curAscendClassName]`, e.g. `#59915`/`#2455`/`#44605`/`#41210` are `Attack Damage`/`Guts and Glory`/`Armed to the Teeth` for Duelist vs `Projectile Damage`/`Remorseless`/`Ricochet` for Mercenary). `pob2 data tree` supports `--class <name>` (EN/ZH class or ascendancy), exposes `switchVariants` by default (e.g. `pob2 data tree --id 59915` returns base `Projectile Damage` + `switchVariants.Duelist`, while `--id 59915 --class Duelist` resolves directly to `Attack Damage` with `default -> Projectile Damage`), searches variant names/stats, and labels shared `ClassStart` roots with `classesStart` / `[Class Start (shared: ...)]`. **Guard**: never infer a build's class solely from a shared start node label — always read `classId`/`className`, `pob2 tree` (`tree inspect`), and solver outputs (`tree plan|prune|rank-wheels|route`).
- **Tree Planning (`pob2 tree plan`)**: Run before `what-if tree`. Combines (a) Safe Prune (Tarjan clusters `<=14` pts, `[Defense/Spirit/Attr protected]`, validates `--protect`), (b) Distance-Tiered Notables (Near `<=4`, Mid `5–9` Steiner, Far `>=10` instill/jump jewel), (c) Minimal Wheel Sub-Packages (`[1.0 +1pt Socket]`/`Bridge`), and (d) Jewel Socket ROI Traffic Light (`[High Travel Cost Warning]` on `>4` pt RED detours).
- **Resistance, Spirit & Multi Weapon Set Audit**: Cap + overcap (`--overcap 20`, Exposure `-30%`), never equalize ele res. Unreserved Spirit `< 0` cannot enter maps — check Weapon Set 1 / 2 / 3 (`set1`/`set2`/`set3`; WS3, `--ws3` & `what-if tree --alloc-mode 3` require `Master at Arms` + `#50042`), de-duplicated groups, node `allocMode 0|1|2|3`, and up to **6 Charm slots** (`Charm 1..6`, belt `+1–2`, weapon `Rune of Liberation` `+1`).

## 3.5 PoE2 `1.0` Grounding & Key Engine Boundaries
- **Use `pob2 ground -q` for `1.0` Mechanics**: All 63 bundled fact cards (`assets/data/mechanics_facts.json`) and Mechanics Cookbook are reconciled to PoE2 `1.0.0` / PoB2 `v0.28.1` (`TreeData/1_0`). Query daemon-free (`<15 ms`) via `pob2 ground -q "<k1>" -q "<k2>"` or `pob2 knowledge show <topic>` instead of memorizing patch notes.
- **`versionStamp` & Unmodeled Tagging**: Check `versionStamp` (`gamePatch`, `treeVersion`, `reviewStatus`); PoB2 `v0.28.1` ships native `TreeData/1_0` (`10` classes / `27` ascendancies, `63` Jewel Sockets with `-30%` radius, `3` Weapon Sets, tree-node quest rewards, and `Data/Affinities.lua`). Tag unmodeled mechanics (`Verglas`, `Verisium Manifestations`, `Glacial Bolt` 500ms overlap, `Sorcery Ward` 5,000 cap) `[PoB2未模拟]`.
- **Gem Quality 3-Way Split**: Separate `inherentQualityStats` (regular), `gemlingAltQualityStats` (Gemling `Advanced Thaumaturgy`, active only when `active === true`), and `externalQualitySources`; item quality hard cap is `50%` (`1% MORE` local).
- **Darkness / Rage / Valour (`[PoB2未模拟]`)**: Mutually exclusive Emotion resources (unmodeled in PoB2 `v0.28.1`; auto-guarded in `diagnose`/`skills supports`/`trade`, opt in via `--include-rage`). `Inner Rage` is an intentional bridge; `Meginord's Girdle` is dormant when `Str < 200`; `Embrace the Night` (`Nightguard`) is outside this pool.
- **Knight Squire (`#52006`, Phase 1)**: `d2core` restores 6 Squire slots into non-active `[Squire]` `<ItemSet>` (`pob2 items --squire`); CN WeGame & `poe.ninja` omit Squire gear (`equipmentStatus="unavailable_from_source"`). Import-only (`phase1_import_only`).

## 4. Lifecycle, Low-Frequency Utilities, Sandbox Recovery & CN Mirror Install
```powershell
pob2 bootstrap [--proxy URL] [--mirror URL] | pob2 status [--no-start] | pob2 update [--check [--cli]] [--mirror URL] | pob2 setup [--global|--refresh-existing] | pob2 stop | pob2 help --brief
# Low-frequency utilities (kept out of top-level SKILL.md):
pob2 lang [zh-CN|zh-TW|en] | pob2 undo [--target main|compare] | pob2 redo [--target main|compare] | pob2 about [--json] | pob2 changelog [--since <ver>] [--mark-seen]
```
- **Restricted Sandbox**: On `EACCES`/`EPERM`/`WinError 5`, set `POB2_RUNTIME_DIR=<workspace-writable-dir>` and retry; never fabricate downloaders — use `POB2_PROXY`, `POB2_SOURCE=gitcode`, `POB2_GITHUB_MIRROR`, or `--from-dir`.
- **CN Mirror Install (Ed25519 + SHA256 enforced)**:
  ```powershell
  # Windows PowerShell
  $env:POB2_SOURCE="gitcode"; $env:POB2_GITHUB_MIRROR="https://gh-proxy.com"
  irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex
  pob2 bootstrap
  ```
  ```bash
  # macOS / Linux (run each command separately — do not chain)
  POB2_SOURCE=gitcode POB2_GITHUB_MIRROR=https://gh-proxy.com bash -c 'curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash'
  pob2 bootstrap
  ```
- **GitCode right after a release**: GitCode may refuse a just-changed file (HTTP 403) for several minutes; the installers, `pob2 bootstrap` and `pob2 update` then wait up to 8 min per file, one line per wait. Give them a long tool timeout, or use `--source github` / `POB2_SOURCE=github`.
