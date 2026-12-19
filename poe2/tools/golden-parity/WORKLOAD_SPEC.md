# PoE2 Deep-Workload Parity Specification (S1, S2, S3B, S4)

This document is the normative, bit-for-bit deterministic specification for the **TypeScript CLI (`apps/cli` / `packages/{craft,solvers,schema}`)**, preserving exact algorithmic parity with the retired Phase 1 Python golden baseline. All algorithms, tie-breaks, PRNG, and error paths below MUST produce identical golden outputs.

All paths below are relative to the `poe2/` workspace root (`<repo>`).

---

## S1 · Real Production Craft MDP Solver (`CraftMdpBench`) {#s1-craft-mdp}

### S1.1 Inputs
- Weights bundle (SSOT): `<repo>/assets/data/modsview_weights.json.gz` (5.71 MiB uncompressed, 81 item classes, 23,641 mods, patch `0.5.5`).
- Benchmark cases & price table: `<repo>/tools/golden-parity/fixtures/workloads/craft_cases.json` (`wand_3t`, `wand_4t`, `ring_5t`).

### S1.2 Compact 8-Field `MdpState` Bit-Packing (`uint32`)
Every state `(rarity, hitMask, nPref, nSuff, hasCrafted, hasDesecrated, hasFractured, hasAbyss)` packs into an 18-bit unsigned integer used as the canonical sort & map key:

```text
rarity        : 2 bits [17..16]  (0=Normal, 1=Magic, 2=Rare)
hitMask       : 6 bits [15..10]  (bit i = 1 iff target i satisfied; goal = (1<<N)-1)
nPref         : 3 bits [ 9.. 7]  (0..maxPrefixes)
nSuff         : 3 bits [ 6.. 4]  (0..maxSuffixes)
hasCrafted    : 1 bit  [ 3]      (0.5.0+ max 1 Crafted mod per item)
hasDesecrated : 1 bit  [ 2]      (max 1 Abyssal desecrated unveil per item)
hasFractured  : 1 bit  [ 1]      (target 0 fractured & protected from non-side Annul)
hasAbyss      : 1 bit  [ 0]      (Mark of the Abyssal Lord flag; cleared on Desecrate)

packState = (rarity<<16)|(hitMask<<10)|(nPref<<7)|(nSuff<<4)|(hasCrafted<<3)|(hasDesecrated<<2)|(hasFractured<<1)|hasAbyss
```

Start state is always `startKey = packState(0, 0, 0, 0, 0, 0, 0, 0) = 0`.

### S1.3 Mod-Pool Compilation & GGG Family Exemption
Given `classes[slug].pools` and case `ilvl`:
1. **`normal` pool**: retain entries with `gen_type_id in (1, 2)` (`1=prefix, 2=suffix`), `drop_chance > 0`, `level <= ilvl`. Record `family0 = families[0]` (or `"Unknown"` if empty), `families`, `weight = int(drop_chance)`.
2. **`desecrated` pool**: retain entries with `gen_type_id in (1, 2)` and `level <= ilvl`. Effective weight is `raw_w if raw_w > 1 else 2500`.
3. **Essence & Perfect Essence matching**:
   - Iterate `pools.essence` (category `"essence"`) and `pools.perfect_essence` (category `"alloy"` if `is_alloy == true` else `"perfect_essence"`) in JSON array order.
   - Resolve price from `pricesEx[name]`; if absent, fall back via `categoryFallbackPricesEx`: `Lesser ` -> `0.2`, `Greater ` -> `3.5`, other `essence` -> `1.0`, `perfect_essence` -> `42.0`, `alloy` -> `55.0`.
   - For each target `i in 0..N-1`, if `mod_id` is in `targets[i].matchingModIds`, deduplicate by currency `name` and keep at most the first `2` matching levers per target.
4. **Family Exemption Filter (`filterPool(mods, ilvl, floor)`)**:
   - Filter `level <= ilvl`. If `floor <= 1`, return all.
   - Compute `maxReq[(pool, side, family0)] = max(m.level)` over `ilvl`-eligible entries.
   - For each entry: if `maxReq >= floor`, keep iff `m.level >= floor`; else (family exempted) keep iff `m.level == maxReq`.

