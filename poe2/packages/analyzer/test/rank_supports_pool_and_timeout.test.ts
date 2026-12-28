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
import { MAX_GEM_QUALITY } from "@pob4agents/schema";
import { rankBuildSupports } from "../src/supports/rank_supports.js";
import { createTransportWorkerAdapter } from "../src/worker_adapter.js";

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

function createRelevanceFixtureEngineDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-relevance-"));
  const skillsDir = path.join(dir, "Data", "Skills");
  fs.mkdirSync(skillsDir, { recursive: true });

  const gemLines = [
    "return {",
    '\t["Metadata/Items/Gems/SkillGemLeapSlam"] = { name = "Leap Slam", grantedEffectId = "LeapSlamPlayer", tags = { grants_active_skill = true, attack = true, melee = true, slam = true, area = true }, gemType = "Attack", Tier = 7, naturalMaxLevel = 20 },',
    '\t["Metadata/Items/Gems/SkillGemZephyrSlam"] = { name = "Zephyr Slam Fury", grantedEffectId = "SupportZephyrSlam", tags = { support = true, melee = true, slam = true }, gemType = "Support", Tier = 1 },',
    '\t["Metadata/Items/Gems/SkillGemYokeMelee"] = { name = "Yoke of Melee", grantedEffectId = "SupportYokeMelee", tags = { support = true, melee = true, area = true }, gemType = "Support", Tier = 2 },',
    '\t["Metadata/Items/Gems/SkillGemXericArea"] = { name = "Xeric Area Crush", grantedEffectId = "SupportXericArea", tags = { support = true, area = true }, gemType = "Support", Tier = 1 },',
  ];
  const skillLines = [
    "local skills = ...",
    'skills["LeapSlamPlayer"] = { name = "Leap Slam", skillTypes = { [SkillType.Attack] = true, [SkillType.Melee] = true, [SkillType.Slam] = true, [SkillType.Area] = true, [SkillType.Hit] = true } }',
    'skills["SupportZephyrSlam"] = { name = "Zephyr Slam Fury", support = true, requireSkillTypes = { SkillType.Slam, SkillType.Melee, SkillType.AND }, excludeSkillTypes = {}, addSkillTypes = {} }',
    'skills["SupportYokeMelee"] = { name = "Yoke of Melee", support = true, requireSkillTypes = { SkillType.Melee, SkillType.Area, SkillType.AND }, excludeSkillTypes = {}, addSkillTypes = {} }',
    'skills["SupportXericArea"] = { name = "Xeric Area Crush", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
  ];

  // Unconstrained high-tier supports starting with "A" that would crowd out Z/Y/X under alphabetical truncation
  for (let i = 1; i <= 8; i += 1) {
    const id = String(i).padStart(2, "0");
    gemLines.push(
      `\t["Metadata/Items/Gems/SkillGemAegisUtil${id}"] = { name = "Aegis Utility ${id}", grantedEffectId = "SupportAegisUtil${id}", tags = { support = true }, gemType = "Support", Tier = 3 },`,
    );
    skillLines.push(
      `skills["SupportAegisUtil${id}"] = { name = "Aegis Utility ${id}", support = true, requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {} }`,
    );
  }

  // Broad Hit-only supports starting with "B" (lower specificity than Slam/Melee/Area)
  for (let i = 1; i <= 5; i += 1) {
    const id = String(i).padStart(2, "0");
    gemLines.push(
      `\t["Metadata/Items/Gems/SkillGemBroadHit${id}"] = { name = "Broad Hit ${id}", grantedEffectId = "SupportBroadHit${id}", tags = { support = true }, gemType = "Support", Tier = 3 },`,
    );
    skillLines.push(
      `skills["SupportBroadHit${id}"] = { name = "Broad Hit ${id}", support = true, requireSkillTypes = { SkillType.Hit }, excludeSkillTypes = {}, addSkillTypes = {} }`,
    );
  }

  gemLines.push("}");
  fs.writeFileSync(path.join(dir, "Data", "Gems.lua"), gemLines.join("\n"), "utf8");
  fs.writeFileSync(path.join(skillsDir, "fixture.lua"), skillLines.join("\n"), "utf8");
  return dir;
}

