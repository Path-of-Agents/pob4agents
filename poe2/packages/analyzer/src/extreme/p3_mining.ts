// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type {
  ExtremeProtectedSlotSkip,
  ExtremeShadowConfigSpec,
  ExtremeUserOverrides,
  Trade2Realm,
} from "@pob4agents/schema";
import {
  applyRunesToItemRaw,
  buildPoe2ProxyJewelTemplate,
  buildSingleSocketRunePlan,
  checkSocketableLimitConflict,
  type ExtremeCandidateInput,
  getSocketableLimitInfo,
  remainingRunesOnTargetItem,
  resolveItemAugmentTypes,
} from "@pob4agents/solvers";
import { evalItemRawDeltasLive, evaluateRunesLive } from "../eval/live_eval.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import { evaluatePruneBranchesLive } from "../tree/prune_pipeline.js";
import { type AnalyzerWorker, roundTo } from "../worker_adapter.js";
import type { ExtremeP0Result } from "./p0_hygiene.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { resolveEquippedSlotItems } from "./p1_skill_probe.js";
import { mineZeroSpiritBuffSupportCandidatesLive } from "./p3_buff_supports.js";
import { mineInstillCandidatesLive, mineSupportCandidatesWithCap } from "./p3_mining_helpers.js";
import { mineTreeReallocateCandidatesLive } from "./p3_tree_reallocate.js";
import { mineOfflineUniqueCandidatesLive } from "./p3_unique_probe.js";

export interface ExtremeMiningOptions {
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly userOverrides?: ExtremeUserOverrides | undefined;
  readonly p0?: ExtremeP0Result | undefined;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
}

export interface ExtremeMiningResult {
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly appliedShadowNames: ReadonlySet<string>;
  readonly protectedSlotsSkipped: readonly ExtremeProtectedSlotSkip[];
  readonly warnings: readonly string[];
}

function hasRemainingTime(options: ExtremeMiningOptions, minSeconds = 2): boolean {
  return options.maxSeconds - options.elapsedSecondsFn() >= minSeconds;
}

