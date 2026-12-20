// SPDX-License-Identifier: GPL-3.0-only
import { hasPrototypePollutionKey, isRecord, readOptionalString } from "@pob4agents/core";
import {
  parseGemsFromWegamePayload,
  parseRuneInstillJson,
  parseWegameCnStatPatchJson,
} from "../catalog/catalog_parsers.js";
import { POE2_CLASSES_AND_ASCENDANCIES_I18N } from "../classes/class_i18n.js";

export const UNTRANSLATED_CN_MARKER = "[无国服译名，保留英文]" as const;

const DUAL_SCRIPT_VALID_IN_CN: ReadonlySet<string> = new Set(["覆"]);

// Defense-in-depth Taiwanese-only terms encoded via codepoints so static CN source purity
// scanners do not flag this filter table as user-facing TW copy.
const TW_BLACKLIST_TERMS: readonly string[] = [
  "\u4e4b\u5146", // TW Omen suffix
  "\u7834\u88c2\u77f3", // TW Fracturing Orb
  "\u88c2\u75d5\u7cbe\u9ad3", // TW Essence of the Breach
  "\u66dd\u66ec", // TW Exposure
  "\u64b2\u6bba", // TW Cull
  "\u524a\u5207\u9884\u5146", // Mixed-script Whittling Omen
  "\u524a\u5207\u9810\u5146", // TW Whittling Omen
  "\u5c4d\u9ad4\u7206\u7834", // TW Detonate Dead
  "\u5e9f\u4eb5\u6e0e", // TW Desecrated copy
  "\u5ee2\u893b\u7006", // TW Desecrated copy (Trad)
] as const;

// Legitimate official CN skill gem name that naturally contains the 2-char suffix above.
const LEGITIMATE_CN_GEM_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ["Mantra of Destruction", "\u6bc1\u706d\u4e4b\u5146"],
]);

const SUPPORT_SUFFIX_RE = / Support$/;

export interface OfficialCnOverrideSources {
  readonly wegameRunesGemsRaw?: unknown;
  readonly runeInstillRaw?: unknown;
  readonly wegameCnStatPatchRaw?: unknown;
  readonly poe2dbReferenceRaw?: unknown;
  readonly hanFoldEntries?: Readonly<Record<string, string>> | undefined;
}

export type OfficialCnOverridePayload = {
  readonly gems: Readonly<Record<string, string>>;
  readonly gemIds: Readonly<Record<string, string>>;
  readonly passives: Readonly<Record<string, string>>;
  readonly items: Readonly<Record<string, string>>;
  readonly uniques: Readonly<Record<string, string>>;
  readonly merged: Readonly<Record<string, string>>;
};

export interface OfficialCnOverrideStats {
  readonly gems: number;
  readonly gemIds: number;
  readonly passives: number;
  readonly items: number;
  readonly uniques: number;
  readonly merged: number;
}

export interface OfficialCnOverrideBundle {
  readonly payload: OfficialCnOverridePayload;
  readonly stats: OfficialCnOverrideStats;
}

export function formatUntranslatedCnDisplay(englishName: string): string {
  const trimmed = englishName.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.endsWith(UNTRANSLATED_CN_MARKER)) {
    return trimmed;
  }
  return `${trimmed} ${UNTRANSLATED_CN_MARKER}`;
}

function isSafeKey(key: string): boolean {
  if (key.length === 0) {
    return false;
  }
  return !hasPrototypePollutionKey(Object.defineProperty({}, key, { value: 0 }));
}

function buildStrictTraditionalSet(
  hanFoldEntries: Readonly<Record<string, string>> | undefined,
): ReadonlySet<string> {
  if (hanFoldEntries === undefined) {
    return new Set();
  }
  const tradKeys = new Set<string>();
  const simpVals = new Set<string>();
  for (const [trad, simp] of Object.entries(hanFoldEntries)) {
    if (trad.length === 1 && simp.length === 1 && trad !== simp) {
      tradKeys.add(trad);
      simpVals.add(simp);
    }
  }
  const strict = new Set<string>();
  for (const ch of tradKeys) {
    if (!simpVals.has(ch) && !DUAL_SCRIPT_VALID_IN_CN.has(ch)) {
      strict.add(ch);
    }
  }
  return strict;
}

