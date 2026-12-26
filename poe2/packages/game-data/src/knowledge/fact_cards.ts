// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, foldHan, isAscii } from "@pob4agents/core";
import {
  FACT_CARD_PROVENANCE_RE,
  FactCardSchema,
  type HallucinationWarning,
} from "@pob4agents/schema";
import { checkInput, resolvePoe1ZhAlias } from "../guardrails/rules.js";
import {
  GROUND_STOPWORDS,
  hasAsciiWordBoundaryPhrase,
  isStopwordOnlyPhrase,
  matchAsciiTokenInSet,
  tokenizeGroundText,
} from "./ground_tokens.js";

export {
  evaluateFactCardAssertionValue,
  FACT_CARD_PROBE_ASSERTIONS,
  type FactCardProbeAssertion,
  type FactCardProbeComparator,
  type FactCardProbeKind,
  type FactCardProbeOutcome,
  type FactCardProbeRunner,
  type FactCardSelfCheckStatus,
  type GroundVerificationReport,
  getFactCardProbeAssertions,
  parsePatchMajorMinor,
  type VerifiedFactCardEntry,
} from "./fact_card_probes.js";

const ZH_GROUND_ALIASES: ReadonlyArray<readonly [string, string]> = Object.entries({
  护甲: "armour",
  破甲: "armour break",
  护甲破坏: "armour break",
  元素抗性: "resistance overcap",
  抗性: "resistance overcap",
  超抗: "resistance overcap",
  三抗: "resistance overcap",
  闪避: "evasion",
  偏转: "deflection",
  偏斜: "deflection",
  格挡: "block",
  能量护盾: "energy shield",
  护盾: "energy shield",
  异灵之体: "chaos inoculation",
  异能魔力: "eldritch battery",
  心灵升华: "mind over matter",
  精魂: "spirit",
  辅助宝石: "support gems lineage",
  血脉辅助: "lineage support",
  血脉: "lineage support",
  元宝石: "meta gem energy trigger",
  技能插槽: "sockets jewellers orb",
  工匠石: "jewellers orb sockets",
  武器套装: "weapon set",
  武器组: "weapon set",
  伤害转化: "damage conversion",
  额外伤害: "gain as extra",
  品质: "quality",
  暴击: "critical",
  命中: "accuracy",
  属性: "attributes strength dexterity intelligence",
  点燃: "ignite flammability",
  感电: "shock",
  触电: "electrocute",
  冰冻: "freeze",
  冰缓: "chill",
  流血: "bleeding",
  坏死中毒: "necrotic poison",
  坏死剧毒: "necrotic poison",
  坏死之毒: "necrotic poison",
  中毒: "poison",
  衰败: "decay",
  毒气云: "gas cloud",
  毒云: "gas cloud",
  最大能量球: "maximum power charges",
  最大暴击球: "maximum power charges",
  最大狂怒球: "maximum frenzy charges",
  最大耐力球: "maximum endurance charges",
  能量球: "power charge",
  暴击球: "power charge",
  狂怒球: "frenzy charge",
  耐力球: "endurance charge",
  充能球: "maximum charges",
  开锋之击: "opening blows",
  眩晕: "stun",
  重晕: "heavy stun",
  护符: "charms",
  咒符: "charms",
  引路石: "waystone",
  碑牌: "tablet",
  石板: "tablet",
  精华: "essence crafted",
  合金: "verisium alloys",
  亵渎: "desecrated",
  削切预兆: "whittling",
  削切: "whittling",
  预兆: "omen",
  破裂石: "fracturing orb",
  神圣化: "sanctification",
  符文锻造: "verisium runeforging runeforged",
  符文师匠: "verisium runemastered runeforged",
  符文: "runes",
  魔血: "mageblood",
  灵魂核心: "soul cores",
  涂灌: "liquid emotions",
  液态情感: "liquid emotions",
  终结: "culling strike",
  偷取: "leech",
  移速: "movement speed",
  德鲁伊: "druid talisman",
  升华: "ascendancy classes",
  职业: "classes ascendancy",
  金币: "gold respec",
  冷酷盛宴: "grim feast",
  物品稀有度: "item rarity",
  负稀有度: "negative rarity",
  白装基底: "normal base",
  丝克玛试炼: "trial of the sekhemas",
  丝克玛: "sekhemas",
  荣誉抗性: "honour resistance",
  圣物数量: "relic quantity",
  情绪资源: "darkness rage valour emotion",
  内在怒火: "inner rage darkness",
  泉井之心: "heart of the well darkness rage",
  梅吉诺德: "meginord's girdle darkness rage",
  黑暗: "darkness",
  怒火: "rage",
  盛怒: "rage",
  勇气: "valour",
  英勇: "valour",
  蓝焰护腕: "blueflame bracers",
  蓝焰: "blueflame",
  霜焰: "frostflame",
  元素解放: "elemental discharge",
  苦寒之意: "embitter",
  鲜血印记: "bloodmarked",
  吸血神殿: "vampiric shrine",
  吸血神龛: "vampiric shrine",
  神殿: "shrine",
  神龛: "shrine",
}).sort((a, b) => b[0].length - a[0].length);

