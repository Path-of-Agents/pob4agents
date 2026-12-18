// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runArchLint } from "../src/runner.js";

function withTempWorkspace(
  files: Readonly<Record<string, string>>,
  fn: (rootDir: string) => void,
): void {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-tools-"));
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

/** The dag messages reported for each file, so a test names the exact finding it expects. */
function dagMessagesByFile(rootDir: string): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  for (const violation of runArchLint(rootDir).violations) {
    if (violation.rule === "dag") {
      byFile.set(violation.file, [...(byFile.get(violation.file) ?? []), violation.message]);
    }
  }
  return byFile;
}

function assertOneFinding(
  byFile: ReadonlyMap<string, readonly string[]>,
  file: string,
  pattern: RegExp,
): void {
  const messages = byFile.get(file) ?? [];
  const all = JSON.stringify([...byFile.entries()], null, 2);
  assert.equal(messages.length, 1, `expected one dag finding for ${file}, got: ${all}`);
  assert.match(messages[0] ?? "", pattern, file);
}

const CORE_PACKAGE = {
  "packages/core/package.json": makeManifest("@pob4agents/core"),
  "packages/core/src/index.ts": 'export const label = "core";\n',
} as const;

const SEA_E2E_TOOL = {
  "tools/sea-e2e/package.json": makeManifest("@pob4agents/sea-e2e"),
  "tools/sea-e2e/src/index.ts": "export const runSuite = (): boolean => true;\n",
} as const;

