// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type BridgeRequest,
  type BridgeResponse,
  type BridgeTransport,
  isRecord,
  ok,
} from "@pob4agents/core";
import { type DiagnoseFinding, DiagnoseOutputSchema } from "@pob4agents/schema";
import {
  auditDarknessRageConflict,
  runAndAppendDarknessRageAudit,
} from "../src/audit/darkness_rage_audit.js";
import { diagnoseBuild } from "../src/audit/deep_audit.js";
import { rankBuildSupports } from "../src/supports/rank_supports.js";
import { type AnalyzerWorker, createTransportWorkerAdapter } from "../src/worker_adapter.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function writeMockSupportsEngine(tmp: string): void {
  const dataDir = path.join(tmp, "PoE2", "Data");
  fs.mkdirSync(path.join(dataDir, "Skills"), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, "Gems.lua"),
    `return {
      ["Metadata/Items/Gems/SkillGemIceStrike"] = {
        name = "Ice Strike",
        grantedEffectId = "IceStrikePlayer",
        gemType = "Attack",
        tags = { attack = true, melee = true },
      },
      ["Metadata/Items/Gems/SkillGemRageSupport"] = {
        name = "Rage I",
        grantedEffectId = "SupportRagePlayer",
        gemType = "Support",
        gemFamily = "Rage",
        Tier = 1,
        tags = { support = true },
      },
      ["Metadata/Items/Gems/SkillGemDeathsFurySupport"] = {
        name = "Inner Rage",
        grantedEffectId = "SupportDeathsFuryPlayer",
        gemType = "Support",
        gemFamily = "DeathsFury",
        Tier = 5,
        tags = { support = true },
      },
      ["Metadata/Items/Gems/SkillGemMartialTempoSupport"] = {
        name = "Rapid Attacks I",
        grantedEffectId = "SupportMartialTempoPlayer",
        gemType = "Support",
        gemFamily = "AttackSpeed",
        Tier = 1,
        tags = { support = true },
      },
      ["Metadata/Items/Gems/SkillGemRageforgedSupport"] = {
        name = "Rageforged I",
        grantedEffectId = "SupportRageforgedPlayer",
        gemType = "Support",
        gemFamily = "Rageforged",
        Tier = 1,
        tags = { support = true },
      },
      ["Metadata/Items/Gems/SkillGemMedvedsFellingSupport"] = {
        name = "Medved's Felling",
        grantedEffectId = "SupportMedvedsFelling",
        gemType = "Support",
        gemFamily = "Rage",
        Tier = 1,
        tags = { support = true },
      },
    }\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(dataDir, "Skills", "act_dex.lua"),
    `local skills = ...\nskills["IceStrikePlayer"] = {\n  name = "Ice Strike",\n  skillTypes = { [SkillType.Attack] = true, [SkillType.Melee] = true },\n}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(dataDir, "Skills", "sup_str.lua"),
    `local skills = ...
skills["SupportRagePlayer"] = {
  name = "Rage I",
  support = true,
  requireSkillTypes = { SkillType.Attack },
  gemFamily = { "Rage" },
}
skills["SupportDeathsFuryPlayer"] = {
  name = "Inner Rage",
  support = true,
  requireSkillTypes = { SkillType.Attack },
  gemFamily = { "DeathsFury" },
}
skills["SupportMartialTempoPlayer"] = {
  name = "Rapid Attacks I",
  support = true,
  requireSkillTypes = { SkillType.Attack },
  gemFamily = { "AttackSpeed" },
}
skills["SupportRageforgedPlayer"] = {
  name = "Rageforged I",
  support = true,
  requireSkillTypes = { SkillType.Attack },
  gemFamily = { "Rageforged" },
}
skills["SupportMedvedsFelling"] = {
  name = "Medved's Felling",
  support = true,
  requireSkillTypes = { SkillType.Attack },
  gemFamily = { "Rage" },
}\n`,
    "utf8",
  );
}

