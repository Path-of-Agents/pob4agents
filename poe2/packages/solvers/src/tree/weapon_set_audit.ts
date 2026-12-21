// SPDX-License-Identifier: GPL-3.0-only
import {
  auditResistances,
  effectiveAttrDeficits,
  RESISTANCE_POLICY,
  spiritDeficit,
} from "../rebalance/types.js";
import { roundDecimals } from "../shared/guards.js";
import type {
  WeaponSwapAuditOptions,
  WeaponSwapGapFinding,
  WeaponSwapSurvivalAudit,
} from "./types.js";

export function auditWeaponSwapSurvival(opts: WeaponSwapAuditOptions): WeaponSwapSurvivalAudit {
  const overcapTarget = opts.overcapTargetPct ?? 15;
  const chaosFloor = opts.chaosFloorPct ?? 0;
  const maxEhpDropPct = opts.maxAcceptableEhpDropPct ?? 20;

  const findings: WeaponSwapGapFinding[] = [];
  const resWs1 = auditResistances(opts.ws1, overcapTarget, chaosFloor);
  const resWs2 = auditResistances(opts.ws2, overcapTarget, chaosFloor);

  for (let i = 0; i < resWs2.elements.length; i += 1) {
    const e2 = resWs2.elements[i];
    const e1 = resWs1.elements[i];
    if (e2 === undefined || e1 === undefined) {
      continue;
    }
    if (e2.element === "chaos") {
      if (!e2.capped) {
        findings.push({
          severity: "critical",
          code: "SWAP_CHAOS_RES_DROP",
          message: `Weapon Set 2 Chaos resistance drops to ${e2.total}% (below floor ${chaosFloor}%, WS1=${e1.total}%).`,
        });
      }
      continue;
    }
    if (!e2.capped) {
      findings.push({
        severity: "critical",
        code: "SWAP_RESISTANCE_CAP_DROP",
        message: `Weapon Set 2 ${e2.element} resistance drops below cap (${e2.total}%/${e2.maxCap}%, WS1=${e1.total}%/${e1.maxCap}%).`,
      });
    } else if (e1.overcapMet && !e2.overcapMet) {
      findings.push({
        severity: "warning",
        code: "SWAP_RESISTANCE_OVERCAP_DROP",
        message: `Weapon Set 2 ${e2.element} overcap drops to +${e2.overcap}% (target +${overcapTarget}%, WS1=+${e1.overcap}%).`,
      });
    }
  }

  const ws2Attrs = effectiveAttrDeficits({
    ...opts.ws2,
    ws2StrVal: null,
    ws2DexVal: null,
    ws2IntVal: null,
  });
  for (const key of ["str", "dex", "int"] as const) {
    if (ws2Attrs[key] > 0) {
      findings.push({
        severity: "critical",
        code: "SWAP_ATTRIBUTE_SHORTFALL",
        message: `Weapon Set 2 has ${key.toUpperCase()} deficit of ${ws2Attrs[key]} (gear/gems will disable on swap).`,
      });
    }
  }

  const spDefWs2 = spiritDeficit(opts.ws2);
  if (spDefWs2 > 0) {
    findings.push({
      severity: "critical",
      code: "SWAP_SPIRIT_OVER_RESERVED",
      message: `Weapon Set 2 over-reserves Spirit by ${spDefWs2} (persistent buffs will deactivate on swap).`,
    });
  }

  const ehpDropPct =
    opts.ws1.totalEhp > 0
      ? roundDecimals(((opts.ws1.totalEhp - opts.ws2.totalEhp) / opts.ws1.totalEhp) * 100.0, 2)
      : 0.0;
  if (ehpDropPct > maxEhpDropPct) {
    findings.push({
      severity: "warning",
      code: "SWAP_EHP_DROP",
      message: `Weapon Set 2 TotalEHP drops by ${ehpDropPct}% (${opts.ws1.totalEhp.toFixed(0)} -> ${opts.ws2.totalEhp.toFixed(0)}, threshold ${maxEhpDropPct}%).`,
    });
  }

  const hasCritical = findings.some((f) => f.severity === "critical");
  return {
    ok: true,
    policy: RESISTANCE_POLICY,
    swapSafe: !hasCritical,
    overcapTargetPct: overcapTarget,
    chaosFloorPct: chaosFloor,
    ehpDropPct,
    findings,
    ws1Summary: {
      spiritUnreserved: opts.ws1.spiritUnreserved,
      totalEhp: opts.ws1.totalEhp,
    },
    ws2Summary: {
      spiritUnreserved: opts.ws2.spiritUnreserved,
      totalEhp: opts.ws2.totalEhp,
    },
  };
}
