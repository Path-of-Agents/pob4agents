// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareBuilds, createTransportWorkerAdapter } from "@pob4agents/analyzer";
import type { TreeNodeMeta } from "@pob4agents/lua-bridge";
import {
  computeConfigNormalization,
  extractStrippedConfigDiffs,
} from "../src/compare/compare_normalize.js";
import { computeComparePrereqDiff } from "../src/compare/compare_prereqs.js";
import { rankCompareSlotGaps } from "../src/compare/compare_slots.js";
import {
  buildCompareSlotPlan,
  classifyWeaponHandKind,
  computeFallbackUnmetRequirements,
  parseActiveItemSetSnapshot,
  parseItemTextRequirements,
} from "../src/compare/compare_slots_plan.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

const CLEAN_MAIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="82" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1">
    <PlayerStat stat="Spirit" value="120"/>
    <PlayerStat stat="SpiritUnreserved" value="60"/>
  </Build>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="1,10,20,30"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Main">
        <Gem nameSpec="Arc" skillId="ArcPlayer" level="18" quality="10" enabled="true"/>
        <Gem nameSpec="Controlled Destruction" skillId="SupportControlledDestruction" level="18" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="false" mainActiveSkill="1" label="Disabled Conductivity">
        <Gem nameSpec="Conductivity" skillId="ConductivityPlayer" level="15" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Default">
        <Gem nameSpec="Default Attack" skillId="DefaultAttack" level="1" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="2">
    <Item id="1">Rarity: RARE
Starter Wand
Attuned Wand
Implicits: 0
40% increased Spell Damage
</Item>
    <Item id="2">Rarity: RARE
Old Focus
Crystal Focus
Implicits: 0
+50 to maximum Energy Shield
</Item>
    <Item id="3">Rarity: RARE
Basic Robe
Hexer's Robe
Implicits: 0
+60 to maximum Life
</Item>
    <Item id="4">Rarity: RARE
Iron Band
Iron Ring
Implicits: 0
+20 to maximum Life
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
    <ItemSet id="2" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 2" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
      <Slot name="Ring 1" itemId="4"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

const INFLATED_REF_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1">
    <PlayerStat stat="Spirit" value="220"/>
    <PlayerStat stat="SpiritUnreserved" value="40"/>
  </Build>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="1,10,20,30,40,50,60"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Main">
        <Gem nameSpec="Arc" skillId="ArcPlayer" level="21" quality="20" enabled="true"/>
        <Gem nameSpec="Controlled Destruction" skillId="SupportControlledDestruction" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Considered Casting" skillId="SupportConsideredCasting" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Curse">
        <Gem nameSpec="Conductivity" skillId="ConductivityPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Aura">
        <Gem nameSpec="Archmage" skillId="ArchmagePlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Clarity I" skillId="SupportClarity" level="20" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Exposure">
        <Gem nameSpec="Frost Bomb" skillId="FrostBombPlayer" level="19" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="false" mainActiveSkill="1" label="Disabled Buff">
        <Gem nameSpec="Arctic Armour" skillId="ArcticArmourPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="10">Rarity: RARE
Inferno Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 12 Firebolt
120% increased Spell Damage
</Item>
    <Item id="11">Rarity: RARE
Mirror Regalia
Hexer's Robe
LevelReq: 90
Requires Level 90, 212 Int
Implicits: 0
+160 to maximum Life
+250 to maximum Energy Shield
</Item>
    <Item id="12">Rarity: RARE
Storm Loop
Ruby Ring
Implicits: 0
+95 to maximum Life
+40% to Fire Resistance
</Item>
    <Item id="13">Rarity: RARE
Swap Wand
Attuned Wand
Implicits: 0
90% increased Spell Damage
</Item>
    <Item id="14">Rarity: MAGIC
Ruby Charm
Implicits: 0
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="10"/>
      <Slot name="Body Armour" itemId="11"/>
      <Slot name="Ring 1" itemId="12"/>
      <Slot name="Weapon 1 Swap" itemId="13"/>
      <Slot name="Charm 1" itemId="14" active="true"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="None"/>
      <Input name="conditionKilledRecently" boolean="true"/>
      <Input name="usePowerCharges" boolean="true"/>
      <Input name="useFrenzyCharges" boolean="true"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