describe("arch-lint dag rule: nothing under packages/ or apps/ depends on a tool", () => {
  it("rejects a tool listed in package.json or imported by name, in src and in tests", () => {
    withTempWorkspace(
      {
        ...SEA_E2E_TOOL,
        "packages/core/package.json": makeManifest(
          "@pob4agents/core",
          {},
          { "@pob4agents/sea-e2e": "workspace:*" },
        ),
        "packages/core/src/index.ts": 'export { runSuite } from "@pob4agents/sea-e2e";\n',
        "packages/core/test/core.test.ts":
          'import { runSuite } from "@pob4agents/sea-e2e";\nexport const used = runSuite;\n',
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli", {
          "@pob4agents/sea-e2e": "workspace:*",
        }),
        "apps/cli/src/index.ts":
          'export const load = (): Promise<unknown> => import("@pob4agents/sea-e2e/cases");\n',
        "apps/cli/test/cli.test.ts":
          'import { runSuite } from "@pob4agents/sea-e2e";\nexport const used = runSuite;\n',
      },
      (rootDir) => {
        const byFile = dagMessagesByFile(rootDir);
        const packageEdge = /Disallowed DAG edge '@pob4agents\/core' -> '@pob4agents\/sea-e2e'/;
        const appEdge = /must not depend on tools workspace '@pob4agents\/sea-e2e'/;
        assertOneFinding(byFile, "packages/core/package.json", packageEdge);
        assertOneFinding(byFile, "packages/core/src/index.ts", packageEdge);
        assertOneFinding(byFile, "packages/core/test/core.test.ts", packageEdge);
        assertOneFinding(byFile, "apps/cli/package.json", appEdge);
        assertOneFinding(byFile, "apps/cli/src/index.ts", appEdge);
        assertOneFinding(byFile, "apps/cli/test/cli.test.ts", appEdge);
      },
    );
  });

  it("rejects a relative import into a tool that is a workspace", () => {
    withTempWorkspace(
      {
        ...SEA_E2E_TOOL,
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/index.ts":
          'export { runSuite } from "../../../tools/sea-e2e/src/index.js";\n',
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli"),
        "apps/cli/test/cli.test.ts":
          'import { runSuite } from "../../../tools/sea-e2e/src/index.js";\nexport const used = runSuite;\n',
      },
      (rootDir) => {
        const byFile = dagMessagesByFile(rootDir);
        const crossing = /crosses workspace boundary into '@pob4agents\/sea-e2e'/;
        assertOneFinding(byFile, "packages/core/src/index.ts", crossing);
        assertOneFinding(byFile, "apps/cli/test/cli.test.ts", crossing);
      },
    );
  });

  it("rejects a relative import into a tools/ directory that is not a workspace", () => {
    withTempWorkspace(
      {
        "tools/shared/helper.ts": "export const helper = 1;\n",
        "tools/patch-notes/check-pn.mjs": "export const check = () => true;\n",
        "packages/core/package.json": makeManifest("@pob4agents/core"),
        "packages/core/src/index.ts": 'export { helper } from "../../../tools/shared/helper.js";\n',
        "packages/core/test/core.test.ts":
          'import { helper } from "../../../tools/shared/helper.js";\nexport const used = helper;\n',
        "apps/cli/package.json": makeManifest("@pob4agents/pob2-cli"),
        "apps/cli/src/index.ts":
          'export const load = (): Promise<unknown> => import("../../../tools/patch-notes/check-pn.mjs");\n',
        "apps/cli/test/cli.test.ts":
          'import { check } from "../../../tools/patch-notes/check-pn.mjs";\nexport const used = check;\n',
      },
      (rootDir) => {
        const byFile = dagMessagesByFile(rootDir);
        const intoTools = /reaches into 'tools\/'/;
        assertOneFinding(byFile, "packages/core/src/index.ts", intoTools);
        assertOneFinding(byFile, "packages/core/test/core.test.ts", intoTools);
        assertOneFinding(byFile, "apps/cli/src/index.ts", intoTools);
        assertOneFinding(byFile, "apps/cli/test/cli.test.ts", intoTools);
      },
    );
  });

  it("leaves an app's own src/tools folder and a fixture file a test reads by path alone", () => {
    withTempWorkspace(
      {
        "apps/mcp/package.json": makeManifest("@pob4agents/pob2-mcp"),
        "apps/mcp/src/index.ts": 'export { toolNames } from "./tools/types.js";\n',
        "apps/mcp/src/tools/types.ts": 'export const toolNames = ["guide"] as const;\n',
        "apps/mcp/test/tools.test.ts":
          'import { toolNames } from "../src/tools/types.js";\nexport const used = toolNames;\n',
        "packages/platform/package.json": makeManifest("@pob4agents/platform"),
        "packages/platform/src/index.ts": "export const ready = true;\n",
        "packages/platform/test/fixture.test.ts": [
          'import fs from "node:fs";',
          'import path from "node:path";',
          'const fixture = path.join(import.meta.dirname, "../../../tools/golden-parity/fixtures/sample.json");',
          'export const sample: unknown = JSON.parse(fs.readFileSync(fixture, "utf8"));',
          "",
        ].join("\n"),
        "tools/golden-parity/package.json": makeManifest("@pob4agents/golden-parity"),
        "tools/golden-parity/fixtures/sample.json": '{"ok":true}\n',
      },
      (rootDir) => {
        assert.deepEqual(runArchLint(rootDir).violations, []);
      },
    );
  });
});

