// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, HAS_CJK_RE, ownValue } from "@pob4agents/core";
import { POE1_ZH_TO_POE2_ALIAS, POE2_ABYSSAL_NOTABLES_I18N } from "@pob4agents/game-data";
import {
  buildSortedBaseSubstringIndex,
  compactAsciiAlnum,
  extractConqueredNotableTargetLinear,
  extractFromNothingKeystoneLinear,
  matchLongestBaseSubstring,
  resolveAbyssalNotableEn,
  resolvePassiveNameFromRichLinks,
  stripPassiveWrappersLinear,
  translateCompoundPrefixedStat,
} from "./fallback_matchers.js";
import {
  matchBuiltinStatPattern,
  splitLeadingModTags,
  WeGameStatTemplateIndex,
} from "./stat_patterns.js";
import { BUNDLED_COMMON_BASES, BUNDLED_COMMON_UNIQUES, RUNE_CN_OVERRIDES } from "./tables.js";
import { signVal } from "./template_tokens.js";
import {
  cleanWeGameText,
  hasShamanBondedMarker,
  isProgressCounterStat,
  normExactWeGameKey,
  normWeGameKey,
  parseLeadingInt,
  registerDualKeyZh,
  stripShamanBondedPrefix,
} from "./text_normalize.js";
import {
  BASE_PREFIX_BRIDGES,
  formatWeGameQualityLine,
  type GemCandidate,
  type GemResolution,
  type TranslateGemOptions,
  translateWeGameRunePure,
  type WeGameStatTemplateLayer,
  type WeGameTranslatorCatalog,
} from "./translate_types.js";

export {
  cleanWeGameText,
  type GemCandidate,
  type GemResolution,
  HAS_CJK_RE,
  hasShamanBondedMarker,
  isProgressCounterStat,
  matchBuiltinStatPattern,
  normWeGameKey,
  parseLeadingInt,
  splitLeadingModTags,
  stripShamanBondedPrefix,
  type TranslateGemOptions,
  WeGameStatTemplateIndex,
  type WeGameStatTemplateLayer,
  type WeGameTranslatorCatalog,
};

const SKILL_LEVEL_AFTER_RE = /^所有(.+?)技能等级\s*([+-]?\d+)$/;
const SKILL_LEVEL_BEFORE_RE = /^([+-]?\d+)\s*所有(.+?)技能等级$/;
const ALLOCATES_SPACED_RE = /^配置\s+(.+)$/;
const ALLOCATES_PASSIVE_RE = /^配置\s*(.+)$/;

/**
 * Pure CN/TW -> PoB2 EN reverse translator for WeGame build conversion.
 */
export class WeGameTranslator {
  private readonly runesByZh = new Map<string, string>();
  private readonly knownRuneNames = new Set<string>();
  private readonly itemsByZhExact = new Map<string, string>();
  private readonly itemsByZh = new Map<string, string>();
  private readonly itemBasesByZhExact = new Map<string, string[]>();
  private readonly itemBasesByZh = new Map<string, string[]>();
  private readonly uniquesByZhExact = new Map<string, string>();
  private readonly uniquesByZh = new Map<string, string>();
  private readonly instillsByZh = new Map<string, string>();
  private readonly passivesByZh = new Map<string, string>();
  private readonly passivesByStringId = new Map<string, string>();
  private readonly statsExact = new Map<string, string>();
  private readonly statTemplates = new WeGameStatTemplateIndex();
  private readonly gemsByKey = new Map<string, GemCandidate[]>();
  private sortedBasesCache: ReadonlyArray<readonly [string, string]> | null = null;
  readonly validPoe2Bases: ReadonlySet<string>;

