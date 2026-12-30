// SPDX-License-Identifier: GPL-3.0-only
/**
 * Tier-bracket scoring and out-of-range detection for trilingual item mod matching (#34-B1).
 * Pure isomorphic module (0 node:* imports).
 */

import { stripNumbersToPattern } from "../catalog/slug_compiler.js";
import { CRAFT_VERSION_RULES } from "../rules/version_rules.js";
import type {
  AffixSide,
  CraftBoundaryDisclosure,
  CraftStructuredWarning,
  ItemRarity,
  ModEntry,
  StaleBaseWarning,
} from "../types.js";
import { extractBounds, extractInlineRanges, extractValues } from "./clipboard_parser.js";

export function pickBestModEntry(
  candidates: readonly ModEntry[],
  opts: {
    readonly ilvl: number;
    readonly sideHint: AffixSide | null;
    readonly tierHint: number | null;
    readonly nameHint: string | null;
    readonly isCrafted: boolean;
    readonly isDesecrated: boolean;
    readonly vals: readonly number[];
    readonly catalystScalar: number;
  },
): ModEntry | null {
  const sideMatched =
    opts.sideHint !== null ? candidates.filter((m) => m.affixSide === opts.sideHint) : candidates;
  const filtered = sideMatched.length > 0 ? sideMatched : candidates;
  if (filtered.length === 0) return null;

  let best: ModEntry | null = null;
  let bestScore = -Infinity;
  let bestNegDist = -Infinity;
  let bestNegTier = -Infinity;
  const nameLow = opts.nameHint !== null ? opts.nameHint.toLowerCase() : null;

  for (const m of filtered) {
    let score = 0.0;
    if (opts.isDesecrated && !opts.isCrafted) {
      // Well of Souls unveils from the combined desecrated + normal pools (never essence/crafted);
      // prefer desecrated first, then normal, so a normal unveil is never misclassified as Essence.
      score += m.sourcePool === "desecrated" ? 140.0 : m.sourcePool === "normal" ? 100.0 : 15.0;
    } else if (opts.isDesecrated) {
      score += m.sourcePool === "desecrated" ? 140.0 : 20.0;
    } else if (opts.isCrafted) {
      score += m.isCraftedPool ? 140.0 : 20.0;
    } else {
      score += m.sourcePool === "normal" ? 100.0 : m.isCraftedPool ? 35.0 : 15.0;
    }
    score += m.requiredLevel <= opts.ilvl ? 30.0 : -180.0;
    if (nameLow !== null && m.affixName.length > 0 && m.affixName.toLowerCase() === nameLow) {
      score += 400.0;
    }
    if (opts.tierHint !== null) {
      score +=
        m.displayTier === opts.tierHint ? 300.0 : -100.0 * Math.abs(m.displayTier - opts.tierHint);
    }

    const bounds = extractBounds(m.statText);
    let dist = 0.0;
    if (opts.vals.length > 0 && bounds.length > 0) {
      let allIn = true;
      const n = Math.min(opts.vals.length, bounds.length);
      for (let i = 0; i < n; i += 1) {
        const v = opts.vals[i];
        const b = bounds[i];
        if (v === undefined || b === undefined) continue;
        const [lo, hi] = b;
        const dRaw = lo <= v && v <= hi ? 0.0 : Math.min(Math.abs(v - lo), Math.abs(v - hi));
        let dBest = dRaw;
        if (opts.catalystScalar > 1.0) {
          const vu = v / opts.catalystScalar;
          const dCat = lo <= vu && vu <= hi ? 0.0 : Math.min(Math.abs(vu - lo), Math.abs(vu - hi));
          dBest = Math.min(dRaw, dCat);
        }
        if (dBest > 0.0) {
          allIn = false;
          dist += dBest;
        }
      }
      score += allIn ? 320.0 : -Math.min(500.0, dist * 8.0);
    }

    const negDist = -dist;
    const negTier = -m.displayTier;
    const isBetter =
      best === null ||
      score > bestScore ||
      (score === bestScore &&
        (negDist > bestNegDist || (negDist === bestNegDist && negTier > bestNegTier)));
    if (isBetter) {
      best = m;
      bestScore = score;
      bestNegDist = negDist;
      bestNegTier = negTier;
    }
  }
  return best;
}

