// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { ExtremeShadowConfigSpec } from "@pob4agents/schema";
import {
  applyRunesToItemRaw,
  buildPoe2ProxyJewelTemplate,
  buildSingleSocketRunePlan,
  type ExtremeCandidateInput,
  resolveItemAugmentTypes,
} from "@pob4agents/solvers";
import { evalItemRawDeltasLive, evaluateRunesLive } from "../eval/live_eval.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import { rankBuildSupports } from "../supports/rank_supports.js";
import { evaluatePruneBranchesLive } from "../tree/prune_pipeline.js";
import { type AnalyzerWorker, roundTo } from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";

export interface ExtremeMiningOptions {
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
}

export interface ExtremeMiningResult {
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly appliedShadowNames: ReadonlySet<string>;
  readonly warnings: readonly string[];
}

const SUPPORT_EVAL_POOL_CAP = 60;

function remainingTimeoutMs(options: ExtremeMiningOptions, capMs = 60_000): number {
  const remainingSec = options.maxSeconds - options.elapsedSecondsFn();
  return Math.max(1_000, Math.min(capMs, Math.round(remainingSec * 1_000)));
}

function hasRemainingTime(options: ExtremeMiningOptions, minSeconds = 2): boolean {
  return options.maxSeconds - options.elapsedSecondsFn() >= minSeconds;
}

function classifySupportTier(
  isLineage: boolean,
  deltaDpsPct: number,
): "budget" | "balanced" | "endgame" | "boss" {
  if (isLineage) {
    return deltaDpsPct >= 15 ? "endgame" : "boss";
  }
  return deltaDpsPct >= 8 ? "budget" : "balanced";
}

function isPenetrationSensitiveName(name: string): boolean {
  const low = name.toLowerCase();
  return low.includes("penetration") || low.includes("exposure") || low.includes("weakspot");
}

function isAttackSpeedSupportName(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes("rapid attacks") ||
    low.includes("faster attacks") ||
    low.includes("martial tempo") ||
    low.includes("attack speed")
  );
}

