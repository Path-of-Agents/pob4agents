// SPDX-License-Identifier: GPL-3.0-only
import { foldHan } from "@pob4agents/core";
import {
  normalizeStatMatchText,
  RETIRED_TRADE2_STAT_IDS,
  TRADE2_STAT_GROUP_TYPES,
  type Trade2StatCatalog,
  type Trade2StatCatalogEntry,
} from "./stat_options.js";

/**
 * Bidirectional CN community <-> Tencent CN official Trade2 <-> EN synonym groups.
 * All Chinese terms are stored in simplified Han (`foldHan`).
 */
const TRADE2_STAT_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ["最大生命", "生命上限", "maximum life"],
  ["最大魔力", "魔力上限", "maximum mana"],
  ["最大能量护盾", "能量护盾上限", "maximum energy shield"],
  ["能量护盾", "护盾", "energy shield"],
  ["攻击速度", "攻速", "攻击速度提高", "attack speed", "increased attack speed"],
  ["施法速度", "施速", "施法速度提高", "cast speed", "increased cast speed"],
  ["移动速度", "移速", "跑速", "移动速度提高", "movement speed", "increased movement speed"],
  ["暴击率", "暴击几率", "暴击机率", "critical hit chance"],
  ["暴击伤害", "暴击伤害加成", "爆伤", "critical damage bonus"],
  ["全抗", "所有元素抗性", "元素抗性", "all elemental resistances"],
  ["混沌抗性", "混抗", "chaos resistance"],
  ["火焰抗性", "火抗", "fire resistance"],
  ["冰霜抗性", "冰抗", "cold resistance"],
  ["闪电抗性", "电抗", "lightning resistance"],
  ["精魂", "最大精魂", "精魂上限", "灵魂", "spirit", "maximum spirit"],
  ["物理伤害", "物伤", "physical damage"],
  ["元素伤害", "元伤", "elemental damage"],
  ["法术伤害", "法伤", "spell damage"],
  ["攻击伤害", "攻伤", "attack damage"],
  ["技能等级", "所有技能等级", "level of all"],
  ["全属性", "所有属性", "all attributes"],
  ["物品稀有度", "稀有度", "rarity of items"],
  ["护甲", "armour"],
  ["闪避", "闪避值", "evasion"],
  ["格挡率", "格挡几率", "block chance"],
  ["怒火", "rage"],
];

interface SynonymExpansionTerm {
  readonly needle: string;
  readonly siblings: readonly string[];
}

const ORDERED_SYNONYM_TERMS: readonly SynonymExpansionTerm[] = (() => {
  const out: SynonymExpansionTerm[] = [];
  for (const group of TRADE2_STAT_SYNONYM_GROUPS) {
    const foldedGroup = group.map((g) => foldHan(g).toLowerCase());
    for (let i = 0; i < foldedGroup.length; i += 1) {
      const needle = foldedGroup[i];
      if (needle === undefined || needle.length === 0) {
        continue;
      }
      const siblings = foldedGroup.filter((_, idx) => idx !== i);
      out.push({ needle, siblings });
    }
  }
  out.sort((a, b) => b.needle.length - a.needle.length);
  return out;
})();

const TRADE2_STAT_GROUP_TYPE_SET: ReadonlySet<string> = new Set(TRADE2_STAT_GROUP_TYPES);

const FOLDABLE_PREFIX_ORDER: ReadonlyMap<string, number> = new Map([
  ["explicit", 0],
  ["implicit", 1],
  ["crafted", 2],
  ["fractured", 3],
  ["desecrated", 4],
  ["enchant", 5],
  ["rune", 6],
  ["sanctified", 7],
]);

export interface SearchTrade2StatCatalogOptions {
  readonly limit?: number | undefined;
  readonly groupType?: string | undefined;
  readonly compoundOnly?: boolean | undefined;
  readonly foldVariants?: boolean | undefined;
}

interface ExpandedStatQueryVariant {
  readonly text: string;
  readonly isDirect: boolean;
}

interface StatFoldKeyInfo {
  readonly foldKey: string;
  readonly prefix: string;
  readonly priority: number;
  readonly foldable: boolean;
}

interface ScoredStatCandidate {
  readonly tier: number;
  readonly len: number;
  readonly entry: Trade2StatCatalogEntry;
}

