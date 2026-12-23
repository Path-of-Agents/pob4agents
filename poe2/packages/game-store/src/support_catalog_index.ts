// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, foldHan, normalizeLookupKey } from "@pob4agents/core";
import type {
  CatalogGemEntry,
  ParsedGemSupportEntry,
  ParsedSkillSupportEntry,
  ParsedSupportLuaCatalog,
  SupportMatcherActivePartInput,
  SupportMatcherSupportInput,
} from "@pob4agents/game-data";
import {
  classifySupportObtainability,
  evaluatePatch10SupportGuard,
  getGemGrantedEffectIds,
  getPatch10UnobtainableActiveNote,
  type Patch10SupportGuardState,
  type SupportUnobtainableReason,
} from "@pob4agents/game-data";
import type { Trade2Realm } from "@pob4agents/schema";
import { getSupportLuaCatalog } from "./gem_support_loader.js";
import { detectInstalledEnginePatch } from "./ground_verify.js";
import type { GameDataStore } from "./store.js";

export interface ActiveSkillPartRecord extends SupportMatcherActivePartInput {
  readonly partIndex: number;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly isPrimary: boolean;
  readonly skillTypes: readonly string[];
  readonly minionSkillTypes: readonly string[];
  readonly cannotBeSupported: boolean;
  readonly isGem: boolean;
  readonly fromItem: boolean;
}

export interface ActiveSkillRecord {
  readonly gemId?: string | undefined;
  readonly primarySkillId: string;
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly isGem: boolean;
  readonly fromItem: boolean;
  readonly obtainable: boolean;
  readonly parts: readonly ActiveSkillPartRecord[];
}

export interface SupportRecord extends SupportMatcherSupportInput {
  readonly gemId: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly tier?: number | undefined;
  readonly isLineage: boolean;
  readonly gemFamily?: string | undefined;
  readonly gemFamilies: readonly string[];
  readonly spiritReservation?: number | undefined;
  readonly reservationMultiplier?: number | undefined;
  readonly description?: string | undefined;
  readonly obtainable: boolean;
  readonly unobtainableReasons: readonly SupportUnobtainableReason[];
  readonly patch10Note?: string | undefined;
}

export interface PreparedSupportsWorkspace {
  readonly catalog: ParsedSupportLuaCatalog;
  readonly guard: Patch10SupportGuardState;
  readonly activeSkills: readonly ActiveSkillRecord[];
  readonly supports: readonly SupportRecord[];
}

interface GemL10nIndex {
  readonly byGemId: ReadonlyMap<string, CatalogGemEntry>;
  readonly bySkillId: ReadonlyMap<string, CatalogGemEntry>;
  readonly activeByName: ReadonlyMap<string, CatalogGemEntry>;
  readonly supportByName: ReadonlyMap<string, CatalogGemEntry>;
  readonly anyByName: ReadonlyMap<string, CatalogGemEntry>;
}

export function localizedNameForRealm(
  en: string,
  zhCn: string,
  zhTw: string,
  realm: Trade2Realm,
): string {
  if (realm === "cn") {
    return zhCn.length > 0 ? zhCn : en;
  }
  if (realm === "tw") {
    return zhTw.length > 0 ? zhTw : zhCn.length > 0 ? zhCn : en;
  }
  return en;
}

function buildGemL10nIndex(entries: readonly CatalogGemEntry[]): GemL10nIndex {
  const byGemId = new Map<string, CatalogGemEntry>();
  const bySkillId = new Map<string, CatalogGemEntry>();
  const activeByName = new Map<string, CatalogGemEntry>();
  const supportByName = new Map<string, CatalogGemEntry>();
  const anyByName = new Map<string, CatalogGemEntry>();

  for (const entry of entries) {
    if (entry.gemId.length > 0 && !byGemId.has(entry.gemId)) {
      byGemId.set(entry.gemId, entry);
    }
    if (entry.skillId.length > 0) {
      const skKey = entry.skillId.toLowerCase();
      if (!bySkillId.has(skKey)) {
        bySkillId.set(skKey, entry);
      }
    }
    const nameKey = entry.name.toLowerCase();
    if (!anyByName.has(nameKey)) {
      anyByName.set(nameKey, entry);
    }
    if (entry.isSupport) {
      if (!supportByName.has(nameKey)) {
        supportByName.set(nameKey, entry);
      }
    } else if (!activeByName.has(nameKey)) {
      activeByName.set(nameKey, entry);
    }
  }
  return { byGemId, bySkillId, activeByName, supportByName, anyByName };
}

