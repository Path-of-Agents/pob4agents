// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  isUnknownArray,
  ownValue,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { disambiguateCnBaseCandidates, type WeGameBaseItemProfile } from "./base_disambig.js";
import { partitionEquipmentSockets } from "./equipment_jewels.js";
import { trimTrailingColons } from "./fallback_matchers.js";
import {
  type FixedUniqueTagMap,
  restoreDeterministicFixedUniqueTags,
} from "./fixed_unique_tags.js";
import {
  collectWeGameExplicitMods,
  extractWeGameItemMods,
  type ParsedWeGameMod,
  renderParsedModLines,
  SPECIAL_MOD_FIELDS,
  type WeGameModFidelityCounter,
} from "./mod_extract.js";
import {
  cleanWeGameText,
  normWeGameKey,
  parseLeadingInt,
  type WeGameTranslator,
} from "./translate.js";

export {
  collectWeGameExplicitMods,
  extractWeGameItemMods,
  type ParsedWeGameMod,
  SPECIAL_MOD_FIELDS,
  type WeGameModFidelityCounter,
};

const RARITY_MAP: Readonly<Record<number, string>> = {
  0: "NORMAL",
  1: "MAGIC",
  3: "UNIQUE",
  9: "UNIQUE",
  10: "UNIQUE",
  11: "NORMAL",
  12: "MAGIC",
  13: "RARE",
  14: "UNIQUE",
};

const DEFENCE_PROP_TYPES: Readonly<Record<number, string>> = {
  16: "Armour",
  17: "Evasion",
  18: "Energy Shield",
  54: "Ward",
};

const NAMED_HEADER_PROP_MAP: Readonly<Record<string, "Spirit" | "Charm Slots">> = {
  spirit: "Spirit",
  精魂: "Spirit",
  灵魂: "Spirit",
  "charm slots": "Charm Slots",
  "charm slot": "Charm Slots",
  咒符栏: "Charm Slots",
  咒符栏位: "Charm Slots",
  咒符位: "Charm Slots",
  护符栏: "Charm Slots",
  护符栏位: "Charm Slots",
  护符位: "Charm Slots",
};

// PoB2 `Item.lua:ParseRaw` only recognizes `LevelReq:` in the header and derives
// Str/Dex/Int requirements from `self.base.req`; emitting raw `Str:`/`Dex:`/`Int:`
// lines before `Sockets:`/`Rune:`/`Implicits:` triggers `foundExplicit = true` and
// duplicates sockets/runes on every `BuildAndParseRaw()`.
const REQ_LABEL_MAP: Readonly<Record<string, string>> = {
  Level: "LevelReq",
  等级: "LevelReq",
  等級: "LevelReq",
};

export interface RenderedWeGameGrantedSkill {
  readonly skillId: string;
  readonly name: string;
  readonly grantName: string;
  readonly level: number | null;
  readonly hasGemEntry: boolean;
  readonly implicitLine: string;
}

// `\S` keeps the whitespace run and the name disjoint, so a value of only spaces cannot
// backtrack quadratically (CodeQL js/polynomial-redos).
const GRANTED_SKILL_LEVEL_RE = /^(?:等级|等級|Level)\s*(\d+)\s+(\S.*)$/i;
const GRANTS_SKILL_IMPLICIT_RE = /^Grants\s+Skill:\s*(?:Level\s+\d+\s+)?(.+)$/i;

