// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AppError,
  type BridgeRequest,
  type BridgeResponse,
  type BridgeTransport,
  ok,
  type Result,
} from "@pob4agents/core";
import { clearGameDataStoreCache, GameDataStore } from "@pob4agents/game-store";
import { rankBuildSupports } from "../src/supports/rank_supports.js";
import { type AnalyzerWorker, createTransportWorkerAdapter } from "../src/worker_adapter.js";

const FIXTURE_GEMS_LUA = [
  "return {",
  '\t["Metadata/Items/Gems/SkillGemLeapSlam"] = {',
  '\t\tname = "Leap Slam", grantedEffectId = "LeapSlamPlayer",',
  "\t\ttags = { grants_active_skill = true, attack = true, melee = true, slam = true, area = true },",
  '\t\tgemType = "Attack", Tier = 7, naturalMaxLevel = 20,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemMaceStrike"] = {',
  '\t\tname = "Mace Strike", grantedEffectId = "MaceStrikePlayer",',
  "\t\ttags = { grants_active_skill = true, attack = true, melee = true },",
  '\t\tgemType = "Attack", Tier = 1, naturalMaxLevel = 20,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemDecaySupport"] = {',
  '\t\tname = "Decay", grantedEffectId = "SupportDecayPlayer",',
  '\t\ttags = { support = true }, gemType = "Support", Tier = 3,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemBrutalitySupport"] = {',
  '\t\tname = "Brutality I", grantedEffectId = "SupportBrutalityPlayer",',
  '\t\ttags = { support = true, physical = true }, gemType = "Support", gemFamily = "Brutality", Tier = 1,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemBrutalitySupportTwo"] = {',
  '\t\tname = "Brutality II", grantedEffectId = "SupportBrutalityPlayerTwo",',
  '\t\ttags = { support = true, physical = true }, gemType = "Support", gemFamily = "Brutality", Tier = 3,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemRapidAttacksSupport"] = {',
  '\t\tname = "Rapid Attacks I", grantedEffectId = "SupportRapidAttacksPlayer",',
  '\t\ttags = { support = true, attack = true }, gemType = "Support", gemFamily = "Attack Speed", Tier = 1,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemDiallasDesireSupport"] = {',
  '\t\tname = "Dialla\'s Desire", grantedEffectId = "SupportDiallasDesirePlayer",',
  '\t\ttags = { support = true, lineage = true }, gemType = "Support", gemFamily = "Dialla\'s Desire", Tier = 0,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemVitalitySupport"] = {',
  '\t\tname = "Vitality I", grantedEffectId = "SupportVitalityPlayer",',
  '\t\ttags = { support = true }, gemType = "Support", gemFamily = "Vitality", Tier = 1,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemClaritySupport"] = {',
  '\t\tname = "Clarity I", grantedEffectId = "SupportClarityPlayer",',
  '\t\ttags = { support = true }, gemType = "Support", gemFamily = "Clarity", Tier = 1,',
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemHeavySwingSupport"] = {',
  '\t\tname = "Heavy Swing", grantedEffectId = "SupportHeavySwingPlayer",',
  '\t\ttags = { support = true, melee = true }, gemType = "Support", gemFamily = "Heavy Swing", Tier = 2,',
  "\t},",
  "}",
].join("\n");

