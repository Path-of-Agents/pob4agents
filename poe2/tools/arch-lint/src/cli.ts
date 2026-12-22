#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runArchLint } from "./runner.js";
import { formatViolation } from "./types.js";

interface CliArgs {
  readonly root: string;
  readonly json: boolean;
  readonly help: boolean;
}

function discoverDefaultRoot(): string {
  let cursor = process.cwd();
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(cursor, "pnpm-workspace.yaml"))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../..");
}

function parseArgs(argv: readonly string[]): CliArgs {
  let root = discoverDefaultRoot();
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--root") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing directory value after --root");
      }
      root = path.resolve(next);
      i += 1;
    } else if (arg?.startsWith("--root=")) {
      root = path.resolve(arg.slice("--root=".length));
    } else if (arg !== undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { root, json, help };
}

function printHelp(): void {
  console.log(
    [
      "Usage: arch-lint [--root <dir>] [--json] [--help]",
      "",
      "Enforces PoB4Agents TypeScript monorepo architectural invariants:",
      "  1. dag           L0->L2 workspace dependency allowlist (package.json + TS AST)",
      "  2. isomorphic    Zero Node builtins / koffi in packages/{schema,core,game-data,craft,solvers}",
      "  3. koffi-owner   Only packages/lua-bridge may depend on or import koffi",
      "  4. type-safety   Zero explicit any, @ts-ignore/@ts-expect-error, or unsafe 'as <T>'",
      "  5. code-budget   Source <=650L/24KB, tests <=1000L/38KB, functions <=200L",
      "  6. asset-ssot    No symlinks, .lua files, duplicate PoE2 static data bundles, or shipped code naming a fixture tool",
      "  7. no-local-paths Zero hardcoded Windows/POSIX personal machine paths",
      "  8. skill-budget  skill/SKILL.md <=6500B CRLF / <=6250B LF, <=160L, <=220cp, desc<=420, parseable frontmatter, top guardrails",
      "  9. env-injection packages/* (non-test code) use process.env only as an injectable env default",
      " 10. folder-cycles the top-level folders of each workspace's src/ import each other one way only",
      " 11. env-namespace assets/lua/**/*.lua name POB2_* environment variables only, never PoE1's POB_*",
      " 12. test-preload  every node --test script preloads the workspace root's test-home.mjs",
      " 13. release-keys  ../install-poe2.{sh,ps1} list the updater's RELEASE_PUBLIC_KEYS, same order",
    ].join("\n"),
  );
}

export function runCli(argv: readonly string[]): number {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`arch-lint argument error: ${msg}`);
    return 1;
  }

  if (args.help) {
    printHelp();
    return 0;
  }

  const report = runArchLint(args.root);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `ARCH-LINT OK: 0 violations across ${report.workspacesScanned} workspaces and ${report.filesScanned} files.`,
    );
  } else {
    for (const v of report.violations) {
      console.error(formatViolation(v));
    }
    console.error(
      `ARCH-LINT FAILED: ${report.violations.length} violation(s) across ${report.workspacesScanned} workspaces.`,
    );
  }

  return report.ok ? 0 : 1;
}

// Not a path comparison: the entry may be named through a symlink or without its extension.
if (import.meta.main) {
  process.exitCode = runCli(process.argv.slice(2));
}