function makeRankSupportsWorker(
  engineDir: string,
  mode: "skill" | "item_only" | "none",
  counters: { treeStateCalls: number; listItemsCalls: number },
): AnalyzerWorker {
  const transport: BridgeTransport = {
    start: async () => ok(undefined),
    request: async (req: BridgeRequest) => {
      const p = isRecord(req.params) ? req.params : {};
      let result: Record<string, unknown> = {};
      if (req.method === "list_skills") {
        result = {
          mainSocketGroup: 1,
          groups: [
            {
              enabled: true,
              label: "Ice Strike",
              gems: [{ name: "Ice Strike", skillId: "IceStrikePlayer", enabled: true }],
            },
            ...(mode === "skill"
              ? [
                  {
                    enabled: true,
                    label: "Eclipse",
                    gems: [{ name: "Eclipse", skillId: "EclipsePlayer", enabled: true }],
                  },
                ]
              : []),
          ],
        };
      } else if (req.method === "get_tree_state") {
        counters.treeStateCalls += 1;
        result = { allocatedNodes: mode === "skill" ? [63282] : [] };
      } else if (req.method === "list_items") {
        counters.listItemsCalls += 1;
        result =
          mode === "item_only"
            ? {
                slots: [{ name: "Body Armour", selItemId: 1, active: false }],
                items: [
                  {
                    id: 1,
                    name: "Shroud Coat",
                    baseName: "Sleek Jacket",
                    raw: "Rarity: RARE\nShroud Coat\nSleek Jacket\nGain (10-15) Darkness when you enter Stealth",
                  },
                ],
              }
            : { slots: [], items: [] };
      } else if (req.method === "get_build_info") {
        result = { treeVersion: "1_0" };
      } else if (req.method === "rank_supports") {
        const cands = Array.isArray(p.candidates) ? p.candidates : [];
        const results = cands.map((raw) => {
          const c = isRecord(raw) ? raw : {};
          const nm = String(c.name ?? "");
          const dpsDelta = nm === "Rage I" ? 5000 : nm === "Inner Rage" ? 2000 : 1000;
          return {
            name: nm,
            gemId: String(c.gemId ?? ""),
            grantedEffectId: String(c.grantedEffectId ?? ""),
            level: 20,
            quality: 0,
            effective: true,
            dps: 10000 + dpsDelta,
            dpsDelta,
            dpsPct: dpsDelta / 100,
            ehp: 5000,
            ehpDelta: 0,
            ehpPct: 0,
            spiritDelta: 0,
            spiritUnreservedAfter: 20,
            manaCostAfter: 10,
            manaCostDelta: 0,
          };
        });
        result = {
          baseline: {
            dpsKey: "CombinedDPS",
            dps: 10000,
            ehp: 5000,
            spiritUnreserved: 20,
            manaCost: 10,
          },
          postBaseline: {
            dpsKey: "CombinedDPS",
            dps: 10000,
            ehp: 5000,
            spiritUnreserved: 20,
            manaCost: 10,
          },
          verified: true,
          drift: [],
          defaultGemLevel: 20,
          defaultGemQuality: 0,
          elapsedMs: 5,
          results,
        };
      }
      const resp: BridgeResponse = { id: req.id, result, durationMs: 1 };
      return ok(resp);
    },
    health: async () => ok({ ready: true, backend: "mock" }),
    close: async () => {},
  };
  return {
    ...createTransportWorkerAdapter(transport),
    engineDir,
    getCaps: () => ({ supportRankKernel: true }),
  };
}

