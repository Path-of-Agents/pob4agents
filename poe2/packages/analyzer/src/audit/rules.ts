// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, ownValue, readBooleanOr, readStringOr } from "@pob4agents/core";

import {
  RESISTANCE_POLICY,
  type ResistanceAudit,
  type ResistanceElementAudit,
  type ResistanceElementName,
  type ResistanceIssue,
} from "@pob4agents/schema";
import { readFiniteNumber, readInteger, readRecord, readRecordArray } from "../worker_adapter.js";
import type { ConstantLifeFlaskContext } from "./flask_synergy.js";

export const DEFAULT_OVERCAP_TARGET = 15;
export const IDEAL_OVERCAP_UPPER = 30;

export interface EvaluateResistancesOptions {
  readonly overcapTarget?: number | undefined;
  readonly chaosFloor?: number | undefined;
  readonly chaosImmune?: boolean | undefined;
  readonly esChaosCi?: unknown;
}

function buildElementAudit(
  elem: ResistanceElementName,
  rec: Readonly<Record<string, unknown>>,
  overcapTarget: number,
  chaosFloor: number,
  issues: ResistanceIssue[],
  chaosImmune = false,
): ResistanceElementAudit {
  const finalVal = readFiniteNumber(rec, "final", 0);
  const totalVal = readFiniteNumber(rec, "total", finalVal);
  const capVal = readFiniteNumber(rec, "cap", 75);
  const overcapBuffer = totalVal - capVal;
  const isEle = elem !== "Chaos";

  if (isEle) {
    const capped = finalVal >= capVal;
    if (!capped) {
      issues.push({
        code: "resistance_uncapped",
        severity: "critical",
        element: elem,
        final: finalVal,
        cap: capVal,
        deficit: capVal - finalVal,
        message: `${elem} Resistance is uncapped (${finalVal.toFixed(0)}% / ${capVal.toFixed(0)}% cap; missing ${(capVal - finalVal).toFixed(0)}%).`,
      });
      return {
        final: finalVal,
        total: totalVal,
        cap: capVal,
        overcapBuffer,
        capped: false,
        status: "uncapped",
      };
    }
    if (overcapBuffer < overcapTarget) {
      issues.push({
        code: "resistance_low_overcap_buffer",
        severity: "advisory",
        element: elem,
        final: finalVal,
        total: totalVal,
        cap: capVal,
        overcapBuffer,
        recommendedBuffer: overcapTarget,
        message:
          `${elem} Resistance is capped (${finalVal.toFixed(0)}%) with +${overcapBuffer.toFixed(0)}% overcap buffer ` +
          `(recommend +${overcapTarget}%..+${IDEAL_OVERCAP_UPPER}% buffer for Waystone curses/Exposure).`,
      });
      return {
        final: finalVal,
        total: totalVal,
        cap: capVal,
        overcapBuffer,
        capped: true,
        status: "capped_low_overcap",
      };
    }
    return {
      final: finalVal,
      total: totalVal,
      cap: capVal,
      overcapBuffer,
      capped: true,
      status: "capped_with_buffer",
    };
  }

  if (chaosImmune) {
    return {
      final: 100,
      total: 100,
      cap: 100,
      overcapBuffer: 0,
      capped: true,
      status: "healthy",
    };
  }

  const healthy = finalVal >= chaosFloor;
  if (!healthy) {
    issues.push({
      code: "chaos_resistance_low",
      severity: "warning",
      element: elem,
      final: finalVal,
      floor: chaosFloor,
      message: `Chaos Resistance is ${finalVal.toFixed(0)}% (below target floor ${chaosFloor}%).`,
    });
  }
  return {
    final: finalVal,
    total: totalVal,
    cap: capVal,
    overcapBuffer,
    capped: healthy,
    status: healthy ? "healthy" : "below_floor",
  };
}

/**
 * Audit PoE2 resistances strictly per item-101 iron rule:
 *   1. Hard floor: each Elemental Resist >= its own MaxResist cap (Chaos >= chaosFloor).
 *   2. Overcap buffer: recommend +15%..+30% headroom for Waystone curses / Exposure.
 *   3. NEVER equalize Fire/Cold/Lightning resists or penalize unequal healthy overcaps!
 */
