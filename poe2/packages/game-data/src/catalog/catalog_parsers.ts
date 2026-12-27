// SPDX-License-Identifier: GPL-3.0-only
import {
  hasPrototypePollutionKey,
  isRecord,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  readStringArray,
} from "@pob4agents/core";
import { POE2_DESECRATED_MOD_NAME_I18N } from "./abyssal_notables_i18n.js";
import type {
  CatalogEmotionEntry,
  CatalogGemEntry,
  CatalogInstillEntry,
  CatalogRuneEntry,
  CatalogSpiritSupportEntry,
  ModPoolSummaryEntry,
  RuneInstillData,
  WegameCnStatPatchCatalog,
} from "./catalog_types.js";

function parseRuneSlots(rawSlots: unknown): Readonly<Record<string, readonly string[]>> {
  if (!isRecord(rawSlots)) {
    return {};
  }
  const out: Record<string, readonly string[]> = {};
  for (const [slotName, slotVal] of Object.entries(rawSlots)) {
    if (isRecord(slotVal)) {
      out[slotName] = readStringArray(slotVal, "stats");
    } else if (Array.isArray(slotVal)) {
      const strs: string[] = [];
      for (const s of slotVal) {
        if (typeof s === "string") {
          strs.push(s);
        }
      }
      out[slotName] = strs;
    }
  }
  return out;
}

export function parseRuneInstillJson(raw: unknown): RuneInstillData {
  if (!isRecord(raw)) {
    return {
      version: "0.5.5",
      runes: [],
      socketBoundNames: new Set(),
      emotions: [],
      instills: [],
      goldRespecPrices: [],
      spiritSupports: [],
      soulCoreMetadataToEn: {},
    };
  }
  const runes: CatalogRuneEntry[] = [];
  const socketBoundNames = new Set<string>();
  if (Array.isArray(raw.runes)) {
    for (const item of raw.runes) {
      if (!isRecord(item)) continue;
      const name = readOptionalString(item, "name") ?? "";
      if (name.length === 0) continue;
      const isSocketBound = readOptionalBoolean(item, "is_socket_bound") ?? false;
      if (isSocketBound) socketBoundNames.add(name);
      const rawLimit = readOptionalNumber(item, "limit");
      const limit =
        rawLimit !== undefined && Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
      const rawLimitId =
        readOptionalString(item, "limit_id")?.trim() || readOptionalString(item, "limitId")?.trim();
      const limitId = rawLimitId !== undefined && rawLimitId.length > 0 ? rawLimitId : undefined;
      runes.push({
        name,
        zhCn: readOptionalString(item, "zh_cn") ?? "",
        zhTw: readOptionalString(item, "zh_tw") ?? "",
        kind: readOptionalString(item, "kind") ?? "Rune",
        isSocketBound,
        reqLevel: readOptionalNumber(item, "req_level") ?? 0,
        ...(limit !== undefined ? { limit } : {}),
        ...(limitId !== undefined ? { limitId } : {}),
        slots: parseRuneSlots(item.slots),
      });
    }
  }

  const emotions: CatalogEmotionEntry[] = [];
  if (Array.isArray(raw.emotions)) {
    for (const item of raw.emotions) {
      if (!isRecord(item)) continue;
      const short = readOptionalString(item, "short") ?? "";
      if (short.length === 0) continue;
      emotions.push({
        short,
        legacyName: readOptionalString(item, "legacy_name") ?? `Distilled ${short}`,
        liveName: readOptionalString(item, "live_name") ?? `Liquid ${short}`,
        metadataId: readOptionalString(item, "metadata_id") ?? "",
        tier: readOptionalNumber(item, "tier") ?? 0,
        zhCn: readOptionalString(item, "zh_cn") ?? "",
        zhTw: readOptionalString(item, "zh_tw") ?? "",
      });
    }
  }

  const instills: CatalogInstillEntry[] = [];
  if (Array.isArray(raw.instills)) {
    for (const item of raw.instills) {
      if (!isRecord(item)) continue;
      const name = readOptionalString(item, "name") ?? "";
      if (name.length === 0) continue;
      instills.push({
        nodeId: readOptionalNumber(item, "node_id") ?? 0,
        name,
        zhCn: readOptionalString(item, "zh_cn") ?? "",
        recipe: readStringArray(item, "recipe"),
        stats: readStringArray(item, "stats"),
      });
    }
  }

  const goldRespecPrices: number[] = [];
  if (Array.isArray(raw.gold_respec_prices)) {
    for (const val of raw.gold_respec_prices) {
      if (typeof val === "number" && Number.isFinite(val)) {
        goldRespecPrices.push(val);
      }
    }
  }

  const spiritSupports: CatalogSpiritSupportEntry[] = [];
  if (Array.isArray(raw.spirit_supports)) {
    for (const item of raw.spirit_supports) {
      if (!isRecord(item)) continue;
      const name = readOptionalString(item, "name") ?? "";
      if (name.length === 0) continue;
      spiritSupports.push({
        name,
        skillId: readOptionalString(item, "skill_id") ?? "",
        spiritCost: readOptionalNumber(item, "spirit_cost") ?? 0,
        zhCn: readOptionalString(item, "zh_cn") ?? "",
      });
    }
  }

  return {
    version: readOptionalString(raw, "version") ?? "0.5.5",
    runes,
    socketBoundNames,
    emotions,
    instills,
    goldRespecPrices,
    spiritSupports,
    soulCoreMetadataToEn: parseSafeStringMap(raw.soul_core_metadata_to_en),
  };
}

