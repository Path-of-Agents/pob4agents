// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { resolveDefaultTrade2MetaDir } from "../src/assets/trade2_meta_dirs.js";
import {
  computeDisplayTiers,
  isPoE1DormantCurrency,
  parseBasesLua,
  parseEssencesLua,
  parseGemsLua,
  parseModRunesLua,
  parseQuestRewardsLua,
  parseSpectresLua,
  parseUniquesLua,
} from "../src/lua/parsers.js";
import { discoverLatestTreeJson } from "../src/lua/parsers_extended.js";
import { extractPob2LuaDataDir, runRegeneratePipeline } from "../src/regenerate.js";
import { SchemaValidationError } from "../src/schemas.js";
import { isRecord, isUnknownArray } from "../src/types.js";

const BASE_FIXTURES_DIR = resolveDefaultTrade2MetaDir();

const SAMPLE_BASES_LUA = `
-- PoB2 Bases sample
local itemBases = ...
itemBases["Warmonger Bow"] = {
  type = "Bow",
  socketLimit = 2,
  tags = { bow = true, two_hand_weapon = true, weapon = true },
  implicit = "Bow Attacks fire an additional Arrow",
  req = { level = 78, dex = 185 },
}
itemBases["Abyssal Cuirass"] = {
  type = "Body Armour",
  subType = "Armour",
  socketLimit = 2,
  tags = { body_armour = true, str_armour = true },
  req = { level = 75, str = 170 },
}
`;

const SAMPLE_UNIQUES_LUA = `
return {
[[
Rarity: UNIQUE
Astramentis
Stellar Amulet
League: Standard
Variant: Pre 0.5.5
Variant: Current
Implicits: 1
+7 to all Attributes
+100 to all Attributes
]],
[[
Rarity: UNIQUE
Ingenuity
Utility Belt
Source: Drops from The King in the Mists
Implicits: 1
20% of Flask Recovery applied Instantly
(40-80)% increased bonuses gained from Equipped Rings
]]
}
`;

const SAMPLE_GEMS_LUA = `
return {
  ["Metadata/Items/Gems/SkillGemIceNova"] = {
    name = "Ice Nova",
    gameId = "Metadata/Items/Gems/SkillGemIceNova",
    variantId = "IceNovaPlayer",
    grantedEffectId = "IceNovaPlayer",
    tags = { spell = true, cold = true, area = true },
    naturalMaxLevel = 20,
    reqInt = 100,
  },
  ["Metadata/Items/Gems/SupportGemClarity"] = {
    name = "Clarity I",
    gameId = "Metadata/Items/Gems/SupportGemClarity",
    variantId = "SupportClarityPlayer",
    grantedEffectId = "SupportClarityPlayer",
    tags = { support = true, persistent = true },
    gemFamily = "Clarity",
    isLineage = false,
    spiritCost = 10,
    naturalMaxLevel = 20,
    reqInt = 50,
  },
  ["Metadata/Items/Gems/SupportGemLineageArcane"] = {
    name = "Atalui's Bloodletting",
    gameId = "Metadata/Items/Gems/SupportGemLineageArcane",
    variantId = "SupportAtaluiPlayer",
    grantedEffectId = "SupportAtaluiPlayer",
    tags = { support = true, lineage = true },
    isLineage = true,
    naturalMaxLevel = 20,
    reqStr = 40,
  },
}
`;

const SAMPLE_ESSENCES_LUA = `
return {
  ["Metadata/Items/Currency/EssenceBodyLesser"] = {
    name = "Lesser Essence of the Body",
    tier = 1,
    type = "Life",
    mods = { BodyArmour = "IncreasedLife4", Boots = "IncreasedLife3" },
  },
  ["Metadata/Items/Currency/EssenceBodyNormal"] = {
    name = "Essence of the Body",
    tier = 2,
    type = "Life",
    mods = { BodyArmour = "IncreasedLife6", Boots = "IncreasedLife5" },
  },
  ["Metadata/Items/Currency/EssenceBodyGreater"] = {
    name = "Greater Essence of the Body",
    tier = 3,
    type = "Life",
    mods = { BodyArmour = "IncreasedLife8", Boots = "IncreasedLife7" },
  },
  ["Metadata/Items/Currency/EssenceHorrorLegacy"] = {
    name = "Essence of Horror",
    tier = 4,
    type = "Special",
    mods = { Helmet = "LegacyHorrorMod" },
  },
  ["Metadata/Items/Currency/RemnantOfCorruption"] = {
    name = "Remnant of Corruption",
    tier = 4,
    type = "Special",
    mods = {},
  },
}
`;

