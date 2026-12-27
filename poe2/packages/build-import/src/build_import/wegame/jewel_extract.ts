// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  isUnknownArray,
  ownValue,
  POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { trimTrailingColons } from "./fallback_matchers.js";
import { resolveJewelBaseFromMetadataId } from "./tables.js";
import { cleanWeGameText, normWeGameKey, type WeGameTranslator } from "./translate.js";

const PASSIVE_JEWEL_RE = /^PassiveJewel_(\d+)$/;

const JEWEL_RADIUS_BY_OUTER: ReadonlyMap<number, string> = new Map([
  [1000, "Small"],
  [1150, "Medium"],
  [1300, "Large"],
  [1500, "Very Large"],
]);

const JEWEL_RADIUS_BY_OUTER_1_0: ReadonlyMap<number, string> = new Map([
  [840, "Small"],
  [966, "Medium"],
  [1092, "Large"],
  [POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE, "Very Large"],
]);

const EN_UPGRADE_RADIUS_RE = /\bupgrades\s+radius\s+to\s+(very\s+large|large|medium)\b/i;
const ZH_UPGRADE_RADIUS_RE =
  /[将將]\s*[范範][围圍]\s*[升昇][级級][为為]\s*(非常大|[极極]大|大型|大|中等|中型|中)/;

const UPGRADE_RADIUS_TOKENS: ReadonlyMap<string, string> = new Map([
  ["medium", "Medium"],
  ["large", "Large"],
  ["very large", "Very Large"],
  ["中", "Medium"],
  ["中等", "Medium"],
  ["中型", "Medium"],
  ["大", "Large"],
  ["大型", "Large"],
  ["极大", "Very Large"],
  ["極大", "Very Large"],
  ["非常大", "Very Large"],
]);

const UPGRADE_RADIUS_RANK: ReadonlyMap<string, number> = new Map([
  ["Medium", 1],
  ["Large", 2],
  ["Very Large", 3],
]);

const VALID_JEWEL_RADIUS_LABELS: ReadonlyMap<string, string> = new Map([
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
  ["very large", "Very Large"],
  ["variable", "Variable"],
  ["小", "Small"],
  ["小型", "Small"],
  ["小范围", "Small"],
  ["中", "Medium"],
  ["中等", "Medium"],
  ["中型", "Medium"],
  ["中范围", "Medium"],
  ["大", "Large"],
  ["大型", "Large"],
  ["大范围", "Large"],
  ["极大", "Very Large"],
  ["非常大", "Very Large"],
  ["极大范围", "Very Large"],
  ["可变", "Variable"],
  ["变动", "Variable"],
]);

/**
 * Default PoB2 `Radius:` for unique/timeless jewels that require `jewelRadiusIndex`
 * in `PassiveSpec.lua:NodesInIntuitiveLeapLikeRadius` when `jewel_radius_meta` omits radius.
 */
const UNIQUE_JEWEL_DEFAULT_RADIUS: ReadonlyMap<string, string> = new Map([
  ["From Nothing", "Small"],
  ["Against the Darkness", "Small"],
  ["Controlled Metamorphosis", "Variable"],
  ["Heroic Tragedy", "Very Large"],
  ["Undying Hate", "Very Large"],
]);

type JewelModBucket =
  | "implicitMods"
  | "enchantMods"
  | "explicitMods"
  | "craftedMods"
  | "fracturedMods"
  | "desecratedMods"
  | "mutatedMods";

const JEWEL_MOD_GROUP_KIND_MAP: ReadonlyMap<
  string,
  { readonly bucket: JewelModBucket; readonly corrupted?: boolean | undefined }