export function parseGemsFromWegamePayload(raw: unknown): readonly CatalogGemEntry[] {
  if (!isRecord(raw) || !Array.isArray(raw.gems)) {
    return [];
  }
  const out: CatalogGemEntry[] = [];
  for (const row of raw.gems) {
    if (!Array.isArray(row) || row.length < 8) continue;
    const name = typeof row[0] === "string" ? row[0] : "";
    if (name.length === 0) continue;
    out.push({
      name,
      isSupport: Boolean(row[1]),
      gemId: typeof row[2] === "string" ? row[2] : "",
      skillId: typeof row[3] === "string" ? row[3] : "",
      variantId: typeof row[4] === "string" ? row[4] : "",
      isItemGranted: Boolean(row[5]),
      zhCn: typeof row[6] === "string" ? row[6] : "",
      zhTw: typeof row[7] === "string" ? row[7] : "",
    });
  }
  return out;
}

/**
 * Verified PoB2 v0.27.0 `Data/ModItem.lua` special-pool Cooldown Recovery Rate modifiers
 * absent from `modsview_weights.json.gz` `pools.normal`:
 * - `SpellCooldownRecovery1..5` (`explicit.stat_1493485657`, `weightKey = { "ring", "genesis_tree_caster", "default" }`,
 *   `weightVal = { 0, 1, 0 }`): Belt prefixes (`Belts` has `genesis_tree_caster` and NO `ring` tag; strictly excluded from `Rings`).
 * - `TimeInfluenceCooldownRecovery1..3` (`explicit.stat_1004011302`, `weightKey = { "chronomancy", "default" }`,
 *   `weightVal = { 1, 0 }`): Boots suffixes unlocked by `Uhtred's Sidereus` (`"Can roll Chronomancy modifiers"`).
 */
