# PoE2 Extreme Mode (`pob2 extreme`) — Experimental Reference

> **WARNING (EXPERIMENTAL)**: `pob2 extreme` is a **highly experimental** multi-round deep Pareto optimization pipeline. It consumes **extreme tokens/quota** when driven by an AI agent loop and is **recommended only before a quota reset**.
>
> **【高度实验性警告】**：`pob2 extreme` 为高度实验性功能，会狂爆消耗 Token / 额度，建议仅在额度重置前使用。

## 1. Command Signature

```powershell
pob2 extreme --target <slot> [options]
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
  --json                            # Clean stdout JSON (schemaVersion: "1.0", experimental: true)
  --out-dir <path>                  # Deterministic artifacts: extreme-base.xml, extreme-cand-<tier>.xml, veto-ledger.json, extreme-replay.log
```

## 2. 7-Phase Single-Daemon CoW Pipeline

1. **P0 Snapshot & Hygiene**: SHA-256 locks `--target` (Invariant I1: zero mutation); strips synthetic `*(Supports)` / `removed="true"` clone groups on isolated `__shadow`; preserves `{enchant}`/`{rune}`/`Catalyst`/`Runic Ward`/`Twice Corrupted`/`isSocketBound`; flags empty `Megalomaniac` metadata and applies `--inject-allocates`.
2. **P1 Pre-Flight Self-Audit**: Reuses unified `RedTextGate` + `baseFlags` probe, offline-vs-engine missing gem detection (`engineMissingGems[]`), `LOCKED_BRIDGE` bridge protection, `classMaxWeaponSets` (2 vs Duelist Master at Arms 3), universal trigger/interval frequency model (`minUseTime` & `avgActive = min(limit, duration / spawnInterval)`), `BuildSemanticProfile` (`ProxyJewel`), `HardFloorsMet`, and Verisium Anvil `LevelReq <= 55` alerts.
3. **P2 Native Shadow Configs**: Constructs `SHADOW_SUBZERO_RES`, `SHADOW_BOSS`, and `SHADOW_CLEAR` using strictly native PoB2 Config keys (Invariant I2: zero hidden `--custom-mods`).
4. **P3 Serial Candidate Mining**: Mines supports under shadow configs, multi-socket runes/soul cores/idols, occupied-socket-aware jewels, and protected gear upgrades on a single serial daemon (Invariant I3).
5. **P4 7-Gate Adversarial Veto**: Deterministic veto ledger across `G1_ILLUSION`, `G2_TAG_LOCK`, `G3_LEGALITY`, `G4_CLIFF`, `G5_AFFINITY`, `G6_COST_REALISM`, and `G7_TRUE_DPS` (with transparent `--override-json` audit trail).
6. **P5 Joint Stacking & Cliff Re-Check**: Greedy + backtracking tier stacking honoring 3-prefix rare caps, `limit=1` Lineage/unique caps, and `<2%` convergence / `--max-rounds` / `--max-seconds` circuit breakers.
7. **P6 Pareto Report & Artifact Export**: Emits clean `--json` (`schemaVersion: "1.0"`) or Markdown report with prominent experimental warning, safe placeholder gem mapping for engine-missing 1.0 gems, and full Invariant I8 secret/token redaction (zero cookies or `hideout_token`).
