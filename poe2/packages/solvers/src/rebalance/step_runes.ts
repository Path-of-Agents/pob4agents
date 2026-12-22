// SPDX-License-Identifier: GPL-3.0-only
import type { RuneEntry, RuneInstillCatalog } from "../rune/catalog.js";
import { checkSocketableLimitConflict } from "../rune/limit_rules.js";
import { type PriceLookup, resolveRunePriceEx } from "../rune/pricing.js";
import { eligibleRunesForItem, socketEffectMultiplier } from "../rune/socket_rules.js";
import { compareAscii, roundDecimals } from "../shared/guards.js";
import {
  formatMaxResDeltas,
  inspectAugmentSideEffects,
  parseAugmentStatVector,
} from "./rune_effects.js";
import {
  type ElementalKey,
  type EquippedSlotAudit,
  REBALANCE_STAT_KEYS,
  type RebalanceStatKey,
  type SocketAssignment,
  type Stage2RunePlan,
} from "./types.js";

interface AugmentOption {
  readonly rune: RuneEntry;
  readonly priceEx: number;
  readonly penaltyEx: number;
  readonly multiplier: number;
  readonly gains: Record<RebalanceStatKey, number>;
}

function buildSlotOptions(
  slot: EquippedSlotAudit,
  catalog: RuneInstillCatalog,
  charLevel: number,
  isShaman: boolean,
  maxSingleEx: number,
  priceBook: PriceLookup | undefined,
  excludedRunes: ReadonlySet<string>,
  rejectedMaxRes: Map<string, string> | null,
): readonly AugmentOption[] {
  const elig = eligibleRunesForItem(slot.parity, catalog, charLevel, isShaman, false);
  const opts: AugmentOption[] = [];

  for (const [rune, mods] of elig) {
    if (excludedRunes.has(rune.name)) {
      continue;
    }
    const mult = socketEffectMultiplier(slot.parity, rune.kind);
    const vec = parseAugmentStatVector(mods, mult, charLevel);
    const fx = inspectAugmentSideEffects(mods, mult);
    const hasPositive = REBALANCE_STAT_KEYS.some((k) => vec[k] > 0);
    if (fx.reducesMaxRes) {
      if (rejectedMaxRes !== null && hasPositive && !rejectedMaxRes.has(rune.name)) {
        rejectedMaxRes.set(
          rune.name,
          `[rune-reduces-max-res] Rejected '${rune.name}' (${slot.slotName}): lowers maximum resistance (${formatMaxResDeltas(fx)}).`,
        );
      }
      continue;
    }
    if (!hasPositive) {
      continue;
    }
    const [px] = resolveRunePriceEx(rune, priceBook);
    if (px > maxSingleEx) {
      continue;
    }
    opts.push({ rune, priceEx: px, penaltyEx: fx.penaltyEx, multiplier: mult, gains: vec });
  }

  opts.sort((a, b) => {
    const sumA = REBALANCE_STAT_KEYS.reduce((acc, k) => acc + a.gains[k], 0);
    const sumB = REBALANCE_STAT_KEYS.reduce((acc, k) => acc + b.gains[k], 0);
    return (
      a.priceEx + a.penaltyEx - (b.priceEx + b.penaltyEx) ||
      a.penaltyEx - b.penaltyEx ||
      sumB - sumA ||
      compareAscii(a.rune.name, b.rune.name)
    );
  });

  const pruned: AugmentOption[] = [];
  for (const cand of opts) {
    const dominated = pruned.some(
      (prev) =>
        prev.priceEx + prev.penaltyEx <= cand.priceEx + cand.penaltyEx &&
        prev.penaltyEx <= cand.penaltyEx &&
        REBALANCE_STAT_KEYS.every((k) => prev.gains[k] >= cand.gains[k]),
    );
    if (!dominated) {
      pruned.push(cand);
    }
  }
  return pruned;
}

export interface SolveRuneAllocationOptions {
  readonly slots: readonly EquippedSlotAudit[];
  readonly hardDeficits: Readonly<Record<RebalanceStatKey, number>>;
  readonly overcapNeeds: Readonly<Record<ElementalKey, number>>;
  readonly catalog: RuneInstillCatalog;
  readonly charLevel?: number | undefined;
  readonly isShaman?: boolean | undefined;
  readonly maxSingleEx?: number | undefined;
  readonly overcapMaxSingleEx?: number | undefined;
  readonly priceBook?: PriceLookup | undefined;
  readonly excludedRunes?: ReadonlySet<string> | undefined;
}

