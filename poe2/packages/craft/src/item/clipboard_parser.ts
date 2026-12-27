// SPDX-License-Identifier: GPL-3.0-only
/**
 * Unified Trilingual (EN / TW / CN) PoE2 1.0 `ItemDocument` & Ctrl+C / Ctrl+Alt+C clipboard parser.
 * Supports equipment, jewels, flasks, charms, waystones, tablets, relics,
 * WeGame/CN spaced headers (`稀 有 度:`, `物 品 类 别:`), `Grants Skill`, `— Unscalable Value`,
 * inline `(lo-hi)` numeric ranges, flavor-text stripping, and multi-item clipboard splitting.
 * Pure isomorphic module (0 node:* imports).
 */

import { escapeRegExp, stripRichLinks } from "@pob4agents/core";
import { classifyImmutableItemFlagLine } from "@pob4agents/game-data";
import { classifyItemCategory } from "../catalog/base_catalog.js";
import type { CraftDataStore } from "../catalog/data_store.js";
import type { AffixSide, CraftRealm, ItemCategory, ItemRarity, ModDomain } from "../types.js";
import {
  detectRealmHint,
  extractBounds,
  extractInlineRanges,
  extractValues,
  type GrantedSkillMeta,
  type InlineNumericRange,
  type InlineRangeExtractResult,
  isFlavorTextSection,
  isUsageNoteLine,
  isWaystoneClassOrBase,
  looksLikeStatLine,
  type MutableHeaderMeta,
  parseCatalystTag,
  parseCtrlAltModHeader,
  parseGrantedSkillLine,
  stripUnscalableMarker,
  tryConsumeMetaLine,
} from "./clipboard_meta.js";

export type { GrantedSkillMeta, InlineNumericRange, InlineRangeExtractResult };
export { extractBounds, extractInlineRanges, extractValues, looksLikeStatLine, parseCatalystTag };

const POE1_ILLEGAL_LINE_RE =
  /prefixes cannot be changed|suffixes cannot be changed|can have up to 3 crafted modifiers|cannot roll attack modifiers|cannot roll caster modifiers|前缀无法被改变|后缀无法被改变|最多可以有\s*3\s*个工艺词缀/i;
const ITEM_START_HEADER_RE =
  /^\s*(?:Item\s+Class\s*:|物\s*品\s*(?:类\s*别|類\s*別|种\s*类|種\s*類)\s*[:：]|Rarity\s*:|稀\s*有\s*度\s*[:：])/i;
const USES_REMAINING_RE =
  /^(?:uses\s*remaining|剩余使用次数|剩餘使用次數|使用剩余次数|使用剩餘次數)\s*[:：]\s*(\d+)/i;

export interface ParsedModLine {
  readonly rawLine: string;
  readonly cleanText: string;
  readonly inlineRanges: readonly InlineNumericRange[];
  readonly unscalable: boolean;
  readonly sideHint: AffixSide | null;
  readonly nameHint: string | null;
  readonly tierHint: number | null;
}

export interface ItemDocument {
  readonly rawText: string;
  readonly realmHint: CraftRealm;
  readonly itemClass: string | null;
  readonly itemCategory: ItemCategory;
  readonly rarity: ItemRarity;
  readonly itemName: string;
  readonly baseRaw: string;
  readonly headerNames: readonly string[];
  readonly ilvl: number;
  readonly quality: number;
  readonly catalystTag: string | null;
  readonly usesRemaining: number | null;
  readonly waystoneTier: number | null;
  readonly revivesAvailable: number | null;
  readonly corrupted: boolean;
  readonly sanctified: boolean;
  readonly mirrored: boolean;
  readonly unidentified: boolean;
  readonly implicits: readonly string[];
  readonly grantedSkills: readonly GrantedSkillMeta[];
  readonly flavorText: readonly string[];
  readonly rawModLines: readonly ParsedModLine[];
  readonly legalityIssues: readonly string[];
}

export function cleanRichMarkup(text: string): string {
  return stripRichLinks(text);
}

