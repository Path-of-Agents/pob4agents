// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp, POB_COLOR_CODE_RE, stripRichLinks, trimOuterChars } from "../text.js";
export const GUARDRAIL_SCOPES = [
  "slot",
  "category",
  "item_raw",
  "gem_name",
  "notable_or_oil",
  "config_var",
  "stat_query",
  "calc_query",
  "data_query",
  "command",
] as const;

export type GuardrailScope = (typeof GUARDRAIL_SCOPES)[number];

export { POB_COLOR_CODE_RE };

const COMBINING_MARK_RE = /\p{Mn}/gu;
const GEM_LEVEL_SUFFIX_RE = /:\d+(?::\d+)?$/;
const STAT_THRESHOLD_SUFFIX_RE = /(?:>=|<=|=|>|<)\s*[-+]?\d+(?:\.\d+)?$/;
const ZH_COMPACT_STRIP_RE = /[\s·・.．:：()（）]/g;

const FOLD_MAP: Readonly<Record<string, string>> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u02bc": "'",
  "\u0060": "'",
  "\u2010": "-",
  "\u2011": "-",
  "\u2013": "-",
  "\u2014": "-",
  "\u2212": "-",
  "\u3000": " ",
  "\u00a0": " ",
};

const ITEM_HEADER_META_PREFIXES: readonly string[] = [
  "item class:",
  "rarity:",
  "unique id:",
  "item level:",
  "quality:",
  "sockets:",
  "levelreq:",
  "variant:",
  "selected variant:",
  "prefix:",
  "suffix:",
  "crafted:",
  "catalyst:",
  "catalystquality:",
  "implicits:",
  "armour:",
  "evasion:",
  "energy shield:",
  "ward:",
  "spirit:",
  "charm slots:",
  "reload time:",
  "physical damage:",
  "elemental damage:",
  "chaos damage:",
  "critical strike chance:",
  "critical hit chance:",
  "attacks per second:",
  "weapon range:",
  "radius:",
  "limited to:",
  "league:",
  "source:",
  "corrupted",
  "sanctified",
  "twice corrupted",
  "unidentified",
  "mirrored",
  "split",
  "fractured item",
] as const;

const INFLUENCE_LINES: ReadonlySet<string> = new Set([
  "shaper item",
  "elder item",
  "crusader item",
  "redeemer item",
  "hunter item",
  "warlord item",
  "synthesised item",
]);

export type ImmutableItemFlag = "twice corrupted" | "corrupted" | "sanctified" | "mirrored";

const IMMUTABLE_ITEM_FLAG_MAP: ReadonlyMap<string, ImmutableItemFlag> = new Map([
  ["twice corrupted", "twice corrupted"],
  ["双重腐化", "twice corrupted"],
  ["双重污染", "twice corrupted"],
  ["雙重汙染", "twice corrupted"],
  ["雙重腐化", "twice corrupted"],
  ["corrupted", "corrupted"],
  ["已腐化", "corrupted"],
  ["已污染", "corrupted"],
  ["已汙染", "corrupted"],
  ["sanctified", "sanctified"],
  ["已神圣化", "sanctified"],
  ["已聖化", "sanctified"],
  ["mirrored", "mirrored"],
  ["已复制", "mirrored"],
  ["已複製", "mirrored"],
]);

/**
 * Classify a standalone item status footer line (`Twice Corrupted`, `Corrupted`, `Sanctified`,
 * `Mirrored`, and CN/TW equivalents) into its canonical English immutable reason.
 */
export function classifyImmutableItemFlagLine(line: string): ImmutableItemFlag | null {
  const norm = line.trim().toLowerCase().replace(/\s+/g, " ");
  return IMMUTABLE_ITEM_FLAG_MAP.get(norm) ?? null;
}

/**
 * Scan raw PoB2/clipboard item text for standalone immutable status footers, preferring
 * `twice corrupted` when present alongside other flags.
 */
export function detectImmutableItemFlag(rawText: string): ImmutableItemFlag | null {
  let detected: ImmutableItemFlag | null = null;
  for (const ln of rawText.split(/\r?\n/)) {
    const flag = classifyImmutableItemFlagLine(ln);
    if (flag === "twice corrupted") {
      return flag;
    }
    if (flag !== null && detected === null) {
      detected = flag;
    }
  }
  return detected;
}

const WORD_EN_CACHE = new Map<string, RegExp>();

export function stripPobColorCodes(text: string | null | undefined): string {
  if (text === undefined || text === null || text.length === 0) {
    return "";
  }
  return text.replace(POB_COLOR_CODE_RE, "").replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
}

export function normalizeGuardrailText(text: string | null | undefined): string {
  if (text === undefined || text === null || text.length === 0) {
    return "";
  }
  const noColor = text.replace(POB_COLOR_CODE_RE, "");
  const unlinked = stripRichLinks(noColor);
  const stripped = unlinked.normalize("NFKD").replace(COMBINING_MARK_RE, "");
  let folded = "";
  for (const ch of stripped) {
    folded += FOLD_MAP[ch] ?? ch;
  }
  return folded.toLowerCase().replace(/\s+/g, " ").trim();
}

export function normalizeZhCompact(text: string | null | undefined): string {
  if (text === undefined || text === null || text.length === 0) {
    return "";
  }
  return normalizeGuardrailText(text).replace(ZH_COMPACT_STRIP_RE, "");
}

