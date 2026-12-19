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

describe("CLI data companion no-engine warning and data gem exact ranking", () => {
  it("prints real CLI flags (--engine-dir / --spectres-lua) and never camelCase option keys when engine is missing", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-comp-warn-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const jsonRes = await captureCli(["data", "companion", "Wolf", "--limit", "2", "--json"], {
        env,
      });
      assert.equal(jsonRes.code, 0, jsonRes.stderr || jsonRes.stdout);
      const parsed = parseJsonObj(jsonRes.stdout);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.kind, "companion");
      assert.equal(parsed.count, 0);
      assert.ok(Array.isArray(parsed.warnings) && parsed.warnings.length > 0);
      const warningsText = parsed.warnings
        .filter((w): w is string => typeof w === "string")
        .join("\n");
      assert.ok(
        warningsText.includes("--engine-dir"),
        `expected --engine-dir in JSON warning: ${warningsText}`,
      );
      assert.ok(
        warningsText.includes("--spectres-lua"),
        `expected --spectres-lua in JSON warning: ${warningsText}`,
      );
      assert.ok(
        warningsText.includes("POB2_ENGINE_DIR"),
        `expected POB2_ENGINE_DIR in JSON warning: ${warningsText}`,
      );
      assert.equal(warningsText.includes("engineDir"), false);
      assert.equal(warningsText.includes("spectresLuaPath"), false);

      const mdRes = await captureCli(["data", "companion", "Wolf", "--limit", "2"], { env });
      assert.equal(mdRes.code, 0, mdRes.stderr || mdRes.stdout);
      assert.ok(mdRes.stdout.includes("--engine-dir"));
      assert.ok(mdRes.stdout.includes("--spectres-lua"));
      assert.equal(mdRes.stdout.includes("engineDir"), false);
      assert.equal(mdRes.stdout.includes("spectresLuaPath"), false);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("ranks Spark first in CLI data gem Spark --limit 2 for both JSON and Markdown output", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-gem-rank-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const jsonRes = await captureCli(["data", "gem", "Spark", "--limit", "2", "--json"], { env });
      assert.equal(jsonRes.code, 0, jsonRes.stderr || jsonRes.stdout);
      const parsed = parseJsonObj(jsonRes.stdout);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.count, 2);
      assert.ok(Array.isArray(parsed.items));
      const first = parsed.items[0];
      assert.ok(isRecord(first));
      assert.equal(first.name, "Spark");

      const mdRes = await captureCli(["data", "gem", "Spark", "--limit", "2"], { env });
      assert.equal(mdRes.code, 0, mdRes.stderr || mdRes.stdout);
      const lines = mdRes.stdout.split(/\r?\n/);
      assert.ok(
        lines[1]?.includes("**Spark**"),
        `expected first rendered gem line to be **Spark**, got:\n${mdRes.stdout}`,
      );
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