function firstNestedString(raw: unknown): string {
  if (!isUnknownArray(raw) || raw.length === 0) {
    return "";
  }
  const first = raw[0];
  if (!isUnknownArray(first) || first.length === 0) {
    return "";
  }
  const v = first[0];
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

function formatRequirementLines(
  item: Readonly<Record<string, unknown>>,
  charmSlotsWritten: boolean,
): string[] {
  const reqs = item.requirements;
  if (!isUnknownArray(reqs)) {
    return [];
  }
  const lines: string[] = [];
  let wroteCharmSlots = charmSlotsWritten;
  for (const req of reqs) {
    if (!isRecord(req)) {
      continue;
    }
    const name = trimTrailingColons(
      cleanWeGameText(readOptionalString(req, "name") ?? "").trim(),
    ).trim();
    const num = parseLeadingInt(firstNestedString(req.values));
    if (num === null) {
      continue;
    }
    const lbl = ownValue(REQ_LABEL_MAP, name);
    if (lbl !== undefined) {
      lines.push(`${lbl}: ${num}`);
      continue;
    }
    if (!wroteCharmSlots) {
      const headerKind = ownValue(NAMED_HEADER_PROP_MAP, normWeGameKey(name).toLowerCase());
      if (headerKind === "Charm Slots") {
        lines.push(`Charm Slots: ${num}`);
        wroteCharmSlots = true;
      }
    }
  }
  return lines;
}

export function extractWeGameItemGrantedSkills(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings?: Set<string> | undefined,
): RenderedWeGameGrantedSkill[] {
  const rawList = item.grantedSkills;
  if (!isUnknownArray(rawList)) {
    return [];
  }
  const out: RenderedWeGameGrantedSkill[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) {
      continue;
    }
    const val0 = cleanWeGameText(firstNestedString(entry.values));
    if (val0.length === 0) {
      continue;
    }
    const lvlMatch = GRANTED_SKILL_LEVEL_RE.exec(val0);
    const parsedLevel = lvlMatch?.[1] !== undefined ? Number.parseInt(lvlMatch[1], 10) : null;
    const rawSkillName = (lvlMatch?.[2] ?? val0).trim();
    if (rawSkillName.length === 0) {
      continue;
    }
    const gemRes = translator.translateGem(rawSkillName, false, { preferItemGranted: true });
    if (gemRes.candidate !== null) {
      const skillName = gemRes.candidate.name;
      // PoB2 ModParser.lua:2178 looks up item-granted skills by grantedEffect.baseTypeName
      // when fromItem=true (e.g. "Skeletal Warrior Minion", "Compose Requiem"), falling back to gem.name.
      const grantName = gemRes.candidate.baseTypeName?.trim() || skillName;
      const level =
        parsedLevel !== null && Number.isInteger(parsedLevel) && parsedLevel > 0
          ? parsedLevel
          : null;
      out.push({
        skillId: gemRes.candidate.skillId,
        name: skillName,
        grantName,
        level,
        hasGemEntry: gemRes.candidate.gemId.length > 0,
        implicitLine:
          level !== null
            ? `Grants Skill: Level ${level} ${grantName}`
            : `Grants Skill: ${grantName}`,
      });
    } else if (warnings !== undefined && gemRes.warning !== null) {
      warnings.add(gemRes.warning);
    }
  }
  return out;
}

export function resolveWeGameItemDisplayName(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  baseProfiles?: ReadonlyMap<string, WeGameBaseItemProfile> | undefined,
): string {
  const frameType = readOptionalNumber(item, "frameType") ?? 2;
  const rarity = RARITY_MAP[Math.trunc(frameType)] ?? "RARE";
  const rawBaseType = readNonBlankString(item, "baseType");
  const rawBase = rawBaseType ?? readNonBlankString(item, "typeLine") ?? "";
  const candRes = translator.resolveItemBaseCandidates(
    rawBase,
    rarity === "MAGIC" && rawBaseType === undefined,
  );
  const resolvedBase =
    candRes.candidates.length > 1
      ? disambiguateCnBaseCandidates(rawBase, candRes.candidates, item, baseProfiles).chosen
      : candRes.translated;
  if (rarity === "RARE" || rarity === "UNIQUE") {
    const rawName = (readOptionalString(item, "name") ?? "").trim();
    const nameRes = translator.translateItemName(rawName, rarity === "UNIQUE");
    const title = nameRes.translated.length > 0 ? nameRes.translated : resolvedBase;
    if (title.length > 0 && resolvedBase.length > 0) {
      return `${title}, ${resolvedBase}`;
    }
  }
  return resolvedBase;
}

export interface WeGameTagRestoreCounter {
  restored: number;
}

function appendWeGameItemPropertyLines(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  lines: string[],
): boolean {
  const props = isUnknownArray(item.properties) ? item.properties : [];
  let qualityWritten = false;
  let spiritWritten = false;
  let charmSlotsWritten = false;
  for (const prop of props) {
    if (!isRecord(prop)) {
      continue;
    }
    const ptype = readOptionalNumber(prop, "type");
    const rawPropName = readOptionalString(prop, "name") ?? "";
    const val0 = firstNestedString(prop.values);
    if (ptype === 6 && !qualityWritten) {
      const qLine = translator.formatQualityLine(rawPropName, val0);
      if (qLine !== null) {
        lines.push(qLine);
        qualityWritten = true;
      }
      continue;
    }
    if (ptype !== undefined && DEFENCE_PROP_TYPES[ptype] !== undefined && val0.length > 0) {
      lines.push(`${DEFENCE_PROP_TYPES[ptype]}: ${cleanWeGameText(val0)}`);
      continue;
    }
    if (val0.length > 0 && rawPropName.length > 0) {
      const normName = trimTrailingColons(normWeGameKey(cleanWeGameText(rawPropName)).trim())
        .trim()
        .toLowerCase();
      const headerKind = ownValue(NAMED_HEADER_PROP_MAP, normName);
      if (headerKind === "Spirit" && !spiritWritten) {
        const num = parseLeadingInt(cleanWeGameText(val0));
        if (num !== null) {
          lines.push(`Spirit: ${num}`);
          spiritWritten = true;
        }
      } else if (headerKind === "Charm Slots" && !charmSlotsWritten) {
        const num = parseLeadingInt(cleanWeGameText(val0));
        if (num !== null) {
          lines.push(`Charm Slots: ${num}`);
          charmSlotsWritten = true;
        }
      }
    }
  }
  return charmSlotsWritten;
}