function isPobMetaTagBody(text: string, bodyStart: number, bodyEnd: number): boolean {
  const len = bodyEnd - bodyStart;
  if (len === 0) {
    return false;
  }
  if (len === 6 || len === 7 || len === 10) {
    const lower = text.slice(bodyStart, bodyEnd).toLowerCase();
    if (
      lower === "custom" ||
      lower === "prefix" ||
      lower === "suffix" ||
      lower === "mutated" ||
      lower === "unscalable"
    ) {
      return true;
    }
  }
  if (len > 5) {
    const p5 = text.slice(bodyStart, bodyStart + 5).toLowerCase();
    if (p5 === "tags:") {
      return true;
    }
  }
  if (len > 6) {
    const p6 = text.slice(bodyStart, bodyStart + 6).toLowerCase();
    if (p6 === "range:") {
      return true;
    }
  }
  if (len > 8) {
    const p8 = text.slice(bodyStart, bodyStart + 8).toLowerCase();
    if (p8 === "variant:") {
      return true;
    }
  }
  return false;
}

/**
 * Strip PoB metadata tags (`{mutated}`, `{unscalable}`, `{custom}`, `{range:...}`,
 * `{tags:...}`, `{variant:...}`) in strict O(n) time via forward-only index scanning
 * (zero regex backtracking on repeated unclosed `{range:` / `{{range:` payloads).
 */
function stripPobMetaTags(text: string): string {
  const firstOpen = text.indexOf("{");
  if (firstOpen === -1) {
    return text;
  }
  let nextClose = text.indexOf("}", firstOpen + 1);
  if (nextClose === -1) {
    return text;
  }

  const out: string[] = [];
  let copyFrom = 0;
  let scan = firstOpen;

  while (scan !== -1) {
    if (nextClose <= scan) {
      nextClose = text.indexOf("}", scan + 1);
      if (nextClose === -1) {
        break;
      }
    }
    if (isPobMetaTagBody(text, scan + 1, nextClose)) {
      if (scan > copyFrom) {
        out.push(text.slice(copyFrom, scan));
      }
      copyFrom = nextClose + 1;
      scan = text.indexOf("{", copyFrom);
    } else {
      scan = text.indexOf("{", scan + 1);
    }
  }

  if (copyFrom === 0) {
    return text;
  }
  if (copyFrom < text.length) {
    out.push(text.slice(copyFrom));
  }
  return out.join("");
}

function stripTagCaseInsensitive(
  text: string,
  tag: string,
): { readonly text: string; readonly matched: boolean } {
  const re = new RegExp(escapeRegExp(tag), "gi");
  if (!re.test(text)) {
    return { text, matched: false };
  }
  return { text: text.replace(re, "").trim(), matched: true };
}

export interface StrippedDomainMod {
  readonly cleanedText: string;
  readonly domain: ModDomain;
  readonly sideHint: AffixSide | null;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
  readonly unscalable: boolean;
}

const DOMAIN_TAGS: ReadonlyArray<readonly [string, ModDomain]> = [
  ["{implicit}", "implicit"],
  ["(implicit)", "implicit"],
  ["（implicit）", "implicit"],
  ["(基底)", "implicit"],
  ["（基底）", "implicit"],
  ["(固定词缀)", "implicit"],
  ["（固定词缀）", "implicit"],
  ["(固定詞綴)", "implicit"],
  ["（固定詞綴）", "implicit"],
  ["{enchant}", "enchant"],
  ["(enchant)", "enchant"],
  ["(附魔)", "enchant"],
  ["（附魔）", "enchant"],
  ["{rune}", "rune"],
  ["(rune)", "rune"],
  ["(符文)", "rune"],
  ["（符文）", "rune"],
];

