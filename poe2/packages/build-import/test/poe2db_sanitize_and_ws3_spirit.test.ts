// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isRecord,
  readOptionalBoolean,
  readOptionalNumber,
  xmlToShareCode,
} from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import {
  applyPostLoadFixups,
  type FixupBridgeCaller,
} from "../src/build_import/fixups/post_load.js";
import { detectAndFix2401Spirit } from "../src/build_import/fixups/spirit_fixup.js";
import { sanitizePoe2DbImportedXml } from "../src/build_import/poe2db_sanitize.js";
import { resolvePoe2BuildSource } from "../src/build_import/resolver.js";

const DIRTY_POE2DB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build level="96" targetVersion="0_1" mainSocketGroup="1" className="Witch" ascendClassName="Infernalist"/>
\t<Tree activeSpec="1">
\t\t<Spec treeVersion="1_0" nodes="1,2"/>
\t</Tree>
\t<Skills activeSkillSet="1">
\t\t<SkillSet id="1">
\t\t\t<Skill enabled="true" slot="Weapon 1" source="Item:1:Storm Wand">
\t\t\t\t<Gem skillId="SupportElementalDischarge" gemId="Metadata/Items/Gems/SupportGemElementalDischarge" nameSpec="Elemental Discharge" level="20"/>
\t\t\t</Skill>
\t\t\t<Skill enabled="true">
\t\t\t\t<Gem skillId="FrostflamePlayer" gemId="Metadata/Items/Gems/SkillGemFrostflame" nameSpec="Frostflame" level="20"/>
\t\t\t\t<Gem skillId="SupportArcaneTempo" gemId="Metadata/Items/Gems/SupportGemArcaneTempo" nameSpec="Arcane Tempo" level="20"/>
\t\t\t\t<Gem skillId="SupportControlledDestruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" nameSpec="Controlled Destruction" level="20"/>
\t\t\t</Skill>
\t\t\t<Skill enabled="true">
\t\t\t\t<Gem skillId="StormCasterPlayer" gemId="Metadata/Items/Gems/SkillGemStormCaster" nameSpec="Storm Caster" level="20"/>
\t\t\t\t<Gem skillId="SupportConcentratedEffect" gemId="Metadata/Items/Gems/SupportGemConcentratedEffect" nameSpec="Concentrated Effect" level="20"/>
\t\t\t</Skill>
\t\t\t<Skill enabled="true">
\t\t\t\t<Gem skillId="PyromanticPactPlayer" gemId="Metadata/Items/Gems/SkillGemPyromanticPact" nameSpec="Pyromantic Pact" level="1"/>
\t\t\t</Skill>
\t\t\t<Skill enabled="true" source="Tree:55110">
\t\t\t\t<Gem skillId="PyromanticPactPlayer" gemId="Metadata/Items/Gems/SkillGemPyromanticPact" nameSpec="Pyromantic Pact" level="1"/>
\t\t\t</Skill>
\t\t\t<Skill enabled="true" slot="Weapon 1" source="Item:1:Storm Wand">
\t\t\t\t<Gem skillId="FrostflamePlayer" gemId="Metadata/Items/Gems/SkillGemFrostflame" nameSpec="Frostflame" level="20"/>
\t\t\t</Skill>
\t\t\t<Skill enabled="true" slot="Weapon 2" source="Item:2:Storm Focus">
\t\t\t\t<Gem skillId="StormCasterPlayer" gemId="Metadata/Items/Gems/SkillGemStormCaster" nameSpec="Storm Caster" level="20"/>
\t\t\t</Skill>
\t\t</SkillSet>
\t</Skills>
\t<Items activeItemSet="1">
\t\t<Item id="1">
Rarity: RARE
Storm Wand
Attuned Wand
Rune: Frostflame
Rune: Iron Rune
+20 to Intelligence
\t\t</Item>
\t\t<Item id="2">
Rarity: RARE
Storm Focus
Antler Focus
+30 to Maximum Energy Shield
\t\t</Item>
\t\t<ItemSet id="1">
\t\t\t<Slot name="Weapon 1" itemId="1"/>
\t\t\t<Slot name="Weapon 2" itemId="2"/>
\t\t</ItemSet>
\t</Items>
</PathOfBuilding2>
`;

function readSelectedMainSkillIdentity(xml: string): {
  readonly mainSocketGroup: number;
  readonly firstGemName: string | null;
} {
  const mainMatch = /<Build\b[^>]*\bmainSocketGroup="(\d+)"/i.exec(xml);
  const mainSocketGroup = mainMatch?.[1] !== undefined ? Number.parseInt(mainMatch[1], 10) : 1;
  const activeSetId = /<Skills\b[^>]*\bactiveSkillSet="([^"]+)"/i.exec(xml)?.[1] ?? "1";
  const setRx = /<SkillSet\b([^>]*)>([\s\S]*?)<\/SkillSet>/gi;
  let activeBody = "";
  let firstBody = "";
  let m = setRx.exec(xml);
  while (m !== null) {
    const body = m[2] ?? "";
    if (firstBody.length === 0) {
      firstBody = body;
    }
    const id = /\bid="([^"]+)"/i.exec(m[1] ?? "")?.[1];
    if (id === activeSetId) {
      activeBody = body;
      break;
    }
    m = setRx.exec(xml);
  }
  const targetBody = activeBody.length > 0 ? activeBody : firstBody;
  const skillBodies = [...targetBody.matchAll(/<Skill\b[^>]*>([\s\S]*?)<\/Skill>/gi)].map(
    (s) => s[1] ?? "",
  );
  const selectedBody = skillBodies[mainSocketGroup - 1] ?? "";
  const firstGemName = /<Gem\b[^>]*\bnameSpec="([^"]+)"/i.exec(selectedBody)?.[1] ?? null;
  return { mainSocketGroup, firstGemName };
}

function assertXmlTagsBalanced(xml: string): void {
  const stripped = xml.replace(/<\?xml[\s\S]*?\?>/gi, "");
  const stack: string[] = [];
  const tagRe = /<(\/?)([A-Za-z][A-Za-z0-9_-]*)\b([^>]*?)(\/?)>/g;
  let m = tagRe.exec(stripped);
  while (m !== null) {
    const isClose = m[1] === "/";
    const tagName = m[2] ?? "";
    const isSelfClosing = m[4] === "/";
    if (isClose) {
      const top = stack.pop();
      assert.equal(top, tagName, `Mismatched closing tag </${tagName}> (expected </${top ?? ""}>)`);
    } else if (!isSelfClosing) {
      stack.push(tagName);
    }
    m = tagRe.exec(stripped);
  }
  assert.deepEqual(stack, [], `Unclosed XML tags remaining: ${stack.join(", ")}`);
}

describe("poe2db XML duplicate group, decoupled support, and bogus rune sanitization", () => {
  it("merges duplicate unsourced/sourced skill pairs, removes decoupled item support group, and strips non-rune active-skill Rune lines", () => {
    const res = sanitizePoe2DbImportedXml(DIRTY_POE2DB_XML);

    assert.equal(res.changed, true);
    assert.ok(res.warnings.some((w) => w.includes("[poe2db-import]") && w.includes("duplicate")));
    assert.ok(res.warnings.some((w) => w.includes("[poe2db-import]") && w.includes("decoupled")));
    assert.ok(res.warnings.some((w) => w.includes("[poe2db-import]") && w.includes("Frostflame")));

    // Duplicate pairs collapsed: each active skill appears once, supports preserved on sourced groups.
    const frostflameSkills = res.xml.match(/nameSpec="Frostflame"/g) ?? [];
    const stormCasterSkills = res.xml.match(/nameSpec="Storm Caster"/g) ?? [];
    const pactSkills = res.xml.match(/nameSpec="Pyromantic Pact"/g) ?? [];
    assert.equal(frostflameSkills.length, 1);
    assert.equal(stormCasterSkills.length, 1);
    assert.equal(pactSkills.length, 1);

    const frostflameBlock =
      /<Skill[^>]*slot="Weapon 1"[^>]*source="Item:1:Storm Wand"[^>]*>([\s\S]*?)<\/Skill>/.exec(
        res.xml,
      )?.[1] ?? "";
    assert.ok(frostflameBlock.includes('nameSpec="Arcane Tempo"'));
    assert.ok(frostflameBlock.includes('nameSpec="Controlled Destruction"'));

    const stormCasterBlock =
      /<Skill[^>]*slot="Weapon 2"[^>]*source="Item:2:Storm Focus"[^>]*>([\s\S]*?)<\/Skill>/.exec(
        res.xml,
      )?.[1] ?? "";
    assert.ok(stormCasterBlock.includes('nameSpec="Concentrated Effect"'));

    // Decoupled support-only group removed.
    assert.equal(res.xml.includes('nameSpec="Elemental Discharge"'), false);

    // Bogus `Rune: Frostflame` stripped while real `Rune: Iron Rune` kept.
    assert.equal(res.xml.includes("Rune: Frostflame"), false);
    assert.ok(res.xml.includes("Rune: Iron Rune"));

    // Original mainSocketGroup="1" pointed to removed decoupled support on Item:1:Storm Wand -> remapped to Frostflame.
    const selected = readSelectedMainSkillIdentity(res.xml);
    assert.equal(selected.mainSocketGroup, 2);
    assert.equal(selected.firstGemName, "Frostflame");
    assertXmlTagsBalanced(res.xml);
  });

  it("remaps Build.mainSocketGroup to preserve selected skill identity across deduplication, deletion, and active SkillSet", () => {
    // Unsourced duplicate Frostflame (#2) -> merged into sourced Frostflame (#6 -> new #2)
    const xmlMain2 = DIRTY_POE2DB_XML.replace('mainSocketGroup="1"', 'mainSocketGroup="2"');
    const res2 = sanitizePoe2DbImportedXml(xmlMain2);
    assert.deepEqual(readSelectedMainSkillIdentity(res2.xml), {
      mainSocketGroup: 2,
      firstGemName: "Frostflame",
    });

    // Unsourced duplicate Storm Caster (#3) -> merged into sourced Storm Caster (#7 -> new #3)
    const xmlMain3 = DIRTY_POE2DB_XML.replace('mainSocketGroup="1"', 'mainSocketGroup="3"');
    const res3 = sanitizePoe2DbImportedXml(xmlMain3);
    assert.deepEqual(readSelectedMainSkillIdentity(res3.xml), {
      mainSocketGroup: 3,
      firstGemName: "Storm Caster",
    });

    // Kept sourced Pyromantic Pact (#5 -> new #1)
    const xmlMain5 = DIRTY_POE2DB_XML.replace('mainSocketGroup="1"', 'mainSocketGroup="5"');
    const res5 = sanitizePoe2DbImportedXml(xmlMain5);
    assert.deepEqual(readSelectedMainSkillIdentity(res5.xml), {
      mainSocketGroup: 1,
      firstGemName: "Pyromantic Pact",
    });

    // Multi-SkillSet: activeSkillSet="2" must drive Build.mainSocketGroup remapping, not SkillSet 1.
    const multiSetXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build level="92" targetVersion="0_1" mainSocketGroup="2" className="Witch"/>
\t<Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,2"/></Tree>
\t<Skills activeSkillSet="2">
\t\t<SkillSet id="1">
\t\t\t<Skill enabled="true"><Gem skillId="SparkPlayer" nameSpec="Spark" level="20"/></Skill>
\t\t</SkillSet>
\t\t<SkillSet id="2">
\t\t\t<Skill enabled="true" slot="Weapon 1" source="Item:9:Other"><Gem skillId="SupportElementalDischarge" nameSpec="Elemental Discharge" level="20"/></Skill>
\t\t\t<Skill enabled="true"><Gem skillId="FrostflamePlayer" nameSpec="Frostflame" level="20"/><Gem skillId="SupportArcaneTempo" nameSpec="Arcane Tempo" level="20"/></Skill>
\t\t\t<Skill enabled="true"><Gem skillId="CometPlayer" nameSpec="Comet" level="20"/></Skill>
\t\t\t<Skill enabled="true" slot="Weapon 1" source="Item:1:Wand"><Gem skillId="FrostflamePlayer" nameSpec="Frostflame" level="20"/></Skill>
\t\t</SkillSet>
\t</Skills>
</PathOfBuilding2>`;
    const multiRes = sanitizePoe2DbImportedXml(multiSetXml);
    // In SkillSet 2: #1 dropped (decoupled), #2 Frostflame merged into #4 -> kept order is [Comet (#1), Frostflame (#2)].
    assert.deepEqual(readSelectedMainSkillIdentity(multiRes.xml), {
      mainSocketGroup: 2,
      firstGemName: "Frostflame",
    });

    // If mainSocketGroup pointed to Comet (#3 in SkillSet 2), it shifts cleanly to #1 after #1 and #2 are removed.
    const multiCometRes = sanitizePoe2DbImportedXml(
      multiSetXml.replace('mainSocketGroup="2"', 'mainSocketGroup="3"'),
    );
    assert.deepEqual(readSelectedMainSkillIdentity(multiCometRes.xml), {
      mainSocketGroup: 1,
      firstGemName: "Comet",
    });
  });

  it("clones full paired <Gem> elements including child nodes and produces well-formed balanced XML", () => {
    const pairedGemXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build level="95" targetVersion="0_1" mainSocketGroup="1" className="Witch"/>
\t<Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,2"/></Tree>
\t<Skills activeSkillSet="1">
\t\t<SkillSet id="1">
\t\t\t<Skill enabled="true">
\t\t\t\t<Gem skillId="FrostflamePlayer" gemId="Metadata/Items/Gems/SkillGemFrostflame" nameSpec="Frostflame" level="20"/>
\t\t\t\t<Gem skillId="SupportArcaneTempo" gemId="Metadata/Items/Gems/SupportGemArcaneTempo" nameSpec="Arcane Tempo" level="20">
\t\t\t\t\t<StatSetIndex value="1"/>
\t\t\t\t</Gem>
\t\t\t\t<Gem skillId="SupportControlledDestruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" nameSpec="Controlled Destruction" level="20"/>
\t\t\t</Skill>
\t\t\t<Skill enabled="true" slot="Weapon 1" source="Item:1:Storm Wand">
\t\t\t\t<Gem skillId="FrostflamePlayer" gemId="Metadata/Items/Gems/SkillGemFrostflame" nameSpec="Frostflame" level="20"/>
\t\t\t</Skill>
\t\t</SkillSet>
\t</Skills>
</PathOfBuilding2>`;

    const res = sanitizePoe2DbImportedXml(pairedGemXml);
    assert.equal(res.changed, true);
    assertXmlTagsBalanced(res.xml);
    assert.doesNotThrow(() => validateBuildXml(res.xml, { expectedGame: "poe2" }));

    const mergedSkill =
      /<Skill[^>]*slot="Weapon 1"[^>]*source="Item:1:Storm Wand"[^>]*>([\s\S]*?)<\/Skill>/.exec(
        res.xml,
      )?.[1] ?? "";
    assert.ok(mergedSkill.includes('nameSpec="Arcane Tempo"'));
    assert.ok(mergedSkill.includes('<StatSetIndex value="1"/>'));
    assert.ok(mergedSkill.includes("</Gem>"));
    assert.ok(mergedSkill.includes('nameSpec="Controlled Destruction"'));
    assert.deepEqual(readSelectedMainSkillIdentity(res.xml), {
      mainSocketGroup: 1,
      firstGemName: "Frostflame",
    });
  });

  it("runs automatically during resolvePoe2BuildSource for poe2db.tw/cn/pob/* URLs", async () => {
    const shareCode = xmlToShareCode(DIRTY_POE2DB_XML);
    const resolved = await resolvePoe2BuildSource("https://poe2db.tw/cn/pob/cOQC1jYAAy", {
      textFetcher: async () => shareCode,
    });

    assert.equal(resolved.sourceKind, "poe2db_url");
    assert.equal(resolved.xml.includes("Rune: Frostflame"), false);
    assert.ok(resolved.xml.includes("Rune: Iron Rune"));
    assert.ok(resolved.warnings.some((w) => w.includes("[poe2db-import]")));
  });
});

describe("detectAndFix2401Spirit symmetric 3-way Weapon Set 1/2/3 handling", () => {
  function createMockSpiritWorker(params: {
    readonly activeWeaponSet: 1 | 2 | 3;
    readonly spiritTotal?: number;
    readonly initialUnreserved?: number;
    readonly skillWeaponSets: readonly Readonly<Record<string, unknown>>[];
    readonly groups: readonly Readonly<Record<string, unknown>>[];
    readonly spiritBreakdownEntries?: readonly Readonly<Record<string, unknown>>[];
    readonly spiritReleaseByGroup?: Readonly<Record<number, number>>;
    readonly failStatsCheckAfterToggle?: boolean;
    readonly failRollbackEnable?: boolean;
  }): {
    readonly worker: FixupBridgeCaller;
    readonly toggled: Array<Record<string, unknown>>;
    readonly finalEnabled: Map<number, boolean>;
    readonly calls: Array<{ readonly method: string; readonly args: Record<string, unknown> }>;
  } {
    const toggled: Array<Record<string, unknown>> = [];
    const calls: Array<{ readonly method: string; readonly args: Record<string, unknown> }> = [];
    const finalEnabled = new Map<number, boolean>();
    for (let i = 0; i < params.skillWeaponSets.length; i += 1) {
      finalEnabled.set(i + 1, params.skillWeaponSets[i]?.enabled === true);
    }
    const spiritTotal = params.spiritTotal ?? 120;
    let unreserved = params.initialUnreserved ?? -60;
    let sawSetGroup = false;

    const worker: FixupBridgeCaller = {
      caps: { deepAuditProbe: true },
      async call(method, args) {
        const argRec = isRecord(args) ? args : {};
        calls.push({ method, args: { ...argRec } });
        if (method === "get_stats") {
          if (sawSetGroup && params.failStatsCheckAfterToggle === true) {
            throw new Error("simulated get_stats failure during spirit re-check");
          }
          return { stats: { Spirit: spiritTotal, SpiritUnreserved: unreserved } };
        }
        if (method === "get_weapon_set_state") {
          return {
            activeWeaponSet: params.activeWeaponSet,
            useSecondWeaponSet: params.activeWeaponSet === 2,
            skillWeaponSets: params.skillWeaponSets,
          };
        }
        if (method === "list_skills") {
          return { groups: params.groups };
        }
        if (method === "get_spirit_breakdown") {
          if (params.spiritBreakdownEntries !== undefined) {
            return {
              spiritTotal,
              spiritUnreserved: unreserved,
              entries: params.spiritBreakdownEntries,
            };
          }
          return {};
        }
        if (method === "set_group") {
          sawSetGroup = true;
          toggled.push({ ...argRec });
          const idx = readOptionalNumber(argRec, "index") ?? -1;
          const enabled = readOptionalBoolean(argRec, "enabled") === true;
          if (enabled && params.failRollbackEnable === true) {
            throw new Error(`simulated set_group rollback failure on group #${idx}`);
          }
          const prevEnabled = finalEnabled.get(idx) ?? true;
          finalEnabled.set(idx, enabled);
          const delta = params.spiritReleaseByGroup?.[idx] ?? 0;
          if (prevEnabled && !enabled) {
            unreserved += delta;
          } else if (!prevEnabled && enabled) {
            unreserved -= delta;
          }
          return { ok: true };
        }
        return {};
      },
    };
    return { worker, toggled, finalEnabled, calls };
  }

  it("preserves active Weapon Set 3 spirit skills and normal WS1/WS2 attacks while disabling only reserving off-set auras", async () => {
    const { worker, toggled, finalEnabled } = createMockSpiritWorker({
      activeWeaponSet: 3,
      initialUnreserved: -60,
      skillWeaponSets: [
        { enabled: true, label: "WS1 Normal Attack", set1: true, set2: false, set3: false },
        { enabled: true, label: "WS1 Aura", set1: true, set2: false, set3: false },
        { enabled: true, label: "WS2 Normal Attack", set1: false, set2: true, set3: false },
        { enabled: true, label: "WS2 Aura", set1: false, set2: true, set3: false },
        { enabled: true, label: "WS3 Set3 Aura", set1: false, set2: false, set3: true },
        { enabled: true, label: "WS3 Swap2 Aura", set1: true, set2: true, set3: true },
      ],
      groups: [
        { slot: "Weapon 1", label: "Lightning Arrow" },
        { slot: "Weapon 1", label: "Herald of Ice" },
        { slot: "Weapon 1 Swap", label: "Ice Shot" },
        { slot: "Weapon 1 Swap", label: "Wind Dancer" },
        { slot: "Weapon 1 Set 3", label: "Archmage" },
        { slot: "Weapon 1 Swap 2", label: "Grim Feast" },
      ],
      spiritBreakdownEntries: [
        { groupIndex: 2, name: "Herald of Ice", totalGroupReservedFlat: 30 },
        { groupIndex: 4, name: "Wind Dancer", totalGroupReservedFlat: 30 },
        { groupIndex: 5, name: "Archmage", totalGroupReservedFlat: 60 },
        { groupIndex: 6, name: "Grim Feast", totalGroupReservedFlat: 30 },
      ],
      spiritReleaseByGroup: { 2: 30, 4: 30 },
    });

    const result = await detectAndFix2401Spirit(worker, true);
    assert.deepEqual(
      toggled.map((t) => ({ index: t.index, enabled: t.enabled })),
      [
        { index: 2, enabled: false },
        { index: 4, enabled: false },
      ],
    );
    // Normal attacks on WS1 (#1) and WS2 (#3) and active WS3 auras (#5, #6) stay enabled.
    assert.equal(finalEnabled.get(1), true);
    assert.equal(finalEnabled.get(2), false);
    assert.equal(finalEnabled.get(3), true);
    assert.equal(finalEnabled.get(4), false);
    assert.equal(finalEnabled.get(5), true);
    assert.equal(finalEnabled.get(6), true);
    assert.equal(result.fixups.length, 1);
    assert.equal(result.fixups[0]?.autoFixed, true);
    assert.equal(result.fixups[0]?.spiritUnreservedAfter, 0);
    assert.ok(result.warnings.some((w) => w.includes("[#2401]") && w.includes("-60 -> 0")));
  });

  it("disables off-set Weapon Set 3 reserving groups when activeWeaponSet is 1", async () => {
    const { worker, toggled } = createMockSpiritWorker({
      activeWeaponSet: 1,
      initialUnreserved: -60,
      skillWeaponSets: [
        { enabled: true, label: "WS1 Active", set1: true, set2: false, set3: false },
        {
          enabled: true,
          label: "WS3 Only Global",
          set1: true,
          set2: true,
          set3: true,
          gem1EnableGlobal1: false,
          gem1EnableGlobal2: false,
          gem1EnableGlobal3: true,
        },
        { enabled: true, label: "WS3 Swap2 Slot", set1: true, set2: true, set3: true },
      ],
      groups: [
        { slot: "Weapon 1" },
        { slot: "" },
        { slot: "Weapon 2 Swap 2", spiritReservationFlat: 30 },
      ],
      spiritReleaseByGroup: { 2: 30, 3: 30 },
    });

    const result = await detectAndFix2401Spirit(worker, true);
    assert.deepEqual(
      toggled.map((t) => ({ index: t.index, enabled: t.enabled })),
      [
        { index: 2, enabled: false },
        { index: 3, enabled: false },
      ],
    );
    assert.equal(result.fixups[0]?.autoFixed, true);
  });

  it("rolls back candidates that do not improve SpiritUnreserved and does not record autoFixed", async () => {
    const { worker, toggled, finalEnabled } = createMockSpiritWorker({
      activeWeaponSet: 3,
      initialUnreserved: -60,
      skillWeaponSets: [
        { enabled: true, label: "WS1 Fake Aura", set1: true, set2: false, set3: false },
      ],
      groups: [{ slot: "Weapon 1", spiritReservationFlat: 30 }],
      spiritReleaseByGroup: { 1: 0 },
    });

    const result = await detectAndFix2401Spirit(worker, true);
    assert.deepEqual(
      toggled.map((t) => ({ index: t.index, enabled: t.enabled })),
      [
        { index: 1, enabled: false },
        { index: 1, enabled: true },
      ],
    );
    assert.equal(finalEnabled.get(1), true);
    assert.equal(result.fixups[0]?.autoFixed, false);
    assert.equal(result.fixups[0]?.issue, "spirit_negative_active_set");
    assert.equal(
      result.warnings.some((w) => w.includes("[#2401] Disabled")),
      false,
    );
  });

  it("rolls back immediately when follow-up get_stats fails during re-check", async () => {
    const { worker, toggled, finalEnabled } = createMockSpiritWorker({
      activeWeaponSet: 3,
      initialUnreserved: -60,
      skillWeaponSets: [{ enabled: true, label: "WS1 Aura", set1: true, set2: false, set3: false }],
      groups: [{ slot: "Weapon 1", label: "Herald of Ice" }],
      spiritBreakdownEntries: [
        { groupIndex: 1, name: "Herald of Ice", totalGroupReservedFlat: 30 },
      ],
      spiritReleaseByGroup: { 1: 30 },
      failStatsCheckAfterToggle: true,
    });

    const result = await detectAndFix2401Spirit(worker, true);
    assert.deepEqual(
      toggled.map((t) => ({ index: t.index, enabled: t.enabled })),
      [
        { index: 1, enabled: false },
        { index: 1, enabled: true },
      ],
    );
    assert.equal(finalEnabled.get(1), true);
    assert.equal(result.fixups[0]?.autoFixed, false);
    assert.equal(
      result.warnings.some((w) => w.includes("[#2401] Disabled")),
      false,
    );
  });

  it("preserves non-spirit WS1 attack skills end-to-end inside applyPostLoadFixups on WS3 builds", async () => {
    const { worker, finalEnabled } = createMockSpiritWorker({
      activeWeaponSet: 3,
      initialUnreserved: -30,
      skillWeaponSets: [
        { enabled: true, label: "WS1 Attack", set1: true, set2: false, set3: false },
        { enabled: true, label: "WS1 Aura", set1: true, set2: false, set3: false },
      ],
      groups: [
        { slot: "Weapon 1", label: "Mace Strike" },
        { slot: "Weapon 1", label: "Herald of Ash" },
      ],
      spiritBreakdownEntries: [
        { groupIndex: 2, name: "Herald of Ash", totalGroupReservedFlat: 30 },
      ],
      spiritReleaseByGroup: { 2: 30 },
    });

    const postRes = await applyPostLoadFixups(worker, { autoFix: true });
    assert.equal(finalEnabled.get(1), true);
    assert.equal(finalEnabled.get(2), false);
    assert.ok(postRes.fixups.some((f) => f.issue === "#2401" && f.autoFixed === true));
  });

  it("aborts probing, omits from restoredGroups, flags dirty state, and never reuses stale savedXml when rollback set_group fails", async () => {
    const staleXml = '<PathOfBuilding2><Build level="90" className="Witch"/></PathOfBuilding2>';
    const { worker, toggled, finalEnabled, calls } = createMockSpiritWorker({
      activeWeaponSet: 3,
      initialUnreserved: -60,
      skillWeaponSets: [
        { enabled: true, label: "WS1 Aura A", set1: true, set2: false, set3: false },
        { enabled: true, label: "WS2 Aura B", set1: false, set2: true, set3: false },
      ],
      groups: [
        { slot: "Weapon 1", label: "Herald of Ice" },
        { slot: "Weapon 1 Swap", label: "Wind Dancer" },
      ],
      spiritBreakdownEntries: [
        { groupIndex: 1, name: "Herald of Ice", totalGroupReservedFlat: 30 },
        { groupIndex: 2, name: "Wind Dancer", totalGroupReservedFlat: 30 },
      ],
      spiritReleaseByGroup: { 1: 30, 2: 30 },
      failStatsCheckAfterToggle: true,
      failRollbackEnable: true,
    });

    const postRes = await applyPostLoadFixups(worker, {
      autoFix: true,
      savedXml: staleXml,
    });

    // Only group #1 was disabled and attempted to re-enable; group #2 must NOT be probed.
    assert.deepEqual(
      toggled.map((t) => ({ index: t.index, enabled: t.enabled })),
      [
        { index: 1, enabled: false },
        { index: 1, enabled: true },
      ],
    );
    assert.equal(finalEnabled.get(1), false);
    assert.equal(finalEnabled.get(2), true);

    const spiritFixup = postRes.fixups.find((f) => f.issue === "#2401");
    assert.ok(spiritFixup !== undefined);
    assert.equal(spiritFixup.kind, "spirit_fixup_rollback_failed");
    assert.equal(spiritFixup.autoFixed, false);
    assert.equal(spiritFixup.stateDirty, true);
    assert.equal(spiritFixup.restoredGroups, undefined);
    assert.ok(
      isRecord(spiritFixup.failedRestoreGroup) && spiritFixup.failedRestoreGroup.index === 1,
    );
    assert.ok(
      typeof spiritFixup.rollbackError === "string" &&
        spiritFixup.rollbackError.includes("group #1"),
    );
    assert.ok(
      postRes.warnings.some(
        (w) => w.includes("[#2401]") && w.includes("group #1") && w.includes("dirty"),
      ),
    );

    // Must NOT reuse stale savedXml and must abort further automatic mutations (#2536 apply=false).
    assert.equal(postRes.savedXml, null);
    assert.ok(calls.some((c) => c.method === "save_xml"));
    const mainSkillCall = calls.find((c) => c.method === "select_best_main_skill");
    assert.ok(mainSkillCall !== undefined);
    assert.equal(mainSkillCall.args.apply, false);
  });
});