> = new Map([
  ["implicit", { bucket: "implicitMods" }],
  ["implicitmods", { bucket: "implicitMods" }],
  ["隐性", { bucket: "implicitMods" }],
  ["基底", { bucket: "implicitMods" }],
  ["corrupted", { bucket: "implicitMods", corrupted: true }],
  ["corruptedmods", { bucket: "implicitMods", corrupted: true }],
  ["腐化", { bucket: "implicitMods", corrupted: true }],
  ["已腐化", { bucket: "implicitMods", corrupted: true }],
  ["enchant", { bucket: "enchantMods" }],
  ["enchantmods", { bucket: "enchantMods" }],
  ["附魔", { bucket: "enchantMods" }],
  ["fractured", { bucket: "fracturedMods" }],
  ["fracturedmods", { bucket: "fracturedMods" }],
  ["分裂", { bucket: "fracturedMods" }],
  ["desecrated", { bucket: "desecratedMods" }],
  ["desecratedmods", { bucket: "desecratedMods" }],
  ["亵渎", { bucket: "desecratedMods" }],
  ["mutated", { bucket: "mutatedMods" }],
  ["mutatedmods", { bucket: "mutatedMods" }],
  ["变异", { bucket: "mutatedMods" }],
  ["crafted", { bucket: "craftedMods" }],
  ["craftedmods", { bucket: "craftedMods" }],
  ["工艺", { bucket: "craftedMods" }],
]);

