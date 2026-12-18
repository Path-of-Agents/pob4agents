# Trade2 (`pob2 trade`)

`pob2 trade` searches and prices the official Path of Exile 2 trade site (Trade2) for the TypeScript `pob2`, read-only.

- **Read-only.** It never whispers, buys or sends game input.
- **Instant Buyout only.** Every query, link and price is locked to `query.status.option = "securable"` (`lockSecurableQuery`, `packages/importers/src/trade/securable.ts`, checked against `z.literal("securable")` in `packages/schema`). A `--query` body with any other status is rewritten to `securable`. `--status` is refused with exit `1`.
- **Cookies only from the environment.** `--cookie`, `--poesessid`, `--cn-poesessid` and `--session-cookie` are refused with `POE2-COOKIE-LEAK-BLOCK`.
- **Degrades, never crashes.** Without a session, on an expired session, a rate limit or `--offline`, a command falls back to a guest search or to a link that makes no request (L0), and says why in `degradedReason`.

---

## Quick start

```bash
pob2 load <build>
pob2 trade stats "Reaper Affinity" --compound-only # offline bilingual stat ID lookup (stat|option & value.option)
pob2 trade link --slot gloves                     # L0: a weighted securable link, no request to the trade site
pob2 trade search --slot gloves --budget 50
pob2 trade search --name "Pale Sovereign's Demand" --stat-filter "explicit.stat_3850797892|33"
pob2 trade price --clipboard                      # one Search + one Fetch for the copied item
pob2 trade recommend --slot gloves --limit 5      # PoB2-evaluated upgrades when the daemon is running
pob2 trade shopping-list                          # links for every equipped item, no Search request
```

---

## Realms, leagues and currency

| `--realm` | Host | Session variable |
|---|---|---|
| `intl` (default) | `https://www.pathofexile.com` | `POB2_POESESSID`, or a full Cookie header in `POB2_POE_COOKIE` |
| `tw` | `https://pathofexile.tw` | `POB2_POESESSID` / `POB2_POE_COOKIE` |
| `cn` | `https://poe.game.qq.com` | `POB2_CN_POESESSID` |

- `--league` defaults to the current challenge league in the bundled Trade2 metadata for that realm (permanent, HC and SSF leagues are skipped), or `Standard` when the metadata cannot be read. `--meta-dir` reads the metadata from another directory.
- `--currency any|exalted|chaos|divine`: on `trade link`, `trade search`, and `trade recommend`, omitting `--currency` leaves `price.option` unset (and preserves any `price.option` in `--query`); `--currency any` clears `price.option` (cannot be combined with `--budget`); `--budget <N>` without `--currency` preserves an existing query `price.option` or defaults to `exalted`. On `trade shopping-list`, `trade appraise`, and `trade price`, `--currency exalted|chaos|divine` defaults to `exalted`. Listing and craft currency valuations resolve in priority order: 1st GGG official CDN CX (`web.poecdn.com/api/currency-exchange/poe2/{hour_ts}`) -> 2nd `poe.ninja/poe2` -> 3rd `poe2scout.com` -> 4th `offline_baseline` (`packages/importers/src/market/cx_valuation.ts`), cached hourly as `.json.gz` under `<cache>/cx/`. `--offline` or `POB2_OFFLINE=1` (and any network error) falls back cleanly to `offline_baseline` without throwing.

## Sessions and tiers

All cookie handling is in one file, `packages/importers/src/trade/live/auth_guard.ts`; nothing else reads the variables.

