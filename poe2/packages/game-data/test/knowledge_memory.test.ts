// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  auditMemory,
  isQuotable,
  type MemoryContext,
  type MemoryEntry,
  memoryStaleness,
  parseMemoryStore,
  parsePromotionEvidence,
  selectMemoryForTopic,
  validateMemoryEntry,
} from "@pob4agents/game-data";

const CONTEXT: MemoryContext = { patch: "0.5.5", treeVersion: "0_5", today: "2026-12-04" };

const EVIDENCE = {
  command: "verify",
  metric: "CombinedDPS",
  before: 100,
  after: 110,
  delta: 10,
  rev: 3,
  statsDigest: "abc123",
  patch: "0.5.5",
  treeVersion: "0_5",
} as const;

function entry(overrides: Record<string, unknown> = {}): MemoryEntry {
  return validateMemoryEntry({
    id: "m-2026-12-04-deadbeef",
    createdAt: "2026-12-04T00:00:00.000Z",
    topic: "spirit",
    text: "Spirit 215 on the training build",
    trust: "unverified",
    source: { kind: "command", ref: "pob2 summary" },
    patch: "0.5.5",
    treeVersion: "0_5",
    ...overrides,
  });
}

describe("memory entry validation", () => {
  it("accepts a well-formed unverified entry", () => {
    const parsed = entry();
    assert.equal(parsed.trust, "unverified");
    assert.equal(parsed.evidence, undefined);
  });

  it("refuses verified without evidence, bad ids, unknown trust and bare url sources", () => {
    assert.throws(() => entry({ trust: "verified" }), AppError);
    assert.throws(() => entry({ id: "no spaces allowed" }), AppError);
    assert.throws(() => entry({ trust: "official" }), AppError);
    assert.throws(() => entry({ source: { kind: "url", ref: "https://example.com" } }), AppError);
  });

  it("accepts a verified entry backed by engine evidence", () => {
    const parsed = entry({ trust: "verified", evidence: EVIDENCE });
    assert.equal(parsed.trust, "verified");
    assert.equal(parsed.evidence?.metric, "CombinedDPS");
  });

  it("refuses a duplicate id inside one store", () => {
    const one = entry();
    assert.throws(() => parseMemoryStore({ schema: 1, entries: [one, one] }), AppError);
    assert.equal(parseMemoryStore({ schema: 1, entries: [one] }).length, 1);
  });

  it("refuses promotion evidence that is missing fields", () => {
    assert.throws(() => parsePromotionEvidence({ command: "verify" }), AppError);
    const parsed = parsePromotionEvidence(EVIDENCE);
    assert.equal(parsed.command, "verify");
  });
});

describe("memory staleness and quoting", () => {
  it("expires, and follows patch and tree changes", () => {
    const expiring = entry({ expiresAt: "2026-12-01" });
    assert.match(memoryStaleness(expiring, CONTEXT) ?? "", /expired/);

    const oldPatch = entry({ patch: "0.5.4" });
    assert.match(memoryStaleness(oldPatch, CONTEXT) ?? "", /recorded patch 0\.5\.4/);

    const oldTree = entry({ treeVersion: "0_4" });
    assert.match(memoryStaleness(oldTree, CONTEXT) ?? "", /recorded tree 0_4/);

    // An unknown engine tree must not make every entry look stale.
    assert.equal(memoryStaleness(oldTree, { ...CONTEXT, treeVersion: "" }), null);
  });

  it("only quotes a verified, current entry", () => {
    const unverified = entry();
    assert.equal(isQuotable(unverified, CONTEXT), false);
    const verified = entry({ trust: "verified", evidence: EVIDENCE });
    assert.equal(isQuotable(verified, CONTEXT), true);
    assert.equal(isQuotable(verified, { ...CONTEXT, patch: "0.6.0" }), false);
  });

  it("audits counts, stale and unbacked entries", () => {
    const entries = [
      entry({ id: "m-a" }),
      entry({ id: "m-b", trust: "verified", evidence: EVIDENCE }),
      entry({ id: "m-c", patch: "0.5.4" }),
    ];
    const audit = auditMemory(entries, CONTEXT);
    assert.equal(audit.total, 3);
    assert.equal(audit.byTrust.verified, 1);
    assert.deepEqual([...audit.stale], ["m-c"]);
    assert.deepEqual([...audit.unbacked], []);
  });

  it("matches a topic exactly before falling back to a substring", () => {
    const entries = [
      entry({ id: "m-a", topic: "spirit" }),
      entry({ id: "m-b", topic: "spirit reservation" }),
      entry({ id: "m-c", topic: "block", text: "spirit is irrelevant here" }),
    ];
    assert.deepEqual(
      selectMemoryForTopic(entries, "spirit").map((e) => e.id),
      ["m-a"],
    );
    assert.deepEqual(
      selectMemoryForTopic(entries, "reserv").map((e) => e.id),
      ["m-b"],
    );
  });

  it("finds an entry by id even when neither its topic nor its text mentions it", () => {
    const entries = [entry({ id: "m-abc", topic: "spirit", text: "no id in here" })];
    assert.deepEqual(
      selectMemoryForTopic(entries, "m-abc").map((e) => e.id),
      ["m-abc"],
    );
  });

  it("refuses a non-padded or impossible expiresAt", () => {
    for (const bad of ["2026-2-01", "2026-13-01", "2026-02-30", "soon"]) {
      assert.throws(() => entry({ expiresAt: bad }), AppError, bad);
    }
    assert.equal(entry({ expiresAt: "2026-12-31" }).expiresAt, "2026-12-31");
  });

  it("ages a verified entry by its evidence versions when no copy is stored", () => {
    const verified = entry({ trust: "verified", evidence: EVIDENCE });
    const withoutCopies = validateMemoryEntry({
      id: verified.id,
      createdAt: verified.createdAt,
      topic: verified.topic,
      text: verified.text,
      trust: "verified",
      source: verified.source,
      evidence: EVIDENCE,
    });
    assert.equal(withoutCopies.patch, undefined);
    assert.equal(memoryStaleness(withoutCopies, CONTEXT), null);
    assert.match(
      memoryStaleness(withoutCopies, { ...CONTEXT, patch: "0.6.0" }) ?? "",
      /recorded patch 0\.5\.5/,
    );
  });
});
