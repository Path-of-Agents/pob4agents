// SPDX-License-Identifier: GPL-3.0-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BINARY_ENV, goldenDir, MissingBinaryError, resolveBinary, UPDATE_ENV } from "./binary.js";
import { expectedGoldenNames } from "./cases.js";
import { pruneGoldens } from "./golden.js";

const USAGE = `Usage: node dist/src/main.js [--update] [node --test options]

Runs the black-box suite against the built pob2 SEA binary.

  --update   rewrite the goldens from what the binary prints and delete the ones no case
             reads, then review the diff (refused when CI is set)

The binary is ${BINARY_ENV} or apps/cli/dist/sea/pob2[.exe]; the run fails when it is
missing. Other options go to node --test, for example --test-name-pattern=help.
`;

function isTruthy(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

function main(argv: readonly string[]): number {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  const update = argv.includes("--update") || isTruthy(process.env[UPDATE_ENV]);
  const passThrough = argv.filter((arg) => arg !== "--update");
  if (update && isTruthy(process.env.CI)) {
    process.stderr.write("sea-e2e: refusing to rewrite goldens in CI.\n");
    return 2;
  }

  let binaryPath: string;
  try {
    binaryPath = resolveBinary().path;
  } catch (err) {
    if (err instanceof MissingBinaryError) {
      process.stderr.write(`sea-e2e: ${err.message}\n`);
      return 1;
    }
    throw err;
  }

  const e2eDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "e2e");
  const files = fs
    .readdirSync(e2eDir)
    .filter((name) => name.endsWith(".test.js"))
    .sort()
    .map((name) => path.join(e2eDir, name));
  if (files.length === 0) {
    process.stderr.write(`sea-e2e: no compiled tests in ${e2eDir}; run tsc -b first.\n`);
    return 1;
  }

  process.stdout.write(`sea-e2e: ${update ? "updating goldens from" : "testing"} ${binaryPath}\n`);
  const env: NodeJS.ProcessEnv = { ...process.env, [BINARY_ENV]: binaryPath };
  if (update) {
    env[UPDATE_ENV] = "1";
  } else {
    delete env[UPDATE_ENV];
  }
  const run = spawnSync(process.execPath, ["--test", ...passThrough, ...files], {
    stdio: "inherit",
    env,
    windowsHide: true,
  });
  if (run.error !== undefined) {
    process.stderr.write(`sea-e2e: could not start node --test: ${run.error.message}\n`);
    return 1;
  }
  if (update && run.status === 0) {
    const removed = pruneGoldens(goldenDir(), expectedGoldenNames());
    if (removed.length > 0) {
      process.stdout.write(`sea-e2e: deleted goldens no case reads: ${removed.join(", ")}\n`);
    }
  }
  return run.status ?? 1;
}

process.exitCode = main(process.argv.slice(2));