export function detectDomainAndStrip(rawLine: string): StrippedDomainMod {
  const unscalRes = stripUnscalableMarker(cleanRichMarkup(rawLine).trim());
  let s = unscalRes.text;
  const unscalable = unscalRes.unscalable;
  let fractured = false;
  let isCrafted = false;
  let isDesecrated = false;
  let sideHint: AffixSide | null = null;
  let domain: ModDomain = "explicit";

  const prefixTag = stripTagCaseInsensitive(s, "{prefix}");
  if (prefixTag.matched) {
    sideHint = "prefix";
    s = prefixTag.text;
  }
  const suffixTag = stripTagCaseInsensitive(s, "{suffix}");
  if (suffixTag.matched) {
    sideHint = "suffix";
    s = suffixTag.text;
  }

  for (const tag of ["{fractured}", "(fractured)", "(破裂)", "（破裂）", "(分裂)", "（分裂）"]) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      fractured = true;
      s = r.text;
    }
  }
  for (const tag of ["{crafted}", "(crafted)", "(工艺)", "（工艺）", "(工藝)", "（工藝）"]) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      isCrafted = true;
      s = r.text;
    }
  }
  for (const tag of [
    "{desecrated}",
    "(desecrated)",
    "(亵渎)",
    "（亵渎）",
    "(褻瀆)",
    "（褻瀆）",
    "(渎灵)",
    "（渎灵）",
    "(瀆靈)",
    "（瀆靈）",
  ]) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      isDesecrated = true;
      domain = "desecrated";
      s = r.text;
    }
  }

  for (const [tag, dom] of DOMAIN_TAGS) {
    const r = stripTagCaseInsensitive(s, tag);
    if (r.matched) {
      domain = dom;
      s = r.text;
    }
  }

  if (fractured && domain === "explicit") {
    domain = "fractured";
  } else if (isCrafted && domain === "explicit") {
    domain = "crafted";
  }
  s = stripPobMetaTags(s).trim();
  if (parseGrantedSkillLine(s) !== null) {
    domain = "implicit";
  }
  const rangeRes = extractInlineRanges(s);
  return {
    cleanedText: rangeRes.cleanText,
    domain,
    sideHint,
    fractured,
    isCrafted,
    isDesecrated,
    unscalable,
  };
}

/**
 * Split multi-item clipboard payloads cleanly without breaking internal `--------` sections.
 * Recognizes new item boundaries at `Item Class:` / `物 品 类 别:` / `Rarity:` / `稀 有 度:`
 * once we have already seen content from a previous item.
 */
export function splitClipboardItems(rawText: string): string[] {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const lines = trimmed.split(/\r?\n/);
  const chunks: string[][] = [];
  let current: string[] = [];
  let currentHasSeparatorOrMod = false;
  let currentHasRarity = false;

  for (const line of lines) {
    const clean = line.trim();
    const isItemClass =
      /^(?:Item\s+Class\s*:|物\s*品\s*(?:类\s*别|類\s*別|种\s*类|種\s*類)\s*[:：])/i.test(clean);
    const isRarity = /^(?:Rarity\s*:|稀\s*有\s*度\s*[:：])/i.test(clean);

    const startsNewItem =
      current.length > 0 &&
      ((isItemClass && (currentHasRarity || currentHasSeparatorOrMod)) ||
        (isRarity && currentHasRarity));

    if (startsNewItem) {
      const joined = current.join("\n").trim();
      if (joined.length > 0) {
        chunks.push(current);
      }
      current = [line];
      currentHasSeparatorOrMod = false;
      currentHasRarity = isRarity;
      continue;
    }

    current.push(line);
    if (isRarity) {
      currentHasRarity = true;
    } else if (/^-{4,}\s*$/.test(clean)) {
      currentHasSeparatorOrMod = true;
    } else if (clean.length > 0 && !ITEM_START_HEADER_RE.test(clean)) {
      currentHasSeparatorOrMod = true;
    }
  }

  if (current.length > 0) {
    const joined = current.join("\n").trim();
    if (joined.length > 0) {
      chunks.push(current);
    }
  }
  return chunks.map((c) => c.join("\n").trim()).filter((c) => c.length > 0);
}

function resolveDocCategory(meta: MutableHeaderMeta, baseRaw: string): ItemCategory {
  const baseCat = classifyItemCategory("", meta.itemClass ?? undefined);
  if (
    baseCat === "unknown" &&
    (meta.waystoneTier !== null || isWaystoneClassOrBase(meta.itemClass, baseRaw))
  ) {
    return "waystone";
  }
  return baseCat;
}

interface ParseDocState {
  readonly meta: MutableHeaderMeta;
  usesRemaining: number | null;
  corrupted: boolean;
  sanctified: boolean;
  mirrored: boolean;
  unidentified: boolean;
  readonly headerNames: string[];
  readonly implicits: string[];
  readonly grantedSkills: GrantedSkillMeta[];
  readonly rawModLines: ParsedModLine[];
  readonly legalityIssues: string[];
  pendingSide: AffixSide | null;
  pendingName: string | null;
  pendingTier: number | null;
}

