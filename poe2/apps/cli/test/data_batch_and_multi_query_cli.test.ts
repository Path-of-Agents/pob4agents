// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { type CaptureCliOptions, captureCli as captureCliWith } from "./support/cli.js";

function captureCli(argv: readonly string[], options: CaptureCliOptions = {}) {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", POB2_OFFLINE: "1", ...(options.env ?? {}) },
    ...options,
  });
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("pob2 data --queries cross-domain batch & subcommand multi -q", () => {
  it("runs cross-domain pob2 data --queries via inline JSON, @file, and stdin within compact size", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-batch-"));
    try {
      const queries = [
        { domain: "gem", query: "Arc", limit: 2 },
        { domain: "unique", query: "Blueflame", limit: 2 },
        { domain: "tree", id: 54447, neighbors: true },
        { domain: "translate", query: "Arc", realm: "cn", limit: 2 },
        { domain: "base", query: "Gold Ring", limit: 2 },
      ];
      const jsonText = JSON.stringify(queries);
      const queryFile = path.join(tmp, "q.json");
      fs.writeFileSync(queryFile, jsonText, "utf8");

      // 1. @file input
      const fileRes = await captureCli(["data", "--queries", `@${queryFile}`, "--json"]);
      assert.equal(fileRes.code, 0, fileRes.stderr);
      const fileBytes = Buffer.byteLength(fileRes.stdout, "utf8");
      assert.ok(fileBytes <= 16_384, `Expected compact batch JSON <= 16KB, got ${fileBytes}B`);
      const fileOut = parseJsonObj(fileRes.stdout);
      assert.equal(fileOut.ok, true);
      assert.equal(fileOut.batch, true);
      assert.equal(fileOut.mode, "multi_domain");
      assert.equal(fileOut.queryCount, 5);
      assert.ok(Array.isArray(fileOut.results) && fileOut.results.length === 5);

      const domains = fileOut.results.map((r) => (isRecord(r) ? r.domain : null));
      assert.deepEqual(domains, ["gem", "unique", "tree", "translate", "base"]);
      const gemEntry = fileOut.results[0];
      assert.ok(isRecord(gemEntry) && Number(gemEntry.count) >= 1);
      const treeEntry = fileOut.results[2];
      assert.ok(isRecord(treeEntry) && Number(treeEntry.count) === 1);

      // 2. Inline JSON string
      const inlineRes = await captureCli(["data", "--queries", jsonText, "--json"]);
      assert.equal(inlineRes.code, 0, inlineRes.stderr);
      const inlineOut = parseJsonObj(inlineRes.stdout);
      assert.equal(inlineOut.queryCount, 5);

      // 3. Stdin '-'
      const stdinRes = await captureCli(["data", "--queries", "-", "--json"], {
        stdin: jsonText,
      });
      assert.equal(stdinRes.code, 0, stdinRes.stderr);
      const stdinOut = parseJsonObj(stdinRes.stdout);
      assert.equal(stdinOut.queryCount, 5);

      // 4. Markdown mode renders cleanly
      const mdRes = await captureCli(["data", "--queries", `@${queryFile}`]);
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("### PoE2 Offline Data Batch"));
      assert.ok(mdRes.stdout.includes("`gem`"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects malformed, prototype-polluting, or over-limit --queries batches with POE2-INVALID-ARGS", async () => {
    const tooMany = Array.from({ length: 26 }, (_, i) => ({ domain: "gem", query: `G${i}` }));
    const badInputs: readonly string[] = [
      "{}",
      "[]",
      JSON.stringify(tooMany),
      '[{"domain":"bogus","query":"Arc"}]',
      '[{"domain":"gem","query":"Arc","unknownKey":1}]',
      '[{"domain":"gem","query":"Arc","__proto__":{"polluted":true}}]',
      '[{"domain":"gem","id":54447}]',
      '[{"domain":"tree","neighbors":true,"query":"not_a_number"}]',
      '[{"domain":"supports"}]',
    ];

    for (const raw of badInputs) {
      const res = await captureCli(["data", "--queries", raw, "--json"]);
      assert.equal(res.code, 1, `Expected exit 1 for ${raw}, got ${res.code}`);
      const out = parseJsonObj(res.stdout);
      assert.equal(out.ok, false);
      assert.equal(out.code, "POE2-INVALID-ARGS");
    }
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
  });

  it("supports repeatable -q/--query on data subcommands while preserving single-query compatibility", async () => {
    // Multi -q on data gem
    const gemBatch = await captureCli(["data", "gem", "-q", "Arc", "-q", "Spark", "--json"]);
    assert.equal(gemBatch.code, 0, gemBatch.stderr);
    assert.ok(Buffer.byteLength(gemBatch.stdout, "utf8") <= 16_384);
    const gemOut = parseJsonObj(gemBatch.stdout);
    assert.equal(gemOut.ok, true);
    assert.equal(gemOut.batch, true);
    assert.equal(gemOut.kind, "gem");
    assert.equal(gemOut.queryCount, 2);
    assert.ok(Array.isArray(gemOut.results) && gemOut.results.length === 2);
    const firstGem = gemOut.results[0];
    const secondGem = gemOut.results[1];
    assert.ok(isRecord(firstGem) && firstGem.query === "Arc" && Number(firstGem.count) >= 1);
    assert.ok(isRecord(secondGem) && secondGem.query === "Spark" && Number(secondGem.count) >= 1);

    // Multi -q on data unique
    const uniqBatch = await captureCli([
      "data",
      "unique",
      "-q",
      "Blueflame",
      "-q",
      "Byrnabas",
      "--json",
    ]);
    assert.equal(uniqBatch.code, 0, uniqBatch.stderr);
    const uniqOut = parseJsonObj(uniqBatch.stdout);
    assert.equal(uniqOut.batch, true);
    assert.equal(uniqOut.kind, "unique");
    assert.equal(uniqOut.queryCount, 2);

    // Multi -q on data tree with numeric IDs and --neighbors
    const treeBatch = await captureCli([
      "data",
      "tree",
      "-q",
      "54447",
      "-q",
      "50986",
      "--neighbors",
      "--json",
    ]);
    assert.equal(treeBatch.code, 0, treeBatch.stderr);
    const treeOut = parseJsonObj(treeBatch.stdout);
    assert.equal(treeOut.batch, true);
    assert.equal(treeOut.kind, "tree");
    assert.equal(treeOut.queryCount, 2);

    // Single positional query remains 100% backward-compatible
    const singleGem = await captureCli(["data", "gem", "Arc", "--json"]);
    assert.equal(singleGem.code, 0, singleGem.stderr);
    const singleOut = parseJsonObj(singleGem.stdout);
    assert.equal(singleOut.batch, undefined);
    assert.equal(singleOut.kind, "gem");
    assert.equal(singleOut.query, "Arc");
    assert.ok(Array.isArray(singleOut.items));

    // Reject mixing positional + -q
    const mixed = await captureCli(["data", "gem", "Arc", "-q", "Spark", "--json"]);
    assert.equal(mixed.code, 1);
    const mixedOut = parseJsonObj(mixed.stdout);
    assert.equal(mixedOut.code, "POE2-INVALID-ARGS");
  });
});
