// SPDX-License-Identifier: GPL-3.0-only

import { RESISTANCE_POLICY, type ResistancePolicy } from "@pob4agents/schema";
import type { SocketParityResult } from "../rune/socket_rules.js";

export { RESISTANCE_POLICY, type ResistancePolicy };

export const REBALANCE_STAT_KEYS = [
  "str",
  "dex",
  "int",
  "fire",
  "cold",
  "lightning",
  "chaos",
  "spirit",
] as const;

export type RebalanceStatKey = (typeof REBALANCE_STAT_KEYS)[number];
export type AttributeKey = "str" | "dex" | "int";
export type ElementalKey = "fire" | "cold" | "lightning";
export type ResistanceKey = ElementalKey | "chaos";

export interface StatSnapshot {
  readonly level: number;
  readonly ascendancy: string;
  readonly strVal: number;
  readonly reqStr: number;
  readonly dexVal: number;
  readonly reqDex: number;
  readonly intVal: number;
  readonly reqInt: number;
  readonly fireTotal: number;
  readonly fireMax: number;
  readonly coldTotal: number;
  readonly coldMax: number;
  readonly lightningTotal: number;
  readonly lightningMax: number;
  readonly chaosTotal: number;
  readonly chaosMax: number;
  readonly chaosImmune?: boolean | undefined;
  readonly spiritTotal: number;
  readonly spiritReserved: number;
  readonly spiritUnreserved: number;
  readonly combinedDps: number;
  readonly totalEhp: number;
  readonly mana?: number | undefined;
  readonly manaUnreserved?: number | undefined;
  readonly manaRegenRecovery?: number | undefined;
  readonly manaRecoup?: number | undefined;
  readonly sharedMindOverMatter?: number | undefined;
  readonly giantsBlood: boolean;
  readonly ws2ReqStr: number;
  readonly ws2ReqDex: number;
  readonly ws2ReqInt: number;
  readonly ws2StrVal: number | null;
  readonly ws2DexVal: number | null;
  readonly ws2IntVal: number | null;
}

export interface ResistanceElementAudit {
  readonly element: ResistanceKey;
  readonly total: number;
  readonly maxCap: number;
  readonly overcap: number;
  readonly hardDeficit: number;
  readonly overcapGap: number;
  readonly capped: boolean;
  readonly overcapMet: boolean;
}

export interface ResistanceAuditReport {
  readonly policy: ResistancePolicy;
  readonly overcapTargetPct: number;
  readonly chaosFloorPct: number;
  readonly elements: readonly ResistanceElementAudit[];
  readonly allElementalCapped: boolean;
  readonly allElementalOvercapMet: boolean;
  readonly issues: readonly string[];
}

export interface EquippedSlotAudit {
  readonly slotName: string;
  readonly itemId: number;
  readonly name: string;
  readonly baseName: string;
  readonly rarity: string;
  readonly itemType: string;
  readonly rawText: string;
  readonly parity: SocketParityResult;
  readonly editableSocketCount: number;
  readonly preservedBoundRunes: readonly string[];
  readonly catalystEligible: boolean;
  readonly isWeaponSlot: boolean;
}

export interface AttributeNodeInfo {
  readonly nodeId: number;
  readonly currentAttr: AttributeKey;
  readonly allocMode: 0 | 1 | 2 | 3;
  readonly inRadiusJewel: boolean;
}

export interface AttributeSwapAction {
  readonly nodeId: number;
  readonly fromAttr: AttributeKey;
  readonly toAttr: AttributeKey;
  readonly delta: number;
}

export interface Stage1AttributePlan {
  readonly stage: 1;
  readonly swaps: readonly AttributeSwapAction[];
  readonly goldCost: number;
  readonly remainingDeficits: Readonly<Record<AttributeKey, number>>;
  readonly skippedWsOnlyCount: number;
  readonly skippedRadiusSensitiveCount: number;
  readonly warnings: readonly string[];
}

