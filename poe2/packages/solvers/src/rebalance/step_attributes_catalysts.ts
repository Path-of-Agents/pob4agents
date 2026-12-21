// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import { goldRespecCostForLevel } from "../rune/catalog.js";
import { DEFAULT_CATALYST_PRICES_EX, type PriceLookup } from "../rune/pricing.js";
import { normalizeLookupKey, roundDecimals } from "../shared/guards.js";
import {
  type AttributeKey,
  type AttributeNodeInfo,
  type AttributeSwapAction,
  type CatalystUpgradeAction,
  type ElementalKey,
  type EquippedSlotAudit,
  effectiveAttrDeficits,
  effectiveAttrSurpluses,
  RESISTANCE_POLICY,
  type RebalanceStatKey,
  type Stage1AttributePlan,
  type Stage3CatalystPlan,
  type Stage5PurchaseFallback,
  type StatSnapshot,
} from "./types.js";

export const ATTRIBUTE_NODE_STEP = 5;

export interface CatalystSpec {
  readonly name: string;
  readonly descriptor: string;
  readonly zhCn: string;
  readonly tags: readonly string[];
}

export const POE2_CATALYSTS: readonly CatalystSpec[] = [
  { name: "Flesh Catalyst", descriptor: "Life", zhCn: "血肉催化剂", tags: ["life"] },
  { name: "Neural Catalyst", descriptor: "Mana", zhCn: "神经催化剂", tags: ["mana"] },
  {
    name: "Carapace Catalyst",
    descriptor: "Defence",
    zhCn: "甲壳催化剂",
    tags: ["defences", "armour", "evasion", "energyshield"],
  },
  {
    name: "Uul-Netol's Catalyst",
    descriptor: "Physical",
    zhCn: "乌尔尼多的催化剂",
    tags: ["physical"],
  },
  { name: "Xoph's Catalyst", descriptor: "Fire", zhCn: "索伏的催化剂", tags: ["fire"] },
  { name: "Tul's Catalyst", descriptor: "Cold", zhCn: "托沃的催化剂", tags: ["cold"] },
  { name: "Esh's Catalyst", descriptor: "Lightning", zhCn: "艾许的催化剂", tags: ["lightning"] },
  { name: "Chayula's Catalyst", descriptor: "Chaos", zhCn: "夏乌拉的催化剂", tags: ["chaos"] },
  { name: "Reaver Catalyst", descriptor: "Attack", zhCn: "掠夺者催化剂", tags: ["attack"] },
  { name: "Sibilant Catalyst", descriptor: "Caster", zhCn: "嘶鸣催化剂", tags: ["caster"] },
  { name: "Skittering Catalyst", descriptor: "Speed", zhCn: "疾行催化剂", tags: ["speed"] },
  { name: "Adaptive Catalyst", descriptor: "Attribute", zhCn: "适应催化剂", tags: ["attribute"] },
  { name: "Necrotic Catalyst", descriptor: "Minion", zhCn: "死灵催化剂", tags: ["minion"] },
] as const;

export type NonSpiritStatKey = Exclude<RebalanceStatKey, "spirit">;

const CATALYST_MATCHERS: Readonly<
  Record<string, ReadonlyArray<readonly [RegExp, readonly NonSpiritStatKey[]]>>