function runOvercapBufferPhase(
  catalog: RuneInstillCatalog,
  openSockets: ReadonlyArray<readonly [EquippedSlotAudit, number]>,
  optsCache: ReadonlyMap<string, readonly AugmentOption[]>,
  used: Set<number>,
  activeRunes: string[],
  remOver: Record<ElementalKey, number>,
  overcapMaxSingleEx: number,
  upgradeMaxSingleEx: number,
  assignments: SocketAssignment[],
): number {
  const elemKeys: readonly ElementalKey[] = ["fire", "cold", "lightning"];
  let addedCostEx = 0.0;

  while (remOver.fire > 0 || remOver.cold > 0 || remOver.lightning > 0) {
    let best: { score: number; idx: number; opt: AugmentOption } | null = null;
    for (let idx = 0; idx < openSockets.length; idx += 1) {
      const pair = openSockets[idx];
      if (used.has(idx) || pair === undefined || pair[0].isWeaponSlot) {
        continue;
      }
      for (const opt of optsCache.get(pair[0].slotName) ?? []) {
        if (
          opt.priceEx > overcapMaxSingleEx ||
          opt.penaltyEx > 0.0 ||
          REBALANCE_STAT_KEYS.some((k) => opt.gains[k] < 0) ||
          checkSocketableLimitConflict(catalog, opt.rune, activeRunes) !== null
        ) {
          continue;
        }
        const covered = elemKeys.reduce((acc, ek) => acc + Math.min(remOver[ek], opt.gains[ek]), 0);
        if (covered <= 0) {
          continue;
        }
        const score = opt.priceEx / covered;
        if (best === null || score < best.score) {
          best = { score, idx, opt };
        }
      }
    }
    if (best === null) {
      break;
    }
    const sockPair = openSockets[best.idx];
    if (sockPair === undefined) {
      break;
    }
    const [sl, sockI] = sockPair;
    used.add(best.idx);
    activeRunes.push(best.opt.rune.name);
    addedCostEx += best.opt.priceEx;
    assignments.push({
      slotName: sl.slotName,
      socketIndex: sockI,
      runeName: best.opt.rune.name,
      zhCn: best.opt.rune.zhCn,
      priceEx: best.opt.priceEx,
      effectMultiplier: best.opt.multiplier,
      gains: { ...best.opt.gains },
      purpose: "overcap_buffer",
    });
    for (const ek of elemKeys) {
      remOver[ek] = Math.max(0, remOver[ek] - best.opt.gains[ek]);
    }
  }

  // Upgrade existing non-weapon socket runes to higher tiers when sockets are full and overcap remains unmet.
  const weaponSlotNames = new Set(
    openSockets.filter(([sl]) => sl.isWeaponSlot).map(([sl]) => sl.slotName),
  );
  while (remOver.fire > 0 || remOver.cold > 0 || remOver.lightning > 0) {
    let bestUpgrade: {
      score: number;
      asgnIdx: number;
      opt: AugmentOption;
      costDiff: number;
      elemDeltas: Record<ElementalKey, number>;
    } | null = null;
    for (let ai = 0; ai < assignments.length; ai += 1) {
      const cur = assignments[ai];
      if (cur === undefined || weaponSlotNames.has(cur.slotName)) continue;
      const removeIdx = activeRunes.indexOf(cur.runeName);
      const others =
        removeIdx >= 0
          ? [...activeRunes.slice(0, removeIdx), ...activeRunes.slice(removeIdx + 1)]
          : activeRunes;
      for (const opt of optsCache.get(cur.slotName) ?? []) {
        if (
          opt.rune.name === cur.runeName ||
          opt.priceEx > upgradeMaxSingleEx ||
          opt.penaltyEx > 0.0 ||
          REBALANCE_STAT_KEYS.some((k) => opt.gains[k] < 0 || opt.gains[k] < cur.gains[k]) ||
          checkSocketableLimitConflict(catalog, opt.rune, others) !== null
        ) {
          continue;
        }
        const elemDeltas: Record<ElementalKey, number> = {
          fire: opt.gains.fire - cur.gains.fire,
          cold: opt.gains.cold - cur.gains.cold,
          lightning: opt.gains.lightning - cur.gains.lightning,
        };
        const covered = elemKeys.reduce(
          (acc, ek) => acc + Math.min(remOver[ek], Math.max(0, elemDeltas[ek])),
          0,
        );
        if (covered <= 0) continue;
        const costDiff = Math.max(0, opt.priceEx - cur.priceEx);
        const score = (costDiff + 0.01) / covered;
        if (bestUpgrade === null || score < bestUpgrade.score) {
          bestUpgrade = { score, asgnIdx: ai, opt, costDiff, elemDeltas };
        }
      }
    }
    if (bestUpgrade === null) break;
    const prev = assignments[bestUpgrade.asgnIdx];
    if (prev === undefined) break;
    const prevIdx = activeRunes.indexOf(prev.runeName);
    if (prevIdx >= 0) {
      activeRunes[prevIdx] = bestUpgrade.opt.rune.name;
    } else {
      activeRunes.push(bestUpgrade.opt.rune.name);
    }
    addedCostEx += bestUpgrade.costDiff;
    assignments[bestUpgrade.asgnIdx] = {
      ...prev,
      runeName: bestUpgrade.opt.rune.name,
      zhCn: bestUpgrade.opt.rune.zhCn,
      priceEx: bestUpgrade.opt.priceEx,
      effectMultiplier: bestUpgrade.opt.multiplier,
      gains: { ...bestUpgrade.opt.gains },
    };
    for (const ek of elemKeys) {
      remOver[ek] = Math.max(0, remOver[ek] - Math.max(0, bestUpgrade.elemDeltas[ek]));
    }
  }
  return addedCostEx;
}

