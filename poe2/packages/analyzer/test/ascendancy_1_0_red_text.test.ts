// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  createTransportWorkerAdapter,
  diagnoseBuild,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import { EMPTY_COOKBOOK_RUNTIME_BUNDLE } from "@pob4agents/game-data";
import {
  BridgeClient,
  isValidEngineDir,
  locatePoe2Assets,
  readTreeLuaNodes,
} from "@pob4agents/lua-bridge";
import {
  DiagnoseOutputSchema,
  type RedTextAffectedDimension,
  UnsupportedModsAuditSchema,
} from "@pob4agents/schema";
import {
  classifyPatch10ExtraDimensions,
  isPatch10CoreMechanicLine,
  isPatch10TradeOffLine,
} from "../src/audit/red_text_patch10.js";

function resolveLiveEngineDir(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const candidates = [
    process.env.POB2_ENGINE_DIR,
    process.env.POB2_ROOT,
    localAppData ? path.join(localAppData, "pob4agents2", "engine") : undefined,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function makeAscendancyPassive(params: {
  readonly nodeId: number;
  readonly dn: string;
  readonly ascendancyName: string;
  readonly nodeType?: string;
  readonly line: string;
}) {
  return {
    nodeId: params.nodeId,
    dn: params.dn,
    ascendancyName: params.ascendancyName,
    nodeType: params.nodeType ?? "Notable",
    allocMode: 0,
    activeWeaponSet: 1,
    line: params.line,
  };
}

function build10AscendancyXml(params: {
  readonly className: "Duelist" | "Shadow";
  readonly ascendClassName: "Master at Arms" | "Knight" | "Assassin" | "Infiltrator";
  readonly classId: 3 | 4;
  readonly ascendClassId: 1 | 2;
  readonly nodes: readonly number[];
}): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `  <Build level="90" targetVersion="0_1" className="${params.className}" ascendClassName="${params.ascendClassName}" mainSocketGroup="1"/>`,
    `  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="${params.classId}" ascendClassId="${params.ascendClassId}" nodes="${params.nodes.join(",")}"/></Tree>`,
    '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
    '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
    '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
    "</PathOfBuilding2>",
  ].join("\n");
}

