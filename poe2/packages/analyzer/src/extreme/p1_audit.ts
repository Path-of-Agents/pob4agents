// SPDX-License-Identifier: GPL-3.0-only
import type {
  AffinityAuditResult,
  EnemyEleResistsContext,
  ExtremeBaselineSnapshot,
  ExtremeEngineMissingGem,
  ExtremeInGameCheck,
  ExtremeNonLinearOverlay,
  ExtremeTriggerModel,
} from "@pob4agents/schema";
import {
  allHardFloorsMet,
  detectKnownTriggerSkillFromText,
  evaluateTriggerModel,
  hasTriggerSkillAssociation,
  inferPoe2BuildProfile,
  type NegativeEnemyEleResists,
  type Poe2BuildProfile,
  resolveEffectiveWeaponSetCount,
  type StatSnapshot,
  statSnapshotFromPobStats,
  type TreeGraph,
  updateBuildMainSocketGroupXml,
} from "@pob4agents/solvers";
import { type DiagnoseResult, diagnoseBuild } from "../audit/deep_audit.js";
import { getEffectiveInversionChance } from "../audit/enemy_resist_audit.js";
import { type EquippedItemsResult, inspectEquippedItems } from "../inspect.js";
import {
  type AllocatedTreeResult,
  inspectAllocatedTree,
  inspectSkillGroups,
  type SkillGroupsResult,
} from "../inspect_tree_skills.js";
import { discoverRuntimeTreeTopology } from "../jewel/radar.js";
import { topologyToTreeGraph } from "../jewel/solver_graph.js";
import {
  detectSocketOccupancyFromItems,
  inferSkillProfileHints,
  type SocketOccupancySummary,
} from "../tree/plan_helpers.js";
import { type PruneBranchInventory, preparePruneBranchInventory } from "../tree/prune_pipeline.js";
import { type AnalyzerWorker, readFiniteNumber, readRecord } from "../worker_adapter.js";
import type { ExtremeP0Result } from "./p0_hygiene.js";
import {
  buildP1BaselineSnapshot,
  collectEnabledSkillNames,
  detectNegativeEnemyEleResists,
  detectSkillSetupAdvisories,
  detectWeaponHandedness,
  hasActiveConditionCritRecentlyInput,
  hasAnyEnabledControlledDestruction,
  hasExistingControlledDestructionInGroup,
} from "./p1_diagnostics.js";
import { calibrateMainSocketGroupInShadow } from "./p1_skill_calibrate.js";
import {
  detectEngineMissingGemsFull,
  extractSkillIntervalMetadataFromEngine,
  resolveEquippedSlotItems,
  resolvePrimarySkillMeta,
} from "./p1_skill_probe.js";
import { extractComputedTriggerStats } from "./p1_trigger_stats.js";

export interface ExtremeP1Result {
  readonly diagnose: DiagnoseResult;
  readonly items: EquippedItemsResult;
  readonly skills: SkillGroupsResult;
  readonly tree: AllocatedTreeResult;
  readonly statSnapshot: StatSnapshot;
  readonly buildProfile: Poe2BuildProfile;
  readonly baseline: ExtremeBaselineSnapshot;
  readonly triggerModel: ExtremeTriggerModel;
  readonly engineMissingGems: readonly ExtremeEngineMissingGem[];
  readonly nonLinearOverlays: readonly ExtremeNonLinearOverlay[];
  readonly inGameChecks: readonly ExtremeInGameCheck[];
  readonly enemyEleResists: EnemyEleResistsContext | null;
  readonly affinityAudit: AffinityAuditResult | null;
  readonly hasRakiataInversion: boolean;
  readonly hasNegativeEnemyResist: boolean;
  readonly negativeEnemyEleResists: NegativeEnemyEleResists;
  readonly hasLuckyAlready: boolean;
  readonly isCritBuild: boolean;
  readonly hasCritTriggerOrDependency: boolean;
  readonly hasExistingControlledDestruction: boolean;
  readonly selectedMainSocketGroup: number;
  readonly originalMainSocketGroup: number;
  readonly mainSocketGroupCalibrated: boolean;
  readonly originalMainSkillName: string;
  readonly selectedMainSkillName: string;
  readonly effectiveShadowXml: string;
  readonly currentWeaponHandedness: "1h" | "2h" | undefined;
  readonly socketOccupancy: SocketOccupancySummary | null;
  readonly treeGraph: TreeGraph | null;
  readonly pruneInventory: PruneBranchInventory | null;
  readonly allocatedSet: ReadonlySet<number>;
  readonly warnings: readonly string[];
}

