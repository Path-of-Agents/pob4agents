// SPDX-License-Identifier: GPL-3.0-only
import {
  type HanScriptSets,
  isRecord,
  isUnknownArray,
  readOptionalString,
  trimOuterChars,
} from "@pob4agents/core";
import { sanitizeOfficialCn } from "./clean_text.js";
import { type CxCatalogAssetDoc, CxCatalogAssetDocSchema } from "./types.js";

/**
 * Keep key canonicalization identical to `@pob4agents/market`'s `resolveCxCanonicalKey` so
 * catalog keys align 1:1 with GGG CX quotes and poecurrency.top quotes.
 */
const CORE_METADATA_KEY_OVERRIDES: Readonly<Record<string, string>> = {
  "Metadata/Items/Currency/CurrencyAddModToRare": "exalted_orb",
  "Metadata/Items/Currency/CurrencyAddModToRare2": "greater_exalted_orb",
  "Metadata/Items/Currency/CurrencyAddModToRare3": "perfect_exalted_orb",
  "Metadata/Items/Currency/CurrencyModValues": "divine_orb",
  "Metadata/Items/Currency/CurrencyRerollRare": "chaos_orb",
  "Metadata/Items/Currency/CurrencyRerollRare2": "greater_chaos_orb",
  "Metadata/Items/Currency/CurrencyRerollRare3": "perfect_chaos_orb",
  "Metadata/Items/Currency/CurrencyUpgradeToMagic": "orb_of_transmutation",
  "Metadata/Items/Currency/CurrencyUpgradeToMagic2": "greater_orb_of_transmutation",
  "Metadata/Items/Currency/CurrencyUpgradeToMagic3": "perfect_orb_of_transmutation",
  "Metadata/Items/Currency/CurrencyAddModToMagic": "orb_of_augmentation",
  "Metadata/Items/Currency/CurrencyAddModToMagic2": "greater_orb_of_augmentation",
  "Metadata/Items/Currency/CurrencyAddModToMagic3": "perfect_orb_of_augmentation",
  "Metadata/Items/Currency/CurrencyUpgradeMagicToRare": "regal_orb",
  "Metadata/Items/Currency/CurrencyUpgradeMagicToRare2": "greater_regal_orb",
  "Metadata/Items/Currency/CurrencyUpgradeMagicToRare3": "perfect_regal_orb",
  "Metadata/Items/Currency/CurrencyUpgradeToRare": "orb_of_alchemy",
  "Metadata/Items/Currency/CurrencyRemoveMod": "orb_of_annulment",
  "Metadata/Items/Currency/CurrencyFractureRare": "fracturing_orb",
  "Metadata/Items/Currency/CurrencyCorrupt": "vaal_orb",
  "Metadata/Items/Currency/CurrencyDuplicate": "mirror_of_kalandra",
  "Metadata/Items/Currency/CurrencyAddEquipmentSocket": "artificers_orb",
  "Metadata/Items/Currency/CurrencyWeaponQuality": "blacksmiths_whetstone",
  "Metadata/Items/Currency/CurrencyArmourQuality": "armourers_scrap",
  "Metadata/Items/Currency/CurrencyCasterWeaponQuality": "arcanists_etcher",
  "Metadata/Items/Currency/CurrencyGemQuality": "gemcutters_prism",
};

export function canonicalizeCxItemKey(enName: string, metadata?: string): string {
  if (metadata !== undefined && Object.hasOwn(CORE_METADATA_KEY_OVERRIDES, metadata)) {
    const override = CORE_METADATA_KEY_OVERRIDES[metadata];
    if (override !== undefined) {
      return override;
    }
  }
  return trimOuterChars(
    enName
      .trim()
      .toLowerCase()
      .replaceAll("'", "")
      .replaceAll("’", "")
      .replace(/[^a-z0-9]+/g, "_"),
    "_",
  );
}

function extractCxMetadataSet(cxSnapshot: unknown): Set<string> {
  const metas = new Set<string>();
  if (!isRecord(cxSnapshot) || !isUnknownArray(cxSnapshot.markets)) {
    return metas;
  }
  for (const m of cxSnapshot.markets) {
    if (!isRecord(m)) continue;
    const marketId = readOptionalString(m, "market_id") ?? "";
    for (const part of marketId.split("|")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        metas.add(trimmed);
      }
    }
  }
  return metas;
}

function buildStaticMaps(
  intlStatic: unknown,
  cnStatic: unknown,
): {
  readonly enToCn: Map<string, string>;
  readonly enToCategory: Map<string, string>;
} {
  const cnById = new Map<string, string>();
  if (isRecord(cnStatic) && isUnknownArray(cnStatic.result)) {
    for (const cat of cnStatic.result) {
      if (!isRecord(cat) || !isUnknownArray(cat.entries)) continue;
      for (const entry of cat.entries) {
        if (!isRecord(entry)) continue;
        const id = readOptionalString(entry, "id");
        const text = readOptionalString(entry, "text");
        if (id !== undefined && text !== undefined && text.trim().length > 0) {
          cnById.set(id, text.trim());
        }
      }
    }
  }
  const enToCn = new Map<string, string>();
  const enToCategory = new Map<string, string>();
  if (isRecord(intlStatic) && isUnknownArray(intlStatic.result)) {
    for (const cat of intlStatic.result) {
      if (!isRecord(cat) || !isUnknownArray(cat.entries)) continue;
      const catId = readOptionalString(cat, "id") ?? "Currency";
      for (const entry of cat.entries) {
        if (!isRecord(entry)) continue;
        const id = readOptionalString(entry, "id");
        const text = readOptionalString(entry, "text")?.trim();
        if (id === undefined || text === undefined || text.length === 0) continue;
        enToCategory.set(text, catId);
        const cnText = cnById.get(id);
        if (cnText !== undefined) {
          enToCn.set(text, cnText);
        }
      }
    }
  }
  return { enToCn, enToCategory };
}