export interface SocketAssignment {
  readonly slotName: string;
  readonly socketIndex: number;
  readonly runeName: string;
  readonly zhCn: string;
  readonly priceEx: number;
  readonly effectMultiplier: number;
  readonly gains: Readonly<Record<RebalanceStatKey, number>>;
  readonly purpose: "hard_floor" | "overcap_buffer";
}

export interface Stage2RunePlan {
  readonly stage: 2;
  readonly assignments: readonly SocketAssignment[];
  readonly totalCostEx: number;
  readonly remainingHard: Readonly<Record<RebalanceStatKey, number>>;
  readonly remainingOvercap: Readonly<Record<ElementalKey, number>>;
  readonly warnings: readonly string[];
}

export interface CatalystUpgradeAction {
  readonly slotName: string;
  readonly itemName: string;
  readonly catalystName: string;
  readonly descriptor: string;
  readonly zhCn: string;
  readonly qualityPct: number;
  readonly totalCostEx: number;
  readonly gains: Readonly<Record<Exclude<RebalanceStatKey, "spirit">, number>>;
  readonly purpose: "hard_floor" | "overcap_buffer";
}

export interface Stage3CatalystPlan {
  readonly stage: 3;
  readonly actions: readonly CatalystUpgradeAction[];
  readonly totalCostEx: number;
  readonly remainingHard: Readonly<Record<Exclude<RebalanceStatKey, "spirit">, number>>;
  readonly remainingOvercap: Readonly<Record<ElementalKey, number>>;
  readonly skippedUnscalableLines: number;
  readonly warnings: readonly string[];
}

export interface SpiritOption {
  readonly optionId: string;
  readonly choiceGroup: string;
  readonly kind:
    | "support_downgrade"
    | "support_disable"
    | "minion_count"
    | "aura_toggle"
    | "pack_item";
  readonly label: string;
  readonly spiritDelta: number;
  readonly deltaDps: number;
  readonly deltaEhp: number;
  readonly lossScore: number;
  readonly valueScore: number;
}

export interface MissingSpiritQuest {
  readonly configVar: string;
  readonly quest: string;
  readonly spiritGain: number;
}

export interface SpiritKnapsackPlan {
  readonly stage: 4;
  readonly mode: "deficit" | "rescue" | "pack";
  readonly targetSpirit: number;
  readonly achievedSpirit: number;
  readonly remainingDeficit: number;
  readonly selected: readonly SpiritOption[];
  readonly allEvaluated: readonly SpiritOption[];
  readonly missingCampaignSpirit: readonly MissingSpiritQuest[];
  readonly optionalLogbookSpirit?: readonly MissingSpiritQuest[] | undefined;
  readonly azcapaHint: string | null;
  readonly warnings: readonly string[];
}

export interface Stage5PurchaseFallback {
  readonly stage: 5;
  readonly needed: boolean;
  readonly targetSlot: string | null;
  readonly currentItem: string | null;
  readonly requiredStats: Readonly<Record<string, number>>;
  readonly overcapBonusStats: Readonly<Record<string, number>>;
  readonly reason: string;
}

export interface FixGapsReport {
  readonly ok: true;
  readonly game: "poe2";
  readonly policy: ResistancePolicy;
  readonly overcapTarget: number;
  readonly chaosTarget: number;
  readonly chaosImmune?: boolean | undefined;
  readonly allHardFloorsMet: boolean;
  readonly totalGoldCost: number;
  readonly totalExCost: number;
  readonly before: StatSnapshot;
  readonly bareNet: StatSnapshot;
  readonly afterEstimated: StatSnapshot;
  readonly afterVerified: StatSnapshot;
  readonly resistanceAuditAfter: ResistanceAuditReport;
  readonly stage1: Stage1AttributePlan;
  readonly stage2: Stage2RunePlan;
  readonly stage3: Stage3CatalystPlan;
  readonly stage4: SpiritKnapsackPlan;
  readonly stage5: Stage5PurchaseFallback;
  readonly warnings: readonly string[];
}