function lookupGemL10n(
  l10n: GemL10nIndex,
  gem: ParsedGemSupportEntry,
): { readonly zhCn: string; readonly zhTw: string } {
  const found =
    l10n.byGemId.get(gem.gemId) ??
    (gem.gameId !== undefined ? l10n.byGemId.get(gem.gameId) : undefined) ??
    l10n.bySkillId.get(gem.grantedEffectId.toLowerCase()) ??
    (gem.isSupport
      ? l10n.supportByName.get(gem.name.toLowerCase())
      : l10n.activeByName.get(gem.name.toLowerCase()));
  return { zhCn: found?.zhCn ?? "", zhTw: found?.zhTw ?? "" };
}

function lookupSkillPartL10n(
  l10n: GemL10nIndex,
  skill: ParsedSkillSupportEntry,
  fallback?: { readonly zhCn: string; readonly zhTw: string } | undefined,
): { readonly zhCn: string; readonly zhTw: string } {
  const byId = l10n.bySkillId.get(skill.skillId.toLowerCase());
  if (byId !== undefined) {
    return { zhCn: byId.zhCn, zhTw: byId.zhTw };
  }
  if (fallback !== undefined && (fallback.zhCn.length > 0 || fallback.zhTw.length > 0)) {
    return fallback;
  }
  const byName =
    l10n.activeByName.get(skill.name.toLowerCase()) ?? l10n.anyByName.get(skill.name.toLowerCase());
  return { zhCn: byName?.zhCn ?? "", zhTw: byName?.zhTw ?? "" };
}

function splitAndMergeGemFamilies(
  rawFamily: string | undefined,
  extraFamilies?: readonly string[],
): readonly string[] {
  const out: string[] = [];
  const seenLow = new Set<string>();
  const addTokens = (raw: string): void => {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const low = trimmed.toLowerCase();
      if (!seenLow.has(low)) {
        seenLow.add(low);
        out.push(trimmed);
      }
    }
  };
  if (rawFamily !== undefined) {
    addTokens(rawFamily);
  }
  if (extraFamilies !== undefined) {
    for (const fam of extraFamilies) {
      addTokens(fam);
    }
  }
  return out;
}

