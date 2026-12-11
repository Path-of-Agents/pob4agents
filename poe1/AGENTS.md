# PoE1 (`pob`)

`pob` lets AI agents inspect, test and optimize Path of Exile 1 builds with the real Path of Building engine, run headless. It is a Python package (`cli/`, Python 3.11+) whose daemon on `127.0.0.1` drives PobTools-zh's `pob-zh.exe` on Windows and PoB on a pinned LuaJIT runtime on macOS and Linux. Repo-wide rules (cross-game isolation, code budgets, hygiene) are in [../AGENTS.md](../AGENTS.md); this file adds PoE1's.

> **Analyzing, comparing, upgrading or pricing a player's build?** Use the `pob` CLI via [cli/src/pob_cli/skill/SKILL.md](cli/src/pob_cli/skill/SKILL.md), [docs/guides/commands.md](docs/guides/commands.md) or `pob help --brief`; no need to read source. This file is for developing `pob` itself.

**Read [docs/architecture.md](docs/architecture.md) before changing code.** It covers how a command reaches the engine, the module layers, engine paths and runtime state, environment variables, Chinese locale matching, the `R1`..`R13` constraints, adding a command, verification and CI.

## Commands (from the repo root)

```bash
uv sync --project poe1/cli --extra dev                 # dev env in poe1/cli/.venv, locked to CI's versions; run the rest inside it
python poe1/cli/scripts/check.py --fast                # ruff + architecture lint, under 3 s
python poe1/cli/scripts/check.py --self-test           # proves every lint rule still fires
python poe1/cli/scripts/check.py                       # full gate: fast gate + pytest with a pass/skip ratchet (see Tests)
POB_OFFLINE=1 python -m pytest poe1/cli/tests -q       # what PR CI runs: no engine, no network
pob bootstrap                                          # managed engine in .runtime/engine, for real-engine tests
poe1/cli/packaging/build_posix_runtime.sh ./runtime-dist      # macOS/Linux: LuaJIT + lua-utf8; copy its bin/ to .runtime/engine/bin before bootstrap
pyinstaller --noconfirm --clean poe1/cli/packaging/pob.spec   # dist/pob; on macOS/Linux set POB_BUNDLE_RUNTIME=./runtime-dist first
python poe1/cli/scripts/gen_han_fold.py Unihan.zip     # regenerate game_data/tables_han.py from Unicode's Unihan
python poe1/cli/scripts/update_bench_costs.py          # regenerate data/bench_costs.json (needs an engine; online unless --from-local-poedb)
python poe1/cli/scripts/update_map_mods.py --apt-dir <dir>    # regenerate data/map_mods_3_30.json from MIT awakened-poe-trade data
python poe1/cli/scripts/update_apt_data.py --apt-dir <dir>    # regenerate data/apt_*.json.gz from an awakened-poe-trade checkout (offline)
python poe1/cli/scripts/update_timeless_meta.py ...    # regenerate data/timeless_meta_3_30.lua.gz from GGG datc64 exports and PoB tree data
gh workflow run engine.yml -R Path-of-Agents/pob4agents   # the real-engine gate on Windows, macOS and Linux
```