export function parseJewelDataString(raw: string): Record<string, unknown>[] {
  const text = raw.trim();
  if (text.length === 0) {
    return [];
  }
  let parsed: unknown = null;
  for (const cand of [text, text.replaceAll('\\"', '"')]) {
    try {
      parsed = JSON.parse(cand);
      break;
    } catch {
      // Try unescaped fallback.
    }
  }
  if (!Array.isArray(parsed)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid WeGame GetJewels.jewel_data JSON payload.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parsed.filter((e): e is Record<string, unknown> => isRecord(e));
}

function isPatch10OrLaterTreeVersion(treeVersion: string | undefined): boolean {
  if (treeVersion === undefined) {
    return false;
  }
  const m = /^(\d+)(?:[._]|$)/.exec(treeVersion.trim());
  if (m?.[1] === undefined) {
    return false;
  }
  return Number.parseInt(m[1], 10) >= 1;
}

function snapNumericJewelRadius(radiusNum: number, usePatch10Scale: boolean): string | null {
  if (!Number.isFinite(radiusNum) || radiusNum <= 0) {
    return null;
  }
  if (usePatch10Scale) {
    const exact = JEWEL_RADIUS_BY_OUTER_1_0.get(radiusNum);
    if (exact !== undefined) {
      return exact;
    }
    if (radiusNum <= 903) return "Small";
    if (radiusNum <= 1029) return "Medium";
    if (radiusNum <= 1176) return "Large";
    return "Very Large";
  }
  const exact = JEWEL_RADIUS_BY_OUTER.get(radiusNum);
  if (exact !== undefined) {
    return exact;
  }
  if (radiusNum <= 1075) return "Small";
  if (radiusNum <= 1225) return "Medium";
  if (radiusNum <= 1400) return "Large";
  return "Very Large";
}

function parseRadiusLabelString(raw: string): string | null {
  const cleaned = normWeGameKey(cleanWeGameText(raw)).toLowerCase();
  if (cleaned.length === 0) {
    return null;
  }
  return VALID_JEWEL_RADIUS_LABELS.get(cleaned) ?? null;
}

function extractRadiusUpgradeFromText(rawText: string): string | null {
  const cleaned = normWeGameKey(cleanWeGameText(rawText));
  if (cleaned.length === 0) {
    return null;
  }
  const enMatch = EN_UPGRADE_RADIUS_RE.exec(cleaned);
  if (enMatch?.[1] !== undefined) {
    const norm = enMatch[1].replace(/\s+/g, " ").trim().toLowerCase();
    return UPGRADE_RADIUS_TOKENS.get(norm) ?? null;
  }
  const zhMatch = ZH_UPGRADE_RADIUS_RE.exec(cleaned);
  if (zhMatch?.[1] !== undefined) {
    return UPGRADE_RADIUS_TOKENS.get(zhMatch[1]) ?? null;
  }
  return null;
}

function extractRadiusUpgradeFromBuckets(
  buckets: Readonly<Record<JewelModBucket, readonly unknown[]>>,
): string | null {
  let bestLabel: string | null = null;
  let bestRank = 0;
  for (const entries of Object.values(buckets)) {
    for (const entry of entries) {
      const raw =
        typeof entry === "string"
          ? entry
          : isRecord(entry)
            ? (readOptionalString(entry, "description") ?? "")
            : "";
      if (raw.length === 0) {
        continue;
      }
      for (const line of raw.split(/\r?\n/)) {
        const label = extractRadiusUpgradeFromText(line);
        if (label === null) {
          continue;
        }
        const rank = UPGRADE_RADIUS_RANK.get(label) ?? 0;
        if (rank > bestRank) {
          bestRank = rank;
          bestLabel = label;
        }
      }
    }
  }
  return bestLabel;
}

function extractRadiusFromJewelProperties(
  jewel: Readonly<Record<string, unknown>>,
  usePatch10Scale: boolean,
): string | null {
  const directNum = readOptionalNumber(jewel, "radius");
  if (directNum !== undefined) {
    return snapNumericJewelRadius(directNum, usePatch10Scale);
  }
  const directStr = readOptionalString(jewel, "radius");
  if (directStr !== undefined) {
    const parsed = parseRadiusLabelString(directStr);
    if (parsed !== null) {
      return parsed;
    }
  }
  if (!isUnknownArray(jewel.properties)) {
    return null;
  }
  for (const prop of jewel.properties) {
    if (!isRecord(prop)) {
      continue;
    }
    const name = trimTrailingColons(
      normWeGameKey(cleanWeGameText(readOptionalString(prop, "name") ?? "")),
    )
      .trim()
      .toLowerCase();
    if (name !== "radius" && name !== "范围") {
      continue;
    }
    if (!isUnknownArray(prop.values) || !isUnknownArray(prop.values[0])) {
      continue;
    }
    const first = prop.values[0][0];
    if (typeof first === "number") {
      return snapNumericJewelRadius(first, usePatch10Scale);
    }
    if (typeof first === "string") {
      const parsed = parseRadiusLabelString(first);
      if (parsed !== null) {
        return parsed;
      }
    }
  }
  return null;
}

function resolveNumericMetaRadius(
  meta: Readonly<Record<string, unknown>> | null,
  usePatch10Scale: boolean,
): string | null {
  if (meta === null) {
    return null;
  }
  const radiusNum = readOptionalNumber(meta, "radius");
  return radiusNum !== undefined ? snapNumericJewelRadius(radiusNum, usePatch10Scale) : null;
}

function resolveStringMetaRadius(meta: Readonly<Record<string, unknown>> | null): string | null {
  if (meta === null) {
    return null;
  }
  const radiusStr = readOptionalString(meta, "radius");
  return radiusStr !== undefined ? parseRadiusLabelString(radiusStr) : null;
}

export function resolveJewelSlotMeta(
  socketId: string,
  radiusMetaMap: Readonly<Record<string, unknown>> | null,
): Readonly<Record<string, unknown>> | null {
  if (radiusMetaMap === null) {
    return null;
  }
  const s = socketId.trim();
  const m = PASSIVE_JEWEL_RE.exec(s);
  const slotKey = m?.[1] ?? s;
  const raw = ownValue(radiusMetaMap, slotKey);
  return isRecord(raw) ? raw : null;
}

export function resolveJewelNodeId(
  socketId: string,
  jewelSlots: Readonly<Record<number, number>>,
): number | null {
  const s = socketId.trim();
  const m = PASSIVE_JEWEL_RE.exec(s);
  if (m?.[1] !== undefined) {
    return jewelSlots[Number.parseInt(m[1], 10)] ?? null;
  }
  return /^\d+$/.test(s) ? Number.parseInt(s, 10) : null;
}

const JEWEL_MOD_FLAG_KEYS = ["corrupted", "fractured", "crafted", "desecrated", "mutated"] as const;

function wrapModWithFlags(entry: unknown, extraFlags: Readonly<Record<string, boolean>>): unknown {
  if (Object.keys(extraFlags).length === 0) {
    return entry;
  }
  if (typeof entry === "string") {
    return { description: entry, flags: { ...extraFlags } };
  }
  if (isRecord(entry)) {
    const mergedFlags: Record<string, boolean> = {};
    for (const key of JEWEL_MOD_FLAG_KEYS) {
      const topVal = readOptionalBoolean(entry, key);
      if (topVal !== undefined) {
        mergedFlags[key] = topVal;
      }
    }
    if (isRecord(entry.flags)) {
      for (const key of JEWEL_MOD_FLAG_KEYS) {
        const flagVal = readOptionalBoolean(entry.flags, key);
        if (flagVal !== undefined) {
          mergedFlags[key] = flagVal;
        }
      }
    }
    return { ...entry, flags: { ...mergedFlags, ...extraFlags } };
  }
  return entry;
}

function classifyModDescriptionGroup(grp: Readonly<Record<string, unknown>>): {
  readonly bucket: JewelModBucket;
  readonly extraFlags: Record<string, boolean>;
} {
  const extraFlags: Record<string, boolean> = {};
  const flagSrc = isRecord(grp.flags) ? grp.flags : grp;
  for (const key of ["corrupted", "fractured", "desecrated", "mutated", "crafted"] as const) {
    if (readOptionalBoolean(flagSrc, key) === true) {
      extraFlags[key] = true;
    }
  }

  const numericType = readOptionalNumber(grp, "type");
  if (numericType === 1) {
    extraFlags.fractured = true;
    return { bucket: "fracturedMods", extraFlags };
  }
  if (numericType === 2) {
    extraFlags.desecrated = true;
    return { bucket: "desecratedMods", extraFlags };
  }
  if (numericType === 3) {
    extraFlags.crafted = true;
    return { bucket: "craftedMods", extraFlags };
  }

  for (const field of ["type", "mod_type", "tag", "name"] as const) {
    const raw = readOptionalString(grp, field);
    if (raw === undefined || raw.trim().length === 0) {
      continue;
    }
    const key = normWeGameKey(cleanWeGameText(raw)).toLowerCase();
    const mapped = JEWEL_MOD_GROUP_KIND_MAP.get(key);
    if (mapped !== undefined) {
      if (mapped.corrupted === true) {
        extraFlags.corrupted = true;
      }
      return { bucket: mapped.bucket, extraFlags };
    }
  }

  if (readOptionalBoolean(flagSrc, "implicit") === true) {
    return { bucket: "implicitMods", extraFlags };
  }
  if (readOptionalBoolean(flagSrc, "enchant") === true) {
    return { bucket: "enchantMods", extraFlags };
  }
  if (extraFlags.corrupted === true) {
    return { bucket: "implicitMods", extraFlags };
  }
  if (extraFlags.desecrated === true) {
    return { bucket: "desecratedMods", extraFlags };
  }
  if (extraFlags.fractured === true) {
    return { bucket: "fracturedMods", extraFlags };
  }
  if (extraFlags.mutated === true) {
    return { bucket: "mutatedMods", extraFlags };
  }
  if (extraFlags.crafted === true) {
    return { bucket: "craftedMods", extraFlags };
  }
  return { bucket: "explicitMods", extraFlags };
}

/**
 * Synthesize a PoB2-renderable WeGame item record from a `GetJewels` entry,
 * preserving implicit/corrupted/desecrated/fractured/mutated/crafted metadata,
 * corruption/sanctified/mirrored states, and required `Radius:` labels.
 */
export function synthesizeWeGameJewelItem(
  jewel: Readonly<Record<string, unknown>>,
  slotMeta: Readonly<Record<string, unknown>> | null,
  translator: WeGameTranslator,
  treeVersion?: string | undefined,
): Record<string, unknown> {
  const buckets: Record<JewelModBucket, unknown[]> = {
    implicitMods: [],
    enchantMods: [],
    explicitMods: [],
    craftedMods: [],
    fracturedMods: [],
    desecratedMods: [],
    mutatedMods: [],
  };

  for (const field of [
    "implicitMods",
    "enchantMods",
    "explicitMods",
    "craftedMods",
    "fracturedMods",
    "desecratedMods",
    "mutatedMods",
  ] as const) {
    const direct = jewel[field];
    if (Array.isArray(direct)) {
      buckets[field].push(...direct);
    }
  }

  if (Array.isArray(jewel.mod_descriptions)) {
    for (const grp of jewel.mod_descriptions) {
      if (!isRecord(grp) || !Array.isArray(grp.values)) {
        continue;
      }
      const { bucket, extraFlags } = classifyModDescriptionGroup(grp);
      for (const val of grp.values) {
        buckets[bucket].push(wrapModWithFlags(val, extraFlags));
      }
    }
  }

  const metaTypeRaw = slotMeta !== null ? (readOptionalString(slotMeta, "type") ?? "") : "";
  const metaTypeBase =
    metaTypeRaw.length > 0
      ? resolveJewelBaseFromMetadataId(`metadata/items/jewels/${metaTypeRaw}`)
      : null;
  const rawJewelId = (readOptionalString(jewel, "id") ?? "").trim();
  const rawJewelName = (readOptionalString(jewel, "name") ?? "").trim();
  // Never fall back to opaque hex `jewel.id` hashes as an item base type.
  const jewelBase =
    resolveJewelBaseFromMetadataId(rawJewelId) ??
    (rawJewelName.length > 0 ? rawJewelName : null) ??
    metaTypeBase ??
    "Ruby";

  const displayName = (readOptionalString(jewel, "display_name") ?? "").trim();
  const frameType = readOptionalNumber(jewel, "rarity") ?? 2;
  const translatedUniqueName =
    displayName.length > 0 ? translator.translateItemName(displayName, true).translated : "";
  const translatedBase = translator.translateItemName(jewelBase, false).translated;

  const usePatch10Scale = isPatch10OrLaterTreeVersion(treeVersion);
  const hasVariableRadiusMin =
    slotMeta !== null && (readOptionalNumber(slotMeta, "radiusMin") ?? 0) > 0;
  const fixedUniqueRadius =
    UNIQUE_JEWEL_DEFAULT_RADIUS.get(translatedUniqueName) ??
    (translatedBase === "Timeless Jewel" ? "Very Large" : null);
  const jewelRadiusLabel = hasVariableRadiusMin
    ? "Variable"
    : (fixedUniqueRadius ??
      extractRadiusUpgradeFromBuckets(buckets) ??
      resolveNumericMetaRadius(slotMeta, usePatch10Scale) ??
      resolveStringMetaRadius(slotMeta) ??
      extractRadiusFromJewelProperties(jewel, usePatch10Scale));

  const jewelLevel = readOptionalNumber(jewel, "level");
  const corrupted = readOptionalBoolean(jewel, "corrupted") === true;
  const doubleCorrupted =
    readOptionalBoolean(jewel, "doubleCorrupted") === true ||
    readOptionalBoolean(jewel, "double_corrupted") === true;
  const sanctified = readOptionalBoolean(jewel, "sanctified") === true;
  const mirrored = readOptionalBoolean(jewel, "mirrored") === true;

  return {
    baseType: jewelBase,
    name: displayName,
    frameType,
    ...(jewelLevel !== undefined && Number.isInteger(jewelLevel) && jewelLevel > 0
      ? { ilvl: jewelLevel }
      : {}),
    ...(jewelRadiusLabel !== null ? { jewelRadiusLabel } : {}),
    ...(corrupted ? { corrupted: true } : {}),
    ...(doubleCorrupted ? { doubleCorrupted: true } : {}),
    ...(sanctified ? { sanctified: true } : {}),
    ...(mirrored ? { mirrored: true } : {}),
    ...(buckets.implicitMods.length > 0 ? { implicitMods: buckets.implicitMods } : {}),
    ...(buckets.enchantMods.length > 0 ? { enchantMods: buckets.enchantMods } : {}),
    ...(buckets.craftedMods.length > 0 ? { craftedMods: buckets.craftedMods } : {}),
    ...(buckets.fracturedMods.length > 0 ? { fracturedMods: buckets.fracturedMods } : {}),
    ...(buckets.desecratedMods.length > 0 ? { desecratedMods: buckets.desecratedMods } : {}),
    ...(buckets.mutatedMods.length > 0 ? { mutatedMods: buckets.mutatedMods } : {}),
    explicitMods: buckets.explicitMods,
  };
}
