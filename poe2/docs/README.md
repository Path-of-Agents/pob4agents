# Documentation

Everything about the PoE2 pure TypeScript `pob2` (`poe2/assets/`, `packages/`, `apps/cli/`, `tools/`) beyond its README lives here. When a doc and the code disagree, the code wins.

## Architecture & contributor guides

- [architecture.md](architecture.md): how a command reaches the engine, the 8-package DAG, engine and runtime paths, `poe2/assets/{lua,data}` SSOT, environment variables, hard constraints, checklist for adding a command, verification, and 5-platform SEA CI/release. Read it before changing TypeScript code.
- [ts-contributor-guide.md](ts-contributor-guide.md) (Chinese): local setup, 8-package DAG, `poe2/assets/{lua,data}` SSOT, `pnpm` + `check_layout.py` gates, Python-free golden parity, and 5-platform SEA builds.
- [unverified-mechanics.md](unverified-mechanics.md): quarantine table for unverified, unmeasured, or upstream-unmodeled PoE2 mechanics that must never be promoted into `poe2/assets/data/mechanics_facts.json` or guardrails.

## Guides

How to use a feature end to end.

| Doc | What it covers |
|---|---|
| [guides/commands.md](guides/commands.md) | Every `pob2` subcommand with its flags |
| [guides/trade.md](guides/trade.md) | Read-only Trade2 (`pob2 trade`, and the trade flags of `tablet`, `item` and `craft`): the `securable` lock, the three realms, auth tiers and degradation |

## Patch notes archive

The version ground truth, archived in-repo so every mechanics claim can be traced to one line: [patch-notes/1.0.0/README.md](patch-notes/1.0.0/README.md) indexes the `gzip -9` copy of the official 1.0.0 English patch notes, the Chinese delta (校对件) and the machine-readable `assets/data/patch_notes_1_0_0_facts.json`; [patch-notes/1.0.0/SOURCE.md](patch-notes/1.0.0/SOURCE.md) records the provenance, the sha256 of both the archive and its decompressed content, and the copyright split (GGG's text is quoted, not relicensed). Raw patch-note lookups go straight to the gz — `node tools/patch-notes/check-pn.mjs` re-verifies it offline.

## Elsewhere in the repo

| File | Purpose |
|---|---|
| [../README.md](../README.md) / [../README_EN.md](../README_EN.md) | User docs: 5-platform SEA install, Scoop, GitCode mirror, `pob2 setup`, first commands |
| [../AGENTS.md](../AGENTS.md) | PoE2 working rules: layout, gates, `poe2/assets/{lua,data}` SSOT, TypeScript rules, mechanics red lines; `CLAUDE.md` imports it. Repo-wide rules are in [../../AGENTS.md](../../AGENTS.md) |
| [../ATTRIBUTION.md](../ATTRIBUTION.md) / [../CHANGELOG.md](../CHANGELOG.md) | `GPL-3.0-only` GPLv3 §7(b) attribution notices and release changelog |
| [../tools/golden-parity/CONTRACT.md](../tools/golden-parity/CONTRACT.md) | The normative CLI and JSON contract: env vars, envelope, error codes, daemon, tablets, regex, `#TG-TS1..6`, and regression contracts `#34-B1..6` |
| [../tools/golden-parity/WORKLOAD_SPEC.md](../tools/golden-parity/WORKLOAD_SPEC.md) | The S1..S4 workloads the parity suite runs |
| [../tools/arch-lint/README.md](../tools/arch-lint/README.md), [../tools/data-pipeline/README.md](../tools/data-pipeline/README.md), [../tools/golden-parity/README.md](../tools/golden-parity/README.md) | The workspace tools that have a README (`tools/sea-e2e` is described in [architecture.md](architecture.md)) |
| [../skill/SKILL.md](../skill/SKILL.md) | PoE2 agent skill (bundled in SEA and deployed by `pob2 setup`), with topic references in [../skill/references/](../skill/references/) |
| [../../CONTRIBUTING.md](../../CONTRIBUTING.md) | Where a new contributor starts |
| [../../SECURITY.md](../../SECURITY.md) | How to report a vulnerability |

## Adding a doc

- User guides go in `guides/`. Add a row to the table above.
- File names are lower-case kebab-case. Chinese docs end in `.zh-CN.md`.
