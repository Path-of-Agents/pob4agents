// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr, xmlToShareCode } from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { ExtremeCandidateResult } from "@pob4agents/schema";
import {
  applyRunesToItemRaw,
  auditResistances,
  effectiveAttrDeficits,
  type ExtremeCandidateInput,
  type ExtremeCandidateMutation,
  insertSupportGemIntoSkillGroupXml,
  replaceSupportGemInSkillGroupXml,
  resolveItemAugmentTypes,
  type StatSnapshot,
  spiritDeficit,
  statSnapshotFromPobStats,
} from "@pob4agents/solvers";
import { exportBuildFromWorker } from "../bridge_adapter.js";
import { inspectEquippedItems } from "../inspect.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readNumberArray,
  readRecord,
  roundTo,
} from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { resolveEquippedSlotItems } from "./p1_skill_probe.js";
import { buildFixGapsRemediationProposal } from "./p5_fix_gaps.js";
import {
  detectRemediationHardRegression,
  detectRemediationUnmetEhpDrop,
  extractPositiveElementResistGain,
  isProtectedExistingSocketable,
  rankSlotRemediationRunes,
} from "./p5_rune_select.js";
import { buildSpiritRescueRemediationProposal } from "./p5_spirit.js";

export interface MeasuredBuildState {
  readonly dps: number;
  readonly ehp: number;
  readonly snap: StatSnapshot;
}

export async function readCurrentStatsAndSnap(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
): Promise<MeasuredBuildState> {
  const statsPayload = await worker.call("get_stats", {}, 20_000);
  const rawStats = readRecord(statsPayload, "stats");
  const statsMap = Object.keys(rawStats).length > 0 ? rawStats : statsPayload;
  const dps =
    readFiniteNumber(statsMap, "CombinedDPS", 0) ||
    readFiniteNumber(statsMap, "TotalDPS", 0) ||
    readFiniteNumber(statsMap, "CombinedAvg", 0);
  const ehp = readFiniteNumber(statsMap, "TotalEHP", 0);
  const snap = statSnapshotFromPobStats(statsMap, {
    level: p1.baseline.level,
    ascendancy: p1.baseline.ascendClassName,
  });
  return { dps, ehp, snap };
}

export async function applyMutationToWorker(
  worker: AnalyzerWorker,
  mutation: ExtremeCandidateMutation,
): Promise<boolean> {
  if (mutation.kind === "support_replace") {
    const exported = await exportBuildFromWorker(worker, {
      includeXml: true,
      requireWorkerExport: true,
      sourceHint: "extreme_p5_support_replace",
    });
    const replaced = replaceSupportGemInSkillGroupXml(
      exported.xml ?? "",
      mutation.groupIndex,
      mutation.replaceGemIndex,
      {
        nameSpec: mutation.gemName,
        gemId: mutation.gemId,
        skillId: mutation.skillId,
        level: mutation.level,
        quality: mutation.quality,
      },
      mutation.replaceSupportName,
    );
    if (!replaced.replaced) {
      return false;
    }
    await worker.call(
      "import_code",
      { code: xmlToShareCode(replaced.xml), mode: "replace" },
      30_000,
    );
    return true;
  }

  if (mutation.kind === "support_add") {
    const exported = await exportBuildFromWorker(worker, {
      includeXml: true,
      requireWorkerExport: true,
      sourceHint: "extreme_p5_support_add",
    });
    const inserted = insertSupportGemIntoSkillGroupXml(exported.xml ?? "", mutation.groupIndex, {
      nameSpec: mutation.gemName,
      gemId: mutation.gemId,
      skillId: mutation.skillId,
      level: mutation.level,
      quality: mutation.quality,
    });
    if (!inserted.inserted) {
      return false;
    }
    await worker.call(
      "import_code",
      { code: xmlToShareCode(inserted.xml), mode: "replace" },
      30_000,
    );
    return true;
  }

  if (mutation.kind === "equip_item") {
    const added = await worker.call("add_item", {
      raw: mutation.rawItemText,
      slotName: mutation.slot,
    });
    const addedItem = readRecord(added, "item");
    const itemId =
      readInteger(added, "id", 0) ||
      readInteger(added, "itemId", 0) ||
      readInteger(addedItem, "id", 0);
    if (itemId > 0) {
      await worker.call("equip_item", { id: itemId, slotName: mutation.slot });
    }
    return true;
  }

  if (mutation.kind === "tree_remove") {
    for (const id of mutation.nodeIds) {
      await worker.call("tree_click", { id });
    }
    return mutation.nodeIds.length > 0;
  }

  if (mutation.kind === "tree_swap") {
    const curState = await worker.call("get_tree_state", {});
    const liveAlloc = new Set<number>(
      readNumberArray(curState, "allocatedNodes").map((n) => Math.trunc(n)),
    );
    for (const id of mutation.removeNodeIds) {
      if (liveAlloc.has(id)) {
        await worker.call("tree_click", { id });
        liveAlloc.delete(id);
      }
    }
    for (const id of mutation.addNodeIds) {
      if (!liveAlloc.has(id)) {
        await worker.call("tree_click", { id });
        liveAlloc.add(id);
      }
    }
    return mutation.removeNodeIds.length > 0 || mutation.addNodeIds.length > 0;
  }

  if (mutation.kind === "tree_attribute") {
    await worker.call("tree_attribute", { id: mutation.nodeId, attribute: mutation.attribute });
    return true;
  }

  if (mutation.kind === "skill_gem_toggle") {
    const res = await worker.call("set_gem", {
      group: mutation.groupIndex,
      index: mutation.gemIndex,
      enabled: mutation.enabled,
    });
    return res.ok !== false;
  }
  return false;
}

