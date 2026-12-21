// SPDX-License-Identifier: GPL-3.0-only
import {
  countChar,
  hasNonElementContradiction,
  hasStartingPointClassContradiction,
  type StatTemplateEntry,
  shouldReplaceEntry,
  type TemplateMode,
} from "./template_conflicts.js";
import {
  buildStatSkeleton,
  extractIndexedSlotIndices,
  hasIndexedSlot,
  isAsciiDigit,
  LOCAL_PREFIX_RE,
  type ParsedNumberVal,
  replaceIndexedSlots,
  type SignKind,
  type SplitTagsResult,
  splitLeadingModTags,
  stripDupSign,
  stripEnRangeParens,
  type TemplateToken,
  tokenizeStatText,
} from "./template_tokens.js";

export {
  buildStatSkeleton,
  LOCAL_PREFIX_RE,
  type SplitTagsResult,
  splitLeadingModTags,
  stripDupSign,
};

const EN_MALFORMED_RE = /[@<>]|\{\}|\r/;
const MAX_MULTILINE_ZH_LINES = 3;
const MAX_MULTILINE_EN_LINES = 4;

function startsUnsignedNumberToClause(text: string, pos: number): boolean {
  if (pos >= text.length || !isAsciiDigit(text.charCodeAt(pos))) {
    return false;
  }
  let i = pos;
  while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
    i += 1;
  }
  if (i + 1 < text.length && text.charCodeAt(i) === 46 && isAsciiDigit(text.charCodeAt(i + 1))) {
    i += 1;
    while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
      i += 1;
    }
  }
  if (i < text.length && text.charCodeAt(i) === 37) {
    i += 1;
  }
  if (i >= text.length || text.charCodeAt(i) !== 32) {
    return false;
  }
  while (i < text.length && text.charCodeAt(i) === 32) {
    i += 1;
  }
  return text.slice(i, i + 3).toLowerCase() === "to " && i + 3 < text.length;
}

/**
 * Linear O(N) helper adding `+` before `<num>%? to <Stat>` at line starts (including after `\n`)
 * and right after `also grant ` / `grant: ` / `have ` / `bonded: ` (required by PoB2 `ModParser.lua`).
 */
function ensurePlusBeforeToClauses(text: string): string {
  let out = text;
  if (startsUnsignedNumberToClause(out, 0)) {
    out = `+${out}`;
  }
  let nlPos = out.indexOf("\n");
  while (nlPos >= 0) {
    const lineStart = nlPos + 1;
    if (startsUnsignedNumberToClause(out, lineStart)) {
      out = `${out.slice(0, lineStart)}+${out.slice(lineStart)}`;
      nlPos = out.indexOf("\n", lineStart + 2);
    } else {
      nlPos = out.indexOf("\n", lineStart);
    }
  }
  const markers = ["also grant ", "grant: ", "have ", "bonded: "] as const;
  for (const marker of markers) {
    let lower = out.toLowerCase();
    let from = 0;
    while (from < out.length) {
      const idx = lower.indexOf(marker, from);
      if (idx < 0) {
        break;
      }
      const pos = idx + marker.length;
      if (startsUnsignedNumberToClause(out, pos)) {
        out = `${out.slice(0, pos)}+${out.slice(pos)}`;
        lower = out.toLowerCase();
        from = pos + 2;
      } else {
        from = pos;
      }
    }
  }
  return out;
}

export interface RegisterTemplateOptions {
  readonly overwrite?: boolean | undefined;
  readonly priority?: number | undefined;
  readonly preCleaned?: boolean | undefined;
}

function buildConstraintKey(tokens: readonly TemplateToken[]): string {
  if (tokens.length === 0) {
    return "";
  }
  return tokens
    .map((t) => (t.kind === "literal" ? `L:${t.sign}${t.value}` : `S:${t.sign}`))
    .join("|");
}

function isCompatibleSign(tmplSign: SignKind, valSign: SignKind): boolean {
  if (tmplSign === "-") {
    return valSign === "-";
  }
  if (tmplSign === "+") {
    return valSign === "+" || valSign === "";
  }
  return true;
}

function validateIndexedSlots(tokens: readonly TemplateToken[], enTmpl: string): boolean {
  const indices = extractIndexedSlotIndices(enTmpl);
  if (indices.length === 0) {
    return false;
  }
  if (tokens.length === 1) {
    const only = tokens[0];
    if (only?.kind !== "slot") {
      return false;
    }
    for (const idx of indices) {
      if (idx !== only.slotIndex) {
        return false;
      }
    }
    return true;
  }
  const available = new Set<number>();
  for (const t of tokens) {
    if (t.kind === "slot") {
      available.add(t.slotIndex);
    }
  }
  for (const idx of indices) {
    if (!available.has(idx)) {
      return false;
    }
  }
  return true;
}

interface MatchCandidate {
  readonly entry: StatTemplateEntry;
  readonly exactMinusMatches: number;
  readonly exactPlusMatches: number;
}