### S1.4 Transition Probability Caches & Canonical `mergeDist`
- **`normalAddProbs(openP, openS, floor, hitMask)`**:
  - Let `blocked = {targets[i].family | hitMask & (1<<i)}`.
  - Filter `normal` mods matching allowed sides (`(side==1 && openP) || (side==2 && openS)`) with NO family in `blocked`, then apply `filterPool(..., ilvl, floor)`.
  - `totW = sum(weight)`, `prefW = sum(weight where side==1)`, `suffW = totW - prefW`.
  - For each unhit target `i` in `0..N-1`: `w_i = sum(weight where mod_id in targets[i].matchingModIds)`; if `w_i > 0`, `hitProb[i] = w_i / totW`.
  - Miss probabilities: `missP = max(0, (prefW - hitWP) / totW)`, `missS = max(0, (suffW - hitWS) / totW)`.
- **`desecrateProbs(openP, openS, floor, hitMask, echoes)`**:
  - Combine `filterPool` on `normal` + `filterPool` on `desecrated` (same side & `blocked` filter) into `elig`.
  - Exact 3-choice without-replacement unveil probability `unveil3(elig, targetIds)` with optional `echoes` reroll (`1 - (1 - p3)^2`).
  - Assign sequential target hits `eff = min(rem, p3)`, `rem = max(0.0, rem - eff)` for unhit `i in 0..N-1`; distribute `rem` to `missP = rem * fracP`, `missS = rem * (1 - fracP)` where `fracP = prefW / totW`.
- **Canonical `mergeDist(items)`** (eliminates map-iteration nondeterminism between Python and TypeScript):
  - Sum probabilities per `stateKey` for entries with `p > 1e-12`.
  - Sort distinct `stateKey` values ascending (`uint32`).
  - Sum `tot` in ascending key order; if `|tot - 1.0| > 1e-9`, multiply each by `1.0 / tot`.

### S1.5 Exact Deterministic Action Set Order
For any non-goal state `s` (`hitMask != fullMask`), generate actions in this exact order (omit any action whose `mergeDist` is empty):
1. **Restart** (only if `s != startKey`): `kind="restart"`, `cost = max(0.1, baseCostEx)`, `nOmens=0`, `trans=[(startKey, 1.0)]`.
2. **Normal (`rarity == 0`)**: Transmutation / Greater / Perfect Transmutation (`floor` 1 / 55 / 70) -> `nextRarity = 1`.
3. **Magic (`rarity == 1`)**: Augmentation tiers (`nPref < 1 || nSuff < 1`), Regal tiers x omens `[(), Sinistral Coronation, Dextral Coronation]`, regular essences (`hasCrafted == 0`, up to 2 per unhit target).
4. **Rare (`rarity == 2`)**: Exalt tiers x omens, Annul x omens (respecting `hasFractured`), Chaos + Omen of Whittling, Perfect Essence / Alloy x omens, Abyssal Desecration Bone x omens, Fracturing Orb (`totM == 4 && hasFractured == 0 && hitMask != 0`).

### S1.6 BFS Discovery & Bellman Policy Iteration (Fixed Convergence)
1. **BFS Discovery**: FIFO queue from `startKey = 0`, state cap `4000`.
2. **Action Compilation**: unvisited transitions add `p * INF_COST` (`INF_COST = 1e12`); initial policy = first non-restart action with `missingCost == 0.0`, else `0`.
3. **Bellman Loop** (max `44` policy iterations, up to `30` Gauss-Seidel sweeps with `max_da < 1e-2 && max_db < 1e-6`, fixed tolerance `tol = 1e-4 * max(1.0, min(curQ, 1e6))`, switch iff `bestAi != curAi && (curQ - bestQ) > tol`).
4. **Expected Cost**: `expectedEx = V(0) + baseCostEx`.

### S1.7 Deterministic `xorshift64*` Monte-Carlo Replay
- Parameters: `nSims = 5000`, `maxSteps = 800`, seed `s0 = 0x9E3779B97F4A7C15`.
- Normative PRNG Verification Vectors (first 5 outputs from `s0`):

| Step | State (`uint64`) | Output (`uint64`) | Float64 `u` |
|---|---|---|---|
| 0 | `0x03F721DFFE39B342` | `0x0D83B3E29A21487A` | `0.052790873358508184` |
| 1 | `0x5830920757D41153` | `0x54C44C79F1FE9D67` | `0.33112028100185353` |
| 2 | `0x44DA53DEC8EB16D8` | `0xA845F342007A0E78` | `0.65731735574124894` |
| 3 | `0xB334115D4185B10D` | `0x7D6E0B878A794779` | `0.48996040400604546` |
| 4 | `0x8B97815F8AA18089` | `0x90D8D6E5A10DD485` | `0.56580870729617705` |