describe("compare gap locator — config normalization, 5 slot red-team boundaries, and prereq diff", () => {
  it("decomposes rawRatio = configInflationRatio * normalizedRatio and handles 0/NaN denominators safely", () => {
    const norm = computeConfigNormalization({
      mainRawDps: 100_000,
      mainNormDps: 100_000,
      mainRawEhp: 10_000,
      mainNormEhp: 10_000,
      refRawDps: 400_000,
      refNormDps: 200_000,
      refRawEhp: 25_000,
      refNormEhp: 12_500,
      mainXml: CLEAN_MAIN_XML,
      refXml: INFLATED_REF_XML,
    });

    assert.equal(norm.preset, "PinnacleSustained");
    assert.equal(norm.dps.rawRatio, 4);
    assert.equal(norm.dps.normalizedRatio, 2);
    assert.equal(norm.dps.configInflationRatio, 2);
    assert.equal(norm.ehp.rawRatio, 2.5);
    assert.equal(norm.ehp.normalizedRatio, 1.25);
    assert.equal(norm.ehp.configInflationRatio, 2);
    assert.deepEqual(norm.main.strippedConfigDiffs, []);
    assert.ok(norm.ref.strippedConfigDiffs.includes("enemyIsBoss: None -> Pinnacle"));
    assert.ok(norm.ref.strippedConfigDiffs.includes("conditionKilledRecently: true -> false"));
    assert.ok(norm.ref.strippedConfigDiffs.includes("usePowerCharges: true -> false"));
    assert.ok(norm.ref.strippedConfigDiffs.includes("useFrenzyCharges: true -> false"));
    assert.ok(norm.ref.strippedConfigDiffs.includes("activeCharms: 1 disabled"));

    // Zero / NaN / negative denominators must return null instead of Infinity or NaN.
    const edge = computeConfigNormalization({
      mainRawDps: 0,
      mainNormDps: 0,
      mainRawEhp: Number.NaN,
      mainNormEhp: 0,
      refRawDps: 500_000,
      refNormDps: 0,
      refRawEhp: Number.POSITIVE_INFINITY,
      refNormEhp: 10_000,
      mainXml: CLEAN_MAIN_XML,
      refXml: INFLATED_REF_XML,
    });
    assert.equal(edge.dps.rawRatio, null);
    assert.equal(edge.dps.normalizedRatio, null);
    assert.equal(edge.dps.configInflationRatio, null);
    assert.equal(edge.ehp.rawRatio, null);
    assert.equal(edge.ehp.normalizedRatio, null);
    assert.equal(edge.ehp.configInflationRatio, null);
    assert.deepEqual(extractStrippedConfigDiffs(CLEAN_MAIN_XML), []);
  });

  it("enforces all 5 slot red-team boundaries: ItemSet mapping, atomic 2H/1H+Offhand pair, unmetRequirements, granted skill, and WS1/WS2 ownership", () => {
    // 1. ItemSet / itemId prototype-safe mapping (activeItemSet="2" overrides ItemSet="1")
    const mainSnap = parseActiveItemSetSnapshot(CLEAN_MAIN_XML);
    assert.equal(mainSnap.activeItemSetId, "2");
    assert.equal(mainSnap.activeWeaponSet, 1);
    assert.equal(mainSnap.slotItemByName.get("Weapon 2")?.baseName, "Crystal Focus");
    assert.equal(mainSnap.slotItemByName.get("constructor"), undefined);

    // 2. Atomic Weapon Pair: 1H Wand + Focus (main) vs 2H Ashen Staff (ref) -> merged into one atomic pair!
    const plan = buildCompareSlotPlan(CLEAN_MAIN_XML, INFLATED_REF_XML);
    assert.equal(plan.mainActiveWeaponSet, 1);
    const weaponEntry = plan.entries.find((e) => e.atomicWeaponPair);
    assert.ok(weaponEntry !== undefined, "Expected 1H+Focus vs 2H Staff to merge atomically");
    assert.equal(weaponEntry.slot, "Weapon 1 + Weapon 2");
    assert.deepEqual(weaponEntry.slots, ["Weapon 1", "Weapon 2"]);
    assert.equal(weaponEntry.replacements.length, 2);
    assert.ok(weaponEntry.replacements[0]?.itemText?.includes("Ashen Staff"));
    assert.equal(weaponEntry.replacements[1]?.itemText, null);
    // 4. Item-granted skill detection (`Grants Skill: Level 12 Firebolt`)
    assert.equal(weaponEntry.hasGrantedSkill, true);

    // 5. WS1/WS2 ownership: ref's Weapon 1 Swap is skipped when main activeWeaponSet=1
    assert.equal(plan.skippedInactiveWeaponSet.length, 1);
    assert.equal(plan.skippedInactiveWeaponSet[0]?.slot, "Weapon 1 Swap");
    assert.equal(plan.skippedInactiveWeaponSet[0]?.weaponSet, 2);
    assert.equal(plan.skippedInactiveWeaponSet[0]?.activeWeaponSet, 1);
    assert.equal(
      plan.entries.some((e) => e.slot.includes("Swap")),
      false,
    );

    // When main activeWeaponSet=2, Swap slots ARE evaluated and WS1 slots are skipped!
    const ws2MainXml = CLEAN_MAIN_XML.replace(
      '<ItemSet id="2" weaponSet="1">',
      '<ItemSet id="2" weaponSet="2">',
    );
    const ws2Plan = buildCompareSlotPlan(ws2MainXml, INFLATED_REF_XML);
    assert.equal(ws2Plan.mainActiveWeaponSet, 2);
    assert.ok(ws2Plan.entries.some((e) => e.slot === "Weapon 1 Swap"));
    assert.ok(ws2Plan.skippedInactiveWeaponSet.some((s) => s.slot === "Weapon 1"));

    // Same morphology (1H+Focus vs 1H+Focus) must NOT be paired so Wand and Focus rank independently.
    const sameMorphRef = INFLATED_REF_XML.replace(
      "Ashen Staff\nImplicits: 1\nGrants Skill: Level 12 Firebolt",
      "Siphoning Wand\nImplicits: 0",
    ).replace(
      '<Slot name="Weapon 1" itemId="10"/>',
      '<Slot name="Weapon 1" itemId="10"/><Slot name="Weapon 2" itemId="13"/>',
    );
    const sameMorphPlan = buildCompareSlotPlan(CLEAN_MAIN_XML, sameMorphRef);
    assert.equal(
      sameMorphPlan.entries.some((e) => e.atomicWeaponPair),
      false,
    );
    assert.equal(classifyWeaponHandKind("Item Class: Bows\nWarmonger Bow", "Warmonger Bow"), "bow");
    assert.equal(
      classifyWeaponHandKind("Rarity: RARE\nCross\nDyad Crossbow", "Dyad Crossbow"),
      "2h",
    );

    // 3. Unmet requirements parsing & ranking gate (never report unequipable BiS as -80% DPS in topGaps!)
    const bodyEntry = plan.entries.find((e) => e.slot === "Body Armour");
    assert.ok(bodyEntry !== undefined);
    const parsedReq = parseItemTextRequirements(bodyEntry.replacements[0]?.itemText ?? "");
    assert.deepEqual(parsedReq, { level: 90, str: 0, dex: 0, int: 212 });
    const unmet = computeFallbackUnmetRequirements(bodyEntry, 82, { Str: 90, Dex: 80, Int: 168 });
    assert.deepEqual(unmet, [
      { stat: "Level", required: 90, current: 82 },
      { stat: "Int", required: 212, current: 168 },
    ]);

    const ranked = rankCompareSlotGaps([
      {
        slot: "Body Armour",
        slots: ["Body Armour"],
        atomicWeaponPair: false,
        mainItemNames: ["Basic Robe"],
        refItemNames: ["Mirror Regalia"],
        evalMode: "calc_func",
        deltaDps: -80_000,
        deltaDpsPct: -80,
        deltaEhp: 2_000,
        deltaEhpPct: 18,
        impactScore: 9,
        equipable: false,
        unmetRequirements: unmet,
      },
      {
        slot: "Ring 1",
        slots: ["Ring 1"],
        atomicWeaponPair: false,
        mainItemNames: ["Iron Band"],
        refItemNames: ["Storm Loop"],
        evalMode: "calc_func",
        deltaDps: 8_000,
        deltaDpsPct: 8,
        deltaEhp: 500,
        deltaEhpPct: 5,
        impactScore: 10.5,
        equipable: true,
        unmetRequirements: [],
      },
    ]);
    assert.equal(ranked.topGaps.length, 1);
    assert.equal(ranked.topGaps[0]?.slot, "Ring 1");
    assert.equal(ranked.blockedByRequirements.length, 1);
    assert.equal(ranked.blockedByRequirements[0]?.slot, "Body Armour");
    assert.deepEqual(ranked.blockedByRequirements[0]?.unmetRequirements, unmet);
  });

  it("computes all 5 prereq diff dimensions plus [stale-pre-1.0-build] warning linkage", () => {
    const catalog = new Map<number, TreeNodeMeta>([
      [
        1,
        {
          nodeId: 1,
          name: "Sorceress Start",
          ascendancyName: "",
          isAscendancy: false,
          isClassStart: true,
          isAscendancyStart: false,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: false,
          isMastery: false,
        },
      ],
      [
        30,
        {
          nodeId: 30,
          name: "Stormweaver Node 1",
          ascendancyName: "Stormweaver",
          isAscendancy: true,
          isClassStart: false,
          isAscendancyStart: false,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: true,
          isMastery: false,
        },
      ],
      [
        60,
        {
          nodeId: 60,
          name: "Stormweaver Node 2",
          ascendancyName: "Stormweaver",
          isAscendancy: true,
          isClassStart: false,
          isAscendancyStart: false,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: true,
          isMastery: false,
        },
      ],
    ]);

    const prereq = computeComparePrereqDiff(CLEAN_MAIN_XML, INFLATED_REF_XML, { catalog });
    assert.equal(prereq.mainSkill.sameActiveSkill, true);
    assert.equal(prereq.mainSkill.levelDelta, 3);
    assert.equal(prereq.mainSkill.qualityDelta, 10);
    assert.equal(prereq.mainSkill.supportCountDelta, 1);
    assert.equal(prereq.mainSkill.commonSupports[0]?.name, "Controlled Destruction");
    assert.equal(prereq.mainSkill.commonSupports[0]?.levelDelta, 2);
    assert.equal(prereq.mainSkill.commonSupports[0]?.qualityDelta, 20);
    assert.equal(prereq.mainSkill.missingSupports[0]?.name, "Considered Casting");

    assert.deepEqual(prereq.progression.level, { main: 82, ref: 95, delta: 13 });
    assert.deepEqual(prereq.progression.passivePoints, { main: 2, ref: 4, delta: 2 });
    assert.deepEqual(prereq.progression.ascendancyPoints, {
      main: 1,
      ref: 2,
      delta: 1,
      known: true,
    });

    assert.equal(prereq.spirit.mainTotal, 120);
    assert.equal(prereq.spirit.mainUsed, 60);
    assert.equal(prereq.spirit.refTotal, 220);
    assert.equal(prereq.spirit.refUsed, 180);
    assert.equal(prereq.spirit.refReservedExceedsMainTotal, true);
    assert.equal(prereq.spirit.shortfallForRefSetup, 60);

    const utilByName = new Map(prereq.missingUtilityGroups.map((g) => [g.name, g]));
    assert.equal(utilByName.get("Conductivity")?.status, "disabled_in_main");
    assert.equal(utilByName.get("Conductivity")?.category, "curse_mark");
    assert.equal(utilByName.get("Archmage")?.status, "missing");
    assert.equal(utilByName.get("Archmage")?.category, "aura_buff");
    assert.equal(utilByName.get("Frost Bomb")?.category, "exposure_debuff");
    assert.equal(utilByName.has("Arctic Armour"), false); // disabled in ref
    assert.equal(utilByName.has("Default Attack"), false); // default attack filtered
    assert.equal(prereq.staleBuild.anyStale, false);

    // Legacy 0_5 tree + Patch 1.0 removed gem triggers [stale-pre-1.0-build]
    const staleRefXml = INFLATED_REF_XML.replace('treeVersion="1_0"', 'treeVersion="0_5"').replace(
      'nameSpec="Considered Casting"',
      'nameSpec="Brutus\' Brain"',
    );
    const stalePrereq = computeComparePrereqDiff(CLEAN_MAIN_XML, staleRefXml);
    assert.equal(stalePrereq.staleBuild.anyStale, true);
    assert.equal(stalePrereq.staleBuild.ref.isLegacyZeroXTree, true);
    assert.ok(stalePrereq.staleBuild.ref.removedGems.includes("Brutus' Brain"));
    assert.ok(stalePrereq.staleBuild.warnings.some((w) => w.includes("[stale-pre-1.0-build]")));
  });

  it("runs compareBuilds with normalizeConfig=true end-to-end against mock bridge with zero state drift", async () => {
    const { transport, calls } = createStatefulMockBridge({
      level: 82,
      xml: CLEAN_MAIN_XML,
      stats: {
        CombinedDPS: 100_000,
        TotalEHP: 10_000,
        Life: 2_200,
        Spirit: 120,
        SpiritUnreserved: 60,
        Str: 100,
        Dex: 100,
        Int: 168,
      },
    });
    const worker = createTransportWorkerAdapter(transport, { pobVersion: "0.27.0" });
    const res = await compareBuilds(worker, {
      refXml: INFLATED_REF_XML,
      normalizeConfig: true,
    });

    assert.equal(res.ok, true);
    assert.ok(res.configNormalization !== undefined);
    assert.equal(res.configNormalization.preset, "PinnacleSustained");
    assert.ok(res.slotAttribution !== undefined);
    assert.equal(res.slotAttribution.normalizedConfig, true);
    assert.ok(res.slotAttribution.topGaps.some((r) => r.atomicWeaponPair));
    assert.ok(res.slotAttribution.topGaps.some((r) => (r.carriedGrantedSkills?.length ?? 0) > 0));
    assert.ok(res.slotAttribution.blockedByRequirements.some((r) => r.slot === "Body Armour"));
    assert.equal(res.slotAttribution.skippedInactiveWeaponSet.length, 1);
    assert.equal(res.prereqDiff.mainSkill.levelDelta, 3);
    assert.ok(res.prereqDiff.missingUtilityGroups.some((g) => g.name === "Archmage"));
    assert.equal(
      calls.filter((c) => c.method === "eval_compare_slots").length,
      1,
      "Must evaluate all gear slots in a single eval_compare_slots call",
    );
  });

  it("parses item requirements in strict linear time on adversarial repetitive inputs without backtracking", () => {
    const valid = parseItemTextRequirements(
      [
        "Rarity: RARE",
        "Arcane Regalia",
        "Sacramental Robe",
        "Requires Level 84, 115 (unmet) Dex, 212 Int",
        "Requirements:",
        "Level: 84",
        "Str: 95",
        "Int: 212",
      ].join("\n"),
    );
    assert.deepEqual(valid, { level: 84, str: 95, dex: 115, int: 212 });

    const evilParens = `Requires ${"0(".repeat(20_000)} Int`;
    const evilClosedParens = `Requires ${"0(".repeat(20_000)}) foo`;
    const evilClosedWhitespace = `Requires ${"0(".repeat(20_000)})${" ".repeat(20_000)}foo`;
    const evilDigits = `Requires ${"0".repeat(50_000)} Str`;
    const startMs = performance.now();
    const r1 = parseItemTextRequirements(evilParens);
    const rClosed = parseItemTextRequirements(evilClosedParens);
    const rClosedWs = parseItemTextRequirements(evilClosedWhitespace);
    const r2 = parseItemTextRequirements(evilDigits);
    const elapsedMs = performance.now() - startMs;
    assert.deepEqual(r1, { level: 0, str: 0, dex: 0, int: 0 });
    assert.deepEqual(rClosed, { level: 0, str: 0, dex: 0, int: 0 });
    assert.deepEqual(rClosedWs, { level: 0, str: 0, dex: 0, int: 0 });
    assert.equal(r2.str, 0);
    assert.ok(
      elapsedMs < 300,
      `Expected strict O(n) linear-time parsing (<300ms vs >1000ms quadratic), took ${elapsedMs.toFixed(1)}ms`,
    );

    // Self-satisfying candidate (+50 Int on item requiring 212 Int) on a 168 Int character stays unmet
    const selfPadPlan = buildCompareSlotPlan(
      CLEAN_MAIN_XML,
      INFLATED_REF_XML.replace("+160 to maximum Life", "+50 to Intelligence\n+160 to maximum Life"),
    );
    const bodyEntry = selfPadPlan.entries.find((e) => e.slot === "Body Armour");
    assert.ok(bodyEntry !== undefined);
    const unmet = computeFallbackUnmetRequirements(bodyEntry, 92, { Str: 100, Dex: 100, Int: 168 });
    assert.deepEqual(unmet, [{ stat: "Int", required: 212, current: 168 }]);
  });

  it("classifies multi-active skill groups (Blasphemy + Conductivity, Cast on Critical + Comet) without mislabeling the second active gem as a support", () => {
    const mainXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="54447"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Arc" gemId="Metadata/Items/Gems/SkillGemArc" skillId="ArcPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" skillId="SupportControlledDestructionPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;

    const refXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="54447"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Arc" gemId="Metadata/Items/Gems/SkillGemArc" skillId="ArcPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Spark" gemId="Metadata/Items/Gems/SkillGemSpark" skillId="SparkPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" skillId="SupportControlledDestructionPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Curse Aura">
        <Gem nameSpec="Blasphemy" gemId="Metadata/Items/Gems/SkillGemBlasphemy" skillId="BlasphemyPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Conductivity" gemId="Metadata/Items/Gems/SkillGemConductivity" skillId="ConductivityPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Magnified Effect" gemId="Metadata/Items/Gems/SupportGemMagnifiedEffect" skillId="SupportMagnifiedEffectPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Meta Trigger">
        <Gem nameSpec="Cast on Critical" gemId="Metadata/Items/Gems/SkillGemCastOnCritical" skillId="CastOnCriticalPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Comet" gemId="Metadata/Items/Gems/SkillGemComet" skillId="CometPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Spell Echo" gemId="Metadata/Items/Gems/SupportGemSpellEcho" skillId="SupportSpellEchoPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    // Second active gem Spark in main group must NOT pollute missingSupports or support counts
    assert.equal(prereq.mainSkill.refSupportCount, 1);
    assert.equal(prereq.mainSkill.missingSupports.length, 0);
    assert.equal(prereq.mainSkill.commonSupports.length, 1);

    // Both Conductivity (under Blasphemy) and Comet (under Cast on Critical) must be detected as missing active utility skills
    const missingNames = new Set(prereq.missingUtilityGroups.map((g) => g.name));
    assert.ok(missingNames.has("Blasphemy"), "Expected Blasphemy in missingUtilityGroups");
    assert.ok(missingNames.has("Conductivity"), "Expected Conductivity in missingUtilityGroups");
    assert.ok(
      missingNames.has("Cast on Critical"),
      "Expected Cast on Critical in missingUtilityGroups",
    );
    assert.ok(missingNames.has("Comet"), "Expected Comet in missingUtilityGroups");
    assert.equal(missingNames.has("Magnified Effect"), false);
    assert.equal(missingNames.has("Spell Echo"), false);
  });

  it("classifies save_xml-style 2H/Bow bases without Item Class headers, strips nested <ModRange/>, and never defaults unknown bases to 1h", () => {
    const cases: ReadonlyArray<readonly [string, "2h" | "bow"]> = [
      ["Claymore", "2h"],
      ["Shortbow", "bow"],
      ["Greatmace", "2h"],
      ["Light Halberd", "2h"],
      ["Trarthan Cannon", "2h"],
    ];

    const wandFocusXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Spark Branch
Attuned Wand
Implicits: 0
40% increased Spell Damage
<ModRange range="0.5" id="1"/>
</Item>
    <Item id="2">Rarity: RARE
Ward Lens
Crystal Focus
Implicits: 0
+60 to maximum Energy Shield
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 2" itemId="2"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

    const wandSnap = parseActiveItemSetSnapshot(wandFocusXml);
    const parsedWandRaw = wandSnap.slotItemByName.get("Weapon 1")?.raw ?? "";
    assert.equal(
      parsedWandRaw.includes("<ModRange"),
      false,
      "Nested <ModRange/> child tags must be stripped from item raw text",
    );

    for (const [baseName, expectedKind] of cases) {
      const raw = `Rarity: RARE\nTest Relic\n${baseName}\nImplicits: 0\n+50 to maximum Life`;
      assert.equal(classifyWeaponHandKind(raw, baseName), expectedKind, baseName);

      const twoHandXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Items activeItemSet="1">
    <Item id="1">${raw}</Item>
    <ItemSet id="1" weaponSet="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>
  </Items>
</PathOfBuilding2>`;

      const fwd = buildCompareSlotPlan(wandFocusXml, twoHandXml);
      assert.equal(fwd.entries.length, 1, `fwd ${baseName}`);
      assert.equal(fwd.entries[0]?.atomicWeaponPair, true, `fwd atomic ${baseName}`);
      assert.equal(fwd.entries[0]?.slot, "Weapon 1 + Weapon 2");

      const rev = buildCompareSlotPlan(twoHandXml, wandFocusXml);
      assert.equal(rev.entries.length, 1, `rev ${baseName}`);
      assert.equal(rev.entries[0]?.atomicWeaponPair, true, `rev atomic ${baseName}`);
      assert.equal(rev.entries[0]?.slot, "Weapon 1 + Weapon 2");
    }

    assert.equal(
      classifyWeaponHandKind(
        "Rarity: RARE\nFuture Relic\nUnseen Mythic Blade\nImplicits: 0",
        "Unseen Mythic Blade",
      ),
      "unknown",
    );

    // Degraded empty baseHandKindMap: Bow+Quiver vs Wand+Focus (both unknown, both W1 & W2 changed)
    // must conservatively merge into a single atomicWeaponPair instead of cross-mixing Bow+Focus / Wand+Quiver.
    const bowQuiverXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE\nGale Arc\nShortbow\nImplicits: 0\n120% increased Physical Damage</Item>
    <Item id="2">Rarity: RARE\nSharp Fletching\nVisceral Quiver\nImplicits: 0\n+40 to maximum Life</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 2" itemId="2"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;
    const degradedPlan = buildCompareSlotPlan(bowQuiverXml, wandFocusXml, {
      baseHandKindMap: new Map(),
    });
    assert.equal(degradedPlan.entries.length, 1);
    assert.equal(degradedPlan.entries[0]?.atomicWeaponPair, true);
    assert.equal(degradedPlan.entries[0]?.slot, "Weapon 1 + Weapon 2");
  });

  it('skips removed="true" historical skill groups and keeps SkillGemSupportingFire as an active skill', () => {
    const mainXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Mercenary" ascendClassName="Tactician" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="9" ascendClassId="1" nodes="50986"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Explosive Shot" gemId="Metadata/Items/Gems/SkillGemExplosiveShot" skillId="ExplosiveShotPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" removed="true" mainActiveSkill="1" label="Removed Historical">
        <Gem nameSpec="Conductivity" gemId="Metadata/Items/Gems/SkillGemConductivity" skillId="ConductivityPlayer" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Brutus' Brain" gemId="Metadata/Items/Gems/SupportGemBrutusBrain" skillId="SupportBrutusBrainPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;

    const refXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Mercenary" ascendClassName="Tactician" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="9" ascendClassId="1" nodes="50986"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Explosive Shot" gemId="Metadata/Items/Gems/SkillGemExplosiveShot" skillId="ExplosiveShotPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Supporting Fire Group">
        <Gem nameSpec="Supporting Fire" gemId="Metadata/Items/Gems/SkillGemSupportingFire" skillId="SupportingFirePlayer" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Active Conductivity">
        <Gem nameSpec="Conductivity" gemId="Metadata/Items/Gems/SkillGemConductivity" skillId="ConductivityPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" removed="true" mainActiveSkill="1" label="Removed Ref Ghost">
        <Gem nameSpec="Archmage" gemId="Metadata/Items/Gems/SkillGemArchmage" skillId="ArchmagePlayer" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Brutus' Brain" gemId="Metadata/Items/Gems/SupportGemBrutusBrain" skillId="SupportBrutusBrainPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    const missingMap = new Map(prereq.missingUtilityGroups.map((g) => [g.name, g]));
    assert.ok(
      missingMap.has("Supporting Fire"),
      "Expected Supporting Fire as missing active skill",
    );
    assert.equal(missingMap.get("Conductivity")?.status, "missing");
    assert.equal(missingMap.has("Archmage"), false);
    assert.equal(prereq.staleBuild.anyStale, false);
  });

  it("classifies split shield subtypes (Targe, Tower Shield, Crest Shield, Buckler) and Quarterstaff via Item Class and base lookup", () => {
    assert.equal(
      classifyWeaponHandKind(
        "Item Class: Targes\nRarity: RARE\nTest\nHardwood Targe",
        "Hardwood Targe",
      ),
      "offhand",
    );
    assert.equal(
      classifyWeaponHandKind(
        "Item Class: Tower Shields\nRarity: RARE\nTest\nSplintered Tower Shield",
        "Splintered Tower Shield",
      ),
      "offhand",
    );
    assert.equal(
      classifyWeaponHandKind(
        "Item Class: Crest Shields\nRarity: RARE\nTest\nBlazon Crest Shield",
        "Blazon Crest Shield",
      ),
      "offhand",
    );
    assert.equal(
      classifyWeaponHandKind(
        "Item Class: Bucklers\nRarity: RARE\nTest\nLeather Buckler",
        "Leather Buckler",
      ),
      "offhand",
    );
    assert.equal(
      classifyWeaponHandKind(
        "Item Class: Quarterstaves\nRarity: RARE\nTest\nWrapped Quarterstaff",
        "Wrapped Quarterstaff",
      ),
      "2h",
    );
    assert.equal(
      classifyWeaponHandKind("Rarity: RARE\nTest\nHardwood Targe\nImplicits: 0", "Hardwood Targe"),
      "offhand",
    );
    assert.equal(
      classifyWeaponHandKind(
        "Rarity: RARE\nTest\nSplintered Tower Shield\nImplicits: 0",
        "Splintered Tower Shield",
      ),
      "offhand",
    );
    assert.equal(
      classifyWeaponHandKind(
        "Rarity: RARE\nTest\nBlazon Crest Shield\nImplicits: 0",
        "Blazon Crest Shield",
      ),
      "offhand",
    );
  });

  it("strips removed <Skill> blocks cleanly when <Skills> open tag contains literal '>' inside an attribute", () => {
    const mainWithRemoved = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,10"/></Tree>
  <Skills note="Act 1 -> 2" activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc">
        <Gem nameSpec="Arc" skillId="ArcPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="false" removed="true" label="Old Removed">
        <Gem nameSpec="Grim Feast" skillId="GrimFeastPlayer" level="1" quality="0" enabled="false"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
</PathOfBuilding2>`;

    const prereq = computeComparePrereqDiff(mainWithRemoved, CLEAN_MAIN_XML);
    assert.equal(prereq.staleBuild.main.isStale, false);
    assert.equal(prereq.mainSkill.mainActiveName, "Arc");
  });
});