function selectBestMatchCandidate(candidates: readonly MatchCandidate[]): MatchCandidate | null {
  if (candidates.length === 0) {
    return null;
  }
  let maxMinus = -1;
  let maxLiteral = -1;
  for (const c of candidates) {
    if (
      c.exactMinusMatches > maxMinus ||
      (c.exactMinusMatches === maxMinus && c.entry.literalCount > maxLiteral)
    ) {
      maxMinus = c.exactMinusMatches;
      maxLiteral = c.entry.literalCount;
    }
  }
  const topTier = candidates.filter(
    (c) => c.exactMinusMatches === maxMinus && c.entry.literalCount === maxLiteral,
  );
  // If any top-tier candidate is an unambiguous explicit `+` match, drop ambiguous candidates
  // from the tier so an ambiguous neutral `S:` never shadows an unambiguous explicit `S:+`,
  // while remaining strictly transitive (order-independent) over the full candidate set.
  const hasExplicitClean = topTier.some((c) => !c.entry.ambiguous && c.exactPlusMatches > 0);
  const eligible = hasExplicitClean ? topTier.filter((c) => !c.entry.ambiguous) : topTier;

  let best = eligible[0] ?? null;
  for (let i = 1; i < eligible.length; i += 1) {
    const c = eligible[i];
    if (c === undefined || best === null) {
      continue;
    }
    if (c.entry.priority !== best.entry.priority) {
      if (c.entry.priority > best.entry.priority) best = c;
    } else if (c.exactPlusMatches !== best.exactPlusMatches) {
      if (c.exactPlusMatches > best.exactPlusMatches) best = c;
    } else if (!c.entry.ambiguous && best.entry.ambiguous) {
      best = c;
    }
  }
  return best;
}

/**
 * Skeleton-based CN/TW -> EN stat template index fed by SSOT `poe2_craft_l10n.json.gz`
 * and optional runtime `Data/poe2/{zh-rTW,zh-rCN}/stats.json` overlays.
 *
 * Separates literal numbers from `{N}` slots, preserves `+`/`-` polarity, protects
 * parameterized templates against literal overwrites, and guards same-level ambiguity.
 */
export class WeGameStatTemplateIndex {
  private readonly buckets = new Map<string, Map<string, StatTemplateEntry>>();
  private maxMultiline = 1;

  get maxMultilineLines(): number {
    return this.maxMultiline;
  }

  register(
    zhTmpl: string,
    enTmpl: string,
    overwriteOrOptions: boolean | RegisterTemplateOptions = false,
  ): void {
    const overwrite =
      typeof overwriteOrOptions === "boolean"
        ? overwriteOrOptions
        : overwriteOrOptions.overwrite === true;
    const priority =
      typeof overwriteOrOptions === "boolean" ? 100 : (overwriteOrOptions.priority ?? 100);
    const preCleaned =
      typeof overwriteOrOptions !== "boolean" && overwriteOrOptions.preCleaned === true;

    const cleanedEn = (preCleaned ? enTmpl : stripEnRangeParens(enTmpl)).replaceAll("\r\n", "\n");
    if (zhTmpl.length === 0 || cleanedEn.length === 0 || EN_MALFORMED_RE.test(cleanedEn)) {
      return;
    }

    const normalizedZh = zhTmpl.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    const zhLines = countChar(normalizedZh, 10) + 1;
    const enLines = countChar(cleanedEn, 10) + 1;
    if (
      zhLines > MAX_MULTILINE_ZH_LINES ||
      enLines > MAX_MULTILINE_EN_LINES ||
      (zhLines === 1 && enLines > 1)
    ) {
      return;
    }

    const parsed = tokenizeStatText(normalizedZh, true, preCleaned);
    if (parsed.unsignedPat.length === 0) {
      return;
    }
    if (
      cleanedEn.includes("starting point") ||
      cleanedEn.includes("Non-") ||
      cleanedEn.includes("non-")
    ) {
      const enLower = cleanedEn.toLowerCase();
      if (
        hasStartingPointClassContradiction(parsed.unsignedPat, enLower) ||
        hasNonElementContradiction(parsed.unsignedPat, enLower)
      ) {
        return;
      }
    }

    let hasSlot = false;
    let hasHash = false;
    let literalCount = 0;
    for (const t of parsed.tokens) {
      if (t.kind === "slot") hasSlot = true;
      else if (t.kind === "hash") hasHash = true;
      else literalCount += 1;
    }

    let mode: TemplateMode;
    if (hasSlot) {
      if (!validateIndexedSlots(parsed.tokens, cleanedEn)) {
        return;
      }
      mode = "indexed";
    } else if (hasHash) {
      const zhHashes = parsed.tokens.length - literalCount;
      if (zhHashes !== countChar(cleanedEn, 35)) {
        return;
      }
      mode = "hash";
    } else {
      if (hasIndexedSlot(cleanedEn) || cleanedEn.includes("#")) {
        return;
      }
      mode = "literal";
    }

    const constraintKey = buildConstraintKey(parsed.tokens);
    let bucket = this.buckets.get(parsed.unsignedPat);
    if (bucket === undefined) {
      bucket = new Map<string, StatTemplateEntry>();
      this.buckets.set(parsed.unsignedPat, bucket);
    }

    const incoming: StatTemplateEntry = {
      enTmpl: cleanedEn,
      mode,
      tokens: parsed.tokens,
      literalCount,
      priority,
      zhPercentCount: countChar(parsed.unsignedPat, 37),
      ambiguous: false,
    };

    const existing = bucket.get(constraintKey);
    if (existing === undefined) {
      bucket.set(constraintKey, incoming);
      if (zhLines > this.maxMultiline) {
        this.maxMultiline = zhLines;
      }
      return;
    }

    const decision = shouldReplaceEntry(existing, incoming, overwrite, parsed.unsignedPat);
    if (decision === "replace") {
      bucket.set(constraintKey, incoming);
      if (zhLines > this.maxMultiline) {
        this.maxMultiline = zhLines;
      }
    } else if (decision === "ambiguous") {
      bucket.set(constraintKey, { ...existing, ambiguous: true });
    }
  }

