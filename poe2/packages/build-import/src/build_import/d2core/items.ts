// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readNonBlankString,
  readOptionalNumber,
  readOptionalString,
  stripRichLinks,
} from "@pob4agents/core";
import { resolveJewelBaseFromMetadataId } from "../wegame/tables.js";
import {
  type D2CoreEngineTables,
  type D2CoreGemMeta,
  extractMetadataTail,
  normalizeGemMetadataKey,
} from "./engine_tables.js";
import { describeD2CoreStats } from "./stat_describer.js";

export const D2CORE_SLOT_MAP: Readonly<Record<string, string>> = {
  Helm: "Helmet",
  BodyArmour: "Body Armour",
  Gloves: "Gloves",
  Boots: "Boots",
  Amulet: "Amulet",
  Ring: "Ring 1",
  Ring2: "Ring 2",
  Ring3: "Ring 3",
  Belt: "Belt",
  Weapon: "Weapon 1",
  Offhand: "Weapon 2",
  Weapon2: "Weapon 1 Swap",
  Offhand2: "Weapon 2 Swap",
  Weapon3: "Weapon 1 Set 3",
  Offhand3: "Weapon 2 Set 3",
  Flask1: "Flask 1",
  Flask2: "Flask 2",
  Charm1: "Charm 1",
  Charm2: "Charm 2",
  Charm3: "Charm 3",
};

const CATALYST_QUALITY_TYPE_MAP: Readonly<Record<string, string>> = {
  jewelleryqualitylife: "Flesh",
  jewelleryqualitymana: "Neural",
  jewelleryqualitydefence: "Carapace",
  jewelleryqualitydefense: "Carapace",
  jewelleryqualityphysical: "Uul-Netol's",
  jewelleryqualityfire: "Xoph's",
  jewelleryqualitycold: "Tul's",
  jewelleryqualitylightning: "Esh's",
  jewelleryqualitychaos: "Chayula's",
  jewelleryqualityattack: "Reaver",
  jewelleryqualitycaster: "Sibilant",
  jewelleryqualityspeed: "Skittering",
  jewelleryqualityattribute: "Adaptive",
  jewelleryqualityminion: "Necrotic",
};

const CONTROLLED_METAMORPHOSIS_RINGS: Readonly<Record<number, string>> = {
  1: "Very Small Ring",
  2: "Small Ring",
  3: "Medium-Small Ring",
  4: "Medium Ring",
  5: "Medium-Large Ring",
  6: "Large Ring",
  7: "Very Large Ring",
  8: "Massive Ring",
};

const SPECIAL_UNIQUE_FALLBACK_NAMES: Readonly<Record<string, string>> = {
  fouruniquejewel8: "Prism of Belief",
  fouruniquejewel4: "Megalomaniac",
};

const NUMERIC_RARITY_MAP: Readonly<Record<string, string>> = {
  "0": "NORMAL",
  "1": "MAGIC",
  "2": "RARE",
  "3": "UNIQUE",
};

export const FLAG_CORRUPTED = 1;
export const FLAG_FRACTURED = 512;
export const FLAG_SYNTHESIZED = 1024;
export const FLAG_VEILED = 2048;
export const FLAG_EXPERIMENTED = 8192;
export const FLAG_SANCTIFIED = 16384;
export const FLAG_MIRRORED = 65536;

export interface D2CoreItemGrantedSkill {
  readonly itemId: number;
  readonly itemName: string;
  readonly slotName: string;
  readonly gemId: string;
  readonly skillId: string;
  readonly name: string;
  readonly grantName: string;
  readonly level: number | null;
}

export interface RenderedD2CoreItem {
  readonly text: string;
  readonly displayName: string;
  readonly grantedSkill?: Omit<D2CoreItemGrantedSkill, "itemId" | "slotName"> | undefined;
}

interface ParsedRawMod {
  readonly id: string;
  readonly group: string;
  readonly values: Map<string, number>;
}

function parseItemMods(rawItem: Readonly<Record<string, unknown>>): ParsedRawMod[] {
  if (!isUnknownArray(rawItem.mods)) return [];
  const out: ParsedRawMod[] = [];
  for (const entry of rawItem.mods) {
    if (!isRecord(entry)) continue;
    const id = (readOptionalString(entry, "id") ?? "").trim();
    const group = (readOptionalString(entry, "group") ?? "explicit").trim().toLowerCase();
    const values = new Map<string, number>();
    if (isRecord(entry.values)) {
      for (const [statId, v] of Object.entries(entry.values)) {
        if (typeof v === "number" && Number.isFinite(v)) {
          values.set(statId, v);
        }
      }
    }
    if (id.length > 0 || values.size > 0) {
      out.push({ id, group, values });
    }
  }
  return out;
}

