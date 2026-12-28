// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  err,
  foldHan,
  ok,
  type Result,
  readBooleanOr,
  readNumberOr,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import { POE2_RUNE_RENAME_PAIRS } from "@pob4agents/game-data";
import { isRecord, normalizeLookupKey, readStringArray } from "../shared/guards.js";

export interface RuneSlotEffect {
  readonly slotKey: string;
  readonly kind: string;
  readonly reqLevel: number;
  readonly isSocketBound: boolean;
  readonly stats: readonly string[];
  readonly bonded: readonly string[];
}

export interface RuneEntry {
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly kind: string;
  readonly isSocketBound: boolean;
  readonly reqLevel: number;
  readonly limit?: number | undefined;
  readonly limitId?: string | undefined;
  readonly slots: Readonly<Record<string, RuneSlotEffect>>;
}

export interface EmotionEntry {
  readonly short: string;
  readonly legacyName: string;
  readonly liveName: string;
  readonly metadataId: string;
  readonly tierLevel: number;
  readonly zhCn: string;
  readonly zhTw: string;
}

export interface InstillRecipe {
  readonly nodeId: number;
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw?: string | undefined;
  readonly recipe: readonly [string, string, string];
  readonly stats: readonly string[];
}

export interface SpiritSupportEntry {
  readonly name: string;
  readonly skillId: string;
  readonly spiritCost: number;
  readonly zhCn: string;
  readonly downgradeTo: string | null;
}

export interface RuneInstillCatalog {
  readonly version: string;
  readonly runes: readonly RuneEntry[];
  readonly runesByKey: ReadonlyMap<string, RuneEntry>;
  readonly socketBoundNames: ReadonlySet<string>;
  readonly emotions: readonly EmotionEntry[];
  readonly emotionsByKey: ReadonlyMap<string, EmotionEntry>;
  readonly excludedJewelEmotions: ReadonlySet<string>;
  readonly instills: readonly InstillRecipe[];
  readonly instillsByKey: ReadonlyMap<string, InstillRecipe>;
  readonly instillsByNodeId: ReadonlyMap<number, InstillRecipe>;
  readonly instillsByRecipe: ReadonlyMap<string, InstillRecipe>;
  readonly goldRespecPrices: readonly number[];
  readonly spiritSupports: readonly SpiritSupportEntry[];
  readonly spiritSupportsByKey: ReadonlyMap<string, SpiritSupportEntry>;
}

export function recipeKey(s1: string, s2: string, s3: string): string {
  return `${s1}\u0001${s2}\u0001${s3}`;
}

export function goldRespecCostForLevel(
  goldRespecPrices: readonly number[],
  level: number,
  nodes = 1,
  multiplier = 1,
): number {
  if (goldRespecPrices.length === 0 || nodes <= 0 || multiplier <= 0) {
    return 0;
  }
  const idx = Math.max(0, Math.min(goldRespecPrices.length - 1, Math.floor(level) - 1));
  const unit = goldRespecPrices[idx] ?? 0;
  return unit * Math.floor(nodes) * multiplier;
}

export function lookupRune(catalog: RuneInstillCatalog, query: string): RuneEntry | null {
  return catalog.runesByKey.get(normalizeLookupKey(query)) ?? null;
}

export function lookupInstill(catalog: RuneInstillCatalog, query: string): InstillRecipe | null {
  const trimmed = query.trim();
  if (/^\d+$/.test(trimmed)) {
    return catalog.instillsByNodeId.get(Number.parseInt(trimmed, 10)) ?? null;
  }
  const key = normalizeLookupKey(trimmed);
  const direct = catalog.instillsByKey.get(key);
  if (direct !== undefined) {
    return direct;
  }
  const folded = foldHan(key);
  return folded !== key ? (catalog.instillsByKey.get(folded) ?? null) : null;
}

export function searchInstills(
  catalog: RuneInstillCatalog,
  query: string,
  limit = 20,
  extraTwByEn?: ReadonlyMap<string, string> | undefined,
): readonly InstillRecipe[] {
  const q = normalizeLookupKey(query);
  if (q.length === 0) {
    return catalog.instills.slice(0, Math.max(0, limit));
  }
  const qFolded = foldHan(q);
  const exact = lookupInstill(catalog, query);
  const hits: InstillRecipe[] = exact !== null ? [exact] : [];
  const seen = new Set<number>(exact !== null ? [exact.nodeId] : []);

  // Pass 1: exact match on runtime zh-rTW names (when supplied via extraTwByEn).
  if (extraTwByEn !== undefined && extraTwByEn.size > 0 && hits.length < limit) {
    for (const inst of catalog.instills) {
      if (seen.has(inst.nodeId)) {
        continue;
      }
      const tw = inst.zhTw ?? extraTwByEn.get(inst.name.toLowerCase()) ?? "";
      if (tw.length === 0) {
        continue;
      }
      const twKey = normalizeLookupKey(tw);
      if (twKey === q || foldHan(twKey) === qFolded) {
        hits.push(inst);
        seen.add(inst.nodeId);
        if (hits.length >= limit) {
          return hits;
        }
      }
    }
  }

  // Pass 2: substring match across EN, zhCn, zhTw (catalog + runtime), and stats (with foldHan).
  for (const inst of catalog.instills) {
    if (seen.has(inst.nodeId)) {
      continue;
    }
    const tw = inst.zhTw ?? extraTwByEn?.get(inst.name.toLowerCase()) ?? "";
    const blob = `${inst.name.toLowerCase()} ${inst.zhCn.toLowerCase()} ${tw.toLowerCase()} ${inst.stats.join(" ").toLowerCase()}`;
    if (blob.includes(q) || (qFolded.length > 0 && foldHan(blob).includes(qFolded))) {
      hits.push(inst);
      seen.add(inst.nodeId);
      if (hits.length >= limit) {
        break;
      }
    }
  }
  return hits;
}

