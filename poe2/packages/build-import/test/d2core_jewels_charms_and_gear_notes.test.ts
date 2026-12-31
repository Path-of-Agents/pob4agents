// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseD2CorePlanDetailPayload } from "../src/build_import/d2core/client.js";
import { convertD2CorePlanToPob2Xml } from "../src/build_import/d2core/convert.js";
import {
  createEmptyD2CoreEngineTables,
  type D2CoreEngineTables,
  parseBasesLuaText,
  parseFlavourTextLua,
  parseModTableLua,
} from "../src/build_import/d2core/engine_tables.js";
import { renderD2CoreItem } from "../src/build_import/d2core/items.js";
import {
  extractD2CoreNotesDocument,
  formatD2CoreNotesForPob2Xml,
} from "../src/build_import/d2core/notes.js";
import { renderD2CoreNotesMarkdown } from "../src/build_import/d2core/notes_render.js";
import { parseD2CorePassives } from "../src/build_import/d2core/passives.js";
import { parseStatDescriptionsLua } from "../src/build_import/d2core/stat_describer.js";

function buildTables(): D2CoreEngineTables {
  const baseByMetadata = new Map<string, { readonly name: string; readonly type: string }>();
  parseBasesLuaText(
    `
itemBases["Metadata/Items/Jewels/JewelInt"] = { name = "Sapphire", type = "Jewel", }
itemBases["Metadata/Items/Jewels/JewelRadiusInt"] = { name = "Time-Lost Sapphire", type = "Jewel", }
itemBases["Metadata/Items/Jewels/JewelDiamond"] = { name = "Diamond", type = "Jewel", }
itemBases["Metadata/Items/Jewels/JewelTimeless"] = { name = "Timeless Jewel", type = "Jewel", }
itemBases["Metadata/Items/Flasks/CharmBase1"] = { name = "Thawing Charm", type = "Charm", }
itemBases["Metadata/Items/Armours/Shields/FourShieldStr9VerisiumUnique4"] = { name = "Runemastered Crucible Tower Shield", type = "Tower Shield", }
itemBases["Metadata/Items/Armours/Helmets/FourHelmetStrInt7"] = { name = "Lavish Crown", type = "Helmet", }
itemBases["Metadata/Items/Armours/Gloves/FourGlovesStrIntUnique1"] = { name = "Tethering Bands", type = "Gloves", }
itemBases["Metadata/Items/Amulets/FourAmulet9"] = { name = "Solar Amulet", type = "Amulet", }
`,
    baseByMetadata,
  );
  const uniqueNameById = parseFlavourTextLua(`return {
  { ["id"] = "FourUniqueExpedition1", ["name"] = "Svalinn", },
  { ["id"] = "FourUniqueHelmetStrInt10", ["name"] = "The Hallowed Monarch", },
  { ["id"] = "FourUniqueJewelTimeless1", ["name"] = "Heroic Tragedy", },
}`);
  const modTextById = new Map<string, readonly string[]>();
  const jewelRadiusNodeTypeByModId = new Map<string, 1 | 2>();
  parseModTableLua(
    `return {
\t["JewelRadiusMinionDamage"] = { type = "Prefix", affix = "Authoritative", "Minions deal (1-2)% increased Damage", statOrder = { 1945 }, level = 1, nodeType = 1, },
\t["JewelRadiusMinionCriticalChance"] = { type = "Suffix", affix = "of Marshalling", "Minions have (6-9)% increased Critical Hit Chance", statOrder = { 9638 }, level = 1, nodeType = 2, },
\t["JewelRadiusUpgradeMedium"] = { type = "Suffix", affix = "of Expansion", "Upgrades Radius to Medium", statOrder = { 9900 }, level = 1, },
}`,
    modTextById,
    jewelRadiusNodeTypeByModId,
  );
  const statDescIndex = parseStatDescriptionsLua(`return {
\t[1]={
\t\t[1]={
\t\t\t[1]={ limit={ [1]={ [1]="#", [2]="#" } }, text="Minions deal {0}% increased Damage" }
\t\t},
\t\tstats={ [1]="minion_damage_+%" }
\t},
\t[2]={
\t\t[1]={
\t\t\t[1]={ limit={ [1]={ [1]="#", [2]="#" } }, text="Minions have {0}% increased Critical Hit Chance" }
\t\t},
\t\tstats={ [1]="minion_critical_strike_chance_+%" }
\t},
\t[3]={
\t\t[1]={
\t\t\t[1]={ limit={ [1]={ [1]="#", [2]="#" } }, text="+{0} to maximum Life" }
\t\t},
\t\tstats={ [1]="base_maximum_life" }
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
    modTextById,
    jewelRadiusNodeTypeByModId,
    statDescIndex,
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

describe("d2core passive jewels resolution, Charm 4-6 slots, gear additional_text, and verified granted-skill mods", () => {
  it("resolves numeric/string jewel itemIds via parsed.items, keeps inline object compat, and warns on invalid/missing/prototype ids", () => {
    const rawPassivesJson = JSON.stringify({
      passive_tree: {
        charClass: "StrDexFour",
        ascendancy: "Duelist2",
        active: 1,
        variants: [
          {
            history: [1000],
            jewels: { "1000": 99 },
          },
          {
            history: [
              6230, 20785, 23788, 24912, 30001, 30002, 30003, 30004, 30005, 30006, 30007, 30008,
            ],
            jewels: {
              "6230": 7,
              "20785": "8",
              "23788": " 0 ",
              "24912": { base: "Metadata/Items/Jewels/JewelInt", rarity: "rare" },
              "30001": 999,
              "30002": -1,
              "30003": 1.5,
              "30004": "constructor",
              "30005": "__proto__",
              "30006": "07",
              "30007": null,
              "30008": 404,
              ["__proto__"]: 7,
              constructor: 7,
            },
          },
        ],
      },
      items: {
        "0": { base: "Metadata/Items/Jewels/JewelInt", rarity: "rare", name: "Zero Id Jewel" },
        "7": {
          base: "Metadata/Items/Jewels/JewelRadiusInt",
          rarity: "rare",
          name: "Issue 517 Repro",
        },
        "8": { base: "Metadata/Items/Jewels/JewelDiamond", rarity: "unique", name: "String Id" },
        "99": { base: "Metadata/Items/Jewels/JewelInt", rarity: "rare", name: "Inactive Variant" },
        "404": "not-an-object",
      },
    });

    // Also verify non-finite number handling on object input (JSON.stringify turns NaN/Infinity to null).
    const parsed = parseD2CorePassives(rawPassivesJson, undefined, undefined);
    assert.equal(parsed.jewels.size, 4);
    assert.equal(parsed.jewels.get(6230)?.name, "Issue 517 Repro");
    assert.equal(parsed.jewels.get(20785)?.name, "String Id");
    assert.equal(parsed.jewels.get(23788)?.name, "Zero Id Jewel");
    assert.equal(parsed.jewels.get(24912)?.base, "Metadata/Items/Jewels/JewelInt");
    assert.equal(parsed.jewels.has(1000), false, "Inactive passive-tree variant jewel excluded");

    assert.ok(parsed.warnings.some((w) => w.includes("Missing d2core passive jewel itemId '999'")));
    assert.ok(parsed.warnings.some((w) => w.includes("Missing d2core passive jewel itemId '404'")));
    assert.ok(parsed.warnings.some((w) => w.includes("at node 30002 skipped: -1")));
    assert.ok(parsed.warnings.some((w) => w.includes("at node 30003 skipped: 1.5")));
    assert.ok(parsed.warnings.some((w) => w.includes("at node 30004 skipped: constructor")));
    assert.ok(parsed.warnings.some((w) => w.includes("at node 30005 skipped: __proto__")));
    assert.ok(parsed.warnings.some((w) => w.includes("at node 30006 skipped: 07")));
    assert.ok(parsed.warnings.some((w) => w.includes("reference at node 30007 skipped")));
    assert.ok(parsed.warnings.some((w) => w.includes("nodeId skipped: __proto__")));
    assert.ok(parsed.warnings.some((w) => w.includes("nodeId skipped: constructor")));

    const nonFinite = parseD2CorePassives(
      {
        passive_tree: {
          charClass: "DexFour",
          ascendancy: "Ranger1",
          active: 0,
          variants: [
            {
              history: [10, 11],
              jewels: { "10": Number.NaN, "11": Number.POSITIVE_INFINITY },
            },
          ],
        },
        items: {},
      },
      undefined,
      undefined,
    );
    assert.equal(nonFinite.jewels.size, 0);
    assert.equal(nonFinite.warnings.length, 2);
  });

  it("skips unallocated jewel sockets with warning when history is non-empty, while still resolving when history is empty", () => {
    const withAllocated = parseD2CorePassives(
      {
        passive_tree: {
          charClass: "StrDexFour",
          ascendancy: "Duelist2",
          active: 0,
          variants: [
            {
              history: [6230],
              jewels: { "6230": 7, "99999": 8 },
            },
          ],
        },
        items: {
          "7": { base: "Metadata/Items/Jewels/JewelInt", rarity: "rare", name: "Allocated" },
          "8": { base: "Metadata/Items/Jewels/JewelInt", rarity: "rare", name: "Dangling" },
        },
      },
      undefined,
      undefined,
    );
    assert.equal(withAllocated.jewels.size, 1);
    assert.equal(withAllocated.jewels.get(6230)?.name, "Allocated");
    assert.equal(withAllocated.jewels.has(99999), false);
    assert.ok(
      withAllocated.warnings.some((w) =>
        w.includes("Unallocated d2core passive jewel socket nodeId 99999 skipped."),
      ),
    );

    const withEmptyHistory = parseD2CorePassives(
      {
        passive_tree: {
          charClass: "StrDexFour",
          ascendancy: "Duelist2",
          active: 0,
          variants: [{ history: [], jewels: { "6230": 7 } }],
        },
        items: {
          "7": { base: "Metadata/Items/Jewels/JewelInt", rarity: "rare", name: "Minimal Repro" },
        },
      },
      undefined,
      undefined,
    );
    assert.equal(withEmptyHistory.jewels.size, 1);
    assert.equal(withEmptyHistory.jewels.get(6230)?.name, "Minimal Repro");
    assert.equal(withEmptyHistory.warnings.length, 0);
  });

  it("converts rare, Time-Lost radius, timeless jewels, and Charm 4-6 without itemId collisions across variants", () => {
    const tables = buildTables();
    const plan = parseD2CorePlanDetailPayload(
      {
        data: {
          _id: "ISS517",
          game: "poe2",
          season: "poe2-conquerors",
          title: "Jewels & Charms Plan",
          owner: "owner1",
          owner_nick: "Author",
          char: "Duelist",
          ascendancy: "Knight",
          variants: [
            {
              name: "With Jewels & 6 Charms",
              level: 96,
              passives: JSON.stringify({
                passive_tree: {
                  charClass: "StrDexFour",
                  ascendancy: "Duelist2",
                  active: 0,
                  variants: [
                    {
                      history: [6230, 23788, 63132],
                      jewels: { "6230": 7, "23788": 10, "63132": 1 },
                    },
                  ],
                },
                items: {
                  "7": {
                    base: "Metadata/Items/Jewels/JewelRadiusInt",
                    rarity: "rare",
                    ilvl: 100,
                    mods: [
                      {
                        id: "JewelRadiusImplicit",
                        group: "implicit",
                        values: { local_jewel_effect_base_radius: 1000 },
                      },
                      {
                        id: "JewelRadiusMinionDamage",
                        group: "explicit",
                        values: { "minion_damage_+%": 2 },
                      },
                      {
                        id: "JewelRadiusMinionCriticalChance",
                        group: "explicit",
                        values: { "minion_critical_strike_chance_+%": 9 },
                      },
                      {
                        id: "JewelRadiusUpgradeMedium",
                        group: "explicit",
                        values: {},
                      },
                    ],
                  },
                  "10": {
                    base: "Metadata/Items/Jewels/JewelInt",
                    rarity: "rare",
                    name: "Minion Gem",
                    mods: [
                      {
                        id: "JewelMinionDamage",
                        group: "explicit",
                        values: { "minion_damage_+%": 12 },
                      },
                    ],
                  },
                  "1": {
                    base: "Metadata/Items/Jewels/JewelTimeless",
                    unique: "FourUniqueJewelTimeless1",
                    rarity: "unique",
                    mods: [
                      {
                        id: "TimelessMod",
                        group: "unique",
                        values: {
                          local_unique_jewel_alternate_tree_version: 6,
                          local_unique_jewel_alternate_tree_seed: 2450,
                          local_unique_jewel_alternate_tree_keystone: 1,
                          local_unique_jewel_alternate_tree_internal_revision: 1,
                        },
                      },
                    ],
                  },
                },
              }),
              skill: {},
              gear: {
                schemaVersion: 1,
                active: 0,
                sets: [
                  {
                    slots: {
                      Amulet: "am1",
                      Charm1: "c1",
                      Charm2: "c2",
                      Charm3: "c3",
                      Charm4: "c4",
                      Charm5: "c5",
                      Charm6: "c6",
                    },
                  },
                ],
                items: {
                  am1: {
                    base: "Metadata/Items/Amulets/FourAmulet9",
                    rarity: "rare",
                    mods: [{ id: "Life1", group: "explicit", values: { base_maximum_life: 90 } }],
                  },
                  c1: { base: "Metadata/Items/Flasks/CharmBase1", rarity: "magic" },
                  c2: { base: "Metadata/Items/Flasks/CharmBase1", rarity: "magic" },
                  c3: { base: "Metadata/Items/Flasks/CharmBase1", rarity: "magic" },
                  c4: { base: "Metadata/Items/Flasks/CharmBase1", rarity: "magic" },
                  c5: { base: "Metadata/Items/Flasks/CharmBase1", rarity: "magic" },
                  c6: { base: "Metadata/Items/Flasks/CharmBase1", rarity: "magic" },
                },
              },
            },
            {
              name: "No Jewels Variant",
              level: 96,
              passives: JSON.stringify({
                passive_tree: {
                  charClass: "StrDexFour",
                  ascendancy: "Duelist2",
                  active: 0,
                  variants: [{ history: [6230], jewels: {} }],
                },
              }),
              skill: {},
              gear: {
                schemaVersion: 1,
                active: 0,
                sets: [{ slots: { Amulet: "am2" } }],
                items: {
                  am2: { base: "Metadata/Items/Amulets/FourAmulet9", rarity: "rare" },
                },
              },
            },
          ],
        },
      },
      "ISS517",
    );

    const v1 = convertD2CorePlanToPob2Xml(plan, { tables, activeVariant: 1 });
    assert.equal(v1.stats.equipments, 7);
    assert.equal(v1.stats.jewels, 3);
    assert.equal(
      v1.warnings.filter((w) => w.includes("Charm") || w.includes("JewelRadiusImplicit")).length,
      0,
      `Unexpected warnings: ${v1.warnings.join("; ")}`,
    );

    // Every <Item id="..."> across gear, charms, and jewels must be globally unique.
    const itemIds = [...v1.xml.matchAll(/<Item id="(\d+)">/g)].map((m) => Number(m[1]));
    assert.equal(itemIds.length, 11); // 7 V1 gear + 3 V1 jewels + 1 V2 gear
    assert.equal(new Set(itemIds).size, itemIds.length);

    // Charm 4, Charm 5, Charm 6 slots emitted cleanly.
    assert.match(v1.xml, /<Slot name="Charm 4" itemId="\d+"\/>/);
    assert.match(v1.xml, /<Slot name="Charm 5" itemId="\d+"\/>/);
    assert.match(v1.xml, /<Slot name="Charm 6" itemId="\d+"\/>/);

    // Time-Lost radius jewel rendered with Radius: Small, Small/Notable prefixes, and radius upgrade.
    assert.ok(v1.xml.includes("Time-Lost Sapphire\nItem Level: 100\nRadius: Small"));
    assert.ok(
      v1.xml.includes("Small Passive Skills in Radius also grant Minions deal 2% increased Damage"),
    );
    assert.ok(
      v1.xml.includes(
        "Notable Passive Skills in Radius also grant Minions have 9% increased Critical Hit Chance",
      ),
    );
    assert.ok(v1.xml.includes("Upgrades Radius to Medium"));
    // Timeless jewel rendered with Very Large + Historic.
    assert.ok(v1.xml.includes("Heroic Tragedy\nTimeless Jewel\nRadius: Very Large"));
    assert.ok(v1.xml.includes("Historic"));

    // Multi-variant isolation: Spec #1 has 3 sockets, Spec #2 has 0 sockets; activeVariant=2 reports jewels=0.
    const specBlocks = [...v1.xml.matchAll(/<Spec[\s\S]*?<\/Spec>/g)].map((m) => m[0]);
    assert.equal(specBlocks.length, 2);
    assert.equal([...(specBlocks[0]?.matchAll(/<Socket /g) ?? [])].length, 3);
    assert.equal([...(specBlocks[1]?.matchAll(/<Socket /g) ?? [])].length, 0);

    const v2 = convertD2CorePlanToPob2Xml(plan, { tables, activeVariant: 2 });
    assert.equal(v2.stats.jewels, 0);
    assert.equal(v2.stats.equipments, 1);
  });

  it("extracts per-slot gear buildGuides.additional_text into notes and XML <Notes> with active set fallback and dedup hygiene", () => {
    const tables = buildTables();
    const buildGuidesWithProto: Record<string, unknown> = {
      Offhand: {
        additional_text: "<p>【视频原件】格挡 29%，护甲 774。<br/>请按原件词缀核对。</p>",
      },
      Amulet: {
        additional_text: "【原件补充】双腐化原件未计入面板。",
      },
      Charm4: {
        additional_text: "第四护符防冰冻",
      },
      Helm: {
        additional_text: "   <p>   </p>  ",
      },
      Boots: {
        additional_text: "",
      },
    };
    Object.defineProperty(buildGuidesWithProto, "__proto__", {
      value: { additional_text: "should-be-ignored" },
      enumerable: true,
    });

    const plan = parseD2CorePlanDetailPayload(
      {
        data: {
          _id: "GNOTES",
          game: "poe2",
          season: "poe2-conquerors",
          title: "Gear Additional Text Test",
          owner: "u1",
          owner_nick: "Tester",
          char: "Duelist",
          ascendancy: "Knight",
          variants: [
            {
              name: "Main Set Active=1",
              level: 95,
              passives: JSON.stringify({
                passive_tree: {
                  charClass: "StrDexFour",
                  ascendancy: "Duelist2",
                  active: 0,
                  variants: [{ history: [100] }],
                },
              }),
              skill: {},
              gear: {
                schemaVersion: 1,
                active: 1,
                sets: [
                  {
                    slots: {},
                    buildGuides: {
                      Amulet: { additional_text: "INACTIVE_SET_0_NOTE" },
                    },
                  },
                  {
                    slots: {},
                    buildGuides: buildGuidesWithProto,
                  },
                ],
                items: {},
              },
            },
            {
              name: "Fallback Set Out-Of-Bounds",
              level: 90,
              passives: JSON.stringify({
                passive_tree: {
                  charClass: "StrDexFour",
                  ascendancy: "Duelist2",
                  active: 0,
                  variants: [{ history: [100] }],
                },
              }),
              skill: {},
              gear: {
                schemaVersion: 1,
                active: 99,
                sets: [
                  {
                    slots: {},
                    buildGuides: {
                      Ring2: { additional_text: "FALLBACK_SET_0_RING2" },
                    },
                  },
                ],
                items: {},
              },
            },
          ],
        },
      },
      "GNOTES",
    );

    const doc = extractD2CoreNotesDocument(plan, null);
    assert.ok(doc.availableSections.includes("gearNotes"));
    const v1GearSec = doc.variantNotes[0]?.sections.find((s) => s.id === "gearNotes");
    assert.ok(v1GearSec !== undefined);
    assert.equal(v1GearSec.title, "装备附加说明");
    assert.ok(v1GearSec.markdown.includes("- **Amulet**: 【原件补充】双腐化原件未计入面板。"));
    assert.ok(v1GearSec.markdown.includes("- **Weapon 2**: 【视频原件】格挡 29%，护甲 774。"));
    assert.ok(v1GearSec.markdown.includes("- **Charm 4**: 第四护符防冰冻"));
    assert.ok(!v1GearSec.markdown.includes("INACTIVE_SET_0_NOTE"));
    assert.ok(!v1GearSec.markdown.includes("Helmet"));
    assert.ok(!v1GearSec.markdown.includes("Boots"));
    assert.ok(!v1GearSec.markdown.includes("should-be-ignored"));

    // Variant 2 active=99 falls back cleanly to sets[0].
    const v2GearSec = doc.variantNotes[1]?.sections.find((s) => s.id === "gearNotes");
    assert.ok(v2GearSec?.markdown.includes("- **Ring 2**: FALLBACK_SET_0_RING2"));

    // --section gearNotes filtering works end-to-end.
    const filtered = extractD2CoreNotesDocument(plan, null, { section: "gearNotes", variant: 1 });
    assert.equal(filtered.variantNotes.length, 1);
    assert.equal(filtered.variantNotes[0]?.sections.length, 1);
    const md = renderD2CoreNotesMarkdown(filtered, { full: true });
    assert.ok(md.includes("装备附加说明"));
    assert.ok(md.includes("【原件补充】双腐化原件未计入面板。"));

    // Exported XML <Notes> includes only active variant's gearNotes without duplicating variant 2.
    const converted = convertD2CorePlanToPob2Xml(plan, { tables, activeVariant: 1 });
    assert.ok(converted.xml.includes("【原件补充】双腐化原件未计入面板。"));
    assert.ok(converted.xml.includes("【视频原件】格挡 29%，护甲 774。"));
    assert.ok(!converted.xml.includes("FALLBACK_SET_0_RING2"));

    // 0-variant plan with top-level rawGear surfaces gearNotes in globalSections and XML <Notes>.
    const zeroVarPlan = parseD2CorePlanDetailPayload(
      {
        data: {
          _id: "GNOTES0",
          game: "poe2",
          season: "poe2-conquerors",
          title: "Zero Variant Plan",
          char: "Witch",
          ascendancy: "Lich",
          variants: [],
          gear: {
            schemaVersion: 1,
            active: -2,
            sets: [{ slots: {}, buildGuides: { Weapon: { additional_text: "TOP_LEVEL_WEAPON" } } }],
            items: {},
          },
        },
      },
      "GNOTES0",
    );
    const xmlNotes0 = formatD2CoreNotesForPob2Xml(zeroVarPlan, null, 0, []);
    assert.ok(xmlNotes0.includes("- **Weapon 1**: TOP_LEVEL_WEAPON"));
  });

  it("maps the 4 verified granted-skill mod IDs with level resolution while still warning on genuinely unknown mods", () => {
    const tables = buildTables();
    const warnings = new Set<string>();

    // 1. Svalinn: ShieldImplicitDisplayRaiseShield1 + UniqueGrantsCastOnBlock1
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

    // 2. The Hallowed Monarch: UniqueHolyflameLink1 with level from sourceImport.grantedSkillLevels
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

    // None of the 4 verified mods emit unresolved warnings; unknown mod STILL warns.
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
    const baseTables = buildTables();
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

    // Upstream modTextById granted skill is still deduplicated when rawItem.grantedSkill emitted it.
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
});