const BELT_SPELL_COOLDOWN_RECOVERY_MODS: readonly ModPoolSummaryEntry[] = [
  {
    modId: "SpellCooldownRecovery5",
    name: "Ingenious",
    affix: "Prefix",
    group: "SpellCooldownRecovery",
    ilvl: 74,
    weight: 1,
    text: "Spells have (21-25)% increased Cooldown Recovery Rate",
    itemClassSlug: "Belts",
    pool: "genesis_tree_caster",
    statId: "explicit.stat_1493485657",
    unlockNote: "Belt prefix (genesis_tree_caster; ring weight=0)",
  },
  {
    modId: "SpellCooldownRecovery4",
    name: "Trailblazing",
    affix: "Prefix",
    group: "SpellCooldownRecovery",
    ilvl: 59,
    weight: 1,
    text: "Spells have (16-20)% increased Cooldown Recovery Rate",
    itemClassSlug: "Belts",
    pool: "genesis_tree_caster",
    statId: "explicit.stat_1493485657",
    unlockNote: "Belt prefix (genesis_tree_caster; ring weight=0)",
  },
  {
    modId: "SpellCooldownRecovery3",
    name: "Pioneering",
    affix: "Prefix",
    group: "SpellCooldownRecovery",
    ilvl: 41,
    weight: 1,
    text: "Spells have (11-15)% increased Cooldown Recovery Rate",
    itemClassSlug: "Belts",
    pool: "genesis_tree_caster",
    statId: "explicit.stat_1493485657",
    unlockNote: "Belt prefix (genesis_tree_caster; ring weight=0)",
  },
  {
    modId: "SpellCooldownRecovery2",
    name: "Inventive",
    affix: "Prefix",
    group: "SpellCooldownRecovery",
    ilvl: 28,
    weight: 1,
    text: "Spells have (6-10)% increased Cooldown Recovery Rate",
    itemClassSlug: "Belts",
    pool: "genesis_tree_caster",
    statId: "explicit.stat_1493485657",
    unlockNote: "Belt prefix (genesis_tree_caster; ring weight=0)",
  },
  {
    modId: "SpellCooldownRecovery1",
    name: "Imaginative",
    affix: "Prefix",
    group: "SpellCooldownRecovery",
    ilvl: 12,
    weight: 1,
    text: "Spells have (2-4)% increased Cooldown Recovery Rate",
    itemClassSlug: "Belts",
    pool: "genesis_tree_caster",
    statId: "explicit.stat_1493485657",
    unlockNote: "Belt prefix (genesis_tree_caster; ring weight=0)",
  },
];

const BOOTS_CHRONOMANCY_COOLDOWN_RECOVERY_MODS: readonly ModPoolSummaryEntry[] = [
  {
    modId: "TimeInfluenceCooldownRecovery3",
    name: "of Chronomancy",
    affix: "Suffix",
    group: "GlobalCooldownRecovery",
    ilvl: 78,
    weight: 1,
    text: "(24-30)% increased Cooldown Recovery Rate",
    itemClassSlug: "Boots",
    pool: "chronomancy",
    statId: "explicit.stat_1004011302",
    unlockNote: "Boots Chronomancy suffix (unlocked by Uhtred's Sidereus)",
  },
  {
    modId: "TimeInfluenceCooldownRecovery2",
    name: "of Chronomancy",
    affix: "Suffix",
    group: "GlobalCooldownRecovery",
    ilvl: 55,
    weight: 1,
    text: "(18-23)% increased Cooldown Recovery Rate",
    itemClassSlug: "Boots",
    pool: "chronomancy",
    statId: "explicit.stat_1004011302",
    unlockNote: "Boots Chronomancy suffix (unlocked by Uhtred's Sidereus)",
  },
  {
    modId: "TimeInfluenceCooldownRecovery1",
    name: "of Chronomancy",
    affix: "Suffix",
    group: "GlobalCooldownRecovery",
    ilvl: 45,
    weight: 1,
    text: "(12-17)% increased Cooldown Recovery Rate",
    itemClassSlug: "Boots",
    pool: "chronomancy",
    statId: "explicit.stat_1004011302",
    unlockNote: "Boots Chronomancy suffix (unlocked by Uhtred's Sidereus)",
  },
];

