// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  err,
  foldHan,
  ok,
  ownValue,
  type Result,
} from "@pob4agents/core";
import { compareAscii, normalizeLookupKey, roundDecimals } from "../shared/guards.js";
import type { EmotionEntry, InstillRecipe, RuneEntry, RuneInstillCatalog } from "./catalog.js";

export const DEFAULT_EMOTION_PRICES_EX: Readonly<Record<string, number>> = {
  Ire: 0.5,
  Guilt: 1.0,
  Greed: 1.5,
  Paranoia: 4.0,
  Envy: 8.0,
  Disgust: 16.0,
  Despair: 32.0,
  Fear: 65.0,
  Suffering: 120.0,
  Isolation: 220.0,
  Melancholy: 90.0,
  Ferocity: 140.0,
  Contempt: 190.0,
};

export const DEFAULT_RUNE_PRICES_EX: Readonly<Record<string, number>> = {
  "Soul Core of Azcapa": 160.0,
  "Soul Core of Citaqualotl": 22.0,
  "Soul Core of Puhuarte": 14.0,
  "Soul Core of Tacati": 18.0,
  "Soul Core of Jiquani": 16.0,
  "Soul Core of Zalatl": 18.0,
  "Soul Core of Xopec": 12.0,
  "Soul Core of Opiloti": 12.0,
  "Soul Core of Topotante": 12.0,
  "Soul Core of Quipolatl": 20.0,
  "Soul Core of Ticaba": 15.0,
  "Soul Core of Atmohua": 14.0,
  "Soul Core of Cholotl": 12.0,
  "Soul Core of Zantipi": 12.0,
  "Soul Core of Tzamoto": 16.0,
  "Farrul's Rune of the Hunt": 95.0,
  "Farrul's Rune of Grace": 65.0,
  "Farrul's Rune of the Chase": 75.0,
  "Saqawal's Rune of the Sky": 85.0,
  "Hedgewitch Assandra's Rune of Wisdom": 55.0,
  "The Greatwolf's Rune of Claws": 90.0,
  "The Greatwolf's Rune of Willpower": 90.0,
  "Amanamu's Gaze": 110.0,
  "Kurgal's Gaze": 95.0,
  "Tecrod's Gaze": 120.0,
  "Ulaman's Gaze": 110.0,
};

export const DEFAULT_CATALYST_PRICES_EX: Readonly<Record<string, number>> = {
  "Flesh Catalyst": 8.0,
  "Neural Catalyst": 4.0,
  "Carapace Catalyst": 5.0,
  "Uul-Netol's Catalyst": 14.0,
  "Xoph's Catalyst": 6.0,
  "Tul's Catalyst": 6.0,
  "Esh's Catalyst": 6.0,
  "Chayula's Catalyst": 18.0,
  "Reaver Catalyst": 16.0,
  "Sibilant Catalyst": 12.0,
  "Skittering Catalyst": 10.0,
  "Adaptive Catalyst": 15.0,
  "Necrotic Catalyst": 8.0,
};

const LIVE_EMOTION_PREFIXES: readonly string[] = [
  "concentrated liquid ",
  "diluted liquid ",
  "potent liquid ",
  "liquid ",
  "distilled ",
  "浓缩液态",
  "稀释的液态",
  "稀释液态",
  "增幅液态",
  "液态",
  "精炼的",
  "精炼",
];

export interface PriceLookup {
  readonly pricesByKey: Readonly<Record<string, number>>;
  readonly sourceSummary: string;
}

export function isExcludedJewelEmotion(name: string, catalog: RuneInstillCatalog): boolean {
  const s = name.trim().toLowerCase();
  if (s.length === 0) {
    return false;
  }
  if (s.startsWith("ancient ") && s.includes("liquid ")) {
    return true;
  }
  for (const ex of catalog.excludedJewelEmotions) {
    if (s === ex.toLowerCase()) {
      return true;
    }
  }
  return false;
}

export function normalizeEmotionName(
  raw: string,
  catalog: RuneInstillCatalog,
): Result<EmotionEntry> {
  if (isExcludedJewelEmotion(raw, catalog)) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Emotion '${echoArg(raw)}' is a Time-Lost Jewel-only emotion (radiusJewel=true, Ancient prefix) and cannot be used for amulet instillation.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }
  const key = normalizeLookupKey(raw);
  const foldedKey = foldHan(key);
  let found = catalog.emotionsByKey.get(key);
  if (found === undefined && foldedKey !== key) {
    found = catalog.emotionsByKey.get(foldedKey);
  }
  if (found === undefined) {
    for (const candidateKey of foldedKey !== key ? [key, foldedKey] : [key]) {
      for (const pref of LIVE_EMOTION_PREFIXES) {
        if (candidateKey.startsWith(pref)) {
          const tail = candidateKey.slice(pref.length).trim();
          const candidate = catalog.emotionsByKey.get(tail);
          if (candidate !== undefined) {
            found = candidate;
            break;
          }
        }
      }
      if (found !== undefined) {
        break;
      }
    }
  }
  if (found === undefined) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown amulet Liquid Emotion: '${echoArg(raw)}'.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
        },
      ),
    );
  }
  return ok(found);
}