describe("@pob4agents/analyzer Darkness vs Rage audit & support ranking guardrails", () => {
  it("audits active Darkness builds across supports, Inner Rage bridge, Heart of the Well jewels, Meginord Str gate, passives & config", () => {
    const baseCtx = {
      skillGroups: [
        {
          enabled: true,
          label: "Ice Strike",
          gems: [
            { nameSpec: "Ice Strike", enabled: true },
            {
              nameSpec: "Rage III",
              skillId: "SupportRagePlayerThree",
              support: true,
              enabled: true,
            },
            {
              nameSpec: "Inner Rage",
              skillId: "SupportDeathsFuryPlayer",
              support: true,
              enabled: true,
            },
          ],
        },
        {
          enabled: true,
          label: "Eclipse",
          gems: [{ nameSpec: "Eclipse", skillId: "EclipsePlayer", enabled: true }],
        },
      ],
      mainSocketGroup: 1,
      equippedItems: [
        {
          slotName: "Belt",
          itemName: "Meginord's Girdle",
          baseName: "Rawhide Belt",
          rarity: "UNIQUE",
          type: "Belt",
          active: false,
          rawText:
            "Rarity: UNIQUE\nMeginord's Girdle\nRawhide Belt\nGain 12 Rage when any Life Flask effect ends if you have at least 200 Strength",
        },
        {
          slotName: "Jewel 22613",
          itemName: "Heart of the Well",
          baseName: "Diamond",
          rarity: "UNIQUE",
          type: "Jewel",
          active: false,
          rawText:
            "Rarity: UNIQUE\nHeart of the Well\nDiamond\n{desecrated}Gain 1 Rage on Melee Hit",
        },
      ],
      treePayload: {
        allocatedNodes: [63282],
        nodes: [
          {
            id: 63282,
            name: "Dark Fortune",
            allocated: true,
            stats: ["Regenerate 3 Darkness per second"],
          },
          {
            id: 7341,
            name: "Ignore Pain",
            allocated: true,
            stats: ["Gain 3 Rage when Hit by an Enemy"],
          },
        ],
      },
      configPayload: { vars: { multiplierRage: 25 } },
    };

    const findingsLowStr: DiagnoseFinding[] = [];
    const lowRes = runAndAppendDarknessRageAudit(findingsLowStr, {
      ...baseCtx,
      statsPayload: { Str: 92 },
    });
    assert.ok(lowRes !== null);
    assert.equal(lowRes.active, true);
    assert.equal(lowRes.currentStr, 92);
    assert.equal(lowRes.hasActiveConflict, true);
    assert.equal(lowRes.bridges.length, 1);
    assert.equal(lowRes.bridges[0]?.code, "darkness_inner_rage_bridge");
    assert.equal(lowRes.bridges[0]?.severity, "info");

    const codesLow = new Map(lowRes.conflicts.map((c) => [c.code, c]));
    assert.equal(codesLow.get("darkness_rage_support_conflict")?.severity, "critical");
    assert.equal(codesLow.get("darkness_rage_item_conflict")?.slot, "Jewel 22613");
    assert.equal(codesLow.get("darkness_rage_gated_item_dormant")?.severity, "advisory");
    assert.equal(codesLow.get("darkness_rage_gated_item_dormant")?.requiredStr, 200);
    assert.equal(codesLow.get("darkness_rage_passive_conflict")?.severity, "warning");
    assert.equal(codesLow.get("darkness_rage_config_conflict")?.severity, "advisory");
    assert.equal(findingsLowStr.length, lowRes.conflicts.length + lowRes.bridges.length);

    const highRes = auditDarknessRageConflict({ ...baseCtx, statsPayload: { Str: 220 } });
    assert.ok(highRes !== null);
    const activeGate = highRes.conflicts.find((c) => c.code === "darkness_rage_gated_item_active");
    assert.ok(activeGate !== undefined);
    assert.equal(activeGate.severity, "warning");
    assert.equal(activeGate.currentStr, 220);
  });

  it("returns null with zero findings on non-Darkness builds and legacy Embrace the Night (#14793) builds", () => {
    const findings: DiagnoseFinding[] = [];
    const res = runAndAppendDarknessRageAudit(findings, {
      skillGroups: [
        {
          enabled: true,
          label: "Slam",
          gems: [
            { nameSpec: "Rolling Slam", enabled: true },
            {
              nameSpec: "Rage III",
              skillId: "SupportRagePlayerThree",
              support: true,
              enabled: true,
            },
          ],
        },
      ],
      equippedItems: [
        {
          slotName: "Belt",
          itemName: "Meginord's Girdle",
          baseName: "Rawhide Belt",
          rarity: "UNIQUE",
          type: "Belt",
          rawText: "Gain 12 Rage when any Life Flask effect ends if you have at least 200 Strength",
        },
      ],
      treePayload: {
        allocatedNodes: [14793, 8957],
        nodes: [
          {
            id: 14793,
            name: "Embrace the Night",
            allocated: true,
            stats: ["You have no Spirit", "Base Maximum Nightguard is 100"],
          },
        ],
      },
      statsPayload: { Str: 250 },
    });
    assert.equal(res, null);
    assert.equal(findings.length, 0);
  });

  it("audits all 6 core player slots end-to-end through diagnoseBuild/list_items, detects unconditional known Rage uniques, skips inactive/hidden slots, and degrades Str:null cleanly", async () => {
    const makeDiagWorker = (includeStr: boolean): AnalyzerWorker => {
      const baseStats: Record<string, number> = {
        CombinedDPS: 120_000,
        TotalEHP: 42_000,
        Life: 2400,
        EnergyShield: 1200,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 40,
        Spirit: 100,
        SpiritUnreserved: 40,
      };
      if (includeStr) {
        baseStats.Str = 92;
      }
      const mock = createStatefulMockBridge({
        treeVersion: "1_0",
        classId: 4,
        className: "Shadow",
        ascendClassName: "Assassin",
        stats: baseStats,
        allocatedNodes: [],
        slots: [
          { name: "Weapon 1", selItemId: 1, active: false },
          { name: "Gloves", selItemId: 2, active: false },
          { name: "Body Armour", selItemId: 3, active: false },
          { name: "Helmet", selItemId: 4, active: false },
          { name: "Belt", selItemId: 5, active: false },
          { name: "Jewel 22613", selItemId: 6, active: false },
          { name: "Boots", selItemId: 7, inactive: true, active: false },
          { name: "Ring 1", selItemId: 8, shown: false, active: false },
          { name: "Flask 1", selItemId: 9, active: false },
          { name: "Flask 2", selItemId: 10, active: true },
        ],
        items: [
          {
            id: 1,
            name: "Nightblade",
            baseName: "Razor Quarterstaff",
            rarity: "RARE",
            type: "Quarterstaff",
            raw: "Rarity: RARE\nNightblade\nRazor Quarterstaff\n+5 to Maximum Darkness",
          },
          {
            id: 2,
            name: "Hateforge",
            baseName: "Moulded Mitts",
            rarity: "UNIQUE",
            type: "Gloves",
            raw: "Rarity: UNIQUE\nHateforge\nMoulded Mitts\nVaal Skills can be used with Rage",
          },
          {
            id: 3,
            name: "Bristleboar",
            baseName: "Iron Cuirass",
            rarity: "UNIQUE",
            type: "Body Armour",
            raw: "Rarity: UNIQUE\nBristleboar\nIron Cuirass\n+100 to Armour",
          },
          {
            id: 4,
            name: "Horns of Bynden",
            baseName: "Rusted Greathelm",
            rarity: "UNIQUE",
            type: "Helmet",
            raw: "Rarity: UNIQUE\nHorns of Bynden\nRusted Greathelm\nGain 1 Rage on Melee Hit",
          },
          {
            id: 5,
            name: "Meginord's Girdle",
            baseName: "Rawhide Belt",
            rarity: "UNIQUE",
            type: "Belt",
            raw: "Rarity: UNIQUE\nMeginord's Girdle\nRawhide Belt\nGain 12 Rage when any Life Flask effect ends if you have at least 200 Strength",
          },
          {
            id: 6,
            name: "Heart of the Well",
            baseName: "Diamond",
            rarity: "UNIQUE",
            type: "Jewel",
            raw: "Rarity: UNIQUE\nHeart of the Well\nDiamond\n{desecrated}Gain 1 Rage when Hit by an Enemy",
          },
          {
            id: 7,
            name: "Inactive Rage Boots",
            baseName: "Iron Greaves",
            rarity: "RARE",
            type: "Boots",
            raw: "Rarity: RARE\nInactive Rage Boots\nIron Greaves\nGain 5 Rage on Melee Hit",
          },
          {
            id: 8,
            name: "Hidden Rage Ring",
            baseName: "Iron Ring",
            rarity: "RARE",
            type: "Ring",
            raw: "Rarity: RARE\nHidden Rage Ring\nIron Ring\nGain 5 Rage on Melee Hit",
          },
          {
            id: 9,
            name: "Blood of the Warrior",
            baseName: "Ultimate Life Flask",
            rarity: "UNIQUE",
            type: "Flask",
            raw: "Rarity: UNIQUE\nBlood of the Warrior\nUltimate Life Flask\nGrants up to your maximum Rage on use",
          },
          {
            id: 10,
            name: "Blood of the Warrior",
            baseName: "Ultimate Life Flask",
            rarity: "UNIQUE",
            type: "Flask",
            raw: "Rarity: UNIQUE\nBlood of the Warrior\nUltimate Life Flask\nGrants up to your maximum Rage on use",
          },
        ],
        groups: [
          {
            enabled: true,
            label: "Ice Strike",
            gems: [{ name: "Ice Strike", skillId: "IceStrikePlayer", enabled: true }],
          },
          {
            enabled: true,
            label: "Eternal Rage",
            gems: [
              { name: "Eternal Rage", skillId: "EternalRagePlayer", enabled: true, support: false },
            ],
          },
          {
            enabled: true,
            label: "Berserk",
            gems: [{ name: "Berserk", skillId: "BerserkPlayer", enabled: true, support: false }],
          },
        ],
      });
      if (!includeStr) {
        delete mock.getState().stats.Str;
      }
      return createTransportWorkerAdapter(mock.transport);
    };

    const diagLowStr = await diagnoseBuild(makeDiagWorker(true), { full: true });
    const parsedLow = DiagnoseOutputSchema.parse(diagLowStr);
    const dra = parsedLow.audit.darknessRageAudit;
    assert.ok(dra !== undefined);
    assert.equal(dra.active, true);
    assert.equal(dra.currentStr, 92);
    assert.ok(dra.signals.some((s) => s.kind === "item" && s.source.includes("Weapon 1")));
    const slotsHit = new Set(dra.conflicts.map((c) => c.slot));
    assert.equal(slotsHit.has("Gloves"), true);
    assert.equal(slotsHit.has("Body Armour"), true);
    assert.equal(slotsHit.has("Helmet"), true);
    assert.equal(slotsHit.has("Belt"), true);
    assert.equal(slotsHit.has("Jewel 22613"), true);
    assert.equal(slotsHit.has("Flask 2"), true);
    assert.equal(slotsHit.has("Flask 1"), false);
    assert.equal(slotsHit.has("Boots"), false);
    assert.equal(slotsHit.has("Ring 1"), false);
    assert.ok(
      dra.conflicts.some(
        (c) =>
          c.kind === "skill" &&
          c.code === "darkness_rage_skill_conflict" &&
          c.source.includes("Eternal Rage"),
      ),
    );
    assert.equal(
      dra.conflicts.some((c) => c.source.includes("Berserk")),
      false,
    );

    const diagNullStr = await diagnoseBuild(makeDiagWorker(false), { full: true });
    const draNull = diagNullStr.audit.darknessRageAudit;
    assert.ok(draNull !== undefined);
    assert.equal(draNull.currentStr, null);
    const beltNull = draNull.conflicts.find((c) => c.slot === "Belt");
    assert.equal(beltNull?.code, "darkness_rage_gated_item_dormant");
    assert.equal(beltNull?.severity, "advisory");
    assert.equal(beltNull?.currentStr, undefined);
  });

  it("resolves real PoE2 1.0 passive tree Rage nodes from allocatedNodes-only get_tree_state without fake nodes array", async () => {
    // Real 1.0 tree node IDs:
    // #63282 Dark Fortune (Darkness), #7341 Ignore Pain (Gain 3 Rage when Hit),
    // #35762 Furious Wellspring (Regenerate 6% of your maximum Rage per second),
    // #53187 Warlord Berserker (Allies in your Presence - must NOT trigger),
    // #14793 Embrace the Night (Nightguard - must NOT trigger).
    const mock = createStatefulMockBridge({
      treeVersion: "1_0",
      classId: 4,
      className: "Shadow",
      ascendClassName: "Assassin",
      allocatedNodes: [63282, 7341, 35762, 53187, 14793],
      slots: [],
      items: [],
      groups: [
        {
          enabled: true,
          label: "Ice Strike",
          gems: [{ name: "Ice Strike", skillId: "IceStrikePlayer", enabled: true }],
        },
      ],
    });
    const diag = await diagnoseBuild(createTransportWorkerAdapter(mock.transport), { full: true });
    const parsed = DiagnoseOutputSchema.parse(diag);
    const dra = parsed.audit.darknessRageAudit;
    assert.ok(dra !== undefined);
    assert.equal(dra.active, true);
    const passiveSources = dra.conflicts
      .filter((c) => c.kind === "passive" && c.code === "darkness_rage_passive_conflict")
      .map((c) => c.source);
    assert.ok(
      passiveSources.includes("Ignore Pain"),
      `Expected Ignore Pain in ${passiveSources.join(",")}`,
    );
    assert.ok(
      passiveSources.includes("Furious Wellspring"),
      `Expected Furious Wellspring in ${passiveSources.join(",")}`,
    );
    assert.equal(passiveSources.includes("Warlord Berserker"), false);
    assert.equal(passiveSources.includes("Embrace the Night"), false);
  });

  it("filters Rage-gaining supports in rankBuildSupports, keeps Rageforged & Inner Rage, honors includeRage, and skips redundant tree RPCs", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-darkness-"));
    try {
      writeMockSupportsEngine(tmp);

      const darkCounters = { treeStateCalls: 0, listItemsCalls: 0 };
      const darkDefault = await rankBuildSupports(
        makeRankSupportsWorker(tmp, "skill", darkCounters),
        {
          engineDir: tmp,
        },
      );
      assert.equal(darkCounters.treeStateCalls, 0);
      assert.equal(darkCounters.listItemsCalls, 0);
      assert.equal(
        darkDefault.ranked.some((r) => r.name === "Rage I" || r.name === "Medved's Felling"),
        false,
      );
      const rageforgedRow = darkDefault.ranked.find((r) => r.name === "Rageforged I");
      assert.ok(rageforgedRow !== undefined);
      assert.equal(rageforgedRow.emotionConflict, undefined);
      const innerRow = darkDefault.ranked.find((r) => r.name === "Inner Rage");
      assert.equal(innerRow?.emotionConflict?.kind, "darkness_to_rage_bridge");
      const skippedRage = darkDefault.skippedConflicts.find((s) => s.name === "Rage I");
      assert.equal(skippedRage?.reason, "emotion_resource_conflict");
      assert.equal(skippedRage?.conflictWith, "Darkness");
      const skippedMedved = darkDefault.skippedConflicts.find((s) => s.name === "Medved's Felling");
      assert.equal(skippedMedved?.reason, "emotion_resource_conflict");
      assert.ok(darkDefault.warnings.some((w) => w.includes("Darkness build guardrail")));

      // Item-only Darkness build (with realistic bridge.lua active:false on Body Armour) is detected via list_items.
      const itemOnlyCounters = { treeStateCalls: 0, listItemsCalls: 0 };
      const itemOnlyRes = await rankBuildSupports(
        makeRankSupportsWorker(tmp, "item_only", itemOnlyCounters),
        { engineDir: tmp },
      );
      assert.equal(itemOnlyCounters.listItemsCalls, 1);
      assert.equal(
        itemOnlyRes.ranked.some((r) => r.name === "Rage I" || r.name === "Medved's Felling"),
        false,
      );
      assert.ok(itemOnlyRes.warnings.some((w) => w.includes("Darkness build guardrail")));

      const darkOptIn = await rankBuildSupports(
        makeRankSupportsWorker(tmp, "skill", { treeStateCalls: 0, listItemsCalls: 0 }),
        { engineDir: tmp, includeRage: true },
      );
      assert.equal(darkOptIn.ranked.length, 5);
      const conflictRows = darkOptIn.ranked.filter(
        (r) => r.emotionConflict?.kind === "darkness_rage_conflict",
      );
      assert.equal(conflictRows.length, 2);
      assert.ok(conflictRows.some((r) => r.name === "Medved's Felling"));

      const noRageCounters = { treeStateCalls: 0, listItemsCalls: 0 };
      const nonRageOnly = await rankBuildSupports(
        makeRankSupportsWorker(tmp, "none", noRageCounters),
        { engineDir: tmp, family: "AttackSpeed" },
      );
      assert.equal(noRageCounters.treeStateCalls, 0);
      assert.equal(noRageCounters.listItemsCalls, 0);
      assert.equal(nonRageOnly.ranked.length, 1);

      const normalRes = await rankBuildSupports(
        makeRankSupportsWorker(tmp, "none", { treeStateCalls: 0, listItemsCalls: 0 }),
        { engineDir: tmp },
      );
      assert.equal(normalRes.ranked[0]?.name, "Rage I");
      assert.equal(normalRes.ranked[0]?.emotionConflict, undefined);
      assert.equal(
        normalRes.skippedConflicts.some((s) => s.reason === "emotion_resource_conflict"),
        false,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