  constructor(catalog: WeGameTranslatorCatalog = {}) {
    this.validPoe2Bases = new Set(catalog.validBases ?? []);

    const addBaseCandidate = (zh: string, en: string): void => {
      if (this.validPoe2Bases.size > 0 && !this.validPoe2Bases.has(en)) {
        return;
      }
      registerDualKeyZh(this.itemsByZhExact, this.itemsByZh, zh, en);
      const exactKey = normExactWeGameKey(zh);
      const foldedKey = foldHan(exactKey).trim();
      for (const [map, key] of [
        [this.itemBasesByZhExact, exactKey],
        [this.itemBasesByZh, foldedKey],
      ] as const) {
        if (key.length === 0) continue;
        const list = map.get(key);
        if (list === undefined) {
          map.set(key, [en]);
        } else if (!list.includes(en)) {
          list.push(en);
        }
      }
    };

    for (const [zh, en] of Object.entries(BUNDLED_COMMON_BASES)) {
      addBaseCandidate(zh, en);
    }
    for (const [zh, en] of Object.entries(BUNDLED_COMMON_UNIQUES)) {
      registerDualKeyZh(this.uniquesByZhExact, this.uniquesByZh, zh, en);
    }
    for (const [zh, en] of Object.entries(RUNE_CN_OVERRIDES)) {
      this.runesByZh.set(normWeGameKey(zh), en);
      this.knownRuneNames.add(en);
    }
    for (const [poe1Zh, alias] of Object.entries(POE1_ZH_TO_POE2_ALIAS)) {
      const [enCanonical, poe2Zh] = alias;
      if (this.validPoe2Bases.size > 0 && this.validPoe2Bases.has(enCanonical)) {
        if (!this.itemsByZh.has(normWeGameKey(poe1Zh))) {
          registerDualKeyZh(this.itemsByZhExact, this.itemsByZh, poe1Zh, enCanonical);
        }
        if (!this.itemsByZh.has(normWeGameKey(poe2Zh))) {
          registerDualKeyZh(this.itemsByZhExact, this.itemsByZh, poe2Zh, enCanonical);
        }
      }
    }

    for (const [zh, en] of Object.entries(catalog.zhToBase ?? {})) {
      addBaseCandidate(zh, en);
    }
    for (const [zh, ens] of Object.entries(catalog.zhToBases ?? {})) {
      for (const en of ens) {
        addBaseCandidate(zh, en);
      }
    }
    for (const [zh, en] of Object.entries(catalog.zhToUnique ?? {})) {
      registerDualKeyZh(this.uniquesByZhExact, this.uniquesByZh, zh, en);
    }
    for (const [zh, en] of Object.entries(catalog.zhToInstill ?? {})) {
      const compactKey = normWeGameKey(zh).replace(/\s+/g, "");
      if (compactKey.length > 0 && en.trim().length > 0) {
        this.instillsByZh.set(compactKey, en.trim());
      }
    }
    for (const ab of POE2_ABYSSAL_NOTABLES_I18N) {
      for (const zhLabel of [ab.cn, ab.tw]) {
        const compactKey = normWeGameKey(zhLabel).replace(/\s+/g, "");
        if (compactKey.length > 0 && !this.passivesByZh.has(compactKey)) {
          this.passivesByZh.set(compactKey, ab.en);
        }
      }
      const cleanSid = ab.id.trim().toLowerCase();
      if (cleanSid.length > 0 && !this.passivesByStringId.has(cleanSid)) {
        this.passivesByStringId.set(cleanSid, ab.en);
      }
    }
    for (const [zh, en] of Object.entries(catalog.zhToPassive ?? {})) {
      const compactKey = normWeGameKey(zh).replace(/\s+/g, "");
      if (compactKey.length > 0 && en.trim().length > 0) {
        this.passivesByZh.set(compactKey, en.trim());
      }
    }
    for (const [sid, en] of Object.entries(catalog.passiveByStringId ?? {})) {
      const cleanSid = sid.trim().toLowerCase();
      const cleanEn = en.trim();
      if (cleanSid.length > 0 && cleanEn.length > 0) {
        this.passivesByStringId.set(cleanSid, cleanEn);
        const anointKey = `deliriumanoint_${compactAsciiAlnum(cleanEn)}`;
        if (!this.passivesByStringId.has(anointKey)) {
          this.passivesByStringId.set(anointKey, cleanEn);
        }
      }
    }
    for (const [zh, en] of Object.entries(catalog.zhStatsExact ?? {})) {
      this.statsExact.set(normWeGameKey(zh), en);
    }
    for (const layer of catalog.zhStatTemplateLayers ?? []) {
      const opts = { priority: layer.priority, preCleaned: layer.preCleaned };
      for (const [zhTmpl, enTmpl] of layer.entries) {
        this.statTemplates.register(zhTmpl, enTmpl, opts);
      }
    }
    for (const [zhTmpl, enTmpl] of Object.entries(catalog.zhStatTemplates ?? {})) {
      this.statTemplates.register(zhTmpl, enTmpl, { priority: 30 });
    }
    for (const r of catalog.runes ?? []) {
      this.knownRuneNames.add(r.name);
      this.runesByZh.set(r.name.toLowerCase(), r.name);
      if (r.zhTw !== undefined && r.zhTw.length > 0 && !this.runesByZh.has(normWeGameKey(r.zhTw))) {
        this.runesByZh.set(normWeGameKey(r.zhTw), r.name);
      }
      if (r.zhCn !== undefined && r.zhCn.length > 0) {
        this.runesByZh.set(normWeGameKey(r.zhCn), r.name);
      }
    }
    for (const g of catalog.gems ?? []) {
      this.registerGem(g.name, g);
      if (g.baseTypeName !== undefined && g.baseTypeName.length > 0 && g.baseTypeName !== g.name) {
        this.registerGem(g.baseTypeName, g);
      }
      if (g.zhTw !== undefined && g.zhTw.length > 0) {
        this.registerGem(g.zhTw, g);
      }
      if (g.zhCn !== undefined && g.zhCn.length > 0) {
        this.registerGem(g.zhCn, g);
      }
      if (g.baseTypeNameZhTw !== undefined && g.baseTypeNameZhTw.length > 0) {
        this.registerGem(g.baseTypeNameZhTw, g);
      }
      if (g.baseTypeNameZhCn !== undefined && g.baseTypeNameZhCn.length > 0) {
        this.registerGem(g.baseTypeNameZhCn, g);
      }
    }
  }