const SAMPLE_RUNES_LUA = `
return {
  ["Iron Rune"] = {
    reqLevel = 1,
    weapon = { "20% increased Physical Damage" },
    armour = { "20% increased Armour, Evasion and Energy Shield" },
  },
  ["Hayoxi's Soul Core of Heatproofing"] = {
    kind = "SoulCore",
    reqLevel = 50,
    isSocketBound = true,
    slots = {
      armour = { "+15% to Fire Resistance", "+2% to Maximum Fire Resistance" },
    },
  },
}
`;

const SAMPLE_QUEST_REWARDS_LUA = `
return {
  {
    act = 1,
    area = "Clearfell",
    quest = "Beira of the Rotten Pack",
    reward = "+10% to Cold Resistance",
    stat = "ColdResist",
    amount = 10,
    permanent = true,
  },
  {
    Act = 5,
    Type = "Spirit",
    Area = "The Sunken Spire",
    Quest = "Lord of the Deep",
    Reward = "+30 to Maximum Spirit",
    Stat = "Spirit",
    Amount = 30,
    Permanent = true,
  },
  ["Act 6"] = {
    ["Passive"] = {
      ["Citadel of the Sun"] = {
        Quest = "Fall of the Usurper",
        Reward = "+2 Passive Skill Points",
        Stat = "PassivePoints",
        Amount = 2,
        Permanent = true,
      },
    },
    ["Resistance"] = {
      ["Shattered Bastion"] = {
        Quest = "Ashen Ward",
        Reward = "+10% to All Elemental Resistances",
        Stat = "ElementalResist",
        Amount = 10,
        Permanent = true,
      },
    },
  },
}
`;

const SAMPLE_SPECTRES_LUA = `
local minions = ...
minions["Metadata/Monsters/Beast/QuadrillaAlpha"] = {
  name = "Quadrilla Alpha",
  life = 3.6,
  damage = 1.45,
  damageSpread = 0.2,
  attackTime = 1.15,
  spiritCost = 55,
  monsterCategory = "Beast",
  tameable = true,
  bindable = true,
  areas = { "Jungle Ruins", "Infested Barrens" },
  skillList = { "MeleeAtAnimationSpeed", "QuadrillaSlam" },
}
minions["Metadata/Monsters/Vaal/VaalGuard"] = {
  name = "Vaal Guard",
  life = 2.8,
  damage = 1.3,
  damageSpread = 0.2,
  attackTime = 1.0,
  spectreReservation = 50,
  spawnAreas = { "Utzaal", "Aggorat" },
  skillList = { "VaalGuardOilGrenade" },
}
`;

