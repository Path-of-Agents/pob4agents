// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, hasCjk, normalizeZhPunct, stripRichLinks } from "@pob4agents/core";
import {
  expandActiveBasePrefixCandidates,
  isUniqueOnlyVerisiumBase,
  POE2_BASE_RENAME_PAIRS,
} from "@pob4agents/game-data";

/**
 * Pure isomorphic tri-realm base whitelist and CN/TW stat template translator.
 * Fixes:
 *   #34-B1: Supports BOTH `{0}` indexed placeholders AND `#` sequential placeholders so
 *           extracted numeric rolls are substituted into EN mod text for real tier matching.
 *   #34-B2: Pre-normalizes Tencent CN & TW local item prefixes (`该装备的`/`此物品的`/`該裝備的`/`此裝備的`)
 *           after trying exact pattern match first.
 *   #34-B3: Detects deprecated 0.1 `Expert ` / `Advanced ` prefixes and returns stale-base metadata.
 *   #34-B6: Natively indexes all 8 Map Device Tablets + 7 Sekhema Relics + Waystone tiers across INTL/TW/CN.
 */

import type { StaleBaseWarning } from "../types.js";
import {
  detectStaleBasePrefix,
  FALLBACK_BASE_SUGGESTIONS,
  makeStaleBaseWarning,
  TRI_REALM_TABLET_AND_RELIC_BASES,
} from "./base_catalog.js";
import { CraftCnTermIndex } from "./cn_term_index.js";
import { expandZhLocalStatVariants } from "./han_fold.js";
import type { CraftCnPatchRawData, CraftL10nRawData } from "./schemas.js";
import type { CraftL10nSnapshot, CraftL10nStatTemplateSnapshot } from "./store_snapshot.js";

const NUM_OR_RANGE_RE =
  /[+-]?\(\s*[+-]?\d+(?:\.\d+)?\s*-\s*[+-]?\d+(?:\.\d+)?\s*\)|[+-]?\d+(?:\.\d+)?/g;
const SLOT_RE = /\{(\d+)\}/g;
const PLUS_SPACE_RE = /[+\s]+/g;
const NON_ALNUM_RE = /[^a-z0-9]+/;
const LEADING_TO_RE = /^\d+(?:\.\d+)?%?\s+to\s+/i;
const DIGITS_ONLY_RE = /^\d+$/;

function parseWaystoneTier(folded: string): number | null {
  const lastChar = folded.charAt(folded.length - 1);
  if (lastChar !== ")" && lastChar !== "）") {
    return null;
  }
  const asciiOpen = folded.indexOf("(");
  const fullOpen = folded.indexOf("（");
  const openIdx =
    asciiOpen >= 0 && fullOpen >= 0 ? Math.min(asciiOpen, fullOpen) : Math.max(asciiOpen, fullOpen);
  if (openIdx <= 0) {
    return null;
  }
  const prefix = folded.slice(0, openIdx).trim().toLowerCase();
  const inner = folded.slice(openIdx + 1, -1).trim();
  if (prefix === "waystone" && folded.charAt(openIdx) === "(" && lastChar === ")") {
    if (inner.length < 4 || inner.slice(0, 4).toLowerCase() !== "tier") {
      return null;
    }
    const digits = inner.slice(4).trim();
    return DIGITS_ONLY_RE.test(digits) ? Number(digits) : null;
  }
  if (prefix === "引路石" || prefix === "换界石") {
    let rest = inner;
    if (rest.startsWith("阶级")) {
      rest = rest.slice(2).trimStart();
    }
    if (rest.endsWith("阶")) {
      rest = rest.slice(0, -1).trimEnd();
    }
    return DIGITS_ONLY_RE.test(rest) ? Number(rest) : null;
  }
  return null;
}

type StatTemplateEntry = CraftL10nStatTemplateSnapshot;

export interface BaseLookupMatch {
  readonly canonicalName: string;
  readonly slug: string;
  readonly staleBaseWarning: StaleBaseWarning | null;
  readonly isLegacyPrecursorTablet: boolean;
}

function zhStatPattern(text: string): { readonly pat: string; readonly vals: readonly string[] } {
  const cleaned = stripRichLinks(text);
  const folded = foldHan(cleaned).trim();
  const vals: string[] = [];
  let pat: string;
  SLOT_RE.lastIndex = 0;
  if (folded.includes("{") && SLOT_RE.test(folded)) {
    SLOT_RE.lastIndex = 0;
    pat = folded.replace(SLOT_RE, "#");
  } else {
    NUM_OR_RANGE_RE.lastIndex = 0;
    pat = folded.replace(NUM_OR_RANGE_RE, (matched) => {
      vals.push(matched);
      return "#";
    });
  }
  pat = normalizeZhPunct(pat.replace(PLUS_SPACE_RE, "").toLowerCase());
  return { pat, vals };
}