Releases are cut by bumping `__version__` in `cli/src/pob_cli/__init__.py` and pushing a `v*` tag; `release.yml` gates on `engine.yml`, builds, writes notes from the commits under `poe1/` and its installers since the previous `v*` tag (`release_tools.py notes --since`), signs in the `release` environment (which holds `RELEASE_SIGNING_KEY`, limited to `v*` tags; the architecture guide lists the owner's setup), verifies a draft and publishes. `gh workflow run release.yml -R Path-of-Agents/pob4agents` on a branch is a dry run that uploads nothing. Tag only when a release is asked for.

## Layout

- `cli/src/pob_cli/`: the package, five layers that import only downward: L0 foundation (`errors`, `os_util`, `json_io`, `locale_cfg`, `guardrails/` ...), L1 engine and data sources (`updater/`, `bridge_*`, `importers*`, `game_data/` ...), L2 domain (`analyzer/`, `mutators/`, `comparator/`, `trade_*`, `timeless/` ...), L3 `daemon/`, L4 the `cli*` entry points. `LAYER_MAP` in `cli/scripts/arch_lint.py` is the authoritative list; a new module gets an entry there.
- `cli/src/pob_cli/lua/`: Lua loaded into the engine: `headless_runner.lua` (the macOS/Linux engine host), `pob_host.lua`, and the calculation kernels and probes.
- `cli/src/pob_cli/data/`: generated data (see Conventions) and the packaged copy of `CHANGELOG.md`.
- `cli/tests/`: pytest. `engine_paths.py` finds a real engine; `support.py` holds helpers for timing and network-failure tests.
- `cli/scripts/`: `check.py` and `arch_lint.py` (the gate) and the generators.
- `cli/packaging/`: `pob.spec` (PyInstaller), `build_posix_runtime.sh`, `smoke_frozen.sh`, `release_tools.py` (asset names, packing, sums, signing).
- `cli/uv.lock`: the locked dev and build environment.
- `cli/LICENSE` (the GPL text) and `cli/NOTICES.md` (third-party notices): inside the project so the wheel (`license-files`) and the frozen build both ship them.
- `cli/src/pob_cli/skill/`: the agent skill (`SKILL.md`, `references/`). It lives in the package so the wheel and the frozen build ship it, and `pob setup` deploys that copy to `skills/pob` under `.claude`, `.agents` and `.dsh`.
- `docs/`: [docs/README.md](docs/README.md) indexes the guides (`docs/guides/`) and design notes (`docs/design/`, historical, in Chinese).
- `README.md` (Chinese), `README_EN.md`: user docs, including the setup guide an agent follows to install `pob`.
- `CHANGELOG.md`: release notes, byte-identical to the packaged copy (`test_changelog.py`).
- `examples/`: sample builds.
- At the root, for PoE1: `install.ps1`, `install.sh` (one-line installers) and `bucket/pob.json` (the Scoop manifest, updated by `release.yml`). Workflows: `ci.yml` (PRs, engine-less), `engine-pr.yml`, `engine.yml` (real engine: nightly via `engine-nightly.yml`, on dispatch, as the release gate), `release.yml`.

## Hard rules

- **PoE1 only, and the guardrails stay.** `guardrails/` blocks PoE2 builds, URLs, terms and commands on purpose, because agents mix the two games up. Never weaken it, and never let it block a PoE1-legal term (the list is in the architecture guide).
- **Engine and network red lines.** Never commit the PobTools pack (1 GB, with unlicensed data). Never run stock LuaJIT on PoB >= 2.68 (its `+=` syntax fails there). Never call `api.github.com` or get past Cloudflare on poe.ninja. Official profile import (`pob profile` / `pob load` / `pob diagnose`) reads public `pathofexile.com/character-window/*` without cookies (using env `POESESSID`/`POE_COOKIE` only for private profiles) and `poe.game.qq.com` using env `POE_CN_SESSID`/`POE_CN_COOKIE`. Trade is read-only, and these cookies live only in the environment, never in arguments, logs or git.
- **Layers.** Imports only point down (L4 -> L0), with no cycles; `check.py --fast` enforces the layers and the repo code budgets.

## Conventions

- **Generated files:** `game_data/tables_han.py`, `data/bench_costs.json`, `data/map_mods_3_30.json`, `data/apt_*.json.gz`, `data/timeless_meta_3_30.lua.gz`, `cli/uv.lock` (change it with `uv add` / `uv lock`) and `bucket/pob.json`. Change the generator or its input.
- **Tests.** Unit tests run offline on fakes. Real-engine tests skip when no engine is found. With no `--min-passed/--max-skipped` flags, `check.py` picks floors for the machine and prints an INFO line; against a bootstrapped engine, pass the flags defined in `.github/workflows/engine.yml` (each OS skips the tests written for the other). Feature PRs and bugfixes never edit the ratchets in `engine.yml` or `engine-pr.yml`; they are raised once before a release, to avoid cross-PR merge collisions. Timing assertions scale with `POB_TEST_PERF_SLACK`.
- **Chinese text.** The display language defaults to Simplified (`zh-CN`) and can be switched to Traditional (`zh-TW`) or English with `pob lang` / `POB_LANG`, while queries and slang are mostly Simplified. Compare Chinese labels only after `game_data.fold_han`, and fall back to the English name from `game_data.english_for_zh`. Keep `--json` fields English; localize only human output.
- **Exit codes are a contract:** `1` for a bad request (including `pob trade` usage errors, same-slot `compare`/`borrow`/`tree diff`, and strict field-type or pre-run validation failures in `pob batch` and mutation RPCs), `5` for a daemon or engine fault with a clean `Error: ...` line, `0`..`6` for trade (`2` = no results, `3` = cookie required, `4` = rate-limited). Agents branch on them.
- **Docs that move with a command or flag:** `docs/guides/commands.md`, both READMEs here (`README.md` in Chinese, `README_EN.md`) and the skill's `SKILL.md` when it touches a recipe. A new doc goes into `docs/` and its index.
- **Signing keys.** `updater/signature.py`, `install.ps1` and `install.sh` each hold the release public keys; keep the three lists equal (`test_release_signature.py`). Source tarballs a build downloads are pinned by SHA-256.

## Commits

Scopes: `cli`, `daemon`, `bridge`, `updater`, `game-data`, `analyzer`, `mutators`, `comparator`, `trade`, `bench`, `timeless`, `guardrails`, `research`, `external-apis`, `packaging`, `posix`, `deps`, `release`, `scoop`, `skill`, `docs`. Combine them as `trade,bench`. Pull requests fill in every section of [../.github/pull_request_template.md](../.github/pull_request_template.md), the AI disclosure included. To add a command, follow "Adding a command" in the architecture guide.
