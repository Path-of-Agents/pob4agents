// SPDX-License-Identifier: GPL-3.0-only
/**
 * Greedy + exact small-N (2..6 items) safe equip-order checker for multi-slot
 * `what-if apply --ops` gear swaps.
 *
 * Detects intermediate-state attribute/level requirement deadlocks when swapping
 * multiple items sequentially and computes a safe equip ordering (or reports
 * cyclic deadlock requiring a temporary attribute bridge).
 * Pure O(n) linear line parsing; zero polynomial/ReDoS regexes.
 */

export const MIN_EQUIP_ORDER_SWAPS = 2;
export const MAX_EQUIP_ORDER_SWAPS = 6;

export interface AttrTriple {
  readonly str: number;
  readonly dex: number;
  readonly int: number;
}

export interface ItemAttrProfile {
  readonly reqStr: number;
  readonly reqDex: number;
  readonly reqInt: number;
  readonly reqLevel: number;
  readonly bonusStr: number;
  readonly bonusDex: number;
  readonly bonusInt: number;
}

export interface EquipSwapItemSpec {
  readonly slot: string;
  readonly oldItemRaw: string;
  readonly newItemRaw: string;
  readonly label?: string | undefined;
}

export interface BaseAttrState {
  readonly str: number;
  readonly dex: number;
  readonly int: number;
  readonly level?: number | undefined;
  readonly otherReqStr?: number | undefined;
  readonly otherReqDex?: number | undefined;
  readonly otherReqInt?: number | undefined;
}

export interface EquipOrderStep {
  readonly step: number;
  readonly slot: string;
  readonly label: string;
  readonly afterAttrs: AttrTriple;
  readonly minHeadroom: number;
}

export interface EquipOrderCheckResult {
  readonly checked: boolean;
  readonly swapCount: number;
  readonly originalOrderSafe: boolean;
  readonly hasSafeOrder: boolean;
  readonly deadlock: boolean;
  readonly recommendedOrder: readonly EquipOrderStep[];
  readonly failedOriginalStep?: {
    readonly slot: string;
    readonly deficits: readonly string[];
  };
  readonly deadlockDeficits?: readonly string[];
  readonly warning?: string;
}

const REQ_STR_RE = /^(?:str|strength|力量)\s*[:：]\s*(\d+)/i;
const REQ_DEX_RE = /^(?:dex|dexterity|敏捷)\s*[:：]\s*(\d+)/i;
const REQ_INT_RE = /^(?:int|intelligence|智慧)\s*[:：]\s*(\d+)/i;
const REQ_LVL_RE = /^(?:levelreq|level|需求等级|需求等級|等级|等級)\s*[:：]\s*(\d+)/i;
const ALL_ATTR_EN_RE = /^\+(\d+)\s+to\s+all\s+attributes\b/i;
const DUAL_ATTR_EN_RE =
  /^\+(\d+)\s+to\s+(strength|dexterity|intelligence)\s+and\s+(strength|dexterity|intelligence)\b/i;