function detectNonLinearOverlaysAndChecks(params: {
  readonly diagnose: DiagnoseResult;
  readonly p0: ExtremeP0Result;
  readonly primaryDps: number;
  readonly primarySkillName: string;
}): {
  readonly overlays: readonly ExtremeNonLinearOverlay[];
  readonly checks: readonly ExtremeInGameCheck[];
  readonly hasLuckyAlready: boolean;
} {
  const overlays: ExtremeNonLinearOverlay[] = [];
  const checks: ExtremeInGameCheck[] = [];
  const xmlLow = params.p0.shadowXml.toLowerCase();
  const hasLuckyAlready =
    /\blucky\b/i.test(xmlLow) ||
    xmlLow.includes("esh's prowess") ||
    xmlLow.includes("lightning rod");

  if (xmlLow.includes("fulmination")) {
    overlays.push({
      mechanic: "Fulmination Affinity",
      source: "Pale Sovereign's Demand",
      status: "UNSIMULATED",
      reason:
        "PoB2 does not natively simulate Fulmination affinity stacks; excluded from panel edits (R-06).",
      directionHint: "Verify Lightning/Shock uptime in-game; never inject synthetic customMods.",
    });
  }
  if (xmlLow.includes("esh's prowess") || xmlLow.includes("lucky")) {
    overlays.push({
      mechanic: "Esh's Prowess × Lucky Damage",
      source: "Unique / Keystone",
      status: "NON_LINEAR",
      reason:
        "Double-Lucky rolls are non-additive and non-linear; treated as overlay rather than panel multiplier.",
      directionHint: "Avoid stacking redundant Lucky sources (enforced by G1_ILLUSION).",
    });
  }
  if (xmlLow.includes("crushing blows")) {
    overlays.push({
      mechanic: "Crushing Blows",
      source: "Ascendancy / Passive",
      status: "CONDITIONAL",
      reason: "Heavy Stun / Crushing Blows uptime depends on boss stun threshold.",
      directionHint: "Validate stun cadence against Pinnacle bosses in-game.",
    });
  }
  if (xmlLow.includes("agility")) {
    overlays.push({
      mechanic: "Agility",
      source: "Skill / Passive",
      status: "CONDITIONAL",
      reason: "Conditional movement/evasion buff uptime varies by encounter.",
      directionHint: "Verify average uptime in boss encounters.",
    });
  }

  for (const suspect of params.diagnose.audit.unsupportedMods.coreSuspects) {
    overlays.push({
      mechanic: suspect.sourceName,
      source: suspect.slot ?? suspect.sourceKind,
      status: "UNSIMULATED",
      reason: suspect.line,
      directionHint: suspect.impactSummary,
    });
    checks.push({
      id: `unsim:${suspect.sourceName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      category: "unsimulated_mechanic",
      target: suspect.slot ?? suspect.sourceName,
      reason: suspect.line,
      actionRequired: "Verify effective impact in-game; do not approximate via hidden customMods.",
    });
  }

  if (params.primaryDps <= 0) {
    checks.push({
      id: "zero_dps_primary_skill",
      category: "zero_dps_skill",
      target: params.primarySkillName || "Primary Skill",
      reason:
        "Engine reports 0 DPS for primary skill (e.g., missing baseFlags or unsimulated trigger/interval skill).",
      actionRequired:
        "Confirm actual hit damage and proc cadence in-game before committing gear changes.",
    });
  }

  if (params.p0.parsed.hasUhtredsChalice && !params.p0.parsed.hasRunicWard) {
    checks.push({
      id: "sustain_uhtreds_chalice_no_ward",
      category: "sustain_check",
      target: "Uhtred's Chalice",
      reason:
        "Uhtred's Chalice equipped without Runic Ward; self life degen can create a lethal sustain timer.",
      actionRequired:
        "Confirm net positive life recovery in-game or pass --override-json '{\"sustainConfirmed\":true}'.",
    });
  }

  if (
    params.p0.parsed.blueflameConversionPct !== null &&
    params.p0.parsed.blueflameConversionPct < 100
  ) {
    checks.push({
      id: "blueflame_conversion_regression",
      category: "unsimulated_mechanic",
      target: "Blueflame Bracers",
      reason: `Equipped Blueflame conversion is ${params.p0.parsed.blueflameConversionPct}% (< 100%), leaving unconverted Cold/Lightning damage.`,
      actionRequired: "Verify intended partial conversion or upgrade to a 100% Blueflame roll.",
    });
  }

  for (const miss of params.p0.reportDraft.missingUniqueMetadata) {
    if (!miss.injected) {
      checks.push({
        id: `missing_meta:${miss.slot.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
        category: "missing_metadata",
        target: `${miss.slot} (${miss.itemName})`,
        reason: miss.missingField,
        actionRequired:
          "Pass --inject-allocates '<slot>:<notable1>,<notable2>' to include missing notables.",
      });
    }
  }

  if (params.diagnose.audit.affinityAudit?.hasPaleSovereign === true) {
    checks.push({
      id: "affinity_zone_swap_bug",
      category: "zone_swap_bug",
      target: "Pale Sovereign's Demand",
      reason:
        "PoE2 1.0 zone transitions or weapon swaps can temporarily drop Affinity threshold buffs.",
      actionRequired: "Re-confirm active Affinity icon count after zone load / weapon swap.",
    });
  }

  return { overlays, checks, hasLuckyAlready };
}