export function maxBoundsPerPos(cands: readonly ModEntry[]): number[] {
  const maxPerPos: number[] = [];
  for (const m of cands) {
    const bounds = extractBounds(m.statText);
    for (let i = 0; i < bounds.length; i += 1) {
      const hi = bounds[i]?.[1] ?? 0;
      if (i >= maxPerPos.length) maxPerPos.push(hi);
      else if (hi > (maxPerPos[i] ?? 0)) maxPerPos[i] = hi;
    }
  }
  return maxPerPos;
}

export function hybridValsPlausible(
  cands: readonly ModEntry[],
  vals: readonly number[],
  catScalar: number,
): boolean {
  if (vals.length === 0 || cands.length === 0) return true;
  const maxPerPos = maxBoundsPerPos(cands);
  if (maxPerPos.length === 0) return true;
  const n = Math.min(vals.length, maxPerPos.length);
  for (let i = 0; i < n; i += 1) {
    if ((vals[i] ?? 0) > (maxPerPos[i] ?? 0) * catScalar * 1.25 + 1e-6) return false;
  }
  return true;
}

export function checkOutOfRangeWarning(
  lookupMod: string,
  cands: readonly ModEntry[],
  vals: readonly number[],
  catScalar: number,
  hybridSublinePats: ReadonlySet<string>,
): string | null {
  if (vals.length === 0 || cands.length === 0) return null;
  const maxPerPos = maxBoundsPerPos(cands);
  const n = Math.min(vals.length, maxPerPos.length);
  for (let i = 0; i < n; i += 1) {
    const v = vals[i] ?? 0;
    const maxHi = maxPerPos[i] ?? 0;
    if (v > maxHi * catScalar + 1e-6) {
      const hasHybrid = hybridSublinePats.has(stripNumbersToPattern(lookupMod));
      const hint = hasHybrid
        ? "composite pure+hybrid prefix or sanctified roll"
        : "sanctified/corrupted or stacked roll";
      return `[out-of-range] \`${lookupMod}\` exceeds single-mod max ${maxHi} (${hint}).`;
    }
  }
  return null;
}

function extractValuesWithRangeMidpoints(text: string): number[] {
  const direct = extractValues(text);
  const cleaned = extractInlineRanges(text).cleanText;
  const bounds = extractBounds(cleaned);
  if (bounds.length > direct.length) {
    return bounds.map(([lo, hi]) => (lo + hi) / 2);
  }
  return direct;
}

/** #34-B1 defense-in-depth: extract numeric rolls from translated text, falling back to raw line. */
export function extractRollValues(lookupMod: string, rawMod: string): number[] {
  const fromLookup = extractValuesWithRangeMidpoints(lookupMod);
  return fromLookup.length > 0 ? fromLookup : extractValuesWithRangeMidpoints(rawMod);
}

/**
 * Format an unresolved crafting-pool warning without misleading users into thinking PoB2 drops
 * valid Unique/exclusive affixes that merely fall outside the base's rollable crafting pool.
 */