const FIXTURE_SKILLS_LUA = [
  "local skills = ...",
  'skills["LeapSlamPlayer"] = { name = "Leap Slam", skillTypes = { [SkillType.Attack] = true, [SkillType.Melee] = true, [SkillType.Slam] = true, [SkillType.Area] = true, [SkillType.Hit] = true } }',
  'skills["MaceStrikePlayer"] = { name = "Mace Strike", skillTypes = { [SkillType.Attack] = true, [SkillType.Melee] = true, [SkillType.Hit] = true } }',
  'skills["SupportDecayPlayer"] = { name = "Decay", support = true, requireSkillTypes = { SkillType.Hit }, excludeSkillTypes = {}, addSkillTypes = {} }',
  'skills["SupportBrutalityPlayer"] = { name = "Brutality I", support = true, requireSkillTypes = { SkillType.Hit }, excludeSkillTypes = {}, addSkillTypes = {}, gemFamily = { "Brutality" } }',
  'skills["SupportBrutalityPlayerTwo"] = { name = "Brutality II", support = true, requireSkillTypes = { SkillType.Hit }, excludeSkillTypes = {}, addSkillTypes = {}, gemFamily = { "Brutality" } }',
  'skills["SupportRapidAttacksPlayer"] = { name = "Rapid Attacks I", support = true, requireSkillTypes = { SkillType.Attack }, excludeSkillTypes = {}, addSkillTypes = {}, gemFamily = { "Attack Speed" } }',
  'skills["SupportDiallasDesirePlayer"] = { name = "Dialla\'s Desire", support = true, isLineage = true, requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {}, gemFamily = { "DiallasDesire" } }',
  'skills["SupportVitalityPlayer"] = { name = "Vitality I", support = true, requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {}, levels = { [1] = { spiritReservationFlat = 20 } } }',
  'skills["SupportClarityPlayer"] = { name = "Clarity I", support = true, requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {}, levels = { [1] = { spiritReservationFlat = 30 } } }',
  'skills["SupportHeavySwingPlayer"] = { name = "Heavy Swing", support = true, requireSkillTypes = { SkillType.Melee }, excludeSkillTypes = {}, addSkillTypes = {} }',
].join("\n");

function createFixtureEngineDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-supports-"));
  const skillsDir = path.join(dir, "Data", "Skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Data", "Gems.lua"), FIXTURE_GEMS_LUA, "utf8");
  fs.writeFileSync(path.join(skillsDir, "fixture.lua"), FIXTURE_SKILLS_LUA, "utf8");
  return dir;
}

function makeEvalRow(name: string): Record<string, unknown> {
  if (name === "Heavy Swing") {
    return {
      name,
      grantedEffectId: "SupportHeavySwingPlayer",
      level: 1,
      quality: 0,
      effective: true,
      dps: 14000,
      dpsDelta: 4000,
      dpsPct: 40,
      ehp: 20000,
      ehpDelta: 0,
      ehpPct: 0,
      spiritDelta: 0,
      spiritUnreservedAfter: 15,
      manaCostAfter: 14,
      manaCostDelta: 4,
    };
  }
  if (name === "Clarity I") {
    return {
      name,
      grantedEffectId: "SupportClarityPlayer",
      level: 1,
      quality: 0,
      effective: true,
      dps: 10000,
      dpsDelta: 0,
      dpsPct: 0,
      ehp: 23000,
      ehpDelta: 3000,
      ehpPct: 15,
      spiritDelta: -30,
      spiritUnreservedAfter: -15,
      manaCostAfter: 10,
      manaCostDelta: 0,
    };
  }
  if (name === "Rapid Attacks I") {
    return {
      name,
      grantedEffectId: "SupportRapidAttacksPlayer",
      level: 1,
      quality: 0,
      effective: true,
      dps: 12000,
      dpsDelta: 2000,
      dpsPct: 20,
      ehp: 20500,
      ehpDelta: 500,
      ehpPct: 2.5,
      spiritDelta: 0,
      spiritUnreservedAfter: 15,
      manaCostAfter: 12,
      manaCostDelta: 2,
    };
  }
  return {
    name,
    grantedEffectId: "SupportDecayPlayer",
    level: 1,
    quality: 0,
    effective: true,
    dps: 10500,
    dpsDelta: 500,
    dpsPct: 5,
    ehp: 20000,
    ehpDelta: 0,
    ehpPct: 0,
    spiritDelta: 0,
    spiritUnreservedAfter: 15,
    manaCostAfter: 11,
    manaCostDelta: 1,
  };
}

function makeMockTransport(
  request: (req: BridgeRequest) => Promise<Result<BridgeResponse>>,
): BridgeTransport {
  return {
    async start() {
      return ok(undefined);
    },
    async request(req) {
      return request(req);
    },
    async health() {
      return ok({ ready: true, backend: "mock" });
    },
    async close() {},
  };
}

