// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  D2CORE_COMMENT_QUERY_FN,
  D2CORE_PLAN_DETAIL_FN,
  parseD2CorePlanDetailPayload,
} from "../src/build_import/d2core/client.js";
import { convertD2CorePlanToPob2Xml } from "../src/build_import/d2core/convert.js";
import {
  createEmptyD2CoreEngineTables,
  type D2CoreEngineTables,
  loadD2CoreEngineTables,
  parseBasesLuaText,
  parseFlavourTextLua,
  parseModRunesNamesLua,
  parseModTableLua,
  parseTradeSiteSpecificSkillsLua,
  parseTreeNodeLookupsLua,
} from "../src/build_import/d2core/engine_tables.js";
import {
  FLAG_CORRUPTED,
  FLAG_MIRRORED,
  FLAG_SANCTIFIED,
  renderD2CoreItem,
} from "../src/build_import/d2core/items.js";
import {
  parseD2CorePassives,
  replayD2CorePassiveHistory,
  resolveD2CoreClassSpec,
} from "../src/build_import/d2core/passives.js";
import { parseStatDescriptionsLua } from "../src/build_import/d2core/stat_describer.js";
import { resolvePoe2BuildSource } from "../src/build_import/resolver.js";
import { GameDataStore } from "../src/game_data/store.js";