function resolveGemMeta(rawKey: string, tables: D2CoreEngineTables): D2CoreGemMeta | null {
  const norm = normalizeGemMetadataKey(rawKey);
  const direct = tables.gemByGameId.get(norm);
  if (direct !== undefined) return direct;
  const tail = extractMetadataTail(rawKey);
  return (
    tables.gemByTailLower.get(tail) ??
    tables.gemByVariantLower.get(tail) ??
    tables.gemByNameLower.get(rawKey.trim().toLowerCase()) ??
    null
  );
}

function resolveUniqueName(
  rawItem: Readonly<Record<string, unknown>>,
  uniqueId: string,
  tables: D2CoreEngineTables,
  warnings: Set<string>,
): string {
  const fromFlavour =
    tables.uniqueNameById.get(uniqueId) ?? tables.uniqueNameById.get(uniqueId.toLowerCase());
  if (fromFlavour !== undefined && fromFlavour.length > 0) {
    return fromFlavour;
  }
  const explicitName = readNonBlankString(rawItem, "name");
  if (explicitName !== undefined) {
    return explicitName.trim();
  }
  const special = ownValue(SPECIAL_UNIQUE_FALLBACK_NAMES, uniqueId.toLowerCase());
  if (special !== undefined) {
    return special;
  }
  if (isRecord(rawItem.sourceProperties)) {
    const srcName = readNonBlankString(rawItem.sourceProperties, "name");
    if (srcName !== undefined) return srcName.trim();
  }
  warnings.add(`Unique ID '${uniqueId}' has no FlavourText entry; preserved ID as item title.`);
  return uniqueId;
}

function resolveBaseName(
  rawBase: string,
  tables: D2CoreEngineTables,
  warnings: Set<string>,
): string {
  const hit = tables.baseByMetadata.get(rawBase.trim().toLowerCase());
  if (hit !== undefined) {
    return hit.name;
  }
  const jewelFallback = resolveJewelBaseFromMetadataId(rawBase);
  if (jewelFallback !== null) {
    return jewelFallback;
  }
  const tail = extractMetadataTail(rawBase);
  warnings.add(`Unmapped item base metadata preserved: ${rawBase}`);
  return tail || rawBase;
}

function substituteModRanges(template: string, values: ReadonlyMap<string, number>): string {
  const nums = [...values.values()];
  if (nums.length === 0) return template;
  let idx = 0;
  return template.replace(/\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g, (full) => {
    const val = nums[idx];
    idx += 1;
    return val !== undefined ? String(val) : full;
  });
}

function renderSpecialJewelMod(
  mod: ParsedRawMod,
  tables: D2CoreEngineTables,
): { readonly lines: readonly string[]; readonly isEnchant?: boolean } | null {
  // Prism of Belief: +{level} to Level of all {Skill} Skills
  const prismSkillId = mod.values.get("unique_jewel_specific_skill_level_+_skill");
  const prismLevel = mod.values.get("unique_jewel_specific_skill_level_+_level");
  if (prismSkillId !== undefined && prismLevel !== undefined) {
    const skillName = tables.specificSkillById.get(Math.trunc(prismSkillId));
    if (skillName !== undefined) {
      const sign = prismLevel >= 0 ? "+" : "";
      return { lines: [`${sign}${prismLevel} to Level of all ${skillName} Skills`] };
    }
  }

  // Megalomaniac: Allocates {Notable} (collect all 1..3 notable hashes bound to the same mod)
  const megaLines: string[] = [];
  for (const key of [
    "unique_jewel_grants_notable_hash_1",
    "unique_jewel_grants_notable_hash_2",
    "unique_jewel_grants_notable_hash_3",
  ]) {
    const hash = mod.values.get(key);
    if (hash !== undefined) {
      const notable = tables.nodeNameByHash.get(Math.trunc(hash));
      if (notable !== undefined) {
        megaLines.push(`Allocates ${notable}`);
      }
    }
  }
  if (megaLines.length > 0) {
    return { lines: megaLines, isEnchant: true };
  }

  // From Nothing: single-line PoB2 syntax (avoids multi-line split mismatch)
  const keystoneHash = mod.values.get(
    "local_unique_jewel_disconnected_passives_can_be_allocated_around_keystone_hash",
  );
  if (keystoneHash !== undefined) {
    const keystone = tables.nodeNameByHash.get(Math.trunc(keystoneHash));
    if (keystone !== undefined) {
      return {
        lines: [
          `Passives in Radius of ${keystone} can be Allocated without being connected to your tree`,
        ],
      };
    }
  }

  // Controlled Metamorphosis: ring radius label
  const ringVal = mod.values.get("local_jewel_variable_ring_radius_value");
  if (ringVal !== undefined) {
    const ringLabel = ownValue(CONTROLLED_METAMORPHOSIS_RINGS, String(Math.trunc(ringVal)));
    if (ringLabel !== undefined) {
      return { lines: [`Only affects Passives in ${ringLabel}`] };
    }
  }

  return null;
}

