// SPDX-License-Identifier: GPL-3.0-only
import { echoArg, foldHan, hasCjk, normalizeLookupKey } from "@pob4agents/core";
import { RELIC_BASES, TABLET_BASES, TABLET_UNIQUES } from "@pob4agents/game-data";
import type { Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import {
  type AlignedTrade2MetaItems,
  alignTrade2MetaItems,
  disambiguateCandidatesForRealm,
  hasTraditionalHan,
  safeRecordFromMap,
  TW_DUAL_BASE_CANONICAL,
  TW_DUAL_UNIQUE_CANONICAL,
  type TwDualCanonicalEntry,
} from "./item_localize_align.js";
import { lockSecurableQuery } from "./securable.js";

export { type AlignedTrade2MetaItems, alignTrade2MetaItems, safeRecordFromMap };

export interface Trade2ItemLocalizerSources {
  readonly realm: Trade2Realm;
  readonly intlItemsDoc?: unknown;
  readonly targetItemsDoc?: unknown;
  readonly zhToUnique?: Readonly<Record<string, string>> | undefined;
  readonly zhToBase?: Readonly<Record<string, string>> | undefined;
  readonly enBases?: Readonly<Record<string, string>> | undefined;
  readonly localEnToTargetUnique?: ReadonlyMap<string, string> | undefined;
  readonly localEnToTargetBase?: ReadonlyMap<string, string> | undefined;
}

export interface LocalizedTrade2FieldResult {
  readonly value: string;
  readonly changed: boolean;
  readonly warning?: string | undefined;
  readonly needsLiveMeta: boolean;
}

export interface LocalizedTrade2QueryResult {
  readonly query: Trade2QueryBody;
  readonly changed: boolean;
  readonly warnings: readonly string[];
  readonly needsLiveMeta: boolean;
}

export interface Trade2ItemLocalizer {
  readonly realm: Trade2Realm;
  localizeName(rawName: string): LocalizedTrade2FieldResult;
  localizeType(rawType: string): LocalizedTrade2FieldResult;
  localizeQuery(body: Trade2QueryBody): LocalizedTrade2QueryResult;
}

interface DomainIndex {
  readonly enToTarget: Map<string, string>;
  readonly normEnToCanonicalEn: Map<string, string>;
  readonly zhToEn: Map<string, string>;
  readonly foldedZhToEn: Map<string, string>;
  readonly targetValid: Set<string>;
  readonly targetValidFoldedAmbiguous: Set<string>;
  readonly ambiguousByEn: Map<string, readonly string[]>;
}

function registerEnCanonical(index: DomainIndex, en: string): void {
  const trimmed = en.trim();
  if (trimmed.length === 0) {
    return;
  }
  const norm = normalizeLookupKey(trimmed);
  if (!index.normEnToCanonicalEn.has(norm)) {
    index.normEnToCanonicalEn.set(norm, trimmed);
  }
}

function registerMapping(index: DomainIndex, en: string, target: string, overwrite = false): void {
  const cleanEn = en.trim();
  const cleanTarget = target.trim();
  if (cleanEn.length === 0 || cleanTarget.length === 0) {
    return;
  }
  registerEnCanonical(index, cleanEn);
  if (overwrite || !index.enToTarget.has(cleanEn)) {
    index.enToTarget.set(cleanEn, cleanTarget);
  }
  index.targetValid.add(cleanTarget);
}

function registerZhAlias(
  index: DomainIndex,
  zh: string,
  en: string,
  addToTargetValid: boolean,
): void {
  const cleanZh = zh.trim();
  const cleanEn = en.trim();
  if (cleanZh.length === 0 || cleanEn.length === 0 || !hasCjk(cleanZh)) {
    return;
  }
  if (!index.zhToEn.has(cleanZh)) {
    index.zhToEn.set(cleanZh, cleanEn);
  }
  const folded = foldHan(cleanZh);
  if (!index.foldedZhToEn.has(folded)) {
    index.foldedZhToEn.set(folded, cleanEn);
  }
  if (addToTargetValid) {
    index.targetValid.add(cleanZh);
  }
}

function buildDomainIndex(params: {
  readonly realm: Trade2Realm;
  readonly alignedEnToLocal: ReadonlyMap<string, string>;
  readonly alignedAliases: ReadonlyMap<string, readonly string[]>;
  readonly intlValid: ReadonlySet<string>;
  readonly liveTargetValid: ReadonlySet<string>;
  readonly triRealmEntries: ReadonlyArray<{
    readonly intl: string;
    readonly tw: string;
    readonly cn: string;
    readonly aliases?: readonly string[] | undefined;
  }>;
  readonly twCanonicalOverrides?: ReadonlyMap<string, TwDualCanonicalEntry> | undefined;
  readonly localEnToTarget?: ReadonlyMap<string, string> | undefined;
  readonly zhToEnRecord?: Readonly<Record<string, string>> | undefined;
  readonly extraCanonicalEn?: readonly string[] | undefined;
}): DomainIndex {
  const index: DomainIndex = {
    enToTarget: new Map(),
    normEnToCanonicalEn: new Map(),
    zhToEn: new Map(),
    foldedZhToEn: new Map(),
    targetValid: new Set(params.liveTargetValid),
    targetValidFoldedAmbiguous: new Set(),
    ambiguousByEn: new Map(),
  };

  for (const en of params.intlValid) {
    registerEnCanonical(index, en);
  }
  for (const en of params.extraCanonicalEn ?? []) {
    registerEnCanonical(index, en);
  }

  // Priority 1: Trade2 /api/trade2/data/items aligned pairs (preserving all observed aliases).
  for (const [en, loc] of params.alignedEnToLocal) {
    registerMapping(index, en, loc, true);
    if (hasCjk(loc)) {
      index.zhToEn.set(loc, en);
      index.foldedZhToEn.set(foldHan(loc), en);
    }
  }
  for (const [en, aliasList] of params.alignedAliases) {
    for (const loc of aliasList) {
      registerZhAlias(index, loc, en, params.realm !== "intl");
    }
  }

  // Priority 2: Authoritative tri-realm Tablet/Relic dictionary.
  for (const row of params.triRealmEntries) {
    registerMapping(index, row.intl, row[params.realm], false);
    for (const alias of [row.tw, row.cn, ...(row.aliases ?? [])]) {
      const clean = alias.trim();
      if (clean.length === 0) {
        continue;
      }
      if (hasCjk(clean)) {
        registerZhAlias(index, clean, row.intl, false);
      } else {
        const norm = normalizeLookupKey(clean);
        if (!index.normEnToCanonicalEn.has(norm)) {
          index.normEnToCanonicalEn.set(norm, row.intl);
        }
      }
    }
  }

  // Priority 3: Optional local engine l10n (`Data/poe2/zh-r{TW,CN}`).
  if (params.localEnToTarget !== undefined) {
    for (const [en, loc] of params.localEnToTarget) {
      if (en.trim().length > 0 && loc.trim().length > 0) {
        registerMapping(index, en, loc, false);
        registerZhAlias(index, loc, en, false);
      }
    }
  }

  // Priority 3.5: Known dual-TW canonical pairs (register all TW aliases bidirectionally).
  if (params.twCanonicalOverrides !== undefined) {
    for (const [en, entry] of params.twCanonicalOverrides) {
      registerEnCanonical(index, en);
      registerZhAlias(index, entry.canonicalTw, en, params.realm === "tw");
      for (const alias of entry.aliasesTw) {
        registerZhAlias(index, alias, en, params.realm === "tw");
      }
    }
  }

  // Priority 4: Bundled SSOT zh -> en dictionaries (`wegame_cn_stat_patch` / `poe2_craft_l10n`).
  const cjkCandidatesByEn = new Map<string, string[]>();
  if (params.zhToEnRecord !== undefined) {
    for (const [zh, en] of Object.entries(params.zhToEnRecord)) {
      const cleanZh = zh.trim();
      const cleanEn = en.trim();
      if (cleanZh.length === 0 || cleanEn.length === 0) {
        continue;
      }
      registerEnCanonical(index, cleanEn);
      if (!hasCjk(cleanZh)) {
        const normAlias = normalizeLookupKey(cleanZh);
        if (!index.normEnToCanonicalEn.has(normAlias)) {
          index.normEnToCanonicalEn.set(normAlias, cleanEn);
        }
        continue;
      }
      registerZhAlias(index, cleanZh, cleanEn, false);
      const list = cjkCandidatesByEn.get(cleanEn);
      if (list === undefined) {
        cjkCandidatesByEn.set(cleanEn, [cleanZh]);
      } else if (!list.includes(cleanZh)) {
        list.push(cleanZh);
      }
    }
  }

  if (params.realm !== "intl") {
    for (const [en, candidates] of cjkCandidatesByEn) {
      if (index.enToTarget.has(en)) {
        continue;
      }
      const outcome = disambiguateCandidatesForRealm(
        en,
        candidates,
        params.realm,
        params.liveTargetValid,
        params.twCanonicalOverrides,
      );
      if (outcome.resolved !== undefined) {
        registerMapping(index, en, outcome.resolved, false);
        for (const alias of outcome.aliases ?? []) {
          index.targetValid.add(alias);
        }
      } else if (outcome.ambiguous !== undefined) {
        index.ambiguousByEn.set(en, outcome.ambiguous);
        for (const cand of outcome.ambiguous) {
          if (params.realm === "tw" || !hasTraditionalHan(cand)) {
            index.targetValidFoldedAmbiguous.add(cand);
          }
        }
      }
    }
    // Ensure known TW dual-canonical overrides still resolve even when zhToEnRecord is partial.
    if (params.realm === "tw" && params.twCanonicalOverrides !== undefined) {
      for (const [en, entry] of params.twCanonicalOverrides) {
        if (!index.enToTarget.has(en)) {
          const resolved =
            params.liveTargetValid.size === 0 || params.liveTargetValid.has(entry.canonicalTw)
              ? entry.canonicalTw
              : (entry.aliasesTw.find((a) => params.liveTargetValid.has(a)) ?? entry.canonicalTw);
          registerMapping(index, en, resolved, false);
        }
      }
    }
  }

  return index;
}

function localizeField(
  rawValue: string,
  kind: "unique" | "base",
  realm: Trade2Realm,
  index: DomainIndex,
): LocalizedTrade2FieldResult {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return { value: rawValue, changed: false, needsLiveMeta: false };
  }
  const label = kind === "unique" ? "unique name" : "base type";

  if (realm === "intl") {
    if (!hasCjk(trimmed)) {
      const canonical = index.normEnToCanonicalEn.get(normalizeLookupKey(trimmed));
      if (canonical !== undefined) {
        return { value: canonical, changed: canonical !== trimmed, needsLiveMeta: false };
      }
      return { value: trimmed, changed: false, needsLiveMeta: false };
    }
    const en = index.zhToEn.get(trimmed) ?? index.foldedZhToEn.get(foldHan(trimmed));
    if (en !== undefined) {
      return { value: en, changed: en !== trimmed, needsLiveMeta: false };
    }
    return {
      value: trimmed,
      changed: false,
      needsLiveMeta: false,
      warning: `Could not localize ${label} '${echoArg(trimmed)}' for realm 'intl'; kept original value.`,
    };
  }

  // Already a verified local name on the target realm: never alter.
  if (index.targetValid.has(trimmed)) {
    return { value: trimmed, changed: false, needsLiveMeta: false };
  }
  // Keep a script-compatible ambiguous local candidate offline, but still trigger live lookup online.
  if (index.targetValidFoldedAmbiguous.has(trimmed)) {
    return { value: trimmed, changed: false, needsLiveMeta: true };
  }

  // Resolve canonical English key (from EN input or cross-realm TW/CN input).
  let canonicalEn: string | undefined;
  if (hasCjk(trimmed)) {
    canonicalEn = index.zhToEn.get(trimmed) ?? index.foldedZhToEn.get(foldHan(trimmed));
  } else {
    canonicalEn = index.normEnToCanonicalEn.get(normalizeLookupKey(trimmed));
  }

  if (canonicalEn !== undefined) {
    const localized = index.enToTarget.get(canonicalEn);
    if (localized !== undefined) {
      return { value: localized, changed: localized !== trimmed, needsLiveMeta: false };
    }
    const ambiguous = index.ambiguousByEn.get(canonicalEn);
    if (ambiguous !== undefined && ambiguous.length > 0) {
      return {
        value: trimmed,
        changed: false,
        needsLiveMeta: true,
        warning: `Could not unambiguously localize ${label} '${echoArg(trimmed)}' for realm '${realm}' from offline data (candidates: ${ambiguous.join(" / ")}); kept original value.`,
      };
    }
  }

  return {
    value: trimmed,
    changed: false,
    needsLiveMeta: true,
    warning: `Could not localize ${label} '${echoArg(trimmed)}' for realm '${realm}'; kept original value.`,
  };
}