export function buildUnresolvedModWarning(params: {
  readonly cleanMod: string;
  readonly baseSlug: string;
  readonly rarity: ItemRarity;
  readonly translated: boolean;
  readonly inGlobalModPool: boolean;
}): CraftStructuredWarning {
  const { cleanMod, baseSlug, rarity, translated, inGlobalModPool } = params;
  if (!translated) {
    return {
      code: "UNRECOGNIZED_MOD",
      severity: "warning",
      message: `[unrecognized] 未能翻译中文词缀（保留原文）: ${cleanMod}`,
    };
  }
  if (rarity === "UNIQUE") {
    return {
      code: "NOT_IN_BASE_POOL",
      severity: "info",
      message: `[not-in-base-pool] 暗金/专属词缀，PoB2 正常参与计算，仅不可通过 \`${baseSlug}\` 常规做装词缀池洗出: ${cleanMod}`,
      details: { isUniqueExclusive: true, pob2Calculated: true, baseSlug },
    };
  }
  if (inGlobalModPool) {
    return {
      code: "NOT_IN_BASE_POOL",
      severity: "warning",
      message: `[not-in-base-pool] 词缀不在 \`${baseSlug}\` 当前常规做装词缀池中（若为专属/限定词缀，PoB2 仍正常参与计算，仅不可通过常规做装词缀池洗出）: ${cleanMod}`,
      details: { isUniqueExclusive: false, pob2Calculated: true, baseSlug },
    };
  }
  return {
    code: "UNRECOGNIZED_MOD",
    severity: "warning",
    message: `[unrecognized] 未能从当前做装词缀池精确匹配（保留原文）: ${cleanMod}`,
  };
}

/**
 * PoE2 Omen of Putrefaction replaces all modifiers on a Rare item with up to 6 Desecrated
 * modifiers and corrupts the item. Uncorrupted items or corrupted items mixing non-desecrated
 * modifiers remain subject to the standard 1-Desecrated cap.
 */
export function isOmenOfPutrefactionItem(params: {
  readonly rarity: ItemRarity;
  readonly corrupted: boolean;
  readonly totalExplicitMods: number;
  readonly maxTotalExplicitMods: number;
  readonly desecratedModCount: number;
}): boolean {
  return (
    params.rarity === "RARE" &&
    params.corrupted &&
    params.desecratedModCount > 1 &&
    params.totalExplicitMods > 0 &&
    params.desecratedModCount === params.totalExplicitMods &&
    params.desecratedModCount <= params.maxTotalExplicitMods
  );
}