### S1.8 Output Schema & Verified Golden Reference Values
Schema: `{caseId, slug, ilvl, targetsCount, stateCount, policyIters, expectedEx, p50Ex, p80Ex, p95Ex, restartRate}` (cross-runtime tolerance `<= 1e-3` on `expectedEx` and exact integer parity on `stateCount` and `policyIters`).

| `caseId` | `slug` | `targetsCount` | `stateCount` | `policyIters` | `expectedEx` | `p50Ex` | `p80Ex` | `p95Ex` | `restartRate` |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `wand_3t` | `Wands` | 3 | 684 | 11 | `626.0281` | `443.15` | `960.02` | `1751.49` | `0.9862` |
| `wand_4t` | `Wands` | 4 | 1168 | 13 | `1500.9839` | `1173.20` | `2154.10` | `3181.03` | `0.9892` |
| `ring_5t` | `Rings` | 5 | 1940 | 10 | `1074.6077` | `857.55` | `1629.82` | `2622.51` | `0.9814` |

### S1.9 Warm & Parallel Execution Modes
- **Python Oracle (frozen in `poe2/deprecated/oracle/`, no longer run)**: serial warm steady-state and pre-warmed `ProcessPoolExecutor` batch execution.
- **TypeScript Candidate (`apps/cli`)**: serial warm steady-state in the CLI process (`pob2 craft`); there is no worker pool.

---

## S2 · Sekhema 18-Slot Relic 2D Exact-Cover (`Relic2DBench`) {#s2-relic-2d}

### S2.1 Board & Fixture
- Fixture: `<repo>/tools/golden-parity/fixtures/workloads/relic_pool_45.json` (45 relics across all 7 shapes: `1x2`, `2x1`, `1x3`, `3x1`, `2x2`, `1x4`, `4x1`; no rotation).
- Board: `4` rows x `5` cols (`20` cells, row-major bit `1 << (row * 5 + col)`), `blockedCells = [0, 19]`, `legalMask = 0x7FFFE` (`18` legal cells).
- Exact dyadic density invariant: every area-3 relic has `score % 3 == 0`, so `score / area` is exact in IEEE-754 `float64` (`0` rounding error between Python and TypeScript).

### S2.2 Verified Golden Reference
Schema: `{bestScore, top5: [{score, cellsUsed, relicIds}], nodesExplored}`.
- **Golden `bestScore`**: `965`
- **Golden `nodesExplored`**: `630442` (exact integer parity between Python and TypeScript)
- **Golden `top5`**:
  1. `score=965, cellsUsed=18, relicIds=["R01","R02","R03","R04","R05","R06","R07","R09"]`
  2. `score=962, cellsUsed=18, relicIds=["R01","R02","R03","R04","R05","R07","R09","R11"]`
  3. `score=962, cellsUsed=18, relicIds=["R01","R02","R03","R05","R06","R07","R08"]`
  4. `score=960, cellsUsed=18, relicIds=["R01","R02","R03","R04","R05","R06","R09","R13"]`
  5. `score=960, cellsUsed=18, relicIds=["R01","R02","R03","R05","R06","R08","R09"]`

---

## S3B · Heavy CPU Burst vs HTTP Read Tail Latency (`HeavyDaemon`) {#s3b-heavy-daemon}

Both Python Oracle and TypeScript CLI daemons expose the same loopback RPC interface on `http://127.0.0.1:<port>/rpc`:
- **Headers**: `X-PoB2-Token: <secret>` required (`401 POE2-UNAUTHORIZED` on mismatch). Presence of PoE1 `X-PoB-Token` MUST return `403 POE2-CROSS-GAME-HEADER`.
- **Methods** (`POST /rpc` JSON `{"method": "...", "params": {...}}`): `ping`, `status`, `stop`.
- **No CPU burst to compare**: the TypeScript daemon's `craft_mdp` and `relic_2d` actions were removed with the `worker_threads` pool that served them (they only ever answered `POE2-NOT-IMPLEMENTED`), and the frozen oracle has no such methods. No gate runs this workload; `pob2 craft` and `pob2 relic` solve in the CLI process.

---

## S4 · Dirty Schema, `1.0` Polymorphic Drift & Protocol Poison (`ChaosDriftTorture`) {#s4-chaos-drift}