  private gemKey(label: string, isSupport: boolean): string {
    return `${isSupport ? "S" : "A"}::${label}`;
  }

  private registerGem(label: string, cand: GemCandidate): void {
    for (const k of [label.trim(), normWeGameKey(label)]) {
      if (k.length === 0) {
        continue;
      }
      const key = this.gemKey(k, cand.isSupport);
      const bucket = this.gemsByKey.get(key) ?? [];
      if (!bucket.some((c) => c.skillId === cand.skillId && c.gemId === cand.gemId)) {
        bucket.push(cand);
      }
      this.gemsByKey.set(key, bucket);
    }
  }

  translateRune(rawName: string): { readonly translated: string; readonly matched: boolean } {
    return translateWeGameRunePure(rawName, {
      runesByZh: this.runesByZh,
      knownRuneNames: this.knownRuneNames,
      itemsByZhExact: this.itemsByZhExact,
      itemsByZh: this.itemsByZh,
      uniquesByZhExact: this.uniquesByZhExact,
      uniquesByZh: this.uniquesByZh,
    });
  }

  get maxMultilineLines(): number {
    return this.statTemplates.maxMultilineLines;
  }

  private getSortedBasesForSubstring(): ReadonlyArray<readonly [string, string]> {
    if (this.sortedBasesCache === null) {
      this.sortedBasesCache = buildSortedBaseSubstringIndex(this.itemsByZh);
    }
    return this.sortedBasesCache;
  }

  resolveItemBaseCandidates(
    rawName: string,
    allowSubstringFallback = false,
  ): {
    readonly translated: string;
    readonly candidates: readonly string[];
    readonly matched: boolean;
  } {
    const cleaned = cleanWeGameText(rawName);
    if (cleaned.length === 0) {
      return { translated: "", candidates: [], matched: true };
    }
    if (!HAS_CJK_RE.test(cleaned)) {
      return { translated: cleaned, candidates: [cleaned], matched: true };
    }
    const exactKey = normExactWeGameKey(cleaned);
    const key = foldHan(exactKey).trim();
    const baseHit = this.resolveBaseCandidatesFromKeys(exactKey, key);
    if (baseHit !== null) {
      return { translated: baseHit[0] ?? cleaned, candidates: baseHit, matched: true };
    }
    const single = this.translateItemName(rawName, false, allowSubstringFallback);
    return {
      translated: single.translated,
      candidates: single.translated.length > 0 ? [single.translated] : [],
      matched: single.matched,
    };
  }