async function loadTreeTopologyForP1(params: {
  readonly worker: AnalyzerWorker;
  readonly engineDir: string | undefined;
  readonly diagnose: DiagnoseResult;
  readonly items: EquippedItemsResult;
  readonly tree: AllocatedTreeResult;
  readonly warnings: string[];
}): Promise<{
  readonly lockedBridgeNodeIds: readonly number[];
  readonly socketOccupancy: SocketOccupancySummary | null;
  readonly treeGraph: TreeGraph | null;
  readonly pruneInventory: PruneBranchInventory | null;
}> {
  try {
    const topo = await discoverRuntimeTreeTopology(params.worker, {
      engineDir: params.engineDir,
      treeVersion: params.diagnose.versionStamp.treeVersion,
      className: params.diagnose.summary.build.className,
      ascendClassName: params.diagnose.summary.build.ascendClassName,
    });
    if (topo.nodes.size > 0) {
      const { graph } = topologyToTreeGraph(topo);
      const socketOccupancy = detectSocketOccupancyFromItems(
        params.items,
        topo,
        params.tree.allocatedNodes,
      );
      const pruneInventory = preparePruneBranchInventory({
        graph,
        treeState: params.tree,
        characterLevel: params.diagnose.summary.build.level,
        socketOcc: socketOccupancy,
        maxClusterSize: 14,
      });
      return {
        lockedBridgeNodeIds: [...pruneInventory.lockedBridgeNodeIds].sort((a, b) => a - b),
        socketOccupancy,
        treeGraph: graph,
        pruneInventory,
      };
    }
  } catch {
    params.warnings.push(
      "Tree topology unavailable for LOCKED_BRIDGE scan; skipped bridge enumeration.",
    );
  }
  return {
    lockedBridgeNodeIds: [],
    socketOccupancy: null,
    treeGraph: null,
    pruneInventory: null,
  };
}

