// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { safeParseDaemonRpcParams } from "@pob4agents/schema";
import { formatSkillsSupportsMarkdown } from "../src/cli/commands/builds/skills_supports.js";
import { formatTreeInspectMarkdown } from "../src/cli/commands/builds/tree_format.js";
import {
  slimAuditRpcPayload,
  slimSkillsRpcPayload,
  slimSkillsSupportsRpcPayload,
} from "../src/daemon/handlers/audit_skills_slim.js";
import {
  slimTreeJewelRadarPayload,
  slimTreePlanPayload,
  slimTreePruneLivePayload,
  slimTreeRankWheelsPayload,
} from "../src/daemon/handlers/tree_display_slim.js";
import { captureCli } from "./support/cli.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DIR = path.join(POE2_ROOT, "assets");

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const LARGE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="95" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="1,2,3" /></Tree>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default" /></Config>',
  "</PathOfBuilding2>",
].join("\n");

function buildLargeSkillEngineFixture(engineDir: string, count: number): void {
  const skillsDir = path.join(engineDir, "PoE2", "Data", "Skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  const gemRows = Array.from(
    { length: count },
    (_, i) =>
      `  ["Metadata/Items/Gems/SkillGemLarge${i + 1}"] = { name = "Large Skill ${i + 1}", grantedEffectId = "LargeSkill${i + 1}Player", gemType = "Spell", tags = { grants_active_skill = true } },`,
  );
  fs.writeFileSync(
    path.join(engineDir, "PoE2", "Data", "Gems.lua"),
    `return {\n${gemRows.join("\n")}\n}\n`,
    "utf8",
  );
  const skillRows = Array.from(
    { length: count },
    (_, i) =>
      `skills["LargeSkill${i + 1}Player"] = { name = "Large Skill ${i + 1}", description = "${"Detailed spell mechanics description. ".repeat(12)}", skillTypes = { [SkillType.Spell] = true, [SkillType.Hit] = true, [SkillType.Area] = true, [SkillType.Damage] = true }, qualityStats = { { "spell_damage_+%", 1, { 0 } } } }`,
  );
  fs.writeFileSync(
    path.join(skillsDir, "act_int.lua"),
    `local skills = ...\n${skillRows.join("\n")}\n`,
    "utf8",
  );
}