export interface FactCard {
  readonly slug: string;
  readonly title: string;
  readonly category: string;
  readonly tags: readonly string[];
  readonly poe1OrStaleTrap: string;
  readonly poe2LiveRule: string;
  readonly formulaExpr: string;
  readonly sourceRef: string;
  readonly patchVerified: string;
  readonly reviewDate?: string;
}

const DEFAULT_FACT_CARDS_PATCH = "1.0.0" as const;
const SEMVER_PATCH_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/i;

interface IndexedFactCard {
  readonly card: FactCard;
  readonly slugLow: string;
  readonly titleLow: string;
  readonly bodyText: string;
  readonly tagsLow: readonly string[];
  readonly fullBlob: string;
  readonly tagSet: ReadonlySet<string>;
  readonly tagTokens: ReadonlySet<string>;
  readonly titleTokens: ReadonlySet<string>;
  readonly bodyTokens: ReadonlySet<string>;
}

export interface RelatedFactCandidate {
  readonly slug: string;
  readonly title: string;
  readonly category: string;
  readonly score: number;
  readonly reason: "scattered_body_match";
}

export interface FactCardIndex {
  readonly patch: string;
  readonly cards: readonly FactCard[];
  readonly entries: readonly IndexedFactCard[];
}

export interface GroundQueryResult {
  readonly game: "poe2";
  readonly patch: string;
  readonly query: string;
  readonly normalizedQuery: string;
  readonly count: number;
  readonly cards: readonly FactCard[];
  readonly relatedCandidates?: readonly RelatedFactCandidate[] | undefined;
  readonly warnings: readonly HallucinationWarning[];
}

function meaningfulTokens(tokens: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of tokens) {
    if (GROUND_STOPWORDS.has(tok)) {
      continue;
    }
    if (isAscii(tok) && tok.length < 2) {
      continue;
    }
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

export function validateFactProvenance(card: FactCard): void {
  const src = card.sourceRef.trim();
  if (src.length === 0 || !FACT_CARD_PROVENANCE_RE.test(src)) {
    throw new AppError(
      "POE2-MISSING-PROVENANCE",
      "SchemaValidationError",
      `FactCard '${card.slug}' lacks a verifiable PoB2 Lua / PoE2DB / Patch Notes sourceRef: '${src}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { slug: card.slug, sourceRef: src } },
    );
  }
  if (card.patchVerified.trim().length === 0) {
    throw new AppError(
      "POE2-MISSING-PROVENANCE",
      "SchemaValidationError",
      `FactCard '${card.slug}' is missing patchVerified.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { slug: card.slug } },
    );
  }
}