function bigramSimilarity(a: string, b: string): number {
  if (a === b) {
    return 1.0;
  }
  if (a.length < 2 || b.length < 2) {
    return a.length > 0 && b.includes(a) ? 0.5 : 0.0;
  }
  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const c = counts.get(bg) ?? 0;
    if (c > 0) {
      shared += 1;
      counts.set(bg, c - 1);
    }
  }
  return (2 * shared) / (a.length - 1 + (b.length - 1));
}

function waystoneSlugForTier(tier: number): string {
  if (tier <= 5) {
    return "Waystones_low_tier";
  }
  if (tier <= 10) {
    return "Waystones_mid_tier";
  }
  return "Waystones_top_tier";
}

export class CraftL10nIndex {
  readonly baseToSlug = new Map<string, string>();
  readonly baseLowToCanon = new Map<string, string>();
  readonly legacyPrecursorToCanon = new Map<string, string>();
  readonly zhToBase = new Map<string, string>();
  readonly cnTerms: CraftCnTermIndex;
  private readonly statPatToEn = new Map<string, StatTemplateEntry>();
  private enBasesByLen: readonly (readonly [string, string])[] | null = null;
  private zhBasesByLen: readonly (readonly [string, string])[] | null = null;

  constructor(
    enBases?: Readonly<Record<string, string>>,
    l10n?: CraftL10nRawData,
    cnPatch?: CraftCnPatchRawData,
    precompiled?: CraftL10nSnapshot,
  ) {
    if (precompiled !== undefined) {
      this.cnTerms = new CraftCnTermIndex(undefined, undefined, precompiled.cnTerms);
      for (const [k, v] of precompiled.baseToSlug) this.baseToSlug.set(k, v);
      for (const [k, v] of precompiled.baseLowToCanon) this.baseLowToCanon.set(k, v);
      for (const [k, v] of precompiled.legacyPrecursorToCanon) {
        this.legacyPrecursorToCanon.set(k, v);
      }
      for (const [k, v] of precompiled.zhToBase) this.zhToBase.set(k, v);
      for (const [k, v] of precompiled.statPatToEn) this.statPatToEn.set(k, v);
      return;
    }
    this.cnTerms = new CraftCnTermIndex(l10n, cnPatch);
    // 1. Register bundled EN bases
    if (enBases !== undefined) {
      for (const [enName, slug] of Object.entries(enBases)) {
        this.registerBase(enName, slug);
      }
    }
    if (l10n !== undefined) {
      for (const [enName, slug] of Object.entries(l10n.base_to_slug)) {
        this.registerBase(enName, slug);
      }
      for (const [zhName, enName] of Object.entries(l10n.zh_to_base)) {
        if (this.baseToSlug.has(enName)) {
          this.zhToBase.set(foldHan(zhName).trim(), enName);
        }
      }
      for (const [zhTmpl, enTmpl] of Object.entries(l10n.zh_stat_templates)) {
        this.registerStatTemplate(zhTmpl, enTmpl, true);
      }
    }
    if (cnPatch !== undefined) {
      for (const [enName, cnName] of Object.entries(cnPatch.base_en_to_cn)) {
        if (this.baseToSlug.has(enName) && cnName.trim().length > 0) {
          this.zhToBase.set(foldHan(cnName).trim(), enName);
        }
      }
    }

    // Bidirectional 0.5.5 <-> 1.0 base rename aliases (e.g. Sword Spear <-> Bladed Spear).
    for (const [legacy, current] of POE2_BASE_RENAME_PAIRS) {
      const legacySlug = this.baseToSlug.get(legacy);
      const currentSlug = this.baseToSlug.get(current);
      if (legacySlug !== undefined && currentSlug === undefined) {
        this.registerBase(current, legacySlug);
      } else if (currentSlug !== undefined && legacySlug === undefined) {
        this.registerBase(legacy, currentSlug);
      }
    }

    // 2. #34-B6: Natively register all 8 Map Device Tablets & 7 Sekhema Relics (INTL + TW + CN + legacy)
    for (const entry of TRI_REALM_TABLET_AND_RELIC_BASES) {
      this.registerBase(entry.canonicalEn, entry.slug);
      for (const enAlias of entry.enAliases) {
        this.legacyPrecursorToCanon.set(enAlias.toLowerCase(), entry.canonicalEn);
      }
      this.zhToBase.set(foldHan(entry.tw).trim(), entry.canonicalEn);
      this.zhToBase.set(foldHan(entry.cn).trim(), entry.canonicalEn);
      for (const zhAlias of entry.zhAliases) {
        this.zhToBase.set(foldHan(zhAlias).trim(), entry.canonicalEn);
      }
    }
  }

