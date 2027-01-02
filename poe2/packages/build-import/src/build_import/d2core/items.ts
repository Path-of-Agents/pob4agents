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
import {
  applyModTag,
  detectJewelRadius,
  extractSourceImportSkillLevels,
  lookupSkillLevelFromMaps,
  parseItemMods,
  renderSingleD2CoreMod,
  resolveItemGemMeta,
} from "./item_mods.js";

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
  Charm4: "Charm 4",
  Charm5: "Charm 5",
  Charm6: "Charm 6",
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
  sourceImportSkillLevels: ReadonlyMap<string, number>,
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
  const keys = [
    normalizeGemMetadataKey(rawGranted),
    extractMetadataTail(rawGranted),
    normalizeGemMetadataKey(gemMeta.gemId),
    extractMetadataTail(gemMeta.gemId),
    gemMeta.skillId.trim().toLowerCase(),
    gemMeta.name.trim().toLowerCase(),
    grantName.trim().toLowerCase(),
  ];
  return lookupSkillLevelFromMaps(keys, sourceImportSkillLevels, fromItemSkillLevels);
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
  const sourceImportSkillLevels = extractSourceImportSkillLevels(rawItem);
  const emittedGrantedSkills = new Set<string>();
  let grantedSkill: Omit<D2CoreItemGrantedSkill, "itemId" | "slotName"> | undefined;
  const rawGranted = (readOptionalString(rawItem, "grantedSkill") ?? "").trim();
  if (rawGranted.length > 0) {
    const gemMeta = resolveItemGemMeta(rawGranted, tables);
    if (gemMeta !== null) {
      const grantName = gemMeta.baseTypeName?.trim() || gemMeta.name;
      const level = resolveGrantedSkillLevel(
        rawItem,
        rawGranted,
        gemMeta,
        grantName,
        sourceImportSkillLevels,
        fromItemSkillLevels,
      );
      implicitLines.push(
        level !== null ? `Grants Skill: Level ${level} ${grantName}` : `Grants Skill: ${grantName}`,
      );
      emittedGrantedSkills.add(grantName.toLowerCase());
      emittedGrantedSkills.add(gemMeta.name.toLowerCase());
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
    const rendered = renderSingleD2CoreMod(
      mod,
      tables,
      warnings,
      sourceImportSkillLevels,
      fromItemSkillLevels,
      emittedGrantedSkills,
    );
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