> = {
  "Xoph's Catalyst": [
    [/\+(\d+)%\s+to\s+Fire\s+Resistance/gi, ["fire"]],
    [/\+(\d+)%\s+to\s+Fire\s+and\s+Cold\s+Resistances/gi, ["fire", "cold"]],
    [/\+(\d+)%\s+to\s+Fire\s+and\s+Lightning\s+Resistances/gi, ["fire", "lightning"]],
    [/\+(\d+)%\s+to\s+Fire\s+and\s+Chaos\s+Resistances/gi, ["fire", "chaos"]],
    [/\+(\d+)%\s+to\s+all\s+Elemental\s+Resistances/gi, ["fire", "cold", "lightning"]],
  ],
  "Tul's Catalyst": [
    [/\+(\d+)%\s+to\s+Cold\s+Resistance/gi, ["cold"]],
    [/\+(\d+)%\s+to\s+Fire\s+and\s+Cold\s+Resistances/gi, ["fire", "cold"]],
    [/\+(\d+)%\s+to\s+Cold\s+and\s+Lightning\s+Resistances/gi, ["cold", "lightning"]],
    [/\+(\d+)%\s+to\s+Cold\s+and\s+Chaos\s+Resistances/gi, ["cold", "chaos"]],
    [/\+(\d+)%\s+to\s+all\s+Elemental\s+Resistances/gi, ["fire", "cold", "lightning"]],
  ],
  "Esh's Catalyst": [
    [/\+(\d+)%\s+to\s+Lightning\s+Resistance/gi, ["lightning"]],
    [/\+(\d+)%\s+to\s+Fire\s+and\s+Lightning\s+Resistances/gi, ["fire", "lightning"]],
    [/\+(\d+)%\s+to\s+Cold\s+and\s+Lightning\s+Resistances/gi, ["cold", "lightning"]],
    [/\+(\d+)%\s+to\s+Lightning\s+and\s+Chaos\s+Resistances/gi, ["lightning", "chaos"]],
    [/\+(\d+)%\s+to\s+all\s+Elemental\s+Resistances/gi, ["fire", "cold", "lightning"]],
  ],
  "Chayula's Catalyst": [
    [/\+(\d+)%\s+to\s+Chaos\s+Resistance/gi, ["chaos"]],
    [/\+(\d+)%\s+to\s+(?:Fire|Cold|Lightning)\s+and\s+Chaos\s+Resistances/gi, ["chaos"]],
  ],
  "Adaptive Catalyst": [
    [/\+(\d+)\s+to\s+Strength\b/gi, ["str"]],
    [/\+(\d+)\s+to\s+Dexterity\b/gi, ["dex"]],
    [/\+(\d+)\s+to\s+Intelligence\b/gi, ["int"]],
    [/\+(\d+)\s+to\s+Strength\s+and\s+Dexterity\b/gi, ["str", "dex"]],
    [/\+(\d+)\s+to\s+Strength\s+and\s+Intelligence\b/gi, ["str", "int"]],
    [/\+(\d+)\s+to\s+Dexterity\s+and\s+Intelligence\b/gi, ["dex", "int"]],
    [/\+(\d+)\s+to\s+all\s+Attributes\b/gi, ["str", "dex", "int"]],
  ],
};

export function solveAttributeRespec(
  snapshot: StatSnapshot,
  attrNodes: readonly AttributeNodeInfo[],
  goldRespecPrices: readonly number[] = [],
): Stage1AttributePlan {
  const deficits = effectiveAttrDeficits(snapshot);
  const surpluses = effectiveAttrSurpluses(snapshot);
  const warnings: string[] = [];

  if (snapshot.giantsBlood && deficits.str > 0) {
    warnings.push(
      "Giant's Blood active (3x martial weapon Str requirement included in ReqStr floor).",
    );
  }

  let skippedWs = 0;
  let skippedRad = 0;
  const swappable: Record<AttributeKey, AttributeNodeInfo[]> = { str: [], dex: [], int: [] };
  const sortedNodes = [...attrNodes].sort((a, b) => a.nodeId - b.nodeId);

  for (const nd of sortedNodes) {
    if (nd.allocMode !== 0) {
      skippedWs += 1;
      continue;
    }
    if (nd.inRadiusJewel) {
      skippedRad += 1;
      continue;
    }
    swappable[nd.currentAttr].push(nd);
  }

  const attrs: readonly AttributeKey[] = ["str", "dex", "int"];
  const swaps: AttributeSwapAction[] = [];

  while (deficits.str > 0 || deficits.dex > 0 || deficits.int > 0) {
    let target: AttributeKey = "str";
    for (const a of attrs) {
      if (deficits[a] > deficits[target]) {
        target = a;
      }
    }
    if (deficits[target] <= 0) {
      break;
    }
    const donors = attrs.filter(
      (a) => a !== target && surpluses[a] >= ATTRIBUTE_NODE_STEP && swappable[a].length > 0,
    );
    if (donors.length === 0) {
      break;
    }
    let donor = donors[0];
    for (const d of donors) {
      if (
        donor === undefined ||
        surpluses[d] > surpluses[donor] ||
        (surpluses[d] === surpluses[donor] && swappable[d].length > swappable[donor].length)
      ) {
        donor = d;
      }
    }
    if (donor === undefined) {
      break;
    }
    const node = swappable[donor].shift();
    if (node === undefined) {
      break;
    }
    swaps.push({
      nodeId: node.nodeId,
      fromAttr: donor,
      toAttr: target,
      delta: ATTRIBUTE_NODE_STEP,
    });
    surpluses[donor] -= ATTRIBUTE_NODE_STEP;
    deficits[target] = Math.max(0, deficits[target] - ATTRIBUTE_NODE_STEP);
  }

  return {
    stage: 1,
    swaps,
    goldCost: goldRespecCostForLevel(goldRespecPrices, snapshot.level, swaps.length, 1),
    remainingDeficits: deficits,
    skippedWsOnlyCount: skippedWs,
    skippedRadiusSensitiveCount: skippedRad,
    warnings,
  };
}

