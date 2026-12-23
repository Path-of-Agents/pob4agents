// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr, xmlToShareCode } from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { ExtremeCandidateResult } from "@pob4agents/schema";
import {
  applyRunesToItemRaw,
  auditResistances,
  buildSingleSocketRunePlan,
  checkSocketableLimitConflict,
  type ExtremeCandidateInput,
  type ExtremeCandidateMutation,
  effectiveAttrDeficits,
  insertSupportGemIntoSkillGroupXml,
  isLimitOneSocketable,
  remainingRunesOnTargetItem,
  replaceSupportGemInSkillGroupXml,
  resolveItemAugmentTypes,
  resolveRuneEffectsForItem,
  resolveRunePriceEx,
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
  readRecord,
  roundTo,
} from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { resolveEquippedSlotItems } from "./p1_skill_probe.js";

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
  return false;
}

export function pctDelta(after: number, before: number): number {
  return before > 0 ? roundTo(((after - before) / before) * 100, 2) : 0;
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
  return sum;
}

/**
 * Per-item hard-floor regression guard for remediation swaps: rejects any swap that introduces
 * or worsens an attribute (Str/Dex/Int incl. WS2) or Spirit deficit, even if resistances improved.
 */
export function detectRemediationHardRegression(
  before: StatSnapshot,
  after: StatSnapshot,
): string | null {
  const attrBefore = effectiveAttrDeficits(before);
  const attrAfter = effectiveAttrDeficits(after);
  const regressions: string[] = [];
  if (attrAfter.str > attrBefore.str) {
    regressions.push(`Str deficit ${attrBefore.str} -> ${attrAfter.str}`);
  }
  if (attrAfter.dex > attrBefore.dex) {
    regressions.push(`Dex deficit ${attrBefore.dex} -> ${attrAfter.dex}`);
  }
  if (attrAfter.int > attrBefore.int) {
    regressions.push(`Int deficit ${attrBefore.int} -> ${attrAfter.int}`);
  }
  const spiritBefore = spiritDeficit(before);
  const spiritAfter = spiritDeficit(after);
  if (spiritAfter > spiritBefore) {
    regressions.push(`Spirit deficit ${spiritBefore} -> ${spiritAfter}`);
  }
  return regressions.length > 0 ? regressions.join("; ") : null;
}

function matchesPositivePlayerResistMods(mods: readonly string[], element: string): boolean {
  const el = element.trim().toLowerCase();
  const exactRe =
    el === "chaos"
      ? /^\+\d+(?:\.\d+)?%\s+to\s+chaos\s+resistance$/i
      : new RegExp(
          `^\\+\\d+(?:\\.\\d+)?%\\s+to\\s+(?:${el}\\s+resistance|all\\s+elemental\\s+resistances)$`,
          "i",
        );
  const negativeResRe = /^-\d+(?:\.\d+)?%\s+to\s+.*resistances?/i;
  let hasPositive = false;
  for (const rawLine of mods) {
    const st = rawLine.trim();
    if (negativeResRe.test(st)) {
      return false;
    }
    if (exactRe.test(st)) {
      hasPositive = true;
    }
  }
  return hasPositive;
}

/**
 * Incremental CoW remediation builder:
 * - Always reads LIVE equipped item raw text from the active CoW sandbox `worker`
 *   (never rebuilds from stale `p1.items`).
 * - Mutates ONLY ONE unprotected, non-locked socket via `buildSingleSocketRunePlan`,
 *   preserving all runes placed in earlier rounds.
 * - Attaches single-rune cost (`estimatedCostDiv`) and immutable flags so the candidate
 *   can be validated through full 7-Gate + remaining budget constraints.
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
  if (deficits.length === 0) {
    return null;
  }

  let catalog: ReturnType<typeof loadRuneInstillCatalogFromDir> | null = null;
  try {
    const assets = locatePoe2Assets({ assetsDir: params.assetsDir });
    catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
  } catch {
    return null;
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
    const matchingRunes = catalog.runes
      .filter(
        (r) =>
          !r.isSocketBound &&
          Object.values(r.slots).some((s) =>
            matchesPositivePlayerResistMods(s.stats, deficit.element),
          ),
      )
      .sort((a, b) => resolveRunePriceEx(a)[0] - resolveRunePriceEx(b)[0]);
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
      const limitOneIndices: number[] = [];
      for (let i = 0; i < parity.existingRunes.length; i += 1) {
        const existingRune = parity.existingRunes[i];
        if (existingRune !== undefined && isLimitOneSocketable(catalog, existingRune)) {
          limitOneIndices.push(i);
        }
      }
      const blockedSockets =
        (tempExcludedSet !== undefined && tempExcludedSet.size > 0) || limitOneIndices.length > 0
          ? new Set<number>([
              ...(protectedSet ?? []),
              ...(tempExcludedSet ?? []),
              ...limitOneIndices,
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

      for (const rune of matchingRunes) {
        const eff = resolveRuneEffectsForItem(rune, parity, charLevel, isShaman);
        if (eff.reasons.length > 0 || !matchesPositivePlayerResistMods(eff.mods, deficit.element)) {
          continue;
        }
        const plan = buildSingleSocketRunePlan(parity, rune.name, blockedSockets);
        if (plan === null) {
          continue;
        }
        if (
          checkSocketableLimitConflict(catalog, rune, [
            ...equippedRunesElsewhere,
            ...remainingRunesOnTargetItem(parity, plan.targetSocketIndex),
          ]) !== null
        ) {
          continue;
        }
        const candId = `remediate:rune:${slotLow.replace(/[^a-z0-9]+/g, "_")}:s${plan.targetSocketIndex}:${deficit.element}:${rune.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
        if (params.triedCandidateIds.has(candId)) {
          continue;
        }
        const applied = applyRunesToItemRaw(rawText, plan.targetRunes, catalog, {
          itemType,
          baseName,
          charLevel,
          isShaman,
          allowOverwriteBound: false,
        });
        if (!applied.ok) {
          continue;
        }
        const [costEx] = resolveRunePriceEx(rune);
        const estimatedCostDiv =
          divineRateEx > 0 && costEx > 0 ? roundTo(costEx / divineRateEx, 3) : 0.01;
        const effectiveMods = eff.mods;

        const itemRarity = readStringOr(eq.item, "rarity").trim().toUpperCase() || undefined;
        return {
          candidate: {
            id: candId,
            label: `Remediation Socket #${plan.targetSocketIndex + 1} on ${slot}: ${rune.name} (fix ${deficit.element} deficit)`,
            kind: "rune",
            tierHint: "budget",
            slot,
            baseName,
            ...(itemRarity !== undefined ? { rarity: itemRarity } : {}),
            deltaDpsPct: 0,
            deltaEhpPct: 1,
            estimatedCostDiv,
            targetItemImmutableFlag: immutableFlag,
            ...(effectiveMods.length > 0 ? { modLines: effectiveMods } : {}),
            mutation: { kind: "equip_item", slot, rawItemText: applied.value },
          },
          slotKey: slotLow,
          targetSocketIndex: plan.targetSocketIndex,
          targetElement: deficit.element,
        };
      }
    }
  }

  return null;
}