export function pctDelta(after: number, before: number): number {
  return before > 0 ? roundTo(((after - before) / before) * 100, 2) : 0;
}

interface MomReferenceLevels {
  readonly manaUnres?: number | undefined;
  readonly regen?: number | undefined;
  readonly recoup?: number | undefined;
}

function checkMomCliffAgainstRef(ref: MomReferenceLevels, nextSnap: StatSnapshot): string | null {
  if (ref.manaUnres !== undefined && ref.manaUnres > 0 && nextSnap.manaUnreserved !== undefined) {
    const manaPct = pctDelta(nextSnap.manaUnreserved, ref.manaUnres);
    if (manaPct <= -10) {
      return `MoM ManaUnreserved ${manaPct}% <= -10%`;
    }
  }
  if (ref.regen !== undefined && nextSnap.manaRegenRecovery !== undefined) {
    if (ref.regen >= 0 && nextSnap.manaRegenRecovery < 0) {
      return `MoM ManaRegen ${roundTo(nextSnap.manaRegenRecovery, 1)}/s < 0`;
    }
    if (ref.regen > 0) {
      const regenPct = pctDelta(nextSnap.manaRegenRecovery, ref.regen);
      if (regenPct <= -12) {
        return `MoM ManaRegen ${regenPct}% <= -12%`;
      }
    }
  }
  if (ref.recoup !== undefined && ref.recoup >= 8 && nextSnap.manaRecoup !== undefined) {
    const recoupDelta = roundTo(nextSnap.manaRecoup - ref.recoup, 2);
    if (recoupDelta <= -8) {
      return `MoM ManaRecoup ${recoupDelta}% <= -8% (${roundTo(ref.recoup, 1)}% -> ${roundTo(nextSnap.manaRecoup, 1)}%)`;
    }
  }
  return null;
}

/**
 * Live CoW MoM survival cliff guard (mirrors G4_CLIFF): rejects mutations that drop
 * unreserved Mana pool by >= 10%, ManaRegenRecovery by >= 12% (or negative), or
 * ManaRecoup by >= 8 pts relative to either initial `p1` baseline or `prevSnap`.
 */
export function detectLiveStackingMomCliff(
  p1: ExtremeP1Result,
  nextSnap: StatSnapshot,
  prevSnap?: StatSnapshot | null,
): string | null {
  const isMom =
    p1.buildProfile.hasMindOverMatter === true || (p1.baseline.mindOverMatterPct ?? 0) > 0;
  if (!isMom) {
    return null;
  }
  const baseCliff = checkMomCliffAgainstRef(
    {
      manaUnres: p1.baseline.manaUnreserved ?? p1.statSnapshot.manaUnreserved ?? p1.baseline.mana,
      regen: p1.baseline.manaRegenRecovery ?? p1.statSnapshot.manaRegenRecovery,
      recoup: p1.baseline.manaRecoup ?? p1.statSnapshot.manaRecoup,
    },
    nextSnap,
  );
  if (baseCliff !== null) {
    return baseCliff;
  }
  if (prevSnap !== undefined && prevSnap !== null) {
    return checkMomCliffAgainstRef(
      {
        manaUnres: prevSnap.manaUnreserved ?? prevSnap.mana,
        regen: prevSnap.manaRegenRecovery,
        recoup: prevSnap.manaRecoup,
      },
      nextSnap,
    );
  }
  return null;
}

