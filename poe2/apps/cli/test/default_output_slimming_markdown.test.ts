// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { slimStandaloneAuditResult } from "@pob4agents/analyzer/slim";
import { GAME_ID, isRecord, isUnknownArray, PACKAGE_VERSION } from "@pob4agents/core";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { slimSkillsRpcPayload } from "../src/daemon/handlers/audit_skills_slim.js";
import {
  slimTreePlanPayload,
  slimTreePruneLivePayload,
} from "../src/daemon/handlers/tree_display_slim.js";
import { writeDaemonState } from "../src/daemon/runtime.js";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function buildLargeAuditPayloadForDiagnose() {
  const redTextGate = { required: true as const, coreCount: 2, gateKey: "gate-diag-01" };
  const capRes = {
    final: 75,
    total: 95,
    cap: 75,
    overcapBuffer: 20,
    capped: true,
    status: "capped_with_buffer" as const,
  };
  const mkRed = (tier: "core_suspect" | "impactful", slot: string, line: string) => ({
    kind: "unparsed_red_text" as const,
    tier,
    sourceKind: "rare_or_magic_item" as const,
    slot,
    sourceName: slot,
    line,
    affectedDimensions: ["dps" as const],
    directionHint: "likely_understated" as const,
    impactSummary: "Impact",
  });
  return {
    ok: true as const,
    game: "poe2" as const,
    pob2Version: "0.26.0",
    gamePatch: "1.0.0",
    versionStamp: {
      pob2Version: "0.26.0",
      gamePatch: "1.0.0",
      targetGamePatch: "1.0.0",
      treeVersion: "1_0",
      patchMismatch: false,
      reviewStatus: "ok" as const,
    },
    redTextGate,
    resistances: {
      policy: "cap_plus_overcap_buffer_no_equalization" as const,
      overcapTargetPct: 15,
      allElementalCapped: true,
      elements: {
        Fire: capRes,
        Cold: capRes,
        Lightning: capRes,
        Chaos: {
          final: 40,
          total: 40,
          cap: 75,
          overcapBuffer: 0,
          capped: false,
          status: "healthy" as const,
        },
      },
      issues: [],
    },
    resOverride: { matches: [], affectedElements: [], affectedSlots: [], warnings: [] },
    dehydration: {
      baselineMode: "asLoaded",
      scenarios: { asLoaded: { dps: 1000 }, PinnacleSustained: { dps: 800 } },
    },
    conversion: {},
    tabulateAttribution: [],
    armour: {},
    deflection: {},
    block: {},
    esChaosCi: { isCI: false, chaosImmune: false, energyShield: 1200, chaosResist: 40 },
    pinnacleBuildup: {},
    crossbow: null,
    spirit: {},
    charmBloat: {},
    bondedRunes: {},
    weaponSetSwapAudit: { ws2Empty: true },
    unsupportedMods: {
      totalRawCount: 16,
      filteredLowNoiseCount: 0,
      filteredByRule: { qol: 0, comment: 0, zero: 0, duplicate: 0, comboConsumed: 0 },
      lowRelevanceCount: 0,
      gate: redTextGate,
      coreSuspects: [
        mkRed("core_suspect", "Weapon 1", "Core mod 1"),
        mkRed("core_suspect", "Amulet", "Core mod 2"),
      ],
      impactful: Array.from({ length: 14 }, (_, i) =>
        mkRed("impactful", `Ring ${i + 1}`, `Impactful line #${i + 1}`),
      ),
      confirmPrompts: [],
      guardrailNotice: "Red text guardrail notice",
    },
    cookbookNotes: [],
    dirtyConfig: { dirtyEntries: [], hiddenActiveCount: 0, inflationToggleCount: 0 },
    paddingEhpSupports: [],
    questRewards: {
      source: "QuestRewards.lua" as const,
      skipped: false,
      checkedCount: 6,
      missedRewards: Array.from({ length: 4 }, (_, i) => ({
        key: `quest_${i + 1}`,
        act: "Act 1",
        label: `Quest ${i + 1}`,
        kind: "boolean" as const,
        category: i === 0 ? ("skill_points" as const) : ("resistance" as const),
      })),
      missingSpiritTotal: 0,
      missingSkillPointsTotal: 2,
      missingResists: {},
      missedLogbookBoons: [
        {
          key: "boon_1",
          act: "Logbook",
          label: "Boon 1",
          kind: "boolean" as const,
          category: "resistance" as const,
        },
        {
          key: "boon_2",
          act: "Logbook",
          label: "Boon 2",
          kind: "boolean" as const,
          category: "spirit" as const,
        },
      ],
      catalystJewelGuard: "Breach Catalysts apply to jewellery only.",
    },
    lineageSupports: {
      conflicts: [],
      lineageGemsUsed: [],
      standardSupportsRepeatedAcrossGroupsAllowed: true as const,
    },
    manaSustainability: {
      skillName: "Spark",
      baseLevel: 20,
      unreservedMana: 600,
      sustainedRecoveryPerSec: 80,
      probeMode: "analytical_curve" as const,
      firstOomLevelDelta: 2,
      maxSustainableLevelDelta: 1,
      curve: Array.from({ length: 5 }, (_, i) => ({
        levelDelta: i,
        skillLevel: 20 + i,
        manaCost: 50 + i * 15,
        castsPerSec: 2,
        manaPerSec: 100 + i * 30,
        sustainedRecoveryPerSec: 80,
        netDrainPerSec: 20 + i * 30,
        timeToOomSec: i >= 2 ? 10 : null,
        sustainable: i < 2,
        status: i >= 2 ? ("warning_oom" as const) : ("sustainable" as const),
      })),
    },
    qualityBreakpoints: {
      gemsInspected: 0,
      breakpoints: [],
      catalogRuleCount: 0,
      dynamicRuleCount: 0,
      catalogSource: "builtin_fallback" as const,
    },
    incursionLimbs: {
      equippedLimbs: [],
      hasEquippedLimbs: false,
      dehydrated: false,
      baselineDps: 1000,
      dpsWithoutLimbs: 1000,
      dpsDependencyPct: 0,
      baselineEhp: 5000,
      ehpWithoutLimbs: 5000,
      ehpDependencyPct: 0,
      resistsDropOnDeath: {},
      attrBrickOnDeath: [],
      lostOnDeathWarning: null,
    },
    engineDiagnostics: {},
    findings: Array.from({ length: 20 }, (_, i) => ({
      severity: i < 2 ? ("critical" as const) : i < 8 ? ("warning" as const) : ("info" as const),
      category: `cat_${i + 1}`,
      message: `Finding #${i + 1}`,
    })),
    warnings: ["[RED-TEXT-GATE] keep warning"],
  };
}

