// SPDX-License-Identifier: GPL-3.0-only
import type { RuneInstillCatalog } from "../rune/catalog.js";
import type { PriceLookup } from "../rune/pricing.js";
import { roundDecimals } from "../shared/guards.js";
import { solveSpiritPlan } from "./spirit.js";
import {
  buildStage5Fallback,
  solveAttributeRespec,
  solveCatalystUpgrades,
} from "./step_attributes_catalysts.js";
import { solveRuneAllocation } from "./step_runes.js";
import {
  type AttributeNodeInfo,
  allHardFloorsMet,
  auditResistances,
  type EquippedSlotAudit,
  effectiveAttrDeficits,
  type FixGapsReport,
  REBALANCE_STAT_KEYS,
  RESISTANCE_POLICY,
  type RebalanceStatKey,
  resistanceHardDeficits,
  resistanceOvercapNeeds,
  type SpiritOption,
  type StatSnapshot,
  spiritDeficit,
} from "./types.js";

export interface SolveFixGapsInput {
  readonly current: StatSnapshot;
  readonly bareNet: StatSnapshot;
  readonly slots: readonly EquippedSlotAudit[];
  readonly attrNodes: readonly AttributeNodeInfo[];
  readonly catalog: RuneInstillCatalog;
  readonly spiritOptions?: readonly SpiritOption[] | undefined;
  readonly configFlags?: Readonly<Record<string, boolean>> | undefined;
  readonly overcapTarget?: number | undefined;
  readonly chaosTarget?: number | undefined;
  readonly priceBook?: PriceLookup | undefined;
}

export function solveFixGaps(input: SolveFixGapsInput): FixGapsReport {
  const overcapTarget = input.overcapTarget ?? 20;
  const bare = input.bareNet;
  const isChaosImmune = bare.chaosImmune === true || input.current.chaosImmune === true;
  const chaosTarget = isChaosImmune ? 0 : (input.chaosTarget ?? 75);
  const isShaman = bare.ascendancy.toLowerCase() === "shaman";

  const s1 = solveAttributeRespec(bare, input.attrNodes, input.catalog.goldRespecPrices);
  const resHard = resistanceHardDeficits(bare, chaosTarget);
  const resOver = resistanceOvercapNeeds(bare, overcapTarget);

  const s2 = solveRuneAllocation({
    slots: input.slots,
    hardDeficits: {
      str: s1.remainingDeficits.str,
      dex: s1.remainingDeficits.dex,
      int: s1.remainingDeficits.int,
      fire: resHard.fire,
      cold: resHard.cold,
      lightning: resHard.lightning,
      chaos: resHard.chaos,
      spirit: spiritDeficit(bare),
    },
    overcapNeeds: resOver,
    catalog: input.catalog,
    charLevel: bare.level,
    isShaman,
    priceBook: input.priceBook,
  });

  const s3 = solveCatalystUpgrades(
    input.slots,
    {
      str: s2.remainingHard.str,
      dex: s2.remainingHard.dex,
      int: s2.remainingHard.int,
      fire: s2.remainingHard.fire,
      cold: s2.remainingHard.cold,
      lightning: s2.remainingHard.lightning,
      chaos: s2.remainingHard.chaos,
    },
    s2.remainingOvercap,
    input.priceBook,
  );

  const s4 = solveSpiritPlan({
    mode: "rescue",
    targetSpirit: s2.remainingHard.spirit,
    options: input.spiritOptions ?? [],
    configFlags: input.configFlags,
  });

  const delta: Record<RebalanceStatKey, number> = {
    str: 0,
    dex: 0,
    int: 0,
    fire: 0,
    cold: 0,
    lightning: 0,
    chaos: 0,
    spirit: s4.achievedSpirit,
  };
  for (const sw of s1.swaps) {
    delta[sw.fromAttr] -= sw.delta;
    delta[sw.toAttr] += sw.delta;
  }
  for (const asgn of s2.assignments) {
    for (const k of REBALANCE_STAT_KEYS) {
      delta[k] += asgn.gains[k];
    }
  }
  for (const act of s3.actions) {
    delta.str += act.gains.str;
    delta.dex += act.gains.dex;
    delta.int += act.gains.int;
    delta.fire += act.gains.fire;
    delta.cold += act.gains.cold;
    delta.lightning += act.gains.lightning;
    delta.chaos += act.gains.chaos;
  }

  const after: StatSnapshot = {
    ...bare,
    strVal: bare.strVal + delta.str,
    dexVal: bare.dexVal + delta.dex,
    intVal: bare.intVal + delta.int,
    fireTotal: bare.fireTotal + delta.fire,
    coldTotal: bare.coldTotal + delta.cold,
    lightningTotal: bare.lightningTotal + delta.lightning,
    chaosTotal: bare.chaosTotal + delta.chaos,
    spiritTotal: bare.spiritTotal + (delta.spirit - s4.achievedSpirit),
    spiritReserved: Math.max(0, bare.spiritReserved - s4.achievedSpirit),
    spiritUnreserved: bare.spiritUnreserved + delta.spirit,
    ws2StrVal: bare.ws2StrVal !== null ? bare.ws2StrVal + delta.str : null,
    ws2DexVal: bare.ws2DexVal !== null ? bare.ws2DexVal + delta.dex : null,
    ws2IntVal: bare.ws2IntVal !== null ? bare.ws2IntVal + delta.int : null,
  };

  const finalHard: Record<RebalanceStatKey, number> = {
    ...effectiveAttrDeficits(after),
    ...resistanceHardDeficits(after, chaosTarget),
    spirit: spiritDeficit(after),
  };
  const s5 = buildStage5Fallback(
    input.slots,
    finalHard,
    resistanceOvercapNeeds(after, overcapTarget),
  );
  const warnings = [...new Set([...s1.warnings, ...s2.warnings, ...s3.warnings, ...s4.warnings])];

  return {
    ok: true,
    game: "poe2",
    policy: RESISTANCE_POLICY,
    overcapTarget,
    chaosTarget,
    ...(isChaosImmune ? { chaosImmune: true as const } : {}),
    allHardFloorsMet: allHardFloorsMet(after, chaosTarget, overcapTarget),
    totalGoldCost: s1.goldCost,
    totalExCost: roundDecimals(s2.totalCostEx + s3.totalCostEx, 2),
    before: input.current,
    bareNet: bare,
    afterEstimated: after,
    afterVerified: after,
    resistanceAuditAfter: auditResistances(after, overcapTarget, chaosTarget),
    stage1: s1,
    stage2: s2,
    stage3: s3,
    stage4: s4,
    stage5: s5,
    warnings,
  };
}