export function appendItemLegalityChecks(p: {
  readonly rarity: ItemRarity;
  readonly corrupted: boolean;
  readonly baseName: string;
  readonly prefixes: readonly { readonly resolved: boolean }[];
  readonly suffixes: readonly { readonly resolved: boolean }[];
  readonly unknownAffixes?: readonly { readonly resolved: boolean }[];
  readonly maxP: number;
  readonly maxS: number;
  readonly maxCrafted?: number;
  readonly craftedCount: number;
  readonly desecratedCount: number;
  readonly fracCraftLocked: boolean;
  readonly legalityIssues: string[];
  readonly warnings: string[];
  readonly structuredWarnings: CraftStructuredWarning[];
}): void {
  const maxCrafted = p.maxCrafted ?? CRAFT_VERSION_RULES.singleItemModCaps.maxCrafted;
  const totalExplicitMods = p.prefixes.length + p.suffixes.length + (p.unknownAffixes?.length ?? 0);
  if ((p.rarity === "MAGIC" || p.rarity === "RARE") && totalExplicitMods === 0) {
    const msg = `[no-affix-lines] ${p.rarity} item has header lines (\`${p.baseName}\`) but zero prefix/suffix affix lines; paste full Ctrl+C item text including explicit modifiers.`;
    p.warnings.push(msg);
    p.structuredWarnings.push({ code: "NO_AFFIX_LINES", severity: "warning", message: msg });
  }
  if (p.rarity !== "UNIQUE" && p.craftedCount > maxCrafted) {
    const msg = `[0.5.0+ 非法遗产/违例] 检测到 ${p.craftedCount} 条 Crafted 保底词缀（精华/合金/涂灌共享上限，当前装备上限 ${maxCrafted} 条）。`;
    p.legalityIssues.push(msg);
    p.structuredWarnings.push({ code: "CRAFTED_SLOT_OVERFLOW", severity: "error", message: msg });
  }
  // Exempt Abyssal Uniques (Heart of the Well, Grip of Kulemak) and Omen of Putrefaction
  // corrupted Rares (replaces all modifiers with up to 6 Desecrated modifiers and corrupts).
  const isPutrefaction = isOmenOfPutrefactionItem({
    rarity: p.rarity,
    corrupted: p.corrupted,
    totalExplicitMods,
    maxTotalExplicitMods: p.maxP + p.maxS,
    desecratedModCount: p.desecratedCount,
  });
  if (
    p.rarity !== "UNIQUE" &&
    !isPutrefaction &&
    p.desecratedCount > CRAFT_VERSION_RULES.singleItemModCaps.maxDesecrated
  ) {
    const msg = `[PoE2 违例] 检测到 ${p.desecratedCount} 条 Desecrated 渎灵词缀（单件上限 ${CRAFT_VERSION_RULES.singleItemModCaps.maxDesecrated} 条）。`;
    p.legalityIssues.push(msg);
    p.structuredWarnings.push({
      code: "DESECRATED_SLOT_OVERFLOW",
      severity: "error",
      message: msg,
    });
  }
  const resolvedP = p.prefixes.filter((m) => m.resolved).length;
  const resolvedS = p.suffixes.filter((m) => m.resolved).length;
  if (p.rarity !== "UNIQUE" && (resolvedP > p.maxP || resolvedS > p.maxS)) {
    const msg = `词缀数量超槽位上限: 已解析前缀 ${resolvedP}/${p.maxP}，已解析后缀 ${resolvedS}/${p.maxS}。`;
    p.legalityIssues.push(msg);
    p.structuredWarnings.push({ code: "AFFIX_SLOT_OVERFLOW", severity: "error", message: msg });
  }
  if (p.fracCraftLocked) {
    const msg =
      maxCrafted > 1
        ? `注意: 分裂词缀属于 Crafted 槽位，已永久占用 1/${maxCrafted} 个 Crafted 名额（剩余可用 ${Math.max(0, maxCrafted - p.craftedCount)} 个）。`
        : "注意: 分裂词缀属于 Crafted 槽位，按 PoE2 0.5.0+ 规则该装备已永久占满唯一 Crafted 名额，不可再点精华/合金。";
    p.warnings.push(msg);
    p.structuredWarnings.push({
      code: "FRACTURED_CRAFTED_LOCKED",
      severity: "warning",
      message: msg,
    });
  }
}

const ASTRID_RUNE_NAMES: ReadonlySet<string> = new Set([
  "astrid's creativity",
  "astrids creativity",
  "阿斯特丽德的创造",
  "阿斯垂德的創造",
]);

const SERLE_RUNE_NAMES: ReadonlySet<string> = new Set([
  "serle's triumph",
  "serles triumph",
  "瑟尔的凯旋",
  "瑟雷的凱旋",
]);

const EN_ADDITIONAL_CRAFTED_RE = /\bcan\s+have\s+(\d+)\s+additional\s+crafted\s+modifiers?\b/i;
const ZH_ADDITIONAL_CRAFTED_RE =
  /(?:可以有|可额外拥有|可額外擁有|可拥有|可擁有)(\d+)[个個条條]?(?:额外|額外)?(?:工艺|工藝)(?:词缀|詞綴)/;
const EN_ADDITIONAL_SUFFIX_RE = /\+\s*(\d+)\s+suffix\s+modifiers?\s+allowed\b/i;
const ZH_ADDITIONAL_SUFFIX_RE =
  /(?:(?:允许的?|允許)(?:后缀|後綴)\+(\d+)|(?:允许|允許)\+(\d+)[条條个個]?(?:后缀|後綴)|\+(\d+)[条條个個]?(?:后缀|後綴)(?:词缀|詞綴)?(?:上限|允许|允許)?|(?:后缀|後綴)(?:词缀|詞綴)?上限\+(\d+))/;

export interface SpecialRuneSlotBonuses {
  readonly extraCrafted: number;
  readonly extraSuffixes: number;
}