function buildFixtureTables(): D2CoreEngineTables {
  const baseByMetadata = new Map<string, { readonly name: string; readonly type: string }>();
  parseBasesLuaText(
    `
itemBases["Metadata/Items/Weapons/TwoHandWeapons/Bows/FourBow9"] = { name = "Warmonger Bow", type = "Bow", }
itemBases["Metadata/Items/Amulets/FourAmulet9"] = { name = "Solar Amulet", type = "Amulet", }
itemBases["Metadata/Items/Armours/BodyArmours/FourBodyStrDex5"] = { name = "Full Wyrmscale", type = "Body Armour", }
itemBases["Metadata/Items/Weapons/OneHandWeapons/Sceptres/FourSceptre13"] = { name = "Rattling Sceptre", type = "Sceptre", }
itemBases["Metadata/Items/Jewels/JewelDiamond"] = { name = "Diamond", type = "Jewel", }
itemBases["Metadata/Items/Jewels/JewelTimeless"] = { name = "Timeless Jewel", type = "Jewel", }
`,
    baseByMetadata,
  );
  const uniqueNameById = parseFlavourTextLua(`return {
  { ["id"] = "FourUniqueBodyStrDex5", ["name"] = "Belly of the Beast", },
  { ["id"] = "FourUniqueJewel8", ["name"] = "Prism of Belief", },
  { ["id"] = "FourUniqueJewel4", ["name"] = "Megalomaniac", },
  { ["id"] = "FourUniqueJewelFromNothing", ["name"] = "From Nothing", },
  { ["id"] = "FourUniqueJewelControlled", ["name"] = "Controlled Metamorphosis", },
  { ["id"] = "FourUniqueJewelTimeless1", ["name"] = "Heroic Tragedy", },
  { ["id"] = "FourUniqueJewelHeart", ["name"] = "Heart of the Well", },
}`);
  const modTextById = new Map<string, readonly string[]>();
  parseModTableLua(
    `return {
\t["UniqueHeartFireExtra"] = { type = "Prefix", affix = "", "Gain (6-10)% of Damage as Extra Fire Damage", statOrder = { 100 }, level = 1, },
\t["FallbackRangeMod"] = { type = "Suffix", affix = "", "+(10-20) to Strength", statOrder = { 101 }, level = 1, },
}`,
    modTextById,
  );
  const statDescIndex = parseStatDescriptionsLua(`return {
\t[1]={
\t\t[1]={
\t\t\t[1]={ limit={ [1]={ [1]="#", [2]="#" } }, text="+{0} to maximum Life" }
\t\t},
\t\tstats={ [1]="base_maximum_life" }
\t},
\t[2]={
\t\t[1]={
\t\t\t[1]={ limit={ [1]={ [1]="#", [2]="#" } }, text="{0}% increased Physical Damage" }
\t\t},
\t\tstats={ [1]="local_physical_damage_+%" }
\t},
\t[36]={
\t\t[1]={
\t\t\t[1]={
\t\t\t\tlimit={ [1]={ [1]=6, [2]=6 }, [2]={ [1]="#", [2]="#" }, [3]={ [1]=1, [2]=1 }, [4]={ [1]="#", [2]="#" } },
\t\t\t\ttext="Remembrancing {1} songworthy deeds by the line of Vorana\\nPassives in radius are Conquered by the Kalguur"
\t\t\t}
\t\t},
\t\tstats={ [1]="local_unique_jewel_alternate_tree_version", [2]="local_unique_jewel_alternate_tree_seed", [3]="local_unique_jewel_alternate_tree_keystone", [4]="local_unique_jewel_alternate_tree_internal_revision" }
\t},
}`);
  const specificSkillById = parseTradeSiteSpecificSkillsLua(`return {
  { ["id"] = "explicit.stat_448592698|54", ["text"] = "+# to Level of all Oil Grenade Skills", ["type"] = "explicit", },
}`);
  const runeNames = parseModRunesNamesLua(`return {
\t["Greater Iron Rune"] = { },
\t["Soul Core of Tacati"] = { },
\t["Primate Idol"] = { },
}`);
  const { notableByStringId, nodeNameByHash } = parseTreeNodeLookupsLua(`return {
  nodes={
    [53214]={ isNotable=true, name="Leadership", skill=53214, stringId="auras23" },
    [22001]={ isNotable=true, name="Wild Storm", skill=22001, stringId="storm1" },
    [33001]={ isKeystone=true, name="Resolute Technique", skill=33001 },
  }
}`);

  const gemIceShot = {
    name: "Ice Shot",
    gemId: "Metadata/Items/Gems/SkillGemIceShot",
    skillId: "IceShotPlayer",
    variantId: "IceShot",
    isSupport: false,
    isItemGranted: false,
  };
  const gemMartialTempo = {
    name: "Rapid Attacks II",
    gemId: "Metadata/Items/Gems/SupportGemMartialTempoTwo",
    skillId: "SupportMartialTempoTwoPlayer",
    variantId: "SupportMartialTempoTwo",
    isSupport: true,
    isItemGranted: false,
  };
  const gemSkeletalWarrior = {
    name: "Skeletal Warrior",
    baseTypeName: "Skeletal Warrior Minion",
    gemId: "Metadata/Items/Gems/SkillGemSkeletalWarriorWeaponSkill",
    skillId: "SkeletalWarriorWeaponSkill",
    variantId: "SkeletalWarriorWeaponSkill",
    isSupport: false,
    isItemGranted: true,
  };

  return createEmptyD2CoreEngineTables({
    treeVersion: "1_0",
    baseByMetadata,
    uniqueNameById,
    modTextById,
    statDescIndex,
    specificSkillById,
    notableByStringId,
    nodeNameByHash,
    runeNames,
    soulCoreMetadataToEn: new Map([["Metadata/Items/SoulCores/TalismanMonkey", "Primate Idol"]]),
    gemByGameId: new Map([
      ["metadata/items/gems/skillgemiceshot", gemIceShot],
      ["metadata/items/gems/supportgemmartialtempotwo", gemMartialTempo],
      ["metadata/items/gems/skillgemskeletalwarriorweaponskill", gemSkeletalWarrior],
    ]),
    gemByTailLower: new Map([
      ["skillgemiceshot", gemIceShot],
      ["supportgemmartialtempotwo", gemMartialTempo],
      ["skillgemskeletalwarriorweaponskill", gemSkeletalWarrior],
    ]),
    gemByVariantLower: new Map([
      ["iceshot", gemIceShot],
      ["fasterattack", gemMartialTempo],
    ]),
  });
}