export function stripScopeSuffix(text: string, scope: GuardrailScope): string {
  let cleaned = trimOuterChars(text.trim(), "\"'").trim();
  if (scope === "gem_name") {
    cleaned = cleaned.replace(GEM_LEVEL_SUFFIX_RE, "").trim();
  } else if (scope === "stat_query") {
    cleaned = cleaned.replace(STAT_THRESHOLD_SUFFIX_RE, "").trim();
  }
  return cleaned;
}

export function matchWordEn(normText: string, phrase: string, excludeRe?: RegExp): string | null {
  const key = phrase.toLowerCase();
  if (!normText.includes(key)) {
    return null;
  }
  let pat = WORD_EN_CACHE.get(key);
  if (pat === undefined) {
    pat = new RegExp(`(?<![a-z0-9_'-])${escapeRegExp(key)}(?![a-z0-9_'-])`, "g");
    WORD_EN_CACHE.set(key, pat);
  }
  pat.lastIndex = 0;
  let match = pat.exec(normText);
  while (match !== null) {
    if (excludeRe !== undefined) {
      const start = Math.max(0, match.index - 24);
      const end = Math.min(normText.length, match.index + match[0].length + 24);
      const win = normText.slice(start, end);
      if (excludeRe.test(win)) {
        match = pat.exec(normText);
        continue;
      }
    }
    return match[0];
  }
  return null;
}

export function matchPhraseZh(
  rawText: string,
  zhPhrase: string,
  excludeCompounds: readonly string[] = [],
): string | null {
  const compact = normalizeZhCompact(rawText);
  if (compact.length === 0) {
    return null;
  }
  const target = normalizeZhCompact(zhPhrase);
  if (target.length === 0 || !compact.includes(target)) {
    return null;
  }
  let start = 0;
  while (true) {
    const idx = compact.indexOf(target, start);
    if (idx === -1) {
      return null;
    }
    const win = compact.slice(
      Math.max(0, idx - 5),
      Math.min(compact.length, idx + target.length + 5),
    );
    const excluded = excludeCompounds.some((comp) => win.includes(normalizeZhCompact(comp)));
    if (!excluded) {
      return zhPhrase;
    }
    start = idx + 1;
  }
}

export interface ScannableItemParts {
  readonly rarity: string;
  readonly discardedRareTitle: string | null;
  readonly uniqueTitle: string | null;
  readonly baseLine: string | null;
  readonly bodyLines: readonly string[];
  readonly scannableText: string;
}

export function extractScannableItemParts(rawText: string | null | undefined): ScannableItemParts {
  if (rawText === undefined || rawText === null || rawText.length === 0) {
    return {
      rarity: "",
      discardedRareTitle: null,
      uniqueTitle: null,
      baseLine: null,
      bodyLines: [],
      scannableText: "",
    };
  }

  let rarity = "";
  const headerNames: string[] = [];
  let bodyLines: string[] = [];
  let inHeader = true;
  let inFlavour = false;

  const lines = rawText.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  for (const rawLine of lines) {
    const stripped = rawLine.replace(POB_COLOR_CODE_RE, "").trim();
    const low = stripped.toLowerCase();
    if (stripped.length === 0) {
      continue;
    }
    if (stripped.startsWith("--------")) {
      inHeader = false;
      inFlavour = false;
      continue;
    }
    if (low.startsWith("unique id:")) {
      continue;
    }
    if (low.startsWith("flavour text:")) {
      inFlavour = true;
      continue;
    }
    if (inFlavour) {
      continue;
    }
    if (inHeader) {
      if (low.startsWith("rarity:")) {
        rarity = stripped
          .slice(stripped.indexOf(":") + 1)
          .trim()
          .toUpperCase();
        continue;
      }
      if (low.startsWith("implicits:")) {
        inHeader = false;
        bodyLines.push(stripped);
        continue;
      }
      if (INFLUENCE_LINES.has(low) || low.startsWith("sockets:") || low.startsWith("{")) {
        bodyLines.push(stripped);
        continue;
      }
      if (ITEM_HEADER_META_PREFIXES.some((prefix) => low.startsWith(prefix))) {
        continue;
      }
      headerNames.push(stripped);
    } else {
      bodyLines.push(stripped);
    }
  }

  let discarded: string | null = null;
  let uniqueTitle: string | null = null;
  let baseLine: string | null = null;

  if (rarity === "RARE" || rarity === "MAGIC") {
    if (headerNames.length >= 2) {
      discarded = headerNames[0] ?? null;
      baseLine = headerNames[1] ?? null;
      bodyLines = [...headerNames.slice(2), ...bodyLines];
    } else if (headerNames.length === 1) {
      baseLine = headerNames[0] ?? null;
    }
  } else if (rarity === "UNIQUE" || rarity === "RELIC") {
    if (headerNames.length >= 2) {
      uniqueTitle = headerNames[0] ?? null;
      baseLine = headerNames[1] ?? null;
      bodyLines = [...headerNames.slice(2), ...bodyLines];
    } else if (headerNames.length === 1) {
      uniqueTitle = headerNames[0] ?? null;
    }
  } else if (headerNames.length > 0) {
    baseLine = headerNames[0] ?? null;
    bodyLines = [...headerNames.slice(1), ...bodyLines];
  }

  const parts: string[] = [];
  if (uniqueTitle !== null) {
    parts.push(uniqueTitle);
  }
  if (baseLine !== null) {
    parts.push(baseLine);
  }
  parts.push(...bodyLines);

  return {
    rarity,
    discardedRareTitle: discarded,
    uniqueTitle,
    baseLine,
    bodyLines,
    scannableText: parts.join("\n"),
  };
}