describe("arch-lint dag rule: a tool depends only on what TOOL_DAG_ALLOWLIST gives it", () => {
  it("rejects a workspace dependency of a tool that is given none, in package.json and in imports", () => {
    for (const tool of ["arch-lint", "golden-parity", "sea-e2e"]) {
      withTempWorkspace(
        {
          ...CORE_PACKAGE,
          [`tools/${tool}/package.json`]: makeManifest(
            `@pob4agents/${tool}`,
            {},
            { "@pob4agents/core": "workspace:*" },
          ),
          [`tools/${tool}/src/index.ts`]: 'export { label } from "@pob4agents/core";\n',
          [`tools/${tool}/test/tool.test.ts`]:
            'import { label } from "@pob4agents/core/labels";\nexport const used = label;\n',
        },
        (rootDir) => {
          const byFile = dagMessagesByFile(rootDir);
          const edge = new RegExp(
            `Disallowed tool dependency '@pob4agents/${tool}' -> '@pob4agents/core'`,
          );
          assertOneFinding(byFile, `tools/${tool}/package.json`, edge);
          assertOneFinding(byFile, `tools/${tool}/src/index.ts`, edge);
          assertOneFinding(byFile, `tools/${tool}/test/tool.test.ts`, edge);
        },
      );
    }
  });

  it("lets data-pipeline depend on core and on no other workspace package", () => {
    withTempWorkspace(
      {
        "packages/schema/package.json": makeManifest("@pob4agents/schema"),
        "packages/schema/src/index.ts": 'export const GAME = "poe2" as const;\n',
        "packages/core/package.json": makeManifest("@pob4agents/core", {
          "@pob4agents/schema": "workspace:*",
        }),
        "packages/core/src/index.ts": 'export { GAME } from "@pob4agents/schema";\n',
        "tools/data-pipeline/package.json": makeManifest("@pob4agents/data-pipeline", {
          "@pob4agents/core": "workspace:*",
          "@pob4agents/schema": "workspace:*",
        }),
        "tools/data-pipeline/src/index.ts": 'export { GAME } from "@pob4agents/core";\n',
        "tools/data-pipeline/src/direct.ts": 'export { GAME } from "@pob4agents/schema";\n',
        "tools/data-pipeline/test/pipeline.test.ts":
          'import { GAME } from "@pob4agents/core";\nexport const used = GAME;\n',
      },
      (rootDir) => {
        const byFile = dagMessagesByFile(rootDir);
        const edge =
          /Disallowed tool dependency '@pob4agents\/data-pipeline' -> '@pob4agents\/schema'/;
        assertOneFinding(byFile, "tools/data-pipeline/package.json", edge);
        assertOneFinding(byFile, "tools/data-pipeline/src/direct.ts", edge);
        assert.deepEqual(
          [...byFile.keys()].sort(),
          ["tools/data-pipeline/package.json", "tools/data-pipeline/src/direct.ts"],
          "core stays allowed in the manifest, in src and in tests",
        );
      },
    );
  });

  it("rejects a tool that is not registered, with or without a workspace dependency", () => {
    withTempWorkspace(
      {
        ...CORE_PACKAGE,
        "tools/bare-tool/package.json": makeManifest("@pob4agents/bare-tool"),
        "tools/bare-tool/src/index.ts": "export const ok = true;\n",
        "tools/new-tool/package.json": makeManifest("@pob4agents/new-tool", {
          "@pob4agents/core": "workspace:*",
        }),
        "tools/new-tool/src/index.ts": 'export { label } from "@pob4agents/core";\n',
      },
      (rootDir) => {
        const byFile = dagMessagesByFile(rootDir);
        assertOneFinding(
          byFile,
          "tools/bare-tool/package.json",
          /Tool '@pob4agents\/bare-tool' is not registered in TOOL_DAG_ALLOWLIST/,
        );
        assert.deepEqual(byFile.get("tools/new-tool/package.json"), [
          "Tool '@pob4agents/new-tool' is not registered in TOOL_DAG_ALLOWLIST.",
          "Tool '@pob4agents/new-tool' is not registered in TOOL_DAG_ALLOWLIST, so it may not depend on '@pob4agents/core'. (declared in dependencies)",
        ]);
        assertOneFinding(
          byFile,
          "tools/new-tool/src/index.ts",
          /is not registered in TOOL_DAG_ALLOWLIST, so it may not depend on '@pob4agents\/core'/,
        );
      },
    );
  });

  it("lets a tool import itself by name from its own tests", () => {
    withTempWorkspace(
      {
        ...SEA_E2E_TOOL,
        "tools/sea-e2e/test/suite.test.ts":
          'import { runSuite } from "@pob4agents/sea-e2e";\nexport const used = runSuite;\n',
      },
      (rootDir) => {
        assert.deepEqual(runArchLint(rootDir).violations, []);
      },
    );
  });
});