/**
 * Pure parser for `mechanics_facts.json` (accepts JSON string or pre-parsed array; zero `node:fs`).
 */
export function parseFactCards(input: string | unknown): FactCard[] {
  let raw: unknown;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AppError(
        "POE2-SCHEMA-TYPE",
        "SchemaValidationError",
        `Invalid mechanics_facts JSON: ${msg}`,
        { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
      );
    }
  } else {
    raw = input;
  }

  if (!Array.isArray(raw)) {
    throw new AppError(
      "POE2-SCHEMA-TYPE",
      "SchemaValidationError",
      "Expected mechanics_facts payload to be a JSON array.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const cards: FactCard[] = [];
  for (const item of raw) {
    const parsed = FactCardSchema.parse(item);
    const card: FactCard = {
      slug: parsed.slug,
      title: parsed.title,
      category: parsed.category,
      tags: parsed.tags,
      poe1OrStaleTrap: parsed.poe1_or_stale_trap,
      poe2LiveRule: parsed.poe2_live_rule,
      formulaExpr: parsed.formula_expr,
      sourceRef: parsed.source_ref,
      patchVerified: parsed.patch_verified,
      ...(parsed.review_date !== undefined ? { reviewDate: parsed.review_date } : {}),
    };
    validateFactProvenance(card);
    cards.push(card);
  }
  return cards;
}

function parsePatchTuple(raw: string): readonly [number, number, number] | null {
  const match = SEMVER_PATCH_RE.exec(raw.trim());
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    match[3] !== undefined ? Number.parseInt(match[3], 10) : 0,
  ] as const;
}

function resolveIndexPatch(cards: readonly FactCard[]): string {
  let bestPatch: string | null = null;
  let bestTuple: readonly [number, number, number] | null = null;
  for (const card of cards) {
    const trimmed = card.patchVerified.trim();
    const tuple = parsePatchTuple(trimmed);
    if (tuple === null) {
      continue;
    }
    if (
      bestTuple === null ||
      tuple[0] > bestTuple[0] ||
      (tuple[0] === bestTuple[0] && tuple[1] > bestTuple[1]) ||
      (tuple[0] === bestTuple[0] && tuple[1] === bestTuple[1] && tuple[2] > bestTuple[2])
    ) {
      bestTuple = tuple;
      bestPatch = trimmed;
    }
  }
  return bestPatch ?? DEFAULT_FACT_CARDS_PATCH;
}

export function buildFactCardIndex(cards: readonly FactCard[]): FactCardIndex {
  const entries: IndexedFactCard[] = cards.map((card) => {
    const slugLow = card.slug.toLowerCase();
    const titleLow = card.title.toLowerCase();
    const tagsLow = card.tags.map((t) => t.toLowerCase()).filter((t) => t.length > 0);
    const tagSet = new Set(tagsLow);
    const tagTokens = new Set(tokenizeGroundText(card.tags.join(" ")));
    const titleTokens = new Set(tokenizeGroundText(`${slugLow} ${titleLow}`));
    const bodyText = `${card.poe2LiveRule} ${card.formulaExpr}`.toLowerCase();
    const bodyTokens = new Set(tokenizeGroundText(bodyText));
    const fullBlob = `${slugLow} ${titleLow} ${tagsLow.join(" ")} ${bodyText}`;
    return {
      card,
      slugLow,
      titleLow,
      bodyText,
      tagsLow,
      fullBlob,
      tagSet,
      tagTokens,
      titleTokens,
      bodyTokens,
    };
  });
  return { patch: resolveIndexPatch(cards), cards: [...cards], entries };
}