export function evaluateRemediationRejectionReason(params: {
  readonly p1: ExtremeP1Result;
  readonly before: MeasuredBuildState;
  readonly after: MeasuredBuildState;
  readonly baseEhp: number;
  readonly deficitBefore: number;
  readonly deficitAfter: number;
  readonly currentHardMet: boolean;
  readonly nextHardMet: boolean;
}): { readonly reason: string; readonly excludeSocket: boolean } | null {
  const nextEhpPct = pctDelta(params.after.ehp, params.baseEhp);
  const hardRegression = detectRemediationHardRegression(params.before.snap, params.after.snap);
  const momCliff = detectLiveStackingMomCliff(params.p1, params.after.snap, params.before.snap);
  const improved =
    params.deficitAfter < params.deficitBefore || (!params.currentHardMet && params.nextHardMet);
  const unmetEhpDrop = improved
    ? detectRemediationUnmetEhpDrop(params.before.ehp, params.after.ehp, params.nextHardMet)
    : null;
  if (
    !improved ||
    hardRegression !== null ||
    momCliff !== null ||
    unmetEhpDrop !== null ||
    nextEhpPct <= -15
  ) {
    const reason =
      hardRegression !== null
        ? `introduced/worsened hard deficit (${hardRegression})`
        : momCliff !== null
          ? momCliff
          : !improved
            ? "did not reduce target deficit"
            : unmetEhpDrop !== null
              ? unmetEhpDrop
              : `EHP ${nextEhpPct}% <= -15%`;
    return {
      reason,
      excludeSocket:
        hardRegression !== null || momCliff !== null || unmetEhpDrop !== null || nextEhpPct <= -15,
    };
  }
  return null;
}

export function markProtectedSocket(
  map: Map<string, Set<number>>,
  slotKey: string,
  socketIndex: number,
): void {
  const existing = map.get(slotKey);
  if (existing !== undefined) {
    existing.add(socketIndex);
    return;
  }
  map.set(slotKey, new Set<number>([socketIndex]));
}

export function mergeProtectedSocketMaps(
  primary: ReadonlyMap<string, ReadonlySet<number>>,
  secondary: ReadonlyMap<string, ReadonlySet<number>>,
): Map<string, Set<number>> {
  const merged = new Map<string, Set<number>>();
  for (const [k, set] of primary) {
    merged.set(k, new Set<number>(set));
  }
  for (const [k, set] of secondary) {
    const existing = merged.get(k);
    if (existing !== undefined) {
      for (const idx of set) existing.add(idx);
    } else {
      merged.set(k, new Set<number>(set));
    }
  }
  return merged;
}

function findOverwrittenPrimaryRuneIndex(
  appliedCandidates: readonly ExtremeCandidateResult[],
  slotKey: string,
  targetSocketIndex: number,
): number {
  return appliedCandidates.findIndex(
    (c) =>
      c.kind === "rune" &&
      c.slot?.toLowerCase() === slotKey &&
      extractSocketIndexFromLabel(c.label) === targetSocketIndex,
  );
}

export function findOverwrittenPrimaryRuneCostDiv(
  appliedCandidates: readonly ExtremeCandidateResult[],
  slotKey: string,
  targetSocketIndex: number,
): number {
  const idx = findOverwrittenPrimaryRuneIndex(appliedCandidates, slotKey, targetSocketIndex);
  return idx >= 0 ? (appliedCandidates[idx]?.estimatedCostDiv ?? 0) : 0;
}

export function reclaimOverwrittenPrimaryRune(params: {
  readonly primaryRuneSocketsBySlot: Map<string, Set<number>>;
  readonly appliedCandidates: ExtremeCandidateResult[];
  readonly slotKey: string;
  readonly targetSocketIndex: number;
  readonly targetElement: string;
  readonly round: number;
  readonly spentDiv: number;
  readonly notes: string[];
}): number {
  params.primaryRuneSocketsBySlot.get(params.slotKey)?.delete(params.targetSocketIndex);
  const overwrittenIdx = findOverwrittenPrimaryRuneIndex(
    params.appliedCandidates,
    params.slotKey,
    params.targetSocketIndex,
  );
  if (overwrittenIdx < 0) {
    return params.spentDiv;
  }
  const removed = params.appliedCandidates.splice(overwrittenIdx, 1)[0];
  if (removed === undefined) {
    return params.spentDiv;
  }
  params.notes.push(
    `Round ${params.round}: reclaimed '${removed.label}' socket to satisfy unmet ${params.targetElement} hard floor.`,
  );
  return Math.max(0, roundTo(params.spentDiv - (removed.estimatedCostDiv ?? 0), 4));
}