function collectExistingRunesBySlot(
  equippedSlots: ReturnType<typeof resolveEquippedSlotItems>,
  socketBoundNames: ReadonlySet<string>,
): ReadonlyMap<string, readonly string[]> {
  const existingRunesBySlot = new Map<string, readonly string[]>();
  for (const eq of equippedSlots) {
    if (eq.slot.length === 0 || eq.raw.length === 0) continue;
    const eqParity = resolveItemAugmentTypes({
      itemType: eq.itemType,
      rawText: eq.raw,
      baseName: eq.baseName,
      socketBoundNames,
    });
    if (eqParity.existingRunes.length > 0) {
      existingRunesBySlot.set(eq.slot.toLowerCase(), eqParity.existingRunes);
    }
  }
  return existingRunesBySlot;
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
  const isShaman = p1.baseline.ascendClassName.trim().toLowerCase() === "shaman";
  const divineRateEx = PriceBook.build().divineRateEx;
  const equippedSlots = resolveEquippedSlotItems(p1.items);
  const existingRunesBySlot = collectExistingRunesBySlot(equippedSlots, catalog.socketBoundNames);
  let slotsEvaluated = 0;

  for (const eq of equippedSlots) {
    if (!hasRemainingTime(options, 4) || slotsEvaluated >= 6) {
      break;
    }
    const { slot, raw: rawText, baseName, itemType } = eq;
    if (slot.length === 0 || rawText.length === 0) {
      continue;
    }
    const slotLow = slot.toLowerCase();
    if (
      slotLow.includes("jewel") ||
      slotLow.includes("flask") ||
      slotLow.includes("charm") ||
      slotLow.includes("swap") ||
      slotLow.includes("set 3")
    ) {
      continue;
    }
    const parity = resolveItemAugmentTypes({
      itemType,
      rawText,
      baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    if (parity.runeSocketCount <= 0 || parity.isMirrored) {
      continue;
    }
    if (parity.lockedSocketIndices.length >= parity.runeSocketCount) {
      continue;
    }

    slotsEvaluated += 1;
    const immutableFlag = detectImmutableItemFlag(rawText) ?? undefined;
    const equippedRunesElsewhere: string[] = [];
    for (const [otherSlotKey, otherRunes] of existingRunesBySlot.entries()) {
      if (otherSlotKey !== slotLow) {
        equippedRunesElsewhere.push(...otherRunes);
      }
    }
    try {
      const liveReport = await evaluateRunesLive(worker, {
        catalog,
        slot,
        itemType,
        rawItemText: rawText,
        baseName,
        charLevel: p1.baseline.level || 90,
        isShaman,
        equippedRunesElsewhere,
        topLiveEval: 6,
        limit: 3,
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

      const hasOpenSocket = parity.existingRunes.length < parity.runeSocketCount;
      const isEhpMetric = liveReport.metric.toLowerCase().includes("ehp");
      const seenRuneOnSlot = new Set<string>();

      for (const cand of liveReport.topCandidates.slice(0, 2)) {
        if (cand.gainPct <= 0 && (cand.deltaEhpPct ?? 0) <= 0) {
          continue;
        }
        const rLow = cand.name.trim().toLowerCase();
        if (seenRuneOnSlot.has(rLow)) {
          continue;
        }
        const alreadyEquipped = parity.existingRunes.some((rn) => rn.trim().toLowerCase() === rLow);
        if (alreadyEquipped && !hasOpenSocket) {
          continue;
        }
        // Single-socket parity: mutate ONLY the 1 target socket evaluated by evaluateRunesLive.
        const plan = buildSingleSocketRunePlan(parity, cand.name);
        if (plan === null) {
          warnings.push(
            `[rune-skipped] No editable rune socket available on '${slot}' for '${cand.name}'.`,
          );
          continue;
        }
        const limitConflict = checkSocketableLimitConflict(catalog, cand.name, [
          ...equippedRunesElsewhere,
          ...remainingRunesOnTargetItem(parity, plan.targetSocketIndex),
        ]);
        if (limitConflict !== null) {
          warnings.push(`[rune-limit-blocked] ${limitConflict.reason}`);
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
            `[rune-raw-failed] Dropped rune candidate '${cand.name}' on '${slot}' (${appliedRaw.error.message}).`,
          );
          continue;
        }
        seenRuneOnSlot.add(rLow);
        const deltaDpsPct = isEhpMetric ? 0 : roundTo(cand.gainPct, 2);
        const deltaEhpPct = isEhpMetric
          ? roundTo(cand.gainPct, 2)
          : roundTo(cand.deltaEhpPct ?? 0, 2);
        const rawMods = cand.details.effectiveMods ?? cand.details.mods;
        const modLines = Array.isArray(rawMods)
          ? rawMods.filter((m): m is string => typeof m === "string")
          : undefined;
        const estimatedCostDiv =
          divineRateEx > 0 && cand.costEx > 0 ? roundTo(cand.costEx / divineRateEx, 3) : undefined;

        const itemRarity = readStringOr(eq.item, "rarity").trim().toUpperCase() || undefined;
        const limitInfo = getSocketableLimitInfo(catalog, cand.name);
        const socketableLimitKey =
          limitInfo !== null && (limitInfo.limit === 1 || limitInfo.limitId !== undefined)
            ? (limitInfo.limitId ?? cand.name).trim().toLowerCase()
            : undefined;
        out.push({
          id: `rune:${slotLow.replace(/[^a-z0-9]+/g, "_")}:${rLow.replace(/[^a-z0-9]+/g, "_")}`,
          label: `Socket #${plan.targetSocketIndex + 1} on ${slot}: ${cand.name}`,
          kind: "rune",
          tierHint: cand.costEx > 200 ? "endgame" : cand.costEx > 30 ? "balanced" : "budget",
          slot,
          baseName,
          ...(itemRarity !== undefined ? { rarity: itemRarity } : {}),
          ...(socketableLimitKey !== undefined ? { socketableLimitKey } : {}),
          deltaDpsPct,
          deltaEhpPct,
          ...(estimatedCostDiv !== undefined ? { estimatedCostDiv } : {}),
          // Note: in PoE2, Corrupted items CAN still swap non-bound runes; only Mirrored is immutable for sockets.
          ...(immutableFlag === "mirrored" ? { targetItemImmutableFlag: immutableFlag } : {}),
          overwritesSocketBound: false,
          ...(modLines !== undefined && modLines.length > 0 ? { modLines } : {}),
          mutation: { kind: "equip_item", slot, rawItemText: appliedRaw.value },
        });
      }
    } catch {
      warnings.push(`Live rune evaluation skipped on slot '${slot}' (engine tooltip unavailable).`);
    }
  }

  return out;
}

function deriveZeroDeltaPruneProtectionTags(p1: ExtremeP1Result): ReadonlySet<string> {
  const tags = new Set<string>();
  const mainDetail = p1.skills.activeSkillDetails.find(
    (d) => d.groupIndex === p1.selectedMainSocketGroup || d.isMainGroup,
  );
  const typeSet = new Set((mainDetail?.skillTypes ?? []).map((t) => t.trim().toLowerCase()));
  const isUnmodeled =
    p1.baseline.dps <= 0 ||
    p1.nonLinearOverlays.some((o) => o.status === "UNSIMULATED") ||
    p1.inGameChecks.some(
      (c) => c.category === "zero_dps_skill" || c.category === "unsimulated_mechanic",
    ) ||
    p1.diagnose.audit.unsupportedMods.coreSuspects.length > 0;
  const isTriggered = p1.triggerModel.kind !== "standard" || p1.buildProfile.isTriggered === true;
  const isProjectile = p1.buildProfile.isProjectile === true || typeSet.has("projectile");

  if (isUnmodeled) {
    for (const t of ["projectile", "trigger", "cdr", "duration", "ailment"] as const) {
      tags.add(t);
    }
  }
  if (isTriggered) {
    tags.add("trigger");
    tags.add("cdr");
    tags.add("duration");
    tags.add("ailment");
    if (p1.buildProfile.isProjectile !== false) {
      tags.add("projectile");
    }
  }
  if (isProjectile) {
    tags.add("projectile");
    tags.add("ailment");
    tags.add("duration");
  }
  if (typeSet.has("cooldown") || typeSet.has("hascooldown")) {
    tags.add("cdr");
  }
  if (typeSet.has("duration")) {
    tags.add("duration");
  }
  if (
    p1.buildProfile.isDot ||
    typeSet.has("damageovertime") ||
    typeSet.has("ailment") ||
    typeSet.has("shock") ||
    typeSet.has("ignite") ||
    typeSet.has("freeze") ||
    typeSet.has("bleed") ||
    typeSet.has("poison")
  ) {
    tags.add("ailment");
  }
  return tags;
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
    const zeroDeltaProtectedMechanicTags = deriveZeroDeltaPruneProtectionTags(p1);
    const pruneRes = await evaluatePruneBranchesLive(worker, {
      graph: p1.treeGraph,
      inventory: p1.pruneInventory,
      socketOcc: p1.socketOccupancy,
      limit: 4,
      evalCap: 24,
      ...(zeroDeltaProtectedMechanicTags.size > 0 ? { zeroDeltaProtectedMechanicTags } : {}),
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
    const reallocCandidates = await mineTreeReallocateCandidatesLive(
      worker,
      p1,
      pruneRes.pruneRanked.safe,
      options,
      warnings,
    );
    out.push(...reallocCandidates);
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
  const supportCandidates = await mineSupportCandidatesWithCap(
    worker,
    p1,
    shadows,
    options,
    appliedShadowNames,
    warnings,
  );
  const buffSupportCandidates = await mineZeroSpiritBuffSupportCandidatesLive(
    worker,
    p1,
    shadows,
    options,
    appliedShadowNames,
    warnings,
  );
  const runeCandidates = await mineRuneCandidatesLive(worker, p1, options, warnings);
  const instillCandidates = await mineInstillCandidatesLive(
    worker,
    p1,
    shadows,
    options,
    appliedShadowNames,
    warnings,
  );
  const treeCandidates = await mineTreePruneCandidatesLive(worker, p1, options, warnings);
  const jewelCandidates = await mineJewelCandidatesLive(worker, p1, options, warnings);
  const uniqueProbe =
    options.p0 !== undefined
      ? await mineOfflineUniqueCandidatesLive(worker, options.p0, p1, shadows, {
          assetsDir: options.assetsDir,
          realm: options.realm,
          userOverrides: options.userOverrides,
          maxSeconds: options.maxSeconds,
          elapsedSecondsFn: options.elapsedSecondsFn,
        })
      : { candidates: [], protectedSlotsSkipped: [], warnings: [] };
  warnings.push(...uniqueProbe.warnings);

  return {
    candidates: [
      ...supportCandidates,
      ...buffSupportCandidates,
      ...runeCandidates,
      ...instillCandidates,
      ...treeCandidates,
      ...jewelCandidates,
      ...uniqueProbe.candidates,
    ],
    appliedShadowNames,
    protectedSlotsSkipped: uniqueProbe.protectedSlotsSkipped,
    warnings,
  };
}