async function mineSupportCandidates(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
  shadows: readonly ExtremeShadowConfigSpec[],
  options: ExtremeMiningOptions,
  appliedShadowNames: Set<string>,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (worker.getCaps().supportRankKernel !== true) {
    warnings.push("Support mining skipped: supportRankKernel capability unavailable.");
    return [];
  }
  if (!hasRemainingTime(options)) {
    return [];
  }

  const out: ExtremeCandidateInput[] = [];
  const subzeroSpec = shadows.find((s) => s.name === "SHADOW_SUBZERO_RES");
  const bossSpec = shadows.find((s) => s.name === "SHADOW_BOSS");

  try {
    // Strictly serial CoW calls on single daemon (Invariant I3) with remaining wall-clock timeoutMs.
    const rawRank = await rankBuildSupports(worker, {
      engineDir: options.engineDir ?? worker.engineDir,
      assetsDir: options.assetsDir,
      rank: "dps",
      top: 12,
      maxCandidates: SUPPORT_EVAL_POOL_CAP,
      timeoutMs: remainingTimeoutMs(options, 90_000),
    });

    const subzeroByName = new Map<string, number>();
    let subzeroSucceeded = false;
    if (subzeroSpec !== undefined && hasRemainingTime(options)) {
      const subRes = await rankBuildSupports(worker, {
        engineDir: options.engineDir ?? worker.engineDir,
        assetsDir: options.assetsDir,
        rank: "dps",
        top: SUPPORT_EVAL_POOL_CAP,
        maxCandidates: SUPPORT_EVAL_POOL_CAP,
        configOverrides: subzeroSpec.configOverrides,
        timeoutMs: remainingTimeoutMs(options, 90_000),
      }).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`SHADOW_SUBZERO_RES support pass failed (${msg.slice(0, 120)}).`);
        return null;
      });
      if (subRes !== null) {
        subzeroSucceeded = true;
        appliedShadowNames.add("SHADOW_SUBZERO_RES");
        for (const row of subRes.ranked) {
          subzeroByName.set(row.name.toLowerCase(), row.dpsPct);
        }
      }
    }

    const bossByName = new Map<string, number>();
    if (bossSpec !== undefined && hasRemainingTime(options)) {
      const bossRes = await rankBuildSupports(worker, {
        engineDir: options.engineDir ?? worker.engineDir,
        assetsDir: options.assetsDir,
        rank: "dps",
        top: SUPPORT_EVAL_POOL_CAP,
        maxCandidates: SUPPORT_EVAL_POOL_CAP,
        configOverrides: bossSpec.configOverrides,
        timeoutMs: remainingTimeoutMs(options, 90_000),
      }).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`SHADOW_BOSS support pass failed (${msg.slice(0, 120)}).`);
        return null;
      });
      if (bossRes !== null) {
        appliedShadowNames.add("SHADOW_BOSS");
        for (const row of bossRes.ranked) {
          bossByName.set(row.name.toLowerCase(), row.dpsPct);
        }
      }
    }

    for (const row of rawRank.ranked) {
      if (row.dpsPct <= 0 && row.ehpPct <= 0) {
        continue;
      }
      const key = row.name.toLowerCase();
      const shadowSubzero = subzeroByName.get(key);
      const shadowBoss = bossByName.get(key);
      const isLineage = row.isLineage === true;
      const shadowMissingForPen =
        (!subzeroSucceeded || shadowSubzero === undefined) &&
        row.dpsPct > 1.5 &&
        isPenetrationSensitiveName(row.name);
      const modLines: string[] = [row.name];
      if (row.gemFamily !== undefined && row.gemFamily.length > 0) {
        modLines.push(`Family: ${row.gemFamily}`);
      }

      out.push({
        id: `support:${key.replace(/[^a-z0-9]+/g, "_")}`,
        label: `Support: ${row.name}`,
        kind: "support",
        tierHint: classifySupportTier(isLineage, row.dpsPct),
        slot: `SkillGroup#${rawRank.groupIndex}`,
        gemName: row.name,
        isLineage,
        deltaDpsPct: roundTo(row.dpsPct, 2),
        deltaEhpPct: roundTo(row.ehpPct, 2),
        ...(shadowSubzero !== undefined ? { shadowSubzeroDpsPct: roundTo(shadowSubzero, 2) } : {}),
        ...(shadowBoss !== undefined ? { shadowBossDpsPct: roundTo(shadowBoss, 2) } : {}),
        ...(shadowMissingForPen ? { shadowUnavailable: true } : {}),
        ...(isAttackSpeedSupportName(row.name) ? { addedAttackSpeedPct: 20 } : {}),
        modLines,
        unverifiedZeroDps: p1.baseline.dps <= 0 && row.dpsPct === 0,
        mutation: {
          kind: "support_add",
          groupIndex: rawRank.groupIndex,
          gemName: row.name,
          gemId: row.gemId,
          skillId: row.skillId,
          level: row.level,
          quality: row.quality,
        },
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`Support mining degraded (${msg.slice(0, 140)}).`);
  }

  return out;
}