export function prepareSupportsWorkspace(
  store: GameDataStore,
  runtimeDir?: string | undefined,
  env?: Readonly<NodeJS.ProcessEnv> | undefined,
): PreparedSupportsWorkspace {
  const catalog = getSupportLuaCatalog(store);
  if (!catalog.gemsLuaFound || catalog.skillsLuaFileCount === 0) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      "PoB2 engine Data/Gems.lua or Data/Skills/*.lua not found for offline support matching.",
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Run 'pob2 bootstrap' or pass '--engine-dir <dir>' pointing to a PoB2 installation.",
      },
    );
  }

  const detectedPatch = detectInstalledEnginePatch(store.engineDir, {
    assetsDir: store.assets?.assetsRoot,
    runtimeDir,
    env,
  });
  const guard = evaluatePatch10SupportGuard(catalog.gems, detectedPatch);
  const l10n = buildGemL10nIndex(store.getGems());

  const activeSkills: ActiveSkillRecord[] = [];
  const supports: SupportRecord[] = [];
  const coveredActiveSkillIds = new Set<string>();

  for (const gem of catalog.gems) {
    if (gem.isSupport) {
      const sk = catalog.skillsById.get(gem.grantedEffectId);
      if (sk === undefined) {
        continue;
      }
      const names = lookupGemL10n(l10n, gem);
      const obtain = classifySupportObtainability(gem, sk, guard);
      const isLineage = gem.isLineage || sk.isLineage;
      const gemFamilies = splitAndMergeGemFamilies(gem.gemFamily, sk.gemFamilies);
      supports.push({
        gemId: gem.gemId,
        skillId: sk.skillId,
        name: gem.name,
        zhCn: names.zhCn,
        zhTw: names.zhTw,
        ...(gem.tier !== undefined ? { tier: gem.tier } : {}),
        isLineage,
        ...(gem.gemFamily !== undefined
          ? { gemFamily: gem.gemFamily }
          : gemFamilies[0] !== undefined
            ? { gemFamily: gemFamilies[0] }
            : {}),
        gemFamilies,
        requireSkillTypes: sk.requireSkillTypes,
        excludeSkillTypes: sk.excludeSkillTypes,
        addSkillTypes: sk.addSkillTypes,
        supportGemsOnly: sk.supportGemsOnly,
        ignoreMinionTypes: sk.ignoreMinionTypes,
        fromItem: sk.fromItem,
        ...(sk.spiritReservation !== undefined ? { spiritReservation: sk.spiritReservation } : {}),
        ...(sk.reservationMultiplier !== undefined
          ? { reservationMultiplier: sk.reservationMultiplier }
          : {}),
        ...(sk.description !== undefined ? { description: sk.description } : {}),
        obtainable: obtain.obtainable,
        unobtainableReasons: obtain.reasons,
        ...(obtain.patch10Note !== undefined ? { patch10Note: obtain.patch10Note } : {}),
      });
      continue;
    }

    const effectIds = getGemGrantedEffectIds(gem);
    const parts: ActiveSkillPartRecord[] = [];
    const gemL10n = lookupGemL10n(l10n, gem);
    let primaryHidden = false;
    let primaryNoLongerObtainable = false;

    for (let i = 0; i < effectIds.length; i += 1) {
      const effId = effectIds[i];
      if (effId === undefined) {
        continue;
      }
      const sk = catalog.skillsById.get(effId);
      if (sk === undefined || (i > 0 && sk.support)) {
        continue;
      }
      if (i === 0) {
        primaryHidden = sk.hidden;
        primaryNoLongerObtainable = sk.hasNoLongerObtainableText;
      }
      coveredActiveSkillIds.add(sk.skillId);
      const partL10n = lookupSkillPartL10n(l10n, sk, i === 0 ? gemL10n : undefined);
      parts.push({
        partIndex: parts.length + 1,
        skillId: sk.skillId,
        name: sk.name,
        zhCn: partL10n.zhCn,
        zhTw: partL10n.zhTw,
        isPrimary: parts.length === 0,
        isGem: !sk.fromItem,
        fromItem: sk.fromItem,
        cannotBeSupported: sk.cannotBeSupported,
        skillTypes: sk.skillTypes,
        minionSkillTypes: sk.minionSkillTypes,
      });
    }

    if (parts.length > 0) {
      const primary = parts[0];
      const primaryFromItem = primary?.fromItem === true;
      const tierObtainable = primaryFromItem || gem.tier === undefined || gem.tier > 0;
      const patch10Removed = getPatch10UnobtainableActiveNote(gem.name) !== undefined;
      const obtainable =
        !primaryHidden &&
        tierObtainable &&
        !gem.hasNoLongerObtainableText &&
        !primaryNoLongerObtainable &&
        !patch10Removed;
      activeSkills.push({
        gemId: gem.gemId,
        primarySkillId: primary !== undefined ? primary.skillId : gem.grantedEffectId,
        name: gem.name,
        zhCn: gemL10n.zhCn,
        zhTw: gemL10n.zhTw,
        isGem: !primaryFromItem,
        fromItem: primaryFromItem,
        obtainable,
        parts,
      });
    }
  }

  for (const sk of catalog.skillsById.values()) {
    if (sk.support || sk.hidden || !sk.fromItem || coveredActiveSkillIds.has(sk.skillId)) {
      continue;
    }
    const partL10n = lookupSkillPartL10n(l10n, sk);
    const patch10Removed = getPatch10UnobtainableActiveNote(sk.name) !== undefined;
    activeSkills.push({
      primarySkillId: sk.skillId,
      name: sk.name,
      zhCn: partL10n.zhCn,
      zhTw: partL10n.zhTw,
      isGem: false,
      fromItem: true,
      obtainable: !sk.hasNoLongerObtainableText && !patch10Removed,
      parts: [
        {
          partIndex: 1,
          skillId: sk.skillId,
          name: sk.name,
          zhCn: partL10n.zhCn,
          zhTw: partL10n.zhTw,
          isPrimary: true,
          isGem: false,
          fromItem: true,
          cannotBeSupported: sk.cannotBeSupported,
          skillTypes: sk.skillTypes,
          minionSkillTypes: sk.minionSkillTypes,
        },
      ],
    });
  }

  return { catalog, guard, activeSkills, supports };
}

