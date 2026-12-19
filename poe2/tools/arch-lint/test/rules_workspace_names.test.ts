// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { extractInternalPackageName } from "../src/rules_manifest.js";
import { runArchLint } from "../src/runner.js";

function withTempWorkspace(
  files: Readonly<Record<string, string>>,
  fn: (rootDir: string) => void,
): void {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-names-"));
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

function makeManifest(name: string, deps: Readonly<Record<string, string>> = {}): string {
  return `${JSON.stringify({ name, version: "0.1.0", dependencies: deps }, null, 2)}\n`;
}

function dagMessages(rootDir: string, file: string): string[] {
  return runArchLint(rootDir)
    .violations.filter((v) => v.rule === "dag" && v.file === file)
    .map((v) => v.message);
}

describe("arch-lint dag rule: a workspace package is known by its own name", () => {
  it("reads a bare or deep specifier as the workspace package it names", () => {
    const names = new Set(["plain-lib", "@other/lib"]);
    assert.equal(extractInternalPackageName("plain-lib", names), "plain-lib");
    assert.equal(extractInternalPackageName("plain-lib/deep/file.js", names), "plain-lib");
    assert.equal(extractInternalPackageName("@other/lib/deep", names), "@other/lib");
    assert.equal(extractInternalPackageName("@pob4agents/core/pure", names), "@pob4agents/core");
    for (const outside of ["zod", "@other/elsewhere", "plain-lib-two", "./plain-lib", "node:fs"]) {
      assert.equal(extractInternalPackageName(outside, names), null, outside);
    }
  });

  it("checks an unscoped or foreign-scoped workspace package against the DAG", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": makeManifest("@pob4agents/core", {
          "unscoped-tool": "workspace:*",
          zod: "4.0.0",
        }),
        "packages/core/src/index.ts":
          'import { t } from "unscoped-tool";\nimport { z } from "zod";\nexport const x = [t, z];\n',
        "packages/plain-lib/package.json": makeManifest("plain-lib"),
        "packages/plain-lib/src/index.ts": "export const p = 1;\n",
        "packages/other-lib/package.json": makeManifest("@other/lib"),
        "packages/other-lib/src/index.ts": "export const o = 1;\n",
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli", {
          "@pob4agents/core": "workspace:*",
          "plain-lib": "workspace:*",
        }),
        "apps/cli/src/index.ts":
          'import { p } from "plain-lib/src/index.js";\nimport { o } from "@other/lib";\nexport const y = [p, o];\n',
        "tools/unscoped-tool/package.json": makeManifest("unscoped-tool"),
        "tools/unscoped-tool/src/index.ts": "export const t = 1;\n",
      },
      (rootDir) => {
        assert.deepEqual(dagMessages(rootDir, "packages/core/package.json"), [
          "Disallowed DAG edge '@pob4agents/core' -> 'unscoped-tool'. Allowed: [@pob4agents/schema]. (declared in dependencies)",
        ]);
        assert.deepEqual(dagMessages(rootDir, "packages/core/src/index.ts"), [
          "Disallowed DAG edge '@pob4agents/core' -> 'unscoped-tool'. Allowed: [@pob4agents/schema]. (imported as 'unscoped-tool')",
        ]);
        assert.deepEqual(dagMessages(rootDir, "apps/cli/package.json"), [
          "App '@pob4agents/pob2-cli' may only depend on packages/* (@pob4agents/*), not 'plain-lib'. (declared in dependencies)",
        ]);
        assert.deepEqual(dagMessages(rootDir, "apps/cli/src/index.ts"), [
          "App '@pob4agents/pob2-cli' may only depend on packages/* (@pob4agents/*), not 'plain-lib'. (imported as 'plain-lib/src/index.js')",
          "App '@pob4agents/pob2-cli' may only depend on packages/* (@pob4agents/*), not '@other/lib'. (imported as '@other/lib')",
        ]);
      },
    );
  });
});