  private resolveBaseCandidatesFromKeys(exactKey: string, key: string): readonly string[] | null {
    const direct = this.itemBasesByZhExact.get(exactKey) ?? this.itemBasesByZh.get(key);
    if (direct !== undefined && direct.length > 0) {
      return direct;
    }
    for (const [zhPref, enPref] of BASE_PREFIX_BRIDGES) {
      if (key.startsWith(zhPref)) {
        const inner =
          this.itemBasesByZhExact.get(exactKey.slice(zhPref.length).trim()) ??
          this.itemBasesByZh.get(key.slice(zhPref.length).trim());
        if (inner !== undefined && inner.length > 0) {
          const composed = inner.map((name) => {
            const c = `${enPref}${name}`;
            return this.validPoe2Bases.size === 0 || this.validPoe2Bases.has(c) ? c : name;
          });
          return [...new Set(composed)];
        }
      }
    }
    return null;
  }

  translateItemName(
    rawName: string,
    isUnique = false,
    allowSubstringFallback = false,
  ): { readonly translated: string; readonly matched: boolean } {
    const cleaned = cleanWeGameText(rawName);
    if (cleaned.length === 0) {
      return { translated: "", matched: true };
    }
    if (!HAS_CJK_RE.test(cleaned)) {
      return { translated: cleaned, matched: true };
    }
    const exactKey = normExactWeGameKey(cleaned);
    const key = foldHan(exactKey).trim();
    if (isUnique) {
      const u = this.uniquesByZhExact.get(exactKey) ?? this.uniquesByZh.get(key);
      if (u !== undefined) {
        return { translated: u, matched: true };
      }
    }
    const baseHit = this.resolveBaseCandidatesFromKeys(exactKey, key);
    if (baseHit !== null && baseHit[0] !== undefined) {
      return { translated: baseHit[0], matched: true };
    }
    if (!isUnique && allowSubstringFallback) {
      const subHit = matchLongestBaseSubstring(key, this.getSortedBasesForSubstring());
      if (subHit !== null) {
        return { translated: subHit, matched: true };
      }
    }
    const uFallback = this.uniquesByZhExact.get(exactKey) ?? this.uniquesByZh.get(key);
    if (uFallback !== undefined) {
      return { translated: uFallback, matched: true };
    }
    return { translated: cleaned, matched: false };
  }

  translateGem(
    rawName: string,
    isSupport: boolean,
    options?: TranslateGemOptions | undefined,
  ): GemResolution {
    const cleaned = cleanWeGameText(rawName);
    if (cleaned.length === 0) {
      return {
        candidate: null,
        ambiguous: false,
        warning: "Empty gem name in WeGame skills payload.",
      };
    }
    let cands =
      this.gemsByKey.get(this.gemKey(cleaned, isSupport)) ??
      this.gemsByKey.get(this.gemKey(normWeGameKey(cleaned), isSupport)) ??
      [];
    if (cands.length === 0) {
      const alias = ownValue(POE1_ZH_TO_POE2_ALIAS, normWeGameKey(cleaned));
      if (alias !== undefined) {
        cands = this.gemsByKey.get(this.gemKey(alias[0], isSupport)) ?? [];
      }
    }
    if (cands.length === 0) {
      return {
        candidate: null,
        ambiguous: false,
        warning: `Unknown gem (${isSupport ? "support" : "active"}): ${cleaned}`,
      };
    }

    const preferItemGranted = options?.preferItemGranted === true;
    const bySkill = new Map<string, GemCandidate>();
    for (const c of cands) {
      const prev = bySkill.get(c.skillId);
      const replace =
        prev === undefined ||
        (preferItemGranted
          ? !prev.isItemGranted && c.isItemGranted
          : prev.isItemGranted && !c.isItemGranted);
      if (replace) {
        bySkill.set(c.skillId, c);
      }
    }
    let unique = [...bySkill.values()];
    if (unique.length > 1) {
      const preferred = unique.filter((c) =>
        preferItemGranted ? c.isItemGranted : !c.isItemGranted,
      );
      if (preferred.length > 0) {
        unique = preferred;
      }
    }
    const chosen = unique[0];
    if (unique.length === 1 && chosen !== undefined) {
      return { candidate: chosen, ambiguous: false, warning: null };
    }
    return {
      candidate: null,
      ambiguous: true,
      warning: `Ambiguous gem (${isSupport ? "support" : "active"}): ${cleaned} -> [${unique.map((c) => c.skillId).join(", ")}]`,
    };
  }