export function solveRuneAllocation(opts: SolveRuneAllocationOptions): Stage2RunePlan {
  const charLevel = opts.charLevel ?? 90;
  const isShaman = opts.isShaman ?? false;
  const maxSingleEx = opts.maxSingleEx ?? 200.0;
  const overcapMaxSingleEx = opts.overcapMaxSingleEx ?? 8.0;
  const excluded = opts.excludedRunes ?? new Set<string>();

  const remHard: Record<RebalanceStatKey, number> = {
    str: Math.max(0, Math.floor(opts.hardDeficits.str)),
    dex: Math.max(0, Math.floor(opts.hardDeficits.dex)),
    int: Math.max(0, Math.floor(opts.hardDeficits.int)),
    fire: Math.max(0, Math.floor(opts.hardDeficits.fire)),
    cold: Math.max(0, Math.floor(opts.hardDeficits.cold)),
    lightning: Math.max(0, Math.floor(opts.hardDeficits.lightning)),
    chaos: Math.max(0, Math.floor(opts.hardDeficits.chaos)),
    spirit: Math.max(0, Math.floor(opts.hardDeficits.spirit)),
  };
  const remOver: Record<ElementalKey, number> = {
    fire: Math.max(0, Math.floor(opts.overcapNeeds.fire)),
    cold: Math.max(0, Math.floor(opts.overcapNeeds.cold)),
    lightning: Math.max(0, Math.floor(opts.overcapNeeds.lightning)),
  };

  const hasNeed =
    REBALANCE_STAT_KEYS.some((k) => remHard[k] > 0) ||
    remOver.fire > 0 ||
    remOver.cold > 0 ||
    remOver.lightning > 0;
  const rejectedMaxRes = new Map<string, string>();

  const orderedSlots = [...opts.slots].sort(
    (a, b) =>
      Number(a.isWeaponSlot) - Number(b.isWeaponSlot) ||
      socketEffectMultiplier(b.parity, "Rune") - socketEffectMultiplier(a.parity, "Rune") ||
      compareAscii(a.slotName, b.slotName),
  );

  const openSockets: Array<readonly [EquippedSlotAudit, number]> = [];
  const optsCache = new Map<string, readonly AugmentOption[]>();
  const activeRunes: string[] = [];
  for (const sl of orderedSlots) {
    if (sl.editableSocketCount <= 0) {
      activeRunes.push(...sl.parity.existingRunes);
      continue;
    }
    activeRunes.push(...sl.preservedBoundRunes);
    const startIdx = sl.preservedBoundRunes.length;
    for (let k = 0; k < sl.editableSocketCount; k += 1) {
      openSockets.push([sl, startIdx + k]);
    }
    optsCache.set(
      sl.slotName,
      buildSlotOptions(
        sl,
        opts.catalog,
        charLevel,
        isShaman,
        maxSingleEx,
        opts.priceBook,
        excluded,
        hasNeed ? rejectedMaxRes : null,
      ),
    );
  }

  const assignments: SocketAssignment[] = [];
  const used = new Set<number>();
  let totalEx = 0.0;
  const elemKeys: readonly ElementalKey[] = ["fire", "cold", "lightning"];

  while (REBALANCE_STAT_KEYS.some((k) => remHard[k] > 0)) {
    const remSockets = openSockets.length - used.size;
    if (remSockets <= 0) {
      break;
    }
    const totalRemHard = REBALANCE_STAT_KEYS.reduce((acc, k) => acc + remHard[k], 0);
    const minNeededPerSocket = Math.ceil(totalRemHard / remSockets);

    interface Cand {
      readonly meetsPace: boolean;
      readonly clean: boolean;
      readonly score: number;
      readonly covered: number;
      readonly idx: number;
      readonly opt: AugmentOption;
    }
    const cands: Cand[] = [];
    for (let idx = 0; idx < openSockets.length; idx += 1) {
      if (used.has(idx)) {
        continue;
      }
      const pair = openSockets[idx];
      if (pair === undefined) {
        continue;
      }
      const [sl] = pair;
      for (const opt of optsCache.get(sl.slotName) ?? []) {
        if (checkSocketableLimitConflict(opts.catalog, opt.rune, activeRunes) !== null) {
          continue;
        }
        let posCov = 0;
        let negLoss = 0;
        for (const k of REBALANCE_STAT_KEYS) {
          if (opt.gains[k] > 0) {
            posCov += Math.min(remHard[k], opt.gains[k]);
          } else if (opt.gains[k] < 0) {
            negLoss += Math.abs(opt.gains[k]);
          }
        }
        const covered = posCov - negLoss;
        if (covered <= 0) {
          continue;
        }
        let overBonus = 0;
        for (const ek of elemKeys) {
          overBonus += Math.min(remOver[ek], Math.max(0, opt.gains[ek] - remHard[ek])) * 0.15;
        }
        const wpnPen = sl.isWeaponSlot ? 50.0 : 0.0;
        const score = (opt.priceEx + opt.penaltyEx + wpnPen) / (covered + overBonus);
        cands.push({
          meetsPace: covered >= minNeededPerSocket,
          clean: opt.penaltyEx <= 0.0 && negLoss === 0,
          score,
          covered,
          idx,
          opt,
        });
      }
    }
    if (cands.length === 0) {
      break;
    }
    const feasible = cands.filter((c) => c.meetsPace);
    const pool = feasible.length > 0 ? feasible : cands;
    const cleanPool = pool.filter((c) => c.clean);
    const effPool = cleanPool.length > 0 ? cleanPool : pool;
    effPool.sort((a, b) =>
      feasible.length > 0
        ? a.score - b.score || b.covered - a.covered || a.idx - b.idx
        : b.covered - a.covered || a.score - b.score || a.idx - b.idx,
    );
    const chosen = effPool[0];
    if (chosen === undefined) {
      break;
    }
    const sockPair = openSockets[chosen.idx];
    if (sockPair === undefined) {
      break;
    }
    const [sl, sockI] = sockPair;
    used.add(chosen.idx);
    activeRunes.push(chosen.opt.rune.name);
    totalEx += chosen.opt.priceEx;
    assignments.push({
      slotName: sl.slotName,
      socketIndex: sockI,
      runeName: chosen.opt.rune.name,
      zhCn: chosen.opt.rune.zhCn,
      priceEx: chosen.opt.priceEx,
      effectMultiplier: chosen.opt.multiplier,
      gains: { ...chosen.opt.gains },
      purpose: "hard_floor",
    });
    for (const k of REBALANCE_STAT_KEYS) {
      remHard[k] = Math.max(0, remHard[k] - chosen.opt.gains[k]);
    }
    for (const ek of elemKeys) {
      remOver[ek] = Math.max(0, remOver[ek] - chosen.opt.gains[ek]);
    }
  }

  totalEx += runOvercapBufferPhase(
    opts.catalog,
    openSockets,
    optsCache,
    used,
    activeRunes,
    remOver,
    overcapMaxSingleEx,
    maxSingleEx,
    assignments,
  );

  return {
    stage: 2,
    assignments,
    totalCostEx: roundDecimals(totalEx, 2),
    remainingHard: remHard,
    remainingOvercap: remOver,
    warnings: [...rejectedMaxRes.values()],
  };
}
