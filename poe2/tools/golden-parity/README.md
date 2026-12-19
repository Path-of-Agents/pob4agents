# `@pob4agents/golden-parity`

Python-free golden contract & parity harness comparing committed **Golden Oracle Snapshots** (`fixtures/oracle_snapshots.json`, captured from the retired Phase 1 baseline) against the **TypeScript CLI (`apps/cli`)**.

## Contents

- `CONTRACT.md`: Normative CLI flags, JSON envelope, error codes, Gate 1 daemon, Gate 2 tablet, Gate 3 regex, `#TG-TS1 ~ #TG-TS10` tightening, and `#34-B1 ~ #34-B6` empirical pitfall contracts.
- `WORKLOAD_SPEC.md`: Deterministic S1 Craft MDP, S2 Sekhema Relic 2D Exact-Cover, S3B Heavy Daemon, and S4 Chaos/Drift validation specifications.
- `fixtures/oracle_snapshots.json`: Committed golden Oracle outputs enabling 100% standalone, Python-free parity verification.
- `fixtures/builds/`: Risky build summary. The 3-realm Waystone brick mod pool is runtime data (`poe2/assets/data/waystone_bricks.json`).
- `fixtures/tablets/`: EN/TW/CN Ctrl+C tablet fixtures and `manifest.json` expected assertions.
- `fixtures/workloads/`: `craft_cases.json`, `relic_pool_45.json`, and 23-case `chaos_payloads.json`.
- `src/oracle/targets.ts`, `src/oracle/snapshots.ts`: the recorded oracle snapshots (`fixtures/oracle_snapshots.json`) and their loader, TypeScript CLI (`apps/cli`) discovery, isolated `POB2_*` env builder, process runners, and the optional `--record-oracle` runner for an external oracle (`--oracle-dir` or `POB2_EXTERNAL_ORACLE_DIR`, such as `poe2/deprecated/oracle`).
- `src/comparator.ts`: Structural JSON diff comparator (`compareParityJson` / `compareJsonValues` / `compareCommandResults`) with numeric tolerances and Gate 2/3 contract validators.
- `src/gates/` (`runner`, `tablet`, `regex`, `workloads`, `stage3`): Live Candidate verification for Gate 1, Gate 2 (including loopback HTTP `401` CN L0 fallback zero-leak check), Gate 3 (`<=50`-rune regex), Workloads S1/S2/S4, `#TG-TS1~TS5`, and `#34-B1~B6`.
- `src/oracle/` (`parity`, `normalizers`): recorded oracle output vs TypeScript Candidate black-box diff runner routed through `compareParityJson`.
- `src/gt_fixtures_runner.ts`: Optional external `--gt-fixtures-dir <dir>` (or `POB2_GT_FIXTURES_DIR`) batch verifier across trilingual `clipboard/{en,cn,tw,negative}/**/*.txt` fixtures.
- `src/run_parity.ts`: CLI parity runner (`--suite fixtures|gates|oracle|gt|all`).

## Usage

From `poe2/`, `pnpm golden-parity` rebuilds the TypeScript CLI (`apps/cli`) and this tool (`tsc -b --force`, so build output that went missing is written again), then runs every suite (`--suite all`, the package's `parity` and `parity:all` scripts). The `parity:*` scripts and the commands below run against the existing build. The package's `test` script (part of `pnpm test`) runs only the offline checks and the `gt` suite on a synthetic fixture tree, none of the other live suites: CI runs those once, in its `parity` job (`pnpm golden-parity`). Before the live suites (`gates`, `oracle`, `gt` with a fixtures dir) the CLI's `--version` runs once; a build that cannot start is reported as one failed `candidate.preflight` check with the head of its stderr, and the live suites do not run.

```bash
# Offline fixture integrity verification (fast default)
node tools/golden-parity/dist/src/run_parity.js --suite fixtures

# Live Candidate Gate 1-3 + Workloads S1/S2/S4 + #34-B1~B6 verification
node tools/golden-parity/dist/src/run_parity.js --suite gates

# Python-free Golden Oracle snapshot vs TypeScript Candidate black-box parity diff
node tools/golden-parity/dist/src/run_parity.js --suite oracle

# Full suite + external trilingual GT fixtures directory
node tools/golden-parity/dist/src/run_parity.js --suite all --gt-fixtures-dir <path-to-gt-fixtures>

# Optional: re-record the golden oracle snapshots from the frozen Python oracle (absolute path)
node tools/golden-parity/dist/src/run_parity.js --suite all --record-oracle --oracle-dir "$PWD/deprecated/oracle"
```