function renderSingleMod(
  mod: ParsedRawMod,
  tables: D2CoreEngineTables,
  warnings: Set<string>,
): {
  readonly lines: readonly string[];
  readonly forceImplicit?: boolean;
  readonly forceEnchant?: boolean;
} {
  const special = renderSpecialJewelMod(mod, tables);
  if (special !== null) {
    return {
      lines: special.lines,
      ...(special.isEnchant ? { forceImplicit: true, forceEnchant: true } : {}),
    };
  }

  const fromStatDesc = describeD2CoreStats(mod.values, tables.statDescIndex, {
    nodeNameByHash: tables.nodeNameByHash,
    specificSkillById: tables.specificSkillById,
  });
  if (fromStatDesc.length > 0) {
    return { lines: fromStatDesc };
  }

  const fromModTable = tables.modTextById.get(mod.id);
  if (fromModTable !== undefined && fromModTable.length > 0) {
    return {
      lines: fromModTable.map((t) =>
        stripRichLinks(substituteModRanges(t, mod.values), { strictPipe: true }),
      ),
    };
  }

  // Hidden base-weapon/item stats (e.g. local_weapon_implicit_hidden_added_* on Cultist Bow)
  // are already baked into PoB2 Data/Bases/*.lua and have no display line.
  if (mod.values.size > 0 && [...mod.values.keys()].every((k) => k.includes("_hidden_"))) {
    return { lines: [] };
  }

  if (mod.id.length > 0) {
    warnings.add(`Unresolved d2core mod skipped: ${mod.id}`);
  }
  return { lines: [] };
}

function applyModTag(line: string, group: string, forceEnchant: boolean): string {
  if (line.startsWith("{")) return line;
  if (forceEnchant || group === "enchant") return `{enchant}${line}`;
  if (group === "crafted") return `{crafted}${line}`;
  if (group === "fractured") return `{fractured}${line}`;
  if (group === "desecrated" || group === "veiled") return `{desecrated}${line}`;
  return line;
}

function detectJewelRadius(
  uniqueName: string,
  baseName: string,
  mods: readonly ParsedRawMod[],
): { readonly radius?: string; readonly isHistoric?: boolean } {
  const normUnique = uniqueName.trim().toLowerCase();
  const hasFromNothingStat = mods.some((m) =>
    m.values.has("local_unique_jewel_disconnected_passives_can_be_allocated_around_keystone_hash"),
  );
  if (normUnique === "from nothing" || hasFromNothingStat) {
    return { radius: "Small" };
  }
  const hasRingStat = mods.some((m) => m.values.has("local_jewel_variable_ring_radius_value"));
  if (normUnique === "controlled metamorphosis" || hasRingStat) {
    return { radius: "Variable" };
  }
  const hasTimelessStat = mods.some((m) =>
    m.values.has("local_unique_jewel_alternate_tree_version"),
  );
  if (
    baseName === "Timeless Jewel" ||
    normUnique === "heroic tragedy" ||
    normUnique === "undying hate" ||
    hasTimelessStat
  ) {
    return { radius: "Very Large", isHistoric: true };
  }
  if (normUnique === "against the darkness") {
    return { radius: "Small" };
  }
  return {};
}