async function mineRuneCandidatesLive(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
  options: ExtremeMiningOptions,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (!hasRemainingTime(options, 4)) {
    return [];
  }
  let catalog: ReturnType<typeof loadRuneInstillCatalogFromDir> | null = null;
  try {
    const assets = locatePoe2Assets({ assetsDir: options.assetsDir });
    catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
  } catch {
    warnings.push("Rune catalog unavailable; skipped live rune mining.");
    return [];
  }

  const out: ExtremeCandidateInput[] = [];
  const isShaman = p1.baseline.ascendClassName.toLowerCase().includes("shaman");
  const divineRateEx = PriceBook.build().divineRateEx;
  let slotsEvaluated = 0;

  for (const item of p1.items.items) {
    if (!hasRemainingTime(options, 4) || slotsEvaluated >= 4) {
      break;
    }
    const slot = readStringOr(item, "slot").trim();
    const rawText = readStringOr(item, "raw");
    const baseName = readStringOr(item, "baseName").trim();
    const itemType = readStringOr(item, "type").trim() || slot;
    if (slot.length === 0 || rawText.length === 0) {
      continue;
    }
    const slotLow = slot.toLowerCase();
    if (slotLow.includes("jewel") || slotLow.includes("flask") || slotLow.includes("charm")) {
      continue;
    }
    const parity = resolveItemAugmentTypes({
      itemType,
      rawText,
      baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    if (parity.runeSocketCount <= 0) {
      continue;
    }

    slotsEvaluated += 1;
    const immutableFlag = detectImmutableItemFlag(rawText) ?? undefined;
    try {
      const liveReport = await evaluateRunesLive(worker, {
        catalog,
        slot,
        itemType,
        rawItemText: rawText,
        baseName,
        charLevel: p1.baseline.level || 90,
        isShaman,
        topLiveEval: 4,
        limit: 2,
      });
      for (const w of liveReport.warnings) {
        if (!warnings.includes(w)) {
          warnings.push(w);
        }
      }
      if (liveReport.evalMode !== "live_cow") {
        warnings.push(
          `[rune-unmeasured] Slot '${slot}' rune evaluation degraded to '${liveReport.evalMode}'; offline heuristic score quarantined and excluded from live DPS selection.`,
        );
        const degradedTop = liveReport.topCandidates[0];
        if (degradedTop !== undefined) {
          out.push({
            id: `rune:${slotLow.replace(/[^a-z0-9]+/g, "_")}:${degradedTop.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
            label: `Unmeasured Rune on ${slot}: ${degradedTop.name} (degraded ${liveReport.evalMode})`,
            kind: "rune",
            tierHint: "budget",
            slot,
            baseName,
            deltaDpsPct: 0,
            deltaEhpPct: 0,
            unverifiedZeroDps: true,
          });
        }
        continue;
      }

      const top = liveReport.topCandidates[0];
      if (top === undefined || (top.gainPct <= 0 && (top.deltaEhpPct ?? 0) <= 0)) {
        continue;
      }
      const hasOpenSocket = parity.existingRunes.length < parity.runeSocketCount;
      const alreadyEquipped = parity.existingRunes.some(
        (rn) => rn.trim().toLowerCase() === top.name.trim().toLowerCase(),
      );
      if (alreadyEquipped && !hasOpenSocket) {
        continue;
      }

      // Single-socket parity: mutate ONLY the 1 target socket evaluated by evaluateRunesLive.
      const plan = buildSingleSocketRunePlan(parity, top.name);
      if (plan === null) {
        warnings.push(
          `[rune-skipped] No editable rune socket available on '${slot}' for '${top.name}'.`,
        );
        continue;
      }
      const appliedRaw = applyRunesToItemRaw(rawText, plan.targetRunes, catalog, {
        itemType,
        baseName,
        charLevel: p1.baseline.level || 90,
        isShaman,
        allowOverwriteBound: false,
      });
      if (!appliedRaw.ok) {
        warnings.push(
          `[rune-raw-failed] Dropped rune candidate '${top.name}' on '${slot}' (${appliedRaw.error.message}).`,
        );
        continue;
      }

      const isEhpMetric = liveReport.metric.toLowerCase().includes("ehp");
      const deltaDpsPct = isEhpMetric ? 0 : roundTo(top.gainPct, 2);
      const deltaEhpPct = isEhpMetric ? roundTo(top.gainPct, 2) : roundTo(top.deltaEhpPct ?? 0, 2);
      const rawMods = top.details.effectiveMods ?? top.details.mods;
      const modLines = Array.isArray(rawMods)
        ? rawMods.filter((m): m is string => typeof m === "string")
        : undefined;
      const estimatedCostDiv =
        divineRateEx > 0 && top.costEx > 0 ? roundTo(top.costEx / divineRateEx, 3) : undefined;

      out.push({
        id: `rune:${slotLow.replace(/[^a-z0-9]+/g, "_")}:${top.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
        label: `Socket #${plan.targetSocketIndex + 1} on ${slot}: ${top.name}`,
        kind: "rune",
        tierHint: top.costEx > 200 ? "endgame" : "budget",
        slot,
        baseName,
        deltaDpsPct,
        deltaEhpPct,
        ...(estimatedCostDiv !== undefined ? { estimatedCostDiv } : {}),
        targetItemImmutableFlag: immutableFlag,
        overwritesSocketBound: false,
        ...(modLines !== undefined && modLines.length > 0 ? { modLines } : {}),
        mutation: { kind: "equip_item", slot, rawItemText: appliedRaw.value },
      });
    } catch {
      warnings.push(`Live rune evaluation skipped on slot '${slot}' (engine tooltip unavailable).`);
    }
  }

  return out;
}

async function mineTreePruneCandidatesLive(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
  options: ExtremeMiningOptions,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (
    !hasRemainingTime(options, 5) ||
    p1.treeGraph === null ||
    p1.pruneInventory === null ||
    p1.socketOccupancy === null ||
    p1.pruneInventory.prunableAll.length === 0
  ) {
    return [];
  }
  try {
    const pruneRes = await evaluatePruneBranchesLive(worker, {
      graph: p1.treeGraph,
      inventory: p1.pruneInventory,
      socketOcc: p1.socketOccupancy,
      limit: 3,
      evalCap: 12,
    });
    warnings.push(...pruneRes.pruneWarnings);
    const out: ExtremeCandidateInput[] = [];
    for (const br of pruneRes.pruneRanked.safe.slice(0, 3)) {
      if (!br.guardrails.safe || br.dpsPct < -0.5 || br.ehpPct < -0.5) {
        continue;
      }
      out.push({
        id: `tree_prune:${br.key}`,
        label: `Safe Prune (${br.pointsFreed} pts): ${br.label}`,
        kind: "tree",
        tierHint: "budget",
        deltaDpsPct: roundTo(br.dpsPct, 2),
        deltaEhpPct: roundTo(br.ehpPct, 2),
        removesTreeNodeIds: br.nodeIds,
        mutation: { kind: "tree_remove", nodeIds: br.nodeIds },
      });
    }
    return out;
  } catch {
    warnings.push("Live tree prune mining skipped (eval_node_paths unavailable).");
    return [];
  }
}

async function mineJewelCandidatesLive(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
  options: ExtremeMiningOptions,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  const occ = p1.socketOccupancy;
  if (!hasRemainingTime(options, 4) || occ === null || occ.allocatedEmptyIds.length === 0) {
    return [];
  }
  const proxy = buildPoe2ProxyJewelTemplate(p1.buildProfile);
  const rawProxyItem = [
    "Rarity: RARE",
    "Extreme Proxy Benchmark",
    proxy.jewelBase === "Hybrid" ? "Sapphire" : proxy.jewelBase,
    "Implicits: 0",
    ...proxy.modLines,
  ].join("\n");

  const out: ExtremeCandidateInput[] = [];
  for (const sockId of occ.allocatedEmptyIds.slice(0, 2)) {
    if (!hasRemainingTime(options, 4)) {
      break;
    }
    const slot = `Jewel ${sockId}`;
    try {
      const dpsDeltas = await evalItemRawDeltasLive(
        worker,
        slot,
        [rawProxyItem],
        "CombinedDPS",
        p1.baseline.dps,
      );
      const ehpDeltas = await evalItemRawDeltasLive(
        worker,
        slot,
        [rawProxyItem],
        "TotalEHP",
        p1.baseline.ehp,
      );
      const rawDpsDelta = dpsDeltas[0];
      const rawEhpDelta = ehpDeltas[0];
      if (rawDpsDelta === undefined || rawEhpDelta === undefined) {
        continue;
      }
      const deltaDpsPct =
        p1.baseline.dps > 0 ? roundTo((rawDpsDelta / p1.baseline.dps) * 100, 2) : 0;
      const deltaEhpPct =
        p1.baseline.ehp > 0 ? roundTo((rawEhpDelta / p1.baseline.ehp) * 100, 2) : 0;
      out.push({
        id: `jewel:socket_${sockId}`,
        label: `Fill Empty Jewel Socket #${sockId}: ${proxy.summary}`,
        kind: "jewel",
        tierHint: "balanced",
        slot,
        baseName: proxy.jewelBase,
        deltaDpsPct,
        deltaEhpPct,
        modLines: proxy.modLines,
        unverifiedZeroDps: p1.baseline.dps <= 0 && deltaDpsPct === 0,
        mutation: { kind: "equip_item", slot, rawItemText: rawProxyItem },
      });
    } catch {
      warnings.push(`Live jewel proxy evaluation skipped for '${slot}'.`);
    }
  }
  return out;
}

/**
 * Phase P3: Single-daemon serial candidate mining powered strictly by live PoB2 engine CoW
 * evaluations (zero fabricated arithmetic formulas).
 */
export async function mineExtremeCandidates(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
  shadows: readonly ExtremeShadowConfigSpec[],
  options: ExtremeMiningOptions,
): Promise<ExtremeMiningResult> {
  const warnings: string[] = [];
  const appliedShadowNames = new Set<string>();
  const supportCandidates = await mineSupportCandidates(
    worker,
    p1,
    shadows,
    options,
    appliedShadowNames,
    warnings,
  );
  const runeCandidates = await mineRuneCandidatesLive(worker, p1, options, warnings);
  const treeCandidates = await mineTreePruneCandidatesLive(worker, p1, options, warnings);
  const jewelCandidates = await mineJewelCandidatesLive(worker, p1, options, warnings);

  return {
    candidates: [...supportCandidates, ...runeCandidates, ...treeCandidates, ...jewelCandidates],
    appliedShadowNames,
    warnings,
  };
}
