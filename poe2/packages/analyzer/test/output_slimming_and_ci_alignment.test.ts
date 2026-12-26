// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type BridgeTransport, isRecord, ok } from "@pob4agents/core";
import { UnsupportedModsAuditSchema } from "@pob4agents/schema";
import { measureFromWhatIf } from "../src/ablate/eval.js";
import {
  buildSummary,
  diagnoseBuild,
  inspectAllocatedTree,
  runWhatIf,
  runWhatIfVariants,
} from "../src/index.js";
import {
  DEFAULT_DIAGNOSE_NOTES_MAX_CHARS,
  DEFAULT_IMPACTFUL_RED_TEXT_CAP,
  slimTreeOverrides,
  slimUnsupportedModsAudit,
  slimWhatIfDiff,
} from "../src/output_slim.js";

function createChaosInoculationTransport(rawChaosMaxHit: unknown): BridgeTransport {
  return {
    async start() {
      return ok(undefined);
    },
    async request(req) {
      if (req.method === "get_stats") {
        return ok({
          id: req.id,
          result: {
            stats: {
              CombinedDPS: 50000,
              TotalEHP: 25000,
              Life: 1,
              EnergyShield: 4800,
              Mana: 900,
              Spirit: 100,
              FireResist: 75,
              ColdResist: 75,
              LightningResist: 75,
              ChaosResist: 100,
              PhysicalMaximumHitTaken: 9000,
              FireMaximumHitTaken: 18000,
              ColdMaximumHitTaken: 18000,
              LightningMaximumHitTaken: 18000,
              ChaosMaximumHitTaken: rawChaosMaxHit,
            },
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_build_info") {
        return ok({
          id: req.id,
          result: {
            level: 92,
            classId: 1,
            className: "Witch",
            ascendClassName: "Infernalist",
            treeVersion: "1_0",
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_sidebar")
        return ok({ id: req.id, result: { warnings: [] }, durationMs: 1 });
      if (req.method === "get_build_header") return ok({ id: req.id, result: {}, durationMs: 1 });
      if (req.method === "get_engine_diagnostics")
        return ok({ id: req.id, result: { ok: true, game: "poe2" }, durationMs: 1 });
      if (req.method === "get_weapon_set_state")
        return ok({ id: req.id, result: { activeWeaponSet: 1 }, durationMs: 1 });
      return ok({ id: req.id, result: {}, durationMs: 1 });
    },
    async health() {
      return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
    },
    async close() {},
  };
}

describe("output slimming defaults, --full opt-in, and Chaos Inoculation coreStats alignment", () => {
  it("aligns coreStats.ChaosMaximumHitTaken to null for Chaos Inoculation builds", async () => {
    for (const rawChaosVal of ["inf", Number.POSITIVE_INFINITY, 99999999]) {
      const summary = await buildSummary(createChaosInoculationTransport(rawChaosVal));
      assert.equal(summary.life, 1);
      assert.equal(summary.defence.ChaosMaximumHitTaken, null);
      assert.equal(summary.coreStats.ChaosMaximumHitTaken, null);
    }
  });

  it("caps audit.unsupportedMods.impactful by default while passing strict schema and expands under --full / --all-red", () => {
    const impactful = Array.from({ length: 24 }, (_, idx) => ({
      kind: "unparsed_red_text" as const,
      tier: "impactful" as const,
      sourceKind: "unique_item" as const,
      slot: "Ring 1",
      sourceName: `Unique Item #${idx + 1}`,
      line: `Unmodeled mod line #${idx + 1}`,
      affectedDimensions: ["dps" as const],
      directionHint: "uncertain" as const,
      impactSummary: "Impactful red-text entry",
    }));
    const rawAudit = {
      totalRawCount: 24,
      filteredLowNoiseCount: 0,
      filteredByRule: { qol: 0, comment: 0, zero: 0, duplicate: 0, comboConsumed: 0 },
      lowRelevanceCount: 0,
      coreSuspects: [],
      impactful,
      gate: { required: false, coreCount: 0, gateKey: null },
      confirmPrompts: [],
      guardrailNotice: "Red text notice",
    };

    const slim = slimUnsupportedModsAudit(rawAudit, { full: false, allRed: false });
    assert.equal(slim.audit.impactful.length, DEFAULT_IMPACTFUL_RED_TEXT_CAP);
    assert.equal(slim.audit.truncatedCount, 24 - DEFAULT_IMPACTFUL_RED_TEXT_CAP);
    assert.doesNotThrow(() => UnsupportedModsAuditSchema.parse(slim.audit));

    const full = slimUnsupportedModsAudit(rawAudit, { full: true, allRed: false });
    assert.equal(full.audit.impactful.length, 24);
    assert.equal(full.audit.truncatedCount, undefined);

    const allRed = slimUnsupportedModsAudit(rawAudit, { full: false, allRed: true });
    assert.equal(allRed.audit.impactful.length, 24);
  });

  it("filters unallocated tree overrides and strips icon metadata by default while --full keeps everything", async () => {
    const rawOverrides: Record<string, unknown> = {};
    for (let i = 1; i <= 30; i += 1) {
      rawOverrides[String(1000 + i)] = {
        name: `Node ${i}`,
        icon: "Art/2DArt/SkillIcons/passives/example.dds",
        stats: ["+10% Damage"],
      };
    }
    const slim = slimTreeOverrides(rawOverrides, [1001, 1002], false);
    assert.equal(Object.keys(slim.overrides).length, 2);
    assert.equal(slim.overridesTotal, 30);
    assert.equal(slim.truncatedCount, 28);
    const firstOverride = slim.overrides["1001"];
    assert.ok(isRecord(firstOverride));
    assert.equal(Object.hasOwn(firstOverride, "icon"), false);

    const transport: BridgeTransport = {
      async start() {
        return ok(undefined);
      },
      async request(req) {
        if (req.method === "get_tree_state") {
          return ok({
            id: req.id,
            result: { allocatedNodes: [1001, 1002], overrides: rawOverrides },
            durationMs: 1,
          });
        }
        if (req.method === "get_weapon_set_state") {
          return ok({
            id: req.id,
            result: {
              activeWeaponSet: 1,
              nodeModes: { "1001": 0, "1002": 2 },
              hashOverrides: { "1001": 5 },
            },
            durationMs: 1,
          });
        }
        if (req.method === "list_specs")
          return ok({ id: req.id, result: { activeSpec: 1, specs: [] }, durationMs: 1 });
        if (req.method === "get_build_info") {
          return ok({
            id: req.id,
            result: {
              level: 90,
              classId: 1,
              className: "Witch",
              ascendClassName: "",
              treeVersion: "1_0",
            },
            durationMs: 1,
          });
        }
        return ok({ id: req.id, result: {}, durationMs: 1 });
      },
      async health() {
        return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
      },
      async close() {},
    };

    const slimTree = await inspectAllocatedTree(transport, {
      full: false,
      includeHealthHints: false,
    });
    assert.equal(Object.keys(slimTree.overrides).length, 2);
    assert.equal(slimTree.truncatedCount, 28);
    assert.ok(Array.isArray(slimTree.suggestedFields) && slimTree.suggestedFields.length > 0);
    assert.deepEqual(slimTree.weaponSetState.nodeModes, { "1002": 2 });
    assert.equal(Object.hasOwn(slimTree.weaponSetState, "hashOverrides"), false);

    // Internal analyzer callers default to full: true (un-truncated domain truth).
    const defaultFullTree = await inspectAllocatedTree(transport, {
      includeHealthHints: false,
    });
    assert.equal(Object.keys(defaultFullTree.overrides).length, 30);
    assert.equal(defaultFullTree.truncatedCount, undefined);
    assert.deepEqual(defaultFullTree.weaponSetState.nodeModes, { "1001": 0, "1002": 2 });
    assert.equal(Object.hasOwn(defaultFullTree.weaponSetState, "hashOverrides"), true);
  });

  it("slims what-if variants by default and preserves full per-variant payloads under --full", async () => {
    let level = 90;
    const transport: BridgeTransport = {
      async start() {
        return ok(undefined);
      },
      async request(req) {
        if (req.method === "export_code")
          return ok({ id: req.id, result: { code: "stub" }, durationMs: 1 });
        if (req.method === "import_code") {
          level = 90;
          return ok({ id: req.id, result: { ok: true }, durationMs: 1 });
        }
        if (req.method === "set_build_field" && req.params?.field === "level") {
          level = Number(req.params.value ?? level);
          return ok({ id: req.id, result: { level, changed: true }, durationMs: 1 });
        }
        if (req.method === "get_build_info") {
          return ok({
            id: req.id,
            result: {
              level,
              classId: 1,
              className: "Witch",
              ascendClassName: "",
              treeVersion: "1_0",
            },
            durationMs: 1,
          });
        }
        if (req.method === "get_stats") {
          return ok({
            id: req.id,
            result: {
              stats: {
                CombinedDPS: 10000 + (level - 90) * 500,
                TotalEHP: 8000 + (level - 90) * 200,
                Life: 2000 + (level - 90) * 12,
                Mana: 800 + (level - 90) * 6,
                Spirit: 100,
                EnergyShield: 500 + (level - 90) * 10,
                Armour: 1000 + (level - 90) * 20,
                Evasion: 1000 + (level - 90) * 20,
                PhysicalMaximumHitTaken: 4000 + (level - 90) * 50,
                FireMaximumHitTaken: 8000 + (level - 90) * 100,
                ColdMaximumHitTaken: 8000 + (level - 90) * 100,
                LightningMaximumHitTaken: 8000 + (level - 90) * 100,
                ChaosMaximumHitTaken: 4000 + (level - 90) * 50,
              },
            },
            durationMs: 1,
          });
        }
        if (req.method === "get_sidebar")
          return ok({ id: req.id, result: { warnings: [] }, durationMs: 1 });
        if (req.method === "get_build_header") return ok({ id: req.id, result: {}, durationMs: 1 });
        return ok({ id: req.id, result: {}, durationMs: 1 });
      },
      async health() {
        return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
      },
      async close() {},
    };

    const specs = [{ level: 91 }, { level: 92 }, { level: 93 }, { level: 94 }, { level: 95 }];
    const slim = await runWhatIfVariants(transport, specs, { full: false });
    const full = await runWhatIfVariants(transport, specs);
    const slimBytes = Buffer.byteLength(JSON.stringify(slim, null, 2), "utf8");
    const fullBytes = Buffer.byteLength(JSON.stringify(full, null, 2), "utf8");
    assert.ok(slimBytes < fullBytes, `expected slim (${slimBytes}B) < full (${fullBytes}B)`);
    assert.ok(slimBytes <= 16_000, `expected slim 5-variants <= 16KB, got ${slimBytes}B`);
    assert.ok((slim.truncatedCount ?? 0) > 0);
    assert.ok(Array.isArray(slim.suggestedFields) && slim.suggestedFields.length > 0);
    assert.equal(full.truncatedCount, undefined);
  });

  it("diagnoseBuild defaults to full domain truth and slims explicitly when full is false", async () => {
    const transport = createChaosInoculationTransport("inf");
    const defaultFull = await diagnoseBuild(transport);
    assert.equal(defaultFull.audit.ok, true);
    assert.equal(defaultFull.suggestedFields, undefined);
    assert.equal(defaultFull.summary.coreStats.ChaosMaximumHitTaken, null);
    assert.equal(defaultFull.summary.defence.ChaosMaximumHitTaken, null);

    const slimDiag = await diagnoseBuild(transport, { full: false });
    assert.ok(Array.isArray(slimDiag.suggestedFields) && slimDiag.suggestedFields.length > 0);
    assert.equal(slimDiag.audit.ok, undefined);
  });

  it("slims long notes.text in diagnoseBuild when full is false and preserves full text by default", async () => {
    const longNote = `${"Long PoB2 guide paragraph with detailed gearing notes.\n".repeat(400)}`;
    assert.ok(Buffer.byteLength(longNote, "utf8") > 20_000);
    const transport = createChaosInoculationTransport("inf");
    const preloadedNotes = {
      text: longNote,
      preview: longNote.slice(0, 120),
      lineCount: 401,
      rawLength: longNote.length,
      hasNotes: true,
    };

    const slimDiag = await diagnoseBuild(transport, { preloadedNotes, full: false });
    assert.ok(Array.from(slimDiag.notes.text).length <= DEFAULT_DIAGNOSE_NOTES_MAX_CHARS);
    assert.equal(slimDiag.notes.truncated, true);
    assert.equal(slimDiag.notes.preview, preloadedNotes.preview);
    assert.equal(slimDiag.notes.rawLength, longNote.length);
    assert.ok((slimDiag.truncatedCount ?? 0) >= 1);

    const fullDiag = await diagnoseBuild(transport, { preloadedNotes });
    assert.equal(fullDiag.notes.text, longNote);
    assert.equal(fullDiag.notes.truncated, undefined);
  });

  it("keeps full un-truncated what-if deltas for ablate measureFromWhatIf target stat and EHP monotonicity past Top-12", async () => {
    let mutated = false;
    const baseStats: Record<string, number> = {
      FullDPS: 10000,
      CombinedDPS: 10000,
      TotalDPS: 10000,
      TotalDotDPS: 5000,
      MinionCombinedDPS: 1000,
      TotalEHP: 20000,
      Life: 3000,
      EnergyShield: 1000,
      Mana: 800,
      Spirit: 100,
      SpiritUnreserved: 40,
      PhysicalMaximumHitTaken: 8000,
      FireMaximumHitTaken: 16000,
      ColdMaximumHitTaken: 16000,
      LightningMaximumHitTaken: 16000,
      ChaosMaximumHitTaken: 8000,
      AverageDamage: 2500,
    };
    // Mutate >12 priority stats AND make AverageDamage (rank >12) change while dropping Life/ES/MaxHits
    // yet inflating TotalEHP so detectEhpMonotonicityAnomaly depends on rows past Top-12.
    const afterStats: Record<string, number> = {
      FullDPS: 10500,
      CombinedDPS: 10500,
      TotalDPS: 10500,
      TotalDotDPS: 5200,
      MinionCombinedDPS: 1100,
      TotalEHP: 45000,
      Life: 2400,
      EnergyShield: 700,
      Mana: 820,
      Spirit: 110,
      SpiritUnreserved: 50,
      PhysicalMaximumHitTaken: 5000,
      FireMaximumHitTaken: 9000,
      ColdMaximumHitTaken: 9000,
      LightningMaximumHitTaken: 9000,
      ChaosMaximumHitTaken: 5000,
      AverageDamage: 3250,
    };

    const transport: BridgeTransport = {
      async start() {
        return ok(undefined);
      },
      async request(req) {
        if (req.method === "export_code")
          return ok({ id: req.id, result: { code: "stub" }, durationMs: 1 });
        if (req.method === "import_code") {
          mutated = false;
          return ok({ id: req.id, result: { ok: true }, durationMs: 1 });
        }
        if (req.method === "set_build_field" && req.params?.field === "level") {
          mutated = true;
          return ok({ id: req.id, result: { level: 91, changed: true }, durationMs: 1 });
        }
        if (req.method === "get_build_info") {
          return ok({
            id: req.id,
            result: {
              level: mutated ? 91 : 90,
              classId: 1,
              className: "Witch",
              ascendClassName: "",
              treeVersion: "1_0",
            },
            durationMs: 1,
          });
        }
        if (req.method === "get_stats") {
          return ok({
            id: req.id,
            result: { stats: mutated ? afterStats : baseStats },
            durationMs: 1,
          });
        }
        if (req.method === "get_sidebar")
          return ok({ id: req.id, result: { warnings: [] }, durationMs: 1 });
        if (req.method === "get_build_header") return ok({ id: req.id, result: {}, durationMs: 1 });
        return ok({ id: req.id, result: {}, durationMs: 1 });
      },
      async health() {
        return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
      },
      async close() {},
    };

    const emptyNodes: readonly number[] = [];
    const emptyRecords: readonly Record<string, unknown>[] = [];
    const baseline = {
      dps: { key: "AverageDamage", value: 2500 },
      ehp: { key: "TotalEHP", value: 20000 },
      rawStats: baseStats,
      level: 90,
      className: "Witch",
      ascendClassName: "",
      treeVersion: "1_0",
      pob2Version: "0.28.1",
      allocatedNodes: emptyNodes,
      equippedItems: emptyRecords,
      skillGroups: emptyRecords,
    };

    const defaultRun = await runWhatIf(transport, { level: 91 }, { apply: false });
    const explicitFullRun = await runWhatIf(transport, { level: 91 }, { apply: false, full: true });
    assert.ok(defaultRun.diff.deltas.length > 12);
    assert.equal(slimWhatIfDiff(defaultRun.diff, false).diff.deltas.length, 12);
    assert.equal(
      slimWhatIfDiff(defaultRun.diff, false).diff.deltas.some((d) => d.stat === "AverageDamage"),
      false,
    );

    const mDefault = measureFromWhatIf(defaultRun, baseline);
    const mFull = measureFromWhatIf(explicitFullRun, baseline);
    assert.equal(mDefault.dpsDelta, 750);
    assert.equal(mDefault.dpsDelta, mFull.dpsDelta);
    assert.equal(mDefault.ehpDelta, mFull.ehpDelta);
    assert.ok(
      typeof mDefault.ehpMonotonicityWarning === "string" &&
        mDefault.ehpMonotonicityWarning.length > 0,
      "un-truncated runWhatIf must preserve EHP monotonicity anomaly detection past Top-12",
    );
    assert.equal(mDefault.ehpMonotonicityWarning, mFull.ehpMonotonicityWarning);
  });
});
