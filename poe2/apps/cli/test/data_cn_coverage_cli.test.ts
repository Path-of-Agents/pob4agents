// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("CLI pob2 data cn-coverage", () => {
  it("reports the CN lexicon coverage against the official CN snapshot", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-cn-coverage-"));
    try {
      const { code, stdout, stderr } = await captureCli(["data", "cn-coverage", "--json"], {
        env: { POB2_RUNTIME_DIR: tmpDir },
      });
      assert.equal(code, 0, stderr);
      const obj = parseJsonObj(stdout);
      assert.equal(obj.ok, true);
      assert.equal(obj.game, "poe2");
      assert.ok(Array.isArray(obj.dimensions) && obj.dimensions.length >= 2);
      for (const entry of obj.dimensions) {
        assert.ok(isRecord(entry), "every dimension must be an object");
        assert.equal(typeof entry.label, "string");
        assert.equal(typeof entry.official, "number");
        assert.equal(typeof entry.covered, "number");
        assert.equal(typeof entry.measurable, "boolean");
        if (entry.measurable === true) {
          assert.equal(typeof entry.ratio, "number");
        } else {
          assert.equal(entry.ratio, null, "an unmeasurable dimension must not report a ratio");
        }
      }
      assert.equal(typeof obj.weakestRatio, "number");
      assert.ok(isRecord(obj.weakest), "the report names the weakest dimension");
      assert.equal(obj.weakest.id, "item-names");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders the coverage as a Markdown table", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-cn-coverage-md-"));
    try {
      const { code, stdout, stderr } = await captureCli(["data", "cn-coverage"], {
        env: { POB2_RUNTIME_DIR: tmpDir },
      });
      assert.equal(code, 0, stderr);
      assert.ok(stdout.includes("CN lexicon coverage"), stdout.slice(0, 200));
      assert.ok(stdout.includes("| dimension |"), stdout.slice(0, 300));
      // The weakest dimension is named, not just numbered.
      assert.ok(stdout.includes("Weakest dimension: official CN item names"), stdout.slice(0, 600));
      assert.ok(stdout.includes("(item-names)"), stdout.slice(0, 600));
      // Every measured dimension prints a percentage, never a bare N/A.
      assert.ok(!stdout.includes("| N/A |"), stdout.slice(0, 600));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
