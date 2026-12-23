// SPDX-License-Identifier: GPL-3.0-only
/**
 * Reforge / Annul sacrifice cost ranking, Sinistral/Dextral side-risk summary,
 * Forgemark candidate selection, and Omen of Whittling target alert for
 * `item inspect --slot <S> --ablate`.
 */
import {
  type InspectedMod,
  inspectItemText,
  type ModPoolEngine,
  parseItemDocument,
} from "@pob4agents/craft";

export type AffixLockStatus = "fractured" | "desecrated" | "crafted" | "open";
export type AffixSacrificeSide = "prefix" | "suffix" | "unknown";

export interface AffixMetadataHint {
  readonly lineText: string;
  readonly affixSide?: AffixSacrificeSide | undefined;
  readonly lockStatus?: AffixLockStatus | undefined;
  readonly requiredLevel?: number | undefined;
}

export interface SacrificeRowInput {
  readonly lineIndex: number;
  readonly section: "implicit" | "explicit";
  readonly affixLine: string;
  readonly marginalDps: number;
  readonly marginalDpsPct: number;
  readonly marginalEhp: number;
  readonly marginalEhpPct: number;
  readonly marginalLife: number;
  readonly marginalSpirit: number;
  readonly marginalMana?: number | undefined;
  readonly marginalManaRegen?: number | undefined;
  readonly isLoadBearing: boolean;
}

export interface SacrificeScoringContext {
  readonly isMomOrManaPrimary?: boolean | undefined;
  readonly baselineMana?: number | undefined;
  readonly baselineManaRegen?: number | undefined;
}

export interface EnrichedAffixSacrificeFields {
  readonly affixSide?: AffixSacrificeSide | undefined;
  readonly lockStatus?: AffixLockStatus | undefined;
  readonly requiredLevel?: number | undefined;
  readonly sacrificeRank?: number | undefined;
}

export interface SideSacrificeRiskSummary {
  readonly side: "prefix" | "suffix";
  readonly totalCount: number;
  readonly removableCount: number;
  readonly loadBearingCount: number;
  readonly fracturedCount: number;
  readonly desecratedCount: number;
  readonly collateralRiskPct: number;
  readonly avgLossScore: number;
  readonly cheapestAffixLine: string | null;
}

export interface ItemSideRiskSummary {
  readonly prefix: SideSacrificeRiskSummary;
  readonly suffix: SideSacrificeRiskSummary;
  readonly unknownSideCount: number;
  readonly recommendedLockOmen: "Sinistral" | "Dextral" | "none";
  readonly forgemarkCandidate: string | null;
  readonly forgemarkAdvice: string;
}

export interface WhittlingTargetEntry {
  readonly affixLine: string;
  readonly affixSide: AffixSacrificeSide;
  readonly lockStatus: AffixLockStatus;
  readonly requiredLevel: number;
  readonly marginalDpsPct: number;
  readonly marginalEhpPct: number;
  readonly marginalLife: number;
  readonly marginalSpirit: number;
  readonly marginalMana?: number | undefined;
  readonly isLoadBearing: boolean;
}

export interface WhittlingTargetAlert {
  readonly minRequiredLevel: number;
  readonly risk: "brick_risk" | "tie_risk" | "safe_junk";
  readonly targets: readonly WhittlingTargetEntry[];
  readonly message: string;
}

export interface ItemSacrificeAnalysis {
  readonly removableExplicitCount: number;
  readonly lockedFracturedCount: number;
  readonly desecratedCount: number;
  readonly sideRisk: ItemSideRiskSummary;
  readonly whittlingTargetAlert: WhittlingTargetAlert | null;
}

const FRACTURED_TAG_RE =
  /(?:\{fractured\}|\(fractured\)|（fractured）|\(分裂\)|（分裂）|\(破裂\)|（破裂）)/i;
const DESECRATED_TAG_RE =
  /(?:\{desecrated\}|\(desecrated\)|（desecrated）|\(渎灵\)|（渎灵）|\(亵渎\)|（亵渎）)/i;
const CRAFTED_TAG_RE = /(?:\{crafted\}|\(crafted\)|（crafted）|\(工艺\)|（工艺）)/i;
const LEADING_TAGS_RE = /^(?:\{[^{}]*\}\s*)+/;