  private render(entry: StatTemplateEntry, vals: readonly ParsedNumberVal[]): string | null {
    if (entry.ambiguous || vals.length !== entry.tokens.length) {
      return null;
    }
    let out: string;
    if (entry.mode === "indexed") {
      const bySlot = new Map<
        number,
        { readonly val: ParsedNumberVal; readonly tmplSign: SignKind }
      >();
      for (let i = 0; i < entry.tokens.length; i += 1) {
        const tok = entry.tokens[i];
        const v = vals[i];
        if (tok === undefined || v === undefined) {
          return null;
        }
        if (tok.kind === "slot") {
          bySlot.set(tok.slotIndex, { val: v, tmplSign: tok.sign });
        }
      }
      out = replaceIndexedSlots(entry.enTmpl, (slotIdx, offset) => {
        const bound = bySlot.get(slotIdx);
        if (bound === undefined) {
          return "0";
        }
        const prevChar = offset > 0 ? entry.enTmpl.charAt(offset - 1) : "";
        if (bound.tmplSign !== "" && (prevChar === "+" || prevChar === "-")) {
          return bound.val.unsigned;
        }
        return bound.val.signed;
      });
    } else if (entry.mode === "hash") {
      const hashVals: Array<{ readonly val: ParsedNumberVal; readonly tmplSign: SignKind }> = [];
      for (let i = 0; i < entry.tokens.length; i += 1) {
        const tok = entry.tokens[i];
        const v = vals[i];
        if (tok?.kind === "hash" && v !== undefined) {
          hashVals.push({ val: v, tmplSign: tok.sign });
        }
      }
      let cur = 0;
      out = entry.enTmpl.replace(/#/g, (_m, offset: number) => {
        const bound = hashVals[cur];
        cur += 1;
        if (bound === undefined) {
          return "#";
        }
        const prevChar = offset > 0 ? entry.enTmpl.charAt(offset - 1) : "";
        if (bound.tmplSign !== "" && (prevChar === "+" || prevChar === "-")) {
          return bound.val.unsigned;
        }
        return bound.val.signed;
      });
    } else {
      out = entry.enTmpl;
    }
    out = ensurePlusBeforeToClauses(stripDupSign(out));
    return out;
  }

  private lookupOnce(foldedLine: string): string | null {
    const parsed = tokenizeStatText(foldedLine, false);
    const bucket = this.buckets.get(parsed.unsignedPat);
    if (bucket === undefined) {
      return null;
    }
    const candidates: MatchCandidate[] = [];

    for (const entry of bucket.values()) {
      if (entry.tokens.length !== parsed.vals.length) {
        continue;
      }
      let ok = true;
      let exactMinusMatches = 0;
      let exactPlusMatches = 0;
      for (let i = 0; i < entry.tokens.length; i += 1) {
        const tok = entry.tokens[i];
        const v = parsed.vals[i];
        if (tok === undefined || v === undefined) {
          ok = false;
          break;
        }
        if (tok.kind === "literal") {
          const literalSignOk = tok.sign === "-" ? v.sign === "-" : v.sign !== "-";
          if (!literalSignOk || tok.value !== v.unsigned) {
            ok = false;
            break;
          }
        } else if (!isCompatibleSign(tok.sign, v.sign)) {
          ok = false;
          break;
        }
        if (tok.sign === "-" && v.sign === "-") {
          exactMinusMatches += 1;
        } else if (tok.sign === "+" && v.sign === "+") {
          exactPlusMatches += 1;
        }
      }
      if (ok) {
        candidates.push({ entry, exactMinusMatches, exactPlusMatches });
      }
    }

    const best = selectBestMatchCandidate(candidates);
    if (best === null) {
      return null;
    }
    return this.render(best.entry, parsed.vals);
  }

  translate(foldedLine: string): string | null {
    const direct = this.lookupOnce(foldedLine);
    if (direct !== null) {
      return direct;
    }
    const stripped = foldedLine.replace(LOCAL_PREFIX_RE, "").trim();
    if (stripped !== foldedLine && stripped.length > 0) {
      return this.lookupOnce(stripped);
    }
    return null;
  }
}
