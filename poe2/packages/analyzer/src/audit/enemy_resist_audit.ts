// SPDX-License-Identifier: GPL-3.0-only
import {
  type DiagnoseFinding,
  type EnemyElementResistDetail,
  type EnemyEleResistElement,
  type EnemyEleResistsContext,
  EnemyEleResistsContextSchema,
} from "@pob4agents/schema";
import { readFiniteNumber, readRecord, roundTo } from "../worker_adapter.js";
import type { QualityBreakpointsAudit } from "./quality_breakpoints.js";

const ELE_ORDER: readonly EnemyEleResistElement[] = ["Fire", "Cold", "Lightning"] as const;

export function parseEnemyEleResists(raw: unknown): EnemyEleResistsContext | null {
  const parsed = EnemyEleResistsContextSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function formatPct(value: number): string {
  const rounded = roundTo(value, 1);
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

function summarizeElementsBrief(
  ctx: EnemyEleResistsContext,
  elements: readonly EnemyEleResistElement[],
): string {
  const parts: string[] = [];
  const rows = elements.map((el) => ({ el, d: ctx.elements[el] }));
  const first = rows[0];
  const allIdentical =
    rows.length === 3 &&
    first !== undefined &&
    rows.every(
      (r) =>
        r.d.baseResist === first.d.baseResist &&
        r.d.exposureMagnitude === first.d.exposureMagnitude &&
        r.d.curseReduction === first.d.curseReduction &&
        r.d.preInversionResist === first.d.preInversionResist &&
        r.d.effectiveResist === first.d.effectiveResist,
    );

  const formatSingle = (label: string, d: EnemyElementResistDetail): string => {
    const reducers: string[] = [];
    if (d.exposureMagnitude > 0) {
      const rawPart =
        d.rawExposureMagnitude !== undefined && d.rawExposureMagnitude !== d.exposureMagnitude
          ? ` (raw ${formatPct(d.rawExposureMagnitude)} × ${ctx.exposureEffectOnSelf})`
          : "";
      reducers.push(`-${formatPct(d.exposureMagnitude)} Expo${rawPart}`);
    }
    if (d.curseReduction > 0) {
      reducers.push(`-${formatPct(d.curseReduction)} Curse`);
    }
    const redPart = reducers.length > 0 ? ` ${reducers.join(" ")}` : "";
    return `${label}: ${formatPct(d.baseResist)} base${redPart} -> ${formatPct(d.preInversionResist)} pre-invert -> ${formatPct(d.effectiveResist)} eff`;
  };

  if (allIdentical && first !== undefined) {
    return formatSingle("All Ele", first.d);
  }
  for (const row of rows) {
    parts.push(formatSingle(row.el, row.d));
  }
  return parts.join("; ");
}

function formatPenetrationSummary(
  ctx: EnemyEleResistsContext,
  elements: readonly EnemyEleResistElement[],
): string {
  const firstEl = elements[0];
  const allElemsSame =
    elements.length === 3 &&
    firstEl !== undefined &&
    ctx.elements[firstEl].penetration > 0 &&
    elements.every((el) => ctx.elements[el].penetration === ctx.elements[firstEl].penetration);
  if (allElemsSame && firstEl !== undefined) {
    return `${formatPct(ctx.elements[firstEl].penetration)} Elemental Penetration`;
  }
  const parts = elements
    .filter((el) => ctx.elements[el].penetration > 0)
    .map((el) => `${formatPct(ctx.elements[el].penetration)} ${el}`);
  return parts.length > 0
    ? `${parts.join(" / ")} Penetration`
    : `${formatPct(ctx.penetration.elemental)} Pen`;
}

function collectUniqueSources(
  ctx: EnemyEleResistsContext,
  elements: readonly EnemyEleResistElement[],
  kind: "exposure" | "curse",
): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    const list =
      kind === "exposure" ? ctx.elements[el].exposureSources : ctx.elements[el].curseSources;
    for (const src of list) {
      if (src.length > 0 && !seen.has(src)) {
        seen.add(src);
        out.push(src);
      }
    }
  }
  if (out.length > 0) {
    return out;
  }
  const hasMag = elements.some((el) =>
    kind === "exposure"
      ? ctx.elements[el].exposureMagnitude > 0
      : ctx.elements[el].curseReduction > 0,
  );
  if (!hasMag) {
    return [];
  }
  return kind === "exposure" ? ctx.activeExposureSources : ctx.activeCurseSources;
}