function stripBraceTags(text: string): string {
  if (!text.includes("{")) {
    return text;
  }
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const open = text.indexOf("{", cursor);
    if (open === -1) {
      out += text.slice(cursor);
      break;
    }
    const close = text.indexOf("}", open + 1);
    if (close === -1) {
      out += text.slice(cursor);
      break;
    }
    if (close === open + 1) {
      out += text.slice(cursor, close + 1);
    } else {
      out += text.slice(cursor, open);
    }
    cursor = close + 1;
  }
  return out;
}

export function estimateCatalystGains(
  rawText: string,
  catalystName: string,
  qualityPct = 20,
): { readonly gains: Record<NonSpiritStatKey, number>; readonly skippedUnscalable: number } {
  const gains: Record<NonSpiritStatKey, number> = {
    str: 0,
    dex: 0,
    int: 0,
    fire: 0,
    cold: 0,
    lightning: 0,
    chaos: 0,
  };
  let skippedUnscalable = 0;
  const matchers = CATALYST_MATCHERS[catalystName];
  if (matchers === undefined) {
    return { gains, skippedUnscalable: 0 };
  }
  for (const line of rawText.split(/\r?\n/)) {
    const st = line.trim();
    if (st.length === 0) {
      continue;
    }
    const low = st.toLowerCase();
    if (low.includes("{unscalable}")) {
      skippedUnscalable += 1;
      continue;
    }
    if (low.includes("{enchant}") || low.includes("{rune}")) {
      continue;
    }
    const cleaned = stripBraceTags(st).trim();
    for (const [pat, keys] of matchers) {
      for (const m of cleaned.matchAll(pat)) {
        if (m[1] === undefined) {
          continue;
        }
        const delta = Math.floor((Number.parseInt(m[1], 10) * qualityPct) / 100);
        if (delta > 0) {
          for (const k of keys) {
            gains[k] += delta;
          }
        }
      }
    }
  }
  return { gains, skippedUnscalable };
}

export function solveCatalystUpgrades(
  slots: readonly EquippedSlotAudit[],
  hardDeficits: Readonly<Record<NonSpiritStatKey, number>>,
  overcapNeeds: Readonly<Record<ElementalKey, number>>,
  priceBook?: PriceLookup | undefined,
  maxTotalEx = 200.0,
): Stage3CatalystPlan {
  const remHard: Record<NonSpiritStatKey, number> = {
    str: Math.max(0, Math.floor(hardDeficits.str)),
    dex: Math.max(0, Math.floor(hardDeficits.dex)),
    int: Math.max(0, Math.floor(hardDeficits.int)),
    fire: Math.max(0, Math.floor(hardDeficits.fire)),
    cold: Math.max(0, Math.floor(hardDeficits.cold)),
    lightning: Math.max(0, Math.floor(hardDeficits.lightning)),
    chaos: Math.max(0, Math.floor(hardDeficits.chaos)),
  };
  const remOver: Record<ElementalKey, number> = {
    fire: Math.max(0, Math.floor(overcapNeeds.fire)),
    cold: Math.max(0, Math.floor(overcapNeeds.cold)),
    lightning: Math.max(0, Math.floor(overcapNeeds.lightning)),
  };

  const eligibleSlots = slots.filter((s) => s.catalystEligible);
  const actions: CatalystUpgradeAction[] = [];
  const usedSlots = new Set<string>();
  let totalEx = 0.0;
  let totalUnscalable = 0;

  const nonSpiritKeys: readonly NonSpiritStatKey[] = [
    "str",
    "dex",
    "int",
    "fire",
    "cold",
    "lightning",
    "chaos",
  ];
  const elemKeys: readonly ElementalKey[] = ["fire", "cold", "lightning"];
  const catByName = new Map<string, CatalystSpec>(POE2_CATALYSTS.map((c) => [c.name, c]));
  const readNeed = (phase: "hard_floor" | "overcap_buffer", k: NonSpiritStatKey): number => {
    if (phase === "hard_floor") {
      return remHard[k];
    }
    if (k === "fire" || k === "cold" || k === "lightning") {
      return remOver[k];
    }
    return 0;
  };

  for (const phase of ["hard_floor", "overcap_buffer"] as const) {
    while (true) {
      const needKeys: readonly NonSpiritStatKey[] =
        phase === "hard_floor" ? nonSpiritKeys : elemKeys;
      const hasNeed = needKeys.some((k) => readNeed(phase, k) > 0);
      if (!hasNeed) {
        break;
      }
      let best: {
        score: number;
        sl: EquippedSlotAudit;
        spec: CatalystSpec;
        cost: number;
        gains: Record<NonSpiritStatKey, number>;
      } | null = null;

      for (const sl of eligibleSlots) {
        if (usedSlots.has(sl.slotName)) {
          continue;
        }
        for (const catName of Object.keys(CATALYST_MATCHERS)) {
          const spec = catByName.get(catName);
          if (spec === undefined) {
            continue;
          }
          const est = estimateCatalystGains(sl.rawText, catName, 20);
          totalUnscalable += est.skippedUnscalable;
          const covered = needKeys.reduce(
            (acc, k) => acc + Math.min(readNeed(phase, k), est.gains[k]),
            0,
          );
          if (covered <= 0) {
            continue;
          }
          const unitPrice =
            priceBook?.pricesByKey[normalizeLookupKey(catName)] ??
            ownValue(DEFAULT_CATALYST_PRICES_EX, catName) ??
            8.0;
          const cost = Math.max(1.0, unitPrice * 10.0);
          if (totalEx + cost > maxTotalEx) {
            continue;
          }
          const score = cost / covered;
          if (best === null || score < best.score) {
            best = { score, sl, spec, cost, gains: est.gains };
          }
        }
      }
      if (best === null) {
        break;
      }
      usedSlots.add(best.sl.slotName);
      totalEx += best.cost;
      actions.push({
        slotName: best.sl.slotName,
        itemName: best.sl.name,
        catalystName: best.spec.name,
        descriptor: best.spec.descriptor,
        zhCn: best.spec.zhCn,
        qualityPct: 20,
        totalCostEx: roundDecimals(best.cost, 2),
        gains: best.gains,
        purpose: phase,
      });
      for (const k of nonSpiritKeys) {
        remHard[k] = Math.max(0, remHard[k] - best.gains[k]);
      }
      for (const ek of elemKeys) {
        remOver[ek] = Math.max(0, remOver[ek] - best.gains[ek]);
      }
    }
  }

  return {
    stage: 3,
    actions,
    totalCostEx: roundDecimals(totalEx, 2),
    remainingHard: remHard,
    remainingOvercap: remOver,
    skippedUnscalableLines: totalUnscalable,
    warnings: [],
  };
}

