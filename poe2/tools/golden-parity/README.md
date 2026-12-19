# `@pob4agents/golden-parity`

Python-free golden contract & parity harness: black-box checks of the **TypeScript CLI (`apps/cli`)** against the contract (`CONTRACT.md`) and the committed fixtures. The comparison with outputs recorded from the frozen Python oracle (`poe2/deprecated/oracle`) is retired; `tools/sea-e2e` and the package tests pin those answers.

## Contents

- `CONTRACT.md`: Normative CLI flags, JSON envelope, error codes, Gate 1 daemon, Gate 2 tablet, Gate 3 regex, `#TG-TS1 ~ #TG-TS10` tightening, and `#34-B1 ~ #34-B6` empirical pitfall contracts.
- `WORKLOAD_SPEC.md`: Deterministic S1 Craft MDP, S2 Sekhema Relic 2D Exact-Cover, S3B Heavy Daemon, and S4 Chaos/Drift validation specifications.
- `fixtures/builds/`: Risky build summary. The 3-realm Waystone brick mod pool is runtime data (`poe2/assets/data/waystone_bricks.json`).
- `fixtures/tablets/`: EN/TW/CN Ctrl+C tablet fixtures and `manifest.json` expected assertions.
- `fixtures/workloads/`: `craft_cases.json`, `relic_pool_45.json`, and 23-case `chaos_payloads.json`.
- `src/oracle/targets.ts`: TypeScript CLI (`apps/cli`) discovery, isolated `POB2_*` env builder, and process runners.
- `src/comparator.ts`: JSON envelope and key-set checks and the Gate 2/3 contract validators.
- `src/gates/` (`runner`, `tablet`, `regex`, `workloads`, `stage3`): Live Candidate verification for Gate 1, Gate 2 (including loopback HTTP `401` CN L0 fallback zero-leak check), Gate 3 (`<=50`-rune regex), Workloads S1/S2/S4, `#TG-TS1~TS5`, and `#34-B1~B6`.
- `src/gt_fixtures_runner.ts`: Optional external `--gt-fixtures-dir <dir>` (or `POB2_GT_FIXTURES_DIR`) batch verifier across trilingual `clipboard/{en,cn,tw,negative}/**/*.txt` fixtures.
- `src/run_parity.ts`: CLI parity runner (`--suite fixtures|gates|gt|all`).

## Usage

From `poe2/`, `pnpm golden-parity` rebuilds the TypeScript CLI (`apps/cli`) and this tool (`tsc -b --force`, so build output that went missing is written again), then runs every suite (`--suite all`, the package's `parity` and `parity:all` scripts). The `parity:*` scripts and the commands below run against the existing build. The package's `test` script (part of `pnpm test`) runs only the offline checks and the `gt` suite on a synthetic fixture tree, none of the other live suites: CI runs those once, in its `parity` job (`pnpm golden-parity`). Before the live suites (`gates`, and `gt` with a fixtures dir) the CLI's `--version` runs once; a build that cannot start is reported as one failed `candidate.preflight` check with the head of its stderr, and the live suites do not run.

```bash
# Offline fixture integrity verification (fast default)
node tools/golden-parity/dist/src/run_parity.js --suite fixtures

# Live Candidate Gate 1-3 + Workloads S1/S2/S4 + #34-B1~B6 verification
node tools/golden-parity/dist/src/run_parity.js --suite gates

# Full suite + external trilingual GT fixtures directory
node tools/golden-parity/dist/src/run_parity.js --suite all --gt-fixtures-dir <path-to-gt-fixtures>
```