export function lookupInstillByRecipe(
  catalog: RuneInstillCatalog,
  s1: string,
  s2: string,
  s3: string,
): InstillRecipe | null {
  const e1 = catalog.emotionsByKey.get(normalizeLookupKey(s1));
  const e2 = catalog.emotionsByKey.get(normalizeLookupKey(s2));
  const e3 = catalog.emotionsByKey.get(normalizeLookupKey(s3));
  if (e1 === undefined || e2 === undefined || e3 === undefined) {
    return null;
  }
  return catalog.instillsByRecipe.get(recipeKey(e1.short, e2.short, e3.short)) ?? null;
}

function registerRuneRenameAliases(
  runesByKey: Map<string, RuneEntry>,
  boundNames: Set<string>,
): void {
  // Bidirectional 0.5.5 <-> 1.0 rune rename aliases (e.g. Rune of Acrobatics <-> Rune of Liberation).
  for (const [legacy, current] of POE2_RUNE_RENAME_PAIRS) {
    const legacyKey = normalizeLookupKey(legacy);
    const currentKey = normalizeLookupKey(current);
    const legacyEntry = runesByKey.get(legacyKey);
    const currentEntry = runesByKey.get(currentKey);
    if (legacyEntry !== undefined && currentEntry === undefined) {
      runesByKey.set(currentKey, legacyEntry);
      if (legacyEntry.isSocketBound) {
        boundNames.add(current);
      }
    } else if (currentEntry !== undefined && legacyEntry === undefined) {
      runesByKey.set(legacyKey, currentEntry);
      if (currentEntry.isSocketBound) {
        boundNames.add(legacy);
      }
    }
  }
}

function parseEmotions(rawEmotions: unknown): {
  readonly emotions: readonly EmotionEntry[];
  readonly emotionsByKey: ReadonlyMap<string, EmotionEntry>;
} {
  const emotions: EmotionEntry[] = [];
  const emotionsByKey = new Map<string, EmotionEntry>();
  if (Array.isArray(rawEmotions)) {
    for (const e of rawEmotions) {
      if (!isRecord(e)) {
        continue;
      }
      const shortName = readStringOr(e, "short").trim();
      if (shortName.length === 0) {
        continue;
      }
      const em: EmotionEntry = {
        short: shortName,
        legacyName: readStringOr(e, "legacy_name"),
        liveName: readStringOr(e, "live_name"),
        metadataId: readStringOr(e, "metadata_id"),
        tierLevel: Math.floor(readNumberOr(e, "tier_level", 1)),
        zhCn: readStringOr(e, "zh_cn"),
        zhTw: readStringOr(e, "zh_tw"),
      };
      emotions.push(em);
      for (const alias of [em.short, em.legacyName, em.liveName, em.zhCn, em.zhTw]) {
        if (alias.length > 0) {
          emotionsByKey.set(normalizeLookupKey(alias), em);
        }
      }
    }
  }

  // Register all exact aliases first so a folded spelling cannot shadow an exact key.
  for (const [key, emotion] of [...emotionsByKey]) {
    const folded = foldHan(key);
    if (folded !== key && !emotionsByKey.has(folded)) {
      emotionsByKey.set(folded, emotion);
    }
  }

  return { emotions, emotionsByKey };
}

