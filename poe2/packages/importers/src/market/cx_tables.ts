// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";

export const MIN_TRUSTED_VOLUME_DIV = 0.08;
export const HIGH_CONFIDENCE_VOLUME_DIV = 0.5;
export const DEFAULT_DIVINE_RATE_EX = 450.0;
export const DEFAULT_CHAOS_RATE_EX = 12.0;

/**
 * Exact MixedCase GGG CDN CX `Metadata` path -> internal `canonical_key` map.
 * Fixes the `.lower()` mismatch where real GGG CDN CX responses use MixedCase Metadata paths.
 */
export const CX_METADATA_TO_CANONICAL_KEY: Readonly<Record<string, string>> = {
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
  "Metadata/Items/Currency/DistilledEmotion1": "distilled_ire",
  "Metadata/Items/Currency/DistilledEmotion2": "distilled_guilt",
  "Metadata/Items/Currency/DistilledEmotion3": "distilled_greed",
  "Metadata/Items/Currency/DistilledEmotion4": "distilled_paranoia",
  "Metadata/Items/Currency/DistilledEmotion5": "distilled_envy",
  "Metadata/Items/Currency/DistilledEmotion6": "distilled_disgust",
  "Metadata/Items/Currency/DistilledEmotion7": "distilled_despair",
  "Metadata/Items/Currency/DistilledEmotion8": "distilled_fear",
  "Metadata/Items/Currency/DistilledEmotion9": "distilled_suffering",
  "Metadata/Items/Currency/DistilledEmotion10": "distilled_isolation",
};

const SLUG_ALIASES: Readonly<Record<string, string>> = {
  exalted: "exalted_orb",
  divine: "divine_orb",
  chaos: "chaos_orb",
  regal: "regal_orb",
  annul: "orb_of_annulment",
  alch: "orb_of_alchemy",
  transmute: "orb_of_transmutation",
  aug: "orb_of_augmentation",
  vaal: "vaal_orb",
  mirror: "mirror_of_kalandra",
  artificers: "artificers_orb",
  whetstone: "blacksmiths_whetstone",
  scrap: "armourers_scrap",
  gcp: "gemcutters_prism",
};

export const DEFAULT_CRAFTING_PRICES_EX: Readonly<Record<string, number>> = {
  exalted_orb: 1.0,
  greater_exalted_orb: 4.5,
  perfect_exalted_orb: 38.0,
  orb_of_transmutation: 0.05,
  greater_orb_of_transmutation: 0.3,
  perfect_orb_of_transmutation: 2.5,
  orb_of_augmentation: 0.05,
  greater_orb_of_augmentation: 0.3,
  perfect_orb_of_augmentation: 2.5,
  regal_orb: 0.2,
  greater_regal_orb: 1.0,
  perfect_regal_orb: 6.5,
  chaos_orb: 12.0,
  greater_chaos_orb: 30.0,
  perfect_chaos_orb: 95.0,
  orb_of_alchemy: 0.25,
  orb_of_annulment: 18.0,
  fracturing_orb: 180.0,
  divine_orb: 450.0,
  vaal_orb: 0.5,
  artificers_orb: 0.5,
  blacksmiths_whetstone: 0.5,
  armourers_scrap: 0.5,
  arcanists_etcher: 0.5,
  gemcutters_prism: 5.0,
  omen_of_whittling: 140.0,
  omen_of_the_liege: 65.0,
  omen_of_the_blackblooded: 65.0,
  omen_of_the_sovereign: 65.0,
};

export const TIERED_CURRENCY_CHAINS: ReadonlyArray<readonly [string, string, string]> = [
  ["orb_of_transmutation", "greater_orb_of_transmutation", "perfect_orb_of_transmutation"],
  ["orb_of_augmentation", "greater_orb_of_augmentation", "perfect_orb_of_augmentation"],
  ["regal_orb", "greater_regal_orb", "perfect_regal_orb"],
  ["exalted_orb", "greater_exalted_orb", "perfect_exalted_orb"],
  ["chaos_orb", "greater_chaos_orb", "perfect_chaos_orb"],
];

export const THIN_BOOK_FLOORS: Readonly<Record<string, number>> = {
  omen_of_whittling: 50.0,
  fracturing_orb: 50.0,
  omen_of_the_liege: 25.0,
  omen_of_the_blackblooded: 25.0,
  omen_of_the_sovereign: 25.0,
};

export const ANCHOR_META_DIVINE = "Metadata/Items/Currency/CurrencyModValues";
export const ANCHOR_META_CHAOS = "Metadata/Items/Currency/CurrencyRerollRare";
export const ANCHOR_META_EXALTED = "Metadata/Items/Currency/CurrencyAddModToRare";

function normalizeCanonicalKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replaceAll("'", "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function resolveCxCanonicalKey(
  rawId: string,
  extraMetaMap?: Readonly<Record<string, string>> | undefined,
): string {
  const direct =
    (extraMetaMap !== undefined ? ownValue(extraMetaMap, rawId) : undefined) ??
    ownValue(CX_METADATA_TO_CANONICAL_KEY, rawId);
  if (direct !== undefined) {
    return direct;
  }
  const tail = rawId.includes("/") ? (rawId.split("/").pop() ?? rawId) : rawId;
  const norm = normalizeCanonicalKey(tail);
  return ownValue(SLUG_ALIASES, norm) ?? norm;
}

export function thinFloorForKey(key: string): number | null {
  const direct = ownValue(THIN_BOOK_FLOORS, key);
  if (direct !== undefined) {
    return direct;
  }
  if (key.endsWith("_alloy")) {
    return 25.0;
  }
  if (key.startsWith("perfect_essence_of_")) {
    return 15.0;
  }
  return null;
}
