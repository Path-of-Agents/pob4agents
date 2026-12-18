// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { checkNoToolFixtureRefs, isShippedCodePath } from "../src/rules_fs.js";
import { runArchLint } from "../src/runner.js";

const PIPELINE_FIXTURES = "tools/data-pipeline/fixtures";
const PARITY_FIXTURES = "tools/golden-parity/fixtures";

function withTempWorkspace(
  files: Readonly<Record<string, string>>,
  fn: (rootDir: string) => void,
): void {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-fixture-refs-"));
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

function fixtureRefLines(relPosixPath: string, text: string): number[] {
  return checkNoToolFixtureRefs(relPosixPath, text).map((v) => v.line);
}

describe("arch-lint asset-ssot rule: no runtime reference to tool fixtures", () => {
  it("scopes shipped code to package and app sources, app scripts and the SEA asset list", () => {
    for (const shipped of [
      "packages/importers/src/trade/meta_store.ts",
      "apps/cli/src/assets/data_loader.ts",
      "apps/mcp/src/tools/types.ts",
      "apps/cli/scripts/build-sea.mjs",
      "apps/cli/scripts/build-posix-runtime.sh",
      "apps/cli/sea-assets.json",
    ]) {
      assert.equal(isShippedCodePath(shipped), true, shipped);
    }
    for (const notShipped of [
      "packages/importers/test/trade2.test.ts",
      "packages/importers/src/trade/meta_store.test.ts",
      "apps/cli/test/support/cli.ts",
      "apps/cli/package.json",
      "apps/mcp/README.md",
      "tools/golden-parity/src/oracle/targets.ts",
      "tools/data-pipeline/src/assets/trade2_meta_dirs.ts",
    ]) {
      assert.equal(isShippedCodePath(notShipped), false, notShipped);
    }
  });

  it("flags both fixture trees written as a path, with either separator", () => {
    const file = "packages/importers/src/trade/meta_store.ts";
    assert.deepEqual(
      fixtureRefLines(
        file,
        [
          "const a = 1;",
          `const meta = "${PIPELINE_FIXTURES}/trade2_meta";`,
          `const bricks = root + "/${PARITY_FIXTURES}/builds/waystone_bricks.json";`,
          `const win = "${PIPELINE_FIXTURES.replaceAll("/", "\\\\")}";`,
          `// see ${PARITY_FIXTURES} for the workloads`,
          "",
        ].join("\n"),
      ),
      [2, 3, 4, 5],
    );

    const [violation] = checkNoToolFixtureRefs(file, `const p = "${PARITY_FIXTURES}";\n`);
    assert.equal(violation?.rule, "asset-ssot");
    assert.match(violation?.message ?? "", /'golden-parity'/);
    assert.match(violation?.fix ?? "", /locatePoe2Assets\(\)/);
  });

  it("flags the path.join spelling, also when the arguments wrap over several lines", () => {
    const file = "apps/cli/src/assets/data_loader.ts";
    assert.deepEqual(
      fixtureRefLines(file, 'const dir = path.join(root, "tools", "golden-parity", "fixtures");\n'),
      [1],
    );
    assert.deepEqual(
      fixtureRefLines(
        file,
        [
          "const dir = path.join(",
          "  root,",
          "  'tools',",
          "  'data-pipeline',",
          "  'fixtures',",
          "  'trade2_meta',",
          ");",
          "",
        ].join("\n"),
      ),
      [4],
    );
    // A joined prefix followed by a separate segment is the same reference.
    assert.deepEqual(
      fixtureRefLines(file, 'const dir = path.join("tools/golden-parity", "fixtures");\n'),
      [1],
    );
  });

  it("flags the spellings a whole-path pattern would miss", () => {
    const file = "apps/cli/src/assets/data_loader.ts";
    const cases: ReadonlyArray<readonly [label: string, source: string, lines: number[]]> = [
      [
        "a comment between the segments",
        'const dir = path.join(root, "tools", /* the parity tool */ "golden-parity", "fixtures");\n',
        [1],
      ],
      [
        "a join in two steps",
        [
          'const tool = path.join(root, "tools", "data-pipeline");',
          'const dir = path.join(tool, "fixtures", "trade2_meta");',
          "",
        ].join("\n"),
        [1],
      ],
      [
        "string concatenation",
        'const dir = root + "/tools/" + "golden-parity" + "/" + "fixtures";\n',
        [1],
      ],
      [
        "a constant for the fixtures segment",
        [
          'const FIXTURES = "fixtures";',
          'const dir = path.join(root, "tools", "data-pipeline", FIXTURES);',
          "",
        ].join("\n"),
        [2],
      ],
      [
        "a template literal",
        "const dir = `$" + "{root}/tools/$" + "{'golden-parity'}/$" + "{sub}`;\n",
        [1],
      ],
      [
        "the tool name alone, as a constant or in a comment",
        ['const TOOL = "data-pipeline";', "// golden-parity keeps the sample pool", ""].join("\n"),
        [1, 2],
      ],
    ];
    for (const [label, source, lines] of cases) {
      assert.deepEqual(fixtureRefLines(file, source), lines, label);
    }
  });

  it("covers build scripts and the SEA asset list, and leaves tests, tools and other words alone", () => {
    const ref = `"${PIPELINE_FIXTURES}/trade2_meta"`;
    assert.deepEqual(
      fixtureRefLines("apps/cli/scripts/build-sea.mjs", `const src = ${ref};\n`),
      [1],
    );
    assert.deepEqual(
      fixtureRefLines("apps/cli/scripts/build-posix-runtime.sh", `cp -R ${PARITY_FIXTURES} out\n`),
      [1],
    );
    assert.deepEqual(
      fixtureRefLines("apps/cli/sea-assets.json", `{\n  "ssot": { "trade2_meta": ${ref} }\n}\n`),
      [2],
    );

    assert.deepEqual(fixtureRefLines("apps/cli/test/commands.test.ts", `const d = ${ref};\n`), []);
    assert.deepEqual(
      fixtureRefLines("tools/golden-parity/src/oracle/targets.ts", `const d = ${ref};\n`),
      [],
    );
    // Only the two names standing alone: a longer word, a longer hyphenated name (which a plain
    // word boundary would match in part), the plain-English phrase and the third tool, which
    // has no fixtures a runtime could read, are not matches.
    assert.deepEqual(
      fixtureRefLines(
        "packages/core/src/notes.ts",
        [
          "// The data pipeline generates this bundle; golden parity compares the output.",
          'const a = "metadata-pipeline";',
          'const b = "data-pipelines";',
          'const c = "golden-parity2";',
          'const d = "golden_parity";',
          'const e = "tools/arch-lint/src/cli.ts";',
          'const f = "my-data-pipeline";',
          'const g = "golden-parity-notes";',
          "",
        ].join("\n"),
      ),
      [],
    );
  });

  it("fails the whole gate for a shipped file and passes once the reference is gone", () => {
    const manifest = `${JSON.stringify({ name: "@pob4agents/core", version: "0.1.0" }, null, 2)}\n`;
    const offending = [
      'import path from "node:path";',
      "export const bricks = path.join(",
      '  "tools",',
      '  "golden-parity",',
      '  "fixtures",',
      '  "builds",',
      ");",
      "",
    ].join("\n");
    withTempWorkspace(
      {
        "packages/core/package.json": manifest,
        "packages/core/src/stale.ts": offending,
        "packages/core/test/stale.test.ts": offending,
        "apps/cli/scripts/stage.sh": `#!/bin/sh\ncp -R ${PIPELINE_FIXTURES}/trade2_meta out/\n`,
      },
      (rootDir) => {
        const hits = runArchLint(rootDir).violations.filter((v) =>
          v.message.includes("must not name the tool"),
        );
        assert.deepEqual(
          hits.map((v) => `${v.rule} ${v.file}:${v.line}`),
          ["asset-ssot apps/cli/scripts/stage.sh:2", "asset-ssot packages/core/src/stale.ts:4"],
        );
      },
    );
    withTempWorkspace(
      {
        "packages/core/package.json": manifest,
        "packages/core/src/fresh.ts": 'export const bricks = "waystone_bricks.json";\n',
        "packages/core/test/stale.test.ts": offending,
      },
      (rootDir) => {
        const hits = runArchLint(rootDir).violations.filter((v) =>
          v.message.includes("must not name the tool"),
        );
        assert.deepEqual(hits, []);
      },
    );
  });
});
