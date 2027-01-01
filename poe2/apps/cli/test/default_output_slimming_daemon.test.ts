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
import { slimStandaloneAuditResult } from "@pob4agents/analyzer/slim";
import { isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { safeParseDaemonRpcParams } from "@pob4agents/schema";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { formatSkillsSupportsMarkdown } from "../src/cli/commands/builds/skills_supports.js";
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

function buildLargeSkillAndSupportsFixture(engineDir: string, skillCount: number): void {
  const skillsDir = path.join(engineDir, "Data", "Skills");
  const poe2SkillsDir = path.join(engineDir, "PoE2", "Data", "Skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.mkdirSync(poe2SkillsDir, { recursive: true });

  const gemRows: string[] = [];
  const skillRows: string[] = [];
  for (let i = 1; i <= skillCount; i += 1) {
    gemRows.push(
      `  ["Metadata/Items/Gems/SkillGemLarge${i}"] = { name = "Large Skill ${i}", grantedEffectId = "LargeSkill${i}Player", gemType = "Spell", tags = { spell = true, grants_active_skill = true } },`,
    );
    skillRows.push(
      `skills["LargeSkill${i}Player"] = { name = "Large Skill ${i}", description = "${"Detailed spell mechanics description. ".repeat(12)}", skillTypes = { [SkillType.Spell] = true, [SkillType.Hit] = true, [SkillType.Area] = true, [SkillType.Damage] = true }, qualityStats = { { "spell_damage_+%", 1, { 0 } } } }`,
    );
  }
  // Add 14 conflicting same-family supports + 3 normal eligible supports for real `skills supports` e2e
  for (let i = 1; i <= 14; i += 1) {
    gemRows.push(
      `  ["Metadata/Items/Gems/SupportGemConflict${i}"] = { name = "Conflict Sup ${i}", grantedEffectId = "SupportConflict${i}Player", gemType = "Support", gemFamily = "SharedConflictFamily", Tier = 2, tags = { support = true, spell = true } },`,
    );
    skillRows.push(
      `skills["SupportConflict${i}Player"] = { name = "Conflict Sup ${i}", support = true, requireSkillTypes = { SkillType.Spell }, excludeSkillTypes = {}, addSkillTypes = {} }`,
    );
  }
  for (let i = 1; i <= 3; i += 1) {
    gemRows.push(
      `  ["Metadata/Items/Gems/SupportGemGood${i}"] = { name = "Good Sup ${i}", grantedEffectId = "SupportGood${i}Player", gemType = "Support", gemFamily = "GoodFamily${i}", Tier = 2, tags = { support = true, spell = true } },`,
    );
    skillRows.push(
      `skills["SupportGood${i}Player"] = { name = "Good Sup ${i}", support = true, requireSkillTypes = { SkillType.Spell }, excludeSkillTypes = {}, addSkillTypes = {} }`,
    );
  }

  const gemsLua = `return {\n${gemRows.join("\n")}\n}\n`;
  const skillsLua = `local skills = ...\n${skillRows.join("\n")}\n`;
  fs.writeFileSync(path.join(engineDir, "Data", "Gems.lua"), gemsLua, "utf8");
  fs.writeFileSync(path.join(skillsDir, "act_int.lua"), skillsLua, "utf8");
  fs.writeFileSync(path.join(engineDir, "PoE2", "Data", "Gems.lua"), gemsLua, "utf8");
  fs.writeFileSync(path.join(poe2SkillsDir, "act_int.lua"), skillsLua, "utf8");
}

interface LargeDaemonFixture {
  readonly skillGroups: readonly Record<string, unknown>[];
  readonly skillWeaponSets: readonly Record<string, unknown>[];
  readonly configInputs: Readonly<Record<string, unknown>>;
  readonly largeSections: readonly Record<string, unknown>[];
  readonly unsimulatedRedLines: readonly string[];
  readonly customModsText: string;
}

function buildLargeDaemonFixture(options: {
  readonly skillCount: number;
  readonly configInputCount: number;
  readonly customModsText: string;
}): LargeDaemonFixture {
  const skillGroups = Array.from({ length: options.skillCount }, (_, i) => ({
    label: `Large Skill ${i + 1}`,
    enabled: true,
    gems: [
      {
        name: `Large Skill ${i + 1}`,
        nameSpec: `Large Skill ${i + 1}`,
        level: 20,
        quality: 20,
        ...(i === 11 ? { effectiveQuality: 25 } : {}),
        enabled: true,
        skillId: `LargeSkill${i + 1}Player`,
        matchesSocket: true,
        naturalMaxLevel: 20,
        color: 3,
      },
      ...(i === 0
        ? [
            {
              name: "Conflict Sup 1",
              nameSpec: "Conflict Sup 1",
              level: 20,
              quality: 0,
              enabled: true,
              skillId: "SupportConflict1Player",
            },
          ]
        : []),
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
  const unsimulatedRedLines = Array.from(
    { length: 14 },
    (_, i) => `Custom unsimulated mod line #${i + 1}: Gain ${i + 5}% extra damage on Tuesday`,
  );
  return {
    skillGroups,
    skillWeaponSets,
    configInputs,
    largeSections,
    unsimulatedRedLines,
    customModsText: options.customModsText,
  };
}

function dispatchLargeDaemonMethod(
  fixture: LargeDaemonFixture,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  switch (method) {
    case "version":
      return {
        pobVersion: "0.26.0",
        bridge: "2.0.0",
        caps: { supportRankKernel: true, deepAuditProbe: true },
      };
    case "load_code":
    case "load_xml":
    case "set_config":
    case "set_skill_gem":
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
        points: { used: 100, usedMax: 122 },
      };
    case "list_skills":
      return {
        mainSocketGroup: 1,
        activeSkillSetId: 1,
        skillSets: [{ id: 1, title: "Default", active: true }],
        groups: fixture.skillGroups,
      };
    case "get_weapon_set_state":
      return {
        useSecondWeaponSet: false,
        skillWeaponSets: fixture.skillWeaponSets,
        hashOverrides: { "1001": 1 },
        nodeModes: { "1001": 1 },
      };
    case "list_config":
      return {
        rev: 7,
        activeConfigSetId: "1",
        configSets: [{ id: "1", title: "Default" }],
        inputs: fixture.configInputs,
        vars: fixture.configInputs,
        customMods: fixture.customModsText,
        sections: fixture.largeSections,
      };
    case "get_tree_state":
      return { allocatedNodes: [1, 2, 3], overrides: {} };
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
          ManaCost: 30,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 40,
        },
      };
    case "rank_supports": {
      const cands = isUnknownArray(params.candidates) ? params.candidates : [];
      const baseline = {
        dpsKey: "CombinedDPS",
        dps: 185000,
        ehp: 64000,
        spiritUnreserved: 40,
        manaCost: 30,
      };
      return {
        ok: true,
        baseline,
        postBaseline: baseline,
        defaultGemLevel: 20,
        defaultGemQuality: 0,
        elapsedMs: 5,
        results: cands.map((c, idx) => {
          const rec = isRecord(c) ? c : {};
          const dpsDelta = (cands.length - idx) * 2000;
          return {
            name: typeof rec.name === "string" ? rec.name : `Sup_${idx}`,
            gemId: typeof rec.gemId === "string" ? rec.gemId : "",
            grantedEffectId: typeof rec.grantedEffectId === "string" ? rec.grantedEffectId : "",
            level: 20,
            quality: 0,
            effective: true,
            dps: baseline.dps + dpsDelta,
            dpsDelta,
            dpsPct: Number(((dpsDelta / baseline.dps) * 100).toFixed(1)),
            ehp: baseline.ehp,
            ehpDelta: 0,
            ehpPct: 0,
            spiritUnreservedAfter: 40,
            manaCostAfter: 32,
          };
        }),
      };
    }
    case "audit_probe":
      return {
        pob2Version: "0.26.0",
        treeVersion: "1_0",
        redTextEntries: fixture.unsimulatedRedLines.map((line, i) => ({
          slot: `Ring ${(i % 2) + 1}`,
          sourceName: `Test Ring ${(i % 2) + 1}`,
          line,
          category: "impactful",
        })),
        tabulateAttribution: Array.from({ length: 20 }, (_, i) => ({
          source: `Source_${i + 1}`,
          pct: i + 1,
          blob: "x".repeat(120),
        })),
        armour: { rawBlob: "y".repeat(400) },
        crossbow: { bolts: "z".repeat(400) },
        esChaosCi: { isCI: false, chaosImmune: false, energyShield: 1800, chaosResist: 40 },
        weaponSetSwapAudit: { ws2Empty: true, ws1: { huge: "a".repeat(300) }, ws2: {} },
        questRewards: {
          missedRewards: [
            { key: "act1_skill", category: "skill_points", label: "Act 1 Skill" },
            { key: "act2_spirit", category: "spirit", label: "Act 2 Spirit" },
            { key: "act3_res", category: "resistance", label: "Act 3 Resist" },
            { key: "act4_life", category: "life", label: "Act 4 Life" },
          ],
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
}

function createLargeDaemonSpawner(options: {
  readonly skillCount: number;
  readonly configInputCount: number;
  readonly customModsText: string;
}): BridgeChildSpawner {
  const fixture = buildLargeDaemonFixture(options);

  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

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
            const reqParams = isRecord(parsed.params) ? parsed.params : {};
            stdout.write(
              `${JSON.stringify({ id, ok: true, result: dispatchLargeDaemonMethod(fixture, method, reqParams) })}\n`,
            );
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({
          event: "hello",
          data: { pobVersion: "0.26.0", bridge: "2.0.0", caps: { evalSupportCandidates: true } },
        })}\n`,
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

function buildSyntheticAuditSubBlocks(redTextGate: {
  readonly required: true;
  readonly coreCount: number;
  readonly gateKey: string;
}) {
  const mkRed = (
    tier: "core_suspect" | "impactful",
    slot: string,
    sourceName: string,
    line: string,
    impactSummary: string,
  ) => ({
    kind: "unparsed_red_text" as const,
    tier,
    sourceKind: "rare_or_magic_item" as const,
    slot,
    sourceName,
    line,
    affectedDimensions: ["dps" as const],
    directionHint: "likely_understated" as const,
    impactSummary,
  });
  return {
    unsupportedMods: {
      totalRawCount: 16,
      filteredLowNoiseCount: 0,
      filteredByRule: { qol: 0, comment: 0, zero: 0, duplicate: 0, comboConsumed: 0 },
      lowRelevanceCount: 0,
      gate: redTextGate,
      coreSuspects: [
        mkRed("core_suspect", "Weapon 1", "Wand", "Core mod 1", "Core 1"),
        mkRed("core_suspect", "Amulet", "Amulet", "Core mod 2", "Core 2"),
      ],
      impactful: Array.from({ length: 14 }, (_, i) =>
        mkRed("impactful", `Ring ${i + 1}`, `Ring ${i + 1}`, `Impactful line #${i + 1}`, "Impact"),
      ),
      confirmPrompts: [],
      guardrailNotice: "Red text guardrail notice",
    },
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
    manaSustainability: {
      skillName: "Large Skill 1",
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
  };
}

function buildSyntheticLargeAudit() {
  const redTextGate = { required: true as const, coreCount: 2, gateKey: "gate-large-01" };
  const sub = buildSyntheticAuditSubBlocks(redTextGate);
  const problemDiag = {
    runicWardModel: { active: true, status: "legacy" as const, method: "probe" as const },
    engineWarnings: [
      { code: "legacy_runic_ward", severity: "warning" as const, message: "Legacy ward" },
    ],
  };
  const warnings = ["[RED-TEXT-GATE] keep me", "[squire-6slot-missing] keep squire warning"];
  const capRes = {
    final: 75,
    total: 95,
    cap: 75,
    overcapBuffer: 20,
    capped: true,
    status: "capped_with_buffer" as const,
  };
  const baseAudit = {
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
      scenarios: {
        asLoaded: { dps: 1000 },
        PinnacleSustained: { dps: 800 },
        fullBuffedCeiling: { dps: 1400 },
        Raw: { dps: 1400 },
        Burst: { dps: 1300 },
      },
    },
    conversion: {},
    tabulateAttribution: Array.from({ length: 20 }, (_, i) => ({
      source: `Item_${i}`,
      pct: i + 1,
      breakdown: "x".repeat(120),
    })),
    armour: { rawBlob: "y".repeat(400) },
    deflection: {},
    block: {},
    esChaosCi: { isCI: false, chaosImmune: false, energyShield: 1200, chaosResist: 30, extra: 1 },
    pinnacleBuildup: {},
    crossbow: { bolts: "z".repeat(400) },
    spirit: {},
    charmBloat: {},
    bondedRunes: {},
    weaponSetSwapAudit: { ws2Empty: true, ws1: { huge: "a".repeat(300) }, ws2: {} },
    unsupportedMods: sub.unsupportedMods,
    cookbookNotes: [],
    dirtyConfig: { dirtyEntries: [], hiddenActiveCount: 0, inflationToggleCount: 0 },
    paddingEhpSupports: [],
    questRewards: sub.questRewards,
    lineageSupports: {
      conflicts: [],
      lineageGemsUsed: [],
      standardSupportsRepeatedAcrossGroupsAllowed: true as const,
    },
    manaSustainability: sub.manaSustainability,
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
    engineDiagnostics: problemDiag,
    findings: Array.from({ length: 20 }, (_, i) => ({
      severity: i < 2 ? ("critical" as const) : i < 8 ? ("warning" as const) : ("info" as const),
      category: `cat_${i + 1}`,
      message: `Finding #${i + 1}`,
      details: {
        items: Array.from({ length: 6 }, (_, j) => ({ id: j, label: `obj_${j}` })),
        tags: ["a", "b", "c", "d", "e"],
        bigObj: { blob: "b".repeat(220) },
      },
    })),
    warnings,
    squire: {
      present: true as const,
      simulationPhase: "phase1_import_only" as const,
      equipmentStatus: "equipped" as const,
      equippedSlotCount: 4,
      missingSlots: ["Gloves" as const, "Boots" as const],
      slots: [],
      skillGroups: [],
    },
  };
  return { baseAudit, redTextGate, problemDiag, warnings };
}

describe("Daemon display-boundary slimming across audit, skills, skills supports, and config", () => {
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

  it("reuses single-source slimStandaloneAuditResult keeping redTextGate, warnings, squire, and problem engineDiagnostics intact", () => {
    const { baseAudit, redTextGate, problemDiag, warnings } = buildSyntheticLargeAudit();
    const slim = slimStandaloneAuditResult(baseAudit, { full: false, allRed: false });
    const full = slimStandaloneAuditResult(baseAudit, { full: true, allRed: false });

    // Exact omitted count: 6 impactful + (3 missedRewards + 2 logbook) + 4 mana curve + 8 findings = 23
    assert.equal(slim.truncatedCount, 23);
    assert.equal(Object.hasOwn(full, "truncatedCount"), false);
    assert.ok(JSON.stringify(slim).length < JSON.stringify(full).length * 0.6);
    assert.deepEqual(Object.keys(slim).slice(0, 3), ["ok", "game", "redTextGate"]);
    assert.deepEqual(slim.redTextGate, redTextGate);
    assert.deepEqual(slim.warnings, warnings);
    assert.deepEqual(slim.squire, baseAudit.squire);
    assert.deepEqual(slim.engineDiagnostics, problemDiag);
    assert.equal(Object.hasOwn(slim, "tabulateAttribution"), false);

    // Healthy engineDiagnostics is omitted in slim mode and kept in --full.
    const healthyAudit = {
      ...baseAudit,
      engineDiagnostics: {
        mainOutputShield: { installed: true, triggered: false, status: "healthy" },
        missingBaseDetector: { installed: true, droppedCount: 0 },
        runicWardModel: { active: true, status: "current" as const, method: "probe" as const },
        engineWarnings: [],
      },
    };
    const slimHealthy = slimStandaloneAuditResult(healthyAudit, { full: false, allRed: false });
    assert.equal(Object.hasOwn(slimHealthy, "engineDiagnostics"), false);
    assert.ok(
      Object.hasOwn(
        slimStandaloneAuditResult(healthyAudit, { full: true, allRed: false }),
        "engineDiagnostics",
      ),
    );

    // Markdown rendered from full RPC payload shows true totals (20 / 14 / 其余 9 / 4), never pre-sliced counts.
    const auditMdZh = formatAuditMarkdown(full, { lang: "zh-CN", full: false });
    assert.ok(auditMdZh.includes("Findings: 20"), auditMdZh);
    assert.ok(auditMdZh.includes("中度影响: **14**"), auditMdZh);
    assert.ok(auditMdZh.includes("其余 9 条中度红字"), auditMdZh);
    assert.ok(auditMdZh.includes("Missed campaign quest rewards: 4"), auditMdZh);
  });

  it("runs real CLI+daemon e2e for audit, skills, skills supports, and config with exact truncatedCount, true Markdown totals, --full, --fields, and --max-output-bytes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-daemon-e2e-"));
    const customModsText = Array.from(
      { length: 60 },
      (_, i) => `+${i + 1}% increased Spell Damage from custom modifier line ${i + 1}`,
    ).join("\n");
    buildLargeSkillAndSupportsFixture(tmpDir, 14);

    const spawner = createLargeDaemonSpawner({
      skillCount: 14,
      configInputCount: 60,
      customModsText,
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

      // 1 & 2. audit and skills e2e
      await verifyAuditAndSkillsE2e(cliOpts);
      // 3, 4 & 5. skills supports, config, and --fields / --max-output-bytes interop
      await verifySupportsConfigAndInteropE2e(cliOpts);
    } finally {
      await daemon.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

async function verifyAuditAndSkillsE2e(cliOpts: {
  readonly runtimeDir: string;
  readonly assetsDir: string;
  readonly env: Readonly<Record<string, string>>;
}): Promise<void> {
  const auditSlim = await captureCli(["audit", "--json"], cliOpts);
  assert.equal(auditSlim.code, 0, auditSlim.stderr);
  const auditFull = await captureCli(["audit", "--full", "--json"], cliOpts);
  assert.equal(auditFull.code, 0, auditFull.stderr);
  const audSlimObj = parseJsonObj(auditSlim.stdout);
  const audFullObj = parseJsonObj(auditFull.stdout);
  assert.deepEqual(Object.keys(audSlimObj).slice(0, 3), ["ok", "game", "redTextGate"]);
  assert.ok(isRecord(audSlimObj.engineDiagnostics));
  assert.equal(Object.hasOwn(audFullObj, "truncatedCount"), false);
  const fullUnsup = isRecord(audFullObj.unsupportedMods) ? audFullObj.unsupportedMods : {};
  const fullImpactCount = isUnknownArray(fullUnsup.impactful) ? fullUnsup.impactful.length : 0;
  const fullLowRelCount = isUnknownArray(fullUnsup.lowRelevance)
    ? fullUnsup.lowRelevance.length
    : 0;
  const fullQuest = isRecord(audFullObj.questRewards) ? audFullObj.questRewards : {};
  const fullMissedQuest = isUnknownArray(fullQuest.missedRewards)
    ? fullQuest.missedRewards.length
    : 0;
  const fullMissedLogbook = isUnknownArray(fullQuest.missedLogbookBoons)
    ? fullQuest.missedLogbookBoons.length
    : 0;
  const fullMana = isRecord(audFullObj.manaSustainability) ? audFullObj.manaSustainability : {};
  const fullCurveLen = isUnknownArray(fullMana.curve) ? fullMana.curve.length : 0;
  const fullFindingsLen = isUnknownArray(audFullObj.findings) ? audFullObj.findings.length : 0;
  const expectedAudTrunc =
    Math.max(0, fullImpactCount - 8) +
    fullLowRelCount +
    Math.max(0, fullMissedQuest - 1) +
    fullMissedLogbook +
    Math.max(0, fullCurveLen - 1) +
    Math.max(0, fullFindingsLen - 12);
  if (expectedAudTrunc > 0) {
    assert.equal(audSlimObj.truncatedCount, expectedAudTrunc);
  }
  assert.ok(
    Buffer.byteLength(auditSlim.stdout, "utf8") < Buffer.byteLength(auditFull.stdout, "utf8"),
  );

  const auditMd = await captureCli(["audit"], cliOpts);
  assert.equal(auditMd.code, 0, auditMd.stderr);
  assert.ok(auditMd.stdout.includes(`Findings: ${fullFindingsLen}`), auditMd.stdout);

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

  const skillsMd = await captureCli(["skills"], cliOpts);
  assert.equal(skillsMd.code, 0, skillsMd.stderr);
  assert.ok(
    skillsMd.stdout.includes("8 more active skill detail(s) omitted") ||
      skillsMd.stdout.includes("其余 8 条主动技能详情已省略"),
    `expected 8 omitted skills in Markdown, got:\n${skillsMd.stdout}`,
  );
}

async function verifySupportsConfigAndInteropE2e(cliOpts: {
  readonly runtimeDir: string;
  readonly assetsDir: string;
  readonly env: Readonly<Record<string, string>>;
}): Promise<void> {
  const ssSlim = await captureCli(["skills", "supports", "--autonomous", "--json"], cliOpts);
  assert.equal(ssSlim.code, 0, `${ssSlim.stdout}\n${ssSlim.stderr}`);
  const ssFull = await captureCli(
    ["skills", "supports", "--autonomous", "--full", "--json"],
    cliOpts,
  );
  assert.equal(ssFull.code, 0, ssFull.stderr);
  const ssSlimObj = parseJsonObj(ssSlim.stdout);
  const ssFullObj = parseJsonObj(ssFull.stdout);
  const fullConflicts = isUnknownArray(ssFullObj.skippedConflicts)
    ? ssFullObj.skippedConflicts.length
    : 0;
  const slimConflicts = isUnknownArray(ssSlimObj.skippedConflicts)
    ? ssSlimObj.skippedConflicts.length
    : 0;
  assert.equal(fullConflicts, 14);
  assert.equal(slimConflicts, 10);
  assert.equal(ssSlimObj.truncatedCount, 4);
  assert.equal(Object.hasOwn(ssFullObj, "truncatedCount"), false);
  assert.ok(Buffer.byteLength(ssSlim.stdout, "utf8") < Buffer.byteLength(ssFull.stdout, "utf8"));

  const ssMdSlim = await captureCli(["skills", "supports", "--autonomous"], cliOpts);
  assert.equal(ssMdSlim.code, 0, ssMdSlim.stderr);
  assert.ok(ssMdSlim.stdout.includes("#### Skipped Conflicts (14)"), ssMdSlim.stdout);
  assert.ok(ssMdSlim.stdout.includes("4 more skipped conflict(s) omitted"), ssMdSlim.stdout);
  const ssMdFull = await captureCli(["skills", "supports", "--autonomous", "--full"], cliOpts);
  assert.equal(ssMdFull.code, 0, ssMdFull.stderr);
  assert.equal(ssMdFull.stdout.includes("more skipped conflict(s) omitted"), false);

  const hugeSupMdInput = {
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
    warnings: ["Keep warning under MD cap"],
  };
  const cappedSupMd = formatSkillsSupportsMarkdown(hugeSupMdInput, { full: false });
  const uncappedSupMd = formatSkillsSupportsMarkdown(hugeSupMdInput, { full: true });
  assert.ok(cappedSupMd.length < uncappedSupMd.length);
  assert.ok(cappedSupMd.includes("omitted"));
  assert.ok(cappedSupMd.includes("Keep warning under MD cap"));
  assert.equal(uncappedSupMd.includes("omitted"), false);

  const cfgMdSlim = await captureCli(["config"], cliOpts);
  assert.equal(cfgMdSlim.code, 0, cfgMdSlim.stderr);
  const cfgMdFull = await captureCli(["config", "--full"], cliOpts);
  assert.equal(cfgMdFull.code, 0, cfgMdFull.stderr);
  assert.ok(cfgMdSlim.stdout.includes("20 more config input(s) omitted"));
  assert.ok(cfgMdSlim.stdout.includes("more char(s) omitted"));
  assert.equal(cfgMdFull.stdout.includes("more config input(s) omitted"), false);
  assert.ok(cfgMdSlim.stdout.length < cfgMdFull.stdout.length);

  const cfgJsonSlim = await captureCli(["config", "--json"], cliOpts);
  assert.equal(cfgJsonSlim.code, 0, cfgJsonSlim.stderr);
  const cfgJsonFull = await captureCli(["config", "--full", "--json"], cliOpts);
  assert.equal(cfgJsonFull.code, 0, cfgJsonFull.stderr);
  assert.equal(Object.hasOwn(parseJsonObj(cfgJsonSlim.stdout), "sections"), false);
  assert.equal(Object.hasOwn(parseJsonObj(cfgJsonFull.stdout), "sections"), true);

  const skProj = await captureCli(
    ["skills", "--fields", "mainSocketGroup,truncatedCount", "--json"],
    cliOpts,
  );
  assert.equal(skProj.code, 0, skProj.stderr);
  assert.equal(parseJsonObj(skProj.stdout).truncatedCount, 6);

  const ssProj = await captureCli(
    ["skills", "supports", "--autonomous", "--fields", "truncatedCount,warnings", "--json"],
    cliOpts,
  );
  assert.equal(ssProj.code, 0, ssProj.stderr);
  assert.equal(parseJsonObj(ssProj.stdout).truncatedCount, 4);

  for (const argv of [
    ["audit", "--max-output-bytes", "64", "--json"],
    ["skills", "--max-output-bytes", "64", "--json"],
    ["skills", "supports", "--autonomous", "--max-output-bytes", "64", "--json"],
    ["config", "--max-output-bytes", "64", "--json"],
  ] as const) {
    const res = await captureCli([...argv], cliOpts);
    assert.equal(res.code, 1, `expected budget refusal for ${argv.join(" ")}`);
    assert.equal(parseJsonObj(res.stdout).code, "POE2-OUTPUT-BUDGET");
  }
}
