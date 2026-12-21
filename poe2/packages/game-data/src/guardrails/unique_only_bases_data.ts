// SPDX-License-Identifier: GPL-3.0-only

/**
 * Static PoE2 1.0 Verisium Runeforged / Runemastered unique-only base tables.
 * Verified against PoB2 1.0 `Data/Bases/*.lua`, `Data/VerisiumCrafts.lua`,
 * `Data/Uniques/*.lua`, and PoE2DB Runeforging recipes (745 distinct Verisium bases).
 */

export interface UniqueOnlyRuneforgedBaseRecord {
  readonly canonicalEn: string;
  readonly baseTypeIds: readonly string[];
  readonly uniqueCarriers: readonly string[];
  readonly zhNames: readonly string[];
}

type RuneforgedTuple = readonly [
  canonicalEn: string,
  baseTypeIds: readonly string[],
  uniqueCarriers: readonly string[],
  zhNames: readonly string[],
];

const RUNEFORGED_TUPLES: readonly RuneforgedTuple[] = [
  // Two-Hand Swords (2)
  [
    "Runeforged Arced Blade",
    ["FourTwoHandSwordVerisium6"],
    ["Hiltless"],
    ["符文弧刃长剑", "符鍛弧形彎刀"],
  ],
  [
    "Runeforged Bastard Sword",
    ["FourTwoHandSwordVerisium2"],
    ["Shiversting"],
    ["符文步兵巨剑", "符鍛半手劍"],
  ],
  // Bows (7)
  ["Runeforged Composite Bow", ["FourBowVerisium5"], ["Doomfletch"], ["符文复合弓", "符鍛合成弓"]],
  ["Runeforged Crude Bow", ["FourBowVerisium1"], ["Widowhail"], ["符文粗制弓", "符鍛粗製弓"]],
  [
    "Runeforged Dualstring Bow",
    ["FourBowVerisium6"],
    ["Death's Harp"],
    ["符文双弦弓", "符鍛雙弦弓"],
  ],
  ["Runeforged Recurve Bow", ["FourBowVerisium4"], ["Splinterheart"], ["符文反曲弓", "符鍛反曲弓"]],
  [
    "Runeforged Shortbow",
    ["FourBowVerisium2a", "FourBowVerisium2b"],
    ["Quill Rain"],
    ["符文短弓", "符鍛短弓"],
  ],
  ["Runeforged Warden Bow", ["FourBowVerisium3"], ["Ironbound"], ["符文监守弓", "符鍛守護者之弓"]],
  [
    "Runeforged Zealot Bow",
    ["FourBowVerisium8"],
    ["Slivertongue"],
    ["符文狂热弓", "符鍛狂熱者之弓"],
  ],
  // Crossbows (5)
  [
    "Runeforged Bombard Crossbow",
    ["FourCrossbowVerisium7"],
    ["Sanson's Pillars"],
    ["符文轰炸战弩", "符鍛轟擊十字弓"],
  ],
  [
    "Runeforged Dyad Crossbow",
    ["FourCrossbowVerisium5a"],
    ["Double Vision"],
    ["符文双联战弩", "符鍛雙生十字弓"],
  ],
  [
    "Runeforged Makeshift Crossbow",
    ["FourCrossbowVerisium1"],
    ["Mist Whisper"],
    ["符文拼凑战弩", "符鍛臨時十字弓"],
  ],
  [
    "Runeforged Sturdy Crossbow",
    ["FourCrossbowVerisium3"],
    ["Gatecrasher"],
    ["符文坚固战弩", "符鍛堅固十字弓"],
  ],
  [
    "Runeforged Tense Crossbow",
    ["FourCrossbowVerisium2a"],
    ["Rampart Raptor"],
    ["符文紧弦战弩", "符鍛緊繃十字弓"],
  ],
  // One-Hand Maces (7)
  [
    "Runeforged Kalguuran Forgehammer",
    [
      "FourOneHandMace14Verisium1",
      "FourOneHandMace14Verisium2",
      "FourOneHandMace14Verisium3",
      "FourOneHandMace14Verisium4",
    ],
    ["Serle's Grit"],
    ["符文卡古兰锻造锤", "符鍛卡爾葛鍛造錘"],
  ],
  [
    "Runeforged Marching Mace",
    ["FourOneHandMace6CruelVerisiumUnique1"],
    ["Seeing Stars"],
    ["符文师匠行军之锤", "符鍛行軍之錘"],
  ],
  [
    "Runeforged Morning Star",
    ["FourOneHandMaceVerisium9"],
    ["Brutus' Lead Sprinkler"],
    ["符文流星锤", "符鍛晨星"],
  ],
  [
    "Runeforged Slim Mace",
    ["FourOneHandMaceVerisium3"],
    ["Frostbreath"],
    ["符文细柄钉锤", "符鍛纖細之錘"],
  ],
  [
    "Runeforged Spiked Club",
    ["FourOneHandMaceVerisium4"],
    ["Trenchtimbre"],
    ["符文钝钉木棒", "符鍛鈍釘木棒"],
  ],
  [
    "Runeforged Warpick",
    ["FourOneHandMaceVerisium5"],
    ["Sculpted Suffering"],
    ["符文战镐", "符鍛戰鎬"],
  ],
  [
    "Runeforged Wooden Club",
    ["FourOneHandMaceVerisium1a"],
    ["Brynhand's Mark"],
    ["符文木棒", "符鍛木製棍棒"],
  ],
  // Two-Hand Maces (9)
  [
    "Runeforged Crumbling Maul",
    ["FourTwoHandMaceVerisium8"],
    ["Quecholli"],
    ["符文摧枯巨锤", "符鍛崩毀重錘"],
  ],
  [
    "Runeforged Cultist Greathammer",
    ["FourTwoHandMaceVerisium5"],
    ["The Empty Roar"],
    ["符文教徒大锤", "符鍛教徒巨錘"],
  ],
  [
    "Runeforged Felled Greatclub",
    ["FourTwoHandMaceVerisium1a"],
    ["Hoghunt"],
    ["符文伐采巨棍", "符鍛伐倒巨棍棒", "符鍛墮落巨棍棒"],
  ],
  [
    "Runeforged Forge Maul",
    ["FourTwoHandMaceVerisium3"],
    ["Trephina"],
    ["符文锻炉巨锤", "符鍛鍛造重錘"],
  ],
  [
    "Runeforged Leaden Greathammer",
    ["FourTwoHandMaceVerisium7"],
    ["Chober Chaber"],
    ["符文灌铅大锤", "符鍛麻木巨錘"],
  ],
  [
    "Runeforged Oak Greathammer",
    ["FourTwoHandMaceVerisium2a"],
    ["Hrimnor's Hymn"],
    ["符文橡木大锤", "符鍛橡木巨錘"],
  ],
  [
    "Runeforged Pointed Maul",
    ["FourTwoHandMaceVerisium9"],
    ["Tidebreaker"],
    ["符文钉头巨锤", "符鍛尖銳重錘"],
  ],
  [
    "Runeforged Studded Greatclub",
    ["FourTwoHandMaceVerisium4a"],
    ["Brain Rattler"],
    ["符文镶钉巨棍", "符鍛鑲釘巨棍棒"],
  ],
  [
    "Runeforged Temple Maul",
    ["FourTwoHandMaceVerisium6"],
    ["Shyaba"],
    ["符文神殿巨锤", "符鍛神殿重錘"],
  ],
  // Quarterstaves (5)
  [
    "Runeforged Crescent Quarterstaff",
    ["FourQuarterstaffVerisium5"],
    ["Matsya"],
    ["符文月牙节杖", "符鍛新月細杖"],
  ],
  [
    "Runeforged Gothic Quarterstaff",
    ["FourQuarterstaffVerisium3a"],
    ["The Sentry"],
    ["符文哥特节杖", "符鍛歌德細杖"],
  ],
  [
    "Runeforged Long Quarterstaff",
    ["FourQuarterstaffVerisium2a"],
    ["Pillar of the Caged God"],
    ["符文长柄节杖", "符鍛加長細杖"],
  ],
  [
    "Runeforged Steelpoint Quarterstaff",
    ["FourQuarterstaffVerisium6"],
    ["Nazir's Judgement"],
    ["符文钢缘节杖", "符鍛鋼尖細杖"],
  ],
  [
    "Runeforged Wrapped Quarterstaff",
    ["FourQuarterstaffVerisium1"],
    ["The Blood Thorn"],
    ["符文裹布节杖", "符鍛纏繞細杖"],
  ],
  // Spears (7)
  [
    "Runeforged Barbed Spear",
    ["FourSpearVerisium7"],
    ["Saitha's Spear"],
    ["符文倒刺长矛", "符鍛鉤刺長矛"],
  ],
  [
    "Runeforged Forked Spear",
    ["FourSpearVerisium6"],
    ["Tangletongue"],
    ["符文分叉长矛", "符鍛叉狀長矛"],
  ],
  [
    "Runeforged Hardwood Spear",
    ["FourSpearVerisium1"],
    ["Splinter of Lorrata"],
    ["符文硬木长矛", "符鍛硬木長矛"],
  ],
  [
    "Runeforged Hunting Spear",
    ["FourSpearVerisium3"],
    ["Chainsting"],
    ["符文狩猎长矛", "符鍛狩獵長矛"],
  ],
  [
    "Runeforged Ironhead Spear",
    ["FourSpearVerisium2a"],
    ["Tyranny's Grip"],
    ["符文铁头长矛", "符鍛鐵木長矛"],
  ],
  [
    "Runeforged War Spear",
    ["FourSpearVerisium5"],
    ["Daevata's Wind"],
    ["符文历战长矛", "符鍛戰爭長矛"],
  ],
  [
    "Runeforged Winged Spear",
    ["FourSpearVerisium4"],
    ["Skysliver"],
    ["符文飞翼长矛", "符鍛羽翅長矛"],
  ],
  // Talismans (4)
  [
    "Runeforged Changeling Talisman",
    ["TalismanVerisium1"],
    ["Amor Mandragora"],
    ["符文易形魔符", "符鍛變形魔符"],
  ],
  [
    "Runeforged Familial Talisman",
    ["TalismanVerisium4a"],
    ["Hysseg's Claw"],
    ["符文血亲魔符", "符鍛家族魔符"],
  ],
  [
    "Runeforged Nettle Talisman",
    ["TalismanVerisium2a"],
    ["Spiteful Floret"],
    ["符文荨麻魔符", "符鍛蕁麻魔符"],
  ],
  [
    "Runeforged Vicious Talisman",
    ["TalismanVerisium8"],
    ["The Flesh Poppet"],
    ["符文凶恶魔符", "符鍛惡毒魔符"],
  ],
  // Unique-only / Ascendancy Armours (4)
  [
    "Runeforged Sacrificial Regalia",
    [
      "FourBodyStrDexInt2Verisium1",
      "FourBodyStrDexInt2Verisium2",
      "FourBodyStrDexInt2Verisium3",
      "FourBodyStrDexInt2Verisium4",
    ],
    ["Atziri's Splendour"],
    ["符文献祭盛装", "符鍛獻祭法衣"],
  ],
  [
    "Runeforged Garment",
    ["FourBodyStrDexIntBaseVerisium"],
    ["Tabula Rasa", "Skin of the Loyal"],
    ["符文华服装束", "符鍛服裝"],
  ],
  [
    "Runeforged Primal Markings",
    ["FourBodyDexIntUnique1Verisium"],
    ["Forgotten Warden"],
    ["符文原始印记", "符鍛原始印記"],
  ],
  [
    "Runeforged Fists of Stone",
    ["FourGlovesDexIntAscendancyVerisium"],
    [],
    ["符文石拳", "符鍛磐石之拳"],
  ],
];

