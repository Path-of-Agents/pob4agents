// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/game-store";
import {
  createEmptyD2CoreEngineTables,
  type D2CoreEngineTables,
  loadD2CoreEngineTables,
  parseBasesLuaText,
  parseFlavourTextLua,
} from "../src/build_import/d2core/engine_tables.js";
import { renderD2CoreItem } from "../src/build_import/d2core/items.js";
import { parseStatDescriptionsLua } from "../src/build_import/d2core/stat_describer.js";

function buildGrantedSkillTables(): D2CoreEngineTables {
  const baseByMetadata = new Map<string, { readonly name: string; readonly type: string }>();
  parseBasesLuaText(
    `
itemBases["Metadata/Items/Armours/Shields/FourShieldStr9VerisiumUnique4"] = { name = "Runemastered Crucible Tower Shield", type = "Tower Shield", }
itemBases["Metadata/Items/Armours/Helmets/FourHelmetStrInt7"] = { name = "Lavish Crown", type = "Helmet", }
itemBases["Metadata/Items/Armours/Gloves/FourGlovesStrIntUnique1"] = { name = "Tethering Bands", type = "Gloves", }
`,
    baseByMetadata,
  );
  const uniqueNameById = parseFlavourTextLua(`return {
  { ["id"] = "FourUniqueExpedition1", ["name"] = "Svalinn", },
  { ["id"] = "FourUniqueHelmetStrInt10", ["name"] = "The Hallowed Monarch", },
}`);
  const gemHolyflame = {
    name: "Holyflame Link",
    baseTypeName: "Holyflame Link",
    gemId: "Metadata/Items/Gems/SkillGemHolyflameLink",
    skillId: "HolyflameLinkPlayer",
    variantId: "HolyflameLink",
    isSupport: false,
    isItemGranted: true,
  };
  const gemCastOnBlock = {
    name: "Cast on Block",
    baseTypeName: "Cast on Block",
    gemId: "Metadata/Items/Gems/SkillGemCastOnBlock",
    skillId: "MetaCastOnBlockPlayer",
    variantId: "CastOnBlock",
    isSupport: false,
    isItemGranted: true,
  };
  return createEmptyD2CoreEngineTables({
    treeVersion: "1_0",
    baseByMetadata,
    uniqueNameById,
    gemByGameId: new Map([
      ["metadata/items/gems/skillgemholyflamelink", gemHolyflame],
      ["metadata/items/gems/skillgemcastonblock", gemCastOnBlock],
    ]),
    gemByTailLower: new Map([
      ["skillgemholyflamelink", gemHolyflame],
      ["skillgemcastonblock", gemCastOnBlock],
    ]),
    gemByNameLower: new Map([
      ["holyflame link", gemHolyflame],
      ["cast on block", gemCastOnBlock],
    ]),
  });
}