export function extractSocketIndexFromLabel(label: string): number | null {
  const marker = "Socket #";
  const idx = label.indexOf(marker);
  if (idx < 0) {
    return null;
  }
  let pos = idx + marker.length;
  let digits = "";
  while (pos < label.length) {
    const ch = label.charCodeAt(pos);
    if (ch >= 48 && ch <= 57) {
      digits += label[pos] ?? "";
      pos += 1;
    } else {
      break;
    }
  }
  if (digits.length === 0) {
    return null;
  }
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed - 1 : null;
}

export interface IncrementalRemediationProposal {
  readonly candidate: ExtremeCandidateInput;
  readonly slotKey: string;
  readonly targetSocketIndex: number;
  readonly targetElement: string;
}

export function totalHardDeficit(snap: StatSnapshot, overcap: number, chaosFloor: number): number {
  const resAudit = auditResistances(snap, overcap, chaosFloor);
  let sum = 0;
  for (const el of resAudit.elements) {
    sum += Math.max(0, el.hardDeficit) + Math.max(0, el.overcapGap);
  }
  const attrs = effectiveAttrDeficits(snap);
  sum += attrs.str + attrs.dex + attrs.int + spiritDeficit(snap);
  return sum;
}

/**
 * Incremental CoW remediation builder:
 * - Always reads LIVE equipped item raw text from the active CoW sandbox `worker`
 *   (never rebuilds from stale `p1.items`).
 * - Mutates ONLY ONE unprotected, non-locked socket via `buildSingleSocketRunePlan`,
 *   protecting `ModRunes` `limit=1`/`limitId` and functional cores as well as earlier-round runes.
 * - Selects the minimum-tier resist rune closing the element gap in 1 socket (or highest res gain,
 *   then lowest price when multi-socket closure is required) to avoid cheapest-first `max_rounds` spin.
 */