/** Exhaustive list of all 50 PoE2 1.0 `Runeforged` unique-only / non-rare-craftable bases. */
export const UNIQUE_ONLY_RUNEFORGED_BASES: readonly UniqueOnlyRuneforgedBaseRecord[] =
  RUNEFORGED_TUPLES.map(([canonicalEn, baseTypeIds, uniqueCarriers, zhNames]) => ({
    canonicalEn,
    baseTypeIds,
    uniqueCarriers,
    zhNames,
  }));

export interface RunemasteredCarrierMeta {
  readonly canonicalEn: string;
  readonly baseTypeIds: readonly string[];
  readonly uniqueCarriers: readonly string[];
  readonly zhNames: readonly string[];
}

const RUNEMASTERED_TUPLES: readonly RuneforgedTuple[] = [
  [
    "Runemastered Wooden Club",
    ["FourOneHandMaceVerisium1b"],
    ["Brynhand's Mark"],
    ["符文师匠木棒", "符煉木製棍棒"],
  ],
  [
    "Runemastered Torment Club",
    [
      "FourOneHandMace13VerisiumUnique1",
      "FourOneHandMace13VerisiumUnique2",
      "FourOneHandMace13VerisiumUnique3",
      "FourOneHandMace13VerisiumUnique4",
      "FourOneHandMace13VerisiumUnique5",
      "FourOneHandMace13VerisiumUnique6",
    ],
    ["Mjölner", "Olrovasara"],
    [],
  ],
  ["Runemastered Studded Boots", ["FourBootsDex4VerisiumUnique1"], ["Thunderstep"], []],
  ["Runemastered Felled Greatclub", ["FourTwoHandMaceVerisium1b"], ["Hoghunt"], []],
  ["Runemastered Oak Greathammer", ["FourTwoHandMaceVerisium2b"], ["Hrimnor's Hymn"], []],
  ["Runemastered Studded Greatclub", ["FourTwoHandMaceVerisium4b"], ["Brain Rattler"], []],
  ["Runemastered Gothic Quarterstaff", ["FourQuarterstaffVerisium3b"], ["The Sentry"], []],
  [
    "Runemastered Long Quarterstaff",
    ["FourQuarterstaffVerisium2b"],
    ["Pillar of the Caged God"],
    [],
  ],
  ["Runemastered Ironhead Spear", ["FourSpearVerisium2b"], ["Tyranny's Grip"], []],
  ["Runemastered Dyad Crossbow", ["FourCrossbowVerisium5b"], ["Double Vision"], []],
  ["Runemastered Tense Crossbow", ["FourCrossbowVerisium2b"], ["Rampart Raptor"], []],
  ["Runemastered Nettle Talisman", ["TalismanVerisium2b"], ["Spiteful Floret"], []],
  ["Runemastered Familial Talisman", ["TalismanVerisium4b"], ["Hysseg's Claw"], []],
  [
    "Runemastered Vampiric Longsword",
    [
      "FourTwoHandSwordVerisium3a",
      "FourTwoHandSwordVerisium3b",
      "FourTwoHandSwordVerisium3c",
      "FourTwoHandSwordVerisium3d",
    ],
    ["Agnar"],
    ["符文师匠吸血长剑", "符鍛吸血長劍", "符煉吸血長劍"],
  ],
  ["Runemastered Adorned Coat", ["FourBodyDex15VerisiumUnique1"], ["Hyrri's Ire"], []],
  ["Runemastered Altar Robe", ["FourBodyInt8VerisiumUnique1"], ["The Covenant"], []],
  ["Runemastered Grand Regalia", ["FourBodyStrDexInt1VerisiumUnique1"], ["Morior Invictus"], []],
];

export const NOTABLE_RUNEMASTERED_CARRIERS: readonly RunemasteredCarrierMeta[] =
  RUNEMASTERED_TUPLES.map(([canonicalEn, baseTypeIds, uniqueCarriers, zhNames]) => ({
    canonicalEn,
    baseTypeIds,
    uniqueCarriers,
    zhNames,
  }));