function appendExposureAndCurseAntiSynergy(
  ctx: EnemyEleResistsContext,
  findings: DiagnoseFinding[],
): void {
  const affectedElems = ELE_ORDER.filter(
    (el) =>
      ctx.elements[el].ignoresResistance !== true &&
      (ctx.elements[el].exposureMagnitude > 0 || ctx.elements[el].curseReduction > 0),
  );
  if (affectedElems.length === 0) {
    return;
  }
  const hasNegativePreInvert = affectedElems.some((el) => ctx.elements[el].preInversionResist < 0);
  const invertPct = formatPct(ctx.hitsInvertEleResChance * 100);
  const exposureSources = collectUniqueSources(ctx, affectedElems, "exposure");
  const curseSources = collectUniqueSources(ctx, affectedElems, "curse");
  const sourceSegments: string[] = [];
  if (exposureSources.length > 0) {
    sourceSegments.push(`Exposure [${exposureSources.join(", ")}]`);
  }
  if (curseSources.length > 0) {
    sourceSegments.push(`Curse [${curseSources.join(", ")}]`);
  }
  if (sourceSegments.length === 0) {
    sourceSegments.push("Exposure/Curse");
  }
  const elemSummary = summarizeElementsBrief(ctx, affectedElems);
  const tierWarning =
    "目标分档差异显著: Pinnacle (50% 基础抗 + Boss 曝晒×0.5 减半) vs Map Boss (30% 基础抗 + ×0.5 曝晒) vs Mapping (enemyIsBoss=None, 0% 基础抗且无×0.5 曝晒减半 -> 负抗性反转为正抗性导致 DPS 负收益/倒扣伤害)。";

  findings.push({
    category: "rakiata_exposure_anti_synergy",
    severity: hasNegativePreInvert ? "critical" : "warning",
    code: "rakiata_exposure_anti_synergy",
    message: `抗性反转 (${invertPct} HitsInvertEleResChance) 与 ${sourceSegments.join(" + ")} 冲突 — PoB2 结算顺序为「先曝晒/诅咒 → 再抗性反转 → 最后穿透」(Exposure/Curses -> Resistance Inversion -> Penetration)。当前 ${ctx.enemyIsBoss} (ExposureEffectOnSelf=×${ctx.exposureEffectOnSelf}): ${elemSummary}。降低敌人反转前抗性会直接削弱反转收益；${tierWarning}`,
    details: {
      enemyIsBoss: ctx.enemyIsBoss,
      hitsInvertEleResChance: ctx.hitsInvertEleResChance,
      exposureEffectOnSelf: ctx.exposureEffectOnSelf,
      exposureSources,
      curseSources,
      affectedElements: affectedElems,
      hasNegativePreInversionResist: hasNegativePreInvert,
      calculationOrder: "exposure_and_curses -> resistance_inversion -> penetration",
      elements: ctx.elements,
    },
  });
}