describe("d2core Pale Sovereign affinities and verified granted-skill mods", () => {
  it("maps the 4 verified granted-skill mod IDs with level warnings while still warning on genuinely unknown mods", () => {
    const tables = buildGrantedSkillTables();
    const warnings = new Set<string>();

    // 1. Svalinn: ShieldImplicitDisplayRaiseShield1 + UniqueGrantsCastOnBlock1 (level 18 provided)
    const svalinn = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/Shields/FourShieldStr9VerisiumUnique4",
        unique: "FourUniqueExpedition1",
        rarity: "unique",
        mods: [
          { group: "implicit", id: "ShieldImplicitDisplayRaiseShield1", values: {} },
          { group: "unique", id: "UniqueGrantsCastOnBlock1", values: {} },
        ],
      },
      tables,
      warnings,
      new Map([["metadata/items/gems/skillgemcastonblock", 18]]),
    );
    assert.ok(svalinn !== null);
    assert.ok(
      svalinn.text.includes(
        "Implicits: 2\nGrants Skill: Raise Shield\nGrants Skill: Level 18 Cast on Block",
      ),
    );

    // 2. The Hallowed Monarch: UniqueHolyflameLink1 with level 20 from sourceImport.grantedSkillLevels
    const monarch = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/Helmets/FourHelmetStrInt7",
        unique: "FourUniqueHelmetStrInt10",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "UniqueHolyflameLink1",
            values: { dummy_stat_display_nothing: 1 },
          },
        ],
        sourceImport: {
          grantedSkillLevels: {
            "Metadata/Items/Gem/SkillGemHolyflameLink": 20,
          },
        },
      },
      tables,
      warnings,
    );
    assert.ok(monarch !== null);
    assert.ok(monarch.text.includes("Implicits: 1\nGrants Skill: Level 20 Holyflame Link"));

    // 3. The Master's Reach: UniqueAbyssalLivingBomb1 -> Grants Skill: Untether (no level provided)
    const gloves = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/Gloves/FourGlovesStrIntUnique1",
        unique: "FourUniqueGlovesStrInt7",
        name: "The Master's Reach",
        rarity: "unique",
        mods: [
          { group: "unique", id: "UniqueAbyssalLivingBomb1", values: {} },
          { group: "explicit", id: "GenuinelyUnknownFutureMod999", values: {} },
        ],
      },
      tables,
      warnings,
    );
    assert.ok(gloves !== null);
    assert.ok(gloves.text.includes("Implicits: 1\nGrants Skill: Untether"));

    assert.equal(
      [...warnings].filter((w) =>
        /ShieldImplicitDisplayRaiseShield1|UniqueGrantsCastOnBlock1|UniqueHolyflameLink1|UniqueAbyssalLivingBomb1/.test(
          w,
        ),
      ).length,
      0,
    );
    assert.ok(
      [...warnings].includes("Unresolved d2core mod skipped: GenuinelyUnknownFutureMod999"),
    );
    assert.ok(
      [...warnings].some((w) =>
        w.includes('d2core granted skill "Untether" level unknown; exported without level'),
      ),
    );
    assert.equal(
      [...warnings].some((w) => w.includes('"Raise Shield" level unknown')),
      false,
    );
    assert.equal(
      [...warnings].some((w) => w.includes('"Cast on Block" level unknown')),
      false,
    );
    assert.equal(
      [...warnings].some((w) => w.includes('"Holyflame Link" level unknown')),
      false,
    );

    // Svalinn without a Cast on Block level emits the level-unknown warning (still no Raise Shield warning).
    const noLvlWarn = new Set<string>();
    const svalinnNoLvl = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/Shields/FourShieldStr9VerisiumUnique4",
        unique: "FourUniqueExpedition1",
        rarity: "unique",
        mods: [
          { group: "implicit", id: "ShieldImplicitDisplayRaiseShield1", values: {} },
          { group: "unique", id: "UniqueGrantsCastOnBlock1", values: {} },
        ],
      },
      tables,
      noLvlWarn,
    );
    assert.ok(svalinnNoLvl?.text.includes("Grants Skill: Cast on Block"));
    assert.ok(
      [...noLvlWarn].some((w) =>
        w.includes('d2core granted skill "Cast on Block" level unknown; exported without level'),
      ),
    );
    assert.equal(
      [...noLvlWarn].some((w) => w.includes("Raise Shield")),
      false,
    );

    // 4. Deduplicate if rawItem.grantedSkill already emitted the same skill.
    const dedupWarn = new Set<string>();
    const dedupItem = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/Helmets/FourHelmetStrInt7",
        unique: "FourUniqueHelmetStrInt10",
        rarity: "unique",
        grantedSkill: "Metadata/Items/Gems/SkillGemHolyflameLink",
        grantedSkillLevel: 20,
        mods: [{ group: "unique", id: "UniqueHolyflameLink1", values: {} }],
      },
      tables,
      dedupWarn,
    );
    assert.ok(dedupItem !== null);
    assert.equal([...dedupItem.text.matchAll(/Grants Skill:.*Holyflame Link/g)].length, 1);
  });

  it("prefers upstream engine modTextById over VERIFIED_GRANTED_SKILL_MODS while preserving granted-skill deduplication", () => {
    const baseTables = buildGrantedSkillTables();
    const upstreamModTextById = new Map(baseTables.modTextById);
    upstreamModTextById.set("UniqueAbyssalLivingBomb1", [
      "Grants Skill: Level 19 Untether (Engine)",
    ]);
    upstreamModTextById.set("UniqueHolyflameLink1", ["Grants Skill: Level 20 Holyflame Link"]);
    const upstreamTables: D2CoreEngineTables = {
      ...baseTables,
      modTextById: upstreamModTextById,
    };

    const warn = new Set<string>();
    const gloves = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/Gloves/FourGlovesStrIntUnique1",
        unique: "FourUniqueGlovesStrInt7",
        name: "The Master's Reach",
        rarity: "unique",
        mods: [{ group: "unique", id: "UniqueAbyssalLivingBomb1", values: {} }],
      },
      upstreamTables,
      warn,
    );
    assert.ok(gloves !== null);
    assert.ok(gloves.text.includes("Grants Skill: Level 19 Untether (Engine)"));
    assert.equal(gloves.text.includes("\nGrants Skill: Untether\n"), false);
    assert.equal(warn.size, 0);

    const dupWarn = new Set<string>();
    const helm = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/Helmets/FourHelmetStrInt7",
        unique: "FourUniqueHelmetStrInt10",
        rarity: "unique",
        grantedSkill: "Metadata/Items/Gems/SkillGemHolyflameLink",
        grantedSkillLevel: 20,
        mods: [{ group: "unique", id: "UniqueHolyflameLink1", values: {} }],
      },
      upstreamTables,
      dupWarn,
    );
    assert.ok(helm !== null);
    assert.equal([...helm.text.matchAll(/Grants Skill:.*Holyflame Link/g)].length, 1);
  });

  it("formats Pale Sovereign's Demand lesser/moderate/greater affinities from affinity_catalog.json.gz and warns on unmapped IDs", () => {
    const store = new GameDataStore();
    const storeTables = loadD2CoreEngineTables({ store });
    assert.equal(storeTables.affinityLookups?.lesserById.size, 19);
    assert.equal(storeTables.affinityLookups?.moderateById.size, 59);
    assert.equal(storeTables.affinityLookups?.greaterById.size, 19);

    const affinityStatDesc = parseStatDescriptionsLua(`return {
\t[11314]={
\t\t[1]={ [1]={ [1]={ k="lesser_affinity", v=1 }, limit={ [1]={ [1]="#", [2]="#" } }, text="Grants {0}" } },
\t\tstats={ [1]="unique_jewel_conquerors_demand_lesser_affinity_selection" }
\t},
\t[11316]={
\t\t[1]={ [1]={ [1]={ k="medium_affinity", v=1 }, limit={ [1]={ [1]="#", [2]="#" } }, text="Grants {0}" } },
\t\tstats={ [1]="unique_jewel_conquerors_demand_medium_affinity_selection" }
\t},
\t[11317]={
\t\t[1]={ [1]={ [1]={ k="greater_affinity", v=1 }, limit={ [1]={ [1]="#", [2]="#" } }, text="Grants {0}" } },
\t\tstats={ [1]="unique_jewel_conquerors_demand_greater_affinity_selection" }
\t},
}`);

    const withStatDescTables: D2CoreEngineTables = {
      ...storeTables,
      baseByMetadata: new Map([
        ["metadata/items/jewels/jeweldiamond", { name: "Diamond", type: "Jewel" }],
      ]),
      uniqueNameById: new Map([["FourUniqueJewel19", "Pale Sovereign's Demand"]]),
      statDescIndex: affinityStatDesc,
    };

    const warn = new Set<string>();
    const jewel = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewel19",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "UniqueConquerorJewelLesserAffinity1",
            values: { unique_jewel_conquerors_demand_lesser_affinity_selection: 7 },
          },
          {
            group: "unique",
            id: "UniqueConquerorJewelModerateAffinity1",
            values: { unique_jewel_conquerors_demand_medium_affinity_selection: 21 },
          },
          {
            group: "unique",
            id: "UniqueConquerorJewelGreaterAffinity1",
            values: { unique_jewel_conquerors_demand_greater_affinity_selection: 1 },
          },
        ],
      },
      withStatDescTables,
      warn,
    );
    assert.ok(jewel !== null);
    assert.ok(jewel.text.includes("Grants Lesser Vitae Affinity"));
    assert.ok(jewel.text.includes("Grants Moderate Vitae Affinity"));
    assert.ok(jewel.text.includes("Grants Greater Molten Affinity"));
    assert.equal(warn.size, 0);

    // Offline fallback without stat_descriptions.lua still resolves from affinity_catalog.json.gz.
    const offlineWarn = new Set<string>();
    const offlineJewel = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewel19",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "UniqueConquerorJewelLesserAffinity1",
            values: { unique_jewel_conquerors_demand_lesser_affinity_selection: 7 },
          },
          {
            group: "unique",
            id: "UniqueConquerorJewelModerateAffinity1",
            values: { unique_jewel_conquerors_demand_medium_affinity_selection: 21 },
          },
        ],
      },
      { ...withStatDescTables, statDescIndex: { byStat: new Map() } },
      offlineWarn,
    );
    assert.ok(offlineJewel?.text.includes("Grants Lesser Vitae Affinity"));
    assert.ok(offlineJewel?.text.includes("Grants Moderate Vitae Affinity"));
    assert.equal(offlineWarn.size, 0);

    // Unmapped affinity ID or missing catalog warns explicitly and never emits bare "Grants 999".
    const badWarn = new Set<string>();
    const badJewel = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewel19",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "UniqueConquerorJewelLesserAffinity1",
            values: { unique_jewel_conquerors_demand_lesser_affinity_selection: 999 },
          },
        ],
      },
      withStatDescTables,
      badWarn,
    );
    assert.ok(badJewel !== null);
    assert.equal(badJewel.text.includes("Grants 999"), false);
    assert.ok(
      [...badWarn].some((w) => w.includes("Unmapped d2core lesser_affinity selection ID '999'")),
    );

    const noCatalogWarn = new Set<string>();
    const noCatalogJewel = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewel19",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "UniqueConquerorJewelModerateAffinity1",
            values: { unique_jewel_conquerors_demand_medium_affinity_selection: 21 },
          },
        ],
      },
      { ...withStatDescTables, affinityLookups: undefined },
      noCatalogWarn,
    );
    assert.ok(noCatalogJewel !== null);
    assert.equal(noCatalogJewel.text.includes("Grants 21"), false);
    assert.ok(
      [...noCatalogWarn].some((w) =>
        w.includes("Unmapped d2core medium_affinity selection ID '21'"),
      ),
    );
  });
});