function resetPendingHints(st: ParseDocState): void {
  st.pendingSide = null;
  st.pendingName = null;
  st.pendingTier = null;
}

function consumeSectionLine(
  cleanLn: string,
  secIdx: number,
  st: ParseDocState,
  store: CraftDataStore | undefined,
  ilvlOverride: number | undefined,
): boolean {
  const { meta } = st;
  if (meta.inFlavorText) {
    meta.flavorText.push(cleanLn);
    return false;
  }
  const ctrlHdr = parseCtrlAltModHeader(cleanLn);
  if (ctrlHdr !== null) {
    meta.inHeader = false;
    st.pendingSide = ctrlHdr.side === "none" ? null : ctrlHdr.side;
    st.pendingName = ctrlHdr.name;
    st.pendingTier = ctrlHdr.tier;
    return false;
  }
  if (POE1_ILLEGAL_LINE_RE.test(cleanLn)) {
    meta.inHeader = false;
    st.legalityIssues.push(`检测到 PoE1 工艺台元词缀（PoE2 不存在）: ${cleanLn}`);
    return false;
  }
  const immutableFlag = classifyImmutableItemFlagLine(cleanLn);
  if (immutableFlag === "corrupted" || immutableFlag === "twice corrupted") {
    meta.inHeader = false;
    st.corrupted = true;
    return false;
  }
  if (immutableFlag === "sanctified") {
    meta.inHeader = false;
    st.sanctified = true;
    return false;
  }
  if (immutableFlag === "mirrored") {
    meta.inHeader = false;
    st.mirrored = true;
    return false;
  }
  const normLow = cleanLn.toLowerCase().replace(/\s+/g, " ");
  if (normLow === "unidentified" || normLow === "未鉴定" || normLow === "未鑑定") {
    meta.inHeader = false;
    st.unidentified = true;
    return false;
  }
  const usesMatch = USES_REMAINING_RE.exec(cleanLn);
  if (usesMatch !== null) {
    meta.inHeader = false;
    st.usesRemaining = Number(usesMatch[1]);
    return false;
  }
  if (isUsageNoteLine(cleanLn)) {
    meta.inHeader = false;
    meta.flavorText.push(cleanLn);
    return false;
  }
  const granted = parseGrantedSkillLine(cleanLn);
  if (granted !== null) {
    meta.inHeader = false;
    st.grantedSkills.push(granted);
    if (meta.inPobImplicits > 0) {
      meta.inPobImplicits -= 1;
      st.implicits.push(cleanLn);
    }
    resetPendingHints(st);
    return false;
  }
  if (tryConsumeMetaLine(cleanLn, meta, ilvlOverride)) {
    return false;
  }

  if (meta.inHeader && secIdx === 0 && meta.inPobImplicits === 0) {
    if (cleanLn.startsWith("{") || cleanLn.startsWith("+") || cleanLn.startsWith("-")) {
      meta.inHeader = false;
    } else if (
      st.headerNames.length > 0 &&
      !isWaystoneClassOrBase(meta.itemClass, cleanLn) &&
      looksLikeStatLine(cleanLn)
    ) {
      meta.inHeader = false;
    } else {
      st.headerNames.push(cleanLn);
      const maxHdr = meta.rarity === "NORMAL" ? 1 : 2;
      if (st.headerNames.length >= maxHdr) {
        meta.inHeader = false;
      } else if (meta.rarity === "MAGIC" && st.headerNames.length === 1 && store !== undefined) {
        if (store.l10n.lookupExactBase(cleanLn) !== null) {
          meta.inHeader = false;
        }
      }
      return false;
    }
  }

  if (meta.inPobImplicits > 0) {
    meta.inPobImplicits -= 1;
    st.implicits.push(cleanLn);
    return false;
  }

  const unscal = stripUnscalableMarker(cleanLn);
  const rangeRes = extractInlineRanges(unscal.text);
  const strippedDom = detectDomainAndStrip(cleanLn);
  st.rawModLines.push({
    rawLine: cleanLn,
    cleanText: strippedDom.cleanedText,
    inlineRanges: rangeRes.inlineRanges,
    unscalable: strippedDom.unscalable || unscal.unscalable,
    sideHint: st.pendingSide ?? strippedDom.sideHint,
    nameHint: st.pendingName,
    tierHint: st.pendingTier,
  });
  const isExplicit =
    strippedDom.domain !== "implicit" &&
    strippedDom.domain !== "enchant" &&
    strippedDom.domain !== "rune" &&
    st.pendingSide !== "implicit" &&
    st.pendingSide !== "enchant" &&
    st.pendingSide !== "rune";
  resetPendingHints(st);
  return isExplicit;
}