/**
 * Strip numeric/sign placeholder syntax (`+`, `#`, `%`, leading `to `) for clean exact-stat matching
 * (e.g. `# 生命上限` -> `生命上限`, `+# to maximum life` -> `maximum life`).
 */
function stripStatPlaceholders(normText: string): string {
  let out = "";
  let prevSpace = true;
  for (let i = 0; i < normText.length; i += 1) {
    const ch = normText.charAt(i);
    if (ch === "#" || ch === "+" || ch === "%" || ch === " " || ch === "\t") {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += ch;
      prevSpace = false;
    }
  }
  const trimmed = prevSpace && out.length > 0 ? out.slice(0, -1) : out;
  return trimmed.startsWith("to ") ? trimmed.slice(3) : trimmed;
}

function isPrefixedTrade2StatQuery(rawLower: string): boolean {
  const dotIdx = rawLower.indexOf(".");
  if (dotIdx <= 0) {
    return false;
  }
  return TRADE2_STAT_GROUP_TYPE_SET.has(rawLower.slice(0, dotIdx));
}

function expandTrade2StatQueryVariants(qNorm: string): readonly ExpandedStatQueryVariant[] {
  if (qNorm.length === 0) {
    return [];
  }
  const variants: ExpandedStatQueryVariant[] = [{ text: qNorm, isDirect: true }];
  const seen = new Set<string>([qNorm]);

  const strippedDirect = stripStatPlaceholders(qNorm);
  if (strippedDirect.length > 0 && !seen.has(strippedDirect)) {
    seen.add(strippedDirect);
    variants.push({ text: strippedDirect, isDirect: true });
  }

  for (const term of ORDERED_SYNONYM_TERMS) {
    if (!qNorm.includes(term.needle)) {
      continue;
    }
    for (const sib of term.siblings) {
      const replaced = qNorm.replaceAll(term.needle, sib).replace(/\s+/g, " ").trim();
      if (replaced.length > 0 && !seen.has(replaced)) {
        seen.add(replaced);
        variants.push({ text: replaced, isDirect: false });
      }
    }
    if (term.needle === qNorm || term.needle === strippedDirect) {
      break;
    }
  }
  return variants;
}

function expandTokenAlternatives(tokens: readonly string[]): readonly (readonly string[])[] {
  return tokens.map((tok) => {
    const alts = new Set<string>([tok]);
    for (const term of ORDERED_SYNONYM_TERMS) {
      if (term.needle === tok) {
        for (const sib of term.siblings) {
          alts.add(sib);
        }
        break;
      }
    }
    return [...alts];
  });
}

function getTrade2StatFoldKey(statId: string): StatFoldKeyInfo {
  const dotIdx = statId.indexOf(".");
  if (dotIdx <= 0) {
    return { foldKey: statId, prefix: "", priority: 99, foldable: false };
  }
  const prefix = statId.slice(0, dotIdx).toLowerCase();
  const suffix = statId.slice(dotIdx + 1);
  const priority = FOLDABLE_PREFIX_ORDER.get(prefix);
  if (priority === undefined || !suffix.startsWith("stat_")) {
    return { foldKey: statId, prefix, priority: 99, foldable: false };
  }
  return { foldKey: suffix, prefix, priority, foldable: true };
}

function foldScoredStatCandidates(scored: readonly ScoredStatCandidate[]): ScoredStatCandidate[] {
  const groups = new Map<
    string,
    {
      bestTier: number;
      bestLen: number;
      members: Array<{
        readonly priority: number;
        readonly prefix: string;
        readonly entry: Trade2StatCatalogEntry;
      }>;
    }
  >();

  for (const item of scored) {
    const info = getTrade2StatFoldKey(item.entry.id);
    const key = info.foldable ? info.foldKey : item.entry.id;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, {
        bestTier: item.tier,
        bestLen: item.len,
        members: [{ priority: info.priority, prefix: info.prefix, entry: item.entry }],
      });
    } else {
      if (item.tier < existing.bestTier) {
        existing.bestTier = item.tier;
      }
      if (item.len < existing.bestLen) {
        existing.bestLen = item.len;
      }
      existing.members.push({ priority: info.priority, prefix: info.prefix, entry: item.entry });
    }
  }

  const out: ScoredStatCandidate[] = [];
  for (const grp of groups.values()) {
    grp.members.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.entry.id.localeCompare(b.entry.id);
    });
    const primary = grp.members[0];
    if (primary === undefined) {
      continue;
    }
    if (grp.members.length === 1) {
      out.push({ tier: grp.bestTier, len: grp.bestLen, entry: primary.entry });
      continue;
    }
    const variantTypes: string[] = [];
    const variantIds: string[] = [];
    for (const m of grp.members) {
      const vt = m.prefix || m.entry.groupType;
      if (!variantTypes.includes(vt)) {
        variantTypes.push(vt);
      }
      variantIds.push(m.entry.id);
    }
    out.push({
      tier: grp.bestTier,
      len: grp.bestLen,
      entry: {
        ...primary.entry,
        variantTypes,
        variantIds,
      },
    });
  }
  return out;
}