function buildMockPruneAndPlanPayloads() {
  const mkRow = (prefix: string, i: number, prot: boolean) => ({
    nodeId: (prot ? 200 : 100) + i,
    name: `${prefix} ${i}`,
    label: `${prefix} ${i}`,
    nodeIds: [(prot ? 200 : 100) + i],
    pointsFreed: 1,
    dpsPct: prot ? -15 : -0.1,
    ehpPct: prot ? -10 : 0,
    goldRespecCost: 1000,
    priorityTier: prot ? "protected" : "dead_twig",
    ...(prot ? { protectionTag: "[CORE]" } : {}),
    guardrails: { safe: !prot, violations: prot ? ["High DPS loss"] : [] },
  });
  const safeRows = Array.from({ length: 15 }, (_, i) => mkRow("SafeTwig", i + 1, false));
  const protRows = Array.from({ length: 11 }, (_, i) => mkRow("ProtectedCore", i + 1, true));
  const pruneFull = {
    ok: true,
    game: GAME_ID,
    mode: "prune",
    metric: "CombinedDPS",
    safeCount: safeRows.length,
    safeTotalCount: safeRows.length,
    protectedCount: protRows.length,
    protectedTotalCount: protRows.length,
    safeCandidates: safeRows,
    protectedCandidates: protRows,
    candidates: safeRows,
  };
  const planFull = {
    ok: true,
    game: GAME_ID,
    mode: "plan",
    metric: "CombinedDPS",
    dpsKey: "CombinedDPS",
    baseDps: 100000,
    baseEhp: 50000,
    allocatedCount: 95,
    prune: {
      safeTotalCount: safeRows.length,
      protectedTotalCount: protRows.length,
      safe: safeRows.slice(0, 10),
      protected: protRows.slice(0, 9),
    },
  };
  return { pruneFull, planFull };
}

