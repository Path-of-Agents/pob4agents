// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { xmlToShareCode } from "@pob4agents/core";
import type { FixupBridgeCaller } from "../src/build_import/fixups/post_load.js";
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
    readonly skillWeaponSets: readonly Readonly<Record<string, unknown>>[];
    readonly groups: readonly Readonly<Record<string, unknown>>[];
  }): { readonly worker: FixupBridgeCaller; readonly toggled: Array<Record<string, unknown>> } {
    const toggled: Array<Record<string, unknown>> = [];
    let unreserved = -60;
    const worker: FixupBridgeCaller = {
      async call(method, args) {
        if (method === "get_stats") {
          return { stats: { Spirit: 120, SpiritUnreserved: unreserved } };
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
        if (method === "set_group") {
          toggled.push({ ...args });
          unreserved = 30;
          return { ok: true };
        }
        return {};
      },
    };
    return { worker, toggled };
  }

  it("preserves active Weapon Set 3 (Swap 2 / Set 3) spirit skills and disables off-set WS1 and WS2 groups", async () => {
    const { worker, toggled } = createMockSpiritWorker({
      activeWeaponSet: 3,
      skillWeaponSets: [
        { enabled: true, label: "WS1 Aura", set1: true, set2: false, set3: false },
        { enabled: true, label: "WS2 Aura", set1: false, set2: true, set3: false },
        { enabled: true, label: "WS3 Set3 Aura", set1: false, set2: false, set3: true },
        { enabled: true, label: "WS3 Swap2 Aura", set1: true, set2: true, set3: true },
      ],
      groups: [
        { slot: "Weapon 1" },
        { slot: "Weapon 1 Swap" },
        { slot: "Weapon 1 Set 3" },
        { slot: "Weapon 1 Swap 2" },
      ],
    });

    const result = await detectAndFix2401Spirit(worker, true);
    const disabledIndices = toggled.map((t) => t.index);
    assert.deepEqual(disabledIndices, [1, 2]);
    assert.equal(result.fixups.length, 1);
    assert.ok(result.warnings.some((w) => w.includes("[#2401]")));
  });

  it("disables off-set Weapon Set 3 groups when activeWeaponSet is 1", async () => {
    const { worker, toggled } = createMockSpiritWorker({
      activeWeaponSet: 1,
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
      groups: [{ slot: "Weapon 1" }, { slot: "" }, { slot: "Weapon 2 Swap 2" }],
    });

    await detectAndFix2401Spirit(worker, true);
    const disabledIndices = toggled.map((t) => t.index);
    assert.deepEqual(disabledIndices, [2, 3]);
  });
});