/**
 * Bilingual (`foldHan` + case-insensitive + CN/EN synonym-aligned) deterministic search over a
 * `Trade2StatCatalog`, with default variant-prefix folding (preferring `explicit`) unless
 * `foldVariants: false`, `groupType` is set, or the query specifies an explicit prefix (`crafted.stat_...`).
 */
export function searchTrade2StatCatalog(
  catalog: Trade2StatCatalog,
  query: string,
  options: SearchTrade2StatCatalogOptions = {},
): readonly Trade2StatCatalogEntry[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 20)));
  const groupFilter = options.groupType?.trim().toLowerCase() || undefined;
  const compoundOnly = options.compoundOnly === true;
  const rawTrimmed = query.trim();
  const qRawLower = rawTrimmed.toLowerCase();
  const qNorm = normalizeStatMatchText(rawTrimmed);
  const tokens = qNorm.length > 0 ? qNorm.split(" ").filter((t) => t.length > 0) : [];
  const queryVariants = expandTrade2StatQueryVariants(qNorm);
  const tokenAltGroups = tokens.length > 1 ? expandTokenAlternatives(tokens) : [];
  const shouldFold =
    options.foldVariants !== false &&
    groupFilter === undefined &&
    !isPrefixedTrade2StatQuery(qRawLower);

  const scored: ScoredStatCandidate[] = [];

  for (const entry of catalog.entries) {
    if (RETIRED_TRADE2_STAT_IDS.has(entry.id) || RETIRED_TRADE2_STAT_IDS.has(entry.baseStatId)) {
      continue;
    }
    if (groupFilter !== undefined && entry.groupType.toLowerCase() !== groupFilter) {
      continue;
    }
    if (compoundOnly && entry.filterMode === "scalar") {
      continue;
    }
    if (qNorm.length === 0) {
      scored.push({
        tier: 0,
        len: Math.min(entry.text.length, entry.intlText.length),
        entry,
      });
      continue;
    }

    const idLow = entry.id.toLowerCase();
    const baseLow = entry.baseStatId.toLowerCase();
    const normText = normalizeStatMatchText(entry.text);
    const normIntl = normalizeStatMatchText(entry.intlText);
    const strippedText = stripStatPlaceholders(normText);
    const strippedIntl = stripStatPlaceholders(normIntl);

    let bestTier = Number.POSITIVE_INFINITY;
    if (idLow === qRawLower) {
      bestTier = 0;
    } else if (baseLow === qRawLower) {
      bestTier = 2;
    } else if (idLow.startsWith(qRawLower)) {
      bestTier = 4;
    } else if (idLow.includes(qRawLower)) {
      bestTier = 6;
    }

    for (const v of queryVariants) {
      const penalty = v.isDirect ? 0 : 0.5;
      let vTier = Number.POSITIVE_INFINITY;
      if (normText === v.text || normIntl === v.text) {
        vTier = 1 + penalty;
      } else if (strippedText === v.text || strippedIntl === v.text) {
        vTier = 1.25 + penalty;
      } else if (
        normText.startsWith(v.text) ||
        normIntl.startsWith(v.text) ||
        strippedText.startsWith(v.text) ||
        strippedIntl.startsWith(v.text)
      ) {
        vTier = 4 + penalty;
      } else if (normText.includes(v.text) || normIntl.includes(v.text)) {
        vTier = 6 + penalty;
      }
      if (vTier < bestTier) {
        bestTier = vTier;
      }
    }

    if (!Number.isFinite(bestTier) && tokenAltGroups.length > 1) {
      const allMatched = tokenAltGroups.every((alts) =>
        alts.some((alt) => normText.includes(alt) || normIntl.includes(alt) || idLow.includes(alt)),
      );
      if (allMatched) {
        bestTier = 8;
      }
    }

    if (Number.isFinite(bestTier)) {
      scored.push({
        tier: bestTier,
        len: Math.min(entry.text.length, entry.intlText.length),
        entry,
      });
    }
  }

  const finalCandidates = shouldFold ? foldScoredStatCandidates(scored) : scored;
  finalCandidates.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.len !== b.len) return a.len - b.len;
    return a.entry.id.localeCompare(b.entry.id);
  });

  return finalCandidates.slice(0, limit).map((s) => s.entry);
}

