// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runCli } from "../src/cli.js";
import { verifyAssetsSsot } from "../src/rules_fs.js";
import { runArchLint } from "../src/runner.js";

function withTempWorkspace(
  files: Readonly<Record<string, string>>,
  fn: (rootDir: string) => void,
): void {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(rootDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf8");
    }
    fn(rootDir);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

function makeManifest(
  name: string,
  deps: Readonly<Record<string, string>> = {},
  devDeps: Readonly<Record<string, string>> = {},
): string {
  return `${JSON.stringify({ name, version: "0.1.0", dependencies: deps, devDependencies: devDeps }, null, 2)}\n`;
}

const MINIMAL_VALID_SKILL_MD = [
  "---",
  "name: pob-poe2",
  "description: PoE2 headless PoB2 skill for testing.",
  "---",
  "",
  "# PoE2 Skill",
  "> 1. Inline export ban: >4,096 chars forbidden, use --clipboard or @file.",
  "> 2. Set POB2_RUNTIME_DIR=<workspace>/.pob2-runtime on permission errors.",
  "",
].join("\n");

describe("arch-lint rules", () => {
  it("passes on a clean compliant monorepo fixture", () => {
    withTempWorkspace(
      {
        "packages/schema/package.json": makeManifest("@pob4agents/schema", { zod: "4.0.0" }),
        "packages/schema/src/index.ts":
          'export const GAME = "poe2" as const;\nexport interface Envelope { readonly ok: boolean; }\n',
        "packages/schema/test/schema.test.ts":
          'import assert from "node:assert/strict";\nimport { describe, it } from "node:test";\nimport { GAME } from "@pob4agents/schema";\ndescribe("s", () => { it("ok", () => { assert.equal(GAME, "poe2"); }); });\n',
        "packages/core/package.json": makeManifest("@pob4agents/core", {
          "@pob4agents/schema": "workspace:*",
        }),
        "packages/core/src/index.ts":
          'import { GAME } from "@pob4agents/schema";\nexport const label: string = GAME;\n',
        "packages/lua-bridge/package.json": makeManifest("@pob4agents/lua-bridge", {
          "@pob4agents/schema": "workspace:*",
          "@pob4agents/core": "workspace:*",
          koffi: "2.15.0",
        }),
        "packages/lua-bridge/src/index.ts":
          'import koffi from "koffi";\nexport const loaded = Boolean(koffi);\n',
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli", {
          "@pob4agents/core": "workspace:*",
          "@pob4agents/lua-bridge": "workspace:*",
        }),
        "apps/cli/src/index.ts":
          'import { label } from "@pob4agents/core";\nexport const cliTitle = label;\n',
        "tools/data-pipeline/package.json": makeManifest("@pob4agents/data-pipeline"),
        "tools/data-pipeline/fixtures/trade2_meta/intl_leagues.json": '{"result":[]}\n',
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        assert.equal(report.ok, true, JSON.stringify(report.violations, null, 2));
        assert.equal(report.violations.length, 0);
        assert.equal(runCli(["--root", rootDir]), 0);
      },
    );
  });

  it("Rule 1 (dag): rejects disallowed package.json deps, TS imports, app->tools, and relative escapes", () => {
    withTempWorkspace(
      {
        "packages/schema/package.json": makeManifest("@pob4agents/schema", {
          "@pob4agents/core": "workspace:*",
        }),
        "packages/schema/src/index.ts":
          'import { x } from "@pob4agents/core";\nexport const y = x;\n',
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/index.ts":
          'import { a } from "../../craft/src/index.js";\nexport const x = a;\n',
        "packages/craft/package.json": makeManifest("@pob4agents/craft"),
        "packages/craft/src/index.ts": "export const a = 1;\n",
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli", {
          "@pob4agents/arch-lint": "workspace:*",
        }),
        "apps/cli/src/index.ts": 'export { runArchLint } from "@pob4agents/arch-lint";\n',
        "tools/arch-lint/package.json": makeManifest("@pob4agents/arch-lint"),
        "tools/arch-lint/src/index.ts": "export const runArchLint = () => true;\n",
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        assert.equal(report.ok, false);
        const dagViolations = report.violations.filter((v) => v.rule === "dag");
        assert.ok(dagViolations.length >= 5, JSON.stringify(dagViolations, null, 2));
        assert.ok(
          dagViolations.some((v) => v.file === "packages/schema/package.json"),
          "expected manifest DAG violation for schema -> core",
        );
        assert.ok(
          dagViolations.some((v) => v.file === "packages/schema/src/index.ts"),
          "expected import DAG violation for schema -> core",
        );
        assert.ok(
          dagViolations.some((v) => v.file === "packages/core/src/index.ts"),
          "expected relative escape DAG violation",
        );
        assert.ok(
          dagViolations.some((v) => v.file === "apps/cli/package.json"),
          "expected app -> tools manifest violation",
        );
        assert.ok(
          dagViolations.some((v) => v.file === "apps/cli/src/index.ts"),
          "expected app -> tools re-export violation",
        );
        assert.equal(runCli(["--root", rootDir]), 1);
      },
    );
  });

  it("Rule 2 (isomorphic): rejects node:* and bare Node builtins in schema/core/craft/solvers", () => {
    withTempWorkspace(
      {
        "packages/schema/package.json": makeManifest("@pob4agents/schema"),
        "packages/schema/src/bad_node.ts":
          'import fs from "node:fs";\nexport const exists = Boolean(fs);\n',
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/bad_bare.ts": 'import path from "path";\nexport const sep = path.sep;\n',
        "packages/craft/package.json": makeManifest("@pob4agents/craft"),
        "packages/craft/test/bad_test.test.ts":
          'import os from "node:os";\nexport const home = os.tmpdir();\n',
        "packages/solvers/package.json": makeManifest("@pob4agents/solvers"),
        "packages/solvers/src/bad_dyn.ts":
          'export async function load() { return import("crypto"); }\n',
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const isoViolations = report.violations.filter((v) => v.rule === "isomorphic");
        assert.equal(isoViolations.length, 4, JSON.stringify(isoViolations, null, 2));
      },
    );
  });

  it("Rule 3 (koffi-owner): forbids koffi outside packages/lua-bridge and allows it inside lua-bridge", () => {
    withTempWorkspace(
      {
        "packages/lua-bridge/package.json": makeManifest("@pob4agents/lua-bridge", {
          koffi: "2.15.0",
        }),
        "packages/lua-bridge/src/ok.ts": 'import koffi from "koffi";\nexport const k = koffi;\n',
        "packages/analyzer/package.json": makeManifest("@pob4agents/analyzer", {
          koffi: "2.15.0",
        }),
        "packages/analyzer/src/bad.ts": 'import koffi from "koffi";\nexport const k = koffi;\n',
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli"),
        "apps/cli/src/bad.ts": 'export async function f() { return import("koffi"); }\n',
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const koffiViolations = report.violations.filter((v) => v.rule === "koffi-owner");
        assert.equal(koffiViolations.length, 3, JSON.stringify(koffiViolations, null, 2));
        assert.ok(koffiViolations.every((v) => !v.file.startsWith("packages/lua-bridge/")));
      },
    );
  });

  it("Rule 4 (type-safety): rejects explicit any, suppression comments, and unsafe casts while allowing as const", () => {
    const directiveIgnore = ["//", " @", "ts-ignore"].join("");
    const directiveExpect = ["/*", " @", "ts-expect-error */"].join("");
    const badSource = [
      directiveIgnore,
      `export const badAny: ${"any"} = 1;`,
      directiveExpect,
      `export const badAs = (1 ${"as"} unknown);`,
      `export const badAngle = <number>1;`,
      'export const goodConst = ["a", "b"] as const;',
      "",
    ].join("\n");

    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/types.ts": badSource,
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const tsViolations = report.violations.filter((v) => v.rule === "type-safety");
        assert.equal(tsViolations.length, 5, JSON.stringify(tsViolations, null, 2));
      },
    );
  });

  it("Rule 4 (type-safety): finds suppression comments after regex and template literals", () => {
    const directive = ["//", " @", "ts-ignore"].join("");
    const source = [
      "export const re = /a\\/b{2}/g;",
      ["export const t = `x$", "{re.source}y`;"].join(""),
      "export const d = 4 / 2 / 1;",
      directive,
      "export const z: number = 1;",
      "",
    ].join("\n");

    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/late.ts": source,
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const hits = report.violations.filter((v) => v.rule === "type-safety");
        assert.deepEqual(
          hits.map((v) => v.line),
          [4],
          JSON.stringify(hits, null, 2),
        );
      },
    );
  });

  it("Rule 2 (isomorphic): reads only references, not names a declaration binds", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/names.ts": [
          "export const f = function process(): number { return 1; };",
          "export const g = ({ a = process }: { a?: unknown }) => a;",
          "",
        ].join("\n"),
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const hits = report.violations.filter((v) => v.rule === "isomorphic");
        assert.deepEqual(
          hits.map((v) => v.line),
          [2],
          JSON.stringify(hits, null, 2),
        );
      },
    );
  });

  it("env-injection: library src takes process.env only as an env default", () => {
    withTempWorkspace(
      {
        "packages/updater/package.json": makeManifest("@pob4agents/updater"),
        "packages/updater/src/env.ts": [
          "export const a = (env = process.env): string | undefined => env.HOME;",
          "export const b = (o: { env?: NodeJS.ProcessEnv }) => (o.env ?? process.env).HOME;",
          "export const c = (): string | undefined => process.env.HOME;",
          "export const d = (o: { env?: NodeJS.ProcessEnv }) => o.env || process.env;",
          "export const e = () => ({ ...process.env });",
          "export const f = () => globalThis.process.env.HOME;",
          'export const g = () => process["env"];',
          "const { env } = process; export const h = env;",
          "",
        ].join("\n"),
        "packages/updater/test/env.test.ts": "export const t = process.env.HOME;\n",
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli"),
        "apps/cli/src/main.ts": "export const home = process.env.HOME;\n",
      },
      (rootDir) => {
        const hits = runArchLint(rootDir).violations.filter((v) => v.rule === "env-injection");
        assert.deepEqual(
          hits.map((v) => `${v.file}:${v.line}`),
          [
            "packages/updater/src/env.ts:3",
            "packages/updater/src/env.ts:4",
            "packages/updater/src/env.ts:5",
            "packages/updater/src/env.ts:6",
            "packages/updater/src/env.ts:7",
            "packages/updater/src/env.ts:8",
          ],
          JSON.stringify(hits, null, 2),
        );
      },
    );
  });

  it("folder-cycles: top-level src folders import each other one way only", () => {
    withTempWorkspace(
      {
        "packages/market/package.json": makeManifest("@pob4agents/market"),
        "packages/market/src/index.ts": 'export * from "./trade/a.js";\n',
        "packages/market/src/trade/a.ts": [
          'import { b } from "../tablet/b.js";',
          'import { n } from "../http/n.js";',
          'import { root } from "../index.js";',
          "export const a = b + n + String(root);",
          "",
        ].join("\n"),
        "packages/market/src/tablet/b.ts": [
          "// tablet reads one helper back from trade",
          'export { c as b } from "../trade/c.js";',
          "",
        ].join("\n"),
        "packages/market/src/trade/c.ts": "export const c = 1;\n",
        "packages/market/src/http/n.ts": "export const n = 2;\n",
        "packages/market/src/http/n.test.ts": 'import { a } from "../trade/a.js";\nexport { a };\n',
        "packages/market/src/http/m.ts": 'export * from "../prices";\n',
        "packages/market/src/prices/index.ts": 'export { n } from "../http/n.js";\n',
      },
      (rootDir) => {
        const hits = runArchLint(rootDir).violations.filter((v) => v.rule === "folder-cycles");
        assert.deepEqual(
          hits.map((v) => `${v.file}:${v.line}`),
          [
            "packages/market/src/http/m.ts:1",
            "packages/market/src/prices/index.ts:1",
            "packages/market/src/tablet/b.ts:2",
            "packages/market/src/trade/a.ts:1",
          ],
          JSON.stringify(hits, null, 2),
        );
        assert.match(hits[0]?.message ?? "", /http, prices/);
        assert.match(hits[2]?.message ?? "", /tablet, trade/);
      },
    );
  });

  it("Rule 2 (isomorphic): flags assignment targets but not declarations, private names or decorators", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/targets.ts": [
          "declare const o: { process: number };",
          "({ process } = o);",
          "[process] = [1];",
          "export const { process: p } = o;",
          "export class C { #process = 1; get b(): number { return this.#process; } }",
          "export const d = (target: unknown) => target;",
          "@d export class E { accessor x = 1; }",
          "export const { a = process } = o;",
          "[...process] = [];",
          "for (process of [1]) {}",
          "export type M = { [process in 'a']: 1 };",
          "export type T = [process: number];",
          "namespace A.B { export const c = 1; }",
          "export { A };",
          "",
        ].join("\n"),
        "packages/core/src/nocheck.ts": `// @ts-${"nocheck"}\nexport const n = 1;\n`,
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const iso = report.violations.filter((v) => v.rule === "isomorphic");
        assert.deepEqual(
          iso.map((v) => v.line),
          [2, 3, 8, 9, 10],
          JSON.stringify(iso, null, 2),
        );
        const typeSafety = report.violations.filter((v) => v.rule === "type-safety");
        assert.deepEqual(
          typeSafety.map((v) => `${v.file}:${v.line}`),
          ["packages/core/src/nocheck.ts:1"],
          JSON.stringify(typeSafety, null, 2),
        );
      },
    );
  });

  it("Rule 5 (code-budget): rejects oversized source files and functions >200 lines", () => {
    const longFnBody = Array.from({ length: 205 }, (_, i) => `  const v${i} = ${i};`).join("\n");
    const longFnFile = `export function hugeFn(): number {\n${longFnBody}\n  return 0;\n}\n`;
    const manyLinesFile = `${Array.from({ length: 655 }, (_, i) => `export const c${i} = ${i};`).join("\n")}\n`;

    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/long_fn.ts": longFnFile,
        "packages/core/src/many_lines.ts": manyLinesFile,
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const budgetViolations = report.violations.filter((v) => v.rule === "code-budget");
        assert.ok(
          budgetViolations.some((v) => v.file === "packages/core/src/long_fn.ts"),
          "expected function line-count violation",
        );
        assert.ok(
          budgetViolations.some((v) => v.file === "packages/core/src/many_lines.ts"),
          "expected file line-count violation",
        );
      },
    );
  });

  it("Rule 6 (asset-ssot): rejects .lua files, duplicate PoE2 static data bundles, and symlinks", () => {
    withTempWorkspace(
      {
        "packages/lua-bridge/package.json": makeManifest("@pob4agents/lua-bridge"),
        "packages/lua-bridge/src/bridge.lua": "return {}\n",
        "packages/craft/package.json": makeManifest("@pob4agents/craft"),
        "packages/craft/data/modsview_weights.json.gz": "fake-gzip",
        "packages/craft/data/custom.json": "{}\n",
        "tools/data-pipeline/package.json": makeManifest("@pob4agents/data-pipeline"),
        "tools/data-pipeline/fixtures/trade2_meta/intl_items.json": '{"result":[]}\n',
      },
      (rootDir) => {
        const targetDir = path.join(rootDir, "external_target");
        fs.mkdirSync(targetDir, { recursive: true });
        const linkPath = path.join(rootDir, "packages/lua-bridge/linked_dir");
        let createdLink = false;
        try {
          fs.symlinkSync(targetDir, linkPath, process.platform === "win32" ? "junction" : "dir");
          createdLink = true;
        } catch {
          createdLink = false;
        }

        const report = runArchLint(rootDir);
        const assetViolations = report.violations.filter((v) => v.rule === "asset-ssot");
        assert.ok(
          assetViolations.some((v) => v.file === "packages/lua-bridge/src/bridge.lua"),
          "expected .lua violation",
        );
        assert.ok(
          assetViolations.some((v) => v.file === "packages/craft/data/modsview_weights.json.gz"),
          "expected static data bundle violation",
        );
        assert.ok(
          assetViolations.some((v) => v.file === "packages/craft/data/custom.json"),
          "expected packages/**/data/*.json violation",
        );
        assert.ok(
          !assetViolations.some((v) => v.file.startsWith("tools/data-pipeline/fixtures/")),
          "tool fixtures must remain allowed",
        );
        if (createdLink) {
          assert.ok(
            assetViolations.some((v) => v.file === "packages/lua-bridge/linked_dir"),
            "expected symlink violation",
          );
        }
      },
    );
  });

  it("Rule 2 (isomorphic): bans clipboard/child_process/OS globals in src/ while allowing fixture harness imports in test/", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core", {
          clipboardy: "4.0.0",
        }),
        "packages/core/src/bad_globals.ts": [
          'import cp from "node:child_process";',
          'import clip from "clipboardy";',
          'import clipBare from "clipboard";',
          'import napiClip from "@napi-rs/clipboard";',
          "export const env = process.env;",
          "export const buf = Buffer.from('a');",
          "export const dir = __dirname;",
          "export const nav = navigator.clipboard;",
          "export const refs = [cp, clip, clipBare, napiClip];",
          "",
        ].join("\n"),
        "packages/craft/package.json": makeManifest("@pob4agents/craft"),
        "packages/craft/src/clipboard_parser.ts":
          "export const parseClipboardText = (raw: string) => raw.trim();\n",
        "packages/craft/src/clean.ts": [
          'import { parseClipboardText } from "./clipboard_parser.js";',
          "export const ok = (processName: string) => ({ process: parseClipboardText(processName) });",
          "",
        ].join("\n"),
        "packages/craft/test/fixtures_ok.test.ts": [
          'import assert from "node:assert/strict";',
          'import fs from "node:fs";',
          'import path from "node:path";',
          'import { describe, it } from "node:test";',
          'import { fileURLToPath } from "node:url";',
          'import zlib from "node:zlib";',
          'describe("ok", () => { it("loads", () => { assert.ok(fs && path && fileURLToPath && zlib); }); });',
          "",
        ].join("\n"),
        "packages/solvers/package.json": makeManifest("@pob4agents/solvers"),
        "packages/solvers/src/bad_fs_in_src.ts":
          'import fs from "node:fs";\nexport const x = Boolean(fs);\n',
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const isoViolations = report.violations.filter((v) => v.rule === "isomorphic");
        assert.ok(
          isoViolations.some((v) => v.file === "packages/core/package.json"),
          "expected clipboardy manifest violation",
        );
        assert.ok(
          isoViolations.some(
            (v) =>
              v.file === "packages/core/src/bad_globals.ts" && v.message.includes("child_process"),
          ),
          "expected child_process violation",
        );
        assert.ok(
          isoViolations.some(
            (v) =>
              v.file === "packages/core/src/bad_globals.ts" && v.message.includes("'clipboardy'"),
          ),
          "expected clipboardy import violation",
        );
        assert.ok(
          isoViolations.some(
            (v) =>
              v.file === "packages/core/src/bad_globals.ts" && v.message.includes("'clipboard'"),
          ),
          "expected bare clipboard package violation",
        );
        assert.ok(
          isoViolations.some(
            (v) =>
              v.file === "packages/core/src/bad_globals.ts" &&
              v.message.includes("'@napi-rs/clipboard'"),
          ),
          "expected scoped @napi-rs/clipboard import violation",
        );
        assert.ok(
          isoViolations.some(
            (v) => v.file === "packages/core/src/bad_globals.ts" && v.message.includes("process"),
          ),
          "expected process global violation",
        );
        assert.ok(
          isoViolations.some(
            (v) => v.file === "packages/core/src/bad_globals.ts" && v.message.includes("Buffer"),
          ),
          "expected Buffer global violation",
        );
        assert.ok(
          isoViolations.some(
            (v) => v.file === "packages/core/src/bad_globals.ts" && v.message.includes("__dirname"),
          ),
          "expected __dirname global violation",
        );
        assert.ok(
          isoViolations.some(
            (v) =>
              v.file === "packages/core/src/bad_globals.ts" &&
              v.message.includes("navigator.clipboard"),
          ),
          "expected navigator.clipboard violation",
        );
        assert.ok(
          isoViolations.some((v) => v.file === "packages/solvers/src/bad_fs_in_src.ts"),
          "node:fs must remain forbidden in isomorphic src/",
        );
        assert.equal(
          isoViolations.some((v) => v.file === "packages/craft/src/clean.ts"),
          false,
          "property names and parameters must not trigger false positives",
        );
        assert.equal(
          isoViolations.some((v) => v.file === "packages/craft/test/fixtures_ok.test.ts"),
          false,
          "node:fs/path/url/zlib must be allowed in isomorphic test/**",
        );
      },
    );
  });

  it("Rule 6 (asset-ssot): supports Phase 2 skill SEA bundling without Phase 1 false positives", () => {
    // Phase 1: build-sea.mjs does not bundle skills yet -> 0 violations
    withTempWorkspace(
      {
        "skill/SKILL.md": MINIMAL_VALID_SKILL_MD,
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli"),
        "apps/cli/scripts/build-sea.mjs": 'export const cfg = { main: "cli.cjs" };\n',
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        assert.equal(report.ok, true, JSON.stringify(report.violations, null, 2));
      },
    );

    // Phase 2: sea-assets.json enabled with omitted reference + duplicate SKILL.md inside apps/
    withTempWorkspace(
      {
        "skill/SKILL.md": MINIMAL_VALID_SKILL_MD,
        "skill/references/trade.md": "# Trade\n",
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli"),
        "apps/cli/sea-assets.json": JSON.stringify({
          skills: ["skill/SKILL.md", "skill/references/missing.md"],
        }),
        "apps/cli/skill/SKILL.md": "# Duplicate copy\n",
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const assetViolations = report.violations.filter((v) => v.rule === "asset-ssot");
        assert.ok(
          assetViolations.some((v) => v.file === "apps/cli/skill/SKILL.md"),
          "expected duplicate skill asset violation inside apps/",
        );
        assert.ok(
          assetViolations.some((v) => v.message.includes("missing.md")),
          "expected stale manifest entry violation",
        );
        assert.ok(
          assetViolations.some((v) => v.message.includes("references/trade.md")),
          "expected omitted SSOT skill reference violation",
        );
      },
    );
  });

  it("Rule 7 (no-local-paths): rejects Windows drive paths and POSIX home paths", () => {
    const fakeWinPath = ["C:", "Users", "alice", "repo"].join("/");
    const fakeDrivePath = ["F:", "poe", "build.xml"].join("/");
    const fakePosixPath = ["", "home", "alice", "repo", "file.ts"].join("/");

    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/paths.ts": [
          `export const p1 = "${fakeWinPath}";`,
          `export const p2 = "${fakeDrivePath}";`,
          `export const p3 = "${fakePosixPath}";`,
          'export const okUrl = "https://www.pathofexile.com/trade2/search";',
          "",
        ].join("\n"),
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const pathViolations = report.violations.filter((v) => v.rule === "no-local-paths");
        assert.equal(pathViolations.length, 3, JSON.stringify(pathViolations, null, 2));
        assert.deepEqual(
          pathViolations.map((v) => v.line),
          [1, 2, 3],
        );
      },
    );
  });

  it("Rule 8 (skill-budget): enforces SKILL.md CRLF/LF bytes, line count, single-line length, frontmatter description, and top guardrails", () => {
    // Compliant minimal SKILL.md with valid reference link passes
    withTempWorkspace(
      {
        "skill/SKILL.md": `${MINIMAL_VALID_SKILL_MD}\nSee \`references/guide.md\`.\n`,
        "skill/references/guide.md": "# Guide\n",
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        assert.equal(report.ok, true, JSON.stringify(report.violations, null, 2));
      },
    );

    // Oversized CRLF/LF bytes, >160 lines, >220 code points, >420 description, missing guardrails, missing ref
    const longDesc = "d".repeat(425);
    const longLine = "汉".repeat(225);
    const fillerLines = Array.from({ length: 165 }, (_, i) => `line ${i}: ${"x".repeat(32)}`);
    const badSkill = [
      "---",
      "name: pob-poe2",
      `description: ${longDesc}`,
      "---",
      "# Missing Guardrails",
      longLine,
      "See `references/missing.md`.",
      ...fillerLines,
      "",
    ].join("\n");

    withTempWorkspace(
      {
        "skill/SKILL.md": badSkill,
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const skillViolations = report.violations.filter((v) => v.rule === "skill-budget");
        assert.ok(
          skillViolations.some((v) => v.message.includes("CRLF byte size")),
          `expected CRLF byte budget violation: ${JSON.stringify(skillViolations)}`,
        );
        assert.ok(
          skillViolations.some((v) => v.message.includes("LF byte size")),
          "expected LF byte budget violation",
        );
        assert.ok(
          skillViolations.some((v) => v.message.includes("160")),
          "expected line-count violation",
        );
        assert.ok(
          skillViolations.some((v) => v.message.includes("code points")),
          "expected single-line code-point violation",
        );
        assert.ok(
          skillViolations.some((v) => v.message.includes("description length")),
          "expected frontmatter description budget violation",
        );
        assert.ok(
          skillViolations.some((v) => v.message.includes("POB2_RUNTIME_DIR")),
          "expected missing POB2_RUNTIME_DIR top guardrail violation",
        );
        assert.ok(
          skillViolations.some((v) => v.message.includes("inline long export-code")),
          "expected missing inline code paste ban violation",
        );
        assert.ok(
          skillViolations.some((v) => v.message.includes("references/missing.md")),
          "expected missing reference link violation",
        );
      },
    );

    // Missing frontmatter fails cleanly
    withTempWorkspace(
      {
        "skill/SKILL.md": "# No frontmatter\nPOB2_RUNTIME_DIR\n>4,096 chars banned\n",
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        assert.ok(
          report.violations.some(
            (v) => v.rule === "skill-budget" && v.message.includes("YAML frontmatter"),
          ),
        );
      },
    );
  });

  it("Rule 8 (skill-budget): validates SKILL.md YAML frontmatter scalar quoting and colons", () => {
    const skillWithFm = (fm: string): string =>
      `---\n${fm}\n---\n# PoE2\n> 1. >4,096 chars banned\n> 2. POB2_RUNTIME_DIR\n`;

    const invalidCases: readonly [string, string][] = [
      ["name: pob-poe2\ndescription: PoE2 (pob2): diagnose and audit.", "unquoted YAML scalar"],
      ["name: pob-poe2\ndescription: trailing colon:", "unquoted YAML scalar"],
      ["name: pob-poe2\ndescription: before comment:   # ok", "unquoted YAML scalar"],
      ['name: pob-poe2\ndescription: "unclosed double quote', "unbalanced"],
      ['name: pob-poe2\ndescription: "escaped trailing \\"', "unbalanced"],
      ["name: pob-poe2\ndescription: 'unclosed single quote", "unbalanced"],
      ["name: pob-poe2\ndescription: 'escaped trailing ''", "unbalanced"],
      ['name: pob-poe2\ndescription: "closed" stray', "unbalanced"],
    ];
    for (const [fm, expected] of invalidCases) {
      withTempWorkspace({ "skill/SKILL.md": skillWithFm(fm) }, (rootDir) => {
        const hits = runArchLint(rootDir).violations.filter((v) => v.rule === "skill-budget");
        assert.ok(
          hits.some((v) => v.message.includes(expected)),
          `expected '${expected}' for ${fm}: ${JSON.stringify(hits)}`,
        );
      });
    }

    const validCases: readonly string[] = [
      'name: pob-poe2\ndescription: "PoE2 (\\"pob2\\"): diagnose" # comment',
      "name: pob-poe2\ndescription: 'PoE2 ''pob2'': diagnose' # comment",
      "name: pob-poe2 # note: ok\ndescription: |\n  PoE2: indented block scalar\n# comment",
      "name: pob-poe2\ndescription: >\n  folded: line\ntags: [a, b]\nmeta: {k: v}\nref: *a\nempty:",
    ];
    for (const fm of validCases) {
      withTempWorkspace({ "skill/SKILL.md": skillWithFm(fm) }, (rootDir) => {
        const report = runArchLint(rootDir);
        assert.equal(report.ok, true, `${fm} -> ${JSON.stringify(report.violations, null, 2)}`);
      });
    }
  });

  it("Rule 6 (asset-ssot): enforces assets/{lua,data} SSOT and bans retired Python paths", () => {
    const retiredSeg = ["ora", "cle"].join("");
    const badPathA = ["poe2", retiredSeg].join("/");
    const badPathB = [retiredSeg, "src", "pob2_cli", "data"].join("/");

    withTempWorkspace(
      {
        "assets/lua/headless_runner.lua": "-- ok\n",
        "assets/data/mechanics_facts.json": "[]\n",
        "assets/data/modsview_weights.json.gz": "gz",
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/stale.ts": `export const a = "${badPathA}";\nexport const b = "${badPathB}";\n`,
        [`${retiredSeg}/README.md`]: "# retired\n",
      },
      (rootDir) => {
        const report = runArchLint(rootDir);
        const assetViolations = report.violations.filter((v) => v.rule === "asset-ssot");
        assert.ok(
          assetViolations.some((v) => v.file === retiredSeg),
          "expected retired directory violation",
        );
        assert.ok(
          assetViolations.some((v) => v.file === "packages/core/src/stale.ts" && v.line === 1),
          "expected retired poe2 path string violation",
        );
        assert.ok(
          assetViolations.some((v) => v.file === "packages/core/src/stale.ts" && v.line === 2),
          "expected retired src/pob2_cli path string violation",
        );
      },
    );
  });

  it("Rule 6 (asset-ssot): verifyAssetsSsot enforces live manifest.json bytes, sha256, and zero unindexed drift", () => {
    const luaBody = "-- headless_runner\n";
    const factsBody = '{"facts":[]}\n';
    const weightsBody = "fake-weights-gz";

    const entryFor = (file: string, content: string) => {
      const buf = Buffer.from(content, "utf8");
      return {
        file,
        bytes: buf.byteLength,
        sha256: createHash("sha256").update(buf).digest("hex"),
      };
    };

    const validManifest = JSON.stringify(
      {
        schemaVersion: 1,
        game: "poe2",
        license: "GPL-3.0-only",
        assetRoot: "assets",
        counts: { lua: 1, data: 2, total: 3 },
        files: [
          entryFor("lua/headless_runner.lua", luaBody),
          entryFor("data/mechanics_facts.json", factsBody),
          entryFor("data/modsview_weights.json.gz", weightsBody),
        ],
      },
      null,
      2,
    );

    // 1. Clean matching assets + manifest passes with 0 violations
    withTempWorkspace(
      {
        "assets/lua/headless_runner.lua": luaBody,
        "assets/data/mechanics_facts.json": factsBody,
        "assets/data/modsview_weights.json.gz": weightsBody,
        "assets/manifest.json": validManifest,
      },
      (rootDir) => {
        const violations = verifyAssetsSsot(rootDir);
        assert.equal(violations.length, 0, JSON.stringify(violations, null, 2));
      },
    );

    // 2. Tampered file content (byte size + sha256 mismatch) fails verifyAssetsSsot
    withTempWorkspace(
      {
        "assets/lua/headless_runner.lua": `${luaBody}-- tampered\n`,
        "assets/data/mechanics_facts.json": factsBody,
        "assets/data/modsview_weights.json.gz": weightsBody,
        "assets/manifest.json": validManifest,
      },
      (rootDir) => {
        const violations = verifyAssetsSsot(rootDir);
        assert.ok(
          violations.some(
            (v) =>
              v.file === "assets/lua/headless_runner.lua" &&
              v.message.includes("Byte size mismatch"),
          ),
          `expected byte size mismatch: ${JSON.stringify(violations)}`,
        );
        assert.ok(
          violations.some(
            (v) =>
              v.file === "assets/lua/headless_runner.lua" && v.message.includes("SHA-256 mismatch"),
          ),
          `expected sha256 mismatch: ${JSON.stringify(violations)}`,
        );
      },
    );

    // 3. Same-length sha256 tamper fails verifyAssetsSsot
    withTempWorkspace(
      {
        "assets/lua/headless_runner.lua": luaBody,
        "assets/data/mechanics_facts.json": '{"facts":{} }\n'.slice(0, factsBody.length),
        "assets/data/modsview_weights.json.gz": weightsBody,
        "assets/manifest.json": validManifest,
      },
      (rootDir) => {
        const violations = verifyAssetsSsot(rootDir);
        assert.ok(
          violations.some(
            (v) =>
              v.file === "assets/data/mechanics_facts.json" &&
              v.message.includes("SHA-256 mismatch"),
          ),
          `expected same-length sha256 mismatch: ${JSON.stringify(violations)}`,
        );
      },
    );

    // 4. Unindexed stray file under assets/data/ fails verifyAssetsSsot
    withTempWorkspace(
      {
        "assets/lua/headless_runner.lua": luaBody,
        "assets/data/mechanics_facts.json": factsBody,
        "assets/data/modsview_weights.json.gz": weightsBody,
        "assets/data/unindexed_extra.json": "{}\n",
        "assets/manifest.json": validManifest,
      },
      (rootDir) => {
        const violations = verifyAssetsSsot(rootDir);
        assert.ok(
          violations.some(
            (v) =>
              v.file === "assets/data/unindexed_extra.json" &&
              v.message.includes("Unindexed PoE2 SSOT asset"),
          ),
          `expected unindexed file violation: ${JSON.stringify(violations)}`,
        );
      },
    );
  });
});
