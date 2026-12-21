// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { readBooleanOr, readStringOr } from "@pob4agents/core";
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
  inferPoe2BuildProfile,
  type Poe2BuildProfile,
  resolveEffectiveWeaponSetCount,
  type StatSnapshot,
  statSnapshotFromPobStats,
  type TreeGraph,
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
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";
import type { ExtremeP0Result } from "./p0_hygiene.js";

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
  readonly hasLuckyAlready: boolean;
  readonly currentWeaponHandedness: "1h" | "2h" | undefined;
  readonly socketOccupancy: SocketOccupancySummary | null;
  readonly treeGraph: TreeGraph | null;
  readonly pruneInventory: PruneBranchInventory | null;
  readonly allocatedSet: ReadonlySet<number>;
  readonly warnings: readonly string[];
}

function readSkillsLuaText(engineDir: string | undefined): string {
  if (engineDir === undefined || engineDir.trim().length === 0) {
    return "";
  }
  const skillsDir = path.join(engineDir, "PoE2", "Data", "Skills");
  if (!fs.existsSync(skillsDir)) {
    return "";
  }
  const chunks: string[] = [];
  for (const name of fs.readdirSync(skillsDir)) {
    if (!name.endsWith(".lua")) {
      continue;
    }
    if (name.startsWith("sup_") || name.startsWith("act_")) {
      try {
        chunks.push(fs.readFileSync(path.join(skillsDir, name), "utf8"));
      } catch {
        // Best-effort engine skill scan
      }
    }
  }
  return chunks.join("\n");
}

function detectEngineMissingGems(
  skills: SkillGroupsResult,
  engineDir: string | undefined,
): readonly ExtremeEngineMissingGem[] {
  const skillsLua = readSkillsLuaText(engineDir);
  if (skillsLua.length === 0) {
    return [];
  }
  const lowLua = skillsLua.toLowerCase();
  const missing: ExtremeEngineMissingGem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < skills.groups.length; i += 1) {
    const grp = skills.groups[i];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const name = (readStringOr(gem, "name") || readStringOr(gem, "nameSpec")).trim();
      const skillId = readStringOr(gem, "skillId").trim();
      if (name.length === 0 || seen.has(name.toLowerCase())) {
        continue;
      }
      const foundByName = lowLua.includes(`name = "${name.toLowerCase()}"`);
      const foundById = skillId.length > 0 && lowLua.includes(`skills["${skillId.toLowerCase()}"]`);
      if (!foundByName && !foundById) {
        seen.add(name.toLowerCase());
        const isSupport = readBooleanOr(gem, "support", false);
        missing.push({
          gemName: name,
          groupIndex: i + 1,
          role: isSupport ? "support" : "active",
          fallbackPlaceholder: isSupport ? "Added Lightning Damage" : "Arc",
          reason: `Gem '${name}' not found in local engine Data/Skills/{sup,act}_*.lua; export will use safe placeholder mapping.`,
        });
      }
    }
  }
  return missing;
}

const TWO_HAND_WEAPON_RE =
  /\b(?:staff|quarterstaff|warstaff|two\s+hand|two-hand|maul|greatmace|greataxe|greatsword|warhammer|greatbow|bow|crossbow|spear)\b/i;
const ONE_HAND_WEAPON_RE =
  /\b(?:wand|sceptre|one\s+hand|one-hand|dagger|claw|flail|rapier|focus|shield|buckler)\b/i;