/** `list_skills` answer for a build whose main group holds only the fixture's Leap Slam. */
const LEAP_SLAM_SKILLS = {
  mainSocketGroup: 1,
  groups: [
    {
      index: 1,
      enabled: true,
      mainActiveSkill: 1,
      gems: [
        { index: 1, name: "Leap Slam", skillId: "LeapSlamPlayer", enabled: true, support: false },
      ],
    },
  ],
};

describe("rankBuildSupports tag relevance pre-ranking and RPC timeout passthrough", () => {
  it("prioritizes high-relevance Z/Y/X-named supports over A/B-named generic supports when truncated", async () => {
    const engineDir = createRelevanceFixtureEngineDir();
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      let evaluatedNames: string[] = [];
      const seenTimeouts: Array<number | undefined> = [];

      const worker = createTransportWorkerAdapter(
        makeMockTransport(async (req) => {
          if (req.method === "list_skills") {
            return ok({ id: req.id, durationMs: 1, result: LEAP_SLAM_SKILLS });
          }
          if (req.method === "get_build_info") {
            return ok({ id: req.id, durationMs: 1, result: { treeVersion: "1_0" } });
          }
          if (req.method === "rank_supports") {
            seenTimeouts.push(req.timeoutMs);
            const rawCands = Array.isArray(req.params?.candidates) ? req.params.candidates : [];
            evaluatedNames = rawCands.map((c) =>
              typeof c === "object" && c !== null && "name" in c ? String(c.name) : "",
            );
            return ok({
              id: req.id,
              durationMs: 4,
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
                  dps: 10000,
                  ehp: 20000,
                  spiritUnreserved: 100,
                  manaCost: 10,
                },
                verified: true,
                drift: [],
                results: evaluatedNames.map((name, idx) => ({
                  name,
                  grantedEffectId: `Id_${idx}`,
                  level: 20,
                  quality: 0,
                  effective: true,
                  dps: 11000,
                  dpsDelta: 1000,
                  dpsPct: 10,
                  ehp: 20000,
                  ehpDelta: 0,
                  ehpPct: 0,
                  spiritDelta: 0,
                  spiritUnreservedAfter: 100,
                  manaCostAfter: 10,
                  manaCostDelta: 0,
                })),
                elapsedMs: 4,
              },
            });
          }
          return ok({ id: req.id, durationMs: 1, result: {} });
        }),
        { engineDir, caps: { supportRankKernel: true } },
      );

      const res = await rankBuildSupports(worker, {
        store,
        engineDir,
        maxCandidates: 5,
        top: 5,
      });

      assert.equal(res.evaluatedCandidateCount, 5);
      assert.equal(res.truncated, true);
      assert.equal(res.truncatedCandidates, 11);

      // Z, Y, and X tag-matched supports must beat all A-prefixed unconstrained & B-prefixed Hit-only supports
      assert.equal(evaluatedNames.includes("Zephyr Slam Fury"), true);
      assert.equal(evaluatedNames.includes("Yoke of Melee"), true);
      assert.equal(evaluatedNames.includes("Xeric Area Crush"), true);
      // Remaining 2 slots go to broad Hit supports (score 1) before unconstrained Aegis Utility (score 0)
      assert.deepEqual(evaluatedNames.slice(3), ["Broad Hit 01", "Broad Hit 02"]);
      assert.equal(
        evaluatedNames.some((n) => n.startsWith("Aegis Utility")),
        false,
      );

      // Default timeoutMs (120_000) is explicitly passed to the rank_supports RPC
      assert.deepEqual(seenTimeouts, [120_000]);

      // Explicit bounded timeoutMs is forwarded verbatim
      await rankBuildSupports(worker, {
        store,
        engineDir,
        maxCandidates: 5,
        timeoutMs: 90_000,
      });
      assert.deepEqual(seenTimeouts, [120_000, 90_000]);

      // Out-of-bounds / non-integer timeoutMs fails fast before invoking worker
      for (const badTimeout of [0, -100, 300_001, 1.5, Number.NaN]) {
        await assert.rejects(
          rankBuildSupports(worker, { store, engineDir, timeoutMs: badTimeout }),
          (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
        );
      }
      assert.equal(seenTimeouts.length, 2);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("forwards a gem quality at MAX_GEM_QUALITY and refuses the next value before any RPC", async () => {
    const engineDir = createRelevanceFixtureEngineDir();
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      const seenQualities: unknown[] = [];
      let rpcCount = 0;
      const worker = createTransportWorkerAdapter(
        makeMockTransport(async (req) => {
          rpcCount += 1;
          if (req.method === "list_skills") {
            return ok({ id: req.id, durationMs: 1, result: LEAP_SLAM_SKILLS });
          }
          if (req.method === "rank_supports") {
            seenQualities.push(req.params?.gemQuality);
          }
          return ok({ id: req.id, durationMs: 1, result: {} });
        }),
        { engineDir, caps: { supportRankKernel: true } },
      );

      const res = await rankBuildSupports(worker, {
        store,
        engineDir,
        gemQuality: MAX_GEM_QUALITY,
      });
      assert.deepEqual(seenQualities, [MAX_GEM_QUALITY]);
      assert.equal(res.defaultGemQuality, MAX_GEM_QUALITY);

      const rpcCountBefore = rpcCount;
      for (const badQuality of [MAX_GEM_QUALITY + 1, -1, 1.5]) {
        await assert.rejects(
          rankBuildSupports(worker, { store, engineDir, gemQuality: badQuality }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-ARGS" &&
            err.message.includes(
              `--gem-quality' must be an integer between 0 and ${MAX_GEM_QUALITY}`,
            ),
        );
      }
      assert.equal(rpcCount, rpcCountBefore);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("ignores forbidden prototype-pollution shadow names (__proto__, constructor, prototype) in inline shadowResults", async () => {
    const engineDir = createRelevanceFixtureEngineDir();
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      const worker = createTransportWorkerAdapter(
        makeMockTransport(async (req) => {
          if (req.method === "list_skills") {
            return ok({ id: req.id, durationMs: 1, result: LEAP_SLAM_SKILLS });
          }
          if (req.method === "get_build_info") {
            return ok({ id: req.id, durationMs: 1, result: { treeVersion: "1_0" } });
          }
          if (req.method === "rank_supports") {
            const base = {
              dpsKey: "CombinedDPS",
              dps: 10000,
              ehp: 20000,
              spiritUnreserved: 100,
              manaCost: 10,
            };
            const row = {
              name: "Zephyr Slam Fury",
              gemId: "Metadata/Items/Gems/SupportGemZephyrSlamFury",
              grantedEffectId: "SupportZephyrSlamFuryPlayer",
              applied: true,
              effective: true,
              dps: 11200,
              deltaDps: 1200,
              dpsPct: 12,
              ehp: 20000,
              deltaEhp: 0,
              ehpPct: 0,
              spiritUnreserved: 100,
              spiritDelta: 0,
              manaCost: 12,
              manaCostDelta: 2,
            };
            const shadowResults: Record<string, unknown> = {};
            for (const key of ["__proto__", "constructor", "prototype", "SHADOW_BOSS"]) {
              Object.defineProperty(shadowResults, key, {
                value: { baseline: base, results: [row] },
                enumerable: true,
                writable: true,
                configurable: true,
              });
            }
            return ok({
              id: req.id,
              durationMs: 5,
              result: {
                groupIndex: 1,
                metric: "dps",
                defaultGemLevel: 20,
                defaultGemQuality: 0,
                baseline: base,
                postBaseline: base,
                verified: true,
                drift: [],
                results: [row],
                shadowResults,
                elapsedMs: 5,
              },
            });
          }
          return ok({ id: req.id, durationMs: 1, result: {} });
        }),
        { engineDir, caps: { supportRankKernel: true, supportRankShadows: true } },
      );

      const res = await rankBuildSupports(worker, {
        store,
        engineDir,
        shadowConfigs: [{ name: "SHADOW_BOSS", configOverrides: { enemyIsBoss: "Pinnacle" } }],
      });
      assert.ok(res.shadowResults !== undefined);
      const sr = res.shadowResults ?? {};
      assert.equal(Object.hasOwn(sr, "__proto__"), false);
      assert.equal(Object.hasOwn(sr, "constructor"), false);
      assert.equal(Object.hasOwn(sr, "prototype"), false);
      assert.equal(Object.hasOwn(sr, "SHADOW_BOSS"), true);
      assert.equal(Object.hasOwn(Object.prototype, "baseline"), false);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });
});