  lookupBaseCn(enBase: string): string | undefined {
    return this.cnTerms.lookupBaseCn(enBase);
  }

  lookupTermCn(enTerm: string): string | undefined {
    return this.cnTerms.lookupTermCn(enTerm);
  }

  resolveCnLeverName(rawZh: string): string | undefined {
    return this.cnTerms.resolveCnLeverName(rawZh);
  }

  private registerBase(enName: string, slug: string): void {
    this.baseToSlug.set(enName, slug);
    this.baseLowToCanon.set(enName.toLowerCase(), enName);
  }

  registerStatTemplate(zhTmpl: string, enTmpl: string, overwrite = false): void {
    if (!zhTmpl || !enTmpl) {
      return;
    }
    const { pat } = zhStatPattern(zhTmpl);
    if (pat.length === 0) {
      return;
    }
    if (!overwrite && this.statPatToEn.has(pat)) {
      return;
    }

    const slotOrder: number[] = [];
    SLOT_RE.lastIndex = 0;
    let sm = SLOT_RE.exec(zhTmpl);
    while (sm !== null) {
      slotOrder.push(Number(sm[1]));
      sm = SLOT_RE.exec(zhTmpl);
    }

    if (slotOrder.length > 0) {
      this.statPatToEn.set(pat, {
        enTmpl,
        mode: "indexed",
        slotOrder,
        hashCount: 0,
      });
      return;
    }

    // #34-B1 FIX: Templates using `#` placeholders (e.g. `物理伤害提高 #%` -> `#% increased Physical Damage`)
    // MUST record sequential hash placeholder count so extracted roll values are substituted!
    let zhHashes = 0;
    for (const ch of zhTmpl) {
      if (ch === "#") {
        zhHashes += 1;
      }
    }
    let enHashes = 0;
    for (const ch of enTmpl) {
      if (ch === "#") {
        enHashes += 1;
      }
    }
    if (zhHashes > 0 && enHashes > 0) {
      this.statPatToEn.set(pat, {
        enTmpl,
        mode: "hash",
        slotOrder: [],
        hashCount: zhHashes,
      });
      return;
    }

    this.statPatToEn.set(pat, {
      enTmpl,
      mode: "literal",
      slotOrder: [],
      hashCount: 0,
    });
  }

  private getEnBasesByLen(): readonly (readonly [string, string])[] {
    if (this.enBasesByLen === null) {
      const pairs: Array<readonly [string, string]> = [];
      for (const [low, canon] of this.baseLowToCanon.entries()) {
        if (low.length >= 4) {
          pairs.push([low, canon]);
        }
      }
      for (const [low, canon] of this.legacyPrecursorToCanon.entries()) {
        if (low.length >= 4) {
          pairs.push([low, canon]);
        }
      }
      pairs.sort((a, b) => b[0].length - a[0].length);
      this.enBasesByLen = pairs;
    }
    return this.enBasesByLen;
  }

  private getZhBasesByLen(): readonly (readonly [string, string])[] {
    if (this.zhBasesByLen === null) {
      const pairs: Array<readonly [string, string]> = [];
      for (const [k, canon] of this.zhToBase.entries()) {
        if (k.length >= 2) {
          pairs.push([k, canon]);
        }
      }
      pairs.sort((a, b) => b[0].length - a[0].length);
      this.zhBasesByLen = pairs;
    }
    return this.zhBasesByLen;
  }

  private lookupSingleNormalized(s: string): {
    readonly canonicalName: string;
    readonly slug: string;
    readonly isLegacyPrecursorTablet: boolean;
  } | null {
    const low = s.toLowerCase();
    const directCanon = this.baseLowToCanon.get(low);
    if (directCanon !== undefined) {
      const slug = this.baseToSlug.get(directCanon);
      if (slug !== undefined) {
        return { canonicalName: directCanon, slug, isLegacyPrecursorTablet: false };
      }
    }
    const legacyCanon = this.legacyPrecursorToCanon.get(low);
    if (legacyCanon !== undefined) {
      const slug = this.baseToSlug.get(legacyCanon);
      if (slug !== undefined) {
        return { canonicalName: legacyCanon, slug, isLegacyPrecursorTablet: true };
      }
    }
    const folded = hasCjk(s) ? foldHan(s).trim() : s;
    const tierNum = parseWaystoneTier(folded);
    if (tierNum !== null) {
      return {
        canonicalName: `Waystone (Tier ${tierNum})`,
        slug: waystoneSlugForTier(tierNum),
        isLegacyPrecursorTablet: false,
      };
    }
    if (hasCjk(s)) {
      const zhCanon = this.zhToBase.get(folded);
      if (zhCanon !== undefined) {
        const slug = this.baseToSlug.get(zhCanon);
        if (slug !== undefined) {
          return { canonicalName: zhCanon, slug, isLegacyPrecursorTablet: false };
        }
      }
    }
    return null;
  }

