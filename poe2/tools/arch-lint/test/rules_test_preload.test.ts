// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { discoverWorkspaces } from "../src/rules_manifest.js";
import { checkTestPreload } from "../src/rules_test_preload.js";

const PRELOAD = "--import ../../test-home.mjs";
const UNREADABLE = "cannot read";

/**
 * `<script> missing|unreadable` for every test-preload finding in one workspace package holding
 * `scripts`; `<ROOT_URL>` in a script becomes the temp workspace root's file URL.
 */
function findings(scripts: Readonly<Record<string, string>>, line?: (n: number) => void): string[] {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-preload-"));
  try {
    const rootUrl = pathToFileURL(rootDir).href;
    const resolved = Object.fromEntries(
      Object.entries(scripts).map(([name, s]) => [name, s.replaceAll("<ROOT_URL>", rootUrl)]),
    );
    const manifest = { name: "@pob4agents/core", version: "0.1.0", scripts: resolved };
    fs.mkdirSync(path.join(rootDir, "packages", "core"), { recursive: true });
    fs.writeFileSync(
      path.join(rootDir, "packages", "core", "package.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    const { workspaces } = discoverWorkspaces(rootDir);
    return checkTestPreload(rootDir, workspaces).map((v) => {
      assert.equal(v.rule, "test-preload");
      assert.equal(v.file, "packages/core/package.json");
      line?.(v.line);
      const kind = v.message.includes(UNREADABLE) ? "unreadable" : "missing";
      return `${v.message.split("'")[1]} ${kind}`;
    });
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

describe("arch-lint test-preload rule", () => {
  it("accepts every way of writing the preload, and commands that are not node --test", () => {
    const accepted = {
      plain: `node ${PRELOAD} --test dist/test/*.test.js`,
      equals: "node --import=../../test-home.mjs --test dist/test/*.test.js",
      quoted: 'node --import "../../test-home.mjs" --test dist/test/*.test.js',
      quotedEquals: 'node --import="../../test-home.mjs" --test dist/test/*.test.js',
      spacedProgram: `"/opt/my node/node" ${PRELOAD} --test x.test.js`,
      relativeUrl: "node --import file:../../test-home.mjs --test x.test.js",
      absoluteUrl: "node --import <ROOT_URL>/test-home.mjs --test x.test.js",
      chained: `tsc -b && node ${PRELOAD} --test x.test.js`,
      several: `node --import ./setup.mjs ${PRELOAD} --test x.test.js`,
      valueOption: `node --test-reporter spec ${PRELOAD} --test x.test.js`,
      afterTest: `node --test ${PRELOAD} x.test.js`,
      patternQuoted: `node ${PRELOAD} --test --test-name-pattern="live" x.test.js`,
      patternSpaced: `node ${PRELOAD} --test --test-name-pattern "live engine" x.test.js`,
      patternPipe: `node ${PRELOAD} --test --test-name-pattern="a|b" x.test.js`,
      envAndWrappers: `NODE_OPTIONS=--trace-warnings cross-env X=1 pnpm exec node ${PRELOAD} --test x`,
      nodeExe: `/opt/node/bin/node.exe ${PRELOAD} --test x.test.js`,
      tsx: `tsx ${PRELOAD} --test x.test.ts`,
      tsxCmd: `node_modules\\.bin\\tsx.CMD ${PRELOAD} --test x.test.ts`,
      tsxWatch: `pnpm exec tsx watch ${PRELOAD} --test x.test.ts`,
      tsxAppArgument: "tsx scripts/run.ts --test",
      appArgument: "node dist/src/cli.js --test",
      flagThenApp: "node --enable-source-maps dist/src/cli.js --test",
      python: "python3 scripts/check.py --test",
      shell: "./scripts/check.sh --test",
      otherSubstitution: "python3 scripts/check.py --test $(cat list.txt)",
      build: "tsc -b",
    };
    assert.deepEqual(findings(accepted), []);
  });

  it("rejects each node --test command without the preload, however it is wrapped", () => {
    const lines: number[] = [];
    const found = findings(
      {
        build: "tsc -b",
        bare: "node --test dist/test/*.test.js",
        nodeOptions: "NODE_OPTIONS=--trace-warnings node --test x.test.js",
        crossEnv: "cross-env X=1 node --test x.test.js",
        pnpmExec: "pnpm exec node --test x.test.js",
        npx: "npx node --test x.test.js",
        nodeExe: "node.exe --test x.test.js",
        background: "tsc -b & node --test x.test.js",
        subshell: "(cd x && node --test y.test.js)",
        secondCommand: `node ${PRELOAD} --test a.test.js && node --test b.test.js`,
        otherFile: "node --import ./test-home.mjs --test x.test.js",
        otherUrl: "node --import file:./test-home.mjs --test x.test.js",
        globalSetup: "node --test-global-setup ./setup.mjs --test dist/test/*.test.js",
        envFileIfExists: "node --env-file-if-exists ./.env --test x.test.js",
        watchPath: "node --watch-path ./src --test x.test.js",
        configFile: "node --config-file --test x.test.js",
        experimentalConfigFile: "node --experimental-config-file --test x.test.js",
        dashValue: "node --import --test x.test.js",
        tsx: "tsx --test x.test.ts",
        tsxPath: "./node_modules/.bin/tsx --test x.test.ts",
        tsxCmd: "node_modules\\.bin\\tsx.cmd --test x.test.ts",
        tsxWatch: "tsx watch --test x.test.ts",
        tsxOtherFile: "pnpm exec tsx --import ./test-home.mjs --test x.test.ts",
      },
      (n) => lines.push(n),
    );
    assert.deepEqual(found, [
      "bare missing",
      "nodeOptions missing",
      "crossEnv missing",
      "pnpmExec missing",
      "npx missing",
      "nodeExe missing",
      "background missing",
      "subshell missing",
      "secondCommand missing",
      "otherFile missing",
      "otherUrl missing",
      "globalSetup missing",
      "envFileIfExists missing",
      "watchPath missing",
      "configFile missing",
      "experimentalConfigFile missing",
      "dashValue missing",
      "tsx missing",
      "tsxPath missing",
      "tsxCmd missing",
      "tsxWatch missing",
      "tsxOtherFile missing",
    ]);
    assert.equal(lines[0], 6, "a finding points at its script's line");
  });

  it("fails a --test command it cannot read instead of passing it", () => {
    assert.deepEqual(
      findings({
        variable: "$NODE --test x.test.js",
        substitution: "node --import $(pwd)/test-home.mjs --test x.test.js",
        backticks: "node --import `pwd`/test-home.mjs --test x.test.js",
        unknownValueOption: "node --unknown-option ./value --test x.test.js",
        unterminatedQuote: 'node --import "../../test-home.mjs --test x.test.js',
        c8: "c8 node --test x.test.js",
        c8Options: "c8 --reporter=lcov node --test x.test.js",
        time: "time node --test x.test.js",
        envUnset: "env -u X node --test x.test.js",
        dotenv: "dotenv -- node --test x.test.js",
        npxYes: "npx --yes node --test x.test.js",
        pnpmFilter: "pnpm --filter x exec /usr/bin/node --test x.test.js",
        exec: "exec node.exe --test x.test.js",
        c8Tsx: "c8 tsx --test x.test.ts",
        tsxValueOption: "tsx --tsconfig ./tsconfig.test.json --test x.test.ts",
      }),
      [
        "variable unreadable",
        "substitution unreadable",
        "backticks unreadable",
        "unknownValueOption unreadable",
        "unterminatedQuote unreadable",
        "c8 unreadable",
        "c8Options unreadable",
        "time unreadable",
        "envUnset unreadable",
        "dotenv unreadable",
        "npxYes unreadable",
        "pnpmFilter unreadable",
        "exec unreadable",
        "c8Tsx unreadable",
        "tsxValueOption unreadable",
      ],
    );
  });
});