/**
 * Detect PoE2 1.0 socket-bound special runes that legally expand item affix caps:
 * - `Astrid's Creativity`: `Can have 1 additional Crafted Modifier` -> `effectiveMaxCrafted = 2`
 * - `Serle's Triumph`: `+1 Suffix Modifier allowed` -> `effectiveMaxSuffixes = baseMaxS + 1` (4 on Rare)
 * Only inspects `domain === "rune"` mod lines and `Rune:` header entries (never untagged explicit mods).
 */
export function detectSpecialRuneSlotBonuses(
  runeModPairs: ReadonlyArray<readonly [string, string]>,
  existingRunes: readonly string[],
): SpecialRuneSlotBonuses {
  let craftedFromMods = 0;
  let suffixFromMods = 0;

  for (const [rawText, translatedText] of runeModPairs) {
    const zhCompact = rawText.replace(/\s+/g, "");
    const enCraft =
      EN_ADDITIONAL_CRAFTED_RE.exec(translatedText) ?? EN_ADDITIONAL_CRAFTED_RE.exec(rawText);
    const zhCraft = enCraft === null ? ZH_ADDITIONAL_CRAFTED_RE.exec(zhCompact) : null;
    const craftStr = enCraft?.[1] ?? zhCraft?.[1];
    if (craftStr !== undefined) {
      craftedFromMods += Number(craftStr);
    }

    const enSuff =
      EN_ADDITIONAL_SUFFIX_RE.exec(translatedText) ?? EN_ADDITIONAL_SUFFIX_RE.exec(rawText);
    const zhSuff = enSuff === null ? ZH_ADDITIONAL_SUFFIX_RE.exec(zhCompact) : null;
    const suffStr = enSuff?.[1] ?? zhSuff?.[1] ?? zhSuff?.[2] ?? zhSuff?.[3] ?? zhSuff?.[4];
    if (suffStr !== undefined) {
      suffixFromMods += Number(suffStr);
    }
  }

  let hasAstridHeader = false;
  let hasSerleHeader = false;
  for (const r of existingRunes) {
    const norm = r.trim().toLowerCase();
    if (ASTRID_RUNE_NAMES.has(norm)) {
      hasAstridHeader = true;
    }
    if (SERLE_RUNE_NAMES.has(norm)) {
      hasSerleHeader = true;
    }
  }

  return {
    extraCrafted: Math.max(craftedFromMods, hasAstridHeader ? 1 : 0),
    extraSuffixes: Math.max(suffixFromMods, hasSerleHeader ? 1 : 0),
  };
}

export function appendBaseMetaWarnings(
  staleBaseWarning: StaleBaseWarning | null,
  boundaryDisclosure: CraftBoundaryDisclosure | null,
  warnings: string[],
  structuredWarnings: CraftStructuredWarning[],
  includeDetails: boolean,
): void {
  if (staleBaseWarning !== null) {
    warnings.push(staleBaseWarning.message);
    structuredWarnings.push({
      code: "STALE_BASE_PREFIX",
      severity: "warning",
      message: staleBaseWarning.message,
      ...(includeDetails
        ? {
            details: {
              deprecatedPrefix: staleBaseWarning.deprecatedPrefix,
              rawBase: staleBaseWarning.rawBase,
              resolvedBase: staleBaseWarning.resolvedBase,
              patchRemoved: staleBaseWarning.patchRemoved,
            },
          }
        : {}),
    });
  }
  if (boundaryDisclosure !== null) {
    warnings.push(boundaryDisclosure.message);
    structuredWarnings.push({
      code: "UNMODELED_CHARGES_AND_SYNTHESIS",
      severity: "info",
      message: boundaryDisclosure.message,
      ...(includeDetails
        ? {
            details: {
              itemCategory: boundaryDisclosure.itemCategory,
              affixPoolSupported: true,
              chargesModeled: false,
              reforgeSynthesisModeled: false,
              undisclosedWeightsR10: true,
            },
          }
        : {}),
    });
  }
}