function detectWeaponHandedness(items: EquippedItemsResult): "1h" | "2h" | undefined {
  let hasWeapon1 = false;
  let hasWeapon2 = false;
  let weapon1Text = "";
  for (const item of items.items) {
    const slot = readStringOr(item, "slot").toLowerCase();
    const raw = readStringOr(item, "raw");
    const base = readStringOr(item, "baseName");
    if (slot === "weapon 1" || slot === "weapon1") {
      hasWeapon1 = true;
      weapon1Text = `${base} ${raw}`;
    } else if (slot === "weapon 2" || slot === "weapon2") {
      hasWeapon2 = true;
    }
  }
  if (!hasWeapon1) {
    return undefined;
  }
  if (TWO_HAND_WEAPON_RE.test(weapon1Text)) {
    return "2h";
  }
  if (hasWeapon2 || ONE_HAND_WEAPON_RE.test(weapon1Text)) {
    return "1h";
  }
  return undefined;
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

function buildBuildProfileTags(profile: Poe2BuildProfile): readonly string[] {
  const tags: string[] = [];
  if (profile.isCi) tags.push("CI");
  if (profile.isEsPrimary) tags.push("ES");
  if (profile.isManaPrimary) tags.push("Mana");
  if (profile.hasEldritchBattery) tags.push("EldritchBattery");
  if (profile.hasMindOverMatter) tags.push("MindOverMatter");
  if (profile.isArmourPrimary) tags.push("Armour");
  if (profile.isEvasionPrimary) tags.push("Evasion");
  if (profile.isBlockBuild) tags.push("Block");
  if (profile.isSpell) tags.push("Spell");
  if (profile.isAttack) tags.push("Attack");
  if (profile.isMinion) tags.push("Minion");
  if (profile.isCrit) tags.push("Crit");
  if (profile.isDot) tags.push("DoT");
  tags.push(profile.primaryDamageType);
  return tags;
}

function collectEnabledSkillNames(skills: SkillGroupsResult): string {
  const parts: string[] = [];
  for (const grp of skills.groups) {
    if (grp.enabled === false) {
      continue;
    }
    const label = readStringOr(grp, "label");
    if (label.length > 0) parts.push(label);
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) continue;
      parts.push(readStringOr(gem, "name"), readStringOr(gem, "nameSpec"));
    }
  }
  return parts.join(" ");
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
    readonly engineDir?: string | undefined;
    readonly assetsDir?: string | undefined;
  },
): Promise<ExtremeP1Result> {
  const warnings: string[] = [];
  const diagnose = await diagnoseBuild(worker, {
    overcapTarget: options.overcap,
    chaosFloor: options.chaosFloor,
    engineDir: options.engineDir ?? worker.engineDir,
    assetsDir: options.assetsDir,
    target: options.targetSlot,
    allRed: false,
  });

  const [items, skills, tree, statsPayload] = await Promise.all([
    inspectEquippedItems(worker, { includeRaw: true, full: false }),
    inspectSkillGroups(worker, { full: false }),
    inspectAllocatedTree(worker),
    worker.call("get_stats", {}, 20_000),
  ]);

  const rawStats = readRecord(statsPayload, "stats");
  const statsMap = Object.keys(rawStats).length > 0 ? rawStats : statsPayload;
  const numericStats: Record<string, number> = {};
  for (const [k, v] of Object.entries(statsMap)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      numericStats[k] = v;
    }
  }

  const statSnapshot = statSnapshotFromPobStats(statsMap, {
    level: diagnose.summary.build.level,
    ascendancy: diagnose.summary.build.ascendClassName,
  });
  const hardFloorsMet = allHardFloorsMet(statSnapshot, options.chaosFloor, options.overcap);

  const allocatedKeystones = tree.keystones.map((n) => n.name);
  const mainGroupRec = skills.groups[Math.max(0, skills.mainSocketGroup - 1)];
  const primarySkillName =
    skills.activeSkillDetails[0]?.name ??
    (mainGroupRec !== undefined ? readStringOr(mainGroupRec, "label") : "");

  // Reuse inferSkillProfileHints(skills) so primaryDamageType/isSpell/isAttack are accurately resolved!
  const skillHints = inferSkillProfileHints(skills);
  const buildProfile = inferPoe2BuildProfile({
    baseStats: numericStats,
    allocatedKeystones,
    skillHints,
  });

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

  let lockedBridgeNodeIds: readonly number[] = [];
  let socketOccupancy: SocketOccupancySummary | null = null;
  let treeGraph: TreeGraph | null = null;
  let pruneInventory: PruneBranchInventory | null = null;
  try {
    const topo = await discoverRuntimeTreeTopology(worker, {
      engineDir: options.engineDir ?? worker.engineDir,
      treeVersion: diagnose.versionStamp.treeVersion,
      className: diagnose.summary.build.className,
      ascendClassName: diagnose.summary.build.ascendClassName,
    });
    if (topo.nodes.size > 0) {
      const { graph } = topologyToTreeGraph(topo);
      treeGraph = graph;
      socketOccupancy = detectSocketOccupancyFromItems(items, topo, tree.allocatedNodes);
      pruneInventory = preparePruneBranchInventory({
        graph,
        treeState: tree,
        characterLevel: diagnose.summary.build.level,
        socketOcc: socketOccupancy,
        maxClusterSize: 14,
      });
      lockedBridgeNodeIds = [...pruneInventory.lockedBridgeNodeIds].sort((a, b) => a - b);
    }
  } catch {
    warnings.push("Tree topology unavailable for LOCKED_BRIDGE scan; skipped bridge enumeration.");
  }

  const primaryDps =
    readFiniteNumber(statsMap, "CombinedDPS", 0) || readFiniteNumber(statsMap, "TotalDPS", 0);
  const avgHit = readFiniteNumber(statsMap, "AverageDamage", 0);
  const speed = readFiniteNumber(statsMap, "Speed", 0);
  const enabledSkillsText = collectEnabledSkillNames(skills);
  const detectedTriggerSkill =
    detectKnownTriggerSkillFromText(enabledSkillsText) ??
    detectKnownTriggerSkillFromText(p0.shadowXml);
  const hasTemporalis = p0.shadowXml.toLowerCase().includes("temporalis");

  const triggerModel = evaluateTriggerModel({
    skillName: primarySkillName || "Primary Skill",
    triggerSkillName: detectedTriggerSkill,
    avgHit,
    rawPanelDps: primaryDps,
    triggerAps: speed > 0 ? speed : undefined,
    hasTemporalis,
  });

  const engineMissingGems = detectEngineMissingGems(skills, options.engineDir ?? worker.engineDir);
  const enemyEleResists = diagnose.audit.enemyEleResists ?? null;
  const hasRakiataInversion = getEffectiveInversionChance(enemyEleResists) > 0.5;
  const { overlays, checks, hasLuckyAlready } = detectNonLinearOverlaysAndChecks({
    diagnose,
    p0,
    primaryDps,
    primarySkillName,
  });

  const baseline: ExtremeBaselineSnapshot = {
    dps: roundTo(primaryDps, 2),
    ehp: roundTo(statSnapshot.totalEhp, 2),
    life: roundTo(readFiniteNumber(statsMap, "Life", 0), 2),
    energyShield: roundTo(readFiniteNumber(statsMap, "EnergyShield", 0), 2),
    mana: roundTo(readFiniteNumber(statsMap, "Mana", 0), 2),
    spiritUnreserved: roundTo(statSnapshot.spiritUnreserved, 2),
    hardFloorsMet,
    className: diagnose.summary.build.className,
    ascendClassName: diagnose.summary.build.ascendClassName,
    level: diagnose.summary.build.level,
    maxWeaponSets,
    lockedBridgeNodeIds,
    buildProfileTags: buildBuildProfileTags(buildProfile),
    verisiumAnvilAlerts: p0.parsed.verisiumAnvilAlerts,
  };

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
    inGameChecks: checks,
    enemyEleResists,
    affinityAudit: diagnose.audit.affinityAudit ?? null,
    hasRakiataInversion,
    hasLuckyAlready,
    currentWeaponHandedness: detectWeaponHandedness(items),
    socketOccupancy,
    treeGraph,
    pruneInventory,
    allocatedSet,
    warnings,
  };
}