function isHistoricWeGameJewel(
  resolvedBase: string,
  rawBase: string,
  resolvedUniqueTitleEn: string,
): boolean {
  const trimmedRawBase = rawBase.trim();
  return (
    resolvedBase === "Timeless Jewel" ||
    resolvedBase === "永恒珠宝" ||
    resolvedBase === "永恆珠寶" ||
    trimmedRawBase === "永恒珠宝" ||
    trimmedRawBase === "永恆珠寶" ||
    resolvedUniqueTitleEn === "Heroic Tragedy" ||
    resolvedUniqueTitleEn === "Undying Hate"
  );
}

function appendWeGameItemFooterLines(
  item: Readonly<Record<string, unknown>>,
  lines: string[],
  isHistoricJewel: boolean,
  hasHistoricLine: boolean,
): void {
  if (isHistoricJewel && !hasHistoricLine) {
    lines.push("Historic");
  }
  // PoB2 Item.lua:433-444 & 1590-1600 recognizes Mirrored / Sanctified / Twice Corrupted / Corrupted
  // footers. Top-level `mutated: true` has no standalone footer in Item.lua (it would become fake red
  // text); PoB2 derives `self.mutated` strictly from `{mutated}` per-mod tags.
  if (readOptionalBoolean(item, "mirrored") === true) {
    lines.push("Mirrored");
  }
  if (readOptionalBoolean(item, "sanctified") === true) {
    lines.push("Sanctified");
  }
  if (readOptionalBoolean(item, "doubleCorrupted") === true) {
    lines.push("Twice Corrupted");
  } else if (readOptionalBoolean(item, "corrupted") === true) {
    lines.push("Corrupted");
  }
}

/**
 * Pure renderer converting a WeGame equipment/jewel object into native PoB2 `<Item>` body text.
 */