const ASCENDANCY_1_0_MATRIX: ReadonlyArray<{
  readonly asc: string;
  readonly dn: string;
  readonly nodeType?: string;
  readonly line: string;
  readonly expectDims: readonly RedTextAffectedDimension[];
  readonly expectCore: boolean;
  readonly expectUncertain?: boolean;
}> = [
  // Master at Arms
  {
    asc: "Master at Arms",
    dn: "Molten Offering",
    line: "Gain added Fire Attack damage equal to 30% of thrown weapon's Fire damage",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Mountain's Favour",
    line: "Gain added Cold Attack damage equal to 30% of thrown weapon's Cold damage",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Tsoatha's Blessing",
    line: "Gain added Lightning Attack damage equal to 30% of thrown weapon's Lightning damage",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Manifold Master",
    line: "Gain an additional Weapon Set",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Manifold Master",
    line: "Select 1 free Weapon Mastery for each Weapon Set",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Heat Mirage",
    line: "Consuming Redblade-Forged causes a Forged Mirage to Echo the Strike",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Forged in Pain",
    line: "Molten Eruptions grant Redblade-Forged on Hit",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Avalanche",
    line: "Tempests destroyed by Projectiles Trigger Icy Slam under enemies within their radius",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Myriad Flurry",
    line: "Create 3 Tempests with 40% less Durability",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
    expectUncertain: true,
  },
  {
    asc: "Master at Arms",
    dn: "One with Winter",
    line: "Freeze you inflict can be Consumed +1 times before being removed",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Deadly Current",
    line: "Brinerot Arc Chains an additional time",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Maraketh Artefacts",
    nodeType: "Normal",
    line: "Cold Damage from Hits also Contributes to Flammability and Ignite Magnitudes",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Maraketh Artefacts",
    nodeType: "Normal",
    line: "Hits from your Sand Disks inflict 1 Wind Blade",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Karui Artefacts",
    nodeType: "Normal",
    line: "Attacks gain added Physical damage equal to 15% of their Life Cost",
    expectDims: ["dps", "sustain", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Karui Artefacts",
    nodeType: "Normal",
    line: "Using a Mana Flask grants Guard equal to 100% of Flask's recovery amount for 4 seconds",
    expectDims: ["ehp", "sustain", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Vaal Artefacts",
    nodeType: "Normal",
    line: "10% chance to Aggravate Bleeding on targets you Hit with Attacks",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Defensive Styles",
    line: "Prevent 0.5% of Life Loss from Hits per Rage, up to a maximum of 50%, then lose that much Life over 4 seconds",
    expectDims: ["ehp", "sustain", "mechanics"],
    expectCore: true,
    expectUncertain: true,
  },
  {
    asc: "Master at Arms",
    dn: "Weapon Mastery: Malice",
    line: "Ambushing Hits inflict Corrupted Blood equal to 30% of Damage",
    expectDims: ["dps", "ehp", "mechanics"],
    expectCore: true,
    expectUncertain: true,
  },
  {
    asc: "Master at Arms",
    dn: "Weapon Mastery: Conviction",
    line: "Final Strikes can be performed twice in succession",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Weapon Mastery: Consideration",
    line: "Fissures Branch an additional time",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Weapon Mastery: Bombardment",
    line: "Repeatable Attacks have 20% chance to Repeat an additional time",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Weapon Mastery: Determination",
    line: "Your Strikes are Vampirically Boosted once every 6 seconds",
    expectDims: ["dps", "sustain", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Master at Arms",
    dn: "Weapon Mastery: Ruin",
    line: "Strikes deal Splash Damage",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  // Knight
  {
    asc: "Knight",
    dn: "Honourbound",
    line: "Gain 4 Valour every 2 seconds while a Rare or Unique monster is in your Presence",
    expectDims: ["dps", "ehp", "sustain", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Knight",
    dn: "Honourbound",
    line: "Grants Skill: Honourbound Blade",
    expectDims: ["dps", "ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Knight",
    dn: "Oathsworn",
    line: "When you become Honourbound, gain a random non-damaging Shrine buff for 20 seconds",
    expectDims: ["dps", "ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Knight",
    dn: "Righteous Bastion",
    line: "Gain Guard for 4 seconds equal to 25% of Damage Blocked",
    expectDims: ["ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Knight",
    dn: "Glorious Entrance",
    line: "Grants Skill: Liberator's Chariot",
    expectDims: ["dps", "ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Knight",
    dn: "Bannerlord",
    line: "Grants Skill: Maraketh Standard",
    expectDims: ["dps", "ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Knight",
    dn: "Esteemed Mentor",
    line: "Grants Skill: Summon Squire",
    expectDims: ["dps", "ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Knight",
    dn: "Lead the Crusade",
    line: "Skills which require Glory generate 3 Glory every 2 seconds",
    expectDims: ["dps", "sustain"],
    expectCore: true,
  },
  // Assassin
  {
    asc: "Assassin",
    dn: "Prospero's Blade",
    line: "Unlocks: Soul Contracts; Unique Bosses drop Prospero's Coins when slain",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Assassin",
    dn: "Reaper's Touch",
    line: "Gain 1 Reaper's Touch per Power of slain Rare or Unique Enemies",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Assassin",
    dn: "Soul Collector",
    line: "Gain 1 Killstreak per Power of slain enemies",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Assassin",
    dn: "Lethal Venom",
    line: "Cannot inflict non-Necrotic Poison on targets already inflicted with non-Necrotic Poison",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
    expectUncertain: true,
  },
  {
    asc: "Assassin",
    dn: "Lethal Venom",
    line: "Non-Necrotic Poison you inflict has 50% chance to be re-inflicted as Necrotic Poison after expiring, with an unscalable duration of 16 seconds",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
    expectUncertain: true,
  },
  {
    asc: "Assassin",
    dn: "Dark Fortune",
    line: "Regenerate 3 Darkness per second",
    expectDims: ["ehp", "sustain", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Assassin",
    dn: "Dark Fortune",
    line: "Darkness Remnants you create also grant 5 Shadowcloak",
    expectDims: ["dps", "ehp", "sustain", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Assassin",
    dn: "First Blood",
    line: "Grants Skill: Bloodstalker",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Assassin",
    dn: "Into the Shadows",
    line: "Grants Skill: Into The Shadows",
    expectDims: ["ehp", "mechanics"],
    expectCore: true,
  },
  // Infiltrator
  {
    asc: "Infiltrator",
    dn: "Perfect Crime",
    line: "20% of Damage from Hits is taken from your nearest Shade's Life before you",
    expectDims: ["ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Perfect Crime",
    line: "Grants Skill: Scapegoat",
    expectDims: ["ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Target: Cadigan's Forge",
    line: "• +1 to maximum Runic Ward per 5 Armour and Evasion on Equipped Body Armour",
    expectDims: ["ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Target: Cadigan's Forge",
    line: "• Chosen Skill has 100% increased Runic Ward Cost Efficiency and no Reservation",
    expectDims: ["ehp", "sustain", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Stolen Sight",
    line: "You have Stolen Sight while a Blinded enemy is in your Presence",
    expectDims: ["dps", "ehp", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Target: Maligaro's Workshop",
    line: "• Impales inflicted are Spectral",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Target: Maligaro's Workshop",
    line: "• Chaos area damage dealt when Extracting Impales inflicts Neurotoxin",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Target: The Lord's Labyrinth",
    line: "• Trigger Dart Traps when one of your Hazards detonate",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "The Grand Heist",
    line: "Grants Item: Maligaro's Perfection",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Leave No Trace",
    line: "Non-Persistent Area Fire Skills are Detonators",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Leave No Trace",
    line: "Skills detonated by Detonators deal 20% more Damage",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
  {
    asc: "Infiltrator",
    dn: "Expert Planning",
    line: "Non-Instant Skills with Cooldowns have +1 Cooldown Use",
    expectDims: ["dps", "mechanics"],
    expectCore: true,
  },
];

describe("@pob4agents/analyzer — PoE2 1.0 Duelist & Shadow ascendancy red-text triage", () => {
  it("triages Master at Arms, Knight, Assassin, and Infiltrator real 1.0 notable lines into accurate tiers, dimensions, and trade-offs", () => {
    for (const c of ASCENDANCY_1_0_MATRIX) {
      const audit = triageRedTextProbe({
        activeWeaponSet: 1,
        passives: [
          makeAscendancyPassive({
            nodeId: 80001,
            dn: c.dn,
            ascendancyName: c.asc,
            ...(c.nodeType !== undefined ? { nodeType: c.nodeType } : {}),
            line: c.line,
          }),
        ],
      });
      UnsupportedModsAuditSchema.parse(audit);
      const entry = c.expectCore ? audit.coreSuspects[0] : audit.impactful[0];
      assert.ok(
        entry !== undefined,
        `expected ${c.asc}: ${c.dn} (${c.line}) to enter ${c.expectCore ? "coreSuspects" : "impactful"}`,
      );
      for (const dim of c.expectDims) {
        assert.ok(
          entry.affectedDimensions.includes(dim),
          `expected ${c.asc}: ${c.dn} dims ${JSON.stringify(entry.affectedDimensions)} to include ${dim}`,
        );
      }
      if (c.expectUncertain === true) {
        assert.equal(
          entry.directionHint,
          "uncertain",
          `expected trade-off ${c.dn} to be uncertain`,
        );
      }
    }
  });

  it("classifies bilingual Chinese/English untranslated 1.0 ascendancy lines cleanly", () => {
    const zhCases: ReadonlyArray<{
      readonly line: string;
      readonly expectDims: readonly RedTextAffectedDimension[];
    }> = [
      {
        line: "获得等同于投掷武器 30% 火焰伤害的附加火焰攻击伤害",
        expectDims: ["dps"],
      },
      {
        line: "格挡伤害时获得等同于 25% 格挡伤害的护卫，持续 4 秒；每次荣耀值消耗提升战帮触发",
        expectDims: ["dps", "ehp", "sustain"],
      },
      {
        line: "胸甲护甲与闪避提供最大符文结界，黑暗残骸同时赋予 5 层暗影披风",
        expectDims: ["ehp", "sustain"],
      },
      {
        line: "提取幽灵穿刺施加神经毒素；击杀获得连杀；非持续范围火焰技能视为爆破器",
        expectDims: ["dps"],
      },
    ];

    for (const z of zhCases) {
      const audit = triageRedTextProbe({
        activeWeaponSet: 1,
        items: [
          {
            slot: "Body Armour",
            itemId: 99,
            itemName: "Unlocalized 1.0 Plate",
            rarity: "UNIQUE",
            isJewel: false,
            isFlaskOrCharm: false,
            weaponSet: null,
            inWeaponSetActive: true,
            line: z.line,
            parseFailure: "extra",
          },
        ],
      });
      UnsupportedModsAuditSchema.parse(audit);
      assert.equal(audit.coreSuspects.length, 1);
      const entry = audit.coreSuspects[0];
      assert.ok(entry !== undefined);
      for (const dim of z.expectDims) {
        assert.ok(
          entry.affectedDimensions.includes(dim),
          `expected CJK line "${z.line}" dims ${JSON.stringify(entry.affectedDimensions)} to include ${dim}`,
        );
      }
    }
  });

  it("prevents false positives on ordinary 0.5.5 texts and small ascendancy nodes", () => {
    const nonCoreUniqueLines = [
      "12% increased Guard duration",
      "Final hit in combo has 10% increased Area of Effect",
      "Standard quality bonus applies",
      "10% increased Chain range",
      "15% increased Cooldown Recovery Rate",
      "10% increased Tempest area of effect",
      "5% increased Darkness radius",
    ];

    for (const line of nonCoreUniqueLines) {
      assert.equal(
        isPatch10CoreMechanicLine(line),
        false,
        `ordinary 0.5.5 line must not trigger Patch 1.0 core mechanic rule: "${line}"`,
      );
      const audit = triageRedTextProbe({
        activeWeaponSet: 1,
        items: [
          {
            slot: "Ring 1",
            itemId: 77,
            itemName: "Ordinary 0.5.5 Unique",
            rarity: "UNIQUE",
            isJewel: false,
            isFlaskOrCharm: false,
            weaponSet: null,
            inWeaponSetActive: true,
            line,
            parseFailure: "extra",
          },
        ],
      });
      assert.equal(
        audit.coreSuspects.length,
        0,
        `ordinary 0.5.5 line "${line}" must stay out of coreSuspects`,
      );
      assert.equal(audit.impactful.length, 1);
    }

    // Small 1.0 ascendancy passives (nodeType="Normal") must remain impactful, not core_suspect.
    const smallAscNodes = [
      { asc: "Infiltrator", dn: "Runic Ward", line: "5% increased maximum Runic Ward" },
      { asc: "Infiltrator", dn: "Impale Effect", line: "15% increased Impale Magnitude" },
      { asc: "Infiltrator", dn: "Shade Life", line: "Shades have 20% increased maximum Life" },
      {
        asc: "Knight",
        dn: "Glory Generation",
        line: "Skills which require Glory generate 1 Glory every 2 seconds",
      },
      { asc: "Assassin", dn: "Ambush Damage", line: "20% increased Damage with Ambushing Skills" },
      {
        asc: "Assassin",
        dn: "Darkness Effect",
        line: "Skills that consume Darkness count as consuming 8% increased amount of Darkness",
      },
    ];
    for (const s of smallAscNodes) {
      const audit = triageRedTextProbe({
        activeWeaponSet: 1,
        passives: [
          makeAscendancyPassive({
            nodeId: 80500,
            dn: s.dn,
            ascendancyName: s.asc,
            nodeType: "Normal",
            line: s.line,
          }),
        ],
      });
      assert.equal(
        audit.coreSuspects.length,
        0,
        `small ascendancy node ${s.asc}: ${s.dn} must stay impactful, not core_suspect`,
      );
      assert.equal(audit.impactful.length, 1);
    }
  });

  it("evaluates 200,000-character adversarial input in linear time (< 50ms) without ReDoS", () => {
    const adversarial = [
      "hazards ".repeat(6000),
      "inflicts ".repeat(6000),
      "slam skills ".repeat(4000),
      "gain added fire attack damage equal to 30% of ".repeat(1200),
      "non-necrotic poison ".repeat(2000),
    ].join(" ");
    assert.ok(adversarial.length >= 200_000, `expected >= 200k chars, got ${adversarial.length}`);

    // Warm up JIT once on tiny input
    isPatch10CoreMechanicLine("warm");
    isPatch10TradeOffLine("warm");
    classifyPatch10ExtraDimensions("warm");

    const samples: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const t0 = performance.now();
      const core = isPatch10CoreMechanicLine(adversarial);
      const tradeOff = isPatch10TradeOffLine(adversarial);
      const dims = classifyPatch10ExtraDimensions(adversarial);
      samples.push(performance.now() - t0);
      assert.equal(typeof core, "boolean");
      assert.equal(typeof tradeOff, "boolean");
      assert.ok(Array.isArray(dims));
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)] ?? Number.POSITIVE_INFINITY;
    assert.ok(
      medianMs < 50,
      `Patch 1.0 regex evaluation median on ${adversarial.length} adversarial chars took ${medianMs.toFixed(2)}ms (samples=${samples.map((s) => s.toFixed(1)).join(",")}, budget < 50ms)`,
    );
  });

  it("audits all tree_1_0.lua.gz Normal ascendancy lines for zero 0.5.5 false promotions and folded full-text notables", () => {
    const assets = locatePoe2Assets();
    const treePath = path.join(assets.dataDir, "tree_1_0.lua.gz");
    const luaText = zlib.gunzipSync(fs.readFileSync(treePath)).toString("utf8");
    const nodes = readTreeLuaNodes(luaText);

    // Exact whitelist of 1.0 multi-choice Normal ascendancy nodes allowed to promote to coreSuspects
    // (19007/19993/20051 Warband nodes were retired into Lessons in War #635 options in v0.27.0).
    const allowedNormalCoreIds = new Set<number>([37, 1718, 49874]);
    let promotedCount = 0;
    let sawChayula25885 = false;

    for (const node of nodes) {
      if (
        node.ascendancyName.length === 0 ||
        node.isNotable ||
        node.isKeystone ||
        node.isAscendancyStart
      ) {
        continue;
      }
      for (const rawStat of node.stats) {
        const line = rawStat.replaceAll("\\n", "\n").trim();
        if (line.length === 0) {
          continue;
        }
        const audit = triageRedTextProbe({
          activeWeaponSet: 1,
          passives: [
            makeAscendancyPassive({
              nodeId: node.id,
              dn: node.name,
              ascendancyName: node.ascendancyName,
              nodeType: "Normal",
              line,
            }),
          ],
        });
        if (node.id === 25885) {
          sawChayula25885 = true;
          assert.equal(
            audit.coreSuspects.length,
            0,
            `0.5.5 Acolyte of Chayula node 25885 must not promote to coreSuspects: "${line}"`,
          );
        }
        if (audit.coreSuspects.length > 0) {
          assert.equal(
            allowedNormalCoreIds.has(node.id),
            true,
            `Unexpected Normal ascendancy promotion [${node.id}] ${node.ascendancyName}: ${node.name} ("${line}")`,
          );
          promotedCount += 1;
        }
      }
    }
    assert.equal(sawChayula25885, true, "Expected node 25885 (Acolyte of Chayula) in tree_1_0");
    assert.equal(promotedCount, 5, "Expected exact 5 intended 1.0 Normal ascendancy promotions");

    // Verify synced v0.27.0 tree invariants: 37084 <-> 58815 exploit edge cleared,
    // 3 obsolete Warband nodes removed, 19 isQuestReward + 7 isOnlyWeaponSet nodes preserved.
    const nodeById = new Map(nodes.map((n) => [n.id, n] as const));
    assert.equal(nodeById.get(37084)?.connections.includes(58815), false);
    assert.equal(nodeById.get(58815)?.connections.includes(37084), false);
    for (const removedWarbandId of [19007, 19993, 20051]) {
      assert.equal(nodeById.has(removedWarbandId), false);
    }
    assert.equal(nodes.filter((n) => n.isQuestReward).length, 19);
    assert.equal(nodes.filter((n) => n.isOnlyWeaponSet).length, 7);
    assert.equal(nodes.filter((n) => n.isHideConnection).length, 7);

    // Verify real multi-line stats straight from tree_1_0.lua.gz for the 4 excerpted notables
    const foldedCases: ReadonlyArray<{
      readonly id: number;
      readonly expectDims: readonly RedTextAffectedDimension[];
      readonly expectUncertain?: boolean;
    }> = [
      { id: 40578, expectDims: ["dps", "mechanics"], expectUncertain: true }, // Myriad Flurry
      { id: 1053, expectDims: ["dps", "mechanics"] }, // Prospero's Blade
      { id: 38263, expectDims: ["dps", "mechanics"] }, // Target: The Lord's Labyrinth
      { id: 50042, expectDims: ["dps", "mechanics"] }, // Manifold Master
    ];
    for (const fc of foldedCases) {
      const node = nodeById.get(fc.id);
      assert.ok(node !== undefined, `Expected node ${fc.id} in tree_1_0.lua.gz`);
      const foldedLine = node.stats.join("\n").replaceAll("\\n", "\n");
      assert.ok(foldedLine.includes("\n"), `Expected multiline stats on node ${fc.id}`);
      const audit = triageRedTextProbe({
        activeWeaponSet: 1,
        passives: [
          makeAscendancyPassive({
            nodeId: node.id,
            dn: node.name,
            ascendancyName: node.ascendancyName,
            nodeType: "Notable",
            line: foldedLine,
          }),
        ],
      });
      const entry = audit.coreSuspects[0];
      assert.ok(
        entry !== undefined,
        `Expected folded node ${fc.id} (${node.name}) in coreSuspects`,
      );
      for (const dim of fc.expectDims) {
        assert.ok(entry.affectedDimensions.includes(dim), `node ${fc.id} missing dim ${dim}`);
      }
      if (fc.expectUncertain === true) {
        assert.equal(entry.directionHint, "uncertain", `node ${fc.id} expected uncertain`);
      }
    }
  });

  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("diagnoses real 1.0 Master at Arms, Knight, Assassin, and Infiltrator builds on live PoB2 engine", {
    skip: !hasRealEngine,
  }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-1_0-asc-diag-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir: path.join(tmp, "rt"),
      assetsDir: assets.assetsRoot,
      slotName: "live-1_0-asc-diag",
      env: { ...process.env, POB2_ASSETS_DIR: assets.assetsRoot },
    });
    const worker = createTransportWorkerAdapter(client, {
      engineDir: liveEngineDir,
    });

    try {
      const scenarios: ReadonlyArray<{
        readonly label: string;
        readonly xml: string;
        readonly expectSources: ReadonlyArray<{
          readonly nameFragment: string;
          readonly expectDims: readonly RedTextAffectedDimension[];
          readonly requireDirectCore?: boolean;
          readonly optionalIfNativelyParsed?: boolean;
        }>;
        readonly forbidLineFragments?: readonly string[];
      }> = [
        {
          label: "Master at Arms (Manifold Master + Karui Artefacts)",
          xml: build10AscendancyXml({
            className: "Duelist",
            ascendClassName: "Master at Arms",
            classId: 3,
            ascendClassId: 1,
            // 50986(Duelist) -> 62386(MaA) -> 34463 -> 50042(Manifold Master)
            //                               -> 45394 -> 30726(Formative Years) -> 27144 -> 34566(Traditions) -> 49874(Karui Artefacts)
            nodes: [50986, 62386, 34463, 50042, 45394, 30726, 27144, 34566, 49874],
          }),
          expectSources: [
            {
              nameFragment: "Manifold Master",
              expectDims: ["dps", "mechanics"],
              requireDirectCore: true,
            },
            {
              nameFragment: "Karui Artefacts",
              // PoB2 #2806 (78a76495+) natively parses Life-Cost -> Added Phys too, so Karui Artefacts has 0 red text on 78a76495+
              // while still surfacing as core_suspect on pre-#2806 engines.
              expectDims: ["dps", "sustain", "mechanics"],
              requireDirectCore: true,
              optionalIfNativelyParsed: true,
            },
          ],
          // #2793 caches unselected variant names/lines on Formative Years (30726); red_text_probe must not leak them.
          forbidLineFragments: ["Blackguard Training", "Pit Fighter", "Slumborn Cunning"],
        },
        {
          label: "Master at Arms (Traditions of Combat: Vaal Artefacts)",
          xml: build10AscendancyXml({
            className: "Duelist",
            ascendClassName: "Master at Arms",
            classId: 3,
            ascendClassId: 1,
            // 50986(Duelist) -> 62386(MaA) -> 45394 -> 30726(Formative Years) -> 27144 -> 34566(Traditions) -> 1718(Vaal Artefacts)
            nodes: [50986, 62386, 45394, 30726, 27144, 34566, 1718],
          }),
          expectSources: [
            {
              nameFragment: "Vaal Artefacts",
              expectDims: ["dps", "mechanics"],
              requireDirectCore: true,
            },
          ],
        },
        {
          label: "Master at Arms (Traditions of Combat: Maraketh Artefacts)",
          xml: build10AscendancyXml({
            className: "Duelist",
            ascendClassName: "Master at Arms",
            classId: 3,
            ascendClassId: 1,
            // 50986(Duelist) -> 62386(MaA) -> 45394 -> 30726(Formative Years) -> 27144 -> 34566(Traditions) -> 37(Maraketh Artefacts)
            nodes: [50986, 62386, 45394, 30726, 27144, 34566, 37],
          }),
          expectSources: [
            {
              nameFragment: "Maraketh Artefacts",
              expectDims: ["dps", "mechanics"],
              requireDirectCore: true,
            },
          ],
        },
        {
          label: "Knight (Honourbound + Righteous Bastion)",
          xml: build10AscendancyXml({
            className: "Duelist",
            ascendClassName: "Knight",
            classId: 3,
            ascendClassId: 2,
            // 50986 -> 39383(Knight) -> 55891 -> 39210(Honourbound), 19198 -> 60095(Righteous Bastion)
            nodes: [50986, 39383, 55891, 39210, 19198, 60095],
          }),
          expectSources: [
            { nameFragment: "Honourbound", expectDims: ["dps", "ehp", "sustain", "mechanics"] },
            { nameFragment: "Righteous Bastion", expectDims: ["ehp", "mechanics"] },
          ],
        },
        {
          label: "Assassin (Lethal Venom + Dark Fortune)",
          xml: build10AscendancyXml({
            className: "Shadow",
            ascendClassName: "Assassin",
            classId: 4,
            ascendClassId: 1,
            // 44683(Shadow) -> 5162(Assassin) -> 42596 -> 22050(Lethal Venom), 25344 -> 11312 -> 40007 -> 63282(Dark Fortune)
            nodes: [44683, 5162, 42596, 22050, 25344, 11312, 40007, 63282],
          }),
          expectSources: [
            { nameFragment: "Lethal Venom", expectDims: ["dps", "mechanics"] },
            { nameFragment: "Dark Fortune", expectDims: ["dps", "ehp", "sustain", "mechanics"] },
          ],
        },
        {
          label: "Infiltrator (Target: Cadigan's Forge + Perfect Crime)",
          xml: build10AscendancyXml({
            className: "Shadow",
            ascendClassName: "Infiltrator",
            classId: 4,
            ascendClassId: 2,
            // 44683 -> 45406(Infiltrator) -> 13317 -> 15622(Cadigan's Forge), 1894 -> 27091(Stolen Sight) -> 60377 -> 1226(Perfect Crime)
            nodes: [44683, 45406, 13317, 15622, 1894, 27091, 60377, 1226],
          }),
          expectSources: [
            {
              nameFragment: "Target: Cadigan's Forge",
              expectDims: ["ehp", "sustain", "mechanics"],
            },
            { nameFragment: "Perfect Crime", expectDims: ["ehp", "mechanics"] },
          ],
        },
      ];

      for (const sc of scenarios) {
        await client.call("import_code", { code: xmlToShareCode(sc.xml), mode: "replace" }, 30_000);
        const diag = await diagnoseBuild(worker, {
          allRed: true,
          cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE,
        });
        DiagnoseOutputSchema.parse(diag);
        assert.equal(
          diag.redTextGate.required,
          true,
          `expected redTextGate.required=true for ${sc.label}`,
        );
        const allEntries = [
          ...diag.audit.unsupportedMods.coreSuspects,
          ...diag.audit.unsupportedMods.impactful,
        ];
        for (const exp of sc.expectSources) {
          const matched = allEntries.find((e) => e.sourceName.includes(exp.nameFragment));
          if (matched === undefined && exp.optionalIfNativelyParsed === true) {
            continue;
          }
          assert.ok(
            matched !== undefined,
            `expected ${sc.label} to surface '${exp.nameFragment}', got ${JSON.stringify(allEntries.map((e) => e.sourceName))}`,
          );
          if (exp.requireDirectCore === true) {
            assert.equal(
              matched.tier,
              "core_suspect",
              `expected '${exp.nameFragment}' directly in coreSuspects, got tier=${matched.tier}`,
            );
          } else {
            assert.ok(
              matched.tier === "core_suspect" || matched.demotedFromCore === true,
              `expected '${exp.nameFragment}' to be classified as core (or demotedFromCore by Top-3 cap), got tier=${matched.tier}`,
            );
          }
          for (const dim of exp.expectDims) {
            assert.ok(
              matched.affectedDimensions.includes(dim),
              `expected '${exp.nameFragment}' dims ${JSON.stringify(matched.affectedDimensions)} to include ${dim}`,
            );
          }
        }
        for (const forbidden of sc.forbidLineFragments ?? []) {
          const leaked = allEntries.find((e) => e.line.includes(forbidden));
          assert.equal(
            leaked,
            undefined,
            `expected ${sc.label} not to leak display-only variant line '${forbidden}', got ${JSON.stringify(leaked)}`,
          );
        }
      }
    } finally {
      await client.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
