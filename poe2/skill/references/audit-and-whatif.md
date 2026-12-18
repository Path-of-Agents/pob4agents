# PoE2 `1.0` Build I/O, Audit, CoW What-If, Solvers & Lifecycle Reference

## 1. Input Hygiene & Build I/O
- **Long Share Codes / XML**: NEVER copy or rewrite a pasted long share code into a file or pass `> 4,096` characters inline on the command line. Use:
  - `pob2 load --clipboard` (direct clipboard ingestion, zero raw text echo)
  - `pob2 load @build.xml` (existing local file reference)
  - `pob2 import -` (read from stdin)
- **Supported Sources for `load` / `import`**: `pobb.in`, `poe2db.tw`, `poe.ninja/poe2` (character `/builds/<league>/character/<account>/<name>`, `/profile/<account>/<league>/character/<name>`, or `/pob/<id>`; if a character is not in poe.ninja's public snapshot, click `Copy PoB Code` and run `pob2 load --clipboard`), `solvedexile.com` (`/u/<handle>/<slug>` or `/b/<id>`; if private/unavailable, press `C` to copy the PoB code and run `pob2 load --clipboard`), `d2core.com` (`https://www.d2core.com/poe2/planner?bd=<id>[&var=N]`; full multi-variant XML conversion + zero-engine direct guide/comments reader via `pob2 notes <d2core_url> [--var N] [--no-comments] [--section id]`), `maxroll`, passwordless CN WeGame share link, local XML (`@file`), or PoB2 share code (`--clipboard` / `-`).
- **WeGame Import Disclosure**: When importing CN WeGame builds, always report every item in `warnings` honestly (disconnected/missing passive nodes, main-skill calibration, non-Shaman `Bonded` lines, rune thresholds, API gaps); NEVER claim lossless import.
- **Missing Local File Stop-Loss**: If a local file path returns `not found`, stop after 1 attempt, report the missing path, and ask the user for the exact path — do not retry blindly or fabricate contents.
- **Single-Command Execution, Read-Only Grounding Exemption & Triage Budget**: Keep every daemon-touching or slow `pob2` command separate (never chain `load`, `import`, `diagnose`, `what-if`, `item inspect`, `trade recommend`, or `ground --verify` with `;` or `&&`). **Read-only exemption**: pure daemon-free `pob2 ground` (without `--verify`) and `pob2 data` (`<15 ms`) MAY be chained with `;` in one shell turn when needed, and for multi-term mechanics lookups **prefer native batch `pob2 ground -q "<k1>" -q "<k2>"`** (1..10 terms, deduplicated in one call) to avoid re-sending large multimodal context across turns. Prefer default Markdown and finish initial triage in 5–8 steps (`load` -> `diagnose` -> `items`/`skills`/`spirit`; cap initial `item inspect` to 1–2 slots; stop on `RED-TEXT-GATE` without chaining `summary`/`audit`/`--help`). Never redirect `--json`/`--fields` to `/tmp/*.json` to parse with `python -c`/`node -e` (prone to path mismatch and guessed field names); if output is truncated to a file, narrow via `--fields`/`--section` or minimal slices rather than reading the entire dump.
- **Version-Gap Cross-Topic Stop-Loss**: Keep the per-concept 2-lookup stop-loss (`[PoB2未模拟]`). Additionally, as soon as the first `ground` / `summary` output shows `enginePatch` is older than the game version the user is asking about (e.g., local engine `0.5` vs `1.0` new ascendancies, skills, uniques, or mechanics), stop after **1–2 total lookups across new-patch topics** once they return 0 hits, mark `[PoB2未模拟]`, and reason directly from user-supplied patch notes/screenshots instead of retrying synonyms.
- **Core Read Commands & Projection**:
  ```powershell
  pob2 load <source> [--target main|ref]
  pob2 import <source> [--load] [--xml-out out.xml]
  pob2 diagnose [--target main] [--overcap 20] [--chaos-floor 0] [--node-power] [--all-red] [--section S] [--fields F]
  pob2 summary [--target main] [--section S] [--fields F]     # Fast snapshot with PoB2 patch stamp
  pob2 audit [--target main] [--overcap 20] [--chaos-floor 0] [--all-red] # 4-dim dehydration + red-text/unsimulated triage
  pob2 compare [REF_SLOT|REF_SOURCE] [--ref-target ref] [--target main] # 5-dim Compare Power Report
  pob2 diff <source> [--target main]                          # Structural diff against another source
  pob2 items [--squire] [--slot S] [--include-raw] | pob2 skills | pob2 tree | pob2 config | pob2 notes [<d2core_url> [--var N] [--no-comments] [--section S]] | pob2 export [--xml] [--share poe2db [--lang en|zh-CN|zh-TW]] [--drop-weapon-set 1|2|3]
  pob2 tree weapon-set clear <1|2|3> [--apply] [--target main] # Dry-run by default; clears one weapon set (useful for Master at Arms WS3 before poe2db.tw sharing)
  pob2 tree route --class <cls> [--ascendancy <asc>] [--shared <ids>] [--ws1 <ids>] [--ws2 <ids>] [--ws3 <ids>] [--ws-cap 24|30] [--validate] [--xml-snippet] [--spec <json|@file>] [--apply]
  pob2 data tree --id <id1,id2,...> [--neighbors]             # <15ms daemon-free node ID metadata + WS eligibility + neighbors
  pob2 ground "<kw>" [--category C] [--limit 5]               # <15ms daemon-free single grounding
  pob2 ground -q "<k1>" -q "<k2>" [--category C] [--limit 5]  # <15ms daemon-free batch grounding (1..10 terms, deduplicated; forbids --verify)
  ```
- `--section <s1,s2>` and `--fields <p1,p2>` project core read responses; invalid field paths fail fast with exit `1` (`POE2-INVALID-FIELD`). Top-level `redTextGate` always survives `--fields`/`--section` on `diagnose` and `audit`.

## 1.5 PoB2 Red-Text / Unsimulated Mechanic Gate (Plan A Protocol)
1. **Phase 1 (Recon)**: Run `pob2 load` + `pob2 diagnose` (or `summary` + `audit`) to read native baseline numbers alongside top-level `redTextGate` and `audit.unsupportedMods` (pass `--all-red` only when you need inactive weapon-set `lowRelevance` lines).
2. **Branch when `redTextGate.required === true`**:
   - **Inspect / Panel / Health-Check requests**: Output **one** complete report with strictly separated sections — "PoB2 原生实算基线" + "PoB2 红字 / 未模拟影响清单（来源、字面机制、影响方向）" + top core confirmation reminder. Never fabricate DPS/EHP multipliers.
   - **Optimize / Regear / Tree Plan / Tree Prune / Trade Recommend / Craft For-Slot requests**: **STOP IMMEDIATELY before calling `trade recommend`, `tree plan`, `tree prune`, `what-if`, `craft for-slot`, or `rune rank`**. Present baseline numbers, `coreSuspects` (max 3), and `confirmPrompts`, and confirm: (a) how those core red-text/unsimulated mechanics trigger in actual play, and (b) which unique slots or key passives must stay locked.
3. **Phase 2 (Constrained Execution after User Confirmation)**:
   - Lock user-confirmed core uniques/key passives as hard constraints (e.g., `pob2 tree prune --protect <ids>`, skipping protected slots in `trade recommend` / `craft for-slot`), and pass `--red-text-ack <gateKey>` to silence the passive `[RED-TEXT-GATE]` warning on downstream commands (`trade recommend`, `tree plan`, `tree prune`, `what-if`, `craft for-slot`, `rune rank`).
   - Only run `pob2 what-if config --custom-mods "<txt>"` when the user explicitly requests a hypothetical projection with explicit assumptions; ALWAYS preserve its `hypothetical: true` / `[用户假设推演，非 PoB2 原生实算]` label side-by-side with native calculations.
   - **Enemy-Side Mod Hard Ban (`wont-do E-01`)**: PoB2 `customMods` injects strictly into player `modList` and completely ignores `enemyModList` (`ConfigOptions.lua:2280-2296`). Never put monster-side or map-damage red-text lines into `--custom-mods`, even for hypothetical runs.

## 1.6 JSON Envelope, Exit Codes & CLI Migration
- **Envelope Contract**:
  - Success (`rc=0`): `{"ok":true,"game":"poe2",...}`
  - Failure (`rc=1`): `{"ok":false,"game":"poe2","errorKind":"...","code":"POE2-...","error":"..."}`
- **Common `rc=1` Error Codes**: `POE2-REQUEST-ERROR`, `POE2-INVALID-ARGS`, `POE2-INVALID-FIELD`, `POE2-NO-BUILD`, `POE2-UNKNOWN-BASE`, `POE2-CROSS-GAME-BLOCK`, `POE2-NO-OP`, `POE2-CLI-MIGRATION`, `POE2-RUNTIME-DIR-PERMISSION`, `POE2-INPUT-TOO-LARGE`, `POE2-INVALID-CLIPBOARD`, `POE2-OFFLINE-BLOCKED`.
- **Engine / Daemon Failure (`rc=5`)**: Check/recover with `pob2 status --no-start`, `pob2 stop`, or `pob2 bootstrap`.
- **CLI Migration Map**: `uniques` -> `item db` | `rank-instill` -> `instill rank` | `what-if <equip|tree|skill|config|apply>` | `craft --want` (never `--target`, which selects the daemon build slot).

## 2. CoW Zero-Residue What-If
All `what-if` subcommands execute inside an in-memory CoW snapshot (`applied=false`) and roll back by default. Pass `--apply` to persist the mutation, and use `pob2 undo` / `pob2 redo` to revert. No-op mutations fail fast (`POE2-NO-OP`, exit `1`) instead of silently reporting zero delta.
- **`restoreFallback` Honest Disclosure**: If `what-if` returns a non-empty `restoreFallback` (indicating a full build re-import fallback to clear engine state drift), ALWAYS relay that string verbatim to the user — never omit or silence it.
```powershell
pob2 what-if equip --slot "Weapon 1" (--item-text "<txt>" | --item-file f | --unequip) [--weapon-swap] [--apply]
# Supports WS1/WS2/WS3 slots ("Weapon 1 Set 3", "Weapon 2 Set 3"); shorthand unequip: pob2 what-if equip --unequip "Body Armour"
pob2 what-if tree --tree-node <id> [--alloc-mode 0|1|2|3] [--attribute-node <id> --attribute str|dex|int] [--apply]
pob2 what-if skill [--main-socket-group G] [--main-active-skill A] [--gem-group G [--gem-index I] [--gem-level N] [--gem-quality Q] [--gem-enabled true|false] [--set1 true|false] [--set2 true|false] [--set3 true|false]] [--apply]
pob2 what-if config [--level N] [--config-key K --config-value V] [--custom-mods "<txt>"] [--apply]
pob2 what-if apply (--spec '{"config":{"level":95},"tree":{"replace":{"shared":[...],"ws1":[...],"ws2":[...]}}}' | --ops '[...]') [--apply]
# Also accepts --spec-file <path> with flat or nested JSON specs (`tree.replace` uses verified full-XML rollback on dry-run)
```

## 3. Core Solvers (`fix-gaps`, `spirit`, `instill`, `rune`)
```powershell
# 5-stage zero-buy attribute & resistance cap+overcap solver (NEVER equalizes Fire/Cold/Lightning)
pob2 fix-gaps [--overcap 20] [--chaos-target 0] [--apply]

# Discrete Spirit deficit rescue or forward persistent-buff knapsack
pob2 spirit [--budget 220] [--apply]

# Pareto cost-efficiency across 875 ordered amulet instillations & Distilled/Liquid emotion bridge
pob2 instill rank [--metric M] [--budget N] [--limit 15]
pob2 instill lookup "<kw>"
pob2 instill bridge "<emotion>"

# Socketable runes & Soul Cores (`--type` auto-maps armour/Focus/Shield/Buckler/Quiver; pass `--slot` for weapons/rings)
pob2 rune rank --slot S [--type T] [--base B] [--shaman]
pob2 rune inspect "<name>"

# Passive tree planning & exact 1.0 optimization (batch CoW eval_node_paths, zero offline regex mixing)
pob2 tree plan [--target main] [--metric CombinedDPS|TotalEHP|balanced] [--max-points 12] [--limit 8]
pob2 tree prune [--max-cluster 14] [--protect <ids>] [--include-unsafe]
pob2 tree rank-wheels [--metric CombinedDPS|TotalEHP|balanced] [--max-points 12]
pob2 tree steiner --targets <id1,id2,...> [--from <ids|class>] [--forbid <ids>] [--weapon-set-eligible] [--spec <json|@file>]
pob2 tree route --class Duelist --ascendancy "Master at Arms" --shared <ids> --ws1 <ids> --ws2 <ids> --ws3 <ids> [--auto-promote-bridges] [--validate] [--xml-snippet] [--active-spec <n>] [--apply]
```
- **Daemon-Free Multi-WS Tree Routing (`pob2 tree route`)**: Prefer `pob2 tree route` (offline against bundled `tree_1_0.lua.gz`, `<30ms`) and `pob2 data tree --id <ids> [--neighbors]` (`<15ms`) over hand-crafting PoB2 `<Spec>` XML or iterative `load` round-trips. Enforces Shared connectivity, Ascendancy sub-tree isolation, pairwise disjoint `WS1/WS2/WS3` with zero cross-talk, WS-ineligible filtering (Keystone, Jewel Socket, `containJewelSocket`, Ascendancy, Start, Mastery, MultipleChoice, anoint-only, locked `unlockConstraint`), and auto-cap (`30` for Master at Arms / 3-set, `24` for 2-set). Use `--spec <json|@file>` (with per-stage `title` and optional `activeSpec`) for multi-stage batch routing and `--apply [--active-spec <n>]` for atomic daemon commit with undo history.
- **Passive Tree Planning Protocol (`pob2 tree plan`)**: Run `pob2 tree plan` before `what-if tree`. It combines four engine-real sections plus attribute-deficit / empty-socket health hints: **(a) Safe Prune** (Tarjan branches up to `14` pts; collapses strict-subset sub-spurs into maximal safe clusters, guarantees tier coverage sorted by `pointsFreed` DESC, cross-annotates `parentProtectedCluster` when a safe leaf sits inside a protected parent cluster, validates `--protect` IDs against the loaded tree, and guards Attr/Resist/Spirit/Reservation/EHP with `[Defense/Spirit/Attr protected]`), **(b) Distance-Tiered Global Core Passives** (Near `<=4` pts direct take, Mid `5–9` pts reroute/Steiner, Far `>=10` pts do-not-path -> Amulet Instillation `pob2 instill lookup/rank` or jump jewels; exposes tier totals and `pob2 data tree "<name>"` lookup for unlisted notables), **(c) Minimal Wheel Sub-Packages** (prunes dominated redundant supersets while preserving `[1.0 +1pt Socket]` / `[1.0 +1pt Bridge Socket]` bonus tags), and **(d) Jewel Socket ROI Traffic Light** (`[Proxy Benchmark]` 4-mod Rare Jewel vs top wheel ROI, splitting `path` vs `proxy` gains and emitting `highTravelCostWarning: true` / `[High Travel Cost Warning]` on `>4` pt RED detours).
- **Resistance Policy Lock (`cap_plus_overcap_buffer_no_equalization`)**: Always cap elemental resistances and add overcap headroom (`--overcap 20` default, `--chaos-floor`, `--chaos-target`) against curses, minus-max maps, and `1.0` Exposure (`-30%`); never waste affixes equalizing three resistances.
- **Spirit, Dual Weapon Set & Charm Audit**: Unreserved Spirit `< 0` means the build cannot enter maps as-is — first verify Weapon Set 1 / Weapon Set 2 (`set1`/`set2`) and de-duplicated skill groups before flagging a deficit, and audit node `allocMode 0|1|2` plus up to **6 Charm slots** (`Charm 1..6` in `1.0`, belt implicit `+1–2`, weapon `Rune of Liberation` `+1`).

## 3.5 PoE2 `1.0` Core Combat Mechanics, Keystones, Spirits & Red-Text Boundaries
- **Defense & Conversion Baseline**: Armour applies **before** elemental resistance; base passive Block cap is **50%** (hard cap `90%`; Shields split into `Tower Shields` / `Crest Shields` / `Targes` [Parry] + `Bucklers`); **Deflection** applies; Chaos deals **2x** damage to Energy Shield while Bleed & Poison bypass ES; damage conversion is **two-step final-only**; **weapon/armour Quality** = **1% MORE** local physical damage or local Armour/Evasion/ES/Runic Ward (hard cap **`50%`** item-local; NOT skill gems — always inspect skill gem quality verbatim via `pob2 skills` / `pob2 data gem`).
- **Gem Quality vs Gemling Alt Quality**: Always separate a skill's regular `inherentQualityStats` (all classes, from `Data/Skills/*.lua` `qualityStats`) from Gemling Legionnaire `Advanced Thaumaturgy` alt-quality effects (`gemlingAltQualityStats`, active **only** when `active === true`; `totalAtGemQuality === 0` when inactive) and external tree/ascendancy bonuses (`externalQualitySources`, e.g., `Skill Gem Quality` `+2%`, `Paragon` `+5%`).
- **`1.0` Ailments, Debuffs & Combat Reworks**:
  - **Poison (`4s`) & `Necrotic Poison`**: Poison base duration is **`4s`** (was `2s`). **`Necrotic Poison`** does not count toward simultaneous Poison cap; Gas Clouds inflict a single Necrotic Poison while targets remain in the cloud.
  - **`Decay` & `Opening Blows`**: New Chaos debuff **`Decay`** (Contagion, Essence Drain, Profane Ritual; removed by e.g. Soul Extraction). **`Opening Blows`** replaces strict Full-Life triggers with pre-hit Life thresholds: Normal **`>=65%`**, Magic **`>=80%`**, Rare **`>=90%`**, Unique **`>=95%`**.
  - **Bleeding (`30%` / `8s`), Ignite (`5s`), Arcane Surge (`8s`), Exposure (`-30%`)**: Bleeding base magnitude is **`30%`** of pre-mitigation Phys Hit DPS (`8s` on monsters); Ignite base **`5s`** (`Wildfire` spread `0.5s`); Arcane Surge **`8s`**; Exposure defaults to **`-30%`** Elemental Res (was `-20%`).
  - **`Volatility` Removed**: Completely unobtainable; all sources removed and related supports deleted on login.
  - **Darkness / Rage / Valour Emotion Exclusivity (`[PoB2未模拟]`)**: In `1.0`, **Darkness** (Shadow/Assassin Ambush resource: base max `30`, `30s` decay delay, `+2%` MORE dmg/Darkness), **Rage** (base max `30`, `+1%` MORE Attack dmg/Rage, `4s` delay), and **Valour** (base max `40`, `+1%` MORE Armour & Evasion/Valour; blocks Rage/Darkness gain while held) are **mutually exclusive** Emotion resources — gaining Rage removes an equal amount of Darkness (breaking `Eclipse` & Ambush scaling) and vice versa. PoB2 `v0.26.0` does **not** model this conflict (`diagnose`/`audit`, `skills supports`, and `trade` guard it automatically; pass `--include-rage` on `skills supports` / `trade` to opt in). **`Inner Rage`** (`SupportDeathsFuryPlayer`) is an intentional Darkness-to-Rage conversion bridge (keep as trade-off, not blind conflict). **`Meginord's Girdle`** (`Gain 5-30 Rage when any Life Flask effect ends if you have at least 200 Strength`) is dormant when `Str < 200` (`advisory`) and active when `Str >= 200` (`warning`). **`Embrace the Night`** (`#14793`, grants `Nightguard`, removes Spirit) replaced legacy Chayula Darkness and is **NOT** part of the Darkness/Rage emotion pool.
  - **Critical Weakness & Withered**: Critical Weakness grants **`+1%` Total Critical Hit Chance** (no longer scaled by % crit), **`8s`**, max **`10`** stacks (was `20`). **Withered** grants **`5%` increased DoT taken** per stack (max `10`; Chaos Hit scaling requires `Withering Disintegration`).
  - **Corrupted Blood, Armour Break/Sunder, Impale, Freeze/Pin & Hazards**:
    - **Corrupted Blood**: Reworked debuff up to 50% Max Life; taking Life damage removes an equal amount of CB to **double** that Life loss (excess not doubled); excess Life Recovery harmlessly removes CB; hits inflicting CB cannot also remove it.
    - **Armour Break / Fully Broken / Sunder**: **`15s`** base duration; Fully Broken = **`25%`** increased Phys taken; Sundered = additional **`25%`** increased Phys taken.
    - **Impale**: Default cap **`20`** stacks (was `60`); hits that can inflict Impale **cannot extract** Impale; extracting Impale from a Poisoned target causes a `1.5m` explosion dealing unscalable secondary Phys damage.
    - **Freeze / Pin**: Consumable multiple times before removal (`1` Normal/Magic, `2` Rare, `3` Unique). **Hazards** only trigger and tick duration while **armed** (end-of-duration triggers obey arming time).
    - **Global Combat**: Combo decays after `6s`; dual-wield simultaneous hits perform two separate hits using average attack speed, weapon-triggered hits use that weapon's damage; Close Range = `2m`; player Power = `1`; Companions revive in `15s` (non-Companion minions `7.5s`).
- **6 New Keystones & Major Keystone Reworks**:
  - New: **`Emergency Aid`** (Companions use your Life Flasks at Low Life), **`Trarthan Ingenuity`** (Grenade Skills with any Main Hand Martial Weapon, consuming `10` Mana Flask charges), **`Arcane Archery`** (equip Wand while wielding Bow, `50%` reduced Wand bonuses), **`Withering Disintegration`** (Withered also increases Chaos Hit damage taken, deal no DoT), **`Indomitable Will`** (% Max ES Stun/Ailment Threshold mods use % Max Mana instead), **`Embrace the Night`** (no Spirit; **`Nightguard`** base `100` + `10`/level reserves taken damage for `5s` before Life/ES).
  - Reworked / Removed: **`Pain Attunement`** (`20%` more damage for `8s` when Hit on Low Life; Hits against you have `50%` more Crit Damage Bonus), **`Unwavering Stance`** (Light Stun immune; Sprint hits build `35%` Heavy Stun; Sprint bonus halved); **`Dance with Death`** removed (existing items receive **`Withering Disintegration`** instead).
- **9 Reworked Spirit Buffs (`Rite of the Passage`)**:
  - **Owl** (`25%` ES recharge / `30%` dmg / `20%` extra Cold), **Serpent** (`20%` extra Chaos / `50%` Poison mag / `30%` dmg), **Primate** (`30%` Minion dmg / `+23%` Chaos Res / `+3%` max Chaos Res), **Bear** (`30%` Life regen / `60%` Stun thresh & buildup / `8%` less dmg taken), **Boar** (`20%` extra Phys / `50%` Bleed mag / `8%` less dmg taken), **Ox** (`50%` less slow potency / `60%` Ailment thresh & Armour / `8%` less dmg taken), **Wolf** (`10%` Skill Speed / `5%` MS / `10%` hit dmg Armour Break), **Stag** (`+3%` all max Ele Res / `10%` Skill Speed / `5%` MS / `20%` extra Lightning), **Cat** (`60%` Evasion / `30%` Crit Chance / `10%` Skill Speed / `5%` MS).
- **Charges, Weapons, Skills & Supports (`1.0`)**:
  - Tree max Endurance/Frenzy/Power Charge notables reduced **`+2 -> +1`** (old `+1` notables removed/repurposed); 2H Martial Weapons **`~1.3x`** 1H damage with **`~-9%`** flat added damage mods; Mace skills use Added Attack Time; Slam Aftershocks renamed **Surpassing**.
  - **Crossbows**: inactive ammo reloads in background (costs paid on use); each Grenade consumes 1 cooldown (extra grenades fire in quick barrage); `Stout Crossbow` base unobtainable. **Banners**: 1 per type (no shared global cap), `100` Glory, `10s`, `4.5–6.1m`, `-50%` Glory vs Uniques. **Totems/proxies**: player pays costs, shares cooldowns, and Totems can spend player Charges/Infusions. **Ancestral Boost**: summons `2` Ancestors dealing `50%` less damage each.
  - **Supports**: Trigger supports now support **both Attacks & Spells**; non-hitting attacks (`Hollow Form`, throwing Traps) cannot use hit-requiring supports; normal supports stack across skill groups (1 per `gemFamily` per group; build-wide 1-copy limit applies **only** to `isLineage` & global reservation supports); `Elemental Penetration` replaces single-element penetration supports; `Rupture` renamed to `Compound Fracture`.
- **Ascendancy Reworks (10 Classes / 27 Ascendancies)**:
  - New classes: `The Duelist` (`The Knight`, `The Master at Arms`) & `The Shadow` (`The Assassin`, `The Infiltrator`).
  - **Knight Squire (`Summon Squire` / `Esteemed Mentor` `#52006`, Phase 1)**: `d2core` imports restore all 6 Squire slots (`Weapon 1`, `Weapon 2`, `Helmet`, `Body Armour`, `Gloves`, `Boots`) into a non-active `[Squire]` `<ItemSet>` (zero player calc pollution, round-trip safe); `pob2 items --squire [--slot <6-slot>] [--include-raw]` inspects Squire gear and `skills`/`summary`/`diagnose`/`audit` surface nested melee actives + supports. CN WeGame & `poe.ninja` exports currently omit Squire 6-slot gear (surfaced as `equipmentStatus="unavailable_from_source"`, never silently treated as empty). Shields/Bucklers/Parry off-hands in Squire `Weapon 2` raise an advisory defensive AI-loop note (`does_not_use_item_granted_skills_except_block_parry`). Phase 1 does not independently simulate Squire DPS (`simulationPhase="phase1_import_only"`).
  - Key reworks: **Witch Hunter** (`Sorcery Ward` max cap `32,000 -> 5,000`), **Infernalist** (`Pyromantic Pact` reworked, `Loyal Pack`/`Vassal of K'Tash`/`Infernal Covenant` 3-choice, `Beidat` reserves `33%` Life, `Altered Flesh` `15%` Phys as Fire, 3 nodes removed), **Blood Mage** (`Dominion of Blood`, reworked `Blood Barbs` Exsanguinate & `Sanguine Tides` Blood Reservoir, `Gore Spike` removed), **Acolyte of Chayula** (`Order of the Keepers`, `Shared Teachings`, 4-choice `Unravelling`, `Chayula's Gift` `+20%` Phys as Chaos, `Inner Turmoil` removed), **Tactician** (double max Glory on `Whoever Pays Best`), **Oracle** (`Forced Outcome` `50%` less Crit Dmg per missed crit, `Harmony Within` `+50%` Totem cost efficiency), plus Warbringer / Pathfinder / Invoker / Gemling / Abyssal Lich / Martial Artist updates.
- **`TreeData/1_0`, `versionStamp` & `63` Jewel Sockets**:
  - Always inspect `versionStamp` (`gamePatch`, `targetGamePatch`, `treeVersion`, `reviewStatus`/`[待复核]`) on `summary`/`diagnose`. Live PoB2 `v0.26.0` ships native `TreeData/1_0` (`10` classes / `27` ascendancies, `63` Jewel Sockets behind Notables with **`-30%` radius**, and `3` Weapon Sets) plus `1.0` `Data/` (with backward compatibility if an older `0.5.5` engine is installed). Tag unmodeled `1.0` mechanics (e.g., `Verglas`, `Verisium Manifestations`, `Glacial Bolt` multi-crystal overlap, `Sorcery Ward` 5,000 clamp in `CalcDefence.lua`) `[PoB2未模拟]` rather than estimating.

## 4. Lifecycle, Sandbox Recovery & CN Mirror Install
```powershell
pob2 bootstrap [--proxy URL] [--mirror URL]
pob2 status [--no-start] | pob2 lang [zh-CN|zh-TW|en] | pob2 update [--check [--cli]] [--mirror URL] | pob2 setup [--global|--refresh-existing] | pob2 stop | pob2 help --brief
```
- **Restricted Sandbox Permissions**: If default user data directory (`%LOCALAPPDATA%` / `~/.local/share`) returns `EACCES`/`EPERM`/`WinError 5`, set `POB2_RUNTIME_DIR=<workspace-writable-dir>` and retry. Never fabricate downloaders or hand-compute SHA1 manifests if `pob2 bootstrap` fails connectivity precheck; configure `POB2_PROXY`, `POB2_SOURCE=gitcode`, `POB2_GITHUB_MIRROR`, or `--from-dir` instead.
- **CN Direct Install via Official GitCode Mirror (Ed25519 + SHA256 enforced)**:
  ```powershell
  # Windows PowerShell
  $env:POB2_SOURCE="gitcode"; $env:POB2_GITHUB_MIRROR="https://gh-proxy.com"
  irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex
  pob2 bootstrap
  ```
  ```bash
  # macOS / Linux (run each command separately — do not chain with &&)
  POB2_SOURCE=gitcode POB2_GITHUB_MIRROR=https://gh-proxy.com bash -c \
    'curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash'
  pob2 bootstrap
  ```