### S4.1 Fixture & Output Schema
- Fixture: `<repo>/tools/golden-parity/fixtures/workloads/chaos_payloads.json` (23 cases: 6 `dkjson_quirk`, 8 `schema_drift_1_0`, 6 `protocol_poison`, 3 `token_guard` cases `C21..C23`).
- Validator output per case:
  `{id, outcome: "normalize_ok"|"reject_structured", errorPath: string|null, code: string|null, normalized: object|null}`.
- Hard limits: `MAX_JSON_DEPTH = 32`, `MAX_SHARE_DECOMPRESSED_BYTES = 1048576` (1 MiB), `MAX_DECLARED_HEADER_BYTES = 67108864` (64 MiB), `MAX_INLINE_INPUT_CHARS = 4096`, `ALLOWED_CN_COOKIE_HOSTS = {"poe.game.qq.com", "127.0.0.1", "localhost"}`.

### S4.2 Normative 23-Case Expected Matrix
| ID | Group | Kind | Expected Outcome | Expected Error Code | Expected Error Path |
|---|---|---|---|---|---|
| `C01` | `dkjson_quirk` | `lua_summary` | `normalize_ok` | `null` | `null` |
| `C02` | `dkjson_quirk` | `lua_summary` | `normalize_ok` | `null` | `null` |
| `C03` | `dkjson_quirk` | `lua_summary` | `normalize_ok` | `null` | `null` |
| `C04` | `dkjson_quirk` | `lua_summary` | `reject_structured` | `POE2-SCHEMA-TYPE` | `defence.FireResist` |
| `C05` | `dkjson_quirk` | `lua_summary` | `normalize_ok` | `null` | `null` |
| `C06` | `dkjson_quirk` | `lua_summary` | `reject_structured` | `POE2-SCHEMA-NAN` | `offence.CombinedDPS` |
| `C07` | `schema_drift_1_0` | `tablet_event` | `reject_structured` | `POE2-DRIFT-UNKNOWN-TAG` | `event.kind` |
| `C08` | `schema_drift_1_0` | `tablet_event` | `normalize_ok` | `null` | `null` |
| `C09` | `schema_drift_1_0` | `trade2_meta` | `reject_structured` | `POE2-SCHEMA-TYPE` | `result.0.entries.0.text` |
| `C10` | `schema_drift_1_0` | `lua_summary` | `reject_structured` | `POE2-SCHEMA-MISSING` | `audit.resists.Fire.cap` |
| `C11` | `schema_drift_1_0` | `tablet_event` | `reject_structured` | `POE2-SCHEMA-RANGE` | `event.usesRemaining` |
| `C12` | `schema_drift_1_0` | `tablet_event` | `reject_structured` | `POE2-SCHEMA-ENUM` | `event.verdict` |
| `C13` | `schema_drift_1_0` | `tablet_event` | `normalize_ok` | `null` | `null` |
| `C14` | `schema_drift_1_0` | `tablet_event` | `reject_structured` | `POE2-SCHEMA-INVARIANT` | `event.uniqueName` |
| `C15` | `protocol_poison` | `share_code` | `reject_structured` | `POE2-CROSS-GAME-BLOCK` | `shareCode.xmlRoot` |
| `C16` | `protocol_poison` | `share_code` | `reject_structured` | `POE2-ZIP-BOMB` | `shareCode.decompressedBytes` |
| `C17` | `protocol_poison` | `trade2_meta` | `reject_structured` | `POE2-CROSS-GAME-HEADER` | `headers.X-PoB-Token` |
| `C18` | `protocol_poison` | `trade2_meta` | `reject_structured` | `POE2-COOKIE-LEAK-BLOCK` | `http.redirectLocation` |
| `C19` | `protocol_poison` | `tablet_event` | `reject_structured` | `POE2-PROTOCOL-NUL-BYTE` | `event.rawText` |
| `C20` | `protocol_poison` | `trade2_meta` | `reject_structured` | `POE2-PROTOCOL-MAX-DEPTH` | `query.depth` |
| `C21` | `token_guard_tg_ts2` | `proxy_redaction` | `normalize_ok` | `null` | `null` |
| `C22` | `token_guard_tg_ts2` | `proxy_redaction` | `normalize_ok` | `null` | `null` |
| `C23` | `token_guard_tg_ts1` | `inline_input_guard` | `reject_structured` | `POE2-INPUT-TOO-LARGE` | `cli.inlineInput` |