export function evaluateResistancesCapOvercap(
  resists: Readonly<Record<string, unknown>>,
  options: EvaluateResistancesOptions = {},
): ResistanceAudit {
  const overcapTarget = options.overcapTarget ?? DEFAULT_OVERCAP_TARGET;
  const chaosFloor = options.chaosFloor ?? 0;
  const issues: ResistanceIssue[] = [];

  const fire = buildElementAudit(
    "Fire",
    readRecord(resists, "Fire"),
    overcapTarget,
    chaosFloor,
    issues,
  );
  const cold = buildElementAudit(
    "Cold",
    readRecord(resists, "Cold"),
    overcapTarget,
    chaosFloor,
    issues,
  );
  const lightning = buildElementAudit(
    "Lightning",
    readRecord(resists, "Lightning"),
    overcapTarget,
    chaosFloor,
    issues,
  );
  const esCi = isRecord(options.esChaosCi) ? options.esChaosCi : null;
  const chaosImmune =
    options.chaosImmune === true ||
    (esCi !== null &&
      (readBooleanOr(esCi, "chaosImmune", false) || readBooleanOr(esCi, "isCI", false)));
  const chaos = buildElementAudit(
    "Chaos",
    readRecord(resists, "Chaos"),
    overcapTarget,
    chaosFloor,
    issues,
    chaosImmune,
  );

  return {
    policy: RESISTANCE_POLICY,
    overcapTargetPct: overcapTarget,
    elements: {
      Fire: fire,
      Cold: cold,
      Lightning: lightning,
      Chaos: chaos,
    },
    allElementalCapped: fire.capped && cold.capped && lightning.capped,
    issues,
  };
}

export interface WeaponSetSwapFinding {
  readonly category: "weapon_set_swap_gap";
  readonly severity: "critical" | "advisory" | "info";
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface ClassifyWeaponSetSwapOptions {
  readonly isWeGameImport?: boolean | undefined;
}

function recordsEqualShallow(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) {
    return false;
  }
  for (let i = 0; i < ka.length; i += 1) {
    const key = ka[i];
    if (key === undefined || key !== kb[i]) {
      return false;
    }
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
      return false;
    }
  }
  return true;
}