  private lookupPassiveName(rawTarget: string, rawRichText?: string): string | null {
    const byLink = resolvePassiveNameFromRichLinks(rawRichText, this.passivesByStringId);
    if (byLink !== null) {
      return byLink;
    }
    const cleaned = stripPassiveWrappersLinear(rawTarget.trim());
    if (cleaned.length === 0) {
      return null;
    }
    if (!HAS_CJK_RE.test(cleaned)) {
      return cleaned;
    }
    const compactKey = normWeGameKey(cleaned).replace(/\s+/g, "");
    return this.instillsByZh.get(compactKey) ?? this.passivesByZh.get(compactKey) ?? null;
  }

  private translateSpacedInstill(foldedKey: string, rawRichText?: string): string | null {
    const m = ALLOCATES_SPACED_RE.exec(foldedKey);
    const rawTarget = m?.[1];
    if (rawTarget === undefined) {
      return null;
    }
    const byLink = resolvePassiveNameFromRichLinks(rawRichText, this.passivesByStringId);
    if (byLink !== null) {
      return `Allocates ${byLink}`;
    }
    if (this.instillsByZh.size === 0) {
      return null;
    }
    const cleaned = stripPassiveWrappersLinear(rawTarget.trim());
    if (cleaned.length === 0 || !HAS_CJK_RE.test(cleaned)) {
      return null;
    }
    const enNotable = this.instillsByZh.get(normWeGameKey(cleaned).replace(/\s+/g, ""));
    return enNotable !== undefined ? `Allocates ${enNotable}` : null;
  }

  private translateAllocatedPassive(foldedKey: string, rawRichText?: string): string | null {
    const m = ALLOCATES_PASSIVE_RE.exec(foldedKey);
    const rawTarget = m?.[1];
    if (rawTarget === undefined) {
      return null;
    }
    const enPassive = this.lookupPassiveName(rawTarget, rawRichText);
    return enPassive !== null ? `Allocates ${enPassive}` : null;
  }

  private translateFromNothing(foldedKey: string, rawRichText?: string): string | null {
    const rawKeystone = extractFromNothingKeystoneLinear(foldedKey);
    if (rawKeystone === null) {
      return null;
    }
    const enKeystone = this.lookupPassiveName(rawKeystone, rawRichText);
    if (enKeystone === null) {
      return null;
    }
    return `Passives in Radius of ${enKeystone} can be Allocated without being connected to your tree`;
  }

  private translateConqueredNotable(foldedKey: string, rawRichText?: string): string | null {
    const rawTarget = extractConqueredNotableTargetLinear(foldedKey);
    if (rawTarget === null) return null;
    const enNotable =
      resolveAbyssalNotableEn(rawTarget, rawRichText) ??
      this.lookupPassiveName(rawTarget, rawRichText);
    return enNotable !== null ? `One Conquered Notable Passive Skill becomes ${enNotable}` : null;
  }

  private translateSpecificSkillLevel(foldedKey: string): string | null {
    const mAfter = SKILL_LEVEL_AFTER_RE.exec(foldedKey);
    const mBefore = mAfter === null ? SKILL_LEVEL_BEFORE_RE.exec(foldedKey) : null;
    const rawSkill = mAfter?.[1] ?? mBefore?.[2];
    const rawDelta = mAfter?.[2] ?? mBefore?.[1];
    if (rawSkill === undefined || rawDelta === undefined) {
      return null;
    }
    const skillName = rawSkill.trim();
    if (skillName.length === 0) {
      return null;
    }
    const active = this.translateGem(skillName, false);
    if (active.candidate !== null) {
      return `${signVal(rawDelta)} to Level of all ${active.candidate.name} Skills`;
    }
    const sup = this.translateGem(skillName, true);
    if (sup.candidate !== null) {
      return `${signVal(rawDelta)} to Level of all ${sup.candidate.name} Skills`;
    }
    return null;
  }

