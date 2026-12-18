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
import type { DiagnoseFinding } from "@pob4agents/schema";
import {
  auditDarknessRageConflict,
  runAndAppendDarknessRageAudit,
} from "../src/audit/darkness_rage_audit.js";
import { rankBuildSupports } from "../src/supports/rank_supports.js";
import { type AnalyzerWorker, createTransportWorkerAdapter } from "../src/worker_adapter.js";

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
          rawText:
            "Rarity: UNIQUE\nMeginord's Girdle\nRawhide Belt\nGain 12 Rage when any Life Flask effect ends if you have at least 200 Strength",
        },
        {
          slotName: "Jewel 22613",
          itemName: "Heart of the Well",
          baseName: "Diamond",
          rarity: "UNIQUE",
          type: "Jewel",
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

    const highRes = auditDarknessRageConflict({
      ...baseCtx,
      statsPayload: { Str: 220 },
    });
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

  it("filters Rage-gaining supports in rankBuildSupports on Darkness builds, retains Inner Rage bridge, and honors includeRage", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-darkness-"));
    try {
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
}\n`,
        "utf8",
      );

      const makeWorker = (darknessEnabled: boolean): AnalyzerWorker => {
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
                  ...(darknessEnabled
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
              result = { allocatedNodes: darknessEnabled ? [63282] : [] };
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
        const base = createTransportWorkerAdapter(transport);
        return {
          ...base,
          engineDir: tmp,
          getCaps: () => ({ supportRankKernel: true }),
        };
      };

      const darkDefault = await rankBuildSupports(makeWorker(true), { engineDir: tmp });
      assert.equal(
        darkDefault.ranked.some((r) => r.name === "Rage I"),
        false,
      );
      const innerRow = darkDefault.ranked.find((r) => r.name === "Inner Rage");
      assert.equal(innerRow?.emotionConflict?.kind, "darkness_to_rage_bridge");
      const skippedRage = darkDefault.skippedConflicts.find((s) => s.name === "Rage I");
      assert.equal(skippedRage?.reason, "emotion_resource_conflict");
      assert.equal(skippedRage?.conflictWith, "Darkness");
      assert.ok(darkDefault.warnings.some((w) => w.includes("Darkness build guardrail")));

      const darkOptIn = await rankBuildSupports(makeWorker(true), {
        engineDir: tmp,
        includeRage: true,
      });
      assert.equal(darkOptIn.ranked.length, 3);
      assert.equal(darkOptIn.ranked[2]?.name, "Rage I");
      assert.equal(darkOptIn.ranked[2]?.emotionConflict?.kind, "darkness_rage_conflict");

      const normalRes = await rankBuildSupports(makeWorker(false), { engineDir: tmp });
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