function buildTriggerModelForP1(params: {
  readonly engineDir: string | undefined;
  readonly skills: SkillGroupsResult;
  readonly items: EquippedItemsResult;
  readonly statsMap: Readonly<Record<string, unknown>>;
  readonly treeGraph: TreeGraph | null;
  readonly allocatedNodes: readonly number[];
  readonly effectiveShadowXml: string;
  readonly primarySkillName: string;
  readonly primarySkillId: string;
  readonly primarySkillSource: string;
  readonly primarySkillTypes: readonly string[] | undefined;
  readonly isSpell: boolean;
  readonly isTriggeredHint: boolean;
  readonly primaryDps: number;
  readonly avgHit: number;
  readonly speed: number;
  readonly groupSpeedByName: ReadonlyMap<string, number>;
}): ExtremeTriggerModel {
  const enabledSkillsText = collectEnabledSkillNames(params.skills);
  const candidateTriggerSkill =
    detectKnownTriggerSkillFromText(enabledSkillsText) ??
    detectKnownTriggerSkillFromText(params.effectiveShadowXml);
  const associatedTriggerSkill =
    candidateTriggerSkill !== undefined &&
    hasTriggerSkillAssociation({
      primarySkillName: params.primarySkillName,
      primarySkillId: params.primarySkillId,
      primarySkillSource: params.primarySkillSource,
      primarySkillTypes: params.primarySkillTypes,
      candidateTriggerSkill,
      buildXmlText: params.effectiveShadowXml,
    })
      ? candidateTriggerSkill
      : undefined;
  const triggerSkillAps =
    associatedTriggerSkill !== undefined
      ? (params.groupSpeedByName.get(associatedTriggerSkill.toLowerCase()) ??
        (params.speed > 0 ? params.speed : undefined))
      : params.speed > 0
        ? params.speed
        : undefined;
  const hasTemporalis = params.effectiveShadowXml.toLowerCase().includes("temporalis");
  const intervalMeta = extractSkillIntervalMetadataFromEngine({
    engineDir: params.engineDir,
    skillId: params.primarySkillId,
    skillName: params.primarySkillName,
    equippedItems: resolveEquippedSlotItems(params.items),
  });
  const computed = extractComputedTriggerStats({
    statsMap: params.statsMap,
    intervalMeta,
    items: params.items,
    treeGraph: params.treeGraph,
    allocatedNodes: params.allocatedNodes,
    isSpell: params.isSpell,
    isTriggered: params.isTriggeredHint || associatedTriggerSkill !== undefined,
    shadowXml: params.effectiveShadowXml,
  });
  return evaluateTriggerModel({
    skillName: params.primarySkillName || "Primary Skill",
    triggerSkillName: associatedTriggerSkill,
    avgHit: params.avgHit,
    rawPanelDps: params.primaryDps,
    triggerAps: triggerSkillAps,
    ...(computed.durationSec !== undefined ? { durationSec: computed.durationSec } : {}),
    ...(computed.cdrPct !== undefined ? { cdrPct: computed.cdrPct } : {}),
    ...(intervalMeta.spawnIntervalSec !== undefined
      ? { spawnIntervalSec: intervalMeta.spawnIntervalSec }
      : {}),
    ...(intervalMeta.activeLimit !== undefined ? { activeLimit: intervalMeta.activeLimit } : {}),
    hasTemporalis,
  });
}

function resolveCritAndProfileForP1(params: {
  readonly numericStats: Readonly<Record<string, number>>;
  readonly statsMap: Readonly<Record<string, unknown>>;
  readonly allocatedKeystones: readonly string[];
  readonly selectedMainSocketGroup: number;
  readonly triggerModel: ExtremeTriggerModel;
  readonly skillHints: ReturnType<typeof inferSkillProfileHints>;
  readonly skills: SkillGroupsResult;
  readonly effectiveShadowXml: string;
}): {
  readonly buildProfile: Poe2BuildProfile;
  readonly hasCritTriggerOrDependency: boolean;
  readonly isCritBuild: boolean;
  readonly hasExistingControlledDestruction: boolean;
} {
  const hasControlledDestructionInMain = hasExistingControlledDestructionInGroup(
    params.skills,
    params.selectedMainSocketGroup,
  );
  const hasControlledDestructionInAny = hasAnyEnabledControlledDestruction(params.skills);
  const buildProfile = inferPoe2BuildProfile({
    baseStats: params.numericStats,
    allocatedKeystones: params.allocatedKeystones,
    hasControlledDestruction: hasControlledDestructionInMain,
    isTriggered: params.triggerModel.kind !== "standard" || params.skillHints?.isTriggered === true,
    skillHints: params.skillHints,
  });
  const critChance = readFiniteNumber(params.statsMap, "CritChance", 0);
  const enabledSkillsLow = collectEnabledSkillNames(params.skills).toLowerCase();
  const keystonesLow = new Set(params.allocatedKeystones.map((k) => k.trim().toLowerCase()));
  const hasHardCritMechanic =
    enabledSkillsLow.includes("cast on critical") ||
    enabledSkillsLow.includes("castoncrit") ||
    keystonesLow.has("elemental overload");
  const hasExplicitCritRecently =
    hasActiveConditionCritRecentlyInput(params.effectiveShadowXml) &&
    !hasControlledDestructionInMain &&
    !(!buildProfile.isCrit && !hasHardCritMechanic && hasControlledDestructionInAny);
  const hasCritTriggerOrDependency =
    !hasControlledDestructionInMain && (hasHardCritMechanic || hasExplicitCritRecently);
  const isCritBuild =
    !hasControlledDestructionInMain &&
    (buildProfile.isCrit || (hasCritTriggerOrDependency && critChance > 0));
  const hasExistingControlledDestruction =
    hasControlledDestructionInMain ||
    (!isCritBuild && !hasCritTriggerOrDependency && hasControlledDestructionInAny);
  return {
    buildProfile,
    hasCritTriggerOrDependency,
    isCritBuild,
    hasExistingControlledDestruction,
  };
}