  private lookupExactNormalized(s: string): {
    readonly canonicalName: string;
    readonly slug: string;
    readonly isLegacyPrecursorTablet: boolean;
  } | null {
    for (const candidate of expandActiveBasePrefixCandidates(s)) {
      const hit = this.lookupSingleNormalized(candidate);
      if (hit !== null) {
        return hit;
      }
    }
    return null;
  }

  /**
   * Look up an exact EN/TW/CN base item, explicitly flagging `#34-B3` deprecated
   * `Expert ` / `Advanced ` prefixes instead of silently stripping them.
   */
  lookupExactBase(raw: string): BaseLookupMatch | null {
    const s = raw.trim();
    if (s.length === 0) {
      return null;
    }
    // Check stale 0.1 prefix BEFORE active lookup so `Expert Hexer's Robe` and stacked
    // `Superior Expert Hexer's Robe` ALWAYS warn.
    for (const candidate of expandActiveBasePrefixCandidates(s)) {
      const stale = detectStaleBasePrefix(candidate);
      if (stale !== null) {
        const inner = this.lookupExactNormalized(stale.strippedBase);
        if (inner !== null) {
          return {
            canonicalName: inner.canonicalName,
            slug: inner.slug,
            staleBaseWarning: makeStaleBaseWarning(s, stale.deprecatedPrefix, inner.canonicalName),
            isLegacyPrecursorTablet: inner.isLegacyPrecursorTablet,
          };
        }
      }
    }

    const hit = this.lookupExactNormalized(s);
    if (hit !== null) {
      return {
        canonicalName: hit.canonicalName,
        slug: hit.slug,
        staleBaseWarning: null,
        isLegacyPrecursorTablet: hit.isLegacyPrecursorTablet,
      };
    }
    return null;
  }

  /** Strip Magic prefix/suffix affixes around a valid PoE2 EN/TW/CN base. */
  extractMagicBase(raw: string): BaseLookupMatch | null {
    const s = raw.trim();
    if (s.length === 0) {
      return null;
    }
    const stale = detectStaleBasePrefix(s);
    const probe = stale !== null ? stale.strippedBase : s;

    if (hasCjk(probe)) {
      const folded = foldHan(probe);
      for (const [zhKey, canon] of this.getZhBasesByLen()) {
        if (folded.includes(zhKey)) {
          const slug = this.baseToSlug.get(canon);
          if (slug !== undefined) {
            return {
              canonicalName: canon,
              slug,
              staleBaseWarning:
                stale !== null ? makeStaleBaseWarning(s, stale.deprecatedPrefix, canon) : null,
              isLegacyPrecursorTablet: false,
            };
          }
        }
      }
      return null;
    }
    if (!probe.includes(" ")) {
      return null;
    }
    const padded = ` ${probe.toLowerCase()} `;
    for (const [enLow, canon] of this.getEnBasesByLen()) {
      if (padded.includes(` ${enLow} `)) {
        const slug = this.baseToSlug.get(canon);
        if (slug !== undefined) {
          return {
            canonicalName: canon,
            slug,
            staleBaseWarning:
              stale !== null ? makeStaleBaseWarning(s, stale.deprecatedPrefix, canon) : null,
            isLegacyPrecursorTablet: this.legacyPrecursorToCanon.has(enLow),
          };
        }
      }
    }
    return null;
  }