export function parseRuneInstillCatalog(raw: unknown): Result<RuneInstillCatalog> {
  if (!isRecord(raw)) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "rune_instill_catalog payload must be a JSON object",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }

  const runes: RuneEntry[] = [];
  const runesByKey = new Map<string, RuneEntry>();
  const boundNames = new Set<string>();

  if (Array.isArray(raw.runes)) {
    for (const r of raw.runes) {
      if (!isRecord(r)) {
        continue;
      }
      const name = readStringOr(r, "name").trim();
      if (name.length === 0) {
        continue;
      }
      const slotsObj: Record<string, RuneSlotEffect> = {};
      if (isRecord(r.slots)) {
        for (const [skey, sval] of Object.entries(r.slots)) {
          if (!isRecord(sval)) {
            continue;
          }
          slotsObj[skey] = {
            slotKey: skey,
            kind: readStringOr(sval, "kind", "Rune"),
            reqLevel: Math.floor(readNumberOr(sval, "req_level", 0)),
            isSocketBound: readBooleanOr(sval, "is_socket_bound", false),
            stats: readStringArray(sval, "stats"),
            bonded: readStringArray(sval, "bonded"),
          };
        }
      }
      const rawLimit = readNumberOr(r, "limit", 0);
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
      const rawLimitId =
        readOptionalString(r, "limit_id")?.trim() || readOptionalString(r, "limitId")?.trim();
      const limitId = rawLimitId !== undefined && rawLimitId.length > 0 ? rawLimitId : undefined;
      const entry: RuneEntry = {
        name,
        zhCn: readStringOr(r, "zh_cn"),
        zhTw: readStringOr(r, "zh_tw"),
        kind: readStringOr(r, "kind", "Rune"),
        isSocketBound: readBooleanOr(r, "is_socket_bound", false),
        reqLevel: Math.floor(readNumberOr(r, "req_level", 0)),
        ...(limit !== undefined ? { limit } : {}),
        ...(limitId !== undefined ? { limitId } : {}),
        slots: slotsObj,
      };
      runes.push(entry);
      if (entry.isSocketBound) {
        boundNames.add(entry.name);
      }
      for (const alias of [entry.name, entry.zhCn, entry.zhTw]) {
        if (alias.length > 0) {
          runesByKey.set(normalizeLookupKey(alias), entry);
        }
      }
    }
  }

  registerRuneRenameAliases(runesByKey, boundNames);

  const { emotions, emotionsByKey } = parseEmotions(raw.emotions);

  const excludedJewelEmotions = new Set<string>(readStringArray(raw, "excluded_jewel_emotions"));

  const instills: InstillRecipe[] = [];
  const instillsByKey = new Map<string, InstillRecipe>();
  const instillsByNodeId = new Map<number, InstillRecipe>();
  const instillsByRecipe = new Map<string, InstillRecipe>();

  if (Array.isArray(raw.instills)) {
    for (const ins of raw.instills) {
      if (!isRecord(ins)) {
        continue;
      }
      const rec = readStringArray(ins, "recipe");
      const r0 = rec[0];
      const r1 = rec[1];
      const r2 = rec[2];
      if (rec.length !== 3 || r0 === undefined || r1 === undefined || r2 === undefined) {
        continue;
      }
      const zhTw = readStringOr(ins, "zh_tw").trim();
      const item: InstillRecipe = {
        nodeId: Math.floor(readNumberOr(ins, "node_id", 0)),
        name: readStringOr(ins, "name"),
        zhCn: readStringOr(ins, "zh_cn"),
        ...(zhTw.length > 0 ? { zhTw } : {}),
        recipe: [r0, r1, r2],
        stats: readStringArray(ins, "stats"),
      };
      instills.push(item);
      instillsByNodeId.set(item.nodeId, item);
      instillsByRecipe.set(recipeKey(r0, r1, r2), item);
      for (const alias of [item.name, item.zhCn, item.zhTw ?? ""]) {
        if (alias.length > 0) {
          const norm = normalizeLookupKey(alias);
          instillsByKey.set(norm, item);
          const folded = foldHan(norm);
          if (folded !== norm && !instillsByKey.has(folded)) {
            instillsByKey.set(folded, item);
          }
        }
      }
    }
  }

  const goldRespecPrices: number[] = [];
  if (Array.isArray(raw.gold_respec_prices)) {
    for (const val of raw.gold_respec_prices) {
      if (typeof val === "number" && Number.isFinite(val)) {
        goldRespecPrices.push(Math.floor(val));
      }
    }
  }

  const spiritSupports: SpiritSupportEntry[] = [];
  const spiritSupportsByKey = new Map<string, SpiritSupportEntry>();
  if (Array.isArray(raw.spirit_supports)) {
    for (const sp of raw.spirit_supports) {
      if (!isRecord(sp)) {
        continue;
      }
      const name = readStringOr(sp, "name").trim();
      if (name.length === 0) {
        continue;
      }
      const downgradeRaw = readOptionalString(sp, "downgrade_to");
      const sEnt: SpiritSupportEntry = {
        name,
        skillId: readStringOr(sp, "skill_id"),
        spiritCost: Math.floor(readNumberOr(sp, "spirit_cost", 0)),
        zhCn: readStringOr(sp, "zh_cn"),
        downgradeTo: downgradeRaw !== undefined && downgradeRaw.length > 0 ? downgradeRaw : null,
      };
      spiritSupports.push(sEnt);
      for (const alias of [sEnt.name, sEnt.skillId, sEnt.zhCn]) {
        if (alias.length > 0) {
          spiritSupportsByKey.set(normalizeLookupKey(alias), sEnt);
        }
      }
    }
  }

  return ok({
    version: readStringOr(raw, "version", "0.5.5"),
    runes,
    runesByKey,
    socketBoundNames: boundNames,
    emotions,
    emotionsByKey,
    excludedJewelEmotions,
    instills,
    instillsByKey,
    instillsByNodeId,
    instillsByRecipe,
    goldRespecPrices,
    spiritSupports,
    spiritSupportsByKey,
  });
}