export type UnambiguousSynonymStatResolution =
  | { readonly kind: "unique"; readonly entry: Trade2StatCatalogEntry }
  | {
      readonly kind: "ambiguous";
      readonly candidates: readonly Trade2StatCatalogEntry[];
      readonly totalMatches: number;
    }
  | { readonly kind: "none" };

function statFamilyKey(entry: Trade2StatCatalogEntry): {
  readonly familyKey: string;
  readonly priority: number;
} {
  if (entry.filterMode === "scalar") {
    const info = getTrade2StatFoldKey(entry.id);
    if (info.foldable) {
      return { familyKey: info.foldKey, priority: info.priority };
    }
  }
  return { familyKey: entry.id, priority: 99 };
}

function buildSynonymTargetKeys(textPart: string): ReadonlySet<string> {
  const lhsNorm = normalizeStatMatchText(textPart);
  const lhsStripped = stripStatPlaceholders(lhsNorm);
  const keys = new Set<string>();
  const addVariants = (seed: string): void => {
    for (const v of expandTrade2StatQueryVariants(seed)) {
      if (v.text.length > 0) {
        keys.add(v.text);
      }
      const stripped = stripStatPlaceholders(v.text);
      if (stripped.length > 0) {
        keys.add(stripped);
      }
    }
  };
  if (lhsNorm.length > 0) {
    addVariants(lhsNorm);
  }
  if (lhsStripped.length > 0 && lhsStripped !== lhsNorm) {
    addVariants(lhsStripped);
  }
  return keys;
}

/**
 * Fail-closed exact/synonym + placeholder-stripped stat resolver:
 * resolves only when every matched entry belongs to a single base `stat_*` family
 * (folding `explicit`/`implicit`/`crafted`/... variants via `FOLDABLE_PREFIX_ORDER`);
 * returns `ambiguous` when >=2 distinct stat families match, or `none` on 0 matches.
 */
export function resolveUnambiguousTrade2StatBySynonym(
  catalog: Trade2StatCatalog,
  textPart: string,
): UnambiguousSynonymStatResolution {
  const targetKeys = buildSynonymTargetKeys(textPart);
  if (targetKeys.size === 0) {
    return { kind: "none" };
  }
  const families = new Map<string, { priority: number; entry: Trade2StatCatalogEntry }>();
  let totalMatches = 0;
  for (const entry of catalog.entries) {
    if (RETIRED_TRADE2_STAT_IDS.has(entry.id) || RETIRED_TRADE2_STAT_IDS.has(entry.baseStatId)) {
      continue;
    }
    const normText = normalizeStatMatchText(entry.text);
    const normIntl = normalizeStatMatchText(entry.intlText);
    const matched =
      targetKeys.has(normText) ||
      targetKeys.has(normIntl) ||
      targetKeys.has(stripStatPlaceholders(normText)) ||
      targetKeys.has(stripStatPlaceholders(normIntl));
    if (!matched) {
      continue;
    }
    totalMatches += 1;
    const fam = statFamilyKey(entry);
    const prev = families.get(fam.familyKey);
    if (
      prev === undefined ||
      fam.priority < prev.priority ||
      (fam.priority === prev.priority && entry.id.localeCompare(prev.entry.id) < 0)
    ) {
      families.set(fam.familyKey, { priority: fam.priority, entry });
    }
  }
  if (families.size === 0) {
    return { kind: "none" };
  }
  const reps = [...families.values()].sort(
    (a, b) => a.priority - b.priority || a.entry.id.localeCompare(b.entry.id),
  );
  if (reps.length === 1 && reps[0] !== undefined) {
    return { kind: "unique", entry: reps[0].entry };
  }
  return {
    kind: "ambiguous",
    candidates: reps.map((r) => r.entry),
    totalMatches,
  };
}