- **Sources.** The environment variables above, or `~/.config/pob4agents2/secrets.json` (`poesessid`, `intlPoesessid`, `twPoesessid`, `cnPoesessid`), which is ignored on macOS and Linux when its group or others can read it.
- **Lifetime.** The variables are deleted from the process environment as soon as they are read, so the daemon and the engine never inherit them. A cookie is sent only over https to the realm's official host, and is redacted from every message, warning and JSON answer.
- **Tiers** (`authTier`):
  - `auth`: a session is set. Stage 1 pseudo-stat consolidation (`pseudo_total_elemental_resistance`, `pseudo_total_attributes`) runs ahead of the query complexity budget of 160 (`weight`).
  - `guest`: intl and tw without a session. Stage 1 pseudo-stat consolidation runs ahead of the guest complexity budget of 45 (top six weights become a `count` group), and results are re-ranked locally on all 24 dimensions.
  - `none`: cn without a session. Only an L0 link.
- **Degradation & Expired Cookie Notice** (`degradedReason`): `intl_session_expired` (HTTP 401/403, error code 8, or error code 2 with login/authorization rejection wording on intl/tw; retried as guest), `cn_session_expired` (401/403, error code 8, or login/authorization error code 2 on cn), `missing_cookie`, `rate_limited`, `offline_blocked`, `host_rejected`, `http_error` (including generic error code 2 responses without login/authorization wording, which keep a valid session alive). Each falls back to an L0 link; when a later multi-batch fetch fails after an earlier batch already succeeded, partial L1 listings are returned with a truncation warning in `warnings[]`. When a user-configured cookie (`POB2_POESESSID`, `POB2_POE_COOKIE`, or `POB2_CN_POESESSID`) expires, an explicit one-line warning is emitted in both `--json` `warnings[]` and Markdown (zero cookie echo); when no cookie was configured, zero cookie-expiry warning is emitted.
- **Tests.** `POB2_CN_TRADE_BASE_URL` may point cn at `http://127.0.0.1:<port>` only. Any other value while a cn session is set blocks the request (`host_rejected`).

## Commands

### `pob2 trade stats`

```text
pob2 trade stats <query> [--realm intl|tw|cn] [--type explicit|implicit|enchant|crafted|fractured|desecrated|sanctified|rune|sanctum|pseudo|monster|skill|ultimatum] [--compound-only] [--all-types] [--limit 20] [--meta-dir <dir>]
```

Bilingual (`foldHan` + case-insensitive + CN/EN synonym-aligned) Trade2 stat catalog lookup across scalar stats, pre-expanded `stat|option` compound IDs (`filterMode: "compound_id"`), and nested `option.options[]` stats (`filterMode: "value_option"`, addressable as `<baseStatId>@<optionId>`). Identical `stat_*` prefix variants (`explicit`/`crafted`/`fractured`/`desecrated`/`enchant`/`rune`/etc.) are folded into a single primary row (preferring `explicit`) by default; pass `--all-types`, `--type <group>`, or an explicit prefixed ID (e.g. `crafted.stat_3299347043`) to inspect prefixes individually. Works offline against bundled/local `trade2_meta` fixtures (and uses the 24 h `loadTrade2MetaBundle` cache online), outputting each match's `id`, `filterMode`, localized/English text, and copy-pasteable `filter` JSON for `--query` or `--stat-filter`. `--limit` is `1..100` (default `20`); `--compound-only` restricts to option-bearing stats (`compound_id` and `value_option`).

### `pob2 trade link`

```text
pob2 trade link (--slot <S> | --type <B> | --name <U> | --query <json|@file> | --stat-filter <spec>) [--stat-filter <spec>]... [--stat-group and|count|not] [--stat-min-match N] [--no-slot-mods] [--include-rage] [--stat <s>] [--ehp-weight 0.5] [--budget N] [--currency any|exalted|chaos|divine] [--max-filters 20] [--min-weight W] [--max-level N] [--realm R] [--league L] [--target <slot>] [--meta-dir <dir>] [--no-check]
```

