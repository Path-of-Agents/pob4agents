// SPDX-License-Identifier: GPL-3.0-only

export interface AbyssalNotableI18nEntry {
  readonly id: string;
  readonly hash: number;
  readonly en: string;
  readonly cn: string;
  readonly tw: string;
  readonly statEn: string;
  readonly statCn: string;
}

/**
 * Verified official PoE2 1.0 Abyssal Timeless Jewel (Undying Hate) historic override notables
 * that are absent from the main passive tree and anoint tables.
 */
export const POE2_ABYSSAL_NOTABLES_I18N: readonly AbyssalNotableI18nEntry[] = [
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_21",
    hash: 46501,
    en: "Spiritkeeper",
    cn: "守魂者",
    tw: "魂靈守護者",
    statEn: "8% increased Spirit if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，精魂提高 8%",
  },
];