  translateMultilineStat(joinedRawLines: string): {
    readonly translated: string;
    readonly matched: boolean;
  } {
    if (!joinedRawLines.includes("\n")) {
      return this.translateStatLine(joinedRawLines);
    }
    const rawLines = joinedRawLines
      .replaceAll("\r\n", "\n")
      .replaceAll("\r", "\n")
      .split("\n")
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0);
    if (rawLines.length < 2) {
      return { translated: joinedRawLines, matched: false };
    }
    const splitLines = rawLines.map((ln) => splitLeadingModTags(ln));
    const sharedTags = splitLines[0]?.tags ?? "";
    const compatibleTags = splitLines.every((s) => s.tags === sharedTags || s.tags.length === 0);
    if (!compatibleTags) {
      return { translated: joinedRawLines, matched: false };
    }
    const cleanedLines = splitLines.map((s) => cleanWeGameText(s.body).trim()).filter(Boolean);
    if (cleanedLines.length < 2) {
      return { translated: joinedRawLines, matched: false };
    }
    const joinedCleaned = cleanedLines.join("\n");
    if (!HAS_CJK_RE.test(joinedCleaned)) {
      return { translated: joinedRawLines, matched: false };
    }
    const foldedLines = cleanedLines.map((ln) => normWeGameKey(ln));
    if (foldedLines.length === 2) {
      const fromNothingHit = this.translateFromNothing(
        `${foldedLines[0] ?? ""}${foldedLines[1] ?? ""}`,
        splitLines.map((s) => s.body).join(""),
      );
      if (fromNothingHit !== null) {
        return { translated: `${sharedTags}${fromNothingHit}`, matched: true };
      }
    }
    const tmplHit = this.statTemplates.translate(foldedLines.join("\n"));
    if (tmplHit !== null) {
      const normalizedHit = tmplHit.replace(
        "can be Allocated\nwithout being connected to your tree",
        "can be Allocated without being connected to your tree",
      );
      const tagged = normalizedHit
        .split("\n")
        .map((ln) => `${sharedTags}${ln.trim()}`)
        .join("\n");
      return { translated: tagged, matched: true };
    }
    return { translated: `${sharedTags}${joinedCleaned}`, matched: false };
  }

  private translateStatLineInternal(
    rawLine: string,
    depth: number,
  ): { readonly translated: string; readonly matched: boolean } {
    const { tags, body } = splitLeadingModTags(rawLine);
    const cleaned = cleanWeGameText(body);
    if (cleaned.length === 0) {
      return { translated: tags, matched: true };
    }
    if (!HAS_CJK_RE.test(cleaned)) {
      return { translated: `${tags}${cleaned}`, matched: true };
    }
    const key = normWeGameKey(cleaned);
    const exact = this.statsExact.get(key);
    if (exact !== undefined) {
      return { translated: `${tags}${exact}`, matched: true };
    }
    const fromNothingHit = this.translateFromNothing(key, body);
    if (fromNothingHit !== null) {
      return { translated: `${tags}${fromNothingHit}`, matched: true };
    }
    const conqueredNotableHit = this.translateConqueredNotable(key, body);
    if (conqueredNotableHit !== null) {
      return { translated: `${tags}${conqueredNotableHit}`, matched: true };
    }
    // Tencent CN anoints arrive as `配置 <CN notable>` (spaced); check SSOT PoE2 instills
    // before unspaced TW `stats.json` entries so the 3 CN/TW homonyms stay accurate for both locales.
    const spacedInstillHit = this.translateSpacedInstill(key, body);
    if (spacedInstillHit !== null) {
      return { translated: `${tags}${spacedInstillHit}`, matched: true };
    }
    const patternHit = matchBuiltinStatPattern(key);
    if (patternHit !== null) {
      return { translated: `${tags}${patternHit}`, matched: true };
    }
    const tmplHit = this.statTemplates.translate(key);
    if (tmplHit !== null) {
      return { translated: `${tags}${tmplHit}`, matched: true };
    }
    const allocatedHit = this.translateAllocatedPassive(key, body);
    if (allocatedHit !== null) {
      return { translated: `${tags}${allocatedHit}`, matched: true };
    }
    const gemLevelHit = this.translateSpecificSkillLevel(key);
    if (gemLevelHit !== null) {
      return { translated: `${tags}${gemLevelHit}`, matched: true };
    }
    const compoundHit = translateCompoundPrefixedStat(
      key,
      (inner, nextDepth) => this.translateStatLineInternal(inner, nextDepth),
      depth,
    );
    if (compoundHit !== null) {
      return { translated: `${tags}${compoundHit}`, matched: true };
    }
    return { translated: `${tags}${cleaned}`, matched: false };
  }

  translateStatLine(rawLine: string): { readonly translated: string; readonly matched: boolean } {
    return this.translateStatLineInternal(rawLine, 0);
  }

  translatePassiveName(rawName: string): string | null {
    return this.lookupPassiveName(rawName);
  }

  formatQualityLine(rawName: string, rawVal: string): string | null {
    return formatWeGameQualityLine(rawName, rawVal);
  }
}
