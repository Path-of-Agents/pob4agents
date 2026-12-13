// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  loadConfigOptionsFromEngine,
  parseConfigOptionsLuaText,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { UnsupportedModsAuditSchema } from "@pob4agents/schema";

const REALISTIC_PATCH10_CONFIG_OPTIONS_LUA = [
  "return {",
  '\t{ section = "General" },',
  "\t-- Player life and buff switches",
  '\t{ var = "conditionFullLife", type = "check", label = "Are you always on Full ^xE05030Life?", ifCond = "FullLife", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:FullLife", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionLowLife", type = "check", label = "Are you always on Low ^xE05030Life?", ifCond = "LowLife", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:LowLife", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "buffArcaneSurge", type = "check", label = "Do you have Arcane Surge?", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:ArcaneSurge", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "buffOnslaught", type = "check", label = "Do you have Onslaught?", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:Onslaught", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "buffUnholyMight", type = "check", label = "Do you have Unholy Might?", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:UnholyMight", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "multiplierTailwind", type = "count", label = "# of Tailwind Stacks:", ifFlag = "Condition:CanHaveTailwind", apply = function(val, modList)',
  '\t\tmodList:NewMod("Multiplier:Tailwind", "BASE", val, "Config")',
  "\tend },",
  '\t{ var = "multiplierRage", type = "count", label = "^xFF9922Rage:", ifFlag = "Condition:CanGainRage", apply = function(val, modList)',
  '\t\tmodList:NewMod("Multiplier:RageStack", "BASE", val, "Config")',
  "\tend },",
  '\t{ var = "multiplierWitheredStackCountSelf", type = "countAllowZero", label = "# of Withered Stacks on you:", ifFlag = "Condition:CanBeWithered", apply = function(val, modList)',
  '\t\tmodList:NewMod("Multiplier:WitheredStack", "BASE", val, "Config")',
  "\tend },",
  '\t{ var = "bannerPlanted", type = "check", label = "Is Banner Planted?", ifSkill = { "War Banner" }, apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:BannerPlanted", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionHaveTotem", type = "check", label = "Do you have a Totem summoned?", ifCond = "HaveTotem", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:HaveTotem", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "TotemsSummoned", type = "count", label = "# of Summoned Totems:", ifStat = "TotemsSummoned", apply = function(val, modList)',
  '\t\tmodList:NewMod("Multiplier:TotemsSummoned", "BASE", val, "Config")',
  "\tend },",
  '\t{ var = "conditionImpaledRecently", type = "check", label = "Impaled an enemy recently?", ifCond = "ImpaledRecently", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:ImpaledRecently", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "multiplierImpalesOnEnemy", type = "countAllowZero", label = "# of Impales on enemy:", ifFlag = "impale", apply = function(val, modList)',
  '\t\tmodList:NewMod("Multiplier:ImpaleStacks", "BASE", val, "Config")',
  "\tend },",
  '\t{ var = "multiplierHazardsTriggeredRecently", type = "count", label = "# of Hazards triggered recently:", ifMult = "HazardsTriggeredRecently", apply = function(val, modList)',
  '\t\tmodList:NewMod("Multiplier:HazardsTriggeredRecently", "BASE", val, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyFullLife", type = "check", label = "Is the enemy on Full ^xE05030Life?", ifEnemyCond = "FullLife", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:FullLife", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyLowLife", type = "check", label = "Is the enemy on Low ^xE05030Life?", ifEnemyCond = "LowLife", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:LowLife", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyArmourBroken", type = "check", label = "Is enemy Armour Broken?", ifFlag = "Condition:CanArmourBreak", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:ArmourFullyBroken", "FLAG", true, "ArmourBreak")',
  "\tend },",
  '\t{ var = "multiplierArmourBreak", type = "count", label = "# of Broken Armour:", ifOption = "conditionEnemyArmourBroken", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Multiplier:ArmourBreakStack", "BASE", val, "ArmourBreak")',
  "\tend },",
  '\t{ var = "multiplierWitheredStackCount", type = "count", label = "# of Withered Stacks:", ifFlag = "Condition:CanWither", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Multiplier:WitheredStack", "BASE", val, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyFireExposure", type = "check", label = "Is the enemy Exposed to ^xB97123Fire?", ifFlag = "Condition:CanApplyFireExposure", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("FireExposure", "BASE", 30, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyColdExposure", type = "check", label = "Is the enemy Exposed to ^x3F6DB3Cold?", ifFlag = "Condition:CanApplyColdExposure", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("ColdExposure", "BASE", 30, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyLightningExposure", type = "check", label = "Is the enemy Exposed to ^xADAA47Lightning?", ifFlag = "Condition:CanApplyLightningExposure", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("LightningExposure", "BASE", 30, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyCriticalWeakness", type = "check", label = "Is the enemy Critically Weak", ifFlag = "ApplyCriticalWeakness", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:CriticalWeakness", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "enemyCriticalWeaknessStacks", type = "count", label = "Critical weakness stacks:", ifOption = "conditionEnemyCriticalWeakness", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("SelfCritChance", "BASE", val, "Critical Weakness")',
  "\tend },",
  '\t{ var = "conditionEnemyHasOpenWeakness", type = "check", label = "Does enemy have Open Weakness?", ifCond = "EnemyHasOpenWeakness", apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("Condition:EnemyHasOpenWeakness", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyAffectedByHazardRecently", type = "check", label = "Enemy affected by Hazard recently?", ifEnemyCond = "AffectedByHazardRecently", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:AffectedByHazardRecently", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionBleedAggravated", type = "check", label = "Is the Bleed Aggravated?", ifMod = "BleedChance", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:BleedAggravated", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionOnConsecratedGround", type = "check", label = "Are you on Consecrated Ground?", ifCond = "OnConsecratedGround", apply = function(val, modList)',
  '\t\tmodList:NewMod("Condition:OnConsecratedGround", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyOnConsecratedGround", type = "check", label = "Is the enemy on Consecrated Ground?", ifEnemyCond = "OnConsecratedGround", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:OnConsecratedGround", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyInAshenMist", type = "check", label = "Is the enemy in Ashen Mist?", ifEnemyCond = "InAshenMist", apply = function(val, modList, enemyModList)',
  '\t\tenemyModList:NewMod("Condition:InAshenMist", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "reservedNightguard", type = "count", label = "Reserved Nightguard:", ifFlag = "PlayerHasNightguard", apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("ReservedNightguard", "BASE", val, "Config")',
  "\tend },",
  "}",
].join("\r\n");