function buildMockSkillsPayloadWithSkill10ExternalQuality() {
  return {
    ok: true,
    game: GAME_ID,
    mainSocketGroup: 1,
    groups: Array.from({ length: 14 }, (_, i) => ({
      index: i + 1,
      label: `Skill ${i + 1}`,
      enabled: true,
      gems: [{ name: `Skill ${i + 1}`, level: 20, quality: 20, enabled: true }],
    })),
    activeSkillDetails: Array.from({ length: 14 }, (_, i) => ({
      groupIndex: i + 1,
      name: `Skill ${i + 1}`,
      level: 20,
      gemQuality: 20,
      ...(i === 9
        ? {
            effectiveQuality: 28,
            externalQualitySources: ["[Skill10Spillover] +8% Quality from Gem Studded"],
          }
        : {}),
    })),
  };
}

async function startStubRpcDaemon(
  runtimeDir: string,
  handler: (action: string, params: Readonly<Record<string, unknown>>) => Record<string, unknown>,
): Promise<{ readonly stop: () => Promise<void> }> {
  const token = "stub-token-r2-markdown";
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          game: GAME_ID,
          pid: process.pid,
          protocol: DAEMON_PROTOCOL_VERSION,
          cli_version: PACKAGE_VERSION,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/rpc") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const action = isRecord(parsed) && typeof parsed.action === "string" ? parsed.action : "";
        const params = isRecord(parsed) && isRecord(parsed.params) ? parsed.params : {};
        const result = handler(action, params);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, game: GAME_ID, result }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = addr !== null && typeof addr === "object" ? addr.port : 0;
  writeDaemonState(runtimeDir, {
    game: GAME_ID,
    pid: process.pid,
    host: "127.0.0.1",
    port,
    token,
    started_at: new Date().toISOString(),
    pob_dir: runtimeDir,
    protocol: DAEMON_PROTOCOL_VERSION,
    cli_version: PACKAGE_VERSION,
  });
  return {
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("Markdown ground-truth totals, skill #10 externalQualitySources spillover, and --limit vs --full symmetry", () => {
  it("fetches full RPC ground truth for diagnose & skills Markdown while keeping --json compact and aligns --limit vs --full protected caps", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-md-r2-"));
    const fullAudit = buildLargeAuditPayloadForDiagnose();
    const skillsFull = buildMockSkillsPayloadWithSkill10ExternalQuality();
    const { pruneFull, planFull } = buildMockPruneAndPlanPayloads();
    const seenRpcFull: Array<{ readonly action: string; readonly full: boolean }> = [];

    const stub = await startStubRpcDaemon(tmpDir, (action, params) => {
      const full = params.full === true;
      seenRpcFull.push({ action, full });
      if (action === "diagnose") {
        const audit = slimStandaloneAuditResult(fullAudit, {
          full,
          allRed: params.all_red === true,
        });
        const truncatedCount = typeof audit.truncatedCount === "number" ? audit.truncatedCount : 0;
        return {
          ok: true,
          game: GAME_ID,
          redTextGate: fullAudit.redTextGate,
          summary: {
            ok: true,
            game: GAME_ID,
            build: { className: "Witch", ascendClassName: "Blood Mage", level: 95 },
            primaryDpsKey: "CombinedDPS",
            primaryDps: 100000,
            totalEhp: 50000,
            life: 3000,
            spirit: 100,
          },
          audit,
          findings: audit.findings,
          warnings: fullAudit.warnings,
          ...(truncatedCount > 0 ? { truncatedCount } : {}),
        };
      }
      if (action === "skills") {
        return slimSkillsRpcPayload(skillsFull, { full });
      }
      if (action === "tree_optimize" && params.mode === "prune") {
        return slimTreePruneLivePayload(pruneFull, {
          full,
          hasExplicitLimit: params.limit !== undefined,
        });
      }
      if (action === "tree_optimize" && params.mode === "plan") {
        return slimTreePlanPayload(planFull, {
          full,
          hasExplicitLimit: params.limit !== undefined,
        });
      }
      return { ok: true, game: GAME_ID };
    });

    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const cliOpts = { runtimeDir: tmpDir, env };

      // 1. P2: diagnose Markdown gets full ground truth (20 / 14 / 其余 9 / 4), while --json stays slim!
      const diagMd = await captureCli(["diagnose"], {
        ...cliOpts,
        env: { ...env, POB2_LANG: "zh-CN" },
      });
      assert.equal(diagMd.code, 0, diagMd.stderr);
      assert.ok(diagMd.stdout.includes("Findings: 20"), diagMd.stdout);
      assert.ok(diagMd.stdout.includes("中度影响: **14**"), diagMd.stdout);
      assert.ok(diagMd.stdout.includes("其余 9 条中度红字"), diagMd.stdout);
      assert.ok(diagMd.stdout.includes("Missed campaign quest rewards: 4"), diagMd.stdout);

      const diagJsonSlim = await captureCli(["diagnose", "--json"], cliOpts);
      assert.equal(diagJsonSlim.code, 0, diagJsonSlim.stderr);
      const djSlim = parseJsonObj(diagJsonSlim.stdout);
      assert.equal(isUnknownArray(djSlim.findings) ? djSlim.findings.length : 0, 12);
      assert.equal(djSlim.truncatedCount, 23);
      assert.deepEqual(
        seenRpcFull.filter((e) => e.action === "diagnose").map((e) => e.full),
        [true, false],
      );

      // 2. P3-2: skills Markdown preserves externalQualitySources on skill #10 (> JSON cap 8)!
      const skJsonSlim = await captureCli(["skills", "--json"], cliOpts);
      assert.equal(skJsonSlim.code, 0, skJsonSlim.stderr);
      const skSlimObj = parseJsonObj(skJsonSlim.stdout);
      assert.equal(
        isUnknownArray(skSlimObj.activeSkillDetails) ? skSlimObj.activeSkillDetails.length : 0,
        8,
      );
      assert.equal(skSlimObj.truncatedCount, 6);
      assert.equal(skJsonSlim.stdout.includes("Skill10Spillover"), false);

      const skMd = await captureCli(["skills"], cliOpts);
      assert.equal(skMd.code, 0, skMd.stderr);
      assert.ok(
        skMd.stdout.includes("8 more active skill detail(s) omitted") ||
          skMd.stdout.includes("其余 8 条主动技能详情已省略"),
        skMd.stdout,
      );
      assert.ok(skMd.stdout.includes("#### External Quality Sources"), skMd.stdout);
      assert.ok(
        skMd.stdout.includes("[Skill10Spillover] +8% Quality from Gem Studded"),
        skMd.stdout,
      );

      // 3. P3-4: explicit --limit uncaps safe/section rows while keeping protected capped until --full
      const prLimitMd = await captureCli(["tree", "prune", "--limit", "15"], cliOpts);
      assert.equal(prLimitMd.code, 0, prLimitMd.stderr);
      assert.ok(prLimitMd.stdout.includes("15 safe candidate(s)"), prLimitMd.stdout);
      assert.ok(prLimitMd.stdout.includes("showing 8 of 11"), prLimitMd.stdout);
      const prFullMd = await captureCli(["tree", "prune", "--full"], cliOpts);
      assert.equal(prFullMd.code, 0, prFullMd.stderr);
      assert.ok(prFullMd.stdout.includes("Protected Branches (11,"), prFullMd.stdout);

      const plLimitMd = await captureCli(["tree", "plan", "--limit", "10"], cliOpts);
      assert.equal(plLimitMd.code, 0, plLimitMd.stderr);
      assert.ok(plLimitMd.stdout.includes("10/15 safe, 4/11 protected"), plLimitMd.stdout);
      const plFullMd = await captureCli(["tree", "plan", "--full"], cliOpts);
      assert.equal(plFullMd.code, 0, plFullMd.stderr);
      assert.ok(plFullMd.stdout.includes("10/15 safe, 9/11 protected"), plFullMd.stdout);
    } finally {
      await stub.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