function createLargeBuildSpawner(options: {
  readonly skillCount: number;
  readonly configInputCount: number;
  readonly customModsText: string;
  readonly allocatedNodes: readonly number[];
  readonly overrides: Readonly<Record<string, unknown>>;
}): BridgeChildSpawner {
  const skillGroups = Array.from({ length: options.skillCount }, (_, i) => ({
    label: `Large Skill ${i + 1}`,
    enabled: true,
    gems: [
      {
        name: `Large Skill ${i + 1}`,
        nameSpec: `Large Skill ${i + 1}`,
        level: 20,
        quality: 20,
        enabled: true,
        skillId: `LargeSkill${i + 1}Player`,
        matchesSocket: true,
        naturalMaxLevel: 20,
        color: 3,
      },
    ],
  }));
  const skillWeaponSets = Array.from({ length: options.skillCount }, (_, i) => ({
    index: i + 1,
    label: `Large Skill ${i + 1}`,
    set1: true,
    set2: false,
    set3: false,
    emptyFlags: [],
  }));
  const configInputs: Record<string, unknown> = {};
  for (let i = 1; i <= options.configInputCount; i += 1) {
    configInputs[`cfg_toggle_${String(i).padStart(2, "0")}`] = i % 2 === 0 ? true : i * 5;
  }
  const largeSections = [
    {
      name: "General",
      items: Array.from({ length: options.configInputCount }, (_, i) => ({
        var: `cfg_toggle_${String(i + 1).padStart(2, "0")}`,
        tooltip: `Detailed tooltip payload #${i + 1} `.repeat(8),
        visible: true,
      })),
    },
  ];

  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    const dispatch = (method: string): Record<string, unknown> => {
      switch (method) {
        case "load_code":
          return { ok: true };
        case "export_code":
          return { code: xmlToShareCode(LARGE_BUILD_XML) };
        case "save_xml":
          return { xml: LARGE_BUILD_XML };
        case "get_build_info":
          return {
            className: "Witch",
            ascendClassName: "Blood Mage",
            level: 95,
            treeVersion: "1_0",
            points: { used: options.allocatedNodes.length, usedMax: 122 },
          };
        case "list_skills":
          return {
            mainSocketGroup: 1,
            activeSkillSetId: 1,
            skillSets: [{ id: 1, title: "Default", active: true }],
            groups: skillGroups,
          };
        case "get_weapon_set_state":
          return {
            useSecondWeaponSet: false,
            skillWeaponSets,
            hashOverrides: { "1001": 1, "1002": 2 },
            nodeModes: { "1001": 1, "1002": 0 },
          };
        case "list_config":
          return {
            rev: 7,
            activeConfigSetId: "1",
            configSets: [{ id: "1", title: "Default" }],
            inputs: configInputs,
            vars: configInputs,
            customMods: options.customModsText,
            sections: largeSections,
          };
        case "get_tree_state":
          return {
            allocatedNodes: [...options.allocatedNodes],
            overrides: options.overrides,
            engineWarnings: [
              { code: "tree_overlay_note", severity: "warning", message: "Overlay active" },
            ],
          };
        case "list_specs":
          return { activeSpec: 1, specs: [{ id: 1, title: "Default" }] };
        case "list_items":
          return { activeItemSetId: "1", slots: [], items: [] };
        case "get_stats":
          return {
            stats: {
              CombinedDPS: 185000,
              TotalEHP: 64000,
              Life: 3200,
              EnergyShield: 1800,
              Spirit: 160,
              SpiritUnreserved: 40,
              FireResist: 75,
              ColdResist: 75,
              LightningResist: 75,
              ChaosResist: 40,
            },
          };
        case "get_engine_diagnostics":
          return {
            ok: true,
            game: "poe2",
            runicWardModel: { active: true, status: "legacy", method: "probe" },
            engineWarnings: [
              {
                code: "legacy_runic_ward",
                severity: "warning",
                status: "legacy",
                message: "Legacy Runic Ward order detected.",
              },
            ],
          };
        default:
          return {};
      }
    };

    stdin.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed)) {
            const id = typeof parsed.id === "number" ? parsed.id : 0;
            const method = typeof parsed.method === "string" ? parsed.method : "";
            stdout.write(`${JSON.stringify({ id, ok: true, result: dispatch(method) })}\n`);
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      pid: 51515,
      stdin,
      stdout,
      stderr,
      get killed() {
        return killed;
      },
      get exitCode() {
        return exitCode;
      },
      kill() {
        if (!killed) {
          killed = true;
          exitCode = 0;
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });
    return child;
  };
}

