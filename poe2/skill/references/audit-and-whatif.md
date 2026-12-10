# PoE2 Build I/O, Audit, CoW What-If, Solvers & Lifecycle Reference

## 1. Input Hygiene & Build I/O
- **Long Share Codes / XML**: NEVER copy or rewrite a pasted long share code into a file or pass `> 4,096` characters inline on the command line. Use:
  - `pob2 load --clipboard` (direct clipboard ingestion, zero raw text echo)
  - `pob2 load @build.xml` (existing local file reference)
  - `pob2 import -` (read from stdin)
- **Supported Sources for `load` / `import`**: `pobb.in`, `poe2db.tw`, `poe.ninja/poe2` (character `/builds/<league>/character/<account>/<name>`, `/profile/<account>/<league>/character/<name>`, or `/pob/<id>`; if a character is not in poe.ninja's public snapshot, click `Copy PoB Code` and run `pob2 load --clipboard`), `solvedexile.com` (`/u/<handle>/<slug>` or `/b/<id>`; if private/unavailable, press `C` to copy the PoB code and run `pob2 load --clipboard`), `maxroll`, passwordless CN WeGame share link, local XML (`@file`), or PoB2 share code (`--clipboard` / `-`).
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
  pob2 compare [REF_SOURCE] [--ref-target ref] [--target main] # 5-dim Compare Power Report
  pob2 diff <source> [--target main]                          # Structural diff against another source
  pob2 items [--slot S] | pob2 skills | pob2 tree | pob2 config | pob2 notes | pob2 export [--xml]
  pob2 ground "<kw>" [--category C] [--limit 5]               # <15ms daemon-free single grounding
  pob2 ground -q "<k1>" -q "<k2>" [--category C] [--limit 5]  # <15ms daemon-free batch grounding (1..10 terms, deduplicated; forbids --verify)
  ```
- `--section <s1,s2>` and `--fields <p1,p2>` project core read responses; invalid field paths fail fast with exit `1` (`POE2-INVALID-FIELD`). Top-level `redTextGate` always survives `--fields`/`--section` on `diagnose` and `audit`.

## 1.5 PoB2 Red-Text / Unsimulated Mechanic Gate (Plan A Protocol)
1. **Phase 1 (Recon)**: Run `pob2 load` + `pob2 diagnose` (or `summary` + `audit`) to read native baseline numbers alongside top-level `redTextGate` and `audit.unsupportedMods` (pass `--all-red` only when you need inactive weapon-set `lowRelevance` lines).
2. **Branch when `redTextGate.required === true`**:
   - **Inspect / Panel / Health-Check requests**: Output **one** complete report with strictly separated sections — "PoB2 原生实算基线" + "PoB2 红字 / 未模拟影响清单（来源、字面机制、影响方向）" + top core confirmation reminder. Never fabricate DPS/EHP multipliers.
   - **Optimize / Regear / Tree Prune / Trade Recommend / Craft For-Slot requests**: **STOP IMMEDIATELY before calling `trade recommend`, `tree prune`, `what-if`, `craft for-slot`, or `rune rank`**. Present baseline numbers, `coreSuspects` (max 3), and `confirmPrompts`, and confirm: (a) how those core red-text/unsimulated mechanics trigger in actual play, and (b) which unique slots or key passives must stay locked.
3. **Phase 2 (Constrained Execution after User Confirmation)**:
   - Lock user-confirmed core uniques/key passives as hard constraints (e.g., `pob2 tree prune --protect <ids>`, skipping protected slots in `trade recommend` / `craft for-slot`), and pass `--red-text-ack <gateKey>` to silence the passive `[RED-TEXT-GATE]` warning on downstream commands (`trade recommend`, `tree prune`, `what-if`, `craft for-slot`, `rune rank`).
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
# Shorthand unequip: pob2 what-if equip --unequip "Body Armour"
pob2 what-if tree --tree-node <id> [--alloc-mode 0|1|2] [--attribute-node <id> --attribute str|dex|int] [--apply]
pob2 what-if skill --gem-group G [--gem-index I] [--gem-level N] [--gem-quality Q] [--gem-enabled true|false] [--set1 true|false] [--set2 true|false] [--apply]
pob2 what-if config [--level N] [--config-key K --config-value V] [--custom-mods "<txt>"] [--apply]
pob2 what-if apply --spec '{"config":{"level":95,"enemyLevel":82},"tree":{"tree_node":331}}' [--apply]
# Also accepts --spec-file <path> with flat or nested JSON specs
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
```
- **Resistance Policy Lock (`cap_plus_overcap_buffer_no_equalization`)**: Always cap elemental resistances and add overcap headroom (`--overcap 20` default, `--chaos-floor`, `--chaos-target`) against exposure, curses, and minus-max maps; never waste affixes equalizing three resistances.
- **Spirit, Dual Weapon Set & Charm Audit**: Unreserved Spirit `< 0` means the build cannot enter maps as-is — first verify Weapon Set 1 / Weapon Set 2 (`set1`/`set2`) and de-duplicated skill groups before flagging a deficit, and audit node `allocMode 0|1|2` plus `Charm 1..3`.

## 3.5 PoE2 `0.5.5+` / `1.0` Core Mechanics (Defense, Conversion & Supports)
- **Defense & Conversion**: Armour applies **before** elemental resistance; base block cap is **50%**; **Deflection** applies; Chaos deals **2x** damage to Energy Shield, and Bleed/Poison bypass ES; damage conversion is **two-step final-only**; **weapon/armour Quality** = **1% MORE** local physical damage or local Armour/Evasion/ES/Runic Ward (NOT skill gems — always inspect skill gem quality verbatim via `pob2 skills` / `pob2 data gem`).
- **Gem Quality vs Gemling Alt Quality**: Always separate a skill's regular `inherentQualityStats` (all classes, from `Data/Skills/*.lua` `qualityStats`) from Gemling Legionnaire `Advanced Thaumaturgy` alt-quality effects (`gemlingAltQualityStats`, active **only** when `active === true`; `totalAtGemQuality === 0` when inactive) and external tree/ascendancy bonuses (`externalQualitySources`, e.g., `Skill Gem Quality` `+2%`, `Paragon` `+5%`).
- **Support Gem Rules**: Normal supports (e.g., `Rapid Attacks II`) are limited to 1 per `gemFamily` within the same skill group and **can be shared across different skill groups**; build-wide 1-copy uniqueness applies **only** to Lineage Supports (`isLineage`) and global reservation supports.

## 4. Lifecycle, Sandbox Recovery & CN Mirror Install
```powershell
pob2 bootstrap [--proxy URL] [--mirror URL]
pob2 status [--no-start] | pob2 lang [zh-CN|zh-TW|en] | pob2 update [--check [--cli]] [--mirror URL] | pob2 stop | pob2 help --brief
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