export function classifyWeaponSetSwapFinding(
  wsSwap: Readonly<Record<string, unknown>>,
  options: ClassifyWeaponSetSwapOptions = {},
): WeaponSetSwapFinding | null {
  if (!readBooleanOr(wsSwap, "checked", false)) {
    return null;
  }
  const ws1 = readRecord(wsSwap, "ws1");
  const ws2 = readRecord(wsSwap, "ws2");
  const activeWs = readInteger(wsSwap, "activeWeaponSet", 1);
  const cur = activeWs === 1 ? ws1 : ws2;
  const oth = activeWs === 1 ? ws2 : ws1;

  let ws2Populated: boolean;
  if (typeof wsSwap.ws2Populated === "boolean") {
    ws2Populated = wsSwap.ws2Populated;
  } else if (typeof ws2.populated === "boolean") {
    ws2Populated = ws2.populated;
  } else {
    ws2Populated = readFiniteNumber(ws2, "dps", 0) > 0;
  }

  const othPopulated = activeWs === 2 ? readBooleanOr(wsSwap, "ws1Populated", true) : ws2Populated;
  const curDef = readRecord(cur, "attrDeficits");
  const othDef = readRecord(oth, "attrDeficits");
  const identicalDeficits = recordsEqualShallow(curDef, othDef);

  let introducesAttr = readBooleanOr(wsSwap, "introducesNewAttrDeficit", false);
  if (wsSwap.introducesNewAttrDeficit === undefined && othPopulated) {
    for (const [attr, oVal] of Object.entries(othDef)) {
      const oRec = isRecord(oVal) ? oVal : {};
      const cVal = curDef[attr];
      const cRec = isRecord(cVal) ? cVal : undefined;
      if (
        cRec === undefined ||
        Math.abs(readFiniteNumber(oRec, "deficit", 0)) >
          Math.abs(readFiniteNumber(cRec, "deficit", 0))
      ) {
        introducesAttr = true;
        break;
      }
    }
  }

  const curSp = readFiniteNumber(cur, "spiritUnreserved", 0);
  const othSp = readFiniteNumber(oth, "spiritUnreserved", 0);
  let introducesSpirit = readBooleanOr(wsSwap, "introducesSpiritDeficit", false);
  if (wsSwap.introducesSpiritDeficit === undefined && othPopulated) {
    introducesSpirit = (curSp >= 0 && othSp < 0) || (curSp < 0 && othSp < curSp);
  }
  const disablesAura = readBooleanOr(wsSwap, "disablesAuraOnSwap", false) && othPopulated;
  const hasSwapAttr = readBooleanOr(wsSwap, "hasSwapAttrRedText", false);
  const hasSwapSpirit = readBooleanOr(wsSwap, "hasSwapSpiritDrop", false);

  if (!ws2Populated) {
    if (hasSwapAttr || hasSwapSpirit) {
      return {
        category: "weapon_set_swap_gap",
        severity: "info",
        message:
          "Weapon Set 2 is empty/unconfigured; attribute or Spirit deficits shown are baseline WS1 state, not a weapon-swap regression.",
        details: {
          ws2Empty: true,
          hasSwapSpiritDrop: false,
          hasSwapAttrRedText: hasSwapAttr,
          ws1,
          ws2,
        },
      };
    }
    return null;
  }

  if (introducesAttr || introducesSpirit || disablesAura) {
    const reasons: string[] = [];
    if (introducesAttr) reasons.push("new attribute deficit");
    if (introducesSpirit) reasons.push(`SpiritUnreserved drops to ${othSp.toFixed(0)}`);
    if (disablesAura) reasons.push("disables active aura/reservation");
    const weGameNote =
      options.isWeGameImport === true
        ? " （来源提示：WeGame 导出不包含技能 WS1/WS2 武器组绑定，请先核对技能武器组归属，勿直接误判为切套无法进图。）"
        : "";
    return {
      category: "weapon_set_swap_gap",
      severity: "critical",
      message: `Swapping between Weapon Set 1 and Weapon Set 2 causes ${reasons.join(", ")}.${weGameNote}`,
      details: {
        hasSwapSpiritDrop: introducesSpirit || disablesAura,
        hasSwapAttrRedText: introducesAttr,
        introducesNewAttrDeficit: introducesAttr,
        introducesSpiritDeficit: introducesSpirit,
        disablesAuraOnSwap: disablesAura,
        ...(options.isWeGameImport === true ? { isWeGameImport: true } : {}),
        ws1,
        ws2,
      },
    };
  }

  if (hasSwapSpirit || hasSwapAttr) {
    return {
      category: "weapon_set_swap_gap",
      severity: "advisory",
      message: identicalDeficits
        ? "Both weapon sets share identical baseline deficits (no new gap introduced by swapping)."
        : "Swapping to the alternate weapon set does not introduce a new attribute deficit or Spirit overload.",
      details: {
        identicalDeficits,
        hasSwapSpiritDrop: false,
        hasSwapAttrRedText: hasSwapAttr,
        ws1,
        ws2,
      },
    };
  }
  return null;
}

export interface PaddingEhpSupportSpec {
  readonly id: string;
  readonly name: string;
  readonly matchTerms: readonly string[];
  readonly mechanism: string;
  readonly caveat: string;
}

/**
 * The 7 PoE2 conditional padding-EHP support gems whose PoB2 EHP / recovery uplift assumes
 * unrealistic 100% uptime in single-target Pinnacle boss encounters (#36 L3).
 */