function extractNumericStatsMap(statsPayload: Readonly<Record<string, unknown>>): {
  readonly statsMap: Readonly<Record<string, unknown>>;
  readonly numericStats: Readonly<Record<string, number>>;
} {
  const rawStats = readRecord(statsPayload, "stats");
  const statsMap = Object.keys(rawStats).length > 0 ? rawStats : statsPayload;
  const numericStats: Record<string, number> = {};
  for (const [k, v] of Object.entries(statsMap)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      numericStats[k] = v;
    }
  }
  return { statsMap, numericStats };
}

/**
 * Phase P1: Pre-Flight Self-Audit running against the active (shadow-cleaned) CoW build.
 */
export async function runExtremeP1Audit(
  worker: AnalyzerWorker,
  p0: ExtremeP0Result,
  options: {
    readonly targetSlot: string;
    readonly overcap: number;
    readonly chaosFloor: number;
    readonly mainGroup?: number | undefined;
    readonly engineDir?: string | undefined;
    readonly assetsDir?: string | undefined;
  },
): Promise<ExtremeP1Result> {
  const warnings: string[] = [];
  const engineDir = options.engineDir ?? worker.engineDir;

  const [preSkills, preStatsPayload] = await Promise.all([
    inspectSkillGroups(worker, { full: false, engineDir }),
    worker.call("get_stats", {}, 20_000),
  ]);
  const preRawStats = readRecord(preStatsPayload, "stats");
  const preStatsMap = Object.keys(preRawStats).length > 0 ? preRawStats : preStatsPayload;
  const calibration = await calibrateMainSocketGroupInShadow({
    worker,
    skills: preSkills,
    currentStatsMap: preStatsMap,
    explicitMainGroup: options.mainGroup,
    engineDir,
  });
  if (calibration.warning !== null) {
    warnings.push(calibration.warning);
  }
  const effectiveShadowXml = calibration.calibrated
    ? updateBuildMainSocketGroupXml(p0.shadowXml, calibration.selectedGroup)
    : p0.shadowXml;

  const diagnose = await diagnoseBuild(worker, {
    overcapTarget: options.overcap,
    chaosFloor: options.chaosFloor,
    engineDir,
    assetsDir: options.assetsDir,
    target: options.targetSlot,
    allRed: false,
  });

  const [items, skills, tree, statsPayload] = await Promise.all([
    inspectEquippedItems(worker, { includeRaw: true, full: false }),
    inspectSkillGroups(worker, { full: false, engineDir }),
    inspectAllocatedTree(worker),
    worker.call("get_stats", {}, 20_000),
  ]);

  const { statsMap, numericStats } = extractNumericStatsMap(statsPayload);
  const statSnapshot = statSnapshotFromPobStats(statsMap, {
    level: diagnose.summary.build.level,
    ascendancy: diagnose.summary.build.ascendClassName,
  });
  const hardFloorsMet = allHardFloorsMet(statSnapshot, options.chaosFloor, options.overcap);

  const selectedMainSocketGroup = calibration.selectedGroup;
  const allocatedKeystones = tree.keystones.map((n) => n.name);
  const { primarySkillName, primarySkillId, primarySkillSource, primarySkillTypes } =
    resolvePrimarySkillMeta(skills, selectedMainSocketGroup);
  const skillHints = inferSkillProfileHints(skills, selectedMainSocketGroup);

  const allocatedSet = new Set<number>(tree.allocatedNodes);
  const maxWeaponSets = resolveEffectiveWeaponSetCount(
    {
      unlockContext: {
        ascendancyName: diagnose.summary.build.ascendClassName,
        allocatedNodeIds: allocatedSet,
      },
      candidates: [],
    },
    allocatedSet,
  );
  const { lockedBridgeNodeIds, socketOccupancy, treeGraph, pruneInventory } =
    await loadTreeTopologyForP1({
      worker,
      engineDir,
      diagnose,
      items,
      tree,
      warnings,
    });

  const primaryDps =
    readFiniteNumber(statsMap, "CombinedDPS", 0) ||
    readFiniteNumber(statsMap, "TotalDPS", 0) ||
    readFiniteNumber(statsMap, "CombinedAvg", 0);
  const avgHit =
    readFiniteNumber(statsMap, "AverageDamage", 0) || readFiniteNumber(statsMap, "AverageHit", 0);
  const speed = readFiniteNumber(statsMap, "Speed", 0);
  const triggerModel = buildTriggerModelForP1({
    engineDir,
    skills,
    items,
    statsMap,
    treeGraph,
    allocatedNodes: tree.allocatedNodes,
    effectiveShadowXml,
    primarySkillName,
    primarySkillId,
    primarySkillSource,
    primarySkillTypes,
    isSpell: skillHints?.isSpell === true,
    isTriggeredHint: skillHints?.isTriggered === true,
    primaryDps,
    avgHit,
    speed,
    groupSpeedByName: calibration.groupSpeedByName,
  });

  const {
    buildProfile,
    hasCritTriggerOrDependency,
    isCritBuild,
    hasExistingControlledDestruction,
  } = resolveCritAndProfileForP1({
    numericStats,
    statsMap,
    allocatedKeystones,
    selectedMainSocketGroup,
    triggerModel,
    skillHints,
    skills,
    effectiveShadowXml,
  });

  const engineMissingGems = detectEngineMissingGemsFull(skills, engineDir);
  const enemyEleResists = diagnose.audit.enemyEleResists ?? null;
  const hasRakiataInversion = getEffectiveInversionChance(enemyEleResists) > 0.5;
  const negativeEnemyEleResists = detectNegativeEnemyEleResists(
    enemyEleResists,
    effectiveShadowXml,
  );
  const hasNegativeEnemyResist =
    negativeEnemyEleResists.fire ||
    negativeEnemyEleResists.cold ||
    negativeEnemyEleResists.lightning;
  const { overlays, checks, hasLuckyAlready } = detectNonLinearOverlaysAndChecks({
    diagnose,
    p0,
    primaryDps,
    primarySkillName,
  });
  const skillSetupAdvisories = detectSkillSetupAdvisories({ skills, items });
  warnings.push(...skillSetupAdvisories.warnings);
  const allChecks: readonly ExtremeInGameCheck[] = [...checks, ...skillSetupAdvisories.checks];

  const baseline = buildP1BaselineSnapshot({
    primaryDps,
    statSnapshot,
    statsMap,
    hardFloorsMet,
    className: diagnose.summary.build.className,
    ascendClassName: diagnose.summary.build.ascendClassName,
    level: diagnose.summary.build.level,
    calibration,
    maxWeaponSets,
    lockedBridgeNodeIds,
    buildProfile,
    verisiumAnvilAlerts: p0.parsed.verisiumAnvilAlerts,
  });

  return {
    diagnose,
    items,
    skills,
    tree,
    statSnapshot,
    buildProfile,
    baseline,
    triggerModel,
    engineMissingGems,
    nonLinearOverlays: overlays,
    inGameChecks: allChecks,
    enemyEleResists,
    affinityAudit: diagnose.audit.affinityAudit ?? null,
    hasRakiataInversion,
    hasNegativeEnemyResist,
    negativeEnemyEleResists,
    hasLuckyAlready,
    isCritBuild,
    hasCritTriggerOrDependency,
    hasExistingControlledDestruction,
    selectedMainSocketGroup,
    originalMainSocketGroup: calibration.originalGroup,
    mainSocketGroupCalibrated: calibration.calibrated,
    originalMainSkillName: calibration.originalSkillName,
    selectedMainSkillName: calibration.selectedSkillName,
    effectiveShadowXml,
    currentWeaponHandedness: detectWeaponHandedness(items),
    socketOccupancy,
    treeGraph,
    pruneInventory,
    allocatedSet,
    warnings,
  };
}
