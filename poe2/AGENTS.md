# PoE2 (`pob2`)

`pob2` is the Path of Exile 2 (`1.0+`) headless Path of Building CLI, daemon and crafting solver: a TypeScript pnpm workspace (`packages/`, `apps/cli/`, `tools/`) shipped as a single-file Node SEA binary for five platforms. The Python oracle it replaced is frozen in `deprecated/oracle/`. Repo-wide rules are in [../AGENTS.md](../AGENTS.md). [docs/architecture.md](docs/architecture.md) describes the TypeScript CLI (read it before changing TS code), [docs/README.md](docs/README.md) indexes the PoE2 docs, and the full TS contributor guide (in Chinese) is [docs/ts-contributor-guide.md](docs/ts-contributor-guide.md).

## Layout

| Path | What |
| --- | --- |
| `assets/` | The PoE2 runtime assets, the one tracked copy: `lua/` (bridge scripts), `data/` (static data and its `CHANGELOG.md`), and `manifest.json` indexing both |
| `LICENSE`, `ATTRIBUTION.md`, `CHANGELOG.md` | The license (byte-identical to the root `LICENSE`), the attribution notices and the release changelog; the binary ships all three |
| `README.md`, `README_EN.md` | User docs: install, skill, first commands, license; change them with the install flow or a command they name |
| `docs/` | Architecture, the contributor guide, command and trade guides, `unverified-mechanics.md` |
| `skill/` | The PoE2 agent skill (`SKILL.md`, `references/`), single source for every copy shipped |
| `packages/` | 9 `@pob4agents/*` libraries, L0 -> L2 (see TypeScript rules) |
| `apps/cli/` | `@pob4agents/pob2-cli`: CLI, daemon, worker pool; SEA and release scripts (`scripts/build-sea.mjs`, `build-posix-runtime.sh`, `release-tools.mjs`, `release-pack.mjs`), `sea-assets.json`, `release-assets.json` |
| `apps/mcp/` | `@pob4agents/pob2-mcp`: remote Streamable HTTP MCP server (OAuth 2.1 + PKCE/CIMD, tenant-isolated build cache, pooled engine workers, guide/ground/diagnose/what-if/craft/trade tools) |
| `apps/cookbook/` | `@pob4agents/pob2-cookbook`: Mechanics Cookbook v2 submission validation web service and prefill preview server |
| `tools/arch-lint/` | The architecture gate (DAG, purity, type safety, budgets, asset SSOT and manifest, local paths, skill budget, env injection, folder cycles, Lua env namespace, test preload) |
| `tools/data-pipeline/` | The Trade2 metadata snapshot fetcher for the three realms (into `assets/data/trade2_meta`), the schema-drift check, and regeneration into `assets/data` (`--write-ssot`) |
| `tools/golden-parity/` | Black-box parity against recorded oracle output (`fixtures/oracle_snapshots.json`); the contract is `CONTRACT.md` |
| `tools/sea-e2e/` | Black-box regression suite for the built SEA binary: a case table (`src/cases*.ts`) run in a clean room against committed `goldens/`, `setup` and purity checks |
| `deprecated/oracle/` | The frozen Python `pob2_cli`, the parity baseline the snapshots were recorded from: not shipped, built or run in CI; change it only to re-record snapshots |
| root of the repo | `install-poe2.{sh,ps1}`, `bucket/pob2.json`; workflows `ci-ts.yml`, `release-poe2.yml` (plus the shared `repo-layout.yml`, `mirror-gitcode.yml`, `codeql.yml`) |

## Commands (from `poe2/`; Node >= 26 LTS, latest 26.x recommended; pnpm pinned by `packageManager`)