export const PADDING_EHP_SUPPORT_GEMS: readonly PaddingEhpSupportSpec[] = [
  {
    id: "cannibalism",
    name: "Cannibalism",
    matchTerms: ["cannibalism"],
    mechanism: "On-kill Life recovery inflates PoB2 recovery-weighted EHP",
    caveat: "Zero uptime during solo Pinnacle boss phases with no adds to kill.",
  },
  {
    id: "herbalism",
    name: "Herbalism",
    matchTerms: ["herbalism"],
    mechanism: "Conditional Life Flask recovery boost assumes continuous flask charges",
    caveat: "Cannot sustain infinite flask charges on prolonged Pinnacle fights.",
  },
  {
    id: "unbreakable",
    name: "Unbreakable",
    matchTerms: ["unbreakable"],
    mechanism:
      "Stun threshold / defensive scaling active only while mid-animation using supported skill",
    caveat: "Does not protect between casts, while dodging, or during movement.",
  },
  {
    id: "blind",
    name: "Blind",
    matchTerms: ["blind", "blinding"],
    mechanism: "Assumes enemy is permanently Blinded (-20% accuracy) to pad Evasion EHP",
    caveat: "Unreliable on opening hits, non-hit phases, or when trigger cadence lags.",
  },
  {
    id: "meat_shield",
    name: "Meat Shield",
    matchTerms: ["meat shield"],
    mechanism: "Assumes minions absorb hits and taunt consistently",
    caveat: "Pinnacle AoE/ground degens bypass minion body-blocking and kill minions.",
  },
  {
    id: "life_thief",
    name: "Life Thief",
    matchTerms: ["life thief", "life leech"],
    mechanism: "Conditional hit-based Life Leech pads sustained EHP",
    caveat: "Provides zero protection against one-shot slams or immunity/dodge downtime.",
  },
  {
    id: "soul_thief",
    name: "Soul Thief",
    matchTerms: ["soul thief", "energy shield leech"],
    mechanism: "Conditional hit-based ES Leech pads sustained EHP",
    caveat: "Provides zero protection against one-shot slams or immunity/dodge downtime.",
  },
] as const;

export interface PaddingEhpSupportWarning {
  readonly supportId: string;
  readonly gemName: string;
  readonly groupIndex: number;
  readonly groupLabel: string;
  readonly mechanism: string;
  readonly caveat: string;
}

export interface PaddingEhpSupportOptions {
  readonly constantLifeFlask?: ConstantLifeFlaskContext | undefined;
}

export function auditPaddingEhpSupports(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  options: PaddingEhpSupportOptions = {},
): readonly PaddingEhpSupportWarning[] {
  const warnings: PaddingEhpSupportWarning[] = [];
  const seen = new Set<string>();
  const exemptHerbalism = options.constantLifeFlask?.active === true;

  for (let gi = 0; gi < skillGroups.length; gi += 1) {
    const grp = skillGroups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupLabel = readStringOr(grp, "label") || `Group #${gi + 1}`;
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");

    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const gemName =
        readStringOr(gem, "nameSpec") || readStringOr(gem, "name") || readStringOr(gem, "skillId");
      const low = gemName.toLowerCase();
      if (low.length === 0) {
        continue;
      }
      for (const spec of PADDING_EHP_SUPPORT_GEMS) {
        const matched = spec.matchTerms.some(
          (term) => low === term || low.startsWith(`${term} `) || low.includes(`${term} support`),
        );
        if (matched) {
          if (spec.id === "herbalism" && exemptHerbalism) {
            break;
          }
          const key = `${spec.id}:${gi + 1}:${low}`;
          if (!seen.has(key)) {
            seen.add(key);
            warnings.push({
              supportId: spec.id,
              gemName,
              groupIndex: gi + 1,
              groupLabel,
              mechanism: spec.mechanism,
              caveat: spec.caveat,
            });
          }
          break;
        }
      }
    }
  }
  return warnings;
}

export interface DirtyConfigEntry {
  readonly varName: string;
  readonly value: unknown;
  readonly reason: "hidden_varctrl_dirty" | "conditional_inflation" | "non_pinnacle_boss_setting";
  readonly isShown: boolean | null;
  readonly message: string;
}

export interface DirtyConfigAudit {
  readonly dirtyEntries: readonly DirtyConfigEntry[];
  readonly hiddenActiveCount: number;
  readonly inflationToggleCount: number;
}