export function effectiveAttrDeficits(snap: StatSnapshot): Record<AttributeKey, number> {
  let dStr = Math.max(0, Math.round(snap.reqStr - snap.strVal));
  let dDex = Math.max(0, Math.round(snap.reqDex - snap.dexVal));
  let dInt = Math.max(0, Math.round(snap.reqInt - snap.intVal));
  if (snap.ws2StrVal !== null) {
    dStr = Math.max(dStr, Math.round(snap.ws2ReqStr - snap.ws2StrVal));
  }
  if (snap.ws2DexVal !== null) {
    dDex = Math.max(dDex, Math.round(snap.ws2ReqDex - snap.ws2DexVal));
  }
  if (snap.ws2IntVal !== null) {
    dInt = Math.max(dInt, Math.round(snap.ws2ReqInt - snap.ws2IntVal));
  }
  return { str: dStr, dex: dDex, int: dInt };
}

export function effectiveAttrSurpluses(snap: StatSnapshot): Record<AttributeKey, number> {
  let sStr = Math.round(snap.strVal - snap.reqStr);
  let sDex = Math.round(snap.dexVal - snap.reqDex);
  let sInt = Math.round(snap.intVal - snap.reqInt);
  if (snap.ws2StrVal !== null) {
    sStr = Math.min(sStr, Math.round(snap.ws2StrVal - snap.ws2ReqStr));
  }
  if (snap.ws2DexVal !== null) {
    sDex = Math.min(sDex, Math.round(snap.ws2DexVal - snap.ws2ReqDex));
  }
  if (snap.ws2IntVal !== null) {
    sInt = Math.min(sInt, Math.round(snap.ws2IntVal - snap.ws2ReqInt));
  }
  return { str: Math.max(0, sStr), dex: Math.max(0, sDex), int: Math.max(0, sInt) };
}

export function resistanceHardDeficits(
  snap: StatSnapshot,
  chaosTarget = 0,
): Record<ResistanceKey, number> {
  return {
    fire: Math.max(0, Math.round(snap.fireMax - snap.fireTotal)),
    cold: Math.max(0, Math.round(snap.coldMax - snap.coldTotal)),
    lightning: Math.max(0, Math.round(snap.lightningMax - snap.lightningTotal)),
    chaos: snap.chaosImmune === true ? 0 : Math.max(0, Math.round(chaosTarget - snap.chaosTotal)),
  };
}

export function resistanceOvercapNeeds(
  snap: StatSnapshot,
  overcapTarget = 20,
): Record<ElementalKey, number> {
  if (overcapTarget <= 0) {
    return { fire: 0, cold: 0, lightning: 0 };
  }
  return {
    fire: Math.max(0, Math.round(snap.fireMax + overcapTarget - snap.fireTotal)),
    cold: Math.max(0, Math.round(snap.coldMax + overcapTarget - snap.coldTotal)),
    lightning: Math.max(0, Math.round(snap.lightningMax + overcapTarget - snap.lightningTotal)),
  };
}

export function spiritDeficit(snap: StatSnapshot): number {
  const unres = Math.min(snap.spiritUnreserved, snap.spiritTotal - snap.spiritReserved);
  return Math.max(0, Math.round(-unres));
}

export function allHardFloorsMet(snap: StatSnapshot, chaosTarget = 0, overcapTarget = 0): boolean {
  const attr = effectiveAttrDeficits(snap);
  const res = resistanceHardDeficits(snap, chaosTarget);
  const over = resistanceOvercapNeeds(snap, overcapTarget);
  return (
    attr.str <= 0 &&
    attr.dex <= 0 &&
    attr.int <= 0 &&
    res.fire <= 0 &&
    res.cold <= 0 &&
    res.lightning <= 0 &&
    res.chaos <= 0 &&
    over.fire <= 0 &&
    over.cold <= 0 &&
    over.lightning <= 0 &&
    spiritDeficit(snap) <= 0
  );
}

