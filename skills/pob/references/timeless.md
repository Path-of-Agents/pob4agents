# Timeless / Historic Jewel Seed Search (`pob timeless`)

Searches PoE1 Historic timeless jewels (`Lethal Pride`, `Brutal Restraint`, `Glorious Vanity`, `Militant Faith`, `Elegant Hubris`, `Heroic Tragedy`, etc.) using pure-LUT screening (`--notable`) and parallel throwaway headless PoB workers (other Historic jewels removed cleanly during simulation).

> Never pass PoE2 timeless/radius jewels (`Undying Hate`/`不朽之恨`, `Against the Darkness`/`抗衡黑暗`, `Controlled Metamorphosis`, `Prism of Belief`, `From Nothing`) — those are hard-blocked (`pob2 timeless`).
> `Heroic Tragedy` is a PoE1 jewel and works by its PoE1 Chinese names `英勇悲剧` (zh-CN) / `英勇的悲劇` (zh-TW); only the PoE2 localization `英雄的悲歌` is blocked.

## 1. List Supported PoE1 Timeless Jewels & Allocated Sockets
```powershell
pob timeless list [--target main] [--json]
```

## 2. Search Optimal Seeds by Build Stat (`--stat`)
```powershell
# Find best Lethal Pride seeds for DPS in socket nodeId 26725
pob timeless search --jewel "Lethal Pride" --socket 26725 --conqueror Kaom --stat CombinedDPS --top 15

# Chinese jewel name + extra explicit mod on the jewel item itself (e.g. Militant Faith devotion mod; NOT notable filter)
pob timeless search --jewel "好战的信仰" --socket 26725 --conqueror Dominus --mod "4% increased Elemental Damage per 10 Devotion" --stat FullDPS --top 10

# Scan multiple sockets (or `--socket all` for all allocated jewel sockets) in one shared worker pool
pob timeless search --jewel "Festering Vengeance" --socket all --stat CombinedDPS --top 5

# Exact full evaluation mode (checks every PRNG group in PoB; only pass when explicitly requested)
pob timeless search --jewel "Brutal Restraint" --socket 26725 --conqueror Balbala --stat TotalEHP --exact
```

> **`--mod` vs `--notable` (Do Not Confuse):**
> - `--mod "<line>"` appends an extra **explicit modifier line onto the timeless jewel item itself** (such as Militant Faith devotion explicits). It does **NOT** filter or search conquered passive-tree notables.
> - `--notable "<spec>"` performs **instant pure-LUT screening** over conquered passive-tree notables/additions (Section 3 below).

- **Adaptive Parallelism & Memory Guardrail (`--workers`)**: Default worker count scales automatically with `min(8, cpu_count // 2, available_ram_gb // 2)` and evaluation workload (~1.3 GB peak RAM per headless PoB engine; ~2 GB/worker budget reserves OS/game headroom so 16 GB machines stay around 2–4 workers and 32 GB+ machines use 6–8 workers). Passing `--workers > 8` is clamped to `8` with a high-memory warning; exceeding the current available-RAM budget also emits a warning. Actual `workers`, limit reason, and available RAM are exposed in Markdown and `workerBudget` (`--json`).
- Default stat search uses non-exhaustive fast modes — parallel additive fitting (`narrow_down`, which stops once remaining PRNG groups are bounded) for Legion jewels and a conditional `max(top * 4, 200)` weight shortlist for `Glorious Vanity` and 3.30 Abyss jewels (`Festering Vengeance` / `溃烂复仇`, etc.) — reporting both currently allocated notables (`0` extra points) and unallocated notables in radius; either fast mode can miss a higher seed that `--exact` finds. Note: `Putrid Seed` (`腐朽之种`) is the 3.30 outer cluster passive fork, whereas the 3.30 Abyss timeless jewel is `Festering Vengeance`.

## 3. Instant Pure-LUT Notable / Mod Priority Search (`--notable`)
Exhaustively screens all seeds of `Glorious Vanity`, `Lethal Pride`, `Brutal Restraint`, `Militant Faith`, `Elegant Hubris`, or `Heroic Tragedy` locally in `<0.2s` against PoB's LUT (`LegionPassives.lua` + `NodeIndexMapping.lua` / PRNG fallback), then verifies the top `--lut-candidates` seeds in headless PoB for exact `ΔDPS`/`ΔEHP` (and optionally feeds directly into `--trade`):

```powershell
# Paste PoB TimelessData.searchList 4-tuples (`id, primaryWeight, secondaryWeight, minWeight|required`):
pob timeless search --jewel "Elegant Hubris" --socket 61834 --conqueror Caspiro `
  --notable "eternal_notable_crit_2, 10, 0, 0" `
  --notable "eternal_notable_rarity_1, 5, 0, 0" `
  --notable "eternal_notable_shock_2, 3, 0, 0" `
  --notable "eternal_notable_dodge_1, 1, 0, 0" `
  --notable-scope radius --lut-candidates 30 --top 15 --trade --budget 5 --currency divine