describe("PoB2 Data/*.lua Zod-validated parsers (#11)", () => {
  it("parses Bases.lua with baseSlug derivation and fails closed on invalid entries", () => {
    const bases = parseBasesLua(SAMPLE_BASES_LUA);
    assert.equal(bases.length, 2);

    const cuirass = bases.find((b) => b.name === "Abyssal Cuirass");
    assert.ok(cuirass !== undefined);
    assert.equal(cuirass.baseSlug, "Body_Armours_str");
    assert.equal(cuirass.req?.level, 75);
    assert.equal(cuirass.req?.str, 170);

    const bow = bases.find((b) => b.name === "Warmonger Bow");
    assert.ok(bow !== undefined);
    assert.equal(bow.baseSlug, "Bows");
    assert.equal(bow.implicit, "Bow Attacks fire an additional Arrow");

    assert.throws(
      () => parseBasesLua(`itemBases["Broken Base"] = { tags = { bow = true } }`),
      SchemaValidationError,
    );
  });

  it("parses Uniques.lua multi-variant blocks and Gems.lua Lineage/Spirit metadata", () => {
    const uniques = parseUniquesLua(SAMPLE_UNIQUES_LUA, "Amulets");
    assert.equal(uniques.length, 2);
    const astra = uniques.find((u) => u.name === "Astramentis");
    assert.ok(astra !== undefined);
    assert.equal(astra.baseType, "Stellar Amulet");
    assert.equal(astra.variantCount, 1);
    assert.ok(astra.mods.includes("+100 to all Attributes"));

    const gems = parseGemsLua(SAMPLE_GEMS_LUA);
    assert.equal(gems.length, 3);
    const clarity = gems.find((g) => g.name === "Clarity I");
    assert.ok(clarity !== undefined);
    assert.equal(clarity.isSupport, true);
    assert.equal(clarity.gemFamily, "Clarity");
    assert.equal(clarity.spiritCost, 10);

    const lineage = gems.find((g) => g.isLineage);
    assert.ok(lineage !== undefined);
    assert.equal(lineage.name, "Atalui's Bloodletting");
  });

  it("filters Limited to, Radius, and Alt Variant metadata lines in Uniques.lua without leaking into mods", () => {
    const uniqueWithMetadata = [
      "return {",
      "[[",
      "Controlled Metamorphosis",
      "Diamond",
      "Source: Drops from unique{Xesht, We That Are One} in normal{Twisted Domain}",
      "Has Alt Variant: true",
      "Has Alt Variant Two: true",
      "Has Alt Variant Three: true",
      "Selected Variant: 2",
      "Selected Alt Variant: 6",
      "Selected Alt Variant Two: 3",
      "Selected Alt Variant Three: 4",
      "Variant: Pre 0.4.0",
      "Variant: Current",
      "Variant: Very Small Ring",
      "Variant: Medium Ring",
      "Limited to: 1",
      "Radius: Variable",
      "{variant:3}Only affects Passives in Very Small Ring",
      "{variant:4}Only affects Passives in Medium Ring",
      "Passives in Radius can be Allocated without being connected to your tree",
      "-(20-5)% to all Elemental Resistances",
      "]],",
      "}",
    ].join("\r\n");

    const parsed = parseUniquesLua(uniqueWithMetadata, "Jewel");
    assert.equal(parsed.length, 1);
    const jewel = parsed[0];
    assert.ok(jewel !== undefined);
    assert.equal(jewel.name, "Controlled Metamorphosis");
    assert.equal(jewel.baseType, "Diamond");
    assert.equal(jewel.variantCount, 2);
    assert.equal(
      jewel.source,
      "Drops from unique{Xesht, We That Are One} in normal{Twisted Domain}",
    );
    for (const mod of jewel.mods) {
      assert.equal(mod.startsWith("Limited to:"), false, `leaked Limited to: ${mod}`);
      assert.equal(mod.startsWith("Radius:"), false, `leaked Radius: ${mod}`);
      assert.equal(mod.startsWith("Has Alt Variant"), false, `leaked Has Alt Variant: ${mod}`);
      assert.equal(
        mod.startsWith("Selected Alt Variant"),
        false,
        `leaked Selected Alt Variant: ${mod}`,
      );
    }
    assert.deepEqual(jewel.mods, [
      "{variant:1}Only affects Passives in Very Small Ring",
      "{variant:2}Only affects Passives in Medium Ring",
      "Passives in Radius can be Allocated without being connected to your tree",
      "-(20-5)% to all Elemental Resistances",
    ]);

    const magebloodAndUpgrade = [
      "return {",
      "[[",
      "Mageblood",
      "Utility Belt",
      "Has Alt Variant: true",
      "Has Alt Variant Two: true",
      "Has Alt Variant Three: true",
      "Selected Variant: 1",
      "Selected Alt Variant: 2",
      "Selected Alt Variant Two: 3",
      "Selected Alt Variant Three: 4",
      "Allow Duplicate Variants: true",
      "Has Variants: true",
      "Selected Variants: 1,2",
      "Unreleased: true",
      "Upgrade: Upgraded from Base Belt",
      "Variant: Legacy of Amethyst",
      "Variant: Legacy of Basalt",
      "League: Runes of Aldur",
      "{variant:1}Legacy of Amethyst",
      "{variant:2}Legacy of Basalt",
      "]],",
      "}",
    ].join("\r\n");

    const parsedBelt = parseUniquesLua(magebloodAndUpgrade, "Belt");
    assert.equal(parsedBelt.length, 1);
    const mb = parsedBelt[0];
    assert.ok(mb !== undefined);
    assert.equal(mb.name, "Mageblood");
    assert.equal(mb.league, "Runes of Aldur");
    assert.equal(mb.variantCount, 2);
    assert.deepEqual(mb.mods, ["{variant:1}Legacy of Amethyst", "{variant:2}Legacy of Basalt"]);
  });

  it("enforces PoE1 dormant currency blacklist and reverse display_tier ordering on Essences.lua", () => {
    assert.equal(isPoE1DormantCurrency("Orb of Scouring"), true);
    assert.equal(isPoE1DormantCurrency("Orb of Alteration"), true);
    assert.equal(isPoE1DormantCurrency("Homogenising Omen"), true);
    assert.equal(isPoE1DormantCurrency("Recombinator"), true);
    assert.equal(isPoE1DormantCurrency("Tainted Chromatic Orb"), true);
    assert.equal(isPoE1DormantCurrency("Greater Essence of the Body"), false);

    const { essences, skippedDormant } = parseEssencesLua(SAMPLE_ESSENCES_LUA);
    assert.deepEqual(skippedDormant, ["Essence of Horror", "Remnant of Corruption"]);
    assert.equal(essences.length, 3);

    // Reverse display_tier: Greater (rawTier 3) -> displayTier 1 (T1), Lesser (rawTier 1) -> displayTier 3
    assert.equal(essences[0]?.name, "Greater Essence of the Body");
    assert.equal(essences[0]?.displayTier, 1);
    assert.equal(essences[1]?.name, "Essence of the Body");
    assert.equal(essences[1]?.displayTier, 2);
    assert.equal(essences[2]?.name, "Lesser Essence of the Body");
    assert.equal(essences[2]?.displayTier, 3);

    const ranked = computeDisplayTiers(
      [
        { mod: "Phys1", raw: 1 },
        { mod: "Phys8", raw: 8 },
        { mod: "Phys4", raw: 4 },
      ],
      (x) => x.raw,
    );
    assert.equal(ranked[0]?.item.mod, "Phys8");
    assert.equal(ranked[0]?.displayTier, 1);
    assert.equal(ranked[2]?.item.mod, "Phys1");
    assert.equal(ranked[2]?.displayTier, 3);
  });

  it("parses ModRunes.lua, 1.0 Acts 5-6 QuestRewards.lua, and #20 Spectres.lua", () => {
    const runes = parseModRunesLua(SAMPLE_RUNES_LUA);
    assert.equal(runes.length, 2);
    const core = runes.find((r) => r.kind === "SoulCore");
    assert.ok(core !== undefined);
    assert.equal(core.isSocketBound, true);
    assert.equal(core.reqLevel, 50);
    assert.equal(core.slots.armour?.length, 2);

    const quests = parseQuestRewardsLua(SAMPLE_QUEST_REWARDS_LUA);
    assert.equal(quests.length, 4);
    const act1 = quests.find((q) => q.act === 1);
    const act5 = quests.find((q) => q.act === 5);
    const act6Passive = quests.find((q) => q.act === 6 && q.rewardType === "Passive");
    const act6Res = quests.find((q) => q.act === 6 && q.rewardType === "Resistance");
    assert.equal(act1?.formatVersion, "legacy");
    assert.equal(act5?.formatVersion, "act_type_area_1_0");
    assert.equal(act5?.rewardType, "Spirit");
    assert.equal(act5?.area, "The Sunken Spire");
    assert.equal(act6Passive?.area, "Citadel of the Sun");
    assert.equal(act6Passive?.amount, 2);
    assert.equal(act6Res?.area, "Shattered Bastion");

    assert.throws(
      () =>
        parseQuestRewardsLua(`return { { Act = 7, Type = "Spirit", Area = "Bad", Reward = "x" } }`),
      SchemaValidationError,
    );

    const spectres = parseSpectresLua(SAMPLE_SPECTRES_LUA);
    assert.equal(spectres.length, 2);
    const beast = spectres.find((s) => s.name === "Quadrilla Alpha");
    assert.ok(beast !== undefined);
    assert.equal(beast.spiritCost, 55);
    assert.equal(beast.tameable, true);
    assert.deepEqual(beast.areas, ["Infested Barrens", "Jungle Ruins"]);

    const vaal = spectres.find((s) => s.name === "Vaal Guard");
    assert.ok(vaal !== undefined);
    assert.equal(vaal.spiritCost, 50);
    assert.equal(vaal.tameable, false);
    assert.deepEqual(vaal.areas, ["Aggorat", "Utzaal"]);

    // 1.0 Spectres.lua entries lacking numeric reservation must be skipped gracefully
    // without aborting parsing of valid spectres in the same file.
    const emptyNoCost = parseSpectresLua(`minions["Metadata/Monsters/Bad"] = { name = "NoCost" }`);
    assert.deepEqual(emptyNoCost, []);

    const mixedSpectres = parseSpectresLua(`
      local minions, mod = ...
      minions["Metadata/Monsters/Act6/UnboundEcho"] = {
        name = "Unbound Echo",
        life = 2.4,
        damage = 1.2,
        damageSpread = 0.2,
        attackTime = 1.1,
        companionReservation = 40,
        monsterCategory = "Construct",
        spawnLocation = { "Citadel of the Sun (Act 6)" },
        skillList = { "MeleeAtAnimationSpeed" },
      }
      minions["Metadata/Monsters/Act6/StringCost"] = {
        name = "Non Numeric Reservation",
        spectreReservation = "TBD",
      }
      minions["Metadata/Monsters/Act6/SunHerald"] = {
        name = "Sun Herald",
        life = 3.1,
        damage = 1.5,
        damageSpread = 0.2,
        attackTime = 1.0,
        spectreReservation = 65,
        spawnLocation = { "Citadel of the Sun (Act 6)" },
        skillList = { "SunBeam" },
      }
    `);
    assert.equal(mixedSpectres.length, 1);
    assert.equal(mixedSpectres[0]?.name, "Sun Herald");
    assert.equal(mixedSpectres[0]?.spiritCost, 65);
    assert.deepEqual(mixedSpectres[0]?.areas, ["Citadel of the Sun (Act 6)"]);
  });

  it("parses 1.0 Metadata-keyed Bases/*.lua and nested bonded ModRunes.lua schemas", () => {
    const bases10 = parseBasesLua(`
      return function(itemBases)
        itemBases["Metadata/Items/Flasks/FourCharm1"] = {
          name = "Thawing Charm",
          type = "Charm",
          tags = { default = true, flask = true },
        }
        itemBases["Metadata/Items/Weapons/TwoHandWeapons/Traps/FourTrap1"] = {
          name = "Basket Trap",
          type = "TrapTool",
          tags = { default = true, trap = true },
        }
        itemBases["Metadata/Items/Armours/Focii/FourFocus1"] = {
          name = "Twig Focus",
          type = "Focus",
          tags = { default = true, focus = true },
        }
        itemBases["Metadata/Items/Armours/Shields/FourBuckler1"] = {
          name = "Aegis Buckler",
          type = "Shield",
          subType = "Evasion",
          tags = { default = true, shield = true, buckler = true },
        }
        itemBases["Metadata/Items/Jewels/JewelRadiusInt"] = {
          name = "Time-Lost Sapphire",
          type = "Jewel",
          subType = "Radius",
          tags = { default = true, jewel = true },
        }
        itemBases["Metadata/Items/Armours/BodyArmours/DupHidden"] = {
          name = "Runeforged Fur Plate",
          type = "Body Armour",
          subType = "Armour",
          hidden = true,
          tags = { default = true, str_armour = true },
        }
        itemBases["Metadata/Items/Armours/BodyArmours/DupVisible"] = {
          name = "Runeforged Fur Plate",
          type = "Body Armour",
          subType = "Armour",
          tags = { default = true, str_armour = true },
        }
      end
    `);
    const slugByName = new Map(bases10.map((b) => [b.name, b.baseSlug]));
    assert.equal(bases10.length, 6);
    assert.equal(slugByName.get("Thawing Charm"), "Charms");
    assert.equal(slugByName.get("Basket Trap"), "Traps");
    assert.equal(slugByName.get("Twig Focus"), "Foci");
    assert.equal(slugByName.get("Aegis Buckler"), "Bucklers");
    assert.equal(slugByName.get("Time-Lost Sapphire"), "Time-Lost_Sapphire");
    assert.equal(slugByName.get("Runeforged Fur Plate"), "Body_Armours_str");

    const runes10 = parseModRunesLua(`
      return {
        ["Fox Idol"] = {
          ["body armour"] = {
            type = "Idol",
            limit = 1,
            "Other Idols socketed in this item gain the benefits of their Bonded modifiers",
            bonded = {
              "+5% to Quality of all Skills",
              statOrder = { 1140 },
            },
            levelReq = 50,
          },
        },
        ["Legacy of Alkem Eira"] = {
          ["buckler"] = {
            type = "Rune",
            limit = 1,
            limitId = "AldursLegacyLimit1",
            "30% of damage Blocked is Recouped as Mana",
            isSocketBound = true,
            levelReq = 65,
          },
        },
        ["Iron Rune"] = {
          ["weapon"] = {
            type = "Rune",
            "20% increased Physical Damage",
            levelReq = 1,
          },
          ["__proto__"] = {
            "Polluted prototype line",
          },
          ["constructor"] = {
            "Polluted constructor line",
          },
        },
      }
    `);
    assert.equal(runes10.length, 3);
    const fox = runes10.find((r) => r.name === "Fox Idol");
    assert.ok(fox !== undefined);
    assert.equal(fox.kind, "Idol");
    assert.equal(fox.reqLevel, 50);
    assert.equal(fox.limit, 1);
    assert.equal(fox.limitId, undefined);
    assert.deepEqual(fox.bondedSlots?.["body armour"], ["+5% to Quality of all Skills"]);
    const alkem = runes10.find((r) => r.name === "Legacy of Alkem Eira");
    assert.ok(alkem !== undefined);
    assert.equal(alkem.limit, 1);
    assert.equal(alkem.limitId, "AldursLegacyLimit1");
    assert.equal(alkem.isSocketBound, true);
    const iron = runes10.find((r) => r.name === "Iron Rune");
    assert.equal(iron?.limit, undefined);
    assert.equal(iron?.limitId, undefined);
    assert.equal(Object.hasOwn(iron?.slots ?? {}, "__proto__"), false);
    assert.equal(Object.hasOwn(iron?.slots ?? {}, "constructor"), false);

    // Historical version / variant unique mod filtering parity with @pob4agents/core
    const versionedUniques = parseUniquesLua(
      `return {
[[
Death's Harp
Dualstring Bow
Version: Pre 0.5.0
Version: Current
Version: Pre 0.4.0
Selected Version: 2
Implicits: 2
{version:1,3}{tags:attack}Bow Attacks fire an additional Arrow
{version:2}{tags:attack}Bow Attacks have +50% Surpassing chance to fire an additional Projectile
{version:1}Bow Attacks fire 3 additional Arrows
{version:2}Projectile Attacks with this weapon advance Death's Chords
]],
[[
Splinterheart
Recurve Bow
Variant: Pre 0.1.1
Variant: Current
{variant:1}(60-80)% increased Physical Damage
{variant:2}(120-160)% increased Physical Damage
]],
[[
Guiding Palm
Shrine Sceptre
Variant: Fire (Pre 0.2.1 )
Variant: Cold (Pre 0.2.1 )
Variant: Lightning (Pre 0.2.1 )
Variant: Fire
Variant: Cold
Variant: Lightning
Implicits: 3
{variant:1,4}Grants Skill: Level (1-20) Purity of Fire
{variant:2,5}Grants Skill: Level (1-20) Purity of Ice
{variant:3,6}Grants Skill: Level (1-20) Purity of Lightning
{variant:1}Old fire mod
{variant:4}Current fire mod
]],
}`,
      "Bow",
    );
    const harp = versionedUniques.find((u) => u.name === "Death's Harp");
    assert.deepEqual(harp?.mods, [
      "{tags:attack}Bow Attacks have +50% Surpassing chance to fire an additional Projectile",
      "Projectile Attacks with this weapon advance Death's Chords",
    ]);
    const splinter = versionedUniques.find((u) => u.name === "Splinterheart");
    assert.equal(splinter?.variantCount, 1);
    assert.deepEqual(splinter?.mods, ["(120-160)% increased Physical Damage"]);
    const palm = versionedUniques.find((u) => u.name === "Guiding Palm");
    assert.equal(palm?.variantCount, 3);
    assert.deepEqual(palm?.mods, [
      "{variant:1}Grants Skill: Level (1-20) Purity of Fire",
      "{variant:2}Grants Skill: Level (1-20) Purity of Ice",
      "{variant:3}Grants Skill: Level (1-20) Purity of Lightning",
      "{variant:1}Current fire mod",
    ]);
  });

  it("extracts a full PoB2 Data/ directory and emits gzipped pipeline bundle in tmpdir", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pipeline-lua-"));
    try {
      const luaDir = path.join(tmpRoot, "Data");
      const outDir = path.join(tmpRoot, "out");
      fs.mkdirSync(path.join(luaDir, "Bases"), { recursive: true });
      fs.mkdirSync(path.join(luaDir, "Uniques"), { recursive: true });
      fs.writeFileSync(path.join(luaDir, "Bases", "bow.lua"), SAMPLE_BASES_LUA, "utf8");
      fs.writeFileSync(path.join(luaDir, "Uniques", "amulet.lua"), SAMPLE_UNIQUES_LUA, "utf8");
      fs.writeFileSync(path.join(luaDir, "Gems.lua"), SAMPLE_GEMS_LUA, "utf8");
      fs.writeFileSync(path.join(luaDir, "Essences.lua"), SAMPLE_ESSENCES_LUA, "utf8");
      fs.writeFileSync(path.join(luaDir, "ModRunes.lua"), SAMPLE_RUNES_LUA, "utf8");
      fs.writeFileSync(path.join(luaDir, "QuestRewards.lua"), SAMPLE_QUEST_REWARDS_LUA, "utf8");
      fs.writeFileSync(path.join(luaDir, "Spectres.lua"), SAMPLE_SPECTRES_LUA, "utf8");

      const extracted = extractPob2LuaDataDir(luaDir);
      assert.equal(extracted.bases.length, 2);
      assert.equal(extracted.uniques.length, 2);
      assert.equal(extracted.gems.length, 3);
      assert.equal(extracted.essences.length, 3);
      assert.equal(extracted.skippedDormantCurrencies.length, 2);
      assert.equal(extracted.runes.length, 2);
      assert.equal(extracted.questRewards.length, 4);
      assert.equal(extracted.spectres.length, 2);

      const res = runRegeneratePipeline({
        metaDir: BASE_FIXTURES_DIR,
        luaDataDir: luaDir,
        outDir,
        poe2Patch: "1.0.0",
        writeGz: true,
      });
      assert.equal(res.ok, true);
      assert.ok(fs.existsSync(path.join(outDir, "schema_fingerprints.json")));
      assert.ok(fs.existsSync(path.join(outDir, "tablet_relic_dict.json")));
      assert.ok(fs.existsSync(path.join(outDir, "cross_realm_stats.json")));
      assert.ok(fs.existsSync(path.join(outDir, "missing_translations.md")));

      const gzPath = path.join(outDir, "poe2_pipeline_bundle.json.gz");
      assert.ok(fs.existsSync(gzPath));
      const unpacked: unknown = JSON.parse(gunzipSync(fs.readFileSync(gzPath)).toString("utf8"));
      assert.ok(isRecord(unpacked));
      assert.equal(unpacked.poe2Patch, "1.0.0");
      assert.ok(isRecord(unpacked.tabletRelicDict));
      assert.ok(
        isUnknownArray(unpacked.tabletRelicDict.tabletBases) &&
          unpacked.tabletRelicDict.tabletBases.length === 8,
      );
      assert.ok(isRecord(unpacked.luaData));
      assert.ok(
        isUnknownArray(unpacked.luaData.spectres) && unpacked.luaData.spectres.length === 2,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("keeps discoverLatestTreeJson treeVersion aligned with the opened tree.json directory", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-json-ver-"));
    try {
      const td05 = path.join(tmpRoot, "TreeData", "0_5");
      const td10 = path.join(tmpRoot, "TreeData", "1_0");
      fs.mkdirSync(td05, { recursive: true });
      fs.mkdirSync(td10, { recursive: true });
      const json05 = path.join(td05, "tree.json");
      fs.writeFileSync(json05, '{"classes":[],"nodes":{}}', "utf8");
      // 1_0 has only tree.lua (no tree.json): must NOT mislabel 0_5/tree.json as 1_0.
      fs.writeFileSync(path.join(td10, "tree.lua"), "return { classes = {} }\n", "utf8");

      const only05 = discoverLatestTreeJson(tmpRoot);
      assert.deepEqual(only05, { treeVersion: "0_5", treeJsonPath: json05 });

      // Once 1_0/tree.json exists, discoverLatestTreeJson advances to 1_0.
      const json10 = path.join(td10, "tree.json");
      fs.writeFileSync(json10, '{"classes":[],"nodes":{}}', "utf8");
      const with10 = discoverLatestTreeJson(tmpRoot);
      assert.deepEqual(with10, { treeVersion: "1_0", treeJsonPath: json10 });

      // Suffixed tree version directories (e.g. 1_0_hotfix1) are recognized consistently with TREE_DATA_LUA_RE.
      const td10Hotfix = path.join(tmpRoot, "TreeData", "1_0_hotfix1");
      fs.mkdirSync(td10Hotfix, { recursive: true });
      const json10Hotfix = path.join(td10Hotfix, "tree.json");
      fs.writeFileSync(json10Hotfix, '{"classes":[],"nodes":{}}', "utf8");
      assert.deepEqual(discoverLatestTreeJson(tmpRoot), {
        treeVersion: "1_0_hotfix1",
        treeJsonPath: json10Hotfix,
      });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("maps both v0.28.0 split shield/quarterstaff base types and legacy v0.27.0 Shield/Staff types to canonical slugs", () => {
    const splitBases = parseBasesLua(`
      return function(itemBases)
        itemBases["Metadata/Items/Armours/Shields/FourShieldDex1"] = {
          name = "Leather Buckler",
          type = "Buckler",
          subType = "Evasion",
          tags = { armour = true, buckler = true, default = true, dex_armour = true, dex_shield = true, shield = true },
        }
        itemBases["Metadata/Items/Armours/Shields/FourShieldStr1"] = {
          name = "Splintered Tower Shield",
          type = "Tower Shield",
          subType = "Armour",
          tags = { armour = true, default = true, shield = true, str_armour = true, str_shield = true },
        }
        itemBases["Metadata/Items/Armours/Shields/FourShieldStrDex1"] = {
          name = "Hardwood Targe",
          type = "Targe",
          subType = "Armour/Evasion",
          tags = { armour = true, default = true, shield = true, str_dex_armour = true, str_dex_shield = true, targe = true },
        }
        itemBases["Metadata/Items/Armours/Shields/FourShieldStrInt1"] = {
          name = "Blazon Crest Shield",
          type = "Crest Shield",
          subType = "Armour/Energy Shield",
          tags = { armour = true, crest = true, default = true, shield = true, str_int_armour = true, str_int_shield = true },
        }
        itemBases["Metadata/Items/Weapons/TwoHandWeapons/Staves/FourQuarterstaff1"] = {
          name = "Wrapped Quarterstaff",
          type = "Quarterstaff",
          tags = { default = true, two_hand_weapon = true, twohand = true, warstaff = true, weapon = true },
        }
        itemBases["Metadata/Items/Weapons/TwoHandWeapons/Staves/FourStaff1"] = {
          name = "Ashen Staff",
          type = "Staff",
          tags = { default = true, staff = true, twohand = true },
        }
        itemBases["Legacy/Warstaff"] = {
          name = "Legacy Long Quarterstaff",
          type = "Staff",
          subType = "Warstaff",
          tags = { default = true, twohand = true, warstaff = true },
        }
        itemBases["Legacy/Tower"] = {
          name = "Legacy Tower Shield",
          type = "Shield",
          subType = "Armour",
          tags = { default = true, shield = true, str_armour = true },
        }
        itemBases["Legacy/Targe"] = {
          name = "Legacy Targe",
          type = "Shield",
          subType = "Armour/Evasion",
          tags = { default = true, shield = true, str_dex_armour = true },
        }
        itemBases["Legacy/Crest"] = {
          name = "Legacy Crest Shield",
          type = "Shield",
          subType = "Armour/Energy Shield",
          tags = { default = true, shield = true, str_int_armour = true },
        }
      end
    `);
    const slugs = new Map(splitBases.map((b) => [b.name, b.baseSlug]));
    assert.equal(slugs.get("Leather Buckler"), "Bucklers");
    assert.equal(slugs.get("Splintered Tower Shield"), "Shields_str");
    assert.equal(slugs.get("Hardwood Targe"), "Shields_str_dex");
    assert.equal(slugs.get("Blazon Crest Shield"), "Shields_str_int");
    assert.equal(slugs.get("Wrapped Quarterstaff"), "Quarterstaves");
    assert.equal(slugs.get("Ashen Staff"), "Staves");
    assert.equal(slugs.get("Legacy Long Quarterstaff"), "Quarterstaves");
    assert.equal(slugs.get("Legacy Tower Shield"), "Shields_str");
    assert.equal(slugs.get("Legacy Targe"), "Shields_str_dex");
    assert.equal(slugs.get("Legacy Crest Shield"), "Shields_str_int");
  });

  it("sorts parseGemsLua deterministically by code-point grantedEffectId and id when gem names collide", () => {
    // Code-point order puts 'B' (66) < '_' (95) < 'a' (97), unlike ICU localeCompare ('_' < 'a' < 'B').
    const entryUpper = `
  ["Metadata/Items/Gems/SkillGemSparkB"] = {
    name = "Spark",
    gameId = "Metadata/Items/Gems/SkillGemSparkB",
    variantId = "SparkB",
    grantedEffectId = "SparkBPlayer",
    tags = { spell = true, lightning = true },
    naturalMaxLevel = 20,
    reqInt = 50,
  },`;
    const entryUnderscore = `
  ["Metadata/Items/Gems/SkillGemSpark_A"] = {
    name = "Spark",
    gameId = "Metadata/Items/Gems/SkillGemSpark_A",
    variantId = "Spark_A",
    grantedEffectId = "Spark_APlayer",
    tags = { spell = true, lightning = true },
    naturalMaxLevel = 20,
    reqInt = 50,
  },`;
    const entryLower = `
  ["Metadata/Items/Gems/SkillGemSparkLower"] = {
    name = "Spark",
    gameId = "Metadata/Items/Gems/SkillGemSparkLower",
    variantId = "Sparka",
    grantedEffectId = "SparkaPlayer",
    tags = { spell = true, lightning = true },
    naturalMaxLevel = 20,
    reqInt = 50,
  },`;
    const entrySameEffectAltId = `
  ["Metadata/Items/Gems/SkillGemSpark_Alt"] = {
    name = "Spark",
    gameId = "Metadata/Items/Gems/SkillGemSpark_Alt",
    variantId = "SparkB",
    grantedEffectId = "SparkBPlayer",
    tags = { spell = true, lightning = true },
    naturalMaxLevel = 20,
    reqInt = 50,
  },`;

    const forward = parseGemsLua(
      `return {\n${entryLower}\n${entryUnderscore}\n${entrySameEffectAltId}\n${entryUpper}\n}`,
    );
    const reversed = parseGemsLua(
      `return {\n${entryUpper}\n${entrySameEffectAltId}\n${entryUnderscore}\n${entryLower}\n}`,
    );

    const orderKey = (g: (typeof forward)[number]) => `${g.name}|${g.grantedEffectId}|${g.id}`;
    assert.deepEqual(
      forward.map(orderKey),
      [
        "Spark|SparkBPlayer|Metadata/Items/Gems/SkillGemSparkB",
        "Spark|SparkBPlayer|Metadata/Items/Gems/SkillGemSpark_Alt",
        "Spark|Spark_APlayer|Metadata/Items/Gems/SkillGemSpark_A",
        "Spark|SparkaPlayer|Metadata/Items/Gems/SkillGemSparkLower",
      ],
      "expected deterministic code-point ordering for grantedEffectId and id tie-breaks",
    );
    assert.deepEqual(reversed.map(orderKey), forward.map(orderKey));
  });
});