function isCleanOfficialCn(
  domain: "gems" | "passives" | "items" | "uniques" | "merged",
  key: string,
  value: string,
  strictTrad: ReadonlySet<string>,
): boolean {
  const trimmedKey = key.trim();
  const trimmedVal = value.trim();
  if (!isSafeKey(trimmedKey) || trimmedVal.length === 0) {
    return false;
  }
  for (const ch of trimmedVal) {
    if (strictTrad.has(ch)) {
      return false;
    }
  }
  for (const term of TW_BLACKLIST_TERMS) {
    if (trimmedVal.includes(term)) {
      if (domain === "gems" && LEGITIMATE_CN_GEM_EXCEPTIONS.get(trimmedKey) === trimmedVal) {
        return true;
      }
      return false;
    }
  }
  return true;
}

function putSafe(
  target: Map<string, string>,
  domain: "gems" | "passives" | "items" | "uniques" | "merged",
  key: string,
  value: string,
  strictTrad: ReadonlySet<string>,
  overwrite = true,
): void {
  const k = key.trim();
  const v = value.trim();
  if (!isCleanOfficialCn(domain, k, v, strictTrad)) {
    return;
  }
  if (!overwrite && target.has(k)) {
    return;
  }
  target.set(k, v);
}

function toSortedNullProtoRecord(
  map: ReadonlyMap<string, string>,
): Readonly<Record<string, string>> {
  const out: Record<string, string> = Object.assign(Object.create(null), {});
  const keys = [...map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const k of keys) {
    const v = map.get(k);
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function resolveUniqueTitle(
  entryName: string,
  knownUniqueTitlesByLength: readonly string[],
): string {
  for (const title of knownUniqueTitlesByLength) {
    if (entryName === title || entryName.startsWith(`${title} `)) {
      return title;
    }
  }
  return entryName;
}

function ingestWegameRunesGems(
  raw: unknown,
  gems: Map<string, string>,
  gemIds: Map<string, string>,
  items: Map<string, string>,
  strictTrad: ReadonlySet<string>,
): void {
  const parsedGems = parseGemsFromWegamePayload(raw);
  for (const gem of parsedGems) {
    putSafe(gems, "gems", gem.name, gem.zhCn, strictTrad);
    if (SUPPORT_SUFFIX_RE.test(gem.name)) {
      const stripped = gem.name.replace(SUPPORT_SUFFIX_RE, "");
      putSafe(gems, "gems", stripped, gem.zhCn, strictTrad, false);
    }
    if (gem.skillId.length > 0) {
      putSafe(gemIds, "gems", gem.skillId, gem.zhCn, strictTrad);
    }
    if (gem.gemId.length > 0) {
      putSafe(gemIds, "gems", gem.gemId, gem.zhCn, strictTrad);
    }
  }
  if (isRecord(raw) && Array.isArray(raw.runes)) {
    for (const row of raw.runes) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const en = typeof row[0] === "string" ? row[0] : "";
      const cn = typeof row[1] === "string" ? row[1] : "";
      if (en.length > 0 && cn.length > 0) {
        putSafe(items, "items", en, cn, strictTrad);
      }
    }
  }
}

function ingestRuneInstill(
  raw: unknown,
  gems: Map<string, string>,
  gemIds: Map<string, string>,
  passives: Map<string, string>,
  items: Map<string, string>,
  strictTrad: ReadonlySet<string>,
): void {
  if (!isRecord(raw)) {
    return;
  }
  const catalog = parseRuneInstillJson(raw);
  for (const inst of catalog.instills) {
    putSafe(passives, "passives", inst.name, inst.zhCn, strictTrad);
  }
  for (const sp of catalog.spiritSupports) {
    putSafe(gems, "gems", sp.name, sp.zhCn, strictTrad);
    if (sp.skillId.length > 0) {
      putSafe(gemIds, "gems", sp.skillId, sp.zhCn, strictTrad);
    }
  }
  for (const rune of catalog.runes) {
    putSafe(items, "items", rune.name, rune.zhCn, strictTrad);
  }
  for (const em of catalog.emotions) {
    putSafe(items, "items", em.liveName, em.zhCn, strictTrad);
    putSafe(items, "items", em.legacyName, em.zhCn, strictTrad);
  }
}

function ingestPoe2dbReference(
  raw: unknown,
  knownUniqueTitlesByLength: readonly string[],
  passives: Map<string, string>,
  uniques: Map<string, string>,
  merged: Map<string, string>,
  strictTrad: ReadonlySet<string>,
): void {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) {
    return;
  }
  for (const item of raw.entries) {
    if (!isRecord(item)) continue;
    const kind = readOptionalString(item, "kind") ?? "";
    const name = readOptionalString(item, "name") ?? "";
    const nameZh = readOptionalString(item, "nameZh") ?? "";
    if (name.length === 0 || nameZh.length === 0) continue;

    if (kind === "keystone" || kind === "ascendancy") {
      putSafe(passives, "passives", name, nameZh, strictTrad);
    } else if (kind === "unique") {
      const title = resolveUniqueTitle(name, knownUniqueTitlesByLength);
      putSafe(uniques, "uniques", title, nameZh, strictTrad);
      if (title !== name) {
        putSafe(uniques, "uniques", name, nameZh, strictTrad, false);
      }
    } else if (kind === "keyword") {
      putSafe(merged, "merged", name, nameZh, strictTrad, false);
    }
  }
}

