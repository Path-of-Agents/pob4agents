// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  loadConfigOptionsFromEngine,
  parseConfigOptionsLuaText,
  runDeepAudit,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  DiagnoseFindingSchema,
  type RedTextAffectedDimension,
  UnsupportedModsAuditSchema,
} from "@pob4agents/schema";
import { buildPatch10MigrationFindings } from "../src/audit/patch10_migration.js";
import {
  detectQualityBreakpoints,
  ITEM_INTRINSIC_QUALITY_CAP_PATCH_1_0,
} from "../src/audit/quality_breakpoints.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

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

describe("@pob4agents/analyzer — PoE2 1.0 red-text mechanics, migration audits, quality cap & ConfigOptions aliases", () => {
  it("classifies 1.0 player & ailment rework mechanics into accurate dimensions and coreSuspects", () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly line: string;
      readonly expectDims: readonly RedTextAffectedDimension[];
      readonly expectUncertain?: boolean;
    }> = [
      {
        name: "Embrace the Night",
        line: "You have no Spirit; Damage taken is Reserved from Nightguard before being taken from Life or Energy Shield for 5 seconds",
        expectDims: ["ehp", "sustain", "mechanics"],
        expectUncertain: true,
      },
      {
        name: "Decay Orb",
        line: "Contagion inflicts 47 Decay per second and Soul Extraction removes Decay on the target",
        expectDims: ["dps", "mechanics"],
      },
      {
        name: "Splinter of Lorrata",
        line: "Poison you inflict is Necrotic; Gas Clouds inflict a single Necrotic Poison",
        expectDims: ["dps", "mechanics"],
      },
      {
        name: "Marohi Erqi",
        line: "Opening Blows Heavy Stun enemies above 65%/80%/90%/95% Life",
        expectDims: ["dps", "mechanics"],
      },
      {
        name: "Withering Disintegration Relic",
        line: "Withered you inflict also increases Chaos Hit Damage Taken; Withering Disintegration deals no Damage over Time",
        expectDims: ["dps", "mechanics"],
        expectUncertain: true,
      },
      {
        name: "Critical Weakness Dagger",
        line: "Hits inflict Critical Weakness granting +1% Total Critical Hit Chance up to 10 stacks for 8 seconds",
        expectDims: ["dps", "mechanics"],
      },
      {
        name: "Corrupted Blood Shield",
        line: "Inflict Corrupted Blood equal to 200% of your Maximum Life when you Block, doubling Life lost",
        expectDims: ["dps", "ehp", "mechanics"],
        expectUncertain: true,
      },
      {
        name: "Hazard Boots",
        line: "Hazards can only be triggered while they are armed and have 25% Surpassing chance to rearm",
        expectDims: ["dps", "mechanics"],
      },
      {
        name: "Impale Gloves",
        line: "Extracting Impale from a Poisoned target causes an explosion; Hits that inflict Impale cannot extract Impale",
        expectDims: ["dps", "mechanics"],
      },
      {
        name: "Exposure Focus",
        line: "Hits inflict Elemental Exposure applying -30% to Elemental Resistances",
        expectDims: ["dps", "mechanics"],
      },
    ];

    for (const c of cases) {
      const audit = triageRedTextProbe({
        activeWeaponSet: 1,
        items: [makeUniqueRedItem(c.name, c.line)],
      });
      UnsupportedModsAuditSchema.parse(audit);
      assert.equal(
        audit.coreSuspects.length,
        1,
        `expected ${c.name} to enter coreSuspects, got impactful=${JSON.stringify(audit.impactful.map((e) => e.sourceName))}`,
      );
      const entry = audit.coreSuspects[0];
      assert.ok(entry !== undefined);
      for (const dim of c.expectDims) {
        assert.ok(
          entry.affectedDimensions.includes(dim),
          `expected ${c.name} dimensions ${JSON.stringify(entry.affectedDimensions)} to include ${dim}`,
        );
      }
      if (c.expectUncertain === true) {
        assert.equal(
          entry.directionHint,
          "uncertain",
          `expected ${c.name} to be uncertain trade-off`,
        );
      }
    }
  });

  it("classifies 1.0 new keystones, ascendancy reworks, Duelist/Shadow mechanics, and global skill reworks without lifting pure QoL", () => {
    const keystoneCases: ReadonlyArray<{
      readonly dn: string;
      readonly line: string;
      readonly expectDims: readonly RedTextAffectedDimension[];
    }> = [
      {
        dn: "Trarthan Ingenuity",
        line: "You can use Grenade Skills with any Main Hand Martial Weapon and Grenade Skills require consuming 10 Mana Flask charges",
        expectDims: ["dps", "sustain", "mechanics"],
      },
      {
        dn: "Arcane Archery",
        line: "You can equip a Wand while wielding a Bow, and 50% reduced bonuses gained from Equipped Wand",
        expectDims: ["dps", "mechanics"],
      },
      {
        dn: "Indomitable Will",
        line: "Modifiers which add a percentage of maximum Energy Shield to your Stun or Ailment Threshold add a percentage of maximum Mana to your Stun or Ailment Threshold instead",
        expectDims: ["ehp", "sustain", "mechanics"],
      },
      {
        dn: "Emergency Aid",
        line: "Your Companions use your Life Flasks when reaching Low Life",
        expectDims: ["ehp", "sustain", "mechanics"],
      },
    ];

    for (const ks of keystoneCases) {
      const audit = triageRedTextProbe({
        activeWeaponSet: 1,
        passives: [
          {
            nodeId: 90001,
            dn: ks.dn,
            nodeType: "Keystone",
            allocMode: 0,
            activeWeaponSet: 1,
            line: ks.line,
          },
        ],
      });
      UnsupportedModsAuditSchema.parse(audit);
      assert.equal(audit.coreSuspects.length, 1);
      for (const dim of ks.expectDims) {
        assert.ok(
          audit.coreSuspects[0]?.affectedDimensions.includes(dim),
          `expected keystone ${ks.dn} to include ${dim}, got ${JSON.stringify(audit.coreSuspects[0]?.affectedDimensions)}`,
        );
      }
    }

    const ascendancyAndSkillLines: ReadonlyArray<{
      readonly sourceName: string;
      readonly ascendancyName?: string;
      readonly line: string;
      readonly expectDims: readonly RedTextAffectedDimension[];
    }> = [
      {
        sourceName: "Obsessive Rituals",
        ascendancyName: "Witch Hunter",
        line: "Sorcery Ward Barrier can take Elemental Damage equal to 30% of your Armour and Evasion Rating, up to a maximum of 5,000",
        expectDims: ["ehp", "mechanics"],
      },
      {
        sourceName: "Pyromantic Pact",
        ascendancyName: "Infernalist",
        line: "Non-Channelling Spells cost additional Mana based on maximum Mana and deal extra Fire damage based on current Mana, doubled while you have High Mana",
        expectDims: ["dps", "sustain", "mechanics"],
      },
      {
        sourceName: "Infernal Covenant",
        ascendancyName: "Infernalist",
        line: "Covenant of Beidat drains your Mana and sacrifices Undead Minions; Covenant of Ghorr spawns Withering Bloatflies; Covenant of K'Tash drains Energy Shield",
        expectDims: ["dps", "ehp", "sustain", "mechanics"],
      },
      {
        sourceName: "Sanguine Tides",
        ascendancyName: "Blood Mage",
        line: "Blood Reservoir stores leeched life while Dominion of Blood and Exsanguinate inflict Corrupted Blood",
        expectDims: ["dps", "ehp", "sustain", "mechanics"],
      },
      {
        sourceName: "Order of the Keepers",
        ascendancyName: "Acolyte of Chayula",
        line: "Grants a Keeper of the Flame Companion; Unravelling causes your Chaos Damage to also contribute to Freeze Buildup",
        expectDims: ["dps", "mechanics"],
      },
      {
        sourceName: "Arena Mastery",
        ascendancyName: "The Knight",
        line: "Hits with Arcane Parry grant 35% Surpassing chance for Slam Skills to cause an additional Aftershock",
        expectDims: ["dps", "ehp", "mechanics"],
      },
      {
        sourceName: "Veil of Prospero",
        ascendancyName: "The Assassin",
        line: "Shadow Illusion creates a Shade on Dodge Roll and Snipe does not break Stealth until released",
        expectDims: ["dps", "ehp", "mechanics"],
      },
      {
        sourceName: "Crossbow Barrage Frame",
        line: "Crossbow Ammo Skills reload in the background and Grenades consume 1 cooldown per grenade fired as a barrage of grenades",
        expectDims: ["dps", "mechanics"],
      },
      {
        sourceName: "Tactician Standard",
        line: "Banner Skills have no shared global limit, require 100 Glory, and store up to double their maximum Glory",
        expectDims: ["dps", "mechanics"],
      },
      {
        sourceName: "Ancestral Totem Relic",
        line: "Skills used by Totems spend player costs and use your cooldowns; Ancestrally Boosted strikes create 2 Ancestors",
        expectDims: ["dps", "sustain", "mechanics"],
      },
      {
        sourceName: "Non-Hit Trap & Mace Timing",
        line: "Hollow Form and throwing a Trap are attacks that do not hit; Mace Skills use Added Attack Time",
        expectDims: ["dps", "mechanics"],
      },
    ];

    for (const item of ascendancyAndSkillLines) {
      const audit =
        item.ascendancyName !== undefined
          ? triageRedTextProbe({
              activeWeaponSet: 1,
              passives: [
                {
                  nodeId: 91001,
                  dn: item.sourceName,
                  ascendancyName: item.ascendancyName,
                  nodeType: "Notable",
                  allocMode: 0,
                  activeWeaponSet: 1,
                  line: item.line,
                },
              ],
            })
          : triageRedTextProbe({
              activeWeaponSet: 1,
              items: [makeUniqueRedItem(item.sourceName, item.line)],
            });
      UnsupportedModsAuditSchema.parse(audit);
      assert.equal(audit.coreSuspects.length, 1, `expected ${item.sourceName} in coreSuspects`);
      for (const dim of item.expectDims) {
        assert.ok(
          audit.coreSuspects[0]?.affectedDimensions.includes(dim),
          `expected ${item.sourceName} dimensions to include ${dim}, got ${JSON.stringify(audit.coreSuspects[0]?.affectedDimensions)}`,
        );
      }
    }
  });

  it("keeps pure QoL ascendancy lines demoted and filters Charm 1..6 noise while keeping 1.0 Spirit buffs", () => {
    const qolAndCharmAudit = triageRedTextProbe({
      activeWeaponSet: 1,
      passives: [
        {
          nodeId: 92001,
          dn: "Remnant Pickup QoL",
          ascendancyName: "The Infiltrator",
          nodeType: "Notable",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Remnants can be collected from 60% further away",
        },
        {
          nodeId: 92002,
          dn: "Dual Flask QoL",
          ascendancyName: "The Master at Arms",
          nodeType: "Notable",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Life Flasks also recover Mana",
        },
      ],
      items: [
        {
          slot: "Charm 5",
          itemId: 50,
          itemName: "Thawing Charm",
          rarity: "MAGIC",
          isJewel: false,
          isFlaskOrCharm: true,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "Used when you become Frozen",
          parseFailure: "extra",
        },
        {
          slot: "Charm 6",
          itemId: 51,
          itemName: "Stag Spirit Charm",
          rarity: "MAGIC",
          isJewel: false,
          isFlaskOrCharm: true,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "Grants Spirit of the Stag for 5 seconds on use",
          parseFailure: "extra",
        },
      ],
    });
    UnsupportedModsAuditSchema.parse(qolAndCharmAudit);
    assert.equal(qolAndCharmAudit.coreSuspects.length, 0);
    assert.equal(qolAndCharmAudit.filteredByRule.qol, 1);
    assert.equal(qolAndCharmAudit.impactful.length, 3);
    assert.ok(qolAndCharmAudit.impactful.some((e) => e.slot === "Charm 6"));
    assert.equal(
      qolAndCharmAudit.impactful.some((e) => e.slot === "Charm 5"),
      false,
    );
  });

  it("emits non-destructive 1.0 migration findings for Volatility, purged/converted/reworked supports, and stays silent on clean 0.5.5 builds", async () => {
    // 1. Clean build with similarly named active skills (Poisonburst Arrow, Bleeding Concoction, Armour Breaker) emits ZERO migration findings.
    const cleanFindings = buildPatch10MigrationFindings({
      skillGroups: [
        {
          label: "Main",
          enabled: true,
          gems: [
            { enabled: true, nameSpec: "Poisonburst Arrow" },
            { enabled: true, nameSpec: "Bleeding Concoction" },
            { enabled: true, nameSpec: "Armour Breaker" },
            { enabled: true, nameSpec: "Elemental Penetration" },
          ],
        },
      ],
      equippedItems: [
        {
          slotName: "Weapon 1",
          itemName: "Clean Bow",
          rawText: "Adds 20 to 40 Physical Damage",
        },
      ],
      configPayload: { vars: { enemyIsBoss: "Pinnacle" } },
    });
    assert.equal(cleanFindings.length, 0);

    // 2. Build containing Volatility (gem, item, config, customMods, red-text) + removed/converted/reworked supports.
    const triagedWithVol = triageRedTextProbe({
      activeWeaponSet: 1,
      passives: [
        {
          nodeId: 93001,
          dn: "Growing Peril",
          nodeType: "Notable",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "1% increased Chaos Damage over Time per Volatility",
        },
      ],
    });
    const migrationFindings = buildPatch10MigrationFindings({
      skillGroups: [
        {
          label: "Chaos Loop",
          enabled: true,
          gems: [
            { enabled: true, nameSpec: "Volatility Support" },
            { enabled: true, nameSpec: "Catharsis" },
            { enabled: true, nameSpec: "Cold Penetration" },
            { enabled: true, nameSpec: "Poison II" },
            { enabled: true, nameSpec: "Bleed III" },
            { enabled: true, nameSpec: "Armour Break II" },
            { enabled: true, nameSpec: "Pinpoint Critical" },
            { enabled: true, nameSpec: "Brutality II" },
            { enabled: true, nameSpec: "Refutation" },
          ],
        },
      ],
      equippedItems: [
        {
          slotName: "Amulet",
          itemName: "Legacy Volatile Amulet",
          rawText: "Rarity: UNIQUE\nGain 1 Volatility on Critical Hit\r\n+30 to Maximum Life",
        },
      ],
      configPayload: {
        vars: {
          volatilityStacks: 10,
          customMods: "Gain 2 Volatility on Kill",
        },
      },
      unsupportedMods: triagedWithVol,
    });

    for (const f of migrationFindings) {
      DiagnoseFindingSchema.parse(f);
      assert.equal(f.category, "patch_1_0_migration");
      assert.ok(!/[\r\n\u2028\u2029]/.test(f.message));
    }

    assert.equal(
      migrationFindings.filter((f) => f.code === "patch_1_0_volatility_removed").length,
      6,
      "expected Volatility gem, Catharsis gem, item mod, config var, customMods, and passive red-text",
    );
    const coldPen = migrationFindings.find((f) => f.details?.gemName === "Cold Penetration");
    assert.equal(coldPen?.code, "patch_1_0_support_converted");
    assert.equal(coldPen?.details?.replacement, "Elemental Penetration");
    const armourBreak = migrationFindings.find((f) => f.details?.gemName === "Armour Break II");
    assert.equal(armourBreak?.code, "patch_1_0_support_converted");
    assert.equal(armourBreak?.details?.replacement, "Break Endurance");
    const brutality = migrationFindings.find((f) => f.details?.gemName === "Brutality II");
    assert.equal(brutality?.code, "patch_1_0_support_reworked");
    assert.ok(migrationFindings.some((f) => f.details?.gemName === "Poison II"));
    assert.ok(migrationFindings.some((f) => f.details?.gemName === "Bleed III"));
    assert.ok(migrationFindings.some((f) => f.details?.gemName === "Pinpoint Critical"));
    assert.ok(migrationFindings.some((f) => f.details?.gemName === "Refutation"));

    // 3. End-to-end wiring inside runDeepAudit surfaces migration findings cleanly.
    const base = createStatefulMockBridge().transport;
    const transport: BridgeTransport = {
      start: () => base.start(),
      async request(req) {
        if (req.method === "list_skills") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 1,
            result: {
              mainSocketGroup: 1,
              groups: [
                {
                  label: "Legacy Group",
                  enabled: true,
                  gems: [
                    { nameSpec: "Spark", enabled: true, level: 20, quality: 20 },
                    { nameSpec: "Lightning Penetration", enabled: true, level: 20, quality: 0 },
                    { nameSpec: "Volatility", enabled: true, level: 20, quality: 0 },
                  ],
                },
              ],
            },
          });
        }
        return base.request(req);
      },
      health: () => base.health(),
      close: () => base.close(),
    };
    const worker = createTransportWorkerAdapter(transport, { pobVersion: "0.23.1" });
    const audit = await runDeepAudit(worker);
    const mig = audit.findings.filter((f) => f.category === "patch_1_0_migration");
    assert.equal(mig.length, 2);
    assert.ok(mig.some((f) => f.code === "patch_1_0_volatility_removed"));
    assert.ok(mig.some((f) => f.code === "patch_1_0_support_converted"));
  });

  it("aligns quality_breakpoints with 1.0 50% item quality cap, Shockburst Shards rename, and dynamic maxTargetTier bound", () => {
    assert.equal(ITEM_INTRINSIC_QUALITY_CAP_PATCH_1_0, 50);

    const renamed = detectQualityBreakpoints([
      {
        label: "Crossbow",
        enabled: true,
        gems: [
          { nameSpec: "Shockburst Shards", quality: 16, enabled: true },
          { nameSpec: "Galvanic Shards", quality: 16, enabled: true },
        ],
      },
    ]);
    assert.equal(renamed.breakpoints.length, 2);
    assert.equal(renamed.breakpoints[0]?.nextExactBreakpointQuality, 20);
    assert.equal(renamed.breakpoints[1]?.nextExactBreakpointQuality, 20);

    // Default tiers cap nextExactBreakpointQuality at 30; custom tiers up to 50 honor maxTargetTier.
    const defaultCap = detectQualityBreakpoints([
      {
        label: "HighQ",
        enabled: true,
        gems: [
          {
            nameSpec: "Custom Gem",
            quality: 30,
            enabled: true,
            qualityStats: [{ stat: "extra_step", perQuality: 0.025 }],
          },
        ],
      },
    ]);
    assert.equal(defaultCap.breakpoints.length, 0);

    const expandedCap = detectQualityBreakpoints(
      [
        {
          label: "HighQ",
          enabled: true,
          gems: [
            {
              nameSpec: "Custom Gem",
              quality: 30,
              enabled: true,
              qualityStats: [{ stat: "extra_step", perQuality: 0.025 }],
            },
          ],
        },
      ],
      { targetTiers: [20, 23, 30, 40, 50] },
    );
    assert.equal(expandedCap.breakpoints.length, 1);
    assert.equal(expandedCap.breakpoints[0]?.nextExactBreakpointQuality, 40);
  });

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
    // Pain Attunement ("when you are Hit by an Enemy when on Low Life") maps to player Low Life, NOT enemy Low Life!
    assert.deepEqual(varsOf("Pain Attunement"), ["conditionLowLife"]);
    // Companion Low Life must NOT false-fire player or enemy Low Life switches!
    assert.deepEqual(varsOf("Emergency Aid"), []);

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

    // Truth gate: neither `conditionEnemyCoveredInAsh` nor `conditionEnemyDazed` exists in this fixture -> zero hints!
    assert.deepEqual(varsOf("Absent Switch Armour"), []);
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
  });
});