export function resolveEmotionPriceEx(
  emotion: EmotionEntry,
  priceBook?: PriceLookup | undefined,
): readonly [number, string] {
  if (priceBook !== undefined) {
    for (const cand of [emotion.liveName, emotion.legacyName]) {
      const val = priceBook.pricesByKey[normalizeLookupKey(cand)];
      if (val !== undefined && val > 0.0) {
        return [val, priceBook.sourceSummary];
      }
    }
  }
  const base = ownValue(DEFAULT_EMOTION_PRICES_EX, emotion.short) ?? 5.0;
  return [Math.max(0.25, base), "baseline_positive"];
}

export function resolveRunePriceEx(
  rune: RuneEntry,
  priceBook?: PriceLookup | undefined,
): readonly [number, string] {
  if (priceBook !== undefined) {
    const val = priceBook.pricesByKey[normalizeLookupKey(rune.name)];
    if (val !== undefined && val > 0.0) {
      return [val, priceBook.sourceSummary];
    }
  }
  const known = ownValue(DEFAULT_RUNE_PRICES_EX, rune.name);
  if (known !== undefined) {
    return [known, "baseline_positive"];
  }
  const nl = rune.name.toLowerCase();
  if (rune.isSocketBound) {
    return [120.0, "baseline_positive"];
  }
  if (nl.startsWith("lesser ")) {
    return [0.5, "baseline_positive"];
  }
  if (nl.startsWith("greater ")) {
    return [5.0, "baseline_positive"];
  }
  if (nl.startsWith("perfect ")) {
    return [25.0, "baseline_positive"];
  }
  if (nl.startsWith("ancient ")) {
    return [60.0, "baseline_positive"];
  }
  if (nl.startsWith("legacy of ")) {
    return [35.0, "baseline_positive"];
  }
  if (rune.kind === "SoulCore") {
    return [16.0, "baseline_positive"];
  }
  if (rune.kind === "Idol") {
    return [22.0, "baseline_positive"];
  }
  if (rune.reqLevel >= 50) {
    return [30.0, "baseline_positive"];
  }
  if (rune.reqLevel >= 30) {
    return [6.0, "baseline_positive"];
  }
  return [1.5, "baseline_positive"];
}

export function formatOrderedRecipe(
  recipe: readonly [string, string, string],
  catalog: RuneInstillCatalog,
  lang: "en" | "zh-CN" | "zh-TW" = "en",
): Result<string> {
  const parts: string[] = [];
  for (const short of recipe) {
    const res = normalizeEmotionName(short, catalog);
    if (!res.ok) {
      return res;
    }
    const em = res.value;
    if (lang === "zh-TW" && em.zhTw.length > 0) {
      parts.push(`${em.zhTw} (${em.liveName})`);
    } else if (lang === "zh-CN" && em.zhCn.length > 0) {
      parts.push(`${em.zhCn} (${em.liveName})`);
    } else {
      parts.push(em.liveName);
    }
  }
  return ok(
    `[Slot 1: ${parts[0] ?? ""} -> Slot 2: ${parts[1] ?? ""} -> Slot 3: ${parts[2] ?? ""}]`,
  );
}

export interface PricedInstillRecipe {
  readonly nodeId: number;
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw?: string | undefined;
  readonly orderedRecipe: readonly [string, string, string];
  readonly totalCostEx: number;
  readonly priceSources: readonly string[];
}

export function priceInstillRecipe(
  instill: InstillRecipe,
  catalog: RuneInstillCatalog,
  priceBook?: PriceLookup | undefined,
): Result<PricedInstillRecipe> {
  let totalEx = 0.0;
  const sources = new Set<string>();
  for (const short of instill.recipe) {
    const res = normalizeEmotionName(short, catalog);
    if (!res.ok) {
      return res;
    }
    const [px, src] = resolveEmotionPriceEx(res.value, priceBook);
    totalEx += px;
    sources.add(src);
  }
  return ok({
    nodeId: instill.nodeId,
    name: instill.name,
    zhCn: instill.zhCn,
    ...(instill.zhTw !== undefined && instill.zhTw.length > 0 ? { zhTw: instill.zhTw } : {}),
    orderedRecipe: instill.recipe,
    totalCostEx: roundDecimals(Math.max(0.01, totalEx), 3),
    priceSources: [...sources].sort(compareAscii),
  });
}