function expandZhGroundQuery(query: string): {
  readonly expanded: string;
  readonly zhPhrases: readonly string[];
} {
  let out = foldHan(query.trim());
  const added: string[] = [];
  const alias = resolvePoe1ZhAlias(out);
  if (alias !== null) {
    out = `${out} ${alias.enCanonical}`;
    added.push(alias.enCanonical.toLowerCase());
  }
  // Consume longest-first Chinese spans on a scratch copy so compound terms (e.g. 坏死中毒,
  // 能量护盾, 护甲破坏, 削切预兆) do not also emit shorter generic substrings (中毒, 护盾, 护甲, 预兆).
  let remaining = out;
  for (const [zh, en] of ZH_GROUND_ALIASES) {
    if (remaining.includes(zh)) {
      out = `${out} ${en}`;
      added.push(en.toLowerCase());
      remaining = remaining.split(zh).join(" ");
    }
  }
  return { expanded: out, zhPhrases: added };
}

export interface QueryFactCardsOptions {
  readonly category?: string | null | undefined;
  readonly limit?: number | undefined;
  readonly patch?: string | undefined;
}

function toRelatedFactCandidates(
  weakCandidates: ReadonlyArray<{ readonly score: number; readonly card: FactCard }>,
  limit: number,
): RelatedFactCandidate[] {
  return weakCandidates.slice(0, limit).map((item) => ({
    slug: item.card.slug,
    title: item.card.title,
    category: item.card.category,
    score: item.score,
    reason: "scattered_body_match",
  }));
}

/**
 * Pure guardrail-checked PoE2 mechanics grounding query matching Python Oracle scoring semantics.
 */
