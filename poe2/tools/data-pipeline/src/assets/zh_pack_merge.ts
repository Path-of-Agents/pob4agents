// SPDX-License-Identifier: GPL-3.0-only
import {
  foldHanForGemKey,
  foldHanLite,
  POE1_GEM_SUPPORT_SUFFIX_RE,
  type PobToolsZhPack,
} from "../common/pobtools_zh.js";
import {
  type RuneInstillCatalogDoc,
  RuneInstillCatalogDocSchema,
  type WegameCnStatPatchDoc,
  WegameCnStatPatchDocSchema,
  type WegameRunesGemsDoc,
  WegameRunesGemsDocSchema,
} from "../common/schemas.js";
import { parseWithSchema } from "../schemas.js";

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const RICH_LINK_RE = /\[[^|\]]+\|[^\]]+\]/;
const UNSAFE_MARKUP_RE =
  /<\/?(?:script|iframe|system|instruction)\b|ignore\s+previous\s+instructions/i;

function hasUnsafeControlOrBidiChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0 && code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

export interface WegameAbsorbStats {
  readonly gemsEmptyCnBefore: number;
  readonly gemsEmptyCnAfter: number;
  readonly gemsFilledCn: number;
  readonly gemsEmptyTwBefore: number;
  readonly gemsEmptyTwAfter: number;
  readonly gemsFilledTw: number;
  readonly gemsSkippedSuffixOrCollision: number;
  readonly runesFilledCn: number;
  readonly runesFilledTw: number;
  readonly foldedCollisionsBefore: number;
  readonly foldedCollisionsAfter: number;
}

export interface CatalogAbsorbStats {
  readonly runesTwBefore: number;
  readonly runesTwAfter: number;
  readonly runesCnBefore: number;
  readonly runesCnAfter: number;
  readonly emotionsCnFilled: number;
  readonly emotionsTwFilled: number;
  readonly instillsCnFilled: number;
  readonly spiritSupportsCnBefore: number;
  readonly spiritSupportsCnAfter: number;
}

export interface PatchUniquesAbsorbStats {
  readonly zhToUniqueBefore: number;
  readonly zhToUniqueAfter: number;
  readonly addedTwUniques: number;
  readonly skippedConflictOrAmbiguous: number;
}

export function isSafeCjkTranslation(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || !CJK_CHAR_RE.test(trimmed)) {
    return false;
  }
  if (
    RICH_LINK_RE.test(trimmed) ||
    UNSAFE_MARKUP_RE.test(trimmed) ||
    hasUnsafeControlOrBidiChar(trimmed)
  ) {
    return false;
  }
  return true;
}

