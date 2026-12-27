// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import {
  MAX_BATCH_QUERIES_BYTES,
  readBoundedStreamText,
} from "../src/cli/commands/data_batch_io.js";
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

    // Multi -q on data tree with numeric IDs and --neighbors (returns real neighbors on both)
    const treeBatch = await captureCli([
      "data",
      "tree",
      "-q",
      "32905",
      "-q",
      "479",
      "--neighbors",
      "--json",
    ]);
    assert.equal(treeBatch.code, 0, treeBatch.stderr);
    const treeOut = parseJsonObj(treeBatch.stdout);
    assert.equal(treeOut.batch, true);
    assert.equal(treeOut.kind, "tree");
    assert.equal(treeOut.queryCount, 2);
    assert.ok(Array.isArray(treeOut.results) && treeOut.results.length === 2);
    for (const entry of treeOut.results) {
      assert.ok(isRecord(entry) && Array.isArray(entry.items) && entry.items.length === 1);
      const firstNode = entry.items[0];
      assert.ok(
        isRecord(firstNode) && Array.isArray(firstNode.neighbors) && firstNode.neighbors.length > 0,
      );
    }

    // Reject --neighbors with text-only or mixed text+ID data tree -q batches
    for (const badTreeArgv of [
      ["data", "tree", "-q", "Life", "--neighbors", "--json"],
      ["data", "tree", "-q", "32905", "-q", "Life", "--neighbors", "--json"],
    ]) {
      const badTree = await captureCli(badTreeArgv);
      assert.equal(badTree.code, 1, `Expected exit 1 for ${badTreeArgv.join(" ")}`);
      const badTreeOut = parseJsonObj(badTree.stdout);
      assert.equal(badTreeOut.code, "POE2-INVALID-ARGS");
    }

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

    // Typical 3-gem multi -q default JSON stays <= 16 KB
    const threeGems = await captureCli([
      "data",
      "gem",
      "-q",
      "Arc",
      "-q",
      "Spark",
      "-q",
      "Fireball",
      "--json",
    ]);
    assert.equal(threeGems.code, 0, threeGems.stderr);
    const threeGemsBytes = Buffer.byteLength(threeGems.stdout, "utf8");
    assert.ok(
      threeGemsBytes <= 16_384,
      `Expected 3-gem default multi -q JSON <= 16KB, got ${threeGemsBytes}B`,
    );
    const threeGemsOut = parseJsonObj(threeGems.stdout);
    assert.equal(threeGemsOut.queryCount, 3);
  });

  it("reads piped stdin from fd 0 in a real CLI subprocess and enforces file/byte bounds", async () => {
    const cliEntry = path.resolve(import.meta.dirname, "..", "src", "cli", "index.js");
    const pipedPayload = JSON.stringify([{ domain: "gem", query: "Arc", limit: 1 }]);
    const proc = spawnSync(process.execPath, [cliEntry, "data", "--queries", "-", "--json"], {
      input: pipedPayload,
      encoding: "utf8",
      env: { ...process.env, POB2_NO_CHANGELOG_NOTICE: "1", POB2_OFFLINE: "1" },
      timeout: 30_000,
    });
    assert.equal(proc.status, 0, `subprocess stderr: ${proc.stderr}`);
    const pipedOut = parseJsonObj(proc.stdout);
    assert.equal(pipedOut.ok, true);
    assert.equal(pipedOut.batch, true);
    assert.equal(pipedOut.queryCount, 1);
    assert.ok(Array.isArray(pipedOut.results) && isRecord(pipedOut.results[0]));
    assert.equal(pipedOut.results[0].domain, "gem");
    assert.ok(Number(pipedOut.results[0].count) >= 1);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-bounds-"));
    try {
      // Directory path rejected cleanly with POE2-INVALID-ARGS (not raw EISDIR)
      const dirRes = await captureCli(["data", "--queries", `@${tmp}`, "--json"]);
      assert.equal(dirRes.code, 1);
      const dirOut = parseJsonObj(dirRes.stdout);
      assert.equal(dirOut.code, "POE2-INVALID-ARGS");
      assert.ok(String(dirOut.error).includes("not a regular file"));

      // Oversized @file (> 1 MiB) rejected cleanly with POE2-INVALID-ARGS
      const hugeFile = path.join(tmp, "huge.json");
      const hugeBody = `[${" ".repeat(MAX_BATCH_QUERIES_BYTES + 64)}]`;
      fs.writeFileSync(hugeFile, hugeBody, "utf8");
      const hugeFileRes = await captureCli(["data", "--queries", `@${hugeFile}`, "--json"]);
      assert.equal(hugeFileRes.code, 1);
      const hugeFileOut = parseJsonObj(hugeFileRes.stdout);
      assert.equal(hugeFileOut.code, "POE2-INVALID-ARGS");
      assert.ok(String(hugeFileOut.error).includes("1 MiB"));

      // Oversized stdin (> 1 MiB) rejected cleanly in both in-process and subprocess fd 0 paths
      const hugeStdinRes = await captureCli(["data", "--queries", "-", "--json"], {
        stdin: hugeBody,
      });
      assert.equal(hugeStdinRes.code, 1);
      const hugeStdinOut = parseJsonObj(hugeStdinRes.stdout);
      assert.equal(hugeStdinOut.code, "POE2-INVALID-ARGS");
      assert.ok(String(hugeStdinOut.error).includes("1 MiB"));

      const hugeProc = spawnSync(process.execPath, [cliEntry, "data", "--queries", "-", "--json"], {
        input: hugeBody,
        encoding: "utf8",
        env: { ...process.env, POB2_NO_CHANGELOG_NOTICE: "1", POB2_OFFLINE: "1" },
        timeout: 30_000,
      });
      assert.equal(hugeProc.status, 1);
      const hugeProcOut = parseJsonObj(hugeProc.stdout);
      assert.equal(hugeProcOut.code, "POE2-INVALID-ARGS");
      assert.ok(String(hugeProcOut.error).includes("1 MiB"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("collects async chunked streams without busy-looping and aborts oversized streams cleanly", async () => {
    const delayed = new PassThrough();
    const readPromise = readBoundedStreamText(delayed, { maxBytes: 1024, timeoutMs: 5_000 });
    queueMicrotask(() => {
      delayed.write('[{"domain":"gem",');
      setTimeout(() => {
        delayed.write('"query":"Arc"}]');
        delayed.end();
      }, 15);
    });
    const collected = await readPromise;
    assert.equal(collected, '[{"domain":"gem","query":"Arc"}]');
    assert.equal(delayed.listenerCount("data"), 0);

    const oversized = new PassThrough();
    const rejectPromise = assert.rejects(
      () => readBoundedStreamText(oversized, { maxBytes: 32, timeoutMs: 5_000 }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    oversized.write("x".repeat(20));
    oversized.write("y".repeat(20));
    await rejectPromise;
    assert.equal(oversized.listenerCount("data"), 0);
  });

  it("renders supports item lines in pob2 data --queries Markdown output", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-supports-md-"));
    try {
      const dataDir = path.join(tmp, "Data");
      const skillsDir = path.join(dataDir, "Skills");
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.writeFileSync(
        path.join(dataDir, "Gems.lua"),
        [
          "return {",
          '\t["Metadata/Items/Gems/SkillGemAncestralCry"] = {',
          '\t\tname = "Ancestral Cry",',
          '\t\tgrantedEffectId = "AncestralCryPlayer",',
          "\t\ttags = { warcry = true, grants_active_skill = true },",
          '\t\tgemType = "Warcry",',
          "\t\tTier = 13,",
          "\t},",
          '\t["Metadata/Items/Gems/SkillGemRagingCrySupport"] = {',
          '\t\tname = "Raging Cry",',
          '\t\tgrantedEffectId = "SupportRagingCryPlayer",',
          "\t\ttags = { support = true, warcry = true },",
          '\t\tgemType = "Support",',
          "\t\tTier = 2,",
          "\t},",
          "}",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(skillsDir, "act_str.lua"),
        [
          "local skills = ...",
          'skills["AncestralCryPlayer"] = {',
          '\tname = "Ancestral Cry",',
          "\tskillTypes = { [SkillType.Warcry] = true, [SkillType.Area] = true },",
          "}",
          'skills["SupportRagingCryPlayer"] = {',
          '\tname = "Raging Cry",',
          "\tsupport = true,",
          "\trequireSkillTypes = { SkillType.Warcry },",
          "\texcludeSkillTypes = {},",
          "\taddSkillTypes = {},",
          "}",
        ].join("\n"),
        "utf8",
      );

      const queries = JSON.stringify([
        { domain: "supports", query: "Ancestral Cry", limit: 3 },
        { domain: "supports", by: "Raging Cry", limit: 3 },
        { domain: "gem", query: "Spark", limit: 1 },
      ]);
      const mdRes = await captureCli(["data", "--queries", queries, "--engine-dir", tmp]);
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("#### #1 `supports`"));
      const s1 = mdRes.stdout.slice(
        mdRes.stdout.indexOf("#### #1 `supports`"),
        mdRes.stdout.indexOf("#### #2 `supports`"),
      );
      assert.ok(s1.includes("**Raging Cry**"), `Expected forward support item in:\n${s1}`);
      const s2 = mdRes.stdout.slice(
        mdRes.stdout.indexOf("#### #2 `supports`"),
        mdRes.stdout.indexOf("#### #3 `gem`"),
      );
      assert.ok(s2.includes("**Ancestral Cry**"), `Expected reverse skill item in:\n${s2}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("lists valid --queries keys and an example on unknown keys, and shows a --queries example in data --help", async () => {
    const errRes = await captureCli([
      "data",
      "--queries",
      '[{"kind":"gem","query":"Spark"}]',
      "--json",
    ]);
    assert.equal(errRes.code, 1);
    const errOut = parseJsonObj(errRes.stdout);
    assert.equal(errOut.code, "POE2-INVALID-ARGS");
    assert.ok(String(errOut.error).includes("Unknown or forbidden key 'kind'"));
    const hint = String(errOut.hint ?? "");
    for (const key of ["domain", "query", "realm", "limit"]) {
      assert.ok(hint.includes(key), `Expected hint to mention '${key}': ${hint}`);
    }
    assert.ok(hint.includes('{"domain":"gem","query":"Spark","realm":"cn"}'), hint);

    const helpRes = await captureCli(["data", "--help"]);
    assert.equal(helpRes.code, 0, helpRes.stderr);
    assert.ok(
      helpRes.stdout.includes('[{"domain":"gem","query":"Spark","realm":"cn"}]'),
      helpRes.stdout,
    );
  });
});