  suggestBases(query: string, limit = 5): string[] {
    const q = query.trim();
    if (q.length === 0) {
      return [...FALLBACK_BASE_SUGGESTIONS.slice(0, limit)];
    }
    if (hasCjk(q)) {
      const folded = foldHan(q);
      const scored: Array<readonly [number, string]> = [];
      for (const [z, canon] of this.zhToBase.entries()) {
        if (isUniqueOnlyVerisiumBase(canon)) {
          continue;
        }
        const sim = bigramSimilarity(folded, z);
        if (sim >= 0.25) {
          scored.push([sim, `${z} (${canon})`]);
        }
      }
      scored.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
      const out = scored.slice(0, limit).map((x) => x[1]);
      for (const fb of FALLBACK_BASE_SUGGESTIONS) {
        if (out.length >= limit) {
          break;
        }
        if (!out.includes(fb)) {
          out.push(fb);
        }
      }
      return out.slice(0, limit);
    }

    const qLow = q.toLowerCase();
    const scored: Array<readonly [number, string]> = [];
    for (const name of this.baseToSlug.keys()) {
      if (isUniqueOnlyVerisiumBase(name)) {
        continue;
      }
      const sim = bigramSimilarity(qLow, name.toLowerCase());
      if (sim >= 0.35) {
        scored.push([sim, name]);
      }
    }
    scored.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
    const out = scored.slice(0, limit).map((x) => x[1]);
    if (out.length < limit) {
      const toks = qLow.split(NON_ALNUM_RE).filter((t) => t.length >= 3);
      if (toks.length > 0) {
        for (const name of this.baseToSlug.keys()) {
          if (out.length >= limit) {
            break;
          }
          if (isUniqueOnlyVerisiumBase(name)) {
            continue;
          }
          const nLow = name.toLowerCase();
          if (!out.includes(name) && toks.some((t) => nLow.includes(t))) {
            out.push(name);
          }
        }
      }
    }
    for (const fb of FALLBACK_BASE_SUGGESTIONS) {
      if (out.length >= limit) {
        break;
      }
      if (!out.includes(fb)) {
        out.push(fb);
      }
    }
    return out.slice(0, limit);
  }

  private renderTemplate(entry: StatTemplateEntry, vals: readonly string[]): string | null {
    let rendered: string;
    if (entry.mode === "indexed") {
      if (vals.length !== entry.slotOrder.length) {
        return null;
      }
      const valBySlot = new Map<number, string>();
      for (let i = 0; i < entry.slotOrder.length; i += 1) {
        const slotIdx = entry.slotOrder[i];
        const v = vals[i];
        if (slotIdx !== undefined && v !== undefined) {
          valBySlot.set(slotIdx, v);
        }
      }
      SLOT_RE.lastIndex = 0;
      rendered = entry.enTmpl.replace(
        SLOT_RE,
        (_m, g1: string) => valBySlot.get(Number(g1)) ?? "0",
      );
    } else if (entry.mode === "hash") {
      if (vals.length === 0) {
        return entry.enTmpl;
      }
      let cursor = 0;
      rendered = entry.enTmpl.replace(/#/g, () => {
        const v = vals[cursor];
        cursor += 1;
        return v ?? "#";
      });
    } else {
      rendered = entry.enTmpl;
    }
    if (LEADING_TO_RE.test(rendered)) {
      rendered = `+${rendered}`;
    }
    return rendered;
  }

  private lookupStatLineOnce(line: string): string | null {
    const { pat, vals } = zhStatPattern(line);
    const hit = this.statPatToEn.get(pat);
    if (hit === undefined) {
      return null;
    }
    return this.renderTemplate(hit, vals);
  }

  /**
   * Translate a Simplified/Traditional Chinese stat line into PoE2 EN mod text
   * WITH real numeric roll values substituted (`#34-B1`) and Tencent CN/TW local
   * item prefix normalization (`#34-B2`).
   */
  translateZhStatLine(rawLine: string): { readonly text: string; readonly translated: boolean } {
    if (!hasCjk(rawLine)) {
      return { text: rawLine, translated: true };
    }
    // 1. Exact pattern match first (preserves `该装备的能量护盾提高 #%` -> local ES)
    const direct = this.lookupStatLineOnce(rawLine);
    if (direct !== null) {
      return { text: direct, translated: true };
    }
    // 2. #34-B2 fallback: strip/normalize CN/TW local prefixes (`该装备的`/`此物品的`/`該裝備的`/`此裝備的`)
    for (const variant of expandZhLocalStatVariants(rawLine)) {
      const hit = this.lookupStatLineOnce(variant);
      if (hit !== null) {
        return { text: hit, translated: true };
      }
    }
    return { text: rawLine, translated: false };
  }

  toSnapshot(): CraftL10nSnapshot {
    return {
      baseToSlug: new Map(this.baseToSlug),
      baseLowToCanon: new Map(this.baseLowToCanon),
      legacyPrecursorToCanon: new Map(this.legacyPrecursorToCanon),
      zhToBase: new Map(this.zhToBase),
      statPatToEn: new Map(this.statPatToEn),
      cnTerms: this.cnTerms.toSnapshot(),
    };
  }
}