function scoreNameMatch(
  queryLow: string,
  queryFolded: string,
  candidates: readonly string[],
  ids: readonly string[],
  obtainable: boolean,
): number {
  let score = 0;
  for (const id of ids) {
    if (id.length === 0) {
      continue;
    }
    const low = id.toLowerCase();
    if (low === queryLow) {
      score = Math.max(score, 100);
    } else if (low.startsWith(queryLow)) {
      score = Math.max(score, 68);
    } else if (low.includes(queryLow)) {
      score = Math.max(score, 38);
    }
  }
  for (const text of candidates) {
    if (text.length === 0) {
      continue;
    }
    const low = normalizeLookupKey(text);
    const folded = foldHan(low);
    if (low === queryLow || folded === queryFolded) {
      score = Math.max(score, 95);
    } else if (low.startsWith(queryLow) || folded.startsWith(queryFolded)) {
      score = Math.max(score, 72);
    } else if (low.includes(queryLow) || folded.includes(queryFolded)) {
      score = Math.max(score, 42);
    }
  }
  return score === 0 ? 0 : score + (obtainable ? 5 : 0);
}

export function resolveActiveSkill(
  activeSkills: readonly ActiveSkillRecord[],
  rawQuery: string,
): { readonly best: ActiveSkillRecord; readonly alternatives: readonly string[] } {
  const queryLow = normalizeLookupKey(rawQuery);
  const queryFolded = foldHan(queryLow);
  if (queryLow.length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Active skill name is required.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }

  const scored: Array<{ readonly entry: ActiveSkillRecord; readonly score: number }> = [];
  for (const entry of activeSkills) {
    let score = scoreNameMatch(
      queryLow,
      queryFolded,
      [entry.name, entry.zhCn, entry.zhTw],
      [entry.primarySkillId, entry.gemId ?? ""],
      entry.obtainable,
    );
    if (score === 0) {
      for (const part of entry.parts) {
        const subScore = scoreNameMatch(
          queryLow,
          queryFolded,
          [part.name, part.zhCn, part.zhTw],
          [part.skillId],
          entry.obtainable,
        );
        if (subScore > 0) {
          score = Math.max(score, Math.min(65, subScore - 15));
        }
      }
    }
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.entry.name.length - b.entry.name.length ||
      a.entry.name.localeCompare(b.entry.name),
  );

  const first = scored[0];
  if (first === undefined) {
    throw new AppError(
      "POE2-UNKNOWN-TARGET",
      "UnknownTarget",
      `No PoE2 active skill matched '${echoArg(rawQuery)}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Check spelling or search gems via `pob2 data gem <query>`.",
      },
    );
  }
  const alternatives = scored
    .slice(1, 6)
    .filter((item) => item.entry.name !== first.entry.name)
    .map((item) => item.entry.name);
  return { best: first.entry, alternatives };
}

export function resolveSupportGem(
  supports: readonly SupportRecord[],
  rawQuery: string,
): { readonly best: SupportRecord; readonly alternatives: readonly string[] } {
  const queryLow = normalizeLookupKey(rawQuery);
  const queryFolded = foldHan(queryLow);
  if (queryLow.length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Support gem name is required.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }

  const scored: Array<{ readonly entry: SupportRecord; readonly score: number }> = [];
  for (const entry of supports) {
    const score = scoreNameMatch(
      queryLow,
      queryFolded,
      [entry.name, entry.zhCn, entry.zhTw],
      [entry.skillId, entry.gemId],
      entry.obtainable,
    );
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.entry.name.length - b.entry.name.length ||
      a.entry.name.localeCompare(b.entry.name),
  );

  const first = scored[0];
  if (first === undefined) {
    throw new AppError(
      "POE2-UNKNOWN-TARGET",
      "UnknownTarget",
      `No PoE2 support gem matched '${echoArg(rawQuery)}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Check spelling or search supports via `pob2 data gem <query>`.",
      },
    );
  }
  const alternatives = scored
    .slice(1, 6)
    .filter((item) => item.entry.name !== first.entry.name)
    .map((item) => item.entry.name);
  return { best: first.entry, alternatives };
}