describe("Daemon display-boundary slimming across audit, skills, config, skills supports, and tree", () => {
  it("validates strict DAEMON_RPC_PARAMS full flag on audit, skills_supports, tree_optimize, and tree_jewel_radar", () => {
    for (const action of [
      "audit",
      "skills_supports",
      "tree_optimize",
      "tree_jewel_radar",
    ] as const) {
      const okParsed = safeParseDaemonRpcParams(action, { target: "main", full: true });
      assert.equal(okParsed.success, true, `expected ${action} to accept full: true`);
      const badParsed = safeParseDaemonRpcParams(action, {
        target: "main",
        full: true,
        undeclaredExtraKey: 123,
      });
      assert.equal(badParsed.success, false, `expected ${action} to reject undeclared keys`);
    }
  });

  it("slims large audit payloads while keeping redTextGate, warnings, squire, and problem engineDiagnostics intact", () => {
    const redTextGate = { required: true, coreCount: 2, gateKey: "gate-large-01" };
    const problemDiag = {
      runicWardModel: { active: true, status: "legacy", method: "probe" },
      engineWarnings: [{ code: "legacy_runic_ward", severity: "warning", message: "Legacy ward" }],
    };
    const warnings = ["[RED-TEXT-GATE] keep me", "[squire-6slot-missing] keep squire warning"];
    const largeAudit: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      redTextGate,
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization", issues: [] },
      dehydration: {
        baselineMode: "asLoaded",
        scenarios: {
          asLoaded: { dps: 1000 },
          PinnacleSustained: { dps: 800 },
          fullBuffedCeiling: { dps: 1400 },
          Raw: { dps: 1400 },
          Burst: { dps: 1300 },
          WorstHit: { ehp: 5000 },
        },
      },
      tabulateAttribution: Array.from({ length: 20 }, (_, i) => ({
        source: `Item_${i}`,
        pct: i + 1,
        breakdown: "x".repeat(120),
      })),
      armour: { rawBlob: "y".repeat(400) },
      crossbow: { bolts: "z".repeat(400) },
      esChaosCi: { isCI: false, chaosImmune: false, energyShield: 1200, chaosResist: 30, extra: 1 },
      weaponSetSwapAudit: { ws2Empty: true, ws1: { huge: "a".repeat(300) }, ws2: {} },
      unsupportedMods: {
        gate: redTextGate,
        coreSuspects: [
          { slot: "Weapon 1", line: "Core mod 1" },
          { slot: "Amulet", line: "Core mod 2" },
        ],
        impactful: Array.from({ length: 14 }, (_, i) => ({
          slot: `Ring ${i + 1}`,
          line: `Impactful unsimulated line #${i + 1}`,
        })),
        lowRelevanceCount: 0,
      },
      questRewards: {
        missedRewards: Array.from({ length: 4 }, (_, i) => ({
          key: `quest_${i + 1}`,
          category: i === 0 ? "skill_points" : "resistance",
        })),
        missedLogbookBoons: [{ key: "boon_1" }, { key: "boon_2" }],
      },
      manaSustainability: {
        firstOomLevelDelta: 2,
        curve: Array.from({ length: 5 }, (_, i) => ({ levelDelta: i, manaCost: 50 + i * 15 })),
      },
      findings: Array.from({ length: 20 }, (_, i) => ({
        severity: i < 2 ? "critical" : i < 8 ? "warning" : "info",
        category: `cat_${i + 1}`,
        message: `Finding #${i + 1}`,
        details: {
          items: Array.from({ length: 6 }, (_, j) => ({ id: j, label: `obj_${j}` })),
          tags: ["a", "b", "c", "d", "e"],
          bigObj: { blob: "b".repeat(220) },
        },
      })),
      squire: { active: true, warnings: ["Squire advisory must survive"] },
      engineDiagnostics: problemDiag,
      warnings,
    };

    const slim = slimAuditRpcPayload(largeAudit, { full: false, allRed: false });
    const full = slimAuditRpcPayload(largeAudit, { full: true, allRed: false });

    // Exact omitted count: 6 impactful + (3 missedRewards + 2 logbook) + 4 mana curve + 8 findings = 23
    assert.equal(slim.truncatedCount, 23);
    assert.equal(Object.hasOwn(full, "truncatedCount"), false);
    assert.ok(JSON.stringify(slim).length < JSON.stringify(full).length * 0.6);

    // Protected fields are NEVER trimmed
    assert.deepEqual(Object.keys(slim).slice(0, 3), ["ok", "game", "redTextGate"]);
    assert.deepEqual(slim.redTextGate, redTextGate);
    assert.deepEqual(slim.warnings, warnings);
    assert.deepEqual(slim.squire, largeAudit.squire);
    assert.deepEqual(slim.engineDiagnostics, problemDiag);
    assert.ok(
      isRecord(slim.unsupportedMods) &&
        isUnknownArray(slim.unsupportedMods.coreSuspects) &&
        slim.unsupportedMods.coreSuspects.length === 2,
    );
    assert.equal(Object.hasOwn(slim, "tabulateAttribution"), false);

    // Healthy engineDiagnostics is omitted in slim mode and kept in --full.
    const healthyAudit = {
      ...largeAudit,
      engineDiagnostics: {
        mainOutputShield: { installed: true, triggered: false, status: "healthy" },
        missingBaseDetector: { installed: true, droppedCount: 0 },
        runicWardModel: { active: true, status: "current", method: "probe" },
        engineWarnings: [],
      },
    };
    const slimHealthy = slimAuditRpcPayload(healthyAudit, { full: false, allRed: false });
    assert.equal(Object.hasOwn(slimHealthy, "engineDiagnostics"), false);
    assert.ok(
      Object.hasOwn(
        slimAuditRpcPayload(healthyAudit, { full: true, allRed: false }),
        "engineDiagnostics",
      ),
    );
  });

  it("slims large skills supports payloads and caps Markdown at 14k unless --full", () => {
    const gate = { required: true, coreCount: 1, gateKey: "gate-tree-01" };
    const warnings = ["Do not drop this warning"];

    // 1. skills supports (25 ranked, 18 skippedConflicts, 16 skippedEval -> 5 + 8 + 6 = 19 omitted)
    const largeSup: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      redTextGate: gate,
      groupIndex: 1,
      rank: "dps",
      verified: true,
      skill: { name: "Spark", zhCn: "电球" },
      baseline: {
        dpsKey: "CombinedDPS",
        dps: 10000,
        ehp: 5000,
        spiritUnreserved: 50,
        manaCost: 20,
      },
      ranked: Array.from({ length: 25 }, (_, i) => ({
        rank: i + 1,
        name: `Support Gem ${i + 1} ${"Extended Title ".repeat(6)}`,
        zhCn: `辅助宝石${i + 1}`,
        zhTw: `辅助宝石${i + 1}`,
        localizedName: `Support Gem ${i + 1} ${"Extended Title ".repeat(6)}`,
        tier: 2,
        isLineage: false,
        dpsDelta: 500 - i * 10,
        dpsPct: 5 - i * 0.1,
        ehpDelta: 0,
        ehpPct: 0,
        spiritUnreservedAfter: 50,
        spiritDelta: 0,
        manaCostDelta: 4,
        supportsAllParts: true,
        supportedPartIndices: [1, 2, 3],
        unlockedBy: [],
      })),
      skippedConflicts: Array.from({ length: 18 }, (_, i) => ({
        name: `Conflict_${i + 1}`,
        reason: "same_group_family_conflict",
        conflictWith: "Brutality",
        conflictGroupIndex: 1,
      })),
      skippedEval: Array.from({ length: 16 }, (_, i) => ({
        name: `Skipped_${i + 1}`,
        reason: "unobtainable",
      })),
      warnings,
    };
    const supSlim = slimSkillsSupportsRpcPayload(largeSup, { full: false, hasExplicitTop: false });
    const supFull = slimSkillsSupportsRpcPayload(largeSup, { full: true, hasExplicitTop: false });
    assert.equal(supSlim.truncatedCount, 19);
    assert.equal(Object.hasOwn(supFull, "truncatedCount"), false);
    assert.ok(JSON.stringify(supSlim).length < JSON.stringify(supFull).length * 0.75);
    assert.deepEqual(supSlim.redTextGate, gate);
    assert.deepEqual(supSlim.warnings, warnings);

    const largeSupForMd = {
      ...largeSup,
      ranked: Array.from({ length: 120 }, (_, i) => ({
        rank: i + 1,
        name: `Long Support Name ${i + 1} ${"Harmonic Amplification ".repeat(5)}`,
        zhCn: `长辅助名称${i + 1}`,
        tier: 2,
        isLineage: false,
        dpsDelta: 400,
        dpsPct: 4.5,
        ehpDelta: 0,
        ehpPct: 0,
        spiritUnreservedAfter: 50,
        spiritDelta: 0,
        manaCostDelta: 3,
      })),
    };
    const supMdSlim = formatSkillsSupportsMarkdown(largeSupForMd, { full: false });
    const supMdFull = formatSkillsSupportsMarkdown(largeSupForMd, { full: true });
    assert.ok(supMdSlim.length < supMdFull.length);
    assert.ok(supMdSlim.includes("omitted"));
    assert.ok(supMdSlim.includes("Do not drop this warning"));
    assert.equal(supMdFull.includes("omitted"), false);
  });

  it("slims large tree prune, plan, jewel-radar, rank-wheels, skills, and tree inspect Markdown with exact truncatedCount", () => {
    const gate = { required: true, coreCount: 1, gateKey: "gate-tree-01" };
    const warnings = ["Do not drop this warning"];
    const makeItems = (n: number, prefix: string) =>
      Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        name: `${prefix}_notable_${i + 1}`,
        pathNodeIds: [100 + i, 200 + i, 300 + i, 400 + i],
        dpsPct: 3.5,
        ehpPct: 1.2,
        verdict: `Candidate ${prefix} #${i + 1} evaluation summary`,
      }));

    // Live tree prune (18 safe, 14 protected, duplicate candidates -> 6 + 6 = 12 omitted)
    const safeRows = Array.from({ length: 18 }, (_, i) => ({
      nodeId: 1000 + i,
      name: `Safe Branch ${i + 1}`,
      pointsFreed: 2,
      dpsPct: -0.2,
      ehpPct: 0,
    }));
    const protRows = Array.from({ length: 14 }, (_, i) => ({
      nodeId: 2000 + i,
      name: `Protected Branch ${i + 1}`,
      pointsFreed: 3,
      dpsPct: -8.5,
      ehpPct: -4.0,
    }));
    const largePrune: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      redTextGate: gate,
      mode: "prune",
      safeCount: safeRows.length,
      safeTotalCount: safeRows.length,
      protectedCount: protRows.length,
      protectedTotalCount: protRows.length,
      safeCandidates: safeRows,
      protectedCandidates: protRows,
      candidates: safeRows,
      warnings,
    };
    const pruneSlim = slimTreePruneLivePayload(largePrune, {
      full: false,
      hasExplicitLimit: false,
    });
    const pruneFull = slimTreePruneLivePayload(largePrune, {
      full: true,
      hasExplicitLimit: false,
    });
    assert.equal(pruneSlim.truncatedCount, 12);
    assert.equal(Object.hasOwn(pruneSlim, "candidates"), false);
    assert.equal(Object.hasOwn(pruneFull, "candidates"), true);
    assert.equal(Object.hasOwn(pruneFull, "truncatedCount"), false);
    assert.ok(JSON.stringify(pruneSlim).length < JSON.stringify(pruneFull).length * 0.55);
    assert.deepEqual(pruneSlim.redTextGate, gate);
    assert.deepEqual(pruneSlim.warnings, warnings);

    // tree plan (10 safe, 9 protected, 10 near/mid/far, 10 wheels, 8 sockets -> 4+5+4+4+4+4+2 = 27)
    const largePlan: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      redTextGate: gate,
      mode: "plan",
      healthHints: { hasIssues: true, summaryLines: ["Unspent passive points"] },
      prune: { safe: makeItems(10, "safe"), protected: makeItems(9, "prot") },
      globalPassives: {
        near: makeItems(10, "near"),
        mid: makeItems(10, "mid"),
        far: makeItems(10, "far"),
      },
      wheels: { wheels: makeItems(10, "wheel") },
      jewelSockets: { sockets: makeItems(8, "sock") },
      warnings,
    };
    const planSlim = slimTreePlanPayload(largePlan, { full: false, hasExplicitLimit: false });
    const planFull = slimTreePlanPayload(largePlan, { full: true, hasExplicitLimit: false });
    assert.equal(planSlim.truncatedCount, 27);
    assert.equal(Object.hasOwn(planFull, "truncatedCount"), false);
    assert.ok(JSON.stringify(planSlim).length < JSON.stringify(planFull).length * 0.7);
    assert.deepEqual(planSlim.redTextGate, gate);
    assert.deepEqual(planSlim.warnings, warnings);
    assert.deepEqual(planSlim.healthHints, largePlan.healthHints);

    // tree jewel-radar (20 candidates + duplicate 20 tradeDescriptors -> 8 omitted)
    const radarCands = Array.from({ length: 20 }, (_, i) => ({
      rank: i + 1,
      jewelFamily: "Controlled Metamorphosis",
      socketNodeId: 5000 + i,
      tradeQuery: { family: "Controlled Metamorphosis", socketNodeId: 5000 + i, stats: ["a", "b"] },
    }));
    const largeRadar: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      redTextGate: gate,
      r01Disclosure: "R-01 disclosure intact",
      candidates: radarCands,
      tradeDescriptors: radarCands.map((c) => c.tradeQuery),
      warnings,
    };
    const radarSlim = slimTreeJewelRadarPayload(largeRadar, {
      full: false,
      hasExplicitTopStage2: false,
    });
    const radarFull = slimTreeJewelRadarPayload(largeRadar, {
      full: true,
      hasExplicitTopStage2: false,
    });
    assert.equal(radarSlim.truncatedCount, 8);
    assert.equal(Object.hasOwn(radarSlim, "tradeDescriptors"), false);
    assert.equal(Object.hasOwn(radarFull, "tradeDescriptors"), true);
    assert.equal(Object.hasOwn(radarFull, "truncatedCount"), false);
    assert.ok(JSON.stringify(radarSlim).length < JSON.stringify(radarFull).length * 0.5);
    assert.deepEqual(radarSlim.redTextGate, gate);
    assert.deepEqual(radarSlim.warnings, warnings);
    assert.equal(radarSlim.r01Disclosure, "R-01 disclosure intact");

    // tree rank-wheels direct helper (16 wheels -> 6 omitted)
    const largeWheelsPayload: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      redTextGate: gate,
      mode: "rank-wheels",
      wheels: makeItems(16, "wheel"),
      warnings,
    };
    const wheelsSlim = slimTreeRankWheelsPayload(largeWheelsPayload, {
      full: false,
      hasExplicitLimit: false,
    });
    const wheelsFull = slimTreeRankWheelsPayload(largeWheelsPayload, {
      full: true,
      hasExplicitLimit: false,
    });
    assert.equal(wheelsSlim.truncatedCount, 6);
    assert.equal(Object.hasOwn(wheelsFull, "truncatedCount"), false);
    assert.deepEqual(wheelsSlim.redTextGate, gate);
    assert.deepEqual(wheelsSlim.warnings, warnings);

    // skills direct helper (12 details -> 4 omitted, main group prioritized first)
    const skillsRaw: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      mainSocketGroup: 10,
      activeSkillDetails: Array.from({ length: 12 }, (_, i) => ({
        groupIndex: i + 1,
        isMainGroup: i + 1 === 10,
        name: `Skill ${i + 1}`,
        description: "Long description text ".repeat(10),
        skillTypes: ["Spell", "Hit", "Area"],
        inherentQualityStats: [],
      })),
      skillWeaponSets: [{ index: 1, set1: true, set2: false, set3: false }],
      warnings,
    };
    const skillsSlim = slimSkillsRpcPayload(skillsRaw, { full: false });
    assert.equal(skillsSlim.truncatedCount, 4);
    const keptDet = isUnknownArray(skillsSlim.activeSkillDetails)
      ? skillsSlim.activeSkillDetails
      : [];
    assert.equal(keptDet.length, 8);
    assert.ok(isRecord(keptDet[0]) && keptDet[0].isMainGroup === true);
    assert.deepEqual(skillsSlim.warnings, warnings);

    // tree inspect Markdown folds > 30 allocatedNodes unless --full
    const alloc65 = Array.from({ length: 65 }, (_, i) => 1000 + i);
    const treeMdSlim = formatTreeInspectMarkdown(
      {
        className: "Witch",
        ascendClassName: "Blood Mage",
        allocatedCount: 65,
        allocatedNodes: alloc65,
        engineWarnings: [{ code: "overlay_warn", message: "Preserve engine warning" }],
      },
      "en",
      { full: false },
    );
    const treeMdFull = formatTreeInspectMarkdown(
      {
        className: "Witch",
        ascendClassName: "Blood Mage",
        allocatedCount: 65,
        allocatedNodes: alloc65,
        engineWarnings: [{ code: "overlay_warn", message: "Preserve engine warning" }],
      },
      "en",
      { full: true },
    );
    assert.ok(treeMdSlim.includes("+35 more"));
    assert.ok(treeMdSlim.includes("Preserve engine warning"));
    assert.equal(treeMdFull.includes("+35 more"), false);
    assert.ok(treeMdFull.includes("1064"));
    assert.ok(treeMdSlim.length < treeMdFull.length);
  });

  it("runs end-to-end CLI audit, skills, config, tree inspect, and tree rank-wheels on large builds with --full, --fields, and --max-output-bytes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-e2e-"));
    const allocatedNodes = Array.from({ length: 65 }, (_, i) => 1000 + i);
    const overrides: Record<string, unknown> = {};
    for (let i = 0; i < 25; i += 1) {
      overrides[String(1000 + i)] = { name: `Override ${i + 1}`, icon: "Art/2DArt/icon.dds" };
    }
    const customModsText = Array.from(
      { length: 60 },
      (_, i) => `+${i + 1}% increased Spell Damage from custom modifier line ${i + 1}`,
    ).join("\n");
    assert.ok(Array.from(customModsText).length > 1500);
    buildLargeSkillEngineFixture(tmpDir, 14);

    const spawner = createLargeBuildSpawner({
      skillCount: 14,
      configInputCount: 60,
      customModsText,
      allocatedNodes,
      overrides,
    });
    const factory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock-luajit",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
      });
    const daemon = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      assetsDir: ASSETS_DIR,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });

    try {
      const env = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_RUNTIME_DIR: tmpDir,
        POB2_ENGINE_DIR: tmpDir,
      };
      const cliOpts = { runtimeDir: tmpDir, assetsDir: ASSETS_DIR, env };
      const loadRes = await captureCli(
        ["load", xmlToShareCode(LARGE_BUILD_XML), "--json"],
        cliOpts,
      );
      assert.equal(loadRes.code, 0, loadRes.stderr);

      // 1. skills JSON: 14 active skills -> 8 kept, truncatedCount === 6, --full restores 14
      const skillsSlim = await captureCli(["skills", "--json"], cliOpts);
      assert.equal(skillsSlim.code, 0, skillsSlim.stderr);
      const skillsFull = await captureCli(["skills", "--full", "--json"], cliOpts);
      assert.equal(skillsFull.code, 0, skillsFull.stderr);
      const skSlimObj = parseJsonObj(skillsSlim.stdout);
      const skFullObj = parseJsonObj(skillsFull.stdout);
      assert.equal(
        isUnknownArray(skSlimObj.activeSkillDetails) ? skSlimObj.activeSkillDetails.length : 0,
        8,
      );
      assert.equal(
        isUnknownArray(skFullObj.activeSkillDetails) ? skFullObj.activeSkillDetails.length : 0,
        14,
      );
      assert.equal(skSlimObj.truncatedCount, 6);
      assert.equal(Object.hasOwn(skFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(skillsSlim.stdout, "utf8") < Buffer.byteLength(skillsFull.stdout, "utf8"),
      );

      // 2. config Markdown & JSON: 60 inputs + >1500 char customMods
      const cfgMdSlim = await captureCli(["config"], cliOpts);
      assert.equal(cfgMdSlim.code, 0, cfgMdSlim.stderr);
      const cfgMdFull = await captureCli(["config", "--full"], cliOpts);
      assert.equal(cfgMdFull.code, 0, cfgMdFull.stderr);
      assert.ok(cfgMdSlim.stdout.includes("20 more config input(s) omitted"));
      assert.ok(cfgMdSlim.stdout.includes("more char(s) omitted"));
      assert.equal(cfgMdFull.stdout.includes("more config input(s) omitted"), false);
      assert.equal(cfgMdFull.stdout.includes("more char(s) omitted"), false);
      assert.ok(cfgMdSlim.stdout.length < cfgMdFull.stdout.length);

      const cfgJsonSlim = await captureCli(["config", "--json"], cliOpts);
      assert.equal(cfgJsonSlim.code, 0, cfgJsonSlim.stderr);
      const cfgJsonFull = await captureCli(["config", "--full", "--json"], cliOpts);
      assert.equal(cfgJsonFull.code, 0, cfgJsonFull.stderr);
      assert.equal(Object.hasOwn(parseJsonObj(cfgJsonSlim.stdout), "sections"), false);
      assert.equal(Object.hasOwn(parseJsonObj(cfgJsonFull.stdout), "sections"), true);
      assert.ok(
        Buffer.byteLength(cfgJsonSlim.stdout, "utf8") <
          Buffer.byteLength(cfgJsonFull.stdout, "utf8"),
      );

      // 3. tree inspect JSON & Markdown: 65 nodes + 25 overrides + engineWarnings
      const treeJsonSlim = await captureCli(["tree", "inspect", "--json"], cliOpts);
      assert.equal(treeJsonSlim.code, 0, treeJsonSlim.stderr);
      const treeJsonFull = await captureCli(["tree", "inspect", "--full", "--json"], cliOpts);
      assert.equal(treeJsonFull.code, 0, treeJsonFull.stderr);
      const trSlimObj = parseJsonObj(treeJsonSlim.stdout);
      const trFullObj = parseJsonObj(treeJsonFull.stdout);
      assert.equal(trSlimObj.truncatedCount, 10);
      assert.equal(Object.hasOwn(trFullObj, "truncatedCount"), false);
      assert.ok(isUnknownArray(trSlimObj.engineWarnings) && trSlimObj.engineWarnings.length === 1);

      const treeMdSlim = await captureCli(["tree", "inspect"], cliOpts);
      assert.equal(treeMdSlim.code, 0, treeMdSlim.stderr);
      const treeMdFull = await captureCli(["tree", "inspect", "--full"], cliOpts);
      assert.equal(treeMdFull.code, 0, treeMdFull.stderr);
      assert.ok(treeMdSlim.stdout.includes("+35 more"));
      assert.equal(treeMdFull.stdout.includes("+35 more"), false);

      // 4. audit JSON: legacy Runic Ward engineDiagnostics preserved even when !full, smaller than --full
      const auditSlim = await captureCli(["audit", "--json"], cliOpts);
      assert.equal(auditSlim.code, 0, auditSlim.stderr);
      const auditFull = await captureCli(["audit", "--full", "--json"], cliOpts);
      assert.equal(auditFull.code, 0, auditFull.stderr);
      const audSlimObj = parseJsonObj(auditSlim.stdout);
      const audFullObj = parseJsonObj(auditFull.stdout);
      assert.deepEqual(Object.keys(audSlimObj).slice(0, 3), ["ok", "game", "redTextGate"]);
      assert.ok(isRecord(audSlimObj.engineDiagnostics));
      assert.equal(Object.hasOwn(audFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(auditSlim.stdout, "utf8") < Buffer.byteLength(auditFull.stdout, "utf8"),
      );

      // 5. --fields and --max-output-bytes interop across daemon commands
      const skProj = await captureCli(
        ["skills", "--fields", "mainSocketGroup,truncatedCount", "--json"],
        cliOpts,
      );
      assert.equal(skProj.code, 0, skProj.stderr);
      assert.equal(parseJsonObj(skProj.stdout).truncatedCount, 6);
      assert.equal(Object.hasOwn(parseJsonObj(skProj.stdout), "groups"), false);

      const audBudget = await captureCli(["audit", "--max-output-bytes", "64", "--json"], cliOpts);
      assert.equal(audBudget.code, 1);
      assert.equal(parseJsonObj(audBudget.stdout).code, "POE2-OUTPUT-BUDGET");
    } finally {
      await daemon.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("slims large offline tree rank-wheels --graph-file by default and supports --full, --limit, and --max-output-bytes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-wheels-"));
    try {
      const env = { POB2_NO_CHANGELOG_NOTICE: "1", POB2_RUNTIME_DIR: tmpDir };
      const cliOpts = { runtimeDir: tmpDir, assetsDir: ASSETS_DIR, env };
      const startNeighbors: number[] = [];
      const graphNodes: Array<Record<string, unknown>> = [
        { id: 1, name: "Start", kind: "start", groupId: 1, stats: [], neighbors: startNeighbors },
      ];
      for (let i = 1; i <= 16; i += 1) {
        const nid = 100 + i;
        startNeighbors.push(nid);
        graphNodes.push({
          id: nid,
          name: `Wheel Notable ${i}`,
          kind: "notable",
          groupId: 10 + i,
          stats: [`+${10 + i}% increased Spell Damage`],
          neighbors: [1],
          metricGain: 200 + i * 10,
        });
      }
      graphNodes[0] = { ...graphNodes[0], neighbors: startNeighbors };
      const graphFile = path.join(tmpDir, "large_wheels.json");
      fs.writeFileSync(graphFile, JSON.stringify({ nodes: graphNodes, allocatedIds: [1] }), "utf8");

      const rwSlim = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--json"],
        cliOpts,
      );
      assert.equal(rwSlim.code, 0, rwSlim.stderr);
      const rwFull = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--full", "--json"],
        cliOpts,
      );
      assert.equal(rwFull.code, 0, rwFull.stderr);
      const rwSlimObj = parseJsonObj(rwSlim.stdout);
      const rwFullObj = parseJsonObj(rwFull.stdout);
      assert.equal(isUnknownArray(rwSlimObj.wheels) ? rwSlimObj.wheels.length : 0, 10);
      assert.equal(isUnknownArray(rwFullObj.wheels) ? rwFullObj.wheels.length : 0, 16);
      assert.equal(rwSlimObj.truncatedCount, 6);
      assert.equal(Object.hasOwn(rwFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(rwSlim.stdout, "utf8") < Buffer.byteLength(rwFull.stdout, "utf8"),
      );

      const rwLimit = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--limit", "12", "--json"],
        cliOpts,
      );
      assert.equal(rwLimit.code, 0, rwLimit.stderr);
      const rwLimitObj = parseJsonObj(rwLimit.stdout);
      assert.equal(isUnknownArray(rwLimitObj.wheels) ? rwLimitObj.wheels.length : 0, 12);
      assert.equal(Object.hasOwn(rwLimitObj, "truncatedCount"), false);

      const rwBudget = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--max-output-bytes", "64", "--json"],
        cliOpts,
      );
      assert.equal(rwBudget.code, 1);
      assert.equal(parseJsonObj(rwBudget.stdout).code, "POE2-OUTPUT-BUDGET");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
