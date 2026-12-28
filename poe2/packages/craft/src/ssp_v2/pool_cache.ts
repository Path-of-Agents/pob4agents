// SPDX-License-Identifier: GPL-3.0-only
/**
 * CraftSolver v2 (`ssp_v2`) mod-pool probability cache with 22-bit whittle-level tracking,
 * heavy-pad denominator adjustment, dynamic multi-word bitmask filtering, and jackpot
 * byproduct probability extraction. Pure isomorphic module (0 node:* imports, 0 `mdp/*`).
 */

import { KNOWN_CATALYST_TAGS } from "../catalog/bitmask_index.js";
import type { ModPoolEngine } from "../pool/engine.js";
import { bossOmenAllowedOnBaseSlug } from "../pool/omen_validation.js";
import { DEFAULT_CATALYST_REFILL_COST_EX } from "../rules/catalyst_rules.js";
import {
  boundedMapSet,
  EMPTY_STARTING_TAG_LOCK_CONTEXT,
  type StartingTagLockContext,
} from "../rules/dynamic_tags.js";
import { boneFamilyForSlug } from "../rules/version_rules.js";
import type { BaseItemEntry, LeverEntry } from "../types.js";
import type { CompiledJackpotPool } from "./jackpot_whitelist.js";
import type { EffectivePriceEval, OrderBookPriceModel } from "./orderbook_prices.js";
import { evalV2DesecrateProbs } from "./pool_desecrate_fast.js";
import {
  evalV2NormalAddProbs,
  type PreparedV2PoolData,
  prepareV2PoolData,
  resolveV2SpellLockMask,
} from "./pool_eval_fast.js";
import {
  buildAddTransitions,
  isUnitDistribution,
  mergeTransitions,
  poolWeightShareOf,
  type V2AddProbs,
} from "./pool_transitions.js";
import { HEAVY_PAD_WEIGHT_THRESHOLD } from "./state_codec.js";
import type { ResolvedGoalSet } from "./types.js";

export {
  buildAddTransitions,
  isUnitDistribution,
  mergeTransitions,
  poolWeightShareOf,
  type V2AddProbs,
};

const BOSS_TAG_TO_OMEN: Readonly<Record<string, string>> = {
  amanamu: "Omen of the Liege",
  kurgal: "Omen of the Blackblooded",
  ulaman: "Omen of the Sovereign",
};

const BOSS_TAG_KEY_CODE: ReadonlyMap<string, number> = new Map([
  ["amanamu", 1],
  ["kurgal", 2],
  ["ulaman", 3],
]);

export interface RelevantBossOmen {
  readonly bossTag: string;
  readonly omenName: string;
  readonly targetIndices: readonly number[];
  readonly hasPrefixTarget: boolean;
  readonly hasSuffixTarget: boolean;
}

export interface RelevantCatalystTag {
  readonly tag: string;
  readonly targetIndices: readonly number[];
  readonly hasPrefixTarget: boolean;
  readonly hasSuffixTarget: boolean;
}

const CATALYST_ELIGIBLE_SLUGS: ReadonlySet<string> = new Set(["Rings", "Amulets"]);
const CATALYST_TAGS: ReadonlySet<string> = new Set(KNOWN_CATALYST_TAGS);
const CATALYST_KEY_CODE: ReadonlyMap<string, number> = new Map(
  KNOWN_CATALYST_TAGS.map((tag, idx) => [tag, idx + 1]),
);

const NORMAL_LOW_MULT = 2_097_152; // 2^21

export interface ResolvedLeverPrice {
  readonly lever: LeverEntry;
  readonly price: EffectivePriceEval;
}

export function boneFamilyForBaseSlug(slug: string): string | null {
  return boneFamilyForSlug(slug);
}

export class V2PoolCache {
  readonly engine: ModPoolEngine;
  readonly base: BaseItemEntry;
  readonly boneFamily: string | null;
  readonly ilvl: number;
  readonly goalSet: ResolvedGoalSet;
  readonly priceModel: OrderBookPriceModel;
  readonly jackpot: CompiledJackpotPool;
  readonly matchingEssences = new Map<number, LeverEntry[]>();
  readonly matchingPerfEssences = new Map<number, LeverEntry[]>();
  readonly relevantBossOmens: readonly RelevantBossOmen[];
  readonly relevantCatalystTags: readonly RelevantCatalystTag[];
  /** Ex cost of one 20-catalyst refill charged on every Catalysing Exaltation hyperedge. */
  readonly catalystRefillCostEx: number;
  readonly minTargetReqLevel: number;
  readonly targetMinReqLevelByIdx: readonly number[];
  readonly modWeightsById: ReadonlyMap<string, number>;
  readonly startingTagLock: StartingTagLockContext;