function appendWastedPenetrationFinding(
  ctx: EnemyEleResistsContext,
  findings: DiagnoseFinding[],
): void {
  const wastedElems = ELE_ORDER.filter((el) => {
    const d = ctx.elements[el];
    return (
      d.penetration > 0 &&
      d.ignoresResistance !== true &&
      d.preInversionResist >= 0 &&
      -d.preInversionResist <= d.penetrationMin
    );
  });
  if (wastedElems.length === 0) {
    return;
  }
  const invertPct = formatPct(ctx.hitsInvertEleResChance * 100);
  const nonInvertPct = formatPct((1 - ctx.hitsInvertEleResChance) * 100);
  const isPartialInversion = ctx.hitsInvertEleResChance < 1;
  const penText = formatPenetrationSummary(ctx, wastedElems);
  const minPenFloor = Math.min(...wastedElems.map((el) => ctx.elements[el].penetrationMin));

  const mechanismNote = isPartialInversion
    ? `对正抗性目标反转后敌人抗性已降至 minPen=${formatPct(minPenFloor)} 及以下（calcPenResist 仅在 resist > minPen 时生效），在反转命中占比（${invertPct}）上穿透被截断浪费，其余非反转命中占比（${nonInvertPct}）穿透仍生效。`
    : `对正抗性目标反转后敌人抗性已降至 minPen=${formatPct(minPenFloor)} 及以下（calcPenResist 仅在 resist > minPen 时生效），${invertPct} 反转下该穿透无法继续压低负抗性而被截断浪费。`;
  const lead = isPartialInversion
    ? `部分抗性反转 (${invertPct} HitsInvertEleResChance) 导致主技能 ${penText} 在反转命中占比（${invertPct}）上被截断浪费`
    : `抗性反转 (${invertPct} HitsInvertEleResChance) 导致主技能 ${penText} 失效/浪费`;

  findings.push({
    category: "rakiata_wasted_penetration",
    severity: "warning",
    code: "rakiata_wasted_penetration",
    message: `${lead} — 结算顺序为「先曝晒/诅咒 → 再抗性反转 → 最后穿透」：${mechanismNote}`,
    details: {
      enemyIsBoss: ctx.enemyIsBoss,
      hitsInvertEleResChance: ctx.hitsInvertEleResChance,
      elementalPenetration: ctx.elementalPenetration,
      penetration: ctx.penetration,
      wastedElements: wastedElems,
      penetrationMinFloor: minPenFloor,
      elements: ctx.elements,
    },
  });
}

function appendPanelInversionFinding(
  dehydration: Readonly<Record<string, unknown>>,
  ctx: EnemyEleResistsContext | null,
  isPureNonElemental: boolean,
  findings: DiagnoseFinding[],
): void {
  const scenarios = readRecord(dehydration, "scenarios");
  const rawSc = readRecord(scenarios, "Raw");
  const pinSc = readRecord(scenarios, "PinnacleSustained");
  const burstSc = readRecord(scenarios, "Burst");
  const rawDps = readFiniteNumber(rawSc, "dps", 0);
  const pinDps = readFiniteNumber(pinSc, "dps", 0);
  const burstDps = readFiniteNumber(burstSc, "dps", 0);

  const reportedRatio = readFiniteNumber(dehydration, "dpsInflationRatio", 0);
  const effectiveRatio =
    reportedRatio > 0 ? reportedRatio : rawDps > 0 && pinDps > 0 ? roundTo(rawDps / pinDps, 2) : 0;

  if (!(effectiveRatio > 0 && effectiveRatio < 1.0)) {
    return;
  }

  const allIgnoreRes =
    ctx !== null && ELE_ORDER.every((el) => ctx.elements[el].ignoresResistance === true);
  const hasInversion =
    ctx !== null && ctx.hitsInvertEleResChance > 0 && !isPureNonElemental && !allIgnoreRes;
  const ratioStr = effectiveRatio.toFixed(2);
  const dpsDetail =
    rawDps > 0 && pinDps > 0
      ? `Raw (enemyIsBoss=None) ${rawDps.toFixed(0)} < PinnacleSustained (enemyIsBoss=Pinnacle) ${pinDps.toFixed(0)} (dpsInflationRatio=${ratioStr}x)`
      : `dpsInflationRatio=${ratioStr}x (< 1.0)`;

  const message = hasInversion
    ? `原档脱水后高于原面板 / 抗性反转导致目标抗性分档倒挂：${dpsDetail}。抗性反转 (${formatPct(ctx.hitsInvertEleResChance * 100)}) 在 Pinnacle 50% 抗性下反转成高额增伤，而在 Mapping (None 0% 基础抗 + 全额曝晒) 下反而反转成正抗性倒扣 DPS，切勿用 Pinnacle 收益代表刷图或常规地图 Boss。`
    : `原档脱水后高于原面板 / 目标分档倒挂：${dpsDetail}。PinnacleSustained 脱水 DPS 高于 Raw 面板，请核查抗性反转或仅对 Boss/Unique 生效的条件词缀。`;

  findings.push({
    category: "panel_inversion_warning",
    severity: "warning",
    code: "panel_inversion_warning",
    message,
    details: {
      dpsInflationRatio: effectiveRatio,
      ...(rawDps > 0 ? { rawDps } : {}),
      ...(pinDps > 0 ? { pinnacleSustainedDps: pinDps } : {}),
      ...(burstDps > 0 ? { burstDps } : {}),
      hitsInvertEleResChance: ctx?.hitsInvertEleResChance ?? 0,
      causedByResistanceInversion: hasInversion,
    },
  });
}

