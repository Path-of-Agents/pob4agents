// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey } from "@pob4agents/core";
import {
  buildHanScriptSets,
  hasStrictSimplifiedHan,
  hasStrictTraditionalHan,
} from "../common/han_script.js";
import {
  buildGemOccupancy,
  collidesWithOtherSkill,
  countFoldedGemCollisions,
  foldHanForGemKey,
  POE1_GEM_SUPPORT_SUFFIX_RE,
  type PobToolsZhPack,
  registerGemOccupancy,
} from "../common/pobtools_zh.js";
import {
  type RuneInstillCatalogDoc,
  RuneInstillCatalogDocSchema,
  type WegameCnStatPatchDoc,
  WegameCnStatPatchDocSchema,
  type WegameRunesGemsDoc,
  WegameRunesGemsDocSchema,
} from "../common/schemas.js";
import { findInjectionHits } from "../common/text_security.js";
import { DNT_ITEM_RE } from "../guards.js";
import { parseWithSchema } from "../schemas.js";

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const RICH_LINK_RE = /\[[^|\]]+\|[^\]]+\]/;

function hasUnsafeControlOrInvisibleChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      code === 0x00ad ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x206f) ||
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
    trimmed.includes("<") ||
    trimmed.includes(">") ||
    DNT_ITEM_RE.test(trimmed) ||
    RICH_LINK_RE.test(trimmed) ||
    hasUnsafeControlOrInvisibleChar(trimmed)
  ) {
    return false;
  }
  return findInjectionHits(trimmed).length === 0;
}

export function sortRecordEntries(map: ReadonlyMap<string, string>): Record<string, string> {
  const entries: Array<readonly [string, string]> = [];
  for (const key of [...map.keys()].sort()) {
    if (isPrototypePollutionKey(key)) continue;
    const val = map.get(key);
    if (val !== undefined) {
      entries.push([key, val]);
    }
  }
  return Object.fromEntries(entries);
}

function ownZhEntry(dict: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(dict, key) ? dict[key]?.trim() : undefined;
}

export function absorbWegameRunesGems(
  curDoc: WegameRunesGemsDoc,
  nextBases: readonly string[],
  zhPack: PobToolsZhPack,
  hanFoldMap: ReadonlyMap<string, string>,
  patch: string,
): { readonly doc: WegameRunesGemsDoc; readonly stats: WegameAbsorbStats } {
  const occupancy = buildGemOccupancy(curDoc.gems, hanFoldMap);
  const scriptSets = buildHanScriptSets(hanFoldMap);
  const foldedCollisionsBefore = countFoldedGemCollisions(curDoc.gems, hanFoldMap);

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
            hasStrictTraditionalHan(cand, scriptSets) ||
            collidesWithOtherSkill(occupancy, isSupport, grantedEffectId, cand, hanFoldMap)
          ) {
            gemsSkippedSuffixOrCollision += 1;
            gemsEmptyCnAfter += 1;
          } else {
            nextCn = cand;
            registerGemOccupancy(occupancy, isSupport, grantedEffectId, nextCn, hanFoldMap);
            gemsFilledCn += 1;
          }
        } else {
          gemsEmptyCnAfter += 1;
        }
      }

      let nextTw = rawTw;
      const trimmedTw = rawTw.trim();
      const twNeedsRepair = trimmedTw.length === 0 || hasStrictSimplifiedHan(trimmedTw, scriptSets);
      if (twNeedsRepair) {
        if (trimmedTw.length === 0) {
          gemsEmptyTwBefore += 1;
        }
        const cand = ownZhEntry(zhPack.twGems, name);
        if (cand !== undefined && isSafeCjkTranslation(cand)) {
          const sameFoldedTw =
            trimmedTw.length > 0 &&
            foldHanForGemKey(cand, hanFoldMap) === foldHanForGemKey(trimmedTw, hanFoldMap);
          if (
            POE1_GEM_SUPPORT_SUFFIX_RE.test(cand) ||
            hasStrictSimplifiedHan(cand, scriptSets) ||
            (!sameFoldedTw &&
              collidesWithOtherSkill(occupancy, isSupport, grantedEffectId, cand, hanFoldMap))
          ) {
            gemsSkippedSuffixOrCollision += 1;
            if (trimmedTw.length === 0) {
              gemsEmptyTwAfter += 1;
            }
          } else {
            nextTw = cand;
            registerGemOccupancy(occupancy, isSupport, grantedEffectId, nextTw, hanFoldMap);
            gemsFilledTw += 1;
          }
        } else if (trimmedTw.length === 0) {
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
      if (
        cand !== undefined &&
        isSafeCjkTranslation(cand) &&
        !hasStrictTraditionalHan(cand, scriptSets)
      ) {
        nextCn = cand;
        runesFilledCn += 1;
      }
    }
    let nextTw = rawTw;
    const trimmedRuneTw = rawTw.trim();
    if (trimmedRuneTw.length === 0 || hasStrictSimplifiedHan(trimmedRuneTw, scriptSets)) {
      const cand = ownZhEntry(zhPack.twItems, name);
      if (
        cand !== undefined &&
        isSafeCjkTranslation(cand) &&
        !hasStrictSimplifiedHan(cand, scriptSets)
      ) {
        nextTw = cand;
        runesFilledTw += 1;
      }
    }
    return [name, nextCn, nextTw];
  });

  const foldedCollisionsAfter = countFoldedGemCollisions(nextGems, hanFoldMap);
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
      const wegameCand = wegameGemCn.get(sp.name);
      const zhCand = ownZhEntry(zhPack.cnGems, sp.name);
      const isCleanGemCn = (val: string | undefined): val is string =>
        val !== undefined && isSafeCjkTranslation(val) && !POE1_GEM_SUPPORT_SUFFIX_RE.test(val);
      const cand = isCleanGemCn(wegameCand)
        ? wegameCand
        : isCleanGemCn(zhCand)
          ? zhCand
          : undefined;
      if (cand !== undefined) {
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