A Trade2 link (L0, no request to the trade site, so listings are never counted; `--no-check` is accepted and changes nothing). With `--slot` alone and a running daemon, an equipped Unique produces an exact `name` + `type` link (localized per `--realm`) and automatically attaches any 100% exact-matched explicit option stats (`compound_id` / `value_option`, including all 97 `Pale Sovereign's Demand` Affinity stats) into an `and` group (pass `--no-slot-mods` to search the unique without slot mods); a non-unique slot builds a weighted query (`trade_generate_query`); without a daemon, or when that fails, it emits a category-locked link (including passive tree jewel slots such as `Jewel 40415`) with a warning. `--query` accepts both `{ query, sort }` and bare inner `{ name, type, stats, filters }` JSON while hard-locking `status.option = "securable"`. Repeatable `--stat-filter` accepts compound IDs (`explicit.stat_3850797892|33`), `value.option` shorthands (`enchant.stat_2954116742@12345`), scalar IDs with optional bounds (`>=N`, `<=N`, `=N`, `=min..max`), or exact bilingual text (failing closed with up to 5 candidates if unmatched or ambiguous); `--stat-group` (`and` default, `count`, `not`) and `--stat-min-match N` (only with `--stat-group count`) control grouping. `--budget <N>` without `--currency` preserves any query `price.option` or defaults to `exalted`. `--max-filters` is 1..35.

### `pob2 trade search`

```text
pob2 trade search (--query <json|@file> | --type <B> | --name <U> | --slot <S> | --stat-filter <spec>) [--stat-filter <spec>]... [--stat-group and|count|not] [--stat-min-match N] [--no-slot-mods] [--include-rage] [--stat <s>] [--ehp-weight 0.5] [--max-filters 20] [--min-weight W] [--budget N] [--currency any|exalted|chaos|divine] [--max-level N] [--fetch 10] [--target <slot>] [--realm R] [--league L] [--meta-dir <dir>]
```

One live Search, then Fetch in batches of 10 ids (`--fetch` 0..50). With `--slot` alone and a running daemon, equipped Uniques emit exact `name` + `type` queries localized per `--realm` plus any 100% exact-matched explicit option stats (`compound_id` / `value_option`, disable via `--no-slot-mods`), and non-unique slots use `trade_generate_query`. Repeatable `--stat-filter`, `--stat-group and|count|not`, and `--stat-min-match N` work identically to `trade link` and may be used alone or combined with `--name`/`--type`/`--slot`/`--query`. `--budget <N>` without `--currency` preserves any query `price.option` or defaults to `exalted`. A weighted query the site calls too complex is retried with fewer filters (12, then 6). Short HTTP 429 rate limits (`Retry-After` or `X-Rate-Limit-*-State` timeout `<= 15s`) retry automatically with bounded backoff (at most 2 retries); longer penalties degrade immediately to an L0 shortlink with `retryAfterSec` in `warnings[]`. The answer lists listings with sellers deduplicated (`distinctAccounts`), the query, and both the site and API URLs.

### `pob2 trade price`

```text
pob2 trade price (<text> | --text <T> | --file <F> | --clipboard | --query <json> | --type <B> | --name <U>) [--fetch 10] [--realm R] [--league L]
```

One Search and one Fetch of at most 10 listings. Item text is reduced to its name and base; tablet text goes through the tablet inspector. Each seller counts once, a listing far below the third cheapest is flagged as bait, and the answer gives `minPrice` (mean of the two cheapest), `medianPrice`, `sampleCount` and a band, in Exalted.

### `pob2 trade recommend`

```text
pob2 trade recommend --slot <S> [--stat <s>] [--ehp-weight 0.5] [--budget N] [--currency any|exalted|chaos|divine] [--fetch 20] [--limit 5] [--query <json>] [--include-rage] [--target <slot>] [--realm R] [--league L]
```