# Natural English or Chinese (Simplified / Traditional) notable names or mod text with shorthand weights:
pob timeless search --jewel "优雅的狂妄" --socket 61834 --conqueror Caspiro `
  --notable "残暴处决:10" --notable "魔力保留效能:5" --notable "避免感电:3" --notable "避免元素异常:1"

# Instant LUT-only preview (skips Stage 2 headless PoB DPS/EHP calculation; supports @file or semicolon-separated lists):
pob timeless search --jewel "Lethal Pride" --socket 26725 --conqueror Kaom `
  --notable "5% chance to deal Double Damage:10:min=2; total_strength:0.1" --lut-only
```

- **Accepted `--notable` formats** (repeatable, newline/semicolon-separated, or `@path/to/list.txt`):
  1. PoB native `searchList` 4-tuple: `id, primaryWeight, secondaryWeight, minWeight` (`required` enforces at least 1 hit (`minCount=1`), even with weight `0`; `secondaryWeight` weights the 2nd roll on 2-stat `Glorious Vanity` notables).
  2. Shorthand ID/name/stat with weight & min count: `id`, `id:10`, `id=10`, `id:10:min=2`, `Name>=2`.
  3. English notable names or stat text (case-insensitive exact -> substring; ambiguous/0-hit queries print candidate PoB IDs & descriptions).
  4. Simplified & Traditional Chinese notable names or stat text (e.g. `残暴处决` / `殘暴行動`, `魔力保留效能`, `双倍伤害`, `总力量`).
- **Scope & Stages**:
  - `--notable-scope auto` (default): scans currently allocated/anointed notables in radius if any exist, otherwise all notables in Large radius (`allocated` = strictly allocated; `radius` = all notables in Large radius, tagging each hit `allocated` vs `[unalloc]`).
  - `--lut-candidates N` (default `max(top * 3, 30)`): number of top LUT seeds forwarded to Stage 2 headless PoB exact evaluation.
  - `--lut-only`: stops after Stage 1 LUT screening (no PoB DPS/EHP numbers fabricated; compatible with `--trade`).

## 4. Conquered Radius Boundaries & `Elegant Hubris` `0`-Stat Passives
- **`Elegant Hubris` (`优雅的狂妄`) `Price of Glory`**: Conquers every small passive in radius into **`Price of Glory`** (zh-TW `榮耀代價`), which grants **nothing**; the conquered notables and keystone carry the jewel's stats and a mastery keeps its own, so a small passive in radius is worth its point only as the path to one of those or to a jewel socket.
- **`TreeWaste` Dead-End Audit (`pob diagnose`)**: Flags an allocated conquered `0`-stat `Price of Glory` small passive when taking it out would disconnect nothing but other such passives: points that lead nowhere. It is not a general dead-end check; a `Price of Glory` node on the way to anything with stats is left alone.
- **Inspect Active Socket Radius (`pob tree --socket-radius <id>`)**:
  ```powershell
  pob tree --socket-radius 26725
  ```
  Lists the nodes around jewel socket `<id>` under a `Radius <name>` heading per ring; a ring beyond the equipped jewel's own radius is marked `outside equipped ... radius (not affected by this jewel)`, so conquered and unconquered passives are not mixed up.

## 5. Direct In-Stock Instant Buyout Lookup (`--trade`)
```powershell
# Evaluate all 3 conquerors in PoB and query in-stock Instant Buyouts (locked to `securable`, Early-Stop on top batches):
pob timeless search --jewel "Glorious Vanity" --socket 26725 --conqueror any --trade --budget 5 --currency divine --trade-limit 5 --max-per-seller 2 [--league Covens] [--realm global|tw]

# Zero-HTTP mode: emit all complexity-safe pre-encoded Instant Buyout Trade URLs without calling the API:
pob timeless search --jewel "Lethal Pride" --socket 26725 --conqueror Kaom --trade --max-trade-batches 0 [--realm tw]
```
- **True Multi-Conqueror PoB Evaluation (`--conqueror any`)**: Evaluates each of the jewel's conquerors in PoB, ranks `(conqueror, seed)` pairs by exact PoB gain (and LUT weight when `--notable` is used), and joins trade listings strictly on `(conqueror, seed)` so cross-conqueror keystones never misattribute DPS/EHP. PoE 3.30 `Mazcotl` <-> `Ahuana` (`explicit.pseudo_timeless_jewel_ahuana`) maps transparently in both directions (including `zh-TW` `阿呼阿娜`).
- **Instant Buyout Lock & Flags**: All `--trade` queries and pre-encoded URLs are hard-locked to `status: {"option": "securable"}` (Faustus Merchant's Tab Instant Buyout; In-Person/whisper listings are filtered out on return). Options: `--budget` + `--currency divine|chaos`, `--trade-limit` (Early-Stop target & post-sort cap), `--max-per-seller` (applied after PoB gain ranking), `--max-trade-batches` (`0` = 0-HTTP URLs for all shards), `--league`, `--realm global|tw` (`tw` localizes jewel/base/league names to `pathofexile.tw`).
- **Offline & Error Resilience**: Under `POB_OFFLINE=1`, `--trade` degrades to `urls_only` (`0` HTTP calls) with a warning; on `CookieRequired` (exit `3`), `RateLimited` (exit `4`), or `TradeError` (exit `5`), the full PoB seed table and pre-encoded fallback URLs are still emitted before exiting.