export function parseItemDocument(
  rawText: string,
  store?: CraftDataStore,
  ilvlOverride?: number,
): ItemDocument {
  const st: ParseDocState = {
    meta: {
      rarity: "RARE",
      itemClass: null,
      ilvl: ilvlOverride ?? 82,
      quality: 0,
      catalystTag: null,
      waystoneTier: null,
      revivesAvailable: null,
      inPobImplicits: 0,
      inHeader: true,
      inFlavorText: false,
      flavorText: [],
    },
    usesRemaining: null,
    corrupted: false,
    sanctified: false,
    mirrored: false,
    unidentified: false,
    headerNames: [],
    implicits: [],
    grantedSkills: [],
    rawModLines: [],
    legalityIssues: [],
    pendingSide: null,
    pendingName: null,
    pendingTier: null,
  };

  const sections = rawText
    .trim()
    .split(/^-{4,}\s*$/m)
    .map((sec) =>
      sec
        .split(/\r?\n/)
        .map((ln) => cleanRichMarkup(ln).trim())
        .filter((ln) => ln.length > 0),
    )
    .filter((sec) => sec.length > 0);

  let seenExplicitSection = false;
  for (let secIdx = 0; secIdx < sections.length; secIdx += 1) {
    const sec = sections[secIdx];
    if (sec === undefined) continue;
    if (secIdx > 0) {
      st.meta.inHeader = false;
      st.meta.inFlavorText = false;
    }

    const curBase =
      st.headerNames.length >= 2 ? (st.headerNames[1] ?? "") : (st.headerNames[0] ?? "");
    const curCat = resolveDocCategory(st.meta, curBase);
    if (
      secIdx > 0 &&
      sec.every(
        (ln) =>
          classifyImmutableItemFlagLine(ln) === null &&
          !USES_REMAINING_RE.test(ln) &&
          !POE1_ILLEGAL_LINE_RE.test(ln),
      ) &&
      isFlavorTextSection(sec, st.meta.rarity, curCat, seenExplicitSection)
    ) {
      st.meta.flavorText.push(...sec);
      continue;
    }

    let sectionHasExplicitMod = false;
    for (const cleanLn of sec) {
      if (consumeSectionLine(cleanLn, secIdx, st, store, ilvlOverride)) {
        sectionHasExplicitMod = true;
      }
    }
    if (sectionHasExplicitMod) {
      seenExplicitSection = true;
    }
  }

  const itemName = st.headerNames[0] ?? "";
  const baseRaw =
    st.headerNames.length >= 2 ? (st.headerNames[1] ?? "") : (st.headerNames[0] ?? "");
  const realmHint = detectRealmHint(rawText);
  const itemCategory = resolveDocCategory(st.meta, baseRaw);

  return {
    rawText,
    realmHint,
    itemClass: st.meta.itemClass,
    itemCategory,
    rarity: st.meta.rarity,
    itemName,
    baseRaw,
    headerNames: st.headerNames,
    ilvl: st.meta.ilvl,
    quality: st.meta.quality,
    catalystTag: st.meta.catalystTag,
    usesRemaining: st.usesRemaining,
    waystoneTier: st.meta.waystoneTier,
    revivesAvailable: st.meta.revivesAvailable,
    corrupted: st.corrupted,
    sanctified: st.sanctified,
    mirrored: st.mirrored,
    unidentified: st.unidentified,
    implicits: st.implicits,
    grantedSkills: st.grantedSkills,
    flavorText: st.meta.flavorText,
    rawModLines: st.rawModLines,
    legalityIssues: st.legalityIssues,
  };
}

export function parseItemDocuments(
  rawText: string,
  store?: CraftDataStore,
  ilvlOverride?: number,
): ItemDocument[] {
  return splitClipboardItems(rawText).map((chunk) => parseItemDocument(chunk, store, ilvlOverride));
}