function resolveItemRarity(rawItem: Readonly<Record<string, unknown>>, uniqueId: string): string {
  if (uniqueId.length > 0) return "UNIQUE";
  const rawVal = rawItem.rarity;
  if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
    return ownValue(NUMERIC_RARITY_MAP, String(Math.trunc(rawVal))) ?? "RARE";
  }
  const strVal = (readOptionalString(rawItem, "rarity") ?? "rare").trim().toUpperCase();
  return strVal === "NORMAL" || strVal === "MAGIC" || strVal === "RARE" || strVal === "UNIQUE"
    ? strVal
    : "RARE";
}

function resolveGrantedSkillLevel(
  rawItem: Readonly<Record<string, unknown>>,
  rawGranted: string,
  gemMeta: D2CoreGemMeta,
  grantName: string,
  fromItemSkillLevels?: ReadonlyMap<string, number>,
): number | null {
  const directCandidates: Array<number | undefined> = [
    readOptionalNumber(rawItem, "grantedSkillLevel"),
    readOptionalNumber(rawItem, "skillLevel"),
  ];
  if (isRecord(rawItem.sourceProperties)) {
    directCandidates.push(
      readOptionalNumber(rawItem.sourceProperties, "grantedSkillLevel"),
      readOptionalNumber(rawItem.sourceProperties, "skillLevel"),
    );
  }
  for (const cand of directCandidates) {
    if (cand !== undefined && Number.isFinite(cand) && Math.trunc(cand) >= 1) {
      return Math.trunc(cand);
    }
  }
  if (fromItemSkillLevels !== undefined && fromItemSkillLevels.size > 0) {
    const keys = [
      normalizeGemMetadataKey(rawGranted),
      normalizeGemMetadataKey(gemMeta.gemId),
      gemMeta.skillId.trim().toLowerCase(),
      gemMeta.name.trim().toLowerCase(),
      grantName.trim().toLowerCase(),
    ];
    for (const k of keys) {
      if (k.length === 0) continue;
      const lvl = fromItemSkillLevels.get(k);
      if (lvl !== undefined && Number.isFinite(lvl) && Math.trunc(lvl) >= 1) {
        return Math.trunc(lvl);
      }
    }
  }
  return null;
}

/**
 * Render a d2core `schemaVersion: 1` item or jewel object into native PoB2 `<Item>` body text.
 */