function createTwoGroupMockWorker(
  engineDir: string,
  onCandidates: (names: string[]) => void,
): AnalyzerWorker {
  return createTransportWorkerAdapter(
    makeMockTransport(async (req) => {
      const params = req.params ?? {};
      if (req.method === "list_skills") {
        return ok({
          id: req.id,
          durationMs: 1,
          result: {
            mainSocketGroup: 1,
            groups: [
              {
                index: 1,
                enabled: true,
                mainActiveSkill: 1,
                gems: [
                  {
                    index: 1,
                    name: "Leap Slam",
                    skillId: "LeapSlamPlayer",
                    enabled: true,
                    support: false,
                  },
                  {
                    index: 2,
                    name: "Brutality I",
                    skillId: "SupportBrutalityPlayer",
                    gemId: "Metadata/Items/Gems/SkillGemBrutalitySupport",
                    enabled: true,
                    support: true,
                  },
                ],
              },
              {
                index: 2,
                enabled: true,
                mainActiveSkill: 1,
                gems: [
                  {
                    index: 1,
                    name: "Mace Strike",
                    skillId: "MaceStrikePlayer",
                    enabled: true,
                    support: false,
                  },
                  {
                    index: 2,
                    name: "Rapid Attacks I",
                    skillId: "SupportRapidAttacksPlayer",
                    gemId: "Metadata/Items/Gems/SkillGemRapidAttacksSupport",
                    enabled: true,
                    support: true,
                  },
                  {
                    index: 3,
                    name: "Dialla's Desire",
                    skillId: "SupportDiallasDesirePlayer",
                    gemId: "Metadata/Items/Gems/SkillGemDiallasDesireSupport",
                    enabled: true,
                    support: true,
                  },
                  {
                    index: 4,
                    name: "Vitality I",
                    skillId: "SupportVitalityPlayer",
                    gemId: "Metadata/Items/Gems/SkillGemVitalitySupport",
                    enabled: true,
                    support: true,
                    hasGlobalEffect: true,
                  },
                ],
              },
            ],
          },
        });
      }
      if (req.method === "get_build_info") {
        return ok({ id: req.id, durationMs: 1, result: { treeVersion: "1_0" } });
      }
      if (req.method === "rank_supports") {
        const rawCands = Array.isArray(params.candidates) ? params.candidates : [];
        const names = rawCands.map((c) =>
          typeof c === "object" && c !== null && "name" in c ? String(c.name) : "",
        );
        onCandidates(names);
        return ok({
          id: req.id,
          durationMs: 12,
          result: {
            groupIndex: 1,
            metric: params.metric,
            defaultGemLevel: 1,
            defaultGemQuality: 0,
            baseline: {
              dpsKey: "CombinedDPS",
              dps: 10000,
              ehp: 20000,
              spiritUnreserved: 15,
              manaCost: 10,
            },
            postBaseline: {
              dpsKey: "CombinedDPS",
              dps: 10000,
              ehp: 20000,
              spiritUnreserved: 15,
              manaCost: 10,
            },
            verified: true,
            drift: [],
            results: names.map(makeEvalRow),
            elapsedMs: 12,
          },
        });
      }
      return ok({ id: req.id, durationMs: 1, result: {} });
    }),
    { engineDir, caps: { supportRankKernel: true } },
  );
}