function makeUniqueRedItem(name: string, line: string, slot = "Weapon 1", id = 1) {
  return {
    slot,
    itemId: id,
    itemName: name,
    rarity: "UNIQUE",
    isJewel: false,
    isFlaskOrCharm: false,
    weaponSet: null,
    inWeaponSetActive: true,
    line,
    extraFragment: line,
    parseFailure: "extra",
  };
}

describe("@pob4agents/analyzer — PoE2 1.0 ConfigOptions.lua semantic aliases, subject disambiguation & linear-time safety", () => {
  it("maps 1.0 red-text semantic aliases strictly against loaded ConfigOptions.lua switches without fabricating absent vars", () => {
    const parsed = parseConfigOptionsLuaText(REALISTIC_PATCH10_CONFIG_OPTIONS_LUA);
    assert.ok(parsed.length >= 25);

    const triaged = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        passives: [
          {
            nodeId: 55796,
            dn: "Predatory Instinct",
            ascendancyName: "Amazon",
            nodeType: "Notable",
            line: "Reveal Weaknesses against Rare and Unique enemies",
          },
          {
            nodeId: 94001,
            dn: "Pain Attunement",
            nodeType: "Keystone",
            line: "Deal 20% more Damage for 8 seconds when you are Hit by an Enemy when on Low Life",
          },
          {
            nodeId: 94002,
            dn: "Emergency Aid",
            nodeType: "Keystone",
            line: "Your Companions use your Life Flasks when reaching Low Life",
          },
          {
            nodeId: 14793,
            dn: "Embrace the Night",
            nodeType: "Keystone",
            line: "If you would lose Energy Shield or Life from taking Damage, Reserve that much Nightguard instead if able",
          },
          {
            nodeId: 94003,
            dn: "Dark Fortune",
            ascendancyName: "Assassin",
            nodeType: "Notable",
            line: "Regenerate 3 Darkness per second\nDarkness Remnants you create also grant 5 Shadowcloak",
          },
        ],
        items: [
          makeUniqueRedItem(
            "Crit Weakness Blade",
            "Hits inflict Critical Weakness up to 10 stacks",
            "Weapon 1",
            101,
          ),
          makeUniqueRedItem(
            "Withered Staff",
            "Withered you inflict also increases Chaos Hit Damage Taken",
            "Weapon 2",
            102,
          ),
          makeUniqueRedItem(
            "Self Wither Ring",
            "You are Withered while Channelling",
            "Ring 1",
            103,
          ),
          makeUniqueRedItem(
            "Sunder Mace",
            "Sundered Armour on hitting Fully Broken Armour targets",
            "Ring 2",
            104,
          ),
          makeUniqueRedItem(
            "Impale Gauntlets",
            "Extracting Impale from a Poisoned target causes an explosion",
            "Gloves",
            105,
          ),
          makeUniqueRedItem(
            "Exposure Helm",
            "Hits inflict Fire Exposure for 8 seconds",
            "Helmet",
            106,
          ),
          makeUniqueRedItem(
            "Arcane Surge Wand",
            "Gain Arcane Surge for 8 seconds after spending Mana",
            "Amulet",
            107,
          ),
          makeUniqueRedItem("Opening Blows Club", "Opening Blows Heavy Stun enemies", "Boots", 108),
          makeUniqueRedItem(
            "Absent Switch Armour",
            "Enemies Covered in Ash and Dazed take 20% increased Damage",
            "Body Armour",
            109,
          ),
        ],
      },
      { configOptions: parsed },
    );
    UnsupportedModsAuditSchema.parse(triaged);

    const allEntries = [...triaged.coreSuspects, ...triaged.impactful];
    const varsOf = (name: string): readonly string[] =>
      (allEntries.find((e) => e.sourceName.includes(name))?.nativeConfigHints ?? []).map(
        (h) => h.var,
      );

    assert.deepEqual(varsOf("Predatory Instinct"), ["conditionEnemyHasOpenWeakness"]);
    // Pain Attunement ("when you are Hit by an Enemy when on Low Life") maps to player Low Life, NOT enemy Low Life.
    assert.deepEqual(varsOf("Pain Attunement"), ["conditionLowLife"]);
    // Companion Low Life must NOT false-fire player or enemy Low Life switches.
    assert.deepEqual(varsOf("Emergency Aid"), []);
    // Chayula Embrace the Night maps to reservedNightguard on 1.0 ConfigOptions.lua; Shadow Darkness must NOT match it.
    assert.deepEqual(varsOf("Embrace the Night"), ["reservedNightguard"]);
    assert.deepEqual(varsOf("Dark Fortune"), []);

    // Legacy pre-#2764 ConfigOptions.lua fallback: maps Embrace the Night / Nightguard to reservedDarkness without colliding with Shadow Darkness.
    const legacyCatalog = parseConfigOptionsLuaText(
      [
        "return {",
        '\t{ var = "reservedDarkness", type = "count", label = "Reserved Darkness:", ifFlag = "PlayerHasDarkness", apply = function(val, modList)',
        '\t\tmodList:NewMod("ReservedDarkness", "BASE", val, "Config")',
        "\tend },",
        "}",
      ].join("\n"),
    );
    const legacyTriaged = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        passives: [
          {
            nodeId: 14793,
            dn: "Embrace the Night",
            nodeType: "Keystone",
            line: "Nightguard Reservation lasts for 5 seconds",
          },
          {
            nodeId: 94003,
            dn: "Dark Fortune",
            ascendancyName: "Assassin",
            nodeType: "Notable",
            line: "Regenerate 3 Darkness per second\n+5 to Maximum Darkness",
          },
        ],
      },
      { configOptions: legacyCatalog },
    );
    const legacyAll = [...legacyTriaged.coreSuspects, ...legacyTriaged.impactful];
    assert.deepEqual(
      (
        legacyAll.find((e) => e.sourceName.includes("Embrace the Night"))?.nativeConfigHints ?? []
      ).map((h) => h.var),
      ["reservedDarkness"],
    );
    assert.deepEqual(
      (legacyAll.find((e) => e.sourceName.includes("Dark Fortune"))?.nativeConfigHints ?? []).map(
        (h) => h.var,
      ),
      [],
    );

    assert.deepEqual(varsOf("Crit Weakness Blade"), [
      "conditionEnemyCriticalWeakness",
      "enemyCriticalWeaknessStacks",
    ]);
    assert.deepEqual(varsOf("Withered Staff"), ["multiplierWitheredStackCount"]);
    assert.deepEqual(varsOf("Self Wither Ring"), ["multiplierWitheredStackCountSelf"]);
    assert.deepEqual(varsOf("Sunder Mace"), [
      "conditionEnemyArmourBroken",
      "multiplierArmourBreak",
    ]);
    assert.deepEqual(varsOf("Impale Gauntlets"), ["multiplierImpalesOnEnemy"]);
    assert.deepEqual(varsOf("Exposure Helm"), ["conditionEnemyFireExposure"]);
    assert.deepEqual(varsOf("Arcane Surge Wand"), ["buffArcaneSurge"]);
    assert.deepEqual(varsOf("Opening Blows Club"), ["conditionEnemyFullLife"]);

    // Truth gate: neither `conditionEnemyCoveredInAsh` nor `conditionEnemyDazed` exists in this fixture -> zero hints.
    assert.deepEqual(varsOf("Absent Switch Armour"), []);
  });

  it("disambiguates player vs enemy/companion subjects and completes in linear time on 50,000-space inputs", () => {
    const parsed = parseConfigOptionsLuaText(REALISTIC_PATCH10_CONFIG_OPTIONS_LUA);

    const triaged = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        items: [
          makeUniqueRedItem("Enemy Low Life Ring", "Enemies count as Low Life", "Ring 1", 201),
          makeUniqueRedItem(
            "Companion Low Life Belt",
            "Your Companions gain 30% speed when on Low Life",
            "Belt",
            202,
          ),
          makeUniqueRedItem("Minion Full Life Helm", "Minions count as Full Life", "Helmet", 203),
          makeUniqueRedItem("Target Full Life Gloves", "Targets count as Full Life", "Gloves", 204),
          makeUniqueRedItem(
            "Player Full Life Boots",
            "Counts as Full Life when Unmodeled Buff Active",
            "Boots",
            205,
          ),
          makeUniqueRedItem(
            "Player Consecrated Amulet",
            "You are on Consecrated Ground",
            "Amulet",
            206,
          ),
          makeUniqueRedItem(
            "Enemy Consecrated Shield",
            "Enemies on Consecrated Ground take 10% increased Damage",
            "Weapon 2",
            207,
          ),
          makeUniqueRedItem("Player Mist Armour", "You are in Ashen Mist", "Body Armour", 208),
          makeUniqueRedItem(
            "Enemy Mist Mace",
            "Enemies in Ashen Mist take 15% more Damage",
            "Weapon 1",
            209,
          ),
        ],
      },
      { configOptions: parsed },
    );
    UnsupportedModsAuditSchema.parse(triaged);

    const allEntries = [...triaged.coreSuspects, ...triaged.impactful];
    const varsOf = (name: string): readonly string[] =>
      (allEntries.find((e) => e.sourceName === name)?.nativeConfigHints ?? []).map((h) => h.var);

    assert.deepEqual(varsOf("Enemy Low Life Ring"), ["conditionEnemyLowLife"]);
    assert.deepEqual(varsOf("Companion Low Life Belt"), []);
    assert.deepEqual(varsOf("Minion Full Life Helm"), []);
    assert.deepEqual(varsOf("Target Full Life Gloves"), ["conditionEnemyFullLife"]);
    assert.deepEqual(varsOf("Player Full Life Boots"), ["conditionFullLife"]);
    assert.deepEqual(varsOf("Player Consecrated Amulet"), ["conditionOnConsecratedGround"]);
    assert.deepEqual(varsOf("Enemy Consecrated Shield"), ["conditionEnemyOnConsecratedGround"]);
    // Dynamic enemy-scoped option must NOT match pure player text; matches enemy context.
    assert.deepEqual(varsOf("Player Mist Armour"), []);
    assert.deepEqual(varsOf("Enemy Mist Mace"), ["conditionEnemyInAshenMist"]);

    // Linear-time ReDoS guard: 50,000 spaces in infusion / totem / player clauses stay well under 100ms.
    const pad = " ".repeat(50_000);
    const startMs = performance.now();
    const stressAudit = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        items: [
          makeUniqueRedItem("Infusion Stress", `consume${pad}x`, "Weapon 1", 301),
          makeUniqueRedItem("Totem Stress", `summoned${pad}x`, "Weapon 2", 302),
          makeUniqueRedItem("Mist Stress", `you are${pad}in ashen mist`, "Ring 1", 303),
        ],
      },
      { configOptions: parsed },
    );
    const elapsedMs = performance.now() - startMs;
    UnsupportedModsAuditSchema.parse(stressAudit);
    assert.ok(
      elapsedMs < 100,
      `expected linear-time triage (<100ms), took ${elapsedMs.toFixed(1)}ms`,
    );
  });

  const envEngineDir = process.env.POB2_ENGINE_DIR?.trim() ?? "";
  const hasRealEngine = envEngineDir.length > 0 && isValidEngineDir(envEngineDir);

  it("validates widened semantic aliases directly against real PoB2 Modules/ConfigOptions.lua when POB2_ENGINE_DIR is set", {
    skip: !hasRealEngine,
  }, () => {
    const realCatalog = loadConfigOptionsFromEngine({ engineDir: envEngineDir });
    const realVars = new Set(realCatalog.map((o) => o.var));
    for (const expectedVar of [
      "conditionEnemyHasOpenWeakness",
      "conditionEnemyCriticalWeakness",
      "enemyCriticalWeaknessStacks",
      "multiplierWitheredStackCount",
      "conditionEnemyArmourBroken",
      "multiplierImpalesOnEnemy",
      "conditionEnemyFireExposure",
      "buffArcaneSurge",
      "conditionLowLife",
    ]) {
      assert.ok(realVars.has(expectedVar), `expected ${expectedVar} in live ConfigOptions.lua`);
    }
    const expectedNightguardVar = realVars.has("reservedNightguard")
      ? "reservedNightguard"
      : "reservedDarkness";
    assert.ok(
      realVars.has(expectedNightguardVar),
      `expected ${expectedNightguardVar} in live ConfigOptions.lua`,
    );

    const triaged = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        items: [
          makeUniqueRedItem(
            "Live Alias Probe",
            "Hits inflict Critical Weakness, Withered, and Fire Exposure",
            "Weapon 1",
            1,
          ),
        ],
      },
      { engineDir: envEngineDir },
    );
    UnsupportedModsAuditSchema.parse(triaged);
    const hints = triaged.coreSuspects[0]?.nativeConfigHints ?? [];
    assert.ok(hints.length >= 2);
    for (const h of hints) {
      assert.ok(realVars.has(h.var), `emitted var ${h.var} must exist in live ConfigOptions.lua`);
    }

    const ngTriaged = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        passives: [
          {
            nodeId: 14793,
            dn: "Embrace the Night",
            nodeType: "Keystone",
            line: "If you would lose Energy Shield or Life from taking Damage, Reserve that much Nightguard instead if able",
          },
        ],
      },
      { engineDir: envEngineDir },
    );
    UnsupportedModsAuditSchema.parse(ngTriaged);
    assert.deepEqual(
      (ngTriaged.coreSuspects[0]?.nativeConfigHints ?? []).map((h) => h.var),
      [expectedNightguardVar],
    );
  });
});