export async function buildIncrementalRemediationCandidate(params: {
  readonly worker: AnalyzerWorker;
  readonly p1: ExtremeP1Result;
  readonly snap: StatSnapshot;
  readonly overcap: number;
  readonly chaosFloor: number;
  readonly protectedSocketsBySlot: ReadonlyMap<string, ReadonlySet<number>>;
  readonly tempExcludedSocketsBySlot?: ReadonlyMap<string, ReadonlySet<number>> | undefined;
  readonly triedCandidateIds: ReadonlySet<string>;
  readonly assetsDir?: string | undefined;
}): Promise<IncrementalRemediationProposal | null> {
  const resAudit = auditResistances(params.snap, params.overcap, params.chaosFloor);
  const deficits = resAudit.elements
    .filter((e) => e.hardDeficit > 0 || e.overcapGap > 0)
    .sort((a, b) => b.hardDeficit - a.hardDeficit || b.overcapGap - a.overcapGap);
  const fallbackFixGapsAndSpirit = async (): Promise<IncrementalRemediationProposal | null> => {
    const fg = await buildFixGapsRemediationProposal(params);
    if (fg !== null) {
      return fg;
    }
    return buildSpiritRescueRemediationProposal({
      worker: params.worker,
      snap: params.snap,
      triedCandidateIds: params.triedCandidateIds,
    });
  };
  if (deficits.length === 0) {
    return fallbackFixGapsAndSpirit();
  }

  let catalog: ReturnType<typeof loadRuneInstillCatalogFromDir> | null = null;
  try {
    const assets = locatePoe2Assets({ assetsDir: params.assetsDir });
    catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
  } catch {
    return fallbackFixGapsAndSpirit();
  }

  const liveEquipped = await inspectEquippedItems(params.worker, {
    includeRaw: true,
    full: false,
  });
  const liveEquippedSlots = resolveEquippedSlotItems(liveEquipped);
  const existingRunesBySlot = new Map<string, readonly string[]>();
  for (const eq of liveEquippedSlots) {
    if (eq.slot.length === 0 || eq.raw.length === 0) continue;
    const eqParity = resolveItemAugmentTypes({
      itemType: eq.itemType,
      rawText: eq.raw,
      baseName: eq.baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    if (eqParity.existingRunes.length > 0) {
      existingRunesBySlot.set(eq.slot.toLowerCase(), eqParity.existingRunes);
    }
  }
  const isShaman = params.p1.baseline.ascendClassName.trim().toLowerCase() === "shaman";
  const charLevel = params.p1.baseline.level || 90;
  const divineRateEx = PriceBook.build().divineRateEx;

  for (const deficit of deficits) {
    const neededGap = Math.max(0, deficit.hardDeficit) + Math.max(0, deficit.overcapGap);
    const matchingRunes = catalog.runes.filter(
      (r) =>
        !r.isSocketBound &&
        Object.values(r.slots).some(
          (s) => extractPositiveElementResistGain(s.stats, deficit.element, 1) > 0,
        ),
    );
    if (matchingRunes.length === 0) {
      continue;
    }

    for (const eq of liveEquippedSlots) {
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
      const protectedSet = params.protectedSocketsBySlot.get(slotLow);
      const tempExcludedSet = params.tempExcludedSocketsBySlot?.get(slotLow);
      const protectedExistingIndices: number[] = [];
      for (let i = 0; i < parity.existingRunes.length; i += 1) {
        const existingRune = parity.existingRunes[i];
        if (
          existingRune !== undefined &&
          isProtectedExistingSocketable(catalog, existingRune, parity, charLevel, isShaman)
        ) {
          protectedExistingIndices.push(i);
        }
      }
      const blockedSockets =
        (tempExcludedSet !== undefined && tempExcludedSet.size > 0) ||
        protectedExistingIndices.length > 0
          ? new Set<number>([
              ...(protectedSet ?? []),
              ...(tempExcludedSet ?? []),
              ...protectedExistingIndices,
            ])
          : protectedSet;
      const equippedRunesElsewhere: string[] = [];
      for (const [otherSlotKey, otherRunes] of existingRunesBySlot.entries()) {
        if (otherSlotKey !== slotLow) {
          equippedRunesElsewhere.push(...otherRunes);
        }
      }
      const rawImmutableFlag = detectImmutableItemFlag(rawText) ?? undefined;
      // In PoE2, Corrupted items can still swap non-bound socketed runes; only Mirrored blocks rune edits.
      const immutableFlag = rawImmutableFlag === "mirrored" ? rawImmutableFlag : undefined;

      const rankedOptions = rankSlotRemediationRunes({
        candidates: matchingRunes,
        catalog,
        parity,
        blockedSockets,
        equippedRunesElsewhere,
        element: deficit.element,
        neededGap,
        charLevel,
        isShaman,
      });

      for (const opt of rankedOptions) {
        const candId = `remediate:rune:${slotLow.replace(/[^a-z0-9]+/g, "_")}:s${opt.plan.targetSocketIndex}:${deficit.element}:${opt.rune.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
        if (params.triedCandidateIds.has(candId)) {
          continue;
        }
        const applied = applyRunesToItemRaw(rawText, opt.plan.targetRunes, catalog, {
          itemType,
          baseName,
          charLevel,
          isShaman,
          allowOverwriteBound: false,
        });
        if (!applied.ok) {
          continue;
        }
        const estimatedCostDiv =
          divineRateEx > 0 && opt.priceEx > 0 ? roundTo(opt.priceEx / divineRateEx, 3) : 0.01;
        const itemRarity = readStringOr(eq.item, "rarity").trim().toUpperCase() || undefined;
        return {
          candidate: {
            id: candId,
            label: `Remediation Socket #${opt.plan.targetSocketIndex + 1} on ${slot}: ${opt.rune.name} (fix ${deficit.element} deficit)`,
            kind: "rune",
            tierHint: "budget",
            slot,
            baseName,
            ...(itemRarity !== undefined ? { rarity: itemRarity } : {}),
            deltaDpsPct: 0,
            deltaEhpPct: 1,
            estimatedCostDiv,
            targetItemImmutableFlag: immutableFlag,
            ...(opt.effMods.length > 0 ? { modLines: opt.effMods } : {}),
            mutation: { kind: "equip_item", slot, rawItemText: applied.value },
          },
          slotKey: slotLow,
          targetSocketIndex: opt.plan.targetSocketIndex,
          targetElement: deficit.element,
        };
      }
    }
  }

  return fallbackFixGapsAndSpirit();
}
