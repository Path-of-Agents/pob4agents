// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  runDeepAudit,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok } from "@pob4agents/core";
import {
  DiagnoseFindingSchema,
  type RedTextAffectedDimension,
  UnsupportedModsAuditSchema,
} from "@pob4agents/schema";
import { buildPatch10MigrationFindings } from "../src/audit/patch10_migration.js";
import { detectQualityBreakpoints } from "../src/audit/quality_breakpoints.js";
import { isPatch10CoreMechanicLine, isPatch10TradeOffLine } from "../src/audit/red_text_patch10.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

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
        name: "Legacy Slam Maul",
        line: "30% chance for Slam Skills to cause an Aftershock",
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

    // Withdrawn 12/08 Dance with Death Parry rework was removed in 12/11 final 1.0 PN (replaced by Withering Disintegration).
    assert.equal(isPatch10CoreMechanicLine("Dance with Death"), false);
    assert.equal(isPatch10CoreMechanicLine("Danced with Death"), false);
    assert.equal(isPatch10TradeOffLine("Dance with Death"), false);
    assert.equal(isPatch10TradeOffLine("Danced with Death"), false);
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

    // 4. Commented customMods lines (# or //) mentioning Volatility must be ignored.
    const commentedOnly = buildPatch10MigrationFindings({
      configPayload: {
        vars: {
          customMods:
            "# Gain 1 Volatility on Kill\r\n  // +5% damage per Volatility\n+10 to Strength",
        },
      },
    });
    assert.equal(commentedOnly.length, 0);
    const mixedCustomMods = buildPatch10MigrationFindings({
      configPayload: {
        vars: {
          customMods: "# Gain 1 Volatility on Kill\nGain 2 Volatility on Critical Hit",
        },
      },
    });
    assert.equal(mixedCustomMods.length, 1);
    assert.equal(mixedCustomMods[0]?.code, "patch_1_0_volatility_removed");
  });

  it("honors dynamic maxTargetTier up to 50% while keeping builtin fallback free of Gemling alt-quality crossbow bolts", () => {
    const builtinCheck = detectQualityBreakpoints([
      {
        label: "Crossbow",
        enabled: true,
        gems: [
          { nameSpec: "Shockburst Shards", quality: 16, enabled: true },
          { nameSpec: "Galvanic Shards", quality: 16, enabled: true },
        ],
      },
    ]);
    assert.equal(builtinCheck.breakpoints.length, 1);
    assert.equal(builtinCheck.breakpoints[0]?.gemName, "Galvanic Shards");
    assert.equal(builtinCheck.breakpoints[0]?.nextExactBreakpointQuality, 20);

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
});