Searches like `search` (`--budget <N>` without `--currency` preserves any query `price.option` or defaults to `exalted`), then evaluates the candidates in PoB2 (`trade_eval_items`) when the daemon is already running (it does not start one) and has the build. Otherwise, or with `--query`, nothing is PoB2-verified: `dpsPct` and `ehpPct` are `null` and the rows are ranked by the local score. On active Darkness builds, `link`, `search`, and `recommend` automatically strip Rage-gaining weighted stat filters (preserving `status.option = "securable"`), warn on known Rage uniques such as `Meginord's Girdle`, and tag/demote Rage-gaining candidate listings unless `--include-rage` is passed. A `--target` naming an empty slot exits `1` (`POE2-NO-BUILD`).

### `pob2 trade shopping-list` / `pob2 trade appraise`

```text
pob2 trade shopping-list [--budget N] [--max-level N] [--focus dps|balanced|ehp] [--build-file <json|@file>] [--target <slot>] [--currency C] [--realm R] [--league L]
pob2 trade appraise      [same options]
```

No Search request (`searchApiCalls: 0`). The build comes from the daemon (`items`, `skills`, `summary`, `audit`, `compute_grad_build`, `agent_probe_build`, `get_stats`) — populating full `loadBearing`, `currentEquipmentDefences`, `damageShares`, `overcapSlack` and `skillTags` context — or from `--build-file`. Uniques get an exact link, rares a weighted link from the build's stat gradients (`--focus` sets the EHP weight to 0, 0.5 or 1). Runes, soul cores and anoints are split off as consumables: socket-bound runes stay, other runes are removed, and an `Allocates <Notable>` anoint on an item that can still change is turned into its emotions. `appraise` totals the consumables and the uniques that `--build-file` prices; other uniques are listed as `unpriced_use_l0_link`. On tw and cn, names without a translation stay English and are listed in `missingTranslations`.

### Trade in other commands

- `pob2 tablet inspect --price` and `pob2 item inspect --price` (tablets only) price the item like `trade price`.
- `pob2 craft buy-vs-craft` and `pob2 craft plan|next --compare-market` quote the base (item level and fractured filters) and return `medianEx`, `lowEx` and `sampleCount`.
- `pob2 tree jewel-radar --trade` searches special jewel candidates on Trade2 (`securable` locked, Auth L1 / Guest L1 / L0 fallback, `1.0` stat-drift fallback).
- `pob2 relic plan --realm intl|tw|cn [--shape <S>] [--stat <expr>] [--budget N] [--currency C]` generates tri-realm `securable` `sanctum.relic` Trade2 shortlinks. With `--pool <file>` it also plans the board for the relics in that JSON file: `{"board": {"rows", "cols", "legalCells", "blockedCells"?}, "maxTagCaps"?: {<tag>: N}, "relics": [{"id", "width", "height", "score", "tags"?, "mods"?}]}`. `score` is your own integer value for a relic and the plan maximises the total; `legalCells` is `rows * cols` minus the blocked cells (`blockedCells` are `row * cols + col` indexes), a board has at most 32 cells, and relics are not rotated. Without `--pool` there is no plan.

---

## Rate limits

- Limits are read from GGG's `X-Rate-Limit-*` and `Retry-After` headers, with defaults until the first answer, and shared between processes through `<cache>/trade2_ratelimit_<realm>.json` (`packages/importers/src/trade/live/rate_limiter.ts`; the cache is `POB2_CACHE_DIR` or `<runtime>/cache`).
- A request waits up to 30 s for its window. A longer wait or an active penalty fails with `POE2-RATE-LIMITED`; for a Search, that and HTTP 429 fall back to an L0 link (`rate_limited`).
- Each request times out after 20 s. Searches and fetches are never cached.

## Exit codes

`0` ok, including a degraded answer. `1` bad request: invalid option (`POE2-INVALID-ARGS`), a cookie flag (`POE2-COOKIE-LEAK-BLOCK`), a query that is not an object or fails the schema (`POE2-SCHEMA-TYPE`, `POE2-SCHEMA-INVARIANT`), a rate limit outside a Search (`POE2-RATE-LIMITED`), a transport failure (`POE2-IMPORT-ERROR`). `5` daemon fault (`POE2-DAEMON-ERROR`).