export function parseModsViewSummary(raw: unknown): readonly ModPoolSummaryEntry[] {
  if (!isRecord(raw) || !isRecord(raw.classes)) {
    return [];
  }
  const out: ModPoolSummaryEntry[] = [];
  const seenSlugMod = new Set<string>();
  let emittedBootsChronomancy = false;

  const pushSupplemental = (entries: readonly ModPoolSummaryEntry[]): void => {
    for (const entry of entries) {
      const key = `${entry.itemClassSlug}::${entry.modId}`;
      if (!seenSlugMod.has(key)) {
        seenSlugMod.add(key);
        out.push(entry);
      }
    }
  };

  for (const [slug, clsVal] of Object.entries(raw.classes)) {
    if (!isRecord(clsVal) || !isRecord(clsVal.pools)) continue;
    const normal = clsVal.pools.normal;
    if (Array.isArray(normal)) {
      for (const row of normal) {
        if (!isRecord(row)) continue;
        const modId = readOptionalString(row, "mod_id") ?? "";
        if (modId.length === 0) continue;
        const genType = readOptionalNumber(row, "gen_type_id");
        const families = readStringArray(row, "families");
        seenSlugMod.add(`${slug}::${modId}`);
        out.push({
          modId,
          name: readOptionalString(row, "name") ?? modId,
          affix:
            readOptionalString(row, "affix") ??
            (genType === 1 ? "Prefix" : genType === 2 ? "Suffix" : ""),
          group: readOptionalString(row, "group") ?? families[0] ?? "",
          ilvl: readOptionalNumber(row, "level") ?? readOptionalNumber(row, "ilvl") ?? 1,
          weight: readOptionalNumber(row, "drop_chance") ?? readOptionalNumber(row, "weight") ?? 0,
          text:
            readOptionalString(row, "stat_text") ??
            readOptionalString(row, "text") ??
            readOptionalString(row, "stat") ??
            "",
          itemClassSlug: slug,
        });
      }
    }
    if (slug === "Belts") {
      pushSupplemental(BELT_SPELL_COOLDOWN_RECOVERY_MODS);
    } else if (!emittedBootsChronomancy && slug.startsWith("Boots_")) {
      emittedBootsChronomancy = true;
      pushSupplemental(BOOTS_CHRONOMANCY_COOLDOWN_RECOVERY_MODS);
    }
  }
  pushSupplemental(
    POE2_DESECRATED_MOD_NAME_I18N.map((entry) => ({
      modId: entry.modId,
      name: entry.nameEn,
      nameCn: entry.cn,
      nameTw: entry.tw,
      affix: entry.affix,
      group: entry.group,
      ilvl: entry.ilvl,
      weight: 1,
      text: entry.textEn,
      textCn: entry.textCn,
      itemClassSlug: entry.itemClassSlug,
      pool: "desecrated",
      statId: entry.statId,
    })),
  );
  return out;
}

function countHashInText(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 35) {
      n += 1;
    }
  }
  return n;
}

function parseSafeStringMap(raw: unknown): Readonly<Record<string, string>> {
  if (!isRecord(raw)) {
    return {};
  }
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string" || k.length === 0 || v.length === 0) {
      continue;
    }
    if (hasPrototypePollutionKey(Object.defineProperty({}, k, { value: 0 }))) {
      continue;
    }
    out.set(k, v);
  }
  return Object.fromEntries(out);
}

export function parseWegameCnStatPatchJson(raw: unknown): WegameCnStatPatchCatalog {
  if (!isRecord(raw)) {
    return {
      version: "1.0.0",
      maxPlaceholders: 1,
      templates: {},
      zhToUnique: {},
      staticEnToCn: {},
      baseEnToCn: {},
      cnLeagues: [],
    };
  }
  const templatesMap = new Map<string, string>();
  if (isRecord(raw.templates)) {
    for (const [cn, en] of Object.entries(raw.templates)) {
      if (typeof en !== "string" || cn.length === 0 || en.length === 0) {
        continue;
      }
      if (hasPrototypePollutionKey(Object.defineProperty({}, cn, { value: 0 }))) {
        continue;
      }
      // Defense-in-depth red line: never load any >=2 `#` positional template.
      if (countHashInText(cn) > 1 || countHashInText(en) > 1) {
        continue;
      }
      templatesMap.set(cn, en);
    }
  }
  const cnLeagues: string[] = [];
  if (Array.isArray(raw.cn_leagues)) {
    for (const entry of raw.cn_leagues) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        cnLeagues.push(entry.trim());
      }
    }
  }
  return {
    version: readOptionalString(raw, "patch") ?? "1.0.0",
    maxPlaceholders: readOptionalNumber(raw, "max_placeholders") ?? 1,
    templates: Object.fromEntries(templatesMap),
    zhToUnique: parseSafeStringMap(raw.zh_to_unique),
    staticEnToCn: parseSafeStringMap(raw.static_en_to_cn),
    baseEnToCn: parseSafeStringMap(raw.base_en_to_cn),
    cnLeagues,
  };
}