export interface SupportMetaLookupEntry {
  readonly gemId: string;
  readonly skillId: string;
  readonly name: string;
  readonly gemFamily?: string | undefined;
  readonly gemFamilies: readonly string[];
  readonly isLineage: boolean;
  readonly spiritReservation?: number | undefined;
  readonly reservationMultiplier?: number | undefined;
}

/**
 * Build an O(1) lookup map of support gem metadata (family, lineage, spirit reservation)
 * indexed by lowercase gemId, skillId, and name, reusing the cached `GameDataStore` catalog.
 */
export function buildSupportMetaLookup(
  store: GameDataStore,
): ReadonlyMap<string, SupportMetaLookupEntry> {
  const catalog = getSupportLuaCatalog(store);
  const byKey = new Map<string, SupportMetaLookupEntry>();
  for (const gem of catalog.gems) {
    if (!gem.isSupport) {
      continue;
    }
    const sk = catalog.skillsById.get(gem.grantedEffectId);
    const gemFamilies = splitAndMergeGemFamilies(gem.gemFamily, sk?.gemFamilies);
    const family = gem.gemFamily ?? gemFamilies[0];
    const entry: SupportMetaLookupEntry = {
      gemId: gem.gemId,
      skillId: sk?.skillId ?? gem.grantedEffectId,
      name: gem.name,
      ...(family !== undefined ? { gemFamily: family } : {}),
      gemFamilies,
      isLineage: gem.isLineage || sk?.isLineage === true,
      ...(sk?.spiritReservation !== undefined ? { spiritReservation: sk.spiritReservation } : {}),
      ...(sk?.reservationMultiplier !== undefined
        ? { reservationMultiplier: sk.reservationMultiplier }
        : {}),
    };
    byKey.set(gem.gemId.toLowerCase(), entry);
    byKey.set(entry.skillId.toLowerCase(), entry);
    byKey.set(gem.name.trim().toLowerCase(), entry);
  }
  return byKey;
}

export function resolvePartSelector(
  parts: readonly ActiveSkillPartRecord[],
  selector: string,
  flagName: string,
): ActiveSkillPartRecord {
  const trimmed = selector.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' requires a non-empty part index, sub-skill name, or skillId.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (/^\d+$/.test(trimmed)) {
    const idx = Number.parseInt(trimmed, 10);
    const byIdx = parts.find((p) => p.partIndex === idx);
    if (byIdx !== undefined) {
      return byIdx;
    }
  }

  const low = normalizeLookupKey(trimmed);
  const folded = foldHan(low);
  if (low.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' requires a non-empty part index, sub-skill name, or skillId.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const scored: Array<{ readonly part: ActiveSkillPartRecord; readonly score: number }> = [];
  let bestScore = 0;

  for (const part of parts) {
    const score = scoreNameMatch(
      low,
      folded,
      [part.name, part.zhCn, part.zhTw],
      [part.skillId],
      true,
    );
    if (score > 0) {
      scored.push({ part, score });
      if (score > bestScore) {
        bestScore = score;
      }
    }
  }

  const topMatches = scored.filter((entry) => entry.score === bestScore);
  if (topMatches.length === 1 && topMatches[0] !== undefined) {
    return topMatches[0].part;
  }
  if (topMatches.length > 1) {
    const tiedList = topMatches
      .map(
        ({ part: p }) =>
          `#${p.partIndex} ${p.name}${p.zhCn.length > 0 ? `/${p.zhCn}` : ""} (${p.skillId})`,
      )
      .join(", ");
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Ambiguous ${flagName} selector '${echoArg(selector)}' matched multiple sub-skills: ${tiedList}. Specify a part index (1..${parts.length}), exact name, or skillId.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          flag: flagName,
          selector: echoArg(selector),
          ambiguousParts: topMatches.map(({ part: p }) => ({
            partIndex: p.partIndex,
            skillId: p.skillId,
            name: p.name,
          })),
        },
      },
    );
  }

  const available = parts
    .map((p) => `${p.partIndex}: ${p.name}${p.zhCn.length > 0 ? `/${p.zhCn}` : ""} (${p.skillId})`)
    .join(", ");
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Invalid ${flagName} selector '${echoArg(selector)}'. Available parts: ${available}.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}
