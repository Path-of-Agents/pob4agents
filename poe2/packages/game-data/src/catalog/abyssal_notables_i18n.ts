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

export interface DesecratedModNameI18nEntry {
  readonly modId: string;
  readonly nameEn: string;
  readonly cn: string;
  readonly tw: string;
  readonly affix: "Prefix" | "Suffix";
  readonly group: string;
  readonly ilvl: number;
  readonly itemClassSlug: string;
  readonly textEn: string;
  readonly textCn: string;
  readonly statId: string;
}

/**
 * Verified PoE2 1.0 Abyssal desecrated modifier localizations from engine `Data/ModVeiled.lua`,
 * `poe2db.tw/cn` (`阿曼娜姆之`), and `zh-rTW` `affixes_by_id.json` (`阿姆那姆之`).
 * Zero traditional TW leakage in `cn`.
 */
export const POE2_DESECRATED_MOD_NAME_I18N: readonly DesecratedModNameI18nEntry[] = [
  {
    modId: "AbyssModHelmAmanamuSuffixSpiritReservationEfficiency",
    nameEn: "of Amanamu",
    cn: "阿曼娜姆之",
    tw: "阿姆那姆之",
    affix: "Suffix",
    group: "SpiritReservationEfficiency",
    ilvl: 65,
    itemClassSlug: "Helmets",
    textEn: "(4-8)% increased Spirit Reservation Efficiency",
    textCn: "精魂保留效能提高 (4-8)%",
    statId: "explicit.stat_53386210",
  },
  {
    modId: "AbyssModBodyArmourAmanamuSuffixSpiritReservationEfficiency",
    nameEn: "of Amanamu",
    cn: "阿曼娜姆之",
    tw: "阿姆那姆之",
    affix: "Suffix",
    group: "SpiritReservationEfficiency",
    ilvl: 65,
    itemClassSlug: "Body_Armours",
    textEn: "(6-12)% increased Spirit Reservation Efficiency",
    textCn: "精魂保留效能提高 (6-12)%",
    statId: "explicit.stat_53386210",
  },
  {
    modId: "AbyssModGenWeaponAmanamuSuffixSpiritReservationEfficiency",
    nameEn: "of Amanamu",
    cn: "阿曼娜姆之",
    tw: "阿姆那姆之",
    affix: "Suffix",
    group: "SpiritReservationEfficiency",
    ilvl: 65,
    itemClassSlug: "Weapons",
    textEn: "(5-10)% increased Spirit Reservation Efficiency",
    textCn: "精魂保留效能提高 (5-10)%",
    statId: "explicit.stat_53386210",
  },
];