export function buildStage5Fallback(
  slots: readonly EquippedSlotAudit[],
  remainingHard: Readonly<Record<string, number>>,
  remainingOvercap: Readonly<Record<string, number>>,
): Stage5PurchaseFallback {
  const unmet: Record<string, number> = {};
  for (const [k, v] of Object.entries(remainingHard)) {
    if (v > 0) {
      unmet[k] = v;
    }
  }
  const overClean: Record<string, number> = {};
  for (const [k, v] of Object.entries(remainingOvercap)) {
    if (v > 0) {
      overClean[k] = v;
    }
  }
  if (Object.keys(unmet).length === 0 && Object.keys(overClean).length === 0) {
    return {
      stage: 5,
      needed: false,
      targetSlot: null,
      currentItem: null,
      requiredStats: {},
      overcapBonusStats: {},
      reason: "All hard floors satisfied zero-buy in Stages 1-4; no gear replacement required.",
    };
  }

  const slotWeight: Readonly<Record<string, number>> = {
    Gloves: 1,
    Boots: 1,
    "Ring 2": 2,
    "Ring 1": 2,
    Belt: 2,
    Helmet: 3,
    Amulet: 4,
    "Body Armour": 5,
  };
  const rares = slots.filter(
    (s) => s.rarity.toUpperCase() === "RARE" && !s.isWeaponSlot && !s.parity.isMirrored,
  );
  rares.sort(
    (a, b) =>
      (slotWeight[a.slotName] ?? 3) - (slotWeight[b.slotName] ?? 3) ||
      a.rawText.split(/\r?\n/).length - b.rawText.split(/\r?\n/).length,
  );
  const weakest = rares[0];
  const slotLabel = weakest?.slotName ?? "Ring 2";
  const hasHard = Object.keys(unmet).length > 0;
  return {
    stage: 5,
    needed: true,
    targetSlot: slotLabel,
    currentItem: weakest?.name ?? null,
    requiredStats: unmet,
    overcapBonusStats: overClean,
    reason: hasHard
      ? `Hard deficits remain after Stages 1-4; replace lowest-utility Rare slot '${slotLabel}' with cap + overcap targets (policy=${RESISTANCE_POLICY}).`
      : `Elemental overcap buffer deficit remains after Stages 1-4; upgrade Rare slot '${slotLabel}' or add resistance runes/catalysts to satisfy cap + overcap target (policy=${RESISTANCE_POLICY}).`,
  };
}