function buildPoeCurrencyCnMap(summary: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!isRecord(summary)) return out;
  for (const cat of Object.values(summary)) {
    if (!isRecord(cat) || !isUnknownArray(cat.items)) continue;
    for (const row of cat.items) {
      if (!isRecord(row)) continue;
      const en = readOptionalString(row, "engname")?.trim();
      const cn = readOptionalString(row, "item_name")?.trim();
      if (en !== undefined && en.length > 0 && cn !== undefined && cn.length > 0) {
        out.set(en, cn);
      }
    }
  }
  return out;
}

function inferCategory(metadata: string, en: string, staticCat: string | undefined): string {
  if (staticCat !== undefined && staticCat.length > 0) {
    return staticCat;
  }
  const lowMeta = metadata.toLowerCase();
  const lowEn = en.toLowerCase();
  if (lowMeta.includes("/gems/supportgem") || lowMeta.includes("/gem/supportgem")) {
    return "LineageSupportGems";
  }
  if (lowMeta.includes("/gems/") || lowMeta.includes("/gem/") || lowEn.includes("uncut ")) {
    return "UncutGems";
  }
  if (lowMeta.includes("/soulcores/")) return "Runes";
  if (lowMeta.includes("/expedition/")) return "Expedition";
  if (lowMeta.includes("/pinnacle/") || lowMeta.includes("/mapfragments/")) return "Fragments";
  if (lowMeta.includes("/ultimatum/")) return "Fragments";
  if (lowEn.includes("essence")) return "Essences";
  if (lowEn.includes("omen")) return "Ritual";
  if (lowEn.includes("catalyst") || lowEn.includes("breach")) return "Breach";
  if (lowEn.includes("emotion") || lowEn.includes("simulacrum")) return "Delirium";
  if (lowEn.includes("abyss")) return "Abyss";
  return "Currency";
}

export interface BuildCxCatalogParams {
  readonly cxSnapshot: unknown;
  readonly repoeBaseItems: unknown;
  readonly repoeGems?: unknown;
  readonly intlStatic: unknown;
  readonly cnStatic: unknown;
  readonly poeCurrencySummary?: unknown;
  readonly localEnToCn?: ReadonlyMap<string, string> | undefined;
  readonly scriptSets: HanScriptSets;
  readonly patch?: string | undefined;
}

/**
 * Build `cx_catalog_1_0.json.gz` from live GGG CX snapshot + RePoE base_items +
 * official INTL/CN `trade2/data/static` + optional poecurrency/local CN maps.
 */
export function buildCxCatalogAsset(params: BuildCxCatalogParams): CxCatalogAssetDoc {
  const metas = extractCxMetadataSet(params.cxSnapshot);
  if (metas.size === 0) {
    throw new Error("cx_catalog: no Metadata paths found in GGG CX snapshot");
  }
  if (!isRecord(params.repoeBaseItems)) {
    throw new Error("cx_catalog: repoeBaseItems must be a JSON object");
  }

  const gemByMeta = new Map<string, string>();
  if (isRecord(params.repoeGems)) {
    for (const g of Object.values(params.repoeGems)) {
      if (!isRecord(g) || !isRecord(g.base_item)) continue;
      const id = readOptionalString(g.base_item, "id");
      const name = readOptionalString(g.base_item, "display_name");
      if (id !== undefined && name !== undefined) {
        gemByMeta.set(id, name.trim());
      }
    }
  }

  const { enToCn: staticEnToCn, enToCategory } = buildStaticMaps(
    params.intlStatic,
    params.cnStatic,
  );
  const pcEnToCn = buildPoeCurrencyCnMap(params.poeCurrencySummary);

  const sortedMetas = [...metas].sort((a, b) => a.localeCompare(b));
  const usedKeys = new Set<string>();
  const items: {
    readonly key: string;
    readonly metadata: string;
    readonly en: string;
    readonly cn: string;
    readonly category: string;
  }[] = [];

  for (const metadata of sortedMetas) {
    const bi = Object.hasOwn(params.repoeBaseItems, metadata)
      ? params.repoeBaseItems[metadata]
      : undefined;
    const enFromBi = isRecord(bi) ? readOptionalString(bi, "name")?.trim() : undefined;
    const en = enFromBi ?? gemByMeta.get(metadata) ?? "";
    if (en.length === 0) {
      throw new Error(`cx_catalog: missing English name for GGG CX metadata '${metadata}'`);
    }

    const baseKey = canonicalizeCxItemKey(en, metadata);
    let key = baseKey;
    if (usedKeys.has(key)) {
      const tail = metadata.split("/").pop() ?? metadata;
      key = `${baseKey}_${canonicalizeCxItemKey(tail)}`;
    }
    usedKeys.add(key);

    const rawCn = staticEnToCn.get(en) ?? params.localEnToCn?.get(en) ?? pcEnToCn.get(en) ?? "";
    const cn = sanitizeOfficialCn(rawCn, params.scriptSets);
    const category = inferCategory(metadata, en, enToCategory.get(en));
    items.push({ key, metadata, en, cn, category });
  }

  return CxCatalogAssetDocSchema.parse({
    schemaVersion: 1,
    patch: params.patch ?? "1.0.0",
    items,
  });
}
