// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  applyRunesToItemRaw,
  auditResistances,
  buildSingleSocketRunePlan,
  type ExtremeCandidateInput,
  effectiveAttrDeficits,
  resolveItemAugmentTypes,
  resolveRunePriceEx,
  type StatSnapshot,
  spiritDeficit,
} from "@pob4agents/solvers";
import { inspectEquippedItems } from "../inspect.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import { type AnalyzerWorker, roundTo } from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";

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

function deficitKeywordForElement(element: string): string {
  if (element === "chaos") {
    return "chaos resistance";
  }
  if (element === "fire") {
    return "fire resistance";
  }
  if (element === "cold") {
    return "cold resistance";
  }
  return "lightning resistance";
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
  const isShaman = params.p1.baseline.ascendClassName.toLowerCase().includes("shaman");
  const charLevel = params.p1.baseline.level || 90;
  const divineRateEx = PriceBook.build().divineRateEx;

  for (const deficit of deficits) {
    const runeKeyword = deficitKeywordForElement(deficit.element);
    const matchingRunes = catalog.runes
      .filter(
        (r) =>
          !r.isSocketBound &&
          Object.values(r.slots).some((s) =>
            s.stats.some((st) => st.toLowerCase().includes(runeKeyword)),
          ),
      )
      .sort((a, b) => resolveRunePriceEx(a)[0] - resolveRunePriceEx(b)[0]);
    if (matchingRunes.length === 0) {
      continue;
    }

    for (const item of liveEquipped.items) {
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
      const protectedSet = params.protectedSocketsBySlot.get(slotLow);
      const tempExcludedSet = params.tempExcludedSocketsBySlot?.get(slotLow);
      const blockedSockets =
        tempExcludedSet !== undefined && tempExcludedSet.size > 0
          ? new Set<number>([...(protectedSet ?? []), ...tempExcludedSet])
          : protectedSet;
      const immutableFlag = detectImmutableItemFlag(rawText) ?? undefined;

      for (const rune of matchingRunes) {
        const plan = buildSingleSocketRunePlan(parity, rune.name, blockedSockets);
        if (plan === null) {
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
        const effectiveMods = Object.values(rune.slots)[0]?.stats ?? [];

        return {
          candidate: {
            id: candId,
            label: `Remediation Socket #${plan.targetSocketIndex + 1} on ${slot}: ${rune.name} (fix ${deficit.element} deficit)`,
            kind: "rune",
            tierHint: "budget",
            slot,
            baseName,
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