const CONDITIONAL_INFLATION_VARS: Readonly<Record<string, string>> = {
  conditionKilledRecently: "Assumes recent kill (unavailable on solo Pinnacle bosses).",
  conditionUsingCharm: "Assumes Charm is permanently active (inflates EHP/resists).",
  conditionFullLife: "Assumes player is always at Full Life.",
  conditionLowLife: "Assumes player is always at Low Life.",
  conditionEnemyFullLife: "Assumes enemy is permanently on Full Life.",
  conditionEnemyLowLife: "Assumes enemy is permanently on Low Life.",
  usePowerCharges: "Checks Power Charges without verifying sustained boss generation.",
  useFrenzyCharges: "Checks Frenzy Charges without verifying sustained boss generation.",
  useEnduranceCharges: "Checks Endurance Charges without verifying sustained boss generation.",
  conditionStationary: "Assumes player stands stationary continuously.",
};

/**
 * L3 `varCtrl:IsShown()` dirty config attribution (#36):
 * flags config vars that remain set while hidden (`isShown: false`) as well as conditional
 * inflation toggles and non-Pinnacle boss targets.
 */
export function auditDirtyConfigAttribution(
  configPayload: Readonly<Record<string, unknown>>,
): DirtyConfigAudit {
  const dirtyEntries: DirtyConfigEntry[] = [];
  const seen = new Set<string>();
  const shownMap = new Map<string, boolean>();

  for (const sec of readRecordArray(configPayload, "sections")) {
    for (const item of readRecordArray(sec, "items")) {
      const varName = readStringOr(item, "var").trim();
      if (varName.length === 0) {
        continue;
      }
      const isShown =
        typeof item.isShown === "boolean"
          ? item.isShown
          : typeof item.shown === "boolean"
            ? item.shown
            : null;
      if (isShown !== null) {
        shownMap.set(varName, isShown);
      }
      const val = item.value;
      const isTruthyActive =
        val === true ||
        (typeof val === "number" && val !== 0) ||
        (typeof val === "string" && val.length > 0 && val !== "None");
      if (isShown === false && isTruthyActive && !seen.has(`hidden:${varName}`)) {
        seen.add(`hidden:${varName}`);
        dirtyEntries.push({
          varName,
          value: val,
          reason: "hidden_varctrl_dirty",
          isShown: false,
          message: `Config var \`${varName}\` is set (${JSON.stringify(val)}) while its UI control is hidden (\`varCtrl:IsShown() == false\`); stale config state may pollute calculations.`,
        });
      }
    }
  }

  const inputsMap = new Map<string, unknown>();
  for (const sec of readRecordArray(configPayload, "sections")) {
    for (const item of readRecordArray(sec, "items")) {
      const varName = readStringOr(item, "var").trim();
      if (
        varName.length > 0 &&
        Object.hasOwn(item, "value") &&
        item.value !== undefined &&
        item.visible !== false &&
        item.isShown !== false &&
        item.shown !== false
      ) {
        inputsMap.set(varName, item.value);
      }
    }
  }
  for (const [k, v] of Object.entries(readRecord(configPayload, "vars"))) {
    inputsMap.set(k, v);
  }
  for (const [k, v] of Object.entries(readRecord(configPayload, "inputs"))) {
    inputsMap.set(k, v);
  }

  for (const [varName, val] of inputsMap) {
    const isShown = shownMap.get(varName) ?? null;
    if (varName === "enemyIsBoss" && (val === "None" || val === "" || val === false)) {
      if (!seen.has(`boss:${varName}`)) {
        seen.add(`boss:${varName}`);
        dirtyEntries.push({
          varName,
          value: val,
          reason: "non_pinnacle_boss_setting",
          isShown,
          message: `Config \`enemyIsBoss\` is set to ${JSON.stringify(val)} instead of \`Pinnacle\`, overstating DPS vs endgame bosses.`,
        });
      }
      continue;
    }

    const inflationDesc = ownValue(CONDITIONAL_INFLATION_VARS, varName);
    if (inflationDesc !== undefined && val === true && !seen.has(`infl:${varName}`)) {
      seen.add(`infl:${varName}`);
      dirtyEntries.push({
        varName,
        value: val,
        reason: "conditional_inflation",
        isShown,
        message: `Config toggle \`${varName}=true\`: ${inflationDesc}`,
      });
    }
  }

  return {
    dirtyEntries,
    hiddenActiveCount: dirtyEntries.filter((e) => e.reason === "hidden_varctrl_dirty").length,
    inflationToggleCount: dirtyEntries.filter((e) => e.reason === "conditional_inflation").length,
  };
}