describe("rankBuildSupports PoE2 uniqueness guardrails, --replace, spirit overflow, and ranking", () => {
  it("skips same-group gemFamily and build-wide Lineage/global-reservation conflicts while allowing standard cross-group reuse", async () => {
    const engineDir = createFixtureEngineDir();
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      let seenEvalNames: string[] = [];
      const worker = createTwoGroupMockWorker(engineDir, (names) => {
        seenEvalNames = names;
      });

      const dpsRes = await rankBuildSupports(worker, { store, engineDir, rank: "dps", top: 10 });
      assert.equal(dpsRes.verified, true);
      assert.deepEqual(dpsRes.drift, []);

      assert.ok(
        dpsRes.skippedConflicts.some(
          (c) => c.name === "Brutality II" && c.reason === "same_group_family_conflict",
        ),
      );
      assert.ok(
        dpsRes.skippedConflicts.some(
          (c) =>
            c.name === "Dialla's Desire" &&
            c.reason === "build_unique_support_conflict" &&
            c.conflictGroupIndex === 2,
        ),
      );
      assert.ok(
        dpsRes.skippedConflicts.some(
          (c) =>
            c.name === "Vitality I" &&
            c.reason === "build_unique_support_conflict" &&
            c.conflictGroupIndex === 2,
        ),
      );
      assert.ok(
        seenEvalNames.includes("Rapid Attacks I"),
        "Standard support must be allowed cross-group",
      );
      assert.deepEqual(
        dpsRes.ranked.map((r) => r.name),
        ["Heavy Swing", "Rapid Attacks I", "Decay", "Clarity I"],
      );
      const clarity = dpsRes.ranked.find((r) => r.name === "Clarity I");
      assert.equal(clarity?.spiritOverflow, true);
      assert.equal(clarity?.spiritUnreservedAfter, -15);

      const ehpRes = await rankBuildSupports(worker, { store, engineDir, rank: "ehp", top: 2 });
      assert.deepEqual(
        ehpRes.ranked.map((r) => r.name),
        ["Clarity I", "Rapid Attacks I"],
      );

      const replaceRes = await rankBuildSupports(worker, {
        store,
        engineDir,
        replace: 2,
        rank: "dps",
      });
      assert.equal(replaceRes.replaceGemIndex, 2);
      assert.equal(replaceRes.replacedGemName, "Brutality I");
      assert.ok(
        seenEvalNames.includes("Brutality II"),
        "--replace must release replaced gem's family",
      );
      assert.ok(!replaceRes.skippedConflicts.some((c) => c.name === "Brutality II"));
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("propagates verified=false drift warnings and caps pool via maxCandidates with truncatedCandidates", async () => {
    const engineDir = createFixtureEngineDir();
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      const worker = createTransportWorkerAdapter(
        makeMockTransport(async (req) => {
          if (req.method === "list_skills") {
            return ok({
              id: req.id,
              durationMs: 1,
              result: {
                mainSocketGroup: 1,
                groups: [
                  {
                    index: 1,
                    enabled: true,
                    mainActiveSkill: 1,
                    gems: [
                      {
                        index: 1,
                        name: "Leap Slam",
                        skillId: "LeapSlamPlayer",
                        enabled: true,
                        support: false,
                      },
                    ],
                  },
                ],
              },
            });
          }
          if (req.method === "get_build_info") {
            return ok({ id: req.id, durationMs: 1, result: { treeVersion: "1_0" } });
          }
          if (req.method === "rank_supports") {
            return ok({
              id: req.id,
              durationMs: 5,
              result: {
                groupIndex: 1,
                metric: "dps",
                defaultGemLevel: 20,
                defaultGemQuality: 0,
                baseline: {
                  dpsKey: "CombinedDPS",
                  dps: 10000,
                  ehp: 20000,
                  spiritUnreserved: 100,
                  manaCost: 10,
                },
                postBaseline: {
                  dpsKey: "CombinedDPS",
                  dps: 10005,
                  ehp: 20000,
                  spiritUnreserved: 100,
                  manaCost: 10,
                },
                verified: false,
                drift: ["dps: 10000.000000 -> 10005.000000"],
                results: [],
                elapsedMs: 5,
              },
            });
          }
          return ok({ id: req.id, durationMs: 1, result: {} });
        }),
        { engineDir, caps: { supportRankKernel: true } },
      );

      const res = await rankBuildSupports(worker, { store, engineDir, maxCandidates: 2 });
      assert.equal(res.maxCandidates, 2);
      assert.ok(res.truncatedCandidates > 0);
      assert.equal(res.verified, false);
      assert.ok(res.warnings.some((w) => w.includes("truncated")));
      assert.ok(res.warnings.some((w) => w.includes("post-restore drift")));
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("rejects --replace targeting an active skill, disabled --group, and missing supportRankKernel capability", async () => {
    const engineDir = createFixtureEngineDir();
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      let rankCalls = 0;

      const noCapWorker = createTransportWorkerAdapter(
        makeMockTransport(async (req) => {
          rankCalls += 1;
          return ok({ id: req.id, durationMs: 1, result: {} });
        }),
        { engineDir, caps: { cowSnapshot: true, supportRankKernel: false } },
      );
      await assert.rejects(
        rankBuildSupports(noCapWorker, { store, engineDir }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-BRIDGE-ERROR" &&
          err.message.includes("supportRankKernel"),
      );
      assert.equal(rankCalls, 0);

      const worker = createTransportWorkerAdapter(
        makeMockTransport(async (req) => {
          if (req.method === "list_skills") {
            return ok({
              id: req.id,
              durationMs: 1,
              result: {
                mainSocketGroup: 1,
                groups: [
                  {
                    index: 1,
                    enabled: true,
                    mainActiveSkill: 1,
                    gems: [
                      {
                        index: 1,
                        name: "Leap Slam",
                        skillId: "LeapSlamPlayer",
                        enabled: true,
                        support: false,
                      },
                      {
                        index: 2,
                        name: "Brutality I",
                        skillId: "SupportBrutalityPlayer",
                        gemId: "Metadata/Items/Gems/SkillGemBrutalitySupport",
                        enabled: true,
                        support: true,
                      },
                    ],
                  },
                  {
                    index: 2,
                    enabled: false,
                    mainActiveSkill: 1,
                    gems: [
                      {
                        index: 1,
                        name: "Mace Strike",
                        skillId: "MaceStrikePlayer",
                        enabled: true,
                        support: false,
                      },
                    ],
                  },
                ],
              },
            });
          }
          if (req.method === "get_build_info") {
            return ok({ id: req.id, durationMs: 1, result: { treeVersion: "1_0" } });
          }
          if (req.method === "rank_supports") {
            rankCalls += 1;
          }
          return ok({ id: req.id, durationMs: 1, result: {} });
        }),
        { engineDir, caps: { supportRankKernel: true } },
      );

      await assert.rejects(
        rankBuildSupports(worker, { store, engineDir, replace: 1 }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.message.includes("only replace a support gem"),
      );
      await assert.rejects(
        rankBuildSupports(worker, { store, engineDir, group: 2 }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.message.includes("disabled"),
      );
      assert.equal(rankCalls, 0);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("blocks comma-separated multi-family supports via set intersection in both directions", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-multifamily-"));
    const skillsDir = path.join(dir, "Data", "Skills");
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "Data", "Gems.lua"),
      [
        "return {",
        '\t["Metadata/Items/Gems/SkillGemLeapSlam"] = { name = "Leap Slam", grantedEffectId = "LeapSlamPlayer", tags = { grants_active_skill = true, area = true }, gemType = "Attack", Tier = 7, naturalMaxLevel = 20 },',
        '\t["Metadata/Items/Gems/SkillGemDecaySupport"] = { name = "Decay", grantedEffectId = "SupportDecayPlayer", tags = { support = true }, gemType = "Support", Tier = 3 },',
        '\t["Metadata/Items/Gems/SkillGemMagnifiedArea"] = { name = "Magnified Area I", grantedEffectId = "SupportMagnifiedAreaPlayer", tags = { support = true }, gemType = "Support", gemFamily = "Increased Area of Effect", Tier = 1 },',
        '\t["Metadata/Items/Gems/SkillGemConcentratedEffect"] = { name = "Concentrated Effect", grantedEffectId = "SupportConcentratedEffectPlayer", tags = { support = true }, gemType = "Support", gemFamily = "Concentrated Area", Tier = 2 },',
        '\t["Metadata/Items/Gems/SkillGemExpanse"] = { name = "Expanse", grantedEffectId = "SupportExpansePlayer", tags = { support = true }, gemType = "Support", gemFamily = "Grants Cooldown, Increased Area of Effect", Tier = 2 },',
        '\t["Metadata/Items/Gems/SkillGemVoranasSiege"] = { name = "Vorana\'s Siege", grantedEffectId = "SupportVoranasSiegePlayer", tags = { support = true }, gemType = "Support", gemFamily = "Increased Area of Effect, Concentrated Area", Tier = 3 },',
        "}",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(skillsDir, "fixture.lua"),
      [
        "local skills = ...",
        'skills["LeapSlamPlayer"] = { name = "Leap Slam", skillTypes = { [SkillType.Area] = true, [SkillType.Hit] = true } }',
        'skills["SupportDecayPlayer"] = { name = "Decay", support = true, requireSkillTypes = { SkillType.Hit }, excludeSkillTypes = {}, addSkillTypes = {} }',
        'skills["SupportMagnifiedAreaPlayer"] = { name = "Magnified Area I", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
        'skills["SupportConcentratedEffectPlayer"] = { name = "Concentrated Effect", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
        'skills["SupportExpansePlayer"] = { name = "Expanse", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
        'skills["SupportVoranasSiegePlayer"] = { name = "Vorana\'s Siege", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
      ].join("\n"),
      "utf8",
    );
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir: dir });
      const makeWorkerWithSupport = (supGem: Readonly<Record<string, unknown>>) => {
        let evaluated: string[] = [];
        const worker = createTransportWorkerAdapter(
          makeMockTransport(async (req) => {
            if (req.method === "list_skills") {
              return ok({
                id: req.id,
                durationMs: 1,
                result: {
                  mainSocketGroup: 1,
                  groups: [
                    {
                      index: 1,
                      enabled: true,
                      mainActiveSkill: 1,
                      gems: [
                        {
                          index: 1,
                          name: "Leap Slam",
                          skillId: "LeapSlamPlayer",
                          enabled: true,
                          support: false,
                        },
                        supGem,
                      ],
                    },
                  ],
                },
              });
            }
            if (req.method === "get_build_info") {
              return ok({ id: req.id, durationMs: 1, result: { treeVersion: "1_0" } });
            }
            if (req.method === "rank_supports") {
              const rawCands = Array.isArray(req.params?.candidates) ? req.params.candidates : [];
              evaluated = rawCands.map((c) =>
                typeof c === "object" && c !== null && "name" in c ? String(c.name) : "",
              );
              return ok({
                id: req.id,
                durationMs: 2,
                result: {
                  groupIndex: 1,
                  metric: "dps",
                  defaultGemLevel: 1,
                  defaultGemQuality: 0,
                  baseline: {
                    dpsKey: "CombinedDPS",
                    dps: 1000,
                    ehp: 1000,
                    spiritUnreserved: 100,
                    manaCost: 10,
                  },
                  postBaseline: {
                    dpsKey: "CombinedDPS",
                    dps: 1000,
                    ehp: 1000,
                    spiritUnreserved: 100,
                    manaCost: 10,
                  },
                  verified: true,
                  drift: [],
                  results: evaluated.map(makeEvalRow),
                  elapsedMs: 2,
                },
              });
            }
            return ok({ id: req.id, durationMs: 1, result: {} });
          }),
          { engineDir: dir, caps: { supportRankKernel: true } },
        );
        return { worker, getEvaluated: () => evaluated };
      };

      // Direction A: Magnified Area I equipped -> blocks Expanse and Vorana's Siege, allows Concentrated Effect
      const dirA = makeWorkerWithSupport({
        index: 2,
        name: "Magnified Area I",
        skillId: "SupportMagnifiedAreaPlayer",
        gemId: "Metadata/Items/Gems/SkillGemMagnifiedArea",
        enabled: true,
        support: true,
      });
      const resA = await rankBuildSupports(dirA.worker, { store, engineDir: dir });
      assert.ok(
        resA.skippedConflicts.some(
          (c) => c.name === "Expanse" && c.reason === "same_group_family_conflict",
        ),
      );
      assert.ok(
        resA.skippedConflicts.some(
          (c) => c.name === "Vorana's Siege" && c.reason === "same_group_family_conflict",
        ),
      );
      assert.ok(dirA.getEvaluated().includes("Concentrated Effect"));

      // Direction B: Vorana's Siege equipped -> blocks Magnified Area I, Expanse, and Concentrated Effect
      const dirB = makeWorkerWithSupport({
        index: 2,
        name: "Vorana's Siege",
        skillId: "SupportVoranasSiegePlayer",
        gemId: "Metadata/Items/Gems/SkillGemVoranasSiege",
        enabled: true,
        support: true,
      });
      const resB = await rankBuildSupports(dirB.worker, { store, engineDir: dir });
      for (const blocked of ["Magnified Area I", "Expanse", "Concentrated Effect"]) {
        assert.ok(
          resB.skippedConflicts.some(
            (c) => c.name === blocked && c.reason === "same_group_family_conflict",
          ),
          `Expected ${blocked} to conflict with multi-family Vorana's Siege`,
        );
      }
      assert.deepEqual(dirB.getEvaluated(), ["Decay"]);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reserves >=75% quota for high-tier normal supports over Lineage gems when truncated and discloses all-zero EHP gain", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-quota-zeroehp-"));
    const skillsDir = path.join(dir, "Data", "Skills");
    fs.mkdirSync(skillsDir, { recursive: true });

    const gemLines = [
      "return {",
      '\t["Metadata/Items/Gems/SkillGemLeapSlam"] = { name = "Leap Slam", grantedEffectId = "LeapSlamPlayer", tags = { grants_active_skill = true, area = true }, gemType = "Attack", Tier = 7, naturalMaxLevel = 20 },',
      '\t["Metadata/Items/Gems/SkillGemDecaySupport"] = { name = "Decay", grantedEffectId = "SupportDecayPlayer", tags = { support = true }, gemType = "Support", Tier = 1 },',
    ];
    const skillLines = [
      "local skills = ...",
      'skills["LeapSlamPlayer"] = { name = "Leap Slam", skillTypes = { [SkillType.Area] = true, [SkillType.Hit] = true } }',
      'skills["SupportDecayPlayer"] = { name = "Decay", support = true, requireSkillTypes = { SkillType.Hit }, excludeSkillTypes = {}, addSkillTypes = {} }',
    ];

    // 35 Lineage supports
    for (let i = 1; i <= 35; i += 1) {
      const id = String(i).padStart(2, "0");
      gemLines.push(
        `\t["Metadata/Items/Gems/SkillGemLineage${id}"] = { name = "Lineage Sup ${id}", grantedEffectId = "SupportLineage${id}", tags = { support = true, lineage = true }, gemType = "Support", Tier = 0 },`,
      );
      skillLines.push(
        `skills["SupportLineage${id}"] = { name = "Lineage Sup ${id}", support = true, isLineage = true, requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {} }`,
      );
    }
    // 30 Normal supports (10x Tier 3, 10x Tier 2, 10x Tier 1)
    for (let i = 1; i <= 30; i += 1) {
      const id = String(i).padStart(2, "0");
      const tier = i <= 10 ? 3 : i <= 20 ? 2 : 1;
      gemLines.push(
        `\t["Metadata/Items/Gems/SkillGemNormal${id}"] = { name = "Normal Sup ${id}", grantedEffectId = "SupportNormal${id}", tags = { support = true }, gemType = "Support", Tier = ${tier} },`,
      );
      skillLines.push(
        `skills["SupportNormal${id}"] = { name = "Normal Sup ${id}", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }`,
      );
    }
    gemLines.push("}");

    fs.writeFileSync(path.join(dir, "Data", "Gems.lua"), gemLines.join("\n"), "utf8");
    fs.writeFileSync(path.join(skillsDir, "fixture.lua"), skillLines.join("\n"), "utf8");
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir: dir });
      let seenNames: string[] = [];
      const worker = createTransportWorkerAdapter(
        makeMockTransport(async (req) => {
          if (req.method === "list_skills") {
            return ok({
              id: req.id,
              durationMs: 1,
              result: {
                mainSocketGroup: 1,
                groups: [
                  {
                    index: 1,
                    enabled: true,
                    mainActiveSkill: 1,
                    gems: [
                      {
                        index: 1,
                        name: "Leap Slam",
                        skillId: "LeapSlamPlayer",
                        enabled: true,
                        support: false,
                      },
                    ],
                  },
                ],
              },
            });
          }
          if (req.method === "get_build_info") {
            return ok({ id: req.id, durationMs: 1, result: { treeVersion: "1_0" } });
          }
          if (req.method === "rank_supports") {
            const rawCands = Array.isArray(req.params?.candidates) ? req.params.candidates : [];
            seenNames = rawCands.map((c) =>
              typeof c === "object" && c !== null && "name" in c ? String(c.name) : "",
            );
            return ok({
              id: req.id,
              durationMs: 5,
              result: {
                groupIndex: 1,
                metric: req.params?.metric,
                defaultGemLevel: 20,
                defaultGemQuality: 0,
                baseline: {
                  dpsKey: "CombinedDPS",
                  dps: 10000,
                  ehp: 20000,
                  spiritUnreserved: 100,
                  manaCost: 10,
                },
                postBaseline: {
                  dpsKey: "CombinedDPS",
                  dps: 10000,
                  ehp: 20000,
                  spiritUnreserved: 100,
                  manaCost: 10,
                },
                verified: true,
                drift: [],
                results: seenNames.map((name, idx) => ({
                  name,
                  grantedEffectId: `Id_${idx}`,
                  level: 20,
                  quality: 0,
                  effective: true,
                  dps: 10000 + (idx + 1) * 100,
                  dpsDelta: (idx + 1) * 100,
                  dpsPct: idx + 1,
                  ehp: 20000,
                  ehpDelta: 0,
                  ehpPct: 0,
                  spiritDelta: 0,
                  spiritUnreservedAfter: 100,
                  manaCostAfter: 10,
                  manaCostDelta: 0,
                })),
                elapsedMs: 5,
              },
            });
          }
          return ok({ id: req.id, durationMs: 1, result: {} });
        }),
        { engineDir: dir, caps: { supportRankKernel: true } },
      );

      const res = await rankBuildSupports(worker, {
        store,
        engineDir: dir,
        rank: "ehp",
        maxCandidates: 40,
        top: 5,
      });

      assert.equal(res.totalEligibleCandidateCount, 66);
      assert.equal(res.evaluatedCandidateCount, 40);
      assert.equal(res.truncated, true);
      assert.equal(res.truncatedCandidates, 26);

      const evaluatedNormals = seenNames.filter((n) => !n.startsWith("Lineage Sup "));
      const evaluatedLineages = seenNames.filter((n) => n.startsWith("Lineage Sup "));
      assert.ok(
        evaluatedNormals.length >= 30,
        `Expected >=30 normal supports (75% of 40), got ${evaluatedNormals.length}`,
      );
      assert.equal(evaluatedLineages.length, 40 - evaluatedNormals.length);
      for (let i = 1; i <= 20; i += 1) {
        const expectedHighTier = `Normal Sup ${String(i).padStart(2, "0")}`;
        assert.ok(
          seenNames.includes(expectedHighTier),
          `High-tier normal support ${expectedHighTier} must not be crowded out by Lineage gems`,
        );
      }

      assert.equal(res.metricHasPositiveDelta, false);
      assert.equal(res.allZeroTargetMetric, true);
      assert.ok(
        res.warnings.some((w) => w.includes("No evaluated support improved EHP")),
        `Expected zero-EHP disclosure warning, got: ${JSON.stringify(res.warnings)}`,
      );
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