```bash
pnpm install --frozen-lockfile
pnpm lint                     # Biome; `pnpm format` rewrites
pnpm arch-lint                # architecture gate
pnpm typecheck                # tsc -b over the workspace
pnpm test                     # tsc -b, then node --test in every package, each test process under a temp home (test-home.mjs)
pnpm data-pipeline            # Trade2 drift check (offline)
pnpm assets:manifest          # re-sync assets/manifest.json after an asset edit
pnpm golden-parity            # builds the CLI, then runs every parity suite against it and the recorded snapshots
pnpm --filter @pob4agents/craft test                   # one package
pnpm --filter @pob4agents/pob2-cli run build:sea       # single-file binary in apps/cli/dist/sea/
pnpm sea-e2e                  # black-box suite against that binary; fails without it. `pnpm sea-e2e:update` rebuilds the binary and rewrites the goldens
node apps/cli/scripts/release-tools.mjs --self-test    # release packing and signing helpers
```

A change to `assets/` or to behaviour covered by `CONTRACT.md` also runs `data-pipeline`, `golden-parity` and, from the repo root, `check_layout.py`; a change to the binary's output re-records the suite with `pnpm sea-e2e:update`.

## Shared rules

- **Asset SSOT.** Runtime Lua and static data exist only under `assets/{lua,data}/`, indexed by `assets/manifest.json`. Code finds them only through `locatePoe2Assets()`: options, then `POB2_ASSETS_DIR`, then `<executable dir>/assets/ssot` in the SEA, then the checkout's `assets/`. `POB2_DATA_DIR` names the engine's `Data/` only. Never copy or symlink `.lua` files, data bundles or `SKILL.md` into `packages/`, `apps/` or `tools/` (test fixtures excepted).
- **Namespace.** Never import `pob_cli` or read `POB_*`. Use `POB2_*` env vars (`POB2_RUNTIME_DIR`, `POB2_ENGINE_DIR`, `POB2_DATA_DIR`, `POB2_ASSETS_DIR`, `POB2_LANG`, `POB2_SLOT`, `POB2_OFFLINE`, `POB2_PROXY`, `POB2_GITHUB_MIRROR`, `POB2_SOURCE`), `X-PoB2-Token`, the `pob4agents2` app dir, and `"game": "poe2"` in JSON.
- **Parity.** A behaviour change updates `tools/golden-parity/CONTRACT.md`. Where TS deliberately differs from the recorded oracle output, the contract records it (section 7); the snapshots are not edited to match. Re-recording them (`--record-oracle`, with `POB2_EXTERNAL_ORACLE_DIR` naming a runnable oracle such as `deprecated/oracle`) is a deliberate, reviewed change.
- **Skill.** `skill/` is the only copy (`SKILL.md` at most 6,500 bytes, 160 lines and 220 characters a line). The SEA bundles the files listed in `apps/cli/sea-assets.json`, and `pob2 setup` installs them into `.claude/skills/pob2`, `.agents/skills/pob2` and `.dsh/skills/pob2` (workspace, home with `--global`, or both with `--all`); arch-lint fails a stale or incomplete list.
- **Releases.** A `poe2-v*` tag that matches `PACKAGE_VERSION` (`packages/core/src/game_profile.ts`, the only place the product version is written; the workspace `package.json` versions are not it) runs `release-poe2.yml`: SEA archives for `windows-x64` (zip, plus its stable alias) and `macos-arm64`, `macos-x64`, `linux-x64`, `linux-arm64` (tar.gz), the pinned LuaJIT runtime for each POSIX platform, and an Ed25519-signed `SHA256SUMS.txt`. Stable `poe2-v*` releases publish with `--latest` so `/releases/latest` points to PoE2 (drafts and prereleases stay `--latest=false`, and `latest-check` fails if `/releases/latest` does not match `poe2-v[0-9]*`); client updates still use `bucket/pob2.json` as the channel-discovery source of truth. After publishing, the workflow updates `bucket/pob2.json` and dispatches `mirror-gitcode.yml` (a `GITHUB_TOKEN`-published release never fires `release: published`, so a dedicated job dispatches it and then waits for that tag's run, failing the release rather than leaving a stale mirror). Tag only when a release is asked for.

## PoE2 `1.0+` mechanics red lines

- **10 non-contiguous playable class IDs (27 ascendancies)**: `1` Witch, `2` Ranger, `3` Duelist, `4` Shadow, `6` Warrior, `7` Sorceress, `8` Huntress, `9` Mercenary, `10` Monk, `11` Druid (Marauder/Templar remain empty-ascendancy placeholders in `TreeData/1_0/tree.lua`).
- **Multi weapon sets (2 base; 3rd unlocked by Duelist Master at Arms)**: node-level `allocMode (0|1|2|3)`, per-skill `set1`/`set2`/`set3` (`weaponSetEnvs`), and `+5 Str/Dex/Int` attribute overrides must snapshot and roll back idempotently.
- **Rules that differ from PoE1**: Spirit pool (`Spirit - SpiritUnreserved`); 50% base block cap; Deflection (40% base / 95% cap); Armour applies before elemental resistance (10x divisor); two-step final-only conversion; Quality = 1% MORE (50% hard item quality cap in 1.0); Chaos deals 2x to ES, and Bleed/Poison bypass ES; no 0.033 s CoC tick breakpoints (Meta Energy modeled in PoB2 `v0.26.0` `CalcTriggers.lua`); 6 Charm slots; no `tj_open`/`tattoo_open`.
- **Supports and crafting**: normal supports stack across skills; only `isLineage` and global reservation supports are limited to 1 copy (same-skill exclusion by `gemFamily`). Max 1 `Crafted` mod per item (fractured still occupies a slot, incl. Fractured `Essence of the Breach`; `Desecrated` max 1 independently and non-fracturable). Scouring, Alteration, Homogenising Omens, 4 Ritual Chaotic Omens, and the Recombinator are removed.
- **Engine shields**: guard `#2529` (`mainOutput == nil` crash), `#2582` (missing base silently drops the weapon) and a From Nothing jewel with no `Radius:` line (`NodeInKeystoneRadius` crash on load).

## TypeScript rules

- **Package DAG**: no cycles, and only the edges in `PACKAGE_DAG_ALLOWLIST` (`tools/arch-lint/src/types.ts`, the authoritative list; some are within a layer, such as `analyzer -> importers`). Imports go through `@pob4agents/*` dependencies, never relative paths into another package.
  - L0 `schema` (external: `zod` only), `core`; L1 `craft`, `solvers`, `platform`, `lua-bridge`, `updater`; L2 `importers`, `analyzer`; L3+L4 `apps/*`. Nothing depends on `tools/*`; `tools/arch-lint`, `tools/golden-parity` and `tools/sea-e2e` depend on no workspace package, while `tools/data-pipeline` may reuse L0 `@pob4agents/core`.
  - `schema`, `core`, `craft`, `solvers` are pure isomorphic: their `src/` uses no `node:*`, Node built-ins, `koffi`, clipboard packages, `process`, `Buffer`, `__dirname`, or `__filename`.
  - Only `lua-bridge` may depend on or import `koffi`.
- **No `any`, in any form, anywhere** (`src/`, tests, tools). Not written (`any`, `any[]`, `Record<string, any>`, `Promise<any>`), not implicit, and not inherited from APIs that return it (`JSON.parse`, `Response.json()`, untyped packages): put those results straight into `unknown` and narrow them. Biome `noExplicitAny` and the arch-lint `type-safety` rule fail the written forms; the rest is on the author.
- **Type safety**: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; no `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck`, no `as Type` or `<Type>expr` assertions (`as const` only). Narrow external data with Zod or type guards.
- **Modules**: ESM with `NodeNext` resolution; relative imports end in `.js`; Node built-ins use the `node:` prefix.
- **Dependencies**: versions come from the `catalog:` in `pnpm-workspace.yaml`; change them only through pnpm.

## Commits

Scopes: `poe2` (assets, docs, or skill), `poe2-ts` (workspace-wide), or the package name (`pob2-cli`, `lua-bridge`, `golden-parity` ...). Combine them as `poe2,pob2-cli`.