const SINGLE_ATTR_EN_RE = /^\+(\d+)\s+to\s+(strength|dexterity|intelligence)\b/i;
const ALL_ATTR_ZH_RE = /^\+(\d+)\s*(?:全属性|全屬性|所有属性|所有屬性)/;
const SINGLE_ATTR_ZH_RE = /^\+(\d+)\s*(力量|敏捷|智慧)(?=$|[\s,，。；;（(])/;

function parseNonNegInt(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function addAttrByName(
  acc: { str: number; dex: number; int: number },
  name: string,
  val: number,
): void {
  const low = name.toLowerCase();
  if (low === "strength" || low === "力量") acc.str += val;
  else if (low === "dexterity" || low === "敏捷") acc.dex += val;
  else if (low === "intelligence" || low === "智慧") acc.int += val;
}

export function parseItemAttrProfile(rawText: string): ItemAttrProfile {
  let reqStr = 0;
  let reqDex = 0;
  let reqInt = 0;
  let reqLevel = 0;
  const bonus = { str: 0, dex: 0, int: 0 };

  const lines = rawText.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.replace(/^\{[^{}]*\}\s*/, "").trim();
    if (trimmed.length === 0) continue;

    let m = REQ_STR_RE.exec(trimmed);
    if (m !== null) {
      reqStr = Math.max(reqStr, parseNonNegInt(m[1]));
      continue;
    }
    m = REQ_DEX_RE.exec(trimmed);
    if (m !== null) {
      reqDex = Math.max(reqDex, parseNonNegInt(m[1]));
      continue;
    }
    m = REQ_INT_RE.exec(trimmed);
    if (m !== null) {
      reqInt = Math.max(reqInt, parseNonNegInt(m[1]));
      continue;
    }
    m = REQ_LVL_RE.exec(trimmed);
    if (m !== null) {
      reqLevel = Math.max(reqLevel, parseNonNegInt(m[1]));
      continue;
    }

    m = ALL_ATTR_EN_RE.exec(trimmed) ?? ALL_ATTR_ZH_RE.exec(trimmed);
    if (m !== null) {
      const v = parseNonNegInt(m[1]);
      bonus.str += v;
      bonus.dex += v;
      bonus.int += v;
      continue;
    }
    m = DUAL_ATTR_EN_RE.exec(trimmed);
    if (m !== null) {
      const v = parseNonNegInt(m[1]);
      addAttrByName(bonus, m[2] ?? "", v);
      addAttrByName(bonus, m[3] ?? "", v);
      continue;
    }
    m = SINGLE_ATTR_EN_RE.exec(trimmed) ?? SINGLE_ATTR_ZH_RE.exec(trimmed);
    if (m !== null) {
      const v = parseNonNegInt(m[1]);
      addAttrByName(bonus, m[2] ?? "", v);
    }
  }

  return {
    reqStr,
    reqDex,
    reqInt,
    reqLevel,
    bonusStr: bonus.str,
    bonusDex: bonus.dex,
    bonusInt: bonus.int,
  };
}

interface ParsedSwap {
  readonly index: number;
  readonly slot: string;
  readonly label: string;
  readonly oldProf: ItemAttrProfile;
  readonly newProf: ItemAttrProfile;
}

function evaluateStateDeficits(
  attrs: AttrTriple,
  activeProfiles: readonly ItemAttrProfile[],
  base: BaseAttrState,
): { readonly deficits: string[]; readonly minHeadroom: number } {
  let reqStr = base.otherReqStr ?? 0;
  let reqDex = base.otherReqDex ?? 0;
  let reqInt = base.otherReqInt ?? 0;
  let maxReqLvl = 0;

  for (const p of activeProfiles) {
    if (p.reqStr > reqStr) reqStr = p.reqStr;
    if (p.reqDex > reqDex) reqDex = p.reqDex;
    if (p.reqInt > reqInt) reqInt = p.reqInt;
    if (p.reqLevel > maxReqLvl) maxReqLvl = p.reqLevel;
  }

  const deficits: string[] = [];
  const headrooms: number[] = [];
  if (reqStr > 0) {
    headrooms.push(attrs.str - reqStr);
    if (attrs.str < reqStr) deficits.push(`Str ${attrs.str}/${reqStr}`);
  }
  if (reqDex > 0) {
    headrooms.push(attrs.dex - reqDex);
    if (attrs.dex < reqDex) deficits.push(`Dex ${attrs.dex}/${reqDex}`);
  }
  if (reqInt > 0) {
    headrooms.push(attrs.int - reqInt);
    if (attrs.int < reqInt) deficits.push(`Int ${attrs.int}/${reqInt}`);
  }
  if (base.level !== undefined && maxReqLvl > base.level) {
    deficits.push(`Level ${base.level}/${maxReqLvl}`);
  }
  const minHeadroom = headrooms.length > 0 ? Math.min(...headrooms) : 999;
  return { deficits, minHeadroom };
}

function applySwapStep(attrs: AttrTriple, swap: ParsedSwap): AttrTriple {
  return {
    str: attrs.str - swap.oldProf.bonusStr + swap.newProf.bonusStr,
    dex: attrs.dex - swap.oldProf.bonusDex + swap.newProf.bonusDex,
    int: attrs.int - swap.oldProf.bonusInt + swap.newProf.bonusInt,
  };
}

function simulateOrder(
  swaps: readonly ParsedSwap[],
  order: readonly number[],
  base: BaseAttrState,
): {
  readonly safe: boolean;
  readonly steps: EquipOrderStep[];
  readonly failedStep?: { readonly slot: string; readonly deficits: readonly string[] };
} {
  let attrs: AttrTriple = { str: base.str, dex: base.dex, int: base.int };
  const active: ItemAttrProfile[] = swaps.map((s) => s.oldProf);
  const steps: EquipOrderStep[] = [];

  for (let i = 0; i < order.length; i += 1) {
    const idx = order[i];
    const swap = idx !== undefined ? swaps[idx] : undefined;
    if (swap === undefined || idx === undefined) continue;
    attrs = applySwapStep(attrs, swap);
    active[idx] = swap.newProf;
    const { deficits, minHeadroom } = evaluateStateDeficits(attrs, active, base);
    if (deficits.length > 0) {
      return {
        safe: false,
        steps,
        failedStep: { slot: swap.slot, deficits },
      };
    }
    steps.push({
      step: i + 1,
      slot: swap.slot,
      label: swap.label,
      afterAttrs: attrs,
      minHeadroom,
    });
  }
  return { safe: true, steps };
}

function findSafeOrderGreedyThenExact(
  swaps: readonly ParsedSwap[],
  base: BaseAttrState,
): readonly EquipOrderStep[] | null {
  const n = swaps.length;

  // Phase 1: Greedy pass — pick the valid remaining swap maximizing minimum headroom.
  {
    let attrs: AttrTriple = { str: base.str, dex: base.dex, int: base.int };
    const active: ItemAttrProfile[] = swaps.map((s) => s.oldProf);
    const used = new Set<number>();
    const steps: EquipOrderStep[] = [];
    let stuck = false;

    for (let step = 0; step < n; step += 1) {
      let bestIdx = -1;
      let bestHeadroom = Number.NEGATIVE_INFINITY;
      let bestAttrs: AttrTriple = attrs;

      for (let i = 0; i < n; i += 1) {
        if (used.has(i)) continue;
        const swap = swaps[i];
        if (swap === undefined) continue;
        const nextAttrs = applySwapStep(attrs, swap);
        const saved = active[i];
        active[i] = swap.newProf;
        const { deficits, minHeadroom } = evaluateStateDeficits(nextAttrs, active, base);
        if (saved !== undefined) active[i] = saved;
        if (deficits.length === 0 && minHeadroom > bestHeadroom) {
          bestHeadroom = minHeadroom;
          bestIdx = i;
          bestAttrs = nextAttrs;
        }
      }
      if (bestIdx < 0) {
        stuck = true;
        break;
      }
      const chosen = swaps[bestIdx];
      if (chosen === undefined) {
        stuck = true;
        break;
      }
      used.add(bestIdx);
      active[bestIdx] = chosen.newProf;
      attrs = bestAttrs;
      steps.push({
        step: step + 1,
        slot: chosen.slot,
        label: chosen.label,
        afterAttrs: attrs,
        minHeadroom: bestHeadroom,
      });
    }
    if (!stuck && steps.length === n) {
      return steps;
    }
  }

  // Phase 2: Exact DFS fallback for small N (<= 6, max 720 permutations).
  const active: ItemAttrProfile[] = swaps.map((s) => s.oldProf);
  const used = new Uint8Array(n);
  const path: EquipOrderStep[] = [];

  const dfs = (attrs: AttrTriple, depth: number): boolean => {
    if (depth === n) return true;
    for (let i = 0; i < n; i += 1) {
      if (used[i] === 1) continue;
      const swap = swaps[i];
      if (swap === undefined) continue;
      const nextAttrs = applySwapStep(attrs, swap);
      const prevProf = active[i];
      active[i] = swap.newProf;
      const { deficits, minHeadroom } = evaluateStateDeficits(nextAttrs, active, base);
      if (deficits.length === 0) {
        used[i] = 1;
        path.push({
          step: depth + 1,
          slot: swap.slot,
          label: swap.label,
          afterAttrs: nextAttrs,
          minHeadroom,
        });
        if (dfs(nextAttrs, depth + 1)) return true;
        path.pop();
        used[i] = 0;
      }
      if (prevProf !== undefined) active[i] = prevProf;
    }
    return false;
  };

  return dfs({ str: base.str, dex: base.dex, int: base.int }, 0) ? [...path] : null;
}

/**
 * Validate intermediate attribute/level requirements for a 2..6 item multi-slot swap.
 */
export function planSafeEquipOrder(
  swapsInput: readonly EquipSwapItemSpec[],
  base: BaseAttrState,
): EquipOrderCheckResult {
  const n = swapsInput.length;
  if (n < MIN_EQUIP_ORDER_SWAPS || n > MAX_EQUIP_ORDER_SWAPS) {
    return {
      checked: false,
      swapCount: n,
      originalOrderSafe: true,
      hasSafeOrder: true,
      deadlock: false,
      recommendedOrder: [],
    };
  }

  const swaps: ParsedSwap[] = swapsInput.map((s, index) => ({
    index,
    slot: s.slot,
    label: s.label ?? s.slot,
    oldProf: parseItemAttrProfile(s.oldItemRaw),
    newProf: parseItemAttrProfile(s.newItemRaw),
  }));

  const naturalOrder = swaps.map((_, i) => i);
  const naturalSim = simulateOrder(swaps, naturalOrder, base);
  if (naturalSim.safe) {
    return {
      checked: true,
      swapCount: n,
      originalOrderSafe: true,
      hasSafeOrder: true,
      deadlock: false,
      recommendedOrder: naturalSim.steps,
    };
  }

  const safeSteps = findSafeOrderGreedyThenExact(swaps, base);
  if (safeSteps !== null) {
    const seqText = safeSteps.map((s) => `${s.step}.${s.slot}`).join(" -> ");
    const failDesc = naturalSim.failedStep
      ? `原顺序换装至 ${naturalSim.failedStep.slot} 时会出现中间态属性缺口（${naturalSim.failedStep.deficits.join(", ")}）`
      : "原顺序存在中间态属性缺口";
    return {
      checked: true,
      swapCount: n,
      originalOrderSafe: false,
      hasSafeOrder: true,
      deadlock: false,
      recommendedOrder: safeSteps,
      ...(naturalSim.failedStep !== undefined ? { failedOriginalStep: naturalSim.failedStep } : {}),
      warning: `[equip-order] ${failDesc}；建议按安全穿戴顺序换装：${seqText}。`,
    };
  }

  const finalAttrs = swaps.reduce<AttrTriple>((acc, s) => applySwapStep(acc, s), {
    str: base.str,
    dex: base.dex,
    int: base.int,
  });
  const finalCheck = evaluateStateDeficits(
    finalAttrs,
    swaps.map((s) => s.newProf),
    base,
  );
  const deadlockDeficits =
    finalCheck.deficits.length > 0
      ? finalCheck.deficits
      : (naturalSim.failedStep?.deficits ?? ["intermediate attribute cycle"]);

  return {
    checked: true,
    swapCount: n,
    originalOrderSafe: false,
    hasSafeOrder: false,
    deadlock: true,
    recommendedOrder: [],
    ...(naturalSim.failedStep !== undefined ? { failedOriginalStep: naturalSim.failedStep } : {}),
    deadlockDeficits,
    warning: `[equip-order-deadlock] ${n} 件换装任意直接顺序均触发中间态属性/等级死锁（${deadlockDeficits.join(", ")}）；换装前需先借用过渡属性饰品或临时天赋 +5 属性点搭桥。`,
  };
}