  private readonly prepared: PreparedV2PoolData;
  private readonly normalNumCache = new Map<number, V2AddProbs>();
  private readonly normalStrCache = new Map<string, V2AddProbs>();
  private readonly desecrateNumCache = new Map<number, V2AddProbs>();
  private readonly desecrateStrCache = new Map<string, V2AddProbs>();
  private readonly leverCache = new Map<string, LeverEntry | null>();
  private readonly actionPriceCache = new Map<string, ResolvedLeverPrice | null>();
  private readonly avgHeavyPadWeight: number;

  constructor(
    engine: ModPoolEngine,
    base: BaseItemEntry,
    ilvl: number,
    goalSet: ResolvedGoalSet,
    priceModel: OrderBookPriceModel,
    jackpot: CompiledJackpotPool,
    opts?: {
      readonly catalystRefillCostEx?: number | undefined;
      readonly startingTagLock?: StartingTagLockContext | undefined;
    },
  ) {
    this.engine = engine;
    this.base = base;
    this.boneFamily = boneFamilyForBaseSlug(base.poe2dbSlug);
    this.ilvl = ilvl;
    this.goalSet = goalSet;
    this.priceModel = priceModel;
    this.jackpot = jackpot;
    const refill = opts?.catalystRefillCostEx;
    this.catalystRefillCostEx =
      refill !== undefined && Number.isFinite(refill) && refill >= 0
        ? refill
        : DEFAULT_CATALYST_REFILL_COST_EX;
    this.startingTagLock = opts?.startingTagLock ?? EMPTY_STARTING_TAG_LOCK_CONTEXT;

    const normalIndex = engine.getCompiledPoolIndex(base.poe2dbSlug, "normal");
    const desecIndex = engine.getCompiledPoolIndex(base.poe2dbSlug, "desecrated");
    this.prepared = prepareV2PoolData(
      normalIndex,
      desecIndex,
      goalSet.allTargets,
      jackpot,
      base.tags,
      this.startingTagLock.extraTags,
    );

    const wMap = new Map<string, number>();
    let heavySum = 0;
    let heavyCnt = 0;
    for (let i = 0; i < normalIndex.count; i += 1) {
      const m = normalIndex.mods[i];
      if (m === undefined) continue;
      wMap.set(m.modId, m.weight);
      if (m.requiredLevel <= ilvl && m.weight >= HEAVY_PAD_WEIGHT_THRESHOLD) {
        heavySum += m.weight;
        heavyCnt += 1;
      }
    }
    this.modWeightsById = wMap;
    this.avgHeavyPadWeight = heavyCnt > 0 ? heavySum / heavyCnt : 0;

    let minTargetLvl = ilvl;
    const perTargetMin: number[] = [];
    for (const t of goalSet.allTargets) {
      let tMin = ilvl;
      for (const m of t.matchingEntries) {
        if (m.requiredLevel > 0 && m.requiredLevel < tMin) {
          tMin = m.requiredLevel;
        }
      }
      perTargetMin.push(tMin);
      if (tMin < minTargetLvl) minTargetLvl = tMin;
    }
    this.targetMinReqLevelByIdx = perTargetMin;
    this.minTargetReqLevel = minTargetLvl;

    const bossMap = new Map<string, { readonly indices: number[]; hasP: boolean; hasS: boolean }>();
    // Boss omens only exist for Weapon/Jewellery Desecration: on armour/jewel bases the game
    // ignores them, so `relevantBossOmens` must stay empty instead of emitting an illegal branch.
    if (bossOmenAllowedOnBaseSlug(base.poe2dbSlug)) {
      for (let i = 0; i < goalSet.allTargets.length; i += 1) {
        const t = goalSet.allTargets[i];
        if (t === undefined) continue;
        for (const m of t.matchingEntries) {
          if (m.sourcePool !== "desecrated" || m.bossTag === null || m.requiredLevel > ilvl) {
            continue;
          }
          if (BOSS_TAG_TO_OMEN[m.bossTag] === undefined) continue;
          const cur = bossMap.get(m.bossTag) ?? { indices: [], hasP: false, hasS: false };
          if (!cur.indices.includes(i)) cur.indices.push(i);
          if (m.affixSide === "prefix") cur.hasP = true;
          else if (m.affixSide === "suffix") cur.hasS = true;
          bossMap.set(m.bossTag, cur);
        }
      }
    }
    this.relevantBossOmens = [...bossMap.entries()].map(([bossTag, info]) => ({
      bossTag,
      omenName: BOSS_TAG_TO_OMEN[bossTag] ?? "",
      targetIndices: info.indices,
      hasPrefixTarget: info.hasP,
      hasSuffixTarget: info.hasS,
    }));

    const catMap = new Map<string, { readonly indices: number[]; hasP: boolean; hasS: boolean }>();
    if (CATALYST_ELIGIBLE_SLUGS.has(base.poe2dbSlug)) {
      for (let i = 0; i < goalSet.allTargets.length; i += 1) {
        const t = goalSet.allTargets[i];
        if (t === undefined) continue;
        for (const m of t.matchingEntries) {
          if (m.sourcePool !== "normal" || m.requiredLevel > ilvl) continue;
          for (const tag of m.modTags) {
            if (!CATALYST_TAGS.has(tag)) continue;
            const cur = catMap.get(tag) ?? { indices: [], hasP: false, hasS: false };
            if (!cur.indices.includes(i)) cur.indices.push(i);
            if (m.affixSide === "prefix") cur.hasP = true;
            else if (m.affixSide === "suffix") cur.hasS = true;
            catMap.set(tag, cur);
          }
        }
      }
    }
    this.relevantCatalystTags = [...catMap.entries()].map(([tag, info]) => ({
      tag,
      targetIndices: info.indices,
      hasPrefixTarget: info.hasP,
      hasSuffixTarget: info.hasS,
    }));

    const slug = base.poe2dbSlug;
    for (const lv of engine.listLevers(undefined, true)) {
      if (priceModel.baseBook.isExcluded(lv)) continue;
      const mid = lv.forcedMods[slug];
      if (!mid) continue;
      for (let i = 0; i < goalSet.allTargets.length; i += 1) {
        const t = goalSet.allTargets[i];
        if (t === undefined || !t.matchingModIds.has(mid)) continue;
        if (lv.category === "essence") {
          const list = this.matchingEssences.get(i) ?? [];
          list.push(lv);
          this.matchingEssences.set(i, list);
        } else if (
          lv.category === "perfect_or_corrupted_essence" ||
          lv.category === "alloy" ||
          lv.category === "liquid_emotion"
        ) {
          const list = this.matchingPerfEssences.get(i) ?? [];
          list.push(lv);
          this.matchingPerfEssences.set(i, list);
        }
      }
    }
  }