function appendNegativeQualitySynergyFinding(
  ctx: EnemyEleResistsContext | null,
  qualityBreakpoints: QualityBreakpointsAudit | undefined,
  findings: DiagnoseFinding[],
): void {
  const negList = qualityBreakpoints?.negativeSynergies ?? [];
  if (negList.length === 0) {
    return;
  }
  const hasActiveQuality = negList.some(
    (entry) => (entry.effectiveQuality ?? entry.currentQuality) > 0,
  );
  const invertPct = ctx !== null ? formatPct(ctx.hitsInvertEleResChance * 100) : "100%";
  const gemDesc = negList
    .map((entry) => {
      const effQ = entry.effectiveQuality ?? entry.currentQuality;
      const qStr =
        entry.effectiveQuality !== undefined && entry.effectiveQuality !== entry.currentQuality
          ? `Q${entry.currentQuality} (eff Q${entry.effectiveQuality})`
          : `Q${effQ}`;
      return `\`${entry.gemName}\` (${qStr}, ${entry.statLabel}, 当前曝晒品质贡献 +${entry.currentFloorValue}%)`;
    })
    .join("; ");

  const advice = hasActiveQuality
    ? "已抑制 Q20->Q30 正向品质断点推荐；纯抗性反转 Boss 场景建议压低品质至 0Q，切勿堆叠额外品质（如 +Q 手套/瓦尔品质）。"
    : "已抑制正向品质断点推荐；当前 0Q 恰好避免额外曝晒稀释抗性反转收益，切勿升品质至 Q20/Q30。";

  findings.push({
    category: "rakiata_negative_quality_synergy",
    severity: hasActiveQuality ? "warning" : "advisory",
    code: "rakiata_negative_quality_synergy",
    message: `抗性反转 (${invertPct}) 下曝晒品质为负收益：${gemDesc}。提高品质会增大元素曝晒幅度，降低敌人反转前抗性，从而在抗性反转下降低 Boss DPS；${advice}`,
    details: {
      hitsInvertEleResChance: ctx?.hitsInvertEleResChance ?? 0,
      suppressedEntries: negList,
    },
  });
}

export function appendEnemyResistAndInversionFindings(
  probe: Readonly<Record<string, unknown>>,
  dehydration: Readonly<Record<string, unknown>>,
  findings: DiagnoseFinding[],
  qualityBreakpoints?: QualityBreakpointsAudit,
): EnemyEleResistsContext | null {
  const ctx = parseEnemyEleResists(probe.enemyEleResists);
  const isPureNonElemental =
    ctx !== null && !ctx.hasElementalDamage && ctx.elementalDamageSharePct === 0;

  if (ctx !== null && ctx.hitsInvertEleResChance > 0 && !isPureNonElemental) {
    appendExposureAndCurseAntiSynergy(ctx, findings);
    appendWastedPenetrationFinding(ctx, findings);
  }

  appendPanelInversionFinding(dehydration, ctx, isPureNonElemental, findings);
  appendNegativeQualitySynergyFinding(ctx, qualityBreakpoints, findings);
  return ctx;
}