/**
 * Pure tri-realm (`intl`/`tw`/`cn`) Trade2 `name`/`type` localizer built from Trade2 items docs,
 * authoritative tablet/relic dicts, and bundled SSOT l10n tables. Prototype-safe (`Map`/`Set`).
 */
export function createTrade2ItemLocalizer(
  sources: Trade2ItemLocalizerSources,
): Trade2ItemLocalizer {
  const aligned = alignTrade2MetaItems(
    sources.intlItemsDoc,
    sources.realm === "intl" ? sources.intlItemsDoc : sources.targetItemsDoc,
  );
  const uniqueIndex = buildDomainIndex({
    realm: sources.realm,
    alignedEnToLocal: aligned.uniqueEnToLocal,
    alignedAliases: aligned.uniqueAliasesEnToLocal,
    intlValid: aligned.intlValidUniques,
    liveTargetValid: aligned.targetValidUniques,
    triRealmEntries: TABLET_UNIQUES.map((u) => u.realmNames),
    twCanonicalOverrides: TW_DUAL_UNIQUE_CANONICAL,
    localEnToTarget: sources.localEnToTargetUnique,
    zhToEnRecord: sources.zhToUnique,
  });
  const baseIndex = buildDomainIndex({
    realm: sources.realm,
    alignedEnToLocal: aligned.baseEnToLocal,
    alignedAliases: aligned.baseAliasesEnToLocal,
    intlValid: aligned.intlValidBases,
    liveTargetValid: aligned.targetValidBases,
    triRealmEntries: [
      ...TABLET_BASES.map((t) => ({ ...t.realmNames, aliases: t.legacyAliases })),
      ...RELIC_BASES.map((r) => ({ ...r.realmNames, aliases: r.aliases })),
    ],
    twCanonicalOverrides: TW_DUAL_BASE_CANONICAL,
    localEnToTarget: sources.localEnToTargetBase,
    zhToEnRecord: sources.zhToBase,
    extraCanonicalEn: sources.enBases !== undefined ? Object.keys(sources.enBases) : undefined,
  });

  const localizeName = (rawName: string): LocalizedTrade2FieldResult =>
    localizeField(rawName, "unique", sources.realm, uniqueIndex);
  const localizeType = (rawType: string): LocalizedTrade2FieldResult => {
    const direct = localizeField(rawType, "base", sources.realm, baseIndex);
    if (direct.warning === undefined && !direct.needsLiveMeta) return direct;
    const trimmed = rawType.trim();
    if (sources.realm === "cn" && trimmed.startsWith("Legacy of ")) {
      const inner = localizeName(trimmed.slice("Legacy of ".length));
      if (inner.warning === undefined && !inner.needsLiveMeta && hasCjk(inner.value)) {
        return { value: `${inner.value}之遗产`, changed: true, needsLiveMeta: false };
      }
    } else if (sources.realm === "intl" && trimmed.endsWith("之遗产") && trimmed.length > 3) {
      const inner = localizeName(trimmed.slice(0, -3));
      if (inner.warning === undefined && !inner.needsLiveMeta && !hasCjk(inner.value)) {
        return { value: `Legacy of ${inner.value}`, changed: true, needsLiveMeta: false };
      }
    }
    return direct;
  };

  const localizeQuery = (body: Trade2QueryBody): LocalizedTrade2QueryResult => {
    const locked = lockSecurableQuery(body);
    const origName = locked.query.name;
    const origType = locked.query.type;
    if (origName === undefined && origType === undefined) {
      return { query: locked, changed: false, warnings: [], needsLiveMeta: false };
    }
    const warnings: string[] = [];
    let changed = false;
    let needsLiveMeta = false;
    let nextName = origName;
    let nextType = origType;

    if (origName !== undefined) {
      const nameRes = localizeName(origName);
      nextName = nameRes.value;
      changed = changed || nameRes.changed;
      needsLiveMeta = needsLiveMeta || nameRes.needsLiveMeta;
      if (nameRes.warning !== undefined) {
        warnings.push(nameRes.warning);
      }
    }
    if (origType !== undefined) {
      const typeRes = localizeType(origType);
      nextType = typeRes.value;
      changed = changed || typeRes.changed;
      needsLiveMeta = needsLiveMeta || typeRes.needsLiveMeta;
      if (typeRes.warning !== undefined) {
        warnings.push(typeRes.warning);
      }
    }

    if (!changed) {
      return { query: locked, changed: false, warnings, needsLiveMeta };
    }
    const localized = lockSecurableQuery({
      ...locked,
      query: {
        ...locked.query,
        ...(nextName !== undefined ? { name: nextName } : {}),
        ...(nextType !== undefined ? { type: nextType } : {}),
      },
    });
    return { query: localized, changed: true, warnings, needsLiveMeta };
  };

  return {
    realm: sources.realm,
    localizeName,
    localizeType,
    localizeQuery,
  };
}
