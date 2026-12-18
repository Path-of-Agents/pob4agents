// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { z } from "zod";
import { captureCli } from "./support/cli.js";

const StatusSchema = z.object({
  ok: z.boolean(),
  facts: z.object({
    total: z.number(),
    byTrust: z.record(z.string(), z.number()),
  }),
  memory: z.object({ total: z.number() }),
});

const AuditSchema = z.object({ ok: z.boolean(), passed: z.boolean() });

const RememberSchema = z.object({ id: z.string() });

const ShowSchema = z.object({
  memory: z.array(
    z.object({
      id: z.string(),
      quotable: z.boolean(),
      treeChecked: z.boolean(),
    }),
  ),
});

const PromoteSchema = z.object({ trust: z.string() });

const RefusalSchema = z.object({ ok: z.literal(false), code: z.string() });

function tempRuntime(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pob2-knowledge-"));
}

describe("pob2 knowledge (CLI)", () => {
  let runtimeDir = "";
  const env = { POB2_OFFLINE: "1" } as const;

  before(() => {
    runtimeDir = tempRuntime();
  });
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  it("reports fact coverage and an empty memory store", async () => {
    const res = await captureCli(["knowledge", "status", "--json"], { env, runtimeDir });
    assert.equal(res.code, 0, res.stderr);
    const parsed = StatusSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.ok, true);
    assert.ok(parsed.facts.total > 0);
    const trust = parsed.facts.byTrust;
    const counted = (trust.official ?? 0) + (trust.manual ?? 0) + (trust.unverified ?? 0);
    assert.equal(counted, parsed.facts.total);
    assert.equal(parsed.memory.total, 0);
  });

  it("audits clean when no provenance gap exists", async () => {
    const res = await captureCli(["knowledge", "audit", "--json"], { env, runtimeDir });
    assert.equal(res.code, 0, res.stderr);
    const parsed = AuditSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.passed, true);
  });

  it("remembers an unverified note and shows it by id and by topic", async () => {
    const remembered = await captureCli(
      [
        "knowledge",
        "remember",
        "--topic",
        "spirit",
        "--text",
        "spirit note",
        "--command",
        "pob2 summary",
        "--json",
      ],
      { env, runtimeDir },
    );
    assert.equal(remembered.code, 0, remembered.stderr);
    const { id } = RememberSchema.parse(JSON.parse(remembered.stdout));
    assert.match(id, /^m-/);

    for (const query of [id, "spirit"]) {
      const shown = await captureCli(["knowledge", "show", query, "--json"], { env, runtimeDir });
      assert.equal(shown.code, 0, shown.stderr);
      const parsed = ShowSchema.parse(JSON.parse(shown.stdout));
      const hit = parsed.memory.find((entry) => entry.id === id);
      assert.ok(hit, `show ${query} should find the entry`);
      assert.equal(hit.quotable, false);
      assert.equal(hit.treeChecked, false);
    }
  });

  it("refuses a promote without evidence and accepts one with it", async () => {
    const remembered = await captureCli(
      [
        "knowledge",
        "remember",
        "--topic",
        "block",
        "--text",
        "block note",
        "--command",
        "pob2 summary",
        "--json",
      ],
      { env, runtimeDir },
    );
    const { id } = RememberSchema.parse(JSON.parse(remembered.stdout));

    const noEvidence = await captureCli(["knowledge", "promote", id, "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(noEvidence.code, 1);

    const evidencePath = path.join(runtimeDir, "evidence.json");
    fs.writeFileSync(
      evidencePath,
      JSON.stringify({
        command: "verify",
        metric: "CombinedDPS",
        before: 100,
        after: 110,
        delta: 10,
        rev: 3,
        statsDigest: "abc",
        patch: "0.5.5",
        treeVersion: "0_5",
      }),
      "utf8",
    );
    const promoted = await captureCli(
      ["knowledge", "promote", id, "--evidence", `@${evidencePath}`, "--json"],
      { env, runtimeDir },
    );
    assert.equal(promoted.code, 0, promoted.stderr);
    assert.equal(PromoteSchema.parse(JSON.parse(promoted.stdout)).trust, "verified");

    const forgotten = await captureCli(["knowledge", "forget", id, "--json"], { env, runtimeDir });
    assert.equal(forgotten.code, 0, forgotten.stderr);
  });

  it("rejects a corrupt store instead of overwriting it", async () => {
    const corruptDir = tempRuntime();
    try {
      const storeDir = path.join(corruptDir, "memory");
      fs.mkdirSync(storeDir, { recursive: true });
      fs.writeFileSync(path.join(storeDir, "memory.json"), "{not json", "utf8");
      const res = await captureCli(
        ["knowledge", "remember", "--topic", "x", "--text", "y", "--command", "c"],
        { env, runtimeDir: corruptDir },
      );
      assert.equal(res.code, 1);
      assert.equal(fs.readFileSync(path.join(storeDir, "memory.json"), "utf8"), "{not json");
    } finally {
      fs.rmSync(corruptDir, { recursive: true, force: true });
    }
  });

  it("exits 1 for an unknown subcommand", async () => {
    const res = await captureCli(["knowledge", "bogus"], { env, runtimeDir });
    assert.equal(res.code, 1);
  });

  it("refuses forget and promote of an unknown id without creating the memory directory", async () => {
    const freshDir = tempRuntime();
    try {
      const forgotten = await captureCli(
        ["knowledge", "forget", "m-2026-01-01-deadbeef", "--json"],
        {
          env,
          runtimeDir: freshDir,
        },
      );
      assert.equal(forgotten.code, 1);
      assert.equal(
        RefusalSchema.parse(JSON.parse(forgotten.stdout)).code,
        "POE2-KNOWLEDGE-MISSING",
      );

      const evidence = JSON.stringify({
        command: "verify",
        metric: "CombinedDPS",
        before: 100,
        after: 110,
        delta: 10,
        rev: 3,
        statsDigest: "abc",
        patch: "0.5.5",
        treeVersion: "0_5",
      });
      const promoted = await captureCli(
        ["knowledge", "promote", "m-2026-01-01-deadbeef", "--evidence", evidence, "--json"],
        { env, runtimeDir: freshDir },
      );
      assert.equal(promoted.code, 1);
      assert.equal(RefusalSchema.parse(JSON.parse(promoted.stdout)).code, "POE2-MEMORY-INVALID");

      assert.deepEqual(fs.readdirSync(freshDir), [], "a refusal must leave the runtime dir empty");
    } finally {
      fs.rmSync(freshDir, { recursive: true, force: true });
    }
  });
});