describe("arch-lint dag rule: a dependency alias is followed to its workspace", () => {
  it("checks workspace:<name>@, link:, file: and workspace:<path> aliases and their imports", () => {
    withTempWorkspace(
      {
        "packages/schema/package.json": makeManifest("@pob4agents/schema"),
        "packages/schema/src/index.ts": "export const s = 1;\n",
        "packages/craft/package.json": makeManifest("@pob4agents/craft"),
        "packages/craft/src/index.ts": "export const c = 1;\n",
        "packages/core/package.json": makeManifest("@pob4agents/core", {
          "via-path": "workspace:../schema",
          "via-file": "file:../craft",
        }),
        "packages/core/src/index.ts":
          'import { s } from "via-path";\nimport { c } from "via-file";\nexport const x = [s, c];\n',
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli", {
          devtool: "workspace:@pob4agents/sea-e2e@*",
          helper: "link:../../tools/sea-e2e",
        }),
        "apps/cli/src/index.ts":
          'import { d } from "devtool";\nimport { h } from "helper/dist/index.js";\nexport const y = [d, h];\n',
        "tools/sea-e2e/package.json": makeManifest("@pob4agents/sea-e2e"),
        "tools/sea-e2e/src/index.ts": "export const d = 1;\nexport const h = 2;\n",
      },
      (rootDir) => {
        const craftEdge =
          "Disallowed DAG edge '@pob4agents/core' -> '@pob4agents/craft'. Allowed: [@pob4agents/schema].";
        assert.deepEqual(dagMessages(rootDir, "packages/core/package.json"), [
          `${craftEdge} (declared in dependencies)`,
        ]);
        assert.deepEqual(dagMessages(rootDir, "packages/core/src/index.ts"), [
          `${craftEdge} (imported as 'via-file')`,
        ]);
        const toTool =
          "App '@pob4agents/pob2-cli' must not depend on tools workspace '@pob4agents/sea-e2e'.";
        assert.deepEqual(dagMessages(rootDir, "apps/cli/package.json"), [
          `${toTool} (declared in dependencies)`,
          `${toTool} (declared in dependencies)`,
        ]);
        assert.deepEqual(dagMessages(rootDir, "apps/cli/src/index.ts"), [
          `${toTool} (imported as 'devtool')`,
          `${toTool} (imported as 'helper/dist/index.js')`,
        ]);
      },
    );
  });

  it("follows a link: or file: path inside another workspace, and only inside it", () => {
    withTempWorkspace(
      {
        "packages/craft/package.json": makeManifest("@pob4agents/craft"),
        "packages/craft/src/index.ts": "export const c = 1;\n",
        "packages/core/package.json": makeManifest("@pob4agents/core", {
          sibling: "link:../craft-extra",
          vendored: "file:./vendor/thing",
        }),
        "packages/core/src/index.ts": 'import { v } from "vendored";\nexport const x = v;\n',
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli", {
          built: "link:../../tools/sea-e2e/dist",
          packed: "file:../../tools/sea-e2e/sea-e2e-0.1.0.tgz",
        }),
        "apps/cli/src/index.ts":
          'import { b } from "built";\nimport { p } from "packed";\nexport const y = [b, p];\n',
        "tools/sea-e2e/package.json": makeManifest("@pob4agents/sea-e2e"),
        "tools/sea-e2e/src/index.ts": "export const b = 1;\nexport const p = 2;\n",
      },
      (rootDir) => {
        const toTool =
          "App '@pob4agents/pob2-cli' must not depend on tools workspace '@pob4agents/sea-e2e'.";
        assert.deepEqual(dagMessages(rootDir, "apps/cli/package.json"), [
          `${toTool} (declared in dependencies)`,
          `${toTool} (declared in dependencies)`,
        ]);
        assert.deepEqual(dagMessages(rootDir, "apps/cli/src/index.ts"), [
          `${toTool} (imported as 'built')`,
          `${toTool} (imported as 'packed')`,
        ]);
        // `craft-extra` only shares a prefix with the craft workspace, which core may not reach,
        // and a vendored path inside core itself is not a dependency on core.
        assert.deepEqual(dagMessages(rootDir, "packages/core/package.json"), []);
        assert.deepEqual(dagMessages(rootDir, "packages/core/src/index.ts"), []);
      },
    );
  });

  it("keeps an alias in one section when another section gives the same name a plain range", () => {
    const cli = {
      name: "@pob4agents/pob2-cli",
      version: "0.1.0",
      devDependencies: { helper: "workspace:../../tools/sea-e2e" },
      peerDependencies: { helper: "^0.1.0" },
    };
    withTempWorkspace(
      {
        "apps/cli/package.json": `${JSON.stringify(cli, null, 2)}\n`,
        "apps/cli/src/index.ts": 'import { h } from "helper";\nexport const y = h;\n',
        "tools/sea-e2e/package.json": makeManifest("@pob4agents/sea-e2e"),
        "tools/sea-e2e/src/index.ts": "export const h = 1;\n",
      },
      (rootDir) => {
        const toTool =
          "App '@pob4agents/pob2-cli' must not depend on tools workspace '@pob4agents/sea-e2e'.";
        assert.deepEqual(dagMessages(rootDir, "apps/cli/package.json"), [
          `${toTool} (declared in devDependencies)`,
        ]);
        assert.deepEqual(dagMessages(rootDir, "apps/cli/src/index.ts"), [
          `${toTool} (imported as 'helper')`,
        ]);
      },
    );
  });
});

describe("arch-lint dag rule: every packages/* workspace is registered", () => {
  it("rejects a package missing from PACKAGE_DAG_ALLOWLIST, even with no workspace dependency", () => {
    withTempWorkspace(
      {
        "packages/schema/package.json": makeManifest("@pob4agents/schema"),
        "packages/schema/src/index.ts": "export const s = 1;\n",
        "packages/stray/package.json": makeManifest("@pob4agents/stray", { zod: "4.0.0" }),
        "packages/stray/src/index.ts": "export const t = 1;\n",
        "packages/constructor/package.json": makeManifest("constructor"),
        "packages/constructor/src/index.ts": "export const c = 1;\n",
      },
      (rootDir) => {
        assert.deepEqual(dagMessages(rootDir, "packages/schema/package.json"), []);
        assert.deepEqual(dagMessages(rootDir, "packages/stray/package.json"), [
          "Package '@pob4agents/stray' is not registered in PACKAGE_DAG_ALLOWLIST.",
        ]);
        assert.deepEqual(dagMessages(rootDir, "packages/constructor/package.json"), [
          "Package 'constructor' is not registered in PACKAGE_DAG_ALLOWLIST.",
        ]);
      },
    );
  });
});
