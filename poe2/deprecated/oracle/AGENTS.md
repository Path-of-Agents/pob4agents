# PoE2 oracle (`pob2_cli`)

**Deprecated and frozen.** This is the Python implementation of `pob2` that shipped until the Phase 2 cutover, kept at its last state for reference. It is not shipped, built or run in CI, and no check uses it any more: `tools/golden-parity` no longer compares against its recorded output. It still runs from here (`uv run --project poe2/deprecated/oracle pob2 ...` finds `poe2/assets`), but the paths below and its own gate scripts predate the move from `poe2/oracle/`. Do not change it; the product is the TypeScript workspace, see [../../AGENTS.md](../../AGENTS.md). Licensed `GPL-3.0-only` (see `ATTRIBUTION.md`).

## Commands (from the repo root)

```bash
uv sync --project poe2/oracle --extra dev               # dev env in poe2/oracle/.venv
python poe2/oracle/scripts/check.py --fast              # ruff + AST arch/isolation/leak lint (<3 s)
python poe2/oracle/scripts/check.py --self-test         # mutation proof that every gate rule fires
python poe2/oracle/scripts/check.py --typecheck         # basedpyright/pyright
python poe2/oracle/scripts/check.py                     # fast gate + isolated offline pytest
POB2_OFFLINE=1 python -m pytest poe2/oracle/tests -q    # what PR CI runs
pyinstaller --noconfirm --clean poe2/oracle/packaging/pob2.spec   # dist/pob2
python -m build poe2/oracle && python poe2/oracle/packaging/check_dists.py --dir poe2/oracle/dist   # wheel + sdist carry poe2/assets (setup.py copies them)
```

## CLI Contract (`D1=A`)

- **Canonical commands (no duplicate top-level aliases)**:
  - Unique ranking: `pob2 item db --slot <SLOT>` (JSON key: `results`; top-level `uniques` removed).
  - Amulet instillation ranking: `pob2 instill rank` (alongside `instill lookup|bridge`; top-level `rank-instill` removed).
  - CoW mutations: `pob2 what-if <equip|tree|skill|config|apply>` (`apply --spec <JSON|@file>` runs multi-domain edits in 1 CoW transaction; default rolls back unless `--apply`/`--commit` is passed).
- **Read projection (`--section` / `--fields`)**:
  - Core read commands (`summary`, `diagnose`, `audit`, `compare`, `items`, `skills`, `tree`, `config`, `item inspect`, `item db`) support `--section <s1,s2>` (top-level section filter for both human and JSON output) and `--fields <p1,p2>` (dot-path projection).
  - Invalid `--section` or `--fields` paths fail fast with exit `1` and list valid keys (never silently return `{}`).
- **Exit codes & JSON**: `0` OK, `1` request/usage/guardrail error, `5` daemon/engine fault; JSON keys stay English; when `--json` is set, errors emit a structured JSON envelope on stdout with `stderr == ""`.

## Architecture

- **Strict 5-layer DAG (`L0 -> L4`)**: imports point downward only, with no top-level or intra-package cycles. Every module is listed here (`test_cli_contract_matrix.py` fails on a missing or ghost entry):
  - `L0`: `__init__`, `game_profile`, `os_util`, `compat`, `json_io`, `errors`, `han_fold`, `locale_cfg`, `share_codec`, `guardrails`
  - `L1`: `updater`, `bridge_protocol`, `bridge_client`, `bridge_boot`, `importers`, `game_data`, `trade`
  - `L2`: `formatters`, `snapshot`, `analyzer`, `mutators`, `comparator`, `craft`, `rune`, `rebalance`
  - `L3`: `daemon`
  - `L4`: `__main__`, `cli_common`, `cli_errors`, `cli`, `cli_changelog`, `cli_craft`, `cli_item`, `cli_ground`, `cli_import`, `cli_lifecycle`, `cli_build_io`, `cli_inspect`, `cli_mutate`, `cli_what_if_helpers`, `cli_rune`, `cli_rebalance`, `cli_trade`, `cli_help`
- **Runtime dependencies**: only `click`, `httpx[socks]`, `tabulate` (no `pydantic`, `typer`, `rich`, `mcp`).
- **Windows and POSIX runtime**: Windows child spawns use `os_util` (`CREATE_NO_WINDOW` + hidden `STARTUPINFO`; never `DETACHED_PROCESS`). POSIX uses pinned LuaJIT `2460b3f` + `luautf8 0.1.6` (stock LuaJIT breaks on PoB2 `+=`).
- **Budgets**: the repo budgets apply to hand-written `.py` and `.lua` files too.