export interface ItemRuneSocketState {
  readonly runeSocketCount: number;
  readonly existingRunes: readonly string[];
  readonly socketBoundRunes: readonly string[];
  readonly replaceableRuneSockets: number | null;
}

export function extractItemRuneSockets(
  rawText: string,
  socketBoundRuneNames?: ReadonlySet<string>,
): ItemRuneSocketState {
  let runeSocketCount = 0;
  const existingRunes: string[] = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("implicits:") && /^\d+$/.test(trimmed.slice("implicits:".length).trim())) {
      break;
    }
    if (lower.startsWith("sockets:")) {
      runeSocketCount += trimmed
        .slice("sockets:".length)
        .trim()
        .split(/[\s-]+/)
        .filter((t) => t.trim().toUpperCase() === "S").length;
    } else if (lower.startsWith("rune:")) {
      const rname = trimmed.slice("rune:".length).trim();
      if (rname.length > 0 && rname.toLowerCase() !== "none") existingRunes.push(rname);
    }
  }
  const effectiveSockets = runeSocketCount > 0 ? runeSocketCount : existingRunes.length;
  const boundLower = new Set<string>(
    socketBoundRuneNames ? [...socketBoundRuneNames].map((nm) => nm.trim().toLowerCase()) : [],
  );
  const socketBoundRunes = existingRunes.filter((r) => boundLower.has(r.toLowerCase()));
  return {
    runeSocketCount: effectiveSockets,
    existingRunes,
    socketBoundRunes,
    replaceableRuneSockets:
      effectiveSockets > 0 ? Math.max(0, effectiveSockets - socketBoundRunes.length) : null,
  };
}

export function appendRuneAndCorruptionWarnings(
  runeState: ItemRuneSocketState,
  corrupted: boolean,
  sanctified: boolean,
  warnings: string[],
  structuredWarnings: CraftStructuredWarning[],
): void {
  if (runeState.socketBoundRunes.length > 0) {
    const lockedCount = runeState.socketBoundRunes.length;
    const replaceable = runeState.replaceableRuneSockets ?? 0;
    const msg =
      replaceable === 0
        ? `检测到插槽绑定符文（isSocketBound=true，插槽绑定、不可覆盖）：${runeState.socketBoundRunes.join("、")}；当前 ${runeState.runeSocketCount} 孔已全部锁死（0 个可替换插槽）。`
        : `检测到插槽绑定符文（isSocketBound=true，插槽绑定、不可覆盖）：${runeState.socketBoundRunes.join("、")}（已锁 ${lockedCount}/${runeState.runeSocketCount} 孔，剩余 ${replaceable} 个未锁定插槽可替换普通符文/灵核）。`;
    warnings.push(msg);
    structuredWarnings.push({
      code: "SOCKET_BOUND_RUNE",
      severity: "warning",
      message: msg,
      details: {
        socketBoundRunes: runeState.socketBoundRunes,
        runeSocketCount: runeState.runeSocketCount,
        replaceableRuneSockets: replaceable,
      },
    });
  }
  if (corrupted || sanctified) {
    const msg =
      runeState.socketBoundRunes.length > 0 && (runeState.replaceableRuneSockets ?? 0) === 0
        ? "物品已腐化或神圣化，制作通货已锁定；且全部符文插槽已被绑定型符文（插槽绑定、不可覆盖）锁死。"
        : runeState.socketBoundRunes.length > 0
          ? "物品已腐化或神圣化，制作通货已锁定（未锁定的插槽仍可覆盖普通非绑定符文/灵核；绑定型符文插槽绑定、不可覆盖）。"
          : "物品已腐化或神圣化，制作通货已锁定（普通非绑定符文/灵核仍可覆盖插槽；isSocketBound 绑定型符文插槽绑定、不可覆盖）。";
    warnings.push(msg);
    structuredWarnings.push({ code: "CORRUPTED_OR_SANCTIFIED", severity: "info", message: msg });
  }
}