  private minHeldTargetReqLevel(hitMask: number): number {
    if (hitMask === 0) return this.minTargetReqLevel;
    let minLvl = this.ilvl;
    let found = false;
    for (let i = 0; i < this.targetMinReqLevelByIdx.length; i += 1) {
      if ((hitMask & (1 << i)) === 0) continue;
      const lvl = this.targetMinReqLevelByIdx[i] ?? this.ilvl;
      if (!found || lvl < minLvl) {
        minLvl = lvl;
        found = true;
      }
    }
    return found ? minLvl : this.minTargetReqLevel;
  }

  resolveLeverSafe(name: string): LeverEntry | null {
    const cached = this.leverCache.get(name);
    if (cached !== undefined) return cached;
    try {
      const lv = this.engine.resolveLever(name);
      this.leverCache.set(name, lv);
      return lv;
    } catch {
      this.leverCache.set(name, null);
      return null;
    }
  }

  resolveActionPrice(leverName: string, omens: readonly string[]): ResolvedLeverPrice | null {
    const key = omens.length === 0 ? leverName : `${leverName}\0${omens.join("\0")}`;
    const cached = this.actionPriceCache.get(key);
    if (cached !== undefined) return cached;
    const lv = this.resolveLeverSafe(leverName);
    if (lv === null) {
      this.actionPriceCache.set(key, null);
      return null;
    }
    const omEntries: LeverEntry[] = [];
    for (let i = 0; i < omens.length; i += 1) {
      const o = omens[i];
      if (o === undefined) continue;
      const oe = this.resolveLeverSafe(o);
      if (oe === null) {
        this.actionPriceCache.set(key, null);
        return null;
      }
      omEntries.push(oe);
    }
    const price = this.priceModel.effectiveActionCost(lv, omEntries, 1);
    const entry = price === null ? null : { lever: lv, price };
    this.actionPriceCache.set(key, entry);
    return entry;
  }

  normalAddProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    heavyPad: boolean,
    resultRarity: "MAGIC" | "RARE" = "RARE",
    allowJackpotLiquidation = true,
    catalystTag: string | null = null,
    catalystQuality = 0,
    useStartingTagLock = false,
  ): V2AddProbs {
    const effSpellLockMask = resolveV2SpellLockMask(this.prepared, hitMask, useStartingTagLock);
    const catCode = catalystTag === null ? 0 : (CATALYST_KEY_CODE.get(catalystTag) ?? -1);
    const useNumKey =
      catCode >= 0 &&
      Number.isInteger(floor) &&
      floor >= 0 &&
      floor < 256 &&
      Number.isInteger(hitMask) &&
      hitMask >= 0 &&
      hitMask < 256 &&
      Number.isInteger(catalystQuality) &&
      catalystQuality >= 0 &&
      catalystQuality <= 100;

    let numKey = 0;
    let strKey = "";
    if (useNumKey) {
      const low =
        (openP ? 1 : 0) |
        (openS ? 2 : 0) |
        (heavyPad ? 4 : 0) |
        (resultRarity === "MAGIC" ? 8 : 0) |
        (allowJackpotLiquidation ? 16 : 0) |
        (effSpellLockMask << 5) |
        (catCode << 10) |
        (catalystQuality << 14);
      const high = floor | (hitMask << 8);
      numKey = high * NORMAL_LOW_MULT + low;
      const cached = this.normalNumCache.get(numKey);
      if (cached !== undefined) return cached;
    } else {
      strKey = `${openP ? 1 : 0}:${openS ? 1 : 0}:${floor}:${hitMask}:${heavyPad ? 1 : 0}:${resultRarity}:${allowJackpotLiquidation ? 1 : 0}:${catalystTag ?? ""}:${catalystQuality}:${effSpellLockMask}`;
      const cached = this.normalStrCache.get(strKey);
      if (cached !== undefined) return cached;
    }

    const res = evalV2NormalAddProbs({
      data: this.prepared,
      ilvl: this.ilvl,
      avgHeavyPadWeight: this.avgHeavyPadWeight,
      heldCutoffLvl: this.minHeldTargetReqLevel(hitMask),
      openP,
      openS,
      floor,
      hitMask,
      heavyPad,
      resultRarity,
      allowJackpotLiquidation,
      catalystTag,
      catalystQuality,
      effSpellLockMask,
    });
    if (useNumKey) {
      boundedMapSet(this.normalNumCache, numKey, res);
    } else {
      boundedMapSet(this.normalStrCache, strKey, res);
    }
    return res;
  }

  desecrateProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    echoes: boolean,
    bossTag: string | null = null,
    useStartingTagLock = false,
  ): V2AddProbs {
    const effSpellLockMask = resolveV2SpellLockMask(this.prepared, hitMask, useStartingTagLock);
    const bossCode = bossTag === null ? 0 : (BOSS_TAG_KEY_CODE.get(bossTag) ?? -1);
    const useNumKey =
      bossCode >= 0 &&
      Number.isInteger(floor) &&
      floor >= 0 &&
      floor < 256 &&
      Number.isInteger(hitMask) &&
      hitMask >= 0 &&
      hitMask < 256;

    let numKey = 0;
    let strKey = "";
    if (useNumKey) {
      const low =
        (openP ? 1 : 0) |
        (openS ? 2 : 0) |
        (echoes ? 4 : 0) |
        (bossCode << 3) |
        (effSpellLockMask << 5);
      const high = floor | (hitMask << 8);
      numKey = high * 1024 + low;
      const cached = this.desecrateNumCache.get(numKey);
      if (cached !== undefined) return cached;
    } else {
      strKey = `${openP ? 1 : 0}:${openS ? 1 : 0}:${floor}:${hitMask}:${echoes ? 1 : 0}:${bossTag ?? ""}:${effSpellLockMask}`;
      const cached = this.desecrateStrCache.get(strKey);
      if (cached !== undefined) return cached;
    }

    const res = evalV2DesecrateProbs({
      data: this.prepared,
      ilvl: this.ilvl,
      heldCutoffLvl: this.minHeldTargetReqLevel(hitMask),
      openP,
      openS,
      floor,
      hitMask,
      echoes,
      bossTag,
      effSpellLockMask,
    });
    if (useNumKey) {
      boundedMapSet(this.desecrateNumCache, numKey, res);
    } else {
      boundedMapSet(this.desecrateStrCache, strKey, res);
    }
    return res;
  }
}