export function sortRecordEntries(map: ReadonlyMap<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of [...map.keys()].sort()) {
    const val = map.get(key);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

function ownZhEntry(dict: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(dict, key) ? dict[key]?.trim() : undefined;
}

function buildFoldedGemOccupancy(
  gems: WegameRunesGemsDoc["gems"],
  hanFoldMap: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const occupancy = new Map<string, Set<string>>();
  for (const row of gems) {
    const [name, isSupport, , grantedEffectId, , , rawCn, rawTw] = row;
    for (const label of [name, rawCn, rawTw]) {
      const folded = foldHanForGemKey(label, hanFoldMap);
      if (folded.length === 0) continue;
      const key = `${isSupport}::${folded}`;
      let owners = occupancy.get(key);
      if (owners === undefined) {
        owners = new Set<string>();
        occupancy.set(key, owners);
      }
      owners.add(grantedEffectId);
    }
  }
  return occupancy;
}

function countFoldedCollisions(occupancy: ReadonlyMap<string, ReadonlySet<string>>): number {
  let collisions = 0;
  for (const owners of occupancy.values()) {
    if (owners.size > 1) collisions += 1;
  }
  return collisions;
}

function collidesWithOtherSkill(
  occupancy: ReadonlyMap<string, ReadonlySet<string>>,
  isSupport: number,
  grantedEffectId: string,
  candidate: string,
  hanFoldMap: ReadonlyMap<string, string>,
): boolean {
  const folded = foldHanForGemKey(candidate, hanFoldMap);
  if (folded.length === 0) return true;
  const owners = occupancy.get(`${isSupport}::${folded}`);
  if (owners === undefined) return false;
  for (const owner of owners) {
    if (owner !== grantedEffectId) return true;
  }
  return false;
}

function registerFoldedGem(
  occupancy: Map<string, Set<string>>,
  isSupport: number,
  grantedEffectId: string,
  label: string,
  hanFoldMap: ReadonlyMap<string, string>,
): void {
  const folded = foldHanForGemKey(label, hanFoldMap);
  if (folded.length === 0) return;
  const key = `${isSupport}::${folded}`;
  let owners = occupancy.get(key);
  if (owners === undefined) {
    owners = new Set<string>();
    occupancy.set(key, owners);
  }
  owners.add(grantedEffectId);
}

export function absorbWegameRunesGems(
  curDoc: WegameRunesGemsDoc,
  nextBases: readonly string[],
  zhPack: PobToolsZhPack,
  hanFoldMap: ReadonlyMap<string, string>,
  patch: string,
): { readonly doc: WegameRunesGemsDoc; readonly stats: WegameAbsorbStats } {
  const occupancy = buildFoldedGemOccupancy(curDoc.gems, hanFoldMap);
  const foldedCollisionsBefore = countFoldedCollisions(occupancy);

  let gemsEmptyCnBefore = 0;
  let gemsEmptyCnAfter = 0;
  let gemsFilledCn = 0;
  let gemsEmptyTwBefore = 0;
  let gemsEmptyTwAfter = 0;
  let gemsFilledTw = 0;
  let gemsSkippedSuffixOrCollision = 0;

  const nextGems: Array<[string, number, string, string, string, number, string, string]> =
    curDoc.gems.map((row) => {
      const [name, isSupport, gameId, grantedEffectId, variantId, isItemGranted, rawCn, rawTw] =
        row;
      let nextCn = rawCn;
      if (rawCn.trim().length === 0) {
        gemsEmptyCnBefore += 1;
        const cand = ownZhEntry(zhPack.cnGems, name);
        if (cand !== undefined && isSafeCjkTranslation(cand)) {
          if (
            POE1_GEM_SUPPORT_SUFFIX_RE.test(cand) ||
            collidesWithOtherSkill(occupancy, isSupport, grantedEffectId, cand, hanFoldMap)
          ) {
            gemsSkippedSuffixOrCollision += 1;
            gemsEmptyCnAfter += 1;
          } else {
            nextCn = cand;
            registerFoldedGem(occupancy, isSupport, grantedEffectId, nextCn, hanFoldMap);
            gemsFilledCn += 1;
          }
        } else {
          gemsEmptyCnAfter += 1;
        }
      }

      let nextTw = rawTw;
      if (rawTw.trim().length === 0) {
        gemsEmptyTwBefore += 1;
        const cand = ownZhEntry(zhPack.twGems, name);
        if (cand !== undefined && isSafeCjkTranslation(cand)) {
          const foldedTw = foldHanLite(cand);
          if (
            POE1_GEM_SUPPORT_SUFFIX_RE.test(cand) ||
            POE1_GEM_SUPPORT_SUFFIX_RE.test(foldedTw) ||
            collidesWithOtherSkill(occupancy, isSupport, grantedEffectId, foldedTw, hanFoldMap)
          ) {
            gemsSkippedSuffixOrCollision += 1;
            gemsEmptyTwAfter += 1;
          } else {
            nextTw = foldedTw;
            registerFoldedGem(occupancy, isSupport, grantedEffectId, nextTw, hanFoldMap);
            gemsFilledTw += 1;
          }
        } else {
          gemsEmptyTwAfter += 1;
        }
      }

      return [name, isSupport, gameId, grantedEffectId, variantId, isItemGranted, nextCn, nextTw];
    });

  let runesFilledCn = 0;
  let runesFilledTw = 0;
  const nextRunes: Array<[string, string, string]> = curDoc.runes.map(([name, rawCn, rawTw]) => {
    let nextCn = rawCn;
    if (rawCn.trim().length === 0) {
      const cand = ownZhEntry(zhPack.cnItems, name);
      if (cand !== undefined && isSafeCjkTranslation(cand)) {
        nextCn = cand;
        runesFilledCn += 1;
      }
    }
    let nextTw = rawTw;
    if (rawTw.trim().length === 0) {
      const cand = ownZhEntry(zhPack.twItems, name);
      if (cand !== undefined && isSafeCjkTranslation(cand)) {
        nextTw = foldHanLite(cand);
        runesFilledTw += 1;
      }
    }
    return [name, nextCn, nextTw];
  });

  const foldedCollisionsAfter = countFoldedCollisions(occupancy);
  if (foldedCollisionsAfter > foldedCollisionsBefore) {
    throw new Error(
      `BLOCK_FATAL: PobTools-zh absorption increased gem folded collisions (${foldedCollisionsBefore} -> ${foldedCollisionsAfter}).`,
    );
  }

  const doc = parseWithSchema(
    WegameRunesGemsDocSchema,
    { ...curDoc, version: patch, bases: [...nextBases], runes: nextRunes, gems: nextGems },
    "wegame_runes_gems.json",
  );
  return {
    doc,
    stats: {
      gemsEmptyCnBefore,
      gemsEmptyCnAfter,
      gemsFilledCn,
      gemsEmptyTwBefore,
      gemsEmptyTwAfter,
      gemsFilledTw,
      gemsSkippedSuffixOrCollision,
      runesFilledCn,
      runesFilledTw,
      foldedCollisionsBefore,
      foldedCollisionsAfter,
    },
  };
}

export function absorbRuneInstillCatalog(
  curCatalog: RuneInstillCatalogDoc,
  wegameDoc: WegameRunesGemsDoc,
  zhPack: PobToolsZhPack,
  patch: string,
): { readonly doc: RuneInstillCatalogDoc; readonly stats: CatalogAbsorbStats } {
  const wegameRuneCn = new Map<string, string>();
  for (const [name, cn] of wegameDoc.runes) {
    if (cn.trim().length > 0 && !wegameRuneCn.has(name)) {
      wegameRuneCn.set(name, cn.trim());
    }
  }
  const wegameGemCn = new Map<string, string>();
  for (const row of wegameDoc.gems) {
    if (row[6].trim().length > 0 && !wegameGemCn.has(row[0])) {
      wegameGemCn.set(row[0], row[6].trim());
    }
  }

  let runesTwBefore = 0;
  let runesTwAfter = 0;
  let runesCnBefore = 0;
  let runesCnAfter = 0;
  const nextRunes = curCatalog.runes.map((r) => {
    let nextCn = r.zh_cn;
    if (nextCn.trim().length > 0) {
      runesCnBefore += 1;
    } else {
      const zhCand = ownZhEntry(zhPack.cnItems, r.name);
      const cand =
        zhCand !== undefined && isSafeCjkTranslation(zhCand) ? zhCand : wegameRuneCn.get(r.name);
      if (cand !== undefined && isSafeCjkTranslation(cand)) {
        nextCn = cand;
      }
    }
    if (nextCn.trim().length > 0) runesCnAfter += 1;

    let nextTw = r.zh_tw;
    if (nextTw.trim().length > 0) {
      runesTwBefore += 1;
    } else {
      const twCand = ownZhEntry(zhPack.twItems, r.name);
      if (twCand !== undefined && isSafeCjkTranslation(twCand)) {
        nextTw = twCand;
      }
    }
    if (nextTw.trim().length > 0) runesTwAfter += 1;

    return { ...r, zh_cn: nextCn, zh_tw: nextTw };
  });

  let emotionsCnFilled = 0;
  let emotionsTwFilled = 0;
  const nextEmotions = curCatalog.emotions.map((em) => {
    let nextCn = em.zh_cn;
    if (nextCn.trim().length === 0) {
      const cand =
        ownZhEntry(zhPack.cnItems, em.live_name) ?? ownZhEntry(zhPack.cnItems, em.legacy_name);
      if (cand !== undefined && isSafeCjkTranslation(cand)) {
        nextCn = cand;
        emotionsCnFilled += 1;
      }
    }
    let nextTw = em.zh_tw;
    if (nextTw.trim().length === 0) {
      const cand =
        ownZhEntry(zhPack.twItems, em.live_name) ?? ownZhEntry(zhPack.twItems, em.legacy_name);
      if (cand !== undefined && isSafeCjkTranslation(cand)) {
        nextTw = cand;
        emotionsTwFilled += 1;
      }
    }
    return { ...em, zh_cn: nextCn, zh_tw: nextTw };
  });

  let instillsCnFilled = 0;
  const nextInstills = curCatalog.instills.map((ins) => {
    if (ins.zh_cn.trim().length > 0) return ins;
    const cand = ownZhEntry(zhPack.cnPassives, ins.name);
    if (cand !== undefined && isSafeCjkTranslation(cand)) {
      instillsCnFilled += 1;
      return { ...ins, zh_cn: cand };
    }
    return ins;
  });

  let spiritSupportsCnBefore = 0;
  let spiritSupportsCnAfter = 0;
  const nextSpiritSupports = curCatalog.spirit_supports.map((sp) => {
    let nextCn = sp.zh_cn;
    if (nextCn.trim().length > 0) {
      spiritSupportsCnBefore += 1;
    } else {
      const zhCand = ownZhEntry(zhPack.cnGems, sp.name);
      const cand =
        zhCand !== undefined && isSafeCjkTranslation(zhCand) ? zhCand : wegameGemCn.get(sp.name);
      if (cand !== undefined && isSafeCjkTranslation(cand)) {
        nextCn = cand;
      }
    }
    if (nextCn.trim().length > 0) spiritSupportsCnAfter += 1;
    return { ...sp, zh_cn: nextCn };
  });

  const doc = parseWithSchema(
    RuneInstillCatalogDocSchema,
    {
      ...curCatalog,
      version: patch,
      runes: nextRunes,
      emotions: nextEmotions,
      instills: nextInstills,
      spirit_supports: nextSpiritSupports,
    },
    "rune_instill_catalog.json",
  );
  return {
    doc,
    stats: {
      runesTwBefore,
      runesTwAfter,
      runesCnBefore,
      runesCnAfter,
      emotionsCnFilled,
      emotionsTwFilled,
      instillsCnFilled,
      spiritSupportsCnBefore,
      spiritSupportsCnAfter,
    },
  };
}

export function absorbTwUniquesNonRegressively(
  curPatch: WegameCnStatPatchDoc,
  zhPack: PobToolsZhPack,
  pob2UniqueNames: ReadonlySet<string>,
  patch: string,
): { readonly doc: WegameCnStatPatchDoc; readonly stats: PatchUniquesAbsorbStats } {
  const nextMap = new Map<string, string>(Object.entries(curPatch.zh_to_unique));
  const zhToUniqueBefore = nextMap.size;
  let addedTwUniques = 0;
  let skippedConflictOrAmbiguous = 0;

  if (pob2UniqueNames.size > 0 && zhPack.twUniques !== undefined) {
    const twToEns = new Map<string, Set<string>>();
    for (const [en, rawTw] of Object.entries(zhPack.twUniques)) {
      if (!pob2UniqueNames.has(en)) continue;
      const tw = rawTw.trim();
      if (!isSafeCjkTranslation(tw)) continue;
      let ens = twToEns.get(tw);
      if (ens === undefined) {
        ens = new Set<string>();
        twToEns.set(tw, ens);
      }
      ens.add(en);
    }

    for (const [tw, ens] of twToEns) {
      if (ens.size !== 1) {
        skippedConflictOrAmbiguous += 1;
        continue;
      }
      const onlyEn = [...ens][0];
      if (onlyEn === undefined) continue;
      const existing = nextMap.get(tw);
      if (existing !== undefined) {
        if (existing !== onlyEn) {
          skippedConflictOrAmbiguous += 1;
        }
        continue;
      }
      nextMap.set(tw, onlyEn);
      addedTwUniques += 1;
    }
  }

  const doc = parseWithSchema(
    WegameCnStatPatchDocSchema,
    { ...curPatch, patch, zh_to_unique: sortRecordEntries(nextMap) },
    "wegame_cn_stat_patch.json",
  );
  return {
    doc,
    stats: {
      zhToUniqueBefore,
      zhToUniqueAfter: nextMap.size,
      addedTwUniques,
      skippedConflictOrAmbiguous,
    },
  };
}