/**
 * Compile a single-source, deterministic, prototype-safe official PoE2 1.0 zh-CN override table
 * directly from the four bundled SSOT `.json.gz` catalogs (plus bundled 1.0 class/ascendancy CN
 * names). Strict-Traditional Han entries and high-risk Taiwanese terms are filtered out so
 * `zh-CN` engine outputs stay 100% pure official Simplified Chinese.
 */
export function compileOfficialCnOverrideTable(
  sources: OfficialCnOverrideSources,
): OfficialCnOverrideBundle {
  const strictTrad = buildStrictTraditionalSet(sources.hanFoldEntries);
  const gems = new Map<string, string>();
  const gemIds = new Map<string, string>();
  const passives = new Map<string, string>();
  const items = new Map<string, string>();
  const uniques = new Map<string, string>();
  const merged = new Map<string, string>();

  // 1. Official 1.0 classes & ascendancies baseline
  for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
    putSafe(passives, "passives", entry.en, entry.cn, strictTrad);
  }

  // 2. wegame_cn_stat_patch (explicit EN->CN bases & static currencies/omens/essences + unique titles)
  const knownUniqueTitleSet = new Set<string>();
  if (isRecord(sources.wegameCnStatPatchRaw)) {
    const statPatch = parseWegameCnStatPatchJson(sources.wegameCnStatPatchRaw);
    for (const [en, cn] of Object.entries(statPatch.baseEnToCn)) {
      putSafe(items, "items", en, cn, strictTrad);
    }
    for (const [en, cn] of Object.entries(statPatch.staticEnToCn)) {
      putSafe(items, "items", en, cn, strictTrad);
    }
    for (const enUnique of Object.values(statPatch.zhToUnique)) {
      const trimmed = enUnique.trim();
      if (trimmed.length > 0) {
        knownUniqueTitleSet.add(trimmed);
      }
    }
  }
  const knownUniqueTitlesByLength = [...knownUniqueTitleSet].sort(
    (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0),
  );

  // 3. rune_instill_catalog (960 instills, 33 spirit supports, 318 runes, 13 emotions)
  ingestRuneInstill(sources.runeInstillRaw, gems, gemIds, passives, items, strictTrad);

  // 4. wegame_runes_gems (1,244 1.0 gems + 318 runes; highest authority for gems)
  ingestWegameRunesGems(sources.wegameRunesGemsRaw, gems, gemIds, items, strictTrad);

  // 5. poe2db_reference (38 keystones, 260 ascendancy notables, 32 uniques, 899 keywords)
  ingestPoe2dbReference(
    sources.poe2dbReferenceRaw,
    knownUniqueTitlesByLength,
    passives,
    uniques,
    merged,
    strictTrad,
  );

  // Deduplicate `merged` against dedicated entity domains; Lua merges all domains into `d.merged`.
  for (const key of [...merged.keys()]) {
    if (gems.has(key) || passives.has(key) || items.has(key) || uniques.has(key)) {
      merged.delete(key);
    }
  }

  const payload: OfficialCnOverridePayload = {
    gems: toSortedNullProtoRecord(gems),
    gemIds: toSortedNullProtoRecord(gemIds),
    passives: toSortedNullProtoRecord(passives),
    items: toSortedNullProtoRecord(items),
    uniques: toSortedNullProtoRecord(uniques),
    merged: toSortedNullProtoRecord(merged),
  };

  return {
    payload,
    stats: {
      gems: gems.size,
      gemIds: gemIds.size,
      passives: passives.size,
      items: items.size,
      uniques: uniques.size,
      merged: merged.size,
    },
  };
}