export function queryFactCards(
  index: FactCardIndex,
  query: string,
  options: QueryFactCardsOptions = {},
): GroundQueryResult {
  const warnings = checkInput(query, "data_query", { expectedGame: "poe2" });
  const { expanded, zhPhrases } = expandZhGroundQuery(query);
  const rawFoldLow = foldHan(query.trim()).toLowerCase();
  const qLow = expanded.toLowerCase().trim();
  const scoreTokens =
    zhPhrases.length > 0
      ? meaningfulTokens(tokenizeGroundText(zhPhrases.join(" ")))
      : meaningfulTokens(tokenizeGroundText(qLow));
  const catFilter =
    options.category !== undefined &&
    options.category !== null &&
    options.category.trim().length > 0
      ? options.category.toLowerCase().trim()
      : null;
  const limit = Math.max(1, options.limit ?? 5);

  const scored: Array<{ readonly score: number; readonly index: number; readonly card: FactCard }> =
    [];
  const weakCandidates: Array<{
    readonly score: number;
    readonly index: number;
    readonly card: FactCard;
  }> = [];

  const matchesPhrase = (haystackLow: string, phrase: string): boolean => {
    if (phrase.length === 0 || isStopwordOnlyPhrase(phrase)) {
      return false;
    }
    if (isAscii(phrase)) {
      return phrase.length >= 3 && hasAsciiWordBoundaryPhrase(haystackLow, phrase);
    }
    return phrase.length >= 2 && haystackLow.includes(phrase);
  };

  const contiguousPhrases: string[] = [];
  if (rawFoldLow.length > 0 && !isStopwordOnlyPhrase(rawFoldLow)) {
    contiguousPhrases.push(rawFoldLow);
  }
  for (const p of zhPhrases) {
    if (p.length > 0 && !isStopwordOnlyPhrase(p) && !contiguousPhrases.includes(p)) {
      contiguousPhrases.push(p);
    }
  }

  for (let i = 0; i < index.entries.length; i += 1) {
    const entry = index.entries[i];
    if (entry === undefined) {
      continue;
    }
    const {
      card,
      slugLow,
      titleLow,
      bodyText,
      tagsLow,
      fullBlob,
      tagSet,
      tagTokens,
      titleTokens,
      bodyTokens,
    } = entry;
    if (catFilter !== null && card.category.toLowerCase() !== catFilter) {
      continue;
    }

    let score = 0;
    let matchedToks = 0;
    let highSignalToks = 0;
    let hasDirectMatch = false;
    let hasContiguousBodyPhrase = false;

    if (rawFoldLow.length > 0 && rawFoldLow === slugLow) {
      score += 200;
      hasDirectMatch = true;
    }
    if ((rawFoldLow.length > 0 && tagSet.has(rawFoldLow)) || zhPhrases.some((p) => tagSet.has(p))) {
      score += 120;
      hasDirectMatch = true;
    }
    if (contiguousPhrases.some((p) => matchesPhrase(titleLow, p))) {
      score += 90;
      hasDirectMatch = true;
    }
    if (
      !hasDirectMatch &&
      contiguousPhrases.some((p) => tagsLow.some((t) => matchesPhrase(t, p)))
    ) {
      score += 75;
      hasDirectMatch = true;
    }
    if (scoreTokens.length >= 2 && contiguousPhrases.some((p) => matchesPhrase(bodyText, p))) {
      score += 55;
      hasContiguousBodyPhrase = true;
    }

    for (const tok of scoreTokens) {
      const asciiTok = isAscii(tok);
      const tagMatch = asciiTok
        ? matchAsciiTokenInSet(tagSet, tok)
        : tagSet.has(tok)
          ? "exact"
          : null;
      if (tagMatch !== null) {
        score += tagMatch === "exact" ? 45 : 40;
        matchedToks += 1;
        highSignalToks += 1;
        continue;
      }
      const titleOrTagMatch = asciiTok
        ? (matchAsciiTokenInSet(titleTokens, tok) ?? matchAsciiTokenInSet(tagTokens, tok))
        : titleTokens.has(tok) || tagTokens.has(tok)
          ? "exact"
          : null;
      if (titleOrTagMatch !== null) {
        score += titleOrTagMatch === "exact" ? 30 : 25;
        matchedToks += 1;
        highSignalToks += 1;
        continue;
      }
      const bodyMatch = asciiTok
        ? matchAsciiTokenInSet(bodyTokens, tok)
        : bodyTokens.has(tok)
          ? "exact"
          : null;
      if (bodyMatch !== null) {
        score += bodyMatch === "exact" ? 18 : 12;
        matchedToks += 1;
      } else if (!asciiTok && tok.length >= 2 && fullBlob.includes(tok)) {
        score += 25;
        matchedToks += 1;
        if (titleLow.includes(tok) || tagsLow.some((t) => t.includes(tok))) {
          highSignalToks += 1;
        }
      }
    }

    if (!hasDirectMatch) {
      if (scoreTokens.length === 0) {
        continue;
      }
      if (scoreTokens.length === 1) {
        if (highSignalToks === 0 && score < 18) {
          if (score >= 12) {
            weakCandidates.push({ score, index: i, card });
          }
          continue;
        }
      } else if (scoreTokens.length === 2) {
        if (matchedToks < 2) {
          continue;
        }
        // Scattered bag-of-words body-only co-occurrence (no title/tag hit and no contiguous
        // phrase in body, e.g. "Storm Caster" hitting "of the Storms" + "caster") is downgraded
        // to `relatedCandidates` instead of reporting a false-positive `hit: true`.
        if (highSignalToks === 0 && !hasContiguousBodyPhrase) {
          weakCandidates.push({ score, index: i, card });
          continue;
        }
      } else {
        if (matchedToks * 2 <= scoreTokens.length) {
          continue;
        }
        if (highSignalToks === 0 && !hasContiguousBodyPhrase) {
          weakCandidates.push({ score, index: i, card });
          continue;
        }
      }
    }
    scored.push({ score, index: i, card });
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  weakCandidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  const matched = scored.slice(0, limit).map((item) => item.card);
  const relatedCandidates =
    matched.length === 0 ? toRelatedFactCandidates(weakCandidates, limit) : [];

  return {
    game: "poe2",
    patch: options.patch ?? index.patch,
    query,
    normalizedQuery: expanded,
    count: matched.length,
    cards: matched,
    ...(relatedCandidates.length > 0 ? { relatedCandidates } : {}),
    warnings,
  };
}