export function renderWeGameItemText(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
  fidelity?: WeGameModFidelityCounter | undefined,
  resolvedRawRunes?: Set<string> | undefined,
  fixedUniqueTags?: FixedUniqueTagMap | undefined,
  tagRestoreCounter?: WeGameTagRestoreCounter | undefined,
  baseProfiles?: ReadonlyMap<string, WeGameBaseItemProfile> | undefined,
  ambiguousBases?: string[] | undefined,
): string {
  const frameType = readOptionalNumber(item, "frameType") ?? 2;
  const rarity = RARITY_MAP[Math.trunc(frameType)] ?? "RARE";
  const rawBaseType = readNonBlankString(item, "baseType");
  const rawBase = rawBaseType ?? readNonBlankString(item, "typeLine") ?? "";
  const candRes = translator.resolveItemBaseCandidates(
    rawBase,
    rarity === "MAGIC" && rawBaseType === undefined,
  );
  let resolvedBase = candRes.translated;
  if (candRes.candidates.length > 1) {
    const disambig = disambiguateCnBaseCandidates(rawBase, candRes.candidates, item, baseProfiles);
    resolvedBase = disambig.chosen;
    if (disambig.ambiguous && disambig.warning !== null) {
      warnings.add(disambig.warning);
      if (ambiguousBases !== undefined) {
        const entry = `${rawBase.trim()} -> [${disambig.candidates.join(" | ")}]`;
        if (!ambiguousBases.includes(entry)) {
          ambiguousBases.push(entry);
        }
      }
    }
  }
  if (resolvedBase.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "WeGame item is missing baseType/typeLine.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  if (!candRes.matched) {
    warnings.add(`Untranslated item base preserved: ${resolvedBase}`);
  }

  const lines: string[] = [`Rarity: ${rarity}`];
  let resolvedUniqueTitleEn = "";

  if (rarity === "RARE" || rarity === "UNIQUE") {
    const rawName = (readOptionalString(item, "name") ?? "").trim();
    const nameRes = translator.translateItemName(rawName, rarity === "UNIQUE");
    if (rarity === "UNIQUE" && rawName.length > 0 && !nameRes.matched) {
      warnings.add(`Untranslated unique name preserved: ${nameRes.translated}`);
    }
    const titleLine = nameRes.translated.length > 0 ? nameRes.translated : resolvedBase;
    if (rarity === "UNIQUE") {
      resolvedUniqueTitleEn = titleLine;
    }
    lines.push(titleLine);
  }
  lines.push(resolvedBase);

  const charmSlotsWritten = appendWeGameItemPropertyLines(item, translator, lines);

  const ilvl = readOptionalNumber(item, "ilvl");
  if (ilvl !== undefined && Number.isInteger(ilvl)) {
    lines.push(`Item Level: ${ilvl}`);
  }
  lines.push(...formatRequirementLines(item, charmSlotsWritten));
  const radiusLabel = (readOptionalString(item, "jewelRadiusLabel") ?? "").trim();
  if (radiusLabel.length > 0) {
    lines.push(`Radius: ${radiusLabel}`);
  }

  const partitionedSockets = partitionEquipmentSockets(
    item,
    translator,
    warnings,
    resolvedRawRunes,
  );
  if (partitionedSockets.runeSocketCount > 0) {
    lines.push(`Sockets: ${Array<string>(partitionedSockets.runeSocketCount).fill("S").join(" ")}`);
    for (const runeName of partitionedSockets.runeNames) {
      lines.push(`Rune: ${runeName}`);
    }
  }
  if (partitionedSockets.jewelSocketCount > 0) {
    lines.push(
      `Sockets: ${Array<string>(partitionedSockets.jewelSocketCount).fill("J").join(" ")}`,
    );
  }

  const enchantLines = extractWeGameItemMods(
    item,
    "enchantMods",
    translator,
    warnings,
    isShaman,
    fidelity,
  ).flatMap((m) => renderParsedModLines(m, "enchantMods"));
  const runeLines = extractWeGameItemMods(
    item,
    "runeMods",
    translator,
    warnings,
    isShaman,
    fidelity,
  ).flatMap((m) => renderParsedModLines(m, "runeMods"));
  const implicitLines = extractWeGameItemMods(
    item,
    "implicitMods",
    translator,
    warnings,
    isShaman,
    fidelity,
  ).flatMap((m) => renderParsedModLines(m, "implicitMods"));
  const existingGrantedNames = new Set<string>();
  for (const ln of implicitLines) {
    const gm = GRANTS_SKILL_IMPLICIT_RE.exec(ln.trim());
    if (gm?.[1] !== undefined) {
      existingGrantedNames.add(gm[1].trim().toLowerCase());
    }
  }
  const grantedSkillLines: string[] = [];
  for (const gs of extractWeGameItemGrantedSkills(item, translator, warnings)) {
    // Engine-only skills absent from Data/Gems.lua (e.g. Conqueror weapon prefix Crater) cannot
    // be emitted as `Grants Skill:` because PoB2 ModParser.lua only indexes Data/Gems.lua and
    // would mis-resolve same-name entries to their support gem (e.g. SupportCraterPlayer).
    if (!gs.hasGemEntry) {
      continue;
    }
    const normName = gs.name.toLowerCase();
    const normGrant = gs.grantName.toLowerCase();
    if (!existingGrantedNames.has(normName) && !existingGrantedNames.has(normGrant)) {
      existingGrantedNames.add(normName);
      existingGrantedNames.add(normGrant);
      grantedSkillLines.push(gs.implicitLine);
    }
  }
  const allImplicits = [...enchantLines, ...runeLines, ...grantedSkillLines, ...implicitLines];
  lines.push(`Implicits: ${allImplicits.length}`);
  lines.push(...allImplicits);

  const maybeRestoreFixedUniqueTags = (renderedLine: string): string => {
    if (rarity !== "UNIQUE" || resolvedUniqueTitleEn.length === 0) {
      return renderedLine;
    }
    const restored = restoreDeterministicFixedUniqueTags(
      resolvedUniqueTitleEn,
      renderedLine,
      fixedUniqueTags,
    );
    if (restored.restored && tagRestoreCounter !== undefined) {
      tagRestoreCounter.restored += 1;
    }
    return restored.line;
  };

  for (const m of extractWeGameItemMods(
    item,
    "utilityMods",
    translator,
    warnings,
    isShaman,
    fidelity,
  )) {
    lines.push(...renderParsedModLines(m, "utilityMods").map(maybeRestoreFixedUniqueTags));
  }
  let hasHistoricLine = false;
  for (const m of collectWeGameExplicitMods(item, translator, warnings, isShaman, fidelity)) {
    for (const line of renderParsedModLines(m, "explicitMods").map(maybeRestoreFixedUniqueTags)) {
      if (line.trim().toLowerCase() === "historic") {
        hasHistoricLine = true;
      }
      lines.push(line);
    }
  }
  const isHistoricJewel = isHistoricWeGameJewel(resolvedBase, rawBase, resolvedUniqueTitleEn);
  appendWeGameItemFooterLines(item, lines, isHistoricJewel, hasHistoricLine);
  return lines.join("\n");
}
