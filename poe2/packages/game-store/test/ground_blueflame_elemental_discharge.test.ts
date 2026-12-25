// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  classifyFactProvenance,
  getFactCardProbeAssertions,
  getGround10RiskMeta,
} from "@pob4agents/game-data";
import { GameDataStore, groundQuery, verifyGroundFactCards } from "@pob4agents/game-store";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { FACT_CARD_PROVENANCE_RE } from "@pob4agents/schema";

const BLUEFLAME_SLUGS = [
  "blueflame_bracers_frostflame_elemental_discharge_core_1_0",
  "elemental_discharge_damage_gate_and_blueflame_pipeline_1_0",
  "blueflame_elemental_discharge_deadlocks_and_embitter_traps_1_0",
] as const;

const BLOODMARKED_ED_FIRE_ONLY_SKILL_TYPES =
  "skillTypes = { [SkillType.Spell] = true, [SkillType.Hit] = true, [SkillType.Triggerable] = true, [SkillType.Cooldown] = true, [SkillType.Triggered] = true, [SkillType.InbuiltTrigger] = true, [SkillType.Area] = true, [SkillType.AttackInPlace] = true, [SkillType.Fire] = true, },";

function resolveLiveEngineDir(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const candidates = [
    process.env.POB2_ENGINE_DIR,
    process.env.POB2_ROOT,
    localAppData ? path.join(localAppData, "pob4agents2", "engine") : undefined,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("@pob4agents/game-store Blueflame Bracers, Frostflame & Elemental Discharge fact cards", () => {
  const store = new GameDataStore();

  it("retrieves Blueflame, Frostflame, Elemental Discharge, Embitter, and Bloodmarked cards accurately in EN and ZH", () => {
    const expectations: ReadonlyArray<readonly [string, string]> = [
      ["Blueflame", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["Blueflame Bracers", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["Frostflame", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["Elemental Discharge", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["Embitter", "blueflame_elemental_discharge_deadlocks_and_embitter_traps_1_0"],
      ["蓝焰", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["蓝焰护腕", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["霜焰", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["元素解放", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
      ["苦寒之意", "blueflame_elemental_discharge_deadlocks_and_embitter_traps_1_0"],
      ["鲜血印记", "blueflame_bracers_frostflame_elemental_discharge_core_1_0"],
    ];

    for (const [query, expectedTopSlug] of expectations) {
      const res = groundQuery(query, { store, limit: 5, activeEnginePatch: "1.0" });
      assert.equal(res.ok, true);
      assert.equal(
        res.cards[0]?.slug,
        expectedTopSlug,
        `Expected query ${JSON.stringify(query)} to rank '${expectedTopSlug}' #1, got ${JSON.stringify(res.cards.map((c) => c.slug))}`,
      );
      assert.equal(res.cards[0]?.reviewBadge, undefined);
      assert.equal(res.cards[0]?.risk10?.status, "verified_1_0");
    }

    // Broad Blueflame / Elemental Discharge queries retrieve all three official cards together.
    for (const broadQuery of ["Blueflame", "蓝焰", "Elemental Discharge", "元素解放"]) {
      const res = groundQuery(broadQuery, { store, limit: 5, activeEnginePatch: "1.0" });
      const slugs = new Set(res.cards.map((c) => c.slug));
      for (const expectedSlug of BLUEFLAME_SLUGS) {
        assert.ok(
          slugs.has(expectedSlug),
          `Expected query ${JSON.stringify(broadQuery)} to include '${expectedSlug}', got ${JSON.stringify([...slugs])}`,
        );
      }
    }

    // Official CN term 鲜血印记 (Bloodmarked) retrieves both Bloodmarked-relevant cards.
    const bloodmarkedZh = groundQuery("鲜血印记", { store, limit: 5, activeEnginePatch: "1.0" });
    const bloodmarkedSlugs = new Set(bloodmarkedZh.cards.map((c) => c.slug));
    assert.ok(bloodmarkedSlugs.has("blueflame_bracers_frostflame_elemental_discharge_core_1_0"));
    assert.ok(
      bloodmarkedSlugs.has("blueflame_elemental_discharge_deadlocks_and_embitter_traps_1_0"),
    );
  });

  it("enforces official engine-lua provenance, 1.0 risk registration, and empirical/unverified quarantine boundaries", () => {
    const cards = store.getFactCardIndex().cards;
    for (const slug of BLUEFLAME_SLUGS) {
      const card = cards.find((c) => c.slug === slug);
      assert.ok(card !== undefined, `Missing SSOT card '${slug}'`);
      assert.equal(card.patchVerified, "1.0.0");
      assert.equal(FACT_CARD_PROVENANCE_RE.test(card.sourceRef.trim()), true);
      const prov = classifyFactProvenance(card);
      assert.equal(prov.trust, "official");
      assert.equal(prov.sourceKind, "engine-lua");

      const risk = getGround10RiskMeta(slug, {
        patchVerified: card.patchVerified,
        activeEnginePatch: "1.0",
      });
      assert.ok(risk !== null);
      assert.equal(risk.status, "verified_1_0");

      // Unverified/empirical claims must never be codified as deterministic formulas.
      assert.equal(card.formulaExpr.includes("3x Freeze"), false);
      assert.equal(card.formulaExpr.includes("+2 level"), false);
      assert.equal(card.formulaExpr.includes("1000ms"), false);
    }

    const core = cards.find((c) => c.slug === BLUEFLAME_SLUGS[0]);
    const gate = cards.find((c) => c.slug === BLUEFLAME_SLUGS[1]);
    const deadlocks = cards.find((c) => c.slug === BLUEFLAME_SLUGS[2]);
    assert.ok(core !== undefined && gate !== undefined && deadlocks !== undefined);

    assert.ok(core.poe2LiveRule.includes("ColdCanIgnite"));
    assert.ok(core.poe2LiveRule.includes("751-1127"));
    assert.ok(core.poe2LiveRule.includes("CalcOffence.lua:2428-2430"));
    assert.equal(core.poe2LiveRule.includes("0-Spirit"), false);
    assert.equal(core.poe2LiveRule.includes("0.5s"), false);
    assert.equal(core.poe2LiveRule.includes("or is consumed"), false);
    assert.equal(core.formulaExpr.includes("ManaCost=0"), false);
    assert.ok(gate.poe2LiveRule.includes("DealNoCold"));
    assert.ok(gate.poe2LiveRule.includes("Gain X% of Damage as Extra Fire"));
    assert.ok(gate.poe2LiveRule.includes("against Frozen targets"));
    assert.ok(gate.poe2LiveRule.includes("[PoB2 unmodeled]"));
    assert.ok(gate.sourceRef.includes("Data/Skills/other.lua:26480-26491"));
    assert.ok(deadlocks.poe2LiveRule.includes("Data/Skills/other.lua:26420"));
    assert.ok(deadlocks.poe2LiveRule.includes("[PoB2 unmodeled]"));
    for (const id of [
      "DEADLOCK-1",
      "DEADLOCK-2",
      "DEADLOCK-3",
      "DEADLOCK-4",
      "DEADLOCK-5",
      "DEADLOCK-6",
    ]) {
      assert.ok(deadlocks.poe2LiveRule.includes(id), `Expected ${id} in deadlocks card`);
    }
  });

  it("verifies all 14 deterministic probes on synthetic v0.28.1 and 0.5.5 fixtures and flags drift", async () => {
    const totalAssertions = BLUEFLAME_SLUGS.reduce(
      (sum, slug) => sum + getFactCardProbeAssertions(slug).length,
      0,
    );
    assert.equal(totalAssertions, 14);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-blueflame-probes-"));
    try {
      const eng = path.join(tmp, "eng-v0281");
      fs.mkdirSync(path.join(eng, "PoE2", "Data", "Uniques"), { recursive: true });
      fs.mkdirSync(path.join(eng, "PoE2", "Data", "Skills"), { recursive: true });
      fs.mkdirSync(path.join(eng, "PoE2", "Modules"), { recursive: true });
      fs.mkdirSync(path.join(eng, "PoE2", "TreeData", "1_0"), { recursive: true });

      fs.writeFileSync(
        path.join(eng, "PoE2", "TreeData", "1_0", "tree.lua"),
        'return { classes = { [1] = { name = "Witch", integerId = 1, ascendancies = { [1] = { id = "Infernalist", name = "Infernalist" } } } } }\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "Uniques", "gloves.lua"),
        [
          "Blueflame Bracers",
          "100% of Fire Damage Converted to Cold Damage",
          "{version:3}{tags:elemental,fire,ailment}Cold Damage from Hits also Contributes to Flammability and Ignite Magnitudes",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng, "PoE2", "Modules", "ModParser.lua"),
        '\t["(%a+) damage from hits also contributes to flammability and ignite magnitudes"] = function(_, type) return { flag(firstToUpper(type).."CanIgnite") } end,\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "Skills", "sup_int.lua"),
        [
          'skills["SupportElementalDischargePlayer"] = { stats = { "active_skill_never_freeze_shock_ignite" } }',
          'flag("DealNoCold", { type = "Condition", var = "FreezeConsumed", neg = true })',
          "[20] = { 301, 451, 38, 714, 751, 1127, statInterpolation = { 1, 1, 1, 1, 1, 1, }, actorLevel = 97.699996948242, },",
          'skills["SupportEmbitterPlayer"] = { flag("DamageGainIsOnlyCold") }',
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "Skills", "other.lua"),
        [
          'skills["FrostflameReservationPlayer"] = {',
          '  description = "While active, ice latches onto enemies you Ignite, rapidly Freezing them but preventing them from being Ignited further until the Ignite expires.",',
          "}",
          'skills["TriggeredElementalDischargeOnConsumeIgnitePlayer"] = {',
          '  description = "Triggered when supported skill Consumes Ignite, to deal Fire Damage.",',
          `  ${BLOODMARKED_ED_FIRE_ONLY_SKILL_TYPES}`,
          "}",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "ModBloodmarked.lua"),
        '\t["ConquerorsGrantsTriggerElementalDischargeOnConsumeIgnite1"] = { affix = "of Blood", "Trigger Elemental Discharge when you Consume Ignite" },\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "ModCache.lua"),
        'c["Trigger Elemental Discharge when you Consume Ignite"]={nil,"Trigger Elemental Discharge when you Consume Ignite "}\n',
        "utf8",
      );

      const okReport = await verifyGroundFactCards(undefined, {
        store,
        engineDir: eng,
        slugs: BLUEFLAME_SLUGS,
      });
      assert.equal(okReport.verifiedCount, 3);
      assert.equal(okReport.needsReviewCount, 0);
      assert.equal(okReport.unprobedCount, 0);
      assert.equal(
        okReport.entries.reduce((s, e) => s + e.assertionsPassed, 0),
        14,
      );

      // Drift check 1: if upstream PoB2 later models Bloodmarked ED in ModCache.lua, core card flips to needs_review.
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "ModCache.lua"),
        'c["Trigger Elemental Discharge when you Consume Ignite"]={{[1]={name="TriggerED"}},nil}\n',
        "utf8",
      );
      const driftReport = await verifyGroundFactCards(undefined, {
        store,
        engineDir: eng,
        slugs: BLUEFLAME_SLUGS,
      });
      assert.equal(driftReport.verifiedCount, 2);
      assert.equal(driftReport.needsReviewCount, 1);
      const coreEntry = driftReport.entries.find((e) => e.slug === BLUEFLAME_SLUGS[0]);
      assert.equal(coreEntry?.status, "needs_review");
      assert.equal(coreEntry?.assertionsFailed, 1);

      // Drift check 2: adding [SkillType.Cold] = true to Bloodmarked ED skillTypes while leaving
      // description untouched must trip bloodmarked_ed_fire_only_tag_1_0 (DEADLOCK-6).
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "ModCache.lua"),
        'c["Trigger Elemental Discharge when you Consume Ignite"]={nil,"Trigger Elemental Discharge when you Consume Ignite "}\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng, "PoE2", "Data", "Skills", "other.lua"),
        [
          'skills["FrostflameReservationPlayer"] = {',
          '  description = "While active, ice latches onto enemies you Ignite, rapidly Freezing them but preventing them from being Ignited further until the Ignite expires.",',
          "}",
          'skills["TriggeredElementalDischargeOnConsumeIgnitePlayer"] = {',
          '  description = "Triggered when supported skill Consumes Ignite, to deal Fire Damage.",',
          "  skillTypes = { [SkillType.Spell] = true, [SkillType.Hit] = true, [SkillType.Triggerable] = true, [SkillType.Cooldown] = true, [SkillType.Triggered] = true, [SkillType.InbuiltTrigger] = true, [SkillType.Area] = true, [SkillType.AttackInPlace] = true, [SkillType.Fire] = true, [SkillType.Cold] = true, },",
          "}",
        ].join("\n"),
        "utf8",
      );
      const tagDriftReport = await verifyGroundFactCards(undefined, {
        store,
        engineDir: eng,
        slugs: BLUEFLAME_SLUGS,
      });
      assert.equal(tagDriftReport.verifiedCount, 2);
      assert.equal(tagDriftReport.needsReviewCount, 1);
      const deadlockEntry = tagDriftReport.entries.find((e) => e.slug === BLUEFLAME_SLUGS[2]);
      assert.equal(deadlockEntry?.status, "needs_review");
      assert.equal(deadlockEntry?.assertionsFailed, 1);

      // 0.5.5 regression: real PoB2 v0.25.0 engines ship only the 3 cross-version invariants
      // (Blueflame Fire->Cold, Support ED never_freeze_shock_ignite, Embitter DamageGainIsOnlyCold)
      // and lack conditional DealNoCold (v0.26.0+) and v0.28.0+ additions -> 0 needs_review.
      const eng055 = path.join(tmp, "eng-055");
      fs.mkdirSync(path.join(eng055, "PoE2", "Data", "Uniques"), { recursive: true });
      fs.mkdirSync(path.join(eng055, "PoE2", "Data", "Skills"), { recursive: true });
      fs.mkdirSync(path.join(eng055, "PoE2", "Modules"), { recursive: true });
      fs.mkdirSync(path.join(eng055, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(
        path.join(eng055, "PoE2", "TreeData", "0_5", "tree.lua"),
        'return { classes = { [1] = { name = "Witch", integerId = 1, ascendancies = { [1] = { id = "Infernalist", name = "Infernalist" } } } } }\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng055, "PoE2", "Data", "Uniques", "gloves.lua"),
        ["Blueflame Bracers", "100% of Fire Damage Converted to Cold Damage"].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng055, "PoE2", "Data", "Skills", "sup_int.lua"),
        [
          'skills["SupportElementalDischargePlayer"] = { stats = { "active_skill_never_freeze_shock_ignite" } }',
          'flag("DealNoPhysical")',
          'flag("DealNoChaos")',
          'skills["SupportEmbitterPlayer"] = { flag("DamageGainIsOnlyCold") }',
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng055, "PoE2", "Data", "Skills", "other.lua"),
        "-- 0.5.5 other.lua without Frostflame or Bloodmarked ED\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng055, "PoE2", "Modules", "ModParser.lua"),
        "-- 0.5.5 ModParser.lua without ColdCanIgnite\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng055, "PoE2", "Data", "ModCache.lua"),
        "-- 0.5.5 ModCache.lua without Bloodmarked ED\n",
        "utf8",
      );

      const rep055 = await verifyGroundFactCards(undefined, {
        store,
        engineDir: eng055,
        slugs: BLUEFLAME_SLUGS,
        env: { POB2_DISABLE_TREE_1_0_OVERLAY: "1" },
      });
      assert.equal(rep055.activeEnginePatch, "0.5");
      assert.equal(rep055.verifiedCount, 3);
      assert.equal(rep055.needsReviewCount, 0);
      assert.equal(rep055.unprobedCount, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("verifies all 3 Blueflame/ED cards with 0 needs_review against the installed live PoB2 engine", {
    skip: liveEngineDir.length === 0,
  }, async () => {
    const { assetsRoot } = locatePoe2Assets();
    const report = await verifyGroundFactCards(undefined, {
      store,
      assetsDir: assetsRoot,
      engineDir: liveEngineDir,
      slugs: BLUEFLAME_SLUGS,
    });
    assert.equal(report.totalCards, 3);
    assert.equal(report.verifiedCount, 3);
    assert.equal(report.needsReviewCount, 0);
    assert.equal(report.unprobedCount, 0);
    for (const entry of report.entries) {
      assert.equal(entry.status, "verified", JSON.stringify(entry.reasons));
      assert.equal(entry.assertionsFailed, 0);
    }
  });
});