describe("d2core passive replay, special jewels, gear & multi-variant conversion", () => {
  it("replays history sequentially with remove blocks, position truncation, weapon sets 1..3, and 1.0 classes", () => {
    const replayed = replayD2CorePassiveHistory(
      [
        100,
        101,
        { id: 201, set: 1 },
        { id: 202, set: 2 },
        { id: 203, set: 3 },
        { remove: [101, { id: 202, set: 2 }], add: [105, { id: 204, set: 2 }] },
        999, // truncated by position=6
      ],
      6,
    );
    assert.deepEqual(replayed.nodes, [100, 105, 201, 203, 204]);
    assert.deepEqual(replayed.ws1, [201]);
    assert.deepEqual(replayed.ws2, [204]);
    assert.deepEqual(replayed.ws3, [203]);

    assert.equal(
      resolveD2CoreClassSpec("StrDexFour", "Duelist1")?.ascendancyName,
      "Master at Arms",
    );
    assert.equal(resolveD2CoreClassSpec("StrDexFour", "Duelist2")?.ascendancyName, "Knight");
    assert.equal(resolveD2CoreClassSpec("DexIntFour", "Shadow1")?.ascendancyName, "Assassin");
    assert.equal(resolveD2CoreClassSpec("DexIntFour", "Shadow2")?.ascendancyName, "Infiltrator");
    assert.equal(
      resolveD2CoreClassSpec("StrDexFourb", "Mercenary3")?.ascendancyName,
      "Gemling Legionnaire",
    );

    const parsed = parseD2CorePassives(
      JSON.stringify({
        passive_tree: {
          charClass: "DexFour",
          ascendancy: "Ranger1",
          active: 0,
          variants: [
            {
              history: [10, 20, 30],
              attributes: { "10": 0, "20": 1, "30": 2, "999": 0 },
              jewels: { "26725": { base: "Metadata/Items/Jewels/JewelDiamond" } },
            },
          ],
        },
      }),
      undefined,
      undefined,
    );
    assert.deepEqual(parsed.attrNodes, { str: [10], dex: [20], int: [30] });
    assert.equal(parsed.jewels.has(26725), true);
  });

  it("renders flags, catalysts, instills, SoulCores, unparsedMods, flavourless fallback, and all 6 special unique jewels", () => {
    const tables = buildFixtureTables();
    const warnings = new Set<string>();

    // Rare Amulet with catalyst, instill, fractured/crafted mods, flags, unparsedMod
    const amulet = renderD2CoreItem(
      {
        base: "Metadata/Items/Amulets/FourAmulet9",
        rarity: "rare",
        name: "Doom Collar",
        ilvl: 82,
        quality: 20,
        qualityType: "JewelleryQualityAttack",
        flags: FLAG_CORRUPTED | FLAG_SANCTIFIED | FLAG_MIRRORED,
        instilled: ["auras23"],
        sockets: [
          "Metadata/Items/SoulCores/RuneEnhanceGreater",
          "Metadata/Items/SoulCores/TalismanMonkey",
          "Metadata/Items/SoulCores/RuneSpecial99",
          null,
        ],
        mods: [
          { group: "fractured", id: "IncreasedLife8", values: { base_maximum_life: 132 } },
          { group: "crafted", id: "FallbackRangeMod", values: { additional_strength: 18 } },
        ],
        sourceImport: { unparsedMods: ["Custom legacy line"] },
      },
      tables,
      warnings,
    );
    assert.ok(amulet !== null);
    assert.ok(amulet.text.includes("Catalyst: Reaver\nCatalystQuality: 20"));
    assert.ok(amulet.text.includes("Sockets: S S S S"));
    assert.ok(amulet.text.includes("Rune: Greater Iron Rune"));
    assert.ok(amulet.text.includes("Rune: Primate Idol"));
    assert.ok(amulet.text.includes("{enchant}Allocates Leadership"));
    assert.ok(amulet.text.includes("{fractured}+132 to maximum Life"));
    assert.ok(amulet.text.includes("{crafted}+18 to Strength"));
    assert.ok(amulet.text.includes("Custom legacy line"));
    assert.ok(amulet.text.includes("Mirrored\nSanctified\nCorrupted"));
    assert.ok([...warnings].some((w) => w.includes("RuneSpecial99")));
    assert.ok([...warnings].some((w) => w.includes("Custom legacy line")));

    // 1. Prism of Belief
    const prism = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewel8",
        rarity: "unique",
        flags: FLAG_CORRUPTED,
        mods: [
          {
            group: "unique",
            id: "UniqueJewelSpecificSkillLevelBonus1",
            values: {
              "unique_jewel_specific_skill_level_+_level": 2,
              "unique_jewel_specific_skill_level_+_skill": 54,
            },
          },
        ],
      },
      tables,
      warnings,
    );
    assert.ok(prism?.text.includes("Prism of Belief"));
    assert.ok(prism?.text.includes("+2 to Level of all Oil Grenade Skills"));

    // 2. Megalomaniac
    const mega = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewel4",
        rarity: "unique",
        mods: [
          { group: "unique", id: "Mega1", values: { unique_jewel_grants_notable_hash_1: 53214 } },
          { group: "unique", id: "Mega2", values: { unique_jewel_grants_notable_hash_2: 22001 } },
        ],
      },
      tables,
      warnings,
    );
    assert.ok(mega?.text.includes("{enchant}Allocates Leadership"));
    assert.ok(mega?.text.includes("{enchant}Allocates Wild Storm"));

    // 3. From Nothing (MUST emit Radius: Small to prevent PoB2 NodeInKeystoneRadius crash!)
    const fromNothing = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewelFromNothing",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "FromNothingKeystone",
            values: {
              local_unique_jewel_disconnected_passives_can_be_allocated_around_keystone_hash: 33001,
            },
          },
        ],
      },
      tables,
      warnings,
    );
    assert.ok(fromNothing?.text.includes("Radius: Small"));
    assert.ok(
      fromNothing?.text.includes(
        "Passives in Radius of Resolute Technique can be Allocated without being connected to your tree",
      ),
    );

    // 4. Controlled Metamorphosis
    const controlled = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewelControlled",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "RingRadius",
            values: { local_jewel_variable_ring_radius_value: 6 },
          },
        ],
      },
      tables,
      warnings,
    );
    assert.ok(controlled?.text.includes("Radius: Variable"));
    assert.ok(controlled?.text.includes("Only affects Passives in Large Ring"));

    // 5. Timeless Jewel
    const timeless = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelTimeless",
        unique: "FourUniqueJewelTimeless1",
        rarity: "unique",
        mods: [
          {
            group: "unique",
            id: "TimelessMod",
            values: {
              local_unique_jewel_alternate_tree_version: 6,
              local_unique_jewel_alternate_tree_seed: 2450,
              local_unique_jewel_alternate_tree_keystone: 1,
              local_unique_jewel_alternate_tree_internal_revision: 1,
            },
          },
        ],
      },
      tables,
      warnings,
    );
    assert.ok(timeless?.text.includes("Radius: Very Large"));
    assert.ok(timeless?.text.includes("Remembrancing 2450 songworthy deeds by the line of Vorana"));
    assert.ok(timeless?.text.includes("Historic"));

    // 6. Heart of the Well + Flavourless unique fallback
    const heart = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelDiamond",
        unique: "FourUniqueJewelHeart",
        rarity: "unique",
        mods: [{ group: "unique", id: "UniqueHeartFireExtra", values: { extra_fire: 9 } }],
      },
      tables,
      warnings,
    );
    assert.ok(heart?.text.includes("Heart of the Well"));
    assert.ok(heart?.text.includes("Gain 9% of Damage as Extra Fire Damage"));

    const flavourless = renderD2CoreItem(
      {
        base: "Metadata/Items/Armours/BodyArmours/FourBodyStrDex5",
        unique: "FourUniqueNoFlavour1",
        name: "Custom Unflavoured Unique",
        rarity: "unique",
      },
      tables,
      warnings,
    );
    assert.ok(flavourless?.text.includes("Custom Unflavoured Unique"));
  });

  it("converts multi-variant builds, skips empty twink stub by default, aligns fromItem grantedSkill, and degrades legacy seasons", async () => {
    const tables = buildFixtureTables();
    const plan = parseD2CorePlanDetailPayload(
      {
        data: {
          _id: "MULTI1",
          game: "poe2",
          season: "poe2-conquerors",
          title: "Multi Variant Build",
          owner: "u1",
          owner_nick: "Tester",
          char: "Ranger",
          ascendancy: "Deadeye",
          variants: [
            {
              name: "Act 1",
              level: 14,
              passives: JSON.stringify({
                passive_tree: {
                  charClass: "DexFour",
                  ascendancy: "Ranger1",
                  active: 0,
                  variants: [{ history: [100, 101] }],
                },
              }),
              skill: {
                "0_0": { key: "Metadata/Items/Gem/SkillGemIceShot", level: 5, weaponSet: 1 },
              },
              gear: { schemaVersion: 1, active: 0, sets: [{ slots: {} }], items: {} },
            },
            {
              name: "Endgame",
              level: 90,
              storyRewards: {
                "titan-medallion": "duration",
                "venom-draught": "stun",
                "great-white-one": "kaom",
                "seven-pillars": "resistances",
              },
              passives: JSON.stringify({
                passive_tree: {
                  charClass: "DexFour",
                  ascendancy: "Ranger1",
                  active: 0,
                  variants: [{ history: [100, 101, { id: 200, set: 2 }] }],
                },
              }),
              skillGroupOrder: [1, 0],
              skill: {
                "0_0": {
                  key: "Metadata/Items/Gems/SkillGemSkeletalWarriorWeaponSkill",
                  level: 16,
                  fromItem: true,
                  weaponSet: 0,
                },
                "0_1": { key: "Metadata/Items/Gems/SupportGemMartialTempoTwo", level: 1 },
                "1_0": { key: "Metadata/Items/Gem/SkillGemIceShot", level: 20, weaponSet: 2 },
                "1_1": { key: "Metadata/Items/Gems/SupportGemMartialTempoTwo", level: 1 },
              },
              gear: {
                schemaVersion: 1,
                active: 0,
                sets: [{ slots: { Offhand: "scep1" } }],
                items: {
                  scep1: {
                    base: "Metadata/Items/Weapons/OneHandWeapons/Sceptres/FourSceptre13",
                    rarity: "rare",
                    grantedSkill: "Metadata/Items/Gems/SkillGemSkeletalWarriorWeaponSkill",
                    mods: [],
                  },
                },
              },
            },
            {
              name: "Twink uniques",
              level: 100,
              passives: null,
              skill: {},
              gear: { schemaVersion: 1, active: 0, sets: [{ slots: {} }], items: {} },
            },
          ],
        },
      },
      "MULTI1",
    );

    // Default skips empty Twink uniques (#3) and activates Endgame (#2)
    const converted = convertD2CorePlanToPob2Xml(plan, { tables });
    assert.equal(converted.activeVariantIndex, 2);
    assert.equal(converted.activeVariantName, "Endgame");
    assert.ok(converted.xml.includes('<Tree activeSpec="2">'));
    assert.ok(converted.xml.includes('<SkillSet id="2" title="Endgame">'));
    assert.ok(converted.xml.includes('set1="false" set2="true" set3="false"'));
    assert.ok(converted.xml.includes('source="Item:1:'));
    assert.ok(converted.xml.includes('slot="Weapon 2"'));
    assert.ok(converted.xml.includes('name="questAct 4Eye of HinekoraTribal Medicine"'));
    assert.ok(converted.xml.includes('name="questInterlude 2QimahSeven Pillars"'));

    // Explicit &var=1 selects Act 1
    const explicit = convertD2CorePlanToPob2Xml(plan, { tables, activeVariant: 1 });
    assert.equal(explicit.activeVariantIndex, 1);
    assert.ok(explicit.xml.includes('<Tree activeSpec="1">'));

    // Legacy season (empty gear + top-level passives) degrades gracefully with warning
    const legacyPlan = parseD2CorePlanDetailPayload(
      {
        data: {
          _id: "1BxR",
          game: "poe2",
          season: "poe2-dawn",
          title: "Legacy 0.3 Monk",
          char: "Monk",
          ascendancy: "Invoker",
          passives: {
            passive_tree: {
              charClass: "DexIntFourb",
              ascendancy: "Monk2",
              active: 0,
              variants: [{ history: [10364, 42857] }],
            },
          },
          variants: [{ gear: {}, skill: { "0_0": { key: "IceShot" } } }],
        },
      },
      "1BxR",
    );
    const legacyRes = convertD2CorePlanToPob2Xml(legacyPlan, { tables });
    assert.equal(legacyRes.className, "Monk");
    assert.equal(legacyRes.ascendancyName, "Invoker");
    assert.equal(legacyRes.stats.passiveNodes, 2);
    assert.ok(legacyRes.warnings.some((w) => w.includes("Legacy d2core season")));

    // End-to-end resolvePoe2BuildSource via loopback HTTP
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer | string) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        assert.ok(isRecord(parsed));
        const fn = parsed.function_name;
        res.writeHead(200, { "Content-Type": "application/json" });
        const inner =
          fn === D2CORE_PLAN_DETAIL_FN
            ? {
                data: {
                  _id: "LOOP1",
                  game: "poe2",
                  season: "poe2-conquerors",
                  title: "Loopback Build",
                  char: "Ranger",
                  ascendancy: "Deadeye",
                  variants: [
                    {
                      name: "Main",
                      level: 85,
                      passives: JSON.stringify({
                        passive_tree: {
                          charClass: "DexFour",
                          ascendancy: "Ranger1",
                          active: 0,
                          variants: [{ history: [100] }],
                        },
                      }),
                      skill: {},
                      gear: { schemaVersion: 1, active: 0, sets: [{ slots: {} }], items: {} },
                    },
                  ],
                },
              }
            : fn === D2CORE_COMMENT_QUERY_FN
              ? { data: [], total: 0, hasNextPage: false }
              : {};
        res.end(JSON.stringify({ code: "0", data: { response_data: JSON.stringify(inner) } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr !== null && typeof addr === "object");
      const resolved = await resolvePoe2BuildSource(
        "https://www.d2core.com/poe2/planner?bd=LOOP1",
        {
          d2coreApiBaseUrl: `http://127.0.0.1:${addr.port}/web`,
          allowLoopbackForTest: true,
        },
      );
      assert.equal(resolved.sourceKind, "d2core_url");
      assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
      assert.equal(resolved.summary.provider, "d2core");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("wires official GameDataStore SoulCores SSOT into loadD2CoreEngineTables and preserves override priority", () => {
    const store = new GameDataStore();
    const catalog = store.getRuneInstillData();
    assert.ok(
      Object.keys(catalog.soulCoreMetadataToEn).length >= 300,
      "Expected shipped rune_instill_catalog.json.gz to carry >= 300 SoulCore mappings",
    );

    const tablesFromStore = loadD2CoreEngineTables({ store });
    assert.equal(
      tablesFromStore.resolveSoulCoreMetadata("Metadata/Items/SoulCores/RuneSpecial15"),
      "Courtesan Mannan's Rune of Cruelty",
    );
    assert.equal(
      tablesFromStore.resolveSoulCoreMetadata("Metadata/Items/SoulCores/SoulCoreLight"),
      "Soul Core of Azcapa",
    );
    assert.equal(
      tablesFromStore.resolveSoulCoreMetadata("Metadata/Items/SoulCores/TalismanMonkey"),
      "Primate Idol",
    );
    assert.equal(
      tablesFromStore.resolveSoulCoreMetadata("Metadata/Items/SoulCores/TalismanSpecial7"),
      "Idol of Ralakesh",
    );
    assert.equal(
      tablesFromStore.resolveSoulCoreMetadata("Metadata/Items/SoulCores/RuneOlrothsLegacyMjölner"),
      "Legacy of Mjolner",
    );
    assert.equal(
      tablesFromStore.resolveSoulCoreMetadata("Metadata/Items/SoulCores/RuneOlrothsLegacyMjolner"),
      "Legacy of Mjolner",
    );

    const warnings = new Set<string>();
    const rendered = renderD2CoreItem(
      {
        rarity: 2,
        name: "Doom Fang",
        base: "Metadata/Items/Weapons/TwoHandWeapons/Bows/FourBow16",
        sockets: [
          "Metadata/Items/SoulCores/RuneSpecial15",
          "Metadata/Items/SoulCores/SoulCoreLight",
          "Metadata/Items/SoulCores/TalismanMonkey",
          "Metadata/Items/SoulCores/TalismanSpecial7",
        ],
      },
      {
        ...tablesFromStore,
        baseByMetadata: new Map([
          [
            "metadata/items/weapons/twohandweapons/bows/fourbow16",
            { name: "Gemini Bow", type: "Bow" },
          ],
        ]),
      },
      warnings,
    );
    assert.ok(rendered !== null);
    assert.ok(rendered.text.includes("Rune: Courtesan Mannan's Rune of Cruelty"));
    assert.ok(rendered.text.includes("Rune: Soul Core of Azcapa"));
    assert.ok(rendered.text.includes("Rune: Primate Idol"));
    assert.ok(rendered.text.includes("Rune: Idol of Ralakesh"));
    assert.equal(
      [...warnings].filter((w) => w.includes("Unmapped SoulCore")).length,
      0,
      `Expected 0 unmapped SoulCore warnings, got: ${[...warnings].join("; ")}`,
    );

    // Explicit soulCoreMetadataToEn injection must override the SSOT map without polluting cache.
    const overridden = loadD2CoreEngineTables({
      store,
      soulCoreMetadataToEn: new Map([
        ["Metadata/Items/SoulCores/RuneSpecial15", "Custom Test Override Rune"],
      ]),
    });
    assert.equal(
      overridden.resolveSoulCoreMetadata("Metadata/Items/SoulCores/RuneSpecial15"),
      "Custom Test Override Rune",
    );
    assert.equal(
      overridden.resolveSoulCoreMetadata("Metadata/Items/SoulCores/SoulCoreLight"),
      "Soul Core of Azcapa",
    );
    assert.equal(
      loadD2CoreEngineTables({ store }).resolveSoulCoreMetadata(
        "Metadata/Items/SoulCores/RuneSpecial15",
      ),
      "Courtesan Mannan's Rune of Cruelty",
    );
  });
});