export function renderD2CoreItem(
  rawItem: Readonly<Record<string, unknown>>,
  tables: D2CoreEngineTables,
  warnings: Set<string>,
  fromItemSkillLevels?: ReadonlyMap<string, number>,
): RenderedD2CoreItem | null {
  const rawBase = (readOptionalString(rawItem, "base") ?? "").trim();
  if (rawBase.length === 0) return null;

  const baseName = resolveBaseName(rawBase, tables, warnings);
  const uniqueId = (readOptionalString(rawItem, "unique") ?? "").trim();
  const rarity = resolveItemRarity(rawItem, uniqueId);

  const lines: string[] = [`Rarity: ${rarity}`];
  let title = "";
  if (rarity === "UNIQUE") {
    title =
      uniqueId.length > 0
        ? resolveUniqueName(rawItem, uniqueId, tables, warnings)
        : (readNonBlankString(rawItem, "name") ?? baseName);
    lines.push(title);
  } else if (rarity === "RARE") {
    title = readNonBlankString(rawItem, "name")?.trim() ?? `Imported ${baseName}`;
    lines.push(title);
  }
  lines.push(baseName);

  const quality = readOptionalNumber(rawItem, "quality") ?? 0;
  const qualityType = (readOptionalString(rawItem, "qualityType") ?? "").trim();
  if (qualityType.length > 0 && quality > 0) {
    const catalyst = ownValue(CATALYST_QUALITY_TYPE_MAP, qualityType.toLowerCase());
    if (catalyst !== undefined) {
      lines.push(`Catalyst: ${catalyst}`, `CatalystQuality: ${Math.trunc(quality)}`);
    } else {
      lines.push(`Quality: ${Math.trunc(quality)}`);
    }
  } else if (quality > 0) {
    lines.push(`Quality: ${Math.trunc(quality)}`);
  }

  const ilvl = readOptionalNumber(rawItem, "ilvl");
  if (ilvl !== undefined && Number.isInteger(ilvl) && ilvl > 0) {
    lines.push(`Item Level: ${ilvl}`);
  }

  const mods = parseItemMods(rawItem);
  const jewelMeta = detectJewelRadius(title, baseName, mods);
  if (jewelMeta.radius !== undefined) {
    lines.push(`Radius: ${jewelMeta.radius}`);
  }

  // Sockets & SoulCores / Runes (Phase B plugs official metadata map into resolveSoulCoreMetadata).
  if (isUnknownArray(rawItem.sockets) && rawItem.sockets.length > 0) {
    const socketCount = rawItem.sockets.length;
    lines.push(`Sockets: ${Array<string>(socketCount).fill("S").join(" ")}`);
    for (const sock of rawItem.sockets) {
      if (typeof sock !== "string" || sock.trim().length === 0) continue;
      const resolvedRune = tables.resolveSoulCoreMetadata(sock);
      if (resolvedRune !== null) {
        lines.push(`Rune: ${resolvedRune}`);
      } else {
        warnings.add(`Unmapped SoulCore/Rune metadata skipped: ${sock}`);
      }
    }
  }

  const implicitLines: string[] = [];
  const explicitLines: string[] = [];

  // Instilled notables (amulets / anoints).
  if (isUnknownArray(rawItem.instilled)) {
    for (const rawSid of rawItem.instilled) {
      if (typeof rawSid !== "string" || rawSid.trim().length === 0) continue;
      const notable = tables.notableByStringId.get(rawSid.trim().toLowerCase());
      if (notable !== undefined) {
        implicitLines.push(`{enchant}Allocates ${notable}`);
      } else {
        warnings.add(`Unknown instilled passive stringId skipped: ${rawSid}`);
      }
    }
  }

  // Item-granted skill (e.g. Sceptre Skeletal Warrior, Wand skills).
  const displayName = title.length > 0 ? `${title}, ${baseName}` : baseName;
  let grantedSkill: Omit<D2CoreItemGrantedSkill, "itemId" | "slotName"> | undefined;
  const rawGranted = (readOptionalString(rawItem, "grantedSkill") ?? "").trim();
  if (rawGranted.length > 0) {
    const gemMeta = resolveGemMeta(rawGranted, tables);
    if (gemMeta !== null) {
      const grantName = gemMeta.baseTypeName?.trim() || gemMeta.name;
      const level = resolveGrantedSkillLevel(
        rawItem,
        rawGranted,
        gemMeta,
        grantName,
        fromItemSkillLevels,
      );
      implicitLines.push(
        level !== null ? `Grants Skill: Level ${level} ${grantName}` : `Grants Skill: ${grantName}`,
      );
      grantedSkill = {
        itemName: displayName,
        gemId: gemMeta.gemId,
        skillId: gemMeta.skillId,
        name: gemMeta.name,
        grantName,
        level,
      };
    } else {
      warnings.add(`Unresolved item grantedSkill skipped: ${rawGranted}`);
    }
  }

  for (const mod of mods) {
    const rendered = renderSingleMod(mod, tables, warnings);
    for (const rawLine of rendered.lines) {
      const tagged = applyModTag(rawLine, mod.group, rendered.forceEnchant === true);
      if (rendered.forceImplicit || mod.group === "implicit" || mod.group === "enchant") {
        implicitLines.push(tagged);
      } else {
        explicitLines.push(tagged);
      }
    }
  }

  // Preserve sourceImport.unparsedMods[] with warning so nothing is silently dropped.
  if (isRecord(rawItem.sourceImport) && isUnknownArray(rawItem.sourceImport.unparsedMods)) {
    for (const rawMod of rawItem.sourceImport.unparsedMods) {
      if (typeof rawMod === "string") {
        const cleaned = stripRichLinks(rawMod, { strictPipe: true }).trim();
        if (cleaned.length > 0) {
          explicitLines.push(cleaned);
          warnings.add(`Unparsed sourceImport mod preserved on ${baseName}: ${cleaned}`);
        }
      }
    }
  }

  lines.push(`Implicits: ${implicitLines.length}`, ...implicitLines, ...explicitLines);

  if (jewelMeta.isHistoric) {
    lines.push("Historic");
  }
  const flags = readOptionalNumber(rawItem, "flags") ?? 0;
  if ((flags & FLAG_MIRRORED) !== 0) lines.push("Mirrored");
  if ((flags & FLAG_SANCTIFIED) !== 0) lines.push("Sanctified");
  if ((flags & FLAG_CORRUPTED) !== 0) lines.push("Corrupted");

  return {
    text: lines.join("\n"),
    displayName,
    ...(grantedSkill !== undefined ? { grantedSkill } : {}),
  };
}
