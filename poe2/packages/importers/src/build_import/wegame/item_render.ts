// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  ownValue,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { isRecord, isUnknownArray } from "../../shared/guards.js";
import {
  cleanWeGameText,
  hasShamanBondedMarker,
  parseLeadingInt,
  stripShamanBondedPrefix,
  type WeGameTranslator,
} from "./translate.js";

export const SPECIAL_MOD_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ["craftedMods", "crafted"],
  ["fracturedMods", "fractured"],
  ["desecratedMods", "desecrated"],
  ["mutatedMods", "mutated"],
];

const RARITY_MAP: Readonly<Record<number, string>> = {
  0: "NORMAL",
  1: "MAGIC",
  3: "UNIQUE",
  9: "UNIQUE",
  10: "UNIQUE",
  14: "UNIQUE",
};

const DEFENCE_PROP_TYPES: Readonly<Record<number, string>> = {
  16: "Armour",
  17: "Evasion",
  18: "Energy Shield",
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

export interface ParsedWeGameMod {
  readonly lines: readonly string[];
  readonly flags: Record<string, boolean>;
}

export interface RenderedWeGameGrantedSkill {
  readonly skillId: string;
  readonly name: string;
  readonly grantName: string;
  readonly level: number | null;
  readonly implicitLine: string;
}

const GRANTED_SKILL_LEVEL_RE = /^(?:等级|等級|Level)\s*(\d+)\s+(.+)$/i;
const GRANTS_SKILL_IMPLICIT_RE = /^Grants\s+Skill:\s*(?:Level\s+\d+\s+)?(.+)$/i;

function renderParsedModLines(mod: ParsedWeGameMod, fieldName: string): string[] {
  const tags: string[] = [];
  if (fieldName === "enchantMods") {
    tags.push("{enchant}");
  } else if (fieldName === "runeMods") {
    tags.push("{enchant}{rune}");
  }
  for (const key of ["fractured", "crafted", "desecrated", "mutated"]) {
    if (mod.flags[key] === true) {
      tags.push(`{${key}}`);
    }
  }
  const prefix = tags.join("");
  return mod.lines.map((ln) => `${prefix}${ln}`);
}

export function extractWeGameItemMods(
  item: Readonly<Record<string, unknown>>,
  fieldName: string,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
): ParsedWeGameMod[] {
  const rawList = item[fieldName];
  if (!isUnknownArray(rawList)) {
    return [];
  }
  const out: ParsedWeGameMod[] = [];
  for (const entry of rawList) {
    let rawDesc = "";
    let flagSrc: Readonly<Record<string, unknown>> = {};
    if (typeof entry === "string") {
      rawDesc = entry;
    } else if (isRecord(entry)) {
      rawDesc = readOptionalString(entry, "description") ?? "";
      flagSrc = isRecord(entry.flags) ? entry.flags : entry;
    } else {
      continue;
    }

    const parsedLines: string[] = [];
    for (const rawLine of rawDesc.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) {
        continue;
      }
      if (hasShamanBondedMarker(trimmed)) {
        if (!isShaman) {
          warnings.add("Shaman-only Bonded rune modifier stripped for non-Shaman character.");
          continue;
        }
        const inner = stripShamanBondedPrefix(cleanWeGameText(trimmed));
        const res = translator.translateStatLine(inner);
        if (!res.matched) {
          warnings.add(`Untranslated mod preserved: ${inner}`);
        }
        parsedLines.push(`Bonded: ${res.translated}`);
        continue;
      }
      const res = translator.translateStatLine(trimmed);
      if (!res.matched) {
        warnings.add(`Untranslated mod preserved: ${res.translated}`);
      }
      if (res.translated.length > 0) {
        parsedLines.push(res.translated);
      }
    }
    if (parsedLines.length === 0) {
      continue;
    }
    const flags: Record<string, boolean> = {};
    for (const [, flag] of SPECIAL_MOD_FIELDS) {
      const flagVal = readOptionalBoolean(flagSrc, flag);
      if (flagVal !== undefined) {
        flags[flag] = flagVal;
      }
    }
    out.push({ lines: parsedLines, flags });
  }
  return out;
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

export function collectWeGameExplicitMods(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
): ParsedWeGameMod[] {
  const mods = extractWeGameItemMods(item, "explicitMods", translator, warnings, isShaman);
  const explicitCount = mods.length;

  for (const [fieldName, flag] of SPECIAL_MOD_FIELDS) {
    const earlierCount = mods.length;
    const matchedIndices = new Set<number>();
    const entries = extractWeGameItemMods(item, fieldName, translator, warnings, isShaman);
    for (const entry of entries) {
      entry.flags[flag] = true;
      const isCompatible = (idx: number, existing: ParsedWeGameMod): boolean => {
        if (matchedIndices.has(idx) || !sameLines(existing.lines, entry.lines)) {
          return false;
        }
        for (const [k, v] of Object.entries(entry.flags)) {
          if (existing.flags[k] !== undefined && existing.flags[k] !== v) {
            return false;
          }
        }
        return true;
      };

      let dupIdx: number | null = null;
      for (let idx = 0; idx < earlierCount; idx += 1) {
        const existing = mods[idx];
        if (
          existing !== undefined &&
          isCompatible(idx, existing) &&
          Object.entries(entry.flags).some(([k, v]) => v && existing.flags[k] === true)
        ) {
          dupIdx = idx;
          break;
        }
      }
      if (dupIdx === null) {
        for (let idx = 0; idx < explicitCount; idx += 1) {
          const existing = mods[idx];
          if (
            existing !== undefined &&
            isCompatible(idx, existing) &&
            !Object.values(existing.flags).some(Boolean)
          ) {
            dupIdx = idx;
            break;
          }
        }
      }
      if (dupIdx !== null) {
        const target = mods[dupIdx];
        if (target !== undefined) {
          matchedIndices.add(dupIdx);
          Object.assign(target.flags, entry.flags);
        }
      } else {
        mods.push(entry);
      }
    }
  }
  return mods;
}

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

function formatRequirementLines(item: Readonly<Record<string, unknown>>): string[] {
  const reqs = item.requirements;
  if (!isUnknownArray(reqs)) {
    return [];
  }
  const lines: string[] = [];
  for (const req of reqs) {
    if (!isRecord(req)) {
      continue;
    }
    const name = cleanWeGameText(readOptionalString(req, "name") ?? "")
      .replace(/[:：]+$/, "")
      .trim();
    const lbl = ownValue(REQ_LABEL_MAP, name);
    const num = parseLeadingInt(firstNestedString(req.values));
    if (lbl !== undefined && num !== null) {
      lines.push(`${lbl}: ${num}`);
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
): string {
  const rawBase = (
    readOptionalString(item, "baseType") ??
    readOptionalString(item, "typeLine") ??
    ""
  ).trim();
  const baseRes = translator.translateItemName(rawBase, false);
  const frameType = readOptionalNumber(item, "frameType") ?? 2;
  const rarity = RARITY_MAP[Math.trunc(frameType)] ?? "RARE";
  if (rarity === "RARE" || rarity === "UNIQUE") {
    const rawName = (readOptionalString(item, "name") ?? "").trim();
    const nameRes = translator.translateItemName(rawName, rarity === "UNIQUE");
    const title = nameRes.translated.length > 0 ? nameRes.translated : baseRes.translated;
    if (title.length > 0 && baseRes.translated.length > 0) {
      return `${title}, ${baseRes.translated}`;
    }
  }
  return baseRes.translated;
}

/**
 * Pure renderer converting a WeGame equipment/jewel object into native PoB2 `<Item>` body text.
 */
export function renderWeGameItemText(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
): string {
  const rawBase = (
    readOptionalString(item, "baseType") ??
    readOptionalString(item, "typeLine") ??
    ""
  ).trim();
  const baseRes = translator.translateItemName(rawBase, false);
  if (baseRes.translated.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "WeGame item is missing baseType/typeLine.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  if (!baseRes.matched) {
    warnings.add(`Untranslated item base preserved: ${baseRes.translated}`);
  }

  const frameType = readOptionalNumber(item, "frameType") ?? 2;
  const rarity = RARITY_MAP[Math.trunc(frameType)] ?? "RARE";
  const lines: string[] = [`Rarity: ${rarity}`];

  if (rarity === "RARE" || rarity === "UNIQUE") {
    const rawName = (readOptionalString(item, "name") ?? "").trim();
    const nameRes = translator.translateItemName(rawName, rarity === "UNIQUE");
    if (rarity === "UNIQUE" && rawName.length > 0 && !nameRes.matched) {
      warnings.add(`Untranslated unique name preserved: ${nameRes.translated}`);
    }
    lines.push(nameRes.translated.length > 0 ? nameRes.translated : baseRes.translated);
  }
  lines.push(baseRes.translated);

  const props = isUnknownArray(item.properties) ? item.properties : [];
  let qualityWritten = false;
  for (const prop of props) {
    if (!isRecord(prop)) {
      continue;
    }
    const ptype = readOptionalNumber(prop, "type");
    const val0 = firstNestedString(prop.values);
    if (ptype === 6 && !qualityWritten) {
      const qLine = translator.formatQualityLine(readOptionalString(prop, "name") ?? "", val0);
      if (qLine !== null) {
        lines.push(qLine);
        qualityWritten = true;
      }
    } else if (ptype !== undefined && DEFENCE_PROP_TYPES[ptype] !== undefined && val0.length > 0) {
      lines.push(`${DEFENCE_PROP_TYPES[ptype]}: ${cleanWeGameText(val0)}`);
    }
  }

  const ilvl = readOptionalNumber(item, "ilvl");
  if (ilvl !== undefined && Number.isInteger(ilvl)) {
    lines.push(`Item Level: ${ilvl}`);
  }
  lines.push(...formatRequirementLines(item));
  const radiusLabel = (readOptionalString(item, "jewelRadiusLabel") ?? "").trim();
  if (radiusLabel.length > 0) {
    lines.push(`Radius: ${radiusLabel}`);
  }

  const sockets = isUnknownArray(item.sockets) ? item.sockets : [];
  const socketedItems = isUnknownArray(item.socketedItems) ? item.socketedItems : [];
  if (sockets.length > 0) {
    const kinds = sockets.map((s) =>
      isRecord(s) && readOptionalString(s, "type") === "jewel" ? "J" : "S",
    );
    lines.push(`Sockets: ${kinds.join(" ")}`);
    for (let idx = 0; idx < sockets.length; idx += 1) {
      const sock = sockets[idx];
      if (isRecord(sock) && readOptionalString(sock, "type") === "jewel") {
        warnings.add("Equipment-socketed jewels require manual review.");
        continue;
      }
      const runeObj = socketedItems.find(
        (r) => isRecord(r) && readOptionalNumber(r, "socket") === idx,
      );
      if (isRecord(runeObj)) {
        const rawRune =
          readOptionalString(runeObj, "baseType") ?? readOptionalString(runeObj, "typeLine") ?? "";
        const runeRes = translator.translateRune(rawRune);
        if (!runeRes.matched) {
          warnings.add(`Untranslated rune preserved: ${runeRes.translated}`);
        }
        if (runeRes.translated.length > 0) {
          lines.push(`Rune: ${runeRes.translated}`);
        }
      }
    }
  }

  const enchantLines = extractWeGameItemMods(
    item,
    "enchantMods",
    translator,
    warnings,
    isShaman,
  ).flatMap((m) => renderParsedModLines(m, "enchantMods"));
  const runeLines = extractWeGameItemMods(item, "runeMods", translator, warnings, isShaman).flatMap(
    (m) => renderParsedModLines(m, "runeMods"),
  );
  const implicitLines = extractWeGameItemMods(
    item,
    "implicitMods",
    translator,
    warnings,
    isShaman,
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

  for (const m of extractWeGameItemMods(item, "utilityMods", translator, warnings, isShaman)) {
    lines.push(...renderParsedModLines(m, "utilityMods"));
  }
  for (const m of collectWeGameExplicitMods(item, translator, warnings, isShaman)) {
    lines.push(...renderParsedModLines(m, "explicitMods"));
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
  return lines.join("\n");
}