function normalizeAffixLine(raw: string): string {
  return raw
    .replace(LEADING_TAGS_RE, "")
    .replace(FRACTURED_TAG_RE, "")
    .replace(DESECRATED_TAG_RE, "")
    .replace(CRAFTED_TAG_RE, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function detectLockStatusFromLine(line: string): AffixLockStatus {
  if (FRACTURED_TAG_RE.test(line)) return "fractured";
  if (DESECRATED_TAG_RE.test(line)) return "desecrated";
  if (CRAFTED_TAG_RE.test(line)) return "crafted";
  return "open";
}

function lockStatusFromInspected(mod: InspectedMod): AffixLockStatus {
  if (mod.fractured) return "fractured";
  if (mod.isDesecrated) return "desecrated";
  if (mod.isCrafted) return "crafted";
  return "open";
}

function computeSacrificeScore(row: SacrificeRowInput, ctx: SacrificeScoringContext = {}): number {
  const dpsCost = Math.abs(row.marginalDpsPct);
  const ehpCost = Math.abs(row.marginalEhpPct);
  const spiritAbs = Math.abs(row.marginalSpirit);
  const spiritCost = spiritAbs >= 15 ? 10 + spiritAbs * 0.2 : spiritAbs * 0.2;
  const lifeAbs = Math.abs(row.marginalLife);
  const lifeCost = lifeAbs >= 40 ? lifeAbs * 0.05 : 0;
  const manaAbs = Math.abs(row.marginalMana ?? 0);
  const manaWeight = ctx.isMomOrManaPrimary === true ? 0.05 : 0.015;
  const manaCost = manaAbs >= 40 ? manaAbs * manaWeight : 0;
  const manaRegenAbs = Math.abs(row.marginalManaRegen ?? 0);
  const manaRegenCost =
    ctx.isMomOrManaPrimary === true && manaRegenAbs >= 5
      ? ctx.baselineManaRegen !== undefined && ctx.baselineManaRegen > 0
        ? (manaRegenAbs / ctx.baselineManaRegen) * 40
        : manaRegenAbs * 0.15
      : 0;
  return dpsCost + ehpCost + spiritCost + lifeCost + manaCost + manaRegenCost;
}

function buildMetadataLookup(
  rawText: string,
  craftEngine?: ModPoolEngine | undefined,
  explicitHints?: readonly AffixMetadataHint[] | undefined,
): Map<string, AffixMetadataHint> {
  const byNorm = new Map<string, AffixMetadataHint>();

  const doc = parseItemDocument(rawText);
  for (const mod of doc.rawModLines) {
    const side: AffixSacrificeSide =
      mod.sideHint === "prefix" || mod.sideHint === "suffix" ? mod.sideHint : "unknown";
    const key = normalizeAffixLine(mod.cleanText);
    if (key.length > 0 && !byNorm.has(key)) {
      byNorm.set(key, {
        lineText: mod.cleanText,
        affixSide: side,
        lockStatus: detectLockStatusFromLine(mod.rawLine),
      });
    }
  }

  if (craftEngine !== undefined) {
    try {
      const report = inspectItemText(rawText, craftEngine);
      const inspected: readonly InspectedMod[] = [
        ...report.prefixes,
        ...report.suffixes,
        ...report.unknownAffixes,
      ];
      for (const mod of inspected) {
        const side: AffixSacrificeSide =
          mod.affixSide === "prefix" || mod.affixSide === "suffix" ? mod.affixSide : "unknown";
        const key = normalizeAffixLine(mod.rawText);
        if (key.length > 0) {
          byNorm.set(key, {
            lineText: mod.rawText,
            affixSide: side,
            lockStatus: lockStatusFromInspected(mod),
            ...(mod.resolved && mod.requiredLevel > 0 ? { requiredLevel: mod.requiredLevel } : {}),
          });
        }
      }
    } catch {
      // Fall back cleanly to raw clipboard/PoB tag metadata when base is uncatalogued.
    }
  }

  if (explicitHints !== undefined) {
    for (const h of explicitHints) {
      const key = normalizeAffixLine(h.lineText);
      if (key.length > 0) {
        const prev = byNorm.get(key);
        byNorm.set(key, {
          lineText: h.lineText,
          affixSide: h.affixSide ?? prev?.affixSide,
          lockStatus: h.lockStatus ?? prev?.lockStatus,
          requiredLevel: h.requiredLevel ?? prev?.requiredLevel,
        });
      }
    }
  }

  return byNorm;
}

function summarizeSide(
  side: "prefix" | "suffix",
  items: ReadonlyArray<{
    readonly row: SacrificeRowInput;
    readonly lockStatus: AffixLockStatus;
    readonly score: number;
  }>,
): SideSacrificeRiskSummary {
  const removable = items.filter((e) => e.lockStatus !== "fractured");
  const loadBearingRemovable = removable.filter((e) => e.row.isLoadBearing);
  const fracturedCount = items.filter((e) => e.lockStatus === "fractured").length;
  const desecratedCount = items.filter((e) => e.lockStatus === "desecrated").length;
  const collateralRiskPct =
    removable.length > 0
      ? Math.round((loadBearingRemovable.length / removable.length) * 10_000) / 100
      : 0;
  const avgLossScore =
    removable.length > 0
      ? Math.round((removable.reduce((acc, e) => acc + e.score, 0) / removable.length) * 100) / 100
      : 0;
  const sortedCheapest = [...removable].sort((a, b) => a.score - b.score);
  return {
    side,
    totalCount: items.length,
    removableCount: removable.length,
    loadBearingCount: loadBearingRemovable.length,
    fracturedCount,
    desecratedCount,
    collateralRiskPct,
    avgLossScore,
    cheapestAffixLine: sortedCheapest[0]?.row.affixLine ?? null,
  };
}

export function enrichItemAblationSacrifice<T extends SacrificeRowInput>(
  rawText: string,
  rows: readonly T[],
  options: {
    readonly craftEngine?: ModPoolEngine | undefined;
    readonly affixHints?: readonly AffixMetadataHint[] | undefined;
    readonly isMomOrManaPrimary?: boolean | undefined;
    readonly baselineMana?: number | undefined;
    readonly baselineManaRegen?: number | undefined;
  } = {},
): {
  readonly rows: readonly (T & EnrichedAffixSacrificeFields)[];
  readonly analysis: ItemSacrificeAnalysis;
} {
  const metaLookup = buildMetadataLookup(rawText, options.craftEngine, options.affixHints);
  const scoringCtx: SacrificeScoringContext = {
    isMomOrManaPrimary: options.isMomOrManaPrimary,
    baselineMana: options.baselineMana,
    baselineManaRegen: options.baselineManaRegen,
  };

  const annotated: Array<{
    readonly row: T;
    readonly affixSide: AffixSacrificeSide | undefined;
    readonly lockStatus: AffixLockStatus | undefined;
    readonly requiredLevel: number | undefined;
    readonly score: number;
  }> = rows.map((row) => {
    if (row.section === "implicit") {
      return {
        row,
        affixSide: undefined,
        lockStatus: undefined,
        requiredLevel: undefined,
        score: computeSacrificeScore(row, scoringCtx),
      };
    }
    const hint = metaLookup.get(normalizeAffixLine(row.affixLine));
    const lockStatus: AffixLockStatus = hint?.lockStatus ?? detectLockStatusFromLine(row.affixLine);
    const affixSide: AffixSacrificeSide = hint?.affixSide ?? "unknown";
    return {
      row,
      affixSide,
      lockStatus,
      requiredLevel: hint?.requiredLevel,
      score: computeSacrificeScore(row, scoringCtx),
    };
  });

  // Assign sacrificeRank (1 = cheapest to annul/reforge) across removable explicit mods.
  const removableExplicits = annotated
    .filter((a) => a.row.section === "explicit" && a.lockStatus !== "fractured")
    .sort((a, b) => a.score - b.score || a.row.lineIndex - b.row.lineIndex);
  const rankByLineIndex = new Map<number, number>();
  for (let i = 0; i < removableExplicits.length; i += 1) {
    const entry = removableExplicits[i];
    if (entry !== undefined) {
      rankByLineIndex.set(entry.row.lineIndex, i + 1);
    }
  }

  const enrichedRows = annotated.map((a) => {
    if (a.row.section === "implicit") {
      return { ...a.row };
    }
    const sacrificeRank = rankByLineIndex.get(a.row.lineIndex);
    return {
      ...a.row,
      ...(a.affixSide !== undefined ? { affixSide: a.affixSide } : {}),
      ...(a.lockStatus !== undefined ? { lockStatus: a.lockStatus } : {}),
      ...(a.requiredLevel !== undefined ? { requiredLevel: a.requiredLevel } : {}),
      ...(sacrificeRank !== undefined ? { sacrificeRank } : {}),
    };
  });

  const explicits = annotated.filter(
    (
      a,
    ): a is typeof a & {
      readonly affixSide: AffixSacrificeSide;
      readonly lockStatus: AffixLockStatus;
    } => a.row.section === "explicit" && a.affixSide !== undefined && a.lockStatus !== undefined,
  );
  const prefixItems = explicits.filter((e) => e.affixSide === "prefix");
  const suffixItems = explicits.filter((e) => e.affixSide === "suffix");
  const unknownSideCount = explicits.filter((e) => e.affixSide === "unknown").length;

  const prefixSummary = summarizeSide("prefix", prefixItems);
  const suffixSummary = summarizeSide("suffix", suffixItems);

  let recommendedLockOmen: "Sinistral" | "Dextral" | "none" = "none";
  const prefixHasSafeJunk = prefixSummary.removableCount > prefixSummary.loadBearingCount;
  const suffixHasSafeJunk = suffixSummary.removableCount > suffixSummary.loadBearingCount;
  if (prefixHasSafeJunk && !suffixHasSafeJunk) {
    recommendedLockOmen = "Sinistral";
  } else if (suffixHasSafeJunk && !prefixHasSafeJunk) {
    recommendedLockOmen = "Dextral";
  } else if (prefixHasSafeJunk && suffixHasSafeJunk) {
    recommendedLockOmen =
      prefixSummary.collateralRiskPct < suffixSummary.collateralRiskPct
        ? "Sinistral"
        : suffixSummary.collateralRiskPct < prefixSummary.collateralRiskPct
          ? "Dextral"
          : prefixSummary.avgLossScore <= suffixSummary.avgLossScore
            ? "Sinistral"
            : "Dextral";
  }

  const lockedFracturedCount = explicits.filter((e) => e.lockStatus === "fractured").length;
  const desecratedCount = explicits.filter((e) => e.lockStatus === "desecrated").length;

  // Forgemark candidate: highest-value open/crafted non-desecrated affix when item has no fracture.
  const forgemarkPool = explicits
    .filter((e) => e.lockStatus !== "fractured" && e.lockStatus !== "desecrated")
    .sort((a, b) => b.score - a.score);
  const topForgemark = forgemarkPool[0];
  let forgemarkCandidate: string | null = null;
  let forgemarkAdvice: string;
  if (lockedFracturedCount > 0) {
    forgemarkAdvice = "该装备已含分裂词缀，禁止再打铸印（Forgemark），避免毁胚。";
  } else if (topForgemark?.row.isLoadBearing) {
    forgemarkCandidate = topForgemark.row.affixLine;
    forgemarkAdvice = `若需保底锁核心词缀，优先评估保护「${topForgemark.row.affixLine}」（不可对渎灵词缀打分裂/铸印）。`;
  } else {
    forgemarkAdvice = "当前未检出需优先锁定的高承重非渎灵显式词缀。";
  }

  // Omen of Whittling target alert (lowest requiredLevel among removable non-fractured explicits).
  const withReqLvl = explicits.filter(
    (e): e is typeof e & { readonly requiredLevel: number } =>
      e.lockStatus !== "fractured" && e.requiredLevel !== undefined && e.requiredLevel > 0,
  );
  let whittlingTargetAlert: WhittlingTargetAlert | null = null;
  if (withReqLvl.length > 0) {
    let minReq = Number.POSITIVE_INFINITY;
    for (const e of withReqLvl) {
      if (e.requiredLevel < minReq) minReq = e.requiredLevel;
    }
    const minTargets = withReqLvl.filter((e) => e.requiredLevel === minReq);
    const targets: WhittlingTargetEntry[] = minTargets.map((e) => ({
      affixLine: e.row.affixLine,
      affixSide: e.affixSide,
      lockStatus: e.lockStatus,
      requiredLevel: e.requiredLevel,
      marginalDpsPct: e.row.marginalDpsPct,
      marginalEhpPct: e.row.marginalEhpPct,
      marginalLife: e.row.marginalLife,
      marginalSpirit: e.row.marginalSpirit,
      ...(e.row.marginalMana !== undefined ? { marginalMana: e.row.marginalMana } : {}),
      isLoadBearing: e.row.isLoadBearing,
    }));
    const anyLoadBearing = targets.some((t) => t.isLoadBearing);
    const allLoadBearing = targets.every((t) => t.isLoadBearing);
    const risk: WhittlingTargetAlert["risk"] = allLoadBearing
      ? "brick_risk"
      : anyLoadBearing
        ? "tie_risk"
        : "safe_junk";
    const names = targets.map((t) => `「${t.affixLine}」`).join("、");
    const message =
      risk === "brick_risk"
        ? `[削减高危] 削减预兆（Omen of Whittling）将必中最低需求等级 (reqLv ${minReq}) 的承重核心词缀 ${names}，严禁裸点。`
        : risk === "tie_risk"
          ? `[削减并列风险] 最低需求等级 (reqLv ${minReq}) 存在承重词缀与废词并列（${names}），削减预兆有误删核心词缀风险。`
          : `[削减安全] 削减预兆将命中最低需求等级 (reqLv ${minReq}) 的低代价词缀 ${names}。`;
    whittlingTargetAlert = {
      minRequiredLevel: minReq,
      risk,
      targets,
      message,
    };
  }

  return {
    rows: enrichedRows,
    analysis: {
      removableExplicitCount: removableExplicits.length,
      lockedFracturedCount,
      desecratedCount,
      sideRisk: {
        prefix: prefixSummary,
        suffix: suffixSummary,
        unknownSideCount,
        recommendedLockOmen,
        forgemarkCandidate,
        forgemarkAdvice,
      },
      whittlingTargetAlert,
    },
  };
}