export function auditResistances(
  snap: StatSnapshot,
  overcapTargetPct = 15,
  chaosFloorPct = 0,
): ResistanceAuditReport {
  const rows: ResistanceElementAudit[] = [
    {
      element: "fire",
      total: snap.fireTotal,
      maxCap: snap.fireMax,
      overcap: snap.fireTotal - snap.fireMax,
      hardDeficit: Math.max(0, Math.round(snap.fireMax - snap.fireTotal)),
      overcapGap: Math.max(0, Math.round(snap.fireMax + overcapTargetPct - snap.fireTotal)),
      capped: snap.fireTotal >= snap.fireMax,
      overcapMet: snap.fireTotal >= snap.fireMax + overcapTargetPct,
    },
    {
      element: "cold",
      total: snap.coldTotal,
      maxCap: snap.coldMax,
      overcap: snap.coldTotal - snap.coldMax,
      hardDeficit: Math.max(0, Math.round(snap.coldMax - snap.coldTotal)),
      overcapGap: Math.max(0, Math.round(snap.coldMax + overcapTargetPct - snap.coldTotal)),
      capped: snap.coldTotal >= snap.coldMax,
      overcapMet: snap.coldTotal >= snap.coldMax + overcapTargetPct,
    },
    {
      element: "lightning",
      total: snap.lightningTotal,
      maxCap: snap.lightningMax,
      overcap: snap.lightningTotal - snap.lightningMax,
      hardDeficit: Math.max(0, Math.round(snap.lightningMax - snap.lightningTotal)),
      overcapGap: Math.max(
        0,
        Math.round(snap.lightningMax + overcapTargetPct - snap.lightningTotal),
      ),
      capped: snap.lightningTotal >= snap.lightningMax,
      overcapMet: snap.lightningTotal >= snap.lightningMax + overcapTargetPct,
    },
    snap.chaosImmune === true
      ? {
          element: "chaos",
          total: 100,
          maxCap: 100,
          overcap: 0,
          hardDeficit: 0,
          overcapGap: 0,
          capped: true,
          overcapMet: true,
        }
      : {
          element: "chaos",
          total: snap.chaosTotal,
          maxCap: snap.chaosMax,
          overcap: snap.chaosTotal - snap.chaosMax,
          hardDeficit: Math.max(0, Math.round(chaosFloorPct - snap.chaosTotal)),
          overcapGap: 0,
          capped: snap.chaosTotal >= chaosFloorPct,
          overcapMet: snap.chaosTotal >= chaosFloorPct,
        },
  ];

  const eleRows = rows.filter((r) => r.element !== "chaos");
  const issues: string[] = [];
  for (const r of eleRows) {
    if (!r.capped) {
      issues.push(
        `${r.element} resistance ${r.total}% is below cap ${r.maxCap}% (deficit ${r.hardDeficit}%).`,
      );
    } else if (!r.overcapMet) {
      issues.push(
        `${r.element} resistance overcap ${r.overcap}% is below +${overcapTargetPct}% buffer (need +${r.overcapGap}%).`,
      );
    }
  }
  const chaosRow = rows[3];
  if (chaosRow !== undefined && !chaosRow.capped) {
    issues.push(
      `chaos resistance ${chaosRow.total}% is below floor ${chaosFloorPct}% (deficit ${chaosRow.hardDeficit}%).`,
    );
  }

  return {
    policy: RESISTANCE_POLICY,
    overcapTargetPct,
    chaosFloorPct,
    elements: rows,
    allElementalCapped: eleRows.every((r) => r.capped),
    allElementalOvercapMet: eleRows.every((r) => r.overcapMet),
    issues,
  };
}
