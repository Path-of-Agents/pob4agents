// SPDX-License-Identifier: GPL-3.0-only
import {
  FACT_CARD_PROVENANCE_RE,
  FactCardSchema,
  type HallucinationWarning,
} from "@pob4agents/schema";
import { AppError, EXIT_CODES } from "../errors.js";
import { foldHan } from "../i18n/han_fold.js";
import { isAscii } from "../text.js";
import { checkInput, resolvePoe1ZhAlias } from "./rules.js";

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

const TOKEN_SPLIT_RE = /[^a-z0-9\u3400-\u9fff]+/;

const GROUND_STOPWORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "s",
  "t",
  "that",
  "the",
  "to",
  "vs",
  "with",
]);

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
  中毒: "poison",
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
  符文: "runes",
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
}

interface IndexedFactCard {
  readonly card: FactCard;
  readonly fullBlob: string;
  readonly tagSet: ReadonlySet<string>;
  readonly tokenSet: ReadonlySet<string>;
}

export interface FactCardIndex {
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
  readonly warnings: readonly HallucinationWarning[];
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(TOKEN_SPLIT_RE)
    .filter((tok) => tok.length > 0);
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
    };
    validateFactProvenance(card);
    cards.push(card);
  }
  return cards;
}

export function buildFactCardIndex(cards: readonly FactCard[]): FactCardIndex {
  const entries: IndexedFactCard[] = cards.map((card) => {
    const tagSet = new Set(card.tags.map((t) => t.toLowerCase()).filter((t) => t.length > 0));
    const fullBlob =
      `${card.slug} ${card.title} ${card.tags.join(" ")} ${card.poe2LiveRule} ${card.formulaExpr}`.toLowerCase();
    const tokenSet = new Set(tokenize(fullBlob));
    return { card, fullBlob, tagSet, tokenSet };
  });
  return { cards: [...cards], entries };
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
  for (const [zh, en] of ZH_GROUND_ALIASES) {
    if (out.includes(zh)) {
      out = `${out} ${en}`;
      added.push(en.toLowerCase());
    }
  }
  return { expanded: out, zhPhrases: added };
}

export interface QueryFactCardsOptions {
  readonly category?: string | null | undefined;
  readonly limit?: number | undefined;
  readonly patch?: string | undefined;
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
  const rawLow = query.toLowerCase().trim();
  const qLow = expanded.toLowerCase().trim();
  const scoreTokens =
    zhPhrases.length > 0
      ? meaningfulTokens(tokenize(zhPhrases.join(" ")))
      : meaningfulTokens(tokenize(qLow));
  const catFilter =
    options.category !== undefined &&
    options.category !== null &&
    options.category.trim().length > 0
      ? options.category.toLowerCase().trim()
      : null;
  const limit = Math.max(1, options.limit ?? 5);

  const scored: Array<{ readonly score: number; readonly index: number; readonly card: FactCard }> =
    [];

  for (let i = 0; i < index.entries.length; i += 1) {
    const entry = index.entries[i];
    if (entry === undefined) {
      continue;
    }
    const { card, fullBlob, tagSet, tokenSet } = entry;
    if (catFilter !== null && card.category.toLowerCase() !== catFilter) {
      continue;
    }

    let score = 0;
    let matchedToks = 0;
    if (rawLow.length > 0 && rawLow === card.slug.toLowerCase()) {
      score += 200;
    }
    if ((rawLow.length > 0 && tagSet.has(rawLow)) || zhPhrases.some((p) => tagSet.has(p))) {
      score += 120;
    }
    const titleLow = card.title.toLowerCase();
    if (
      (rawLow.length >= 3 && titleLow.includes(rawLow)) ||
      zhPhrases.some((p) => p.length >= 3 && titleLow.includes(p))
    ) {
      score += 80;
    }

    for (const tok of scoreTokens) {
      if (tagSet.has(tok)) {
        score += 45;
        matchedToks += 1;
      } else if (tokenSet.has(tok)) {
        score += 20;
        matchedToks += 1;
      } else if (!isAscii(tok) && tok.length >= 2 && fullBlob.includes(tok)) {
        score += 25;
        matchedToks += 1;
      } else if (isAscii(tok) && tok.length >= 4 && fullBlob.includes(tok)) {
        score += 8;
        matchedToks += 1;
      }
    }

    if (scoreTokens.length === 0) {
      continue;
    }
    if (scoreTokens.length >= 2) {
      if (score < 45 && !(matchedToks >= 2 && score >= 30)) {
        continue;
      }
    } else if (score < 20) {
      continue;
    }
    scored.push({ score, index: i, card });
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  const matched = scored.slice(0, limit).map((item) => item.card);

  return {
    game: "poe2",
    patch: options.patch ?? "0.5.5",
    query,
    normalizedQuery: expanded,
    count: matched.length,
    cards: matched,
    warnings,
  };
}
