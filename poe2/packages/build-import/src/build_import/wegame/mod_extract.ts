// SPDX-License-Identifier: GPL-3.0-only
import {
  HAS_CJK_RE,
  isRecord,
  isUnknownArray,
  readOptionalBoolean,
  readOptionalString,
} from "@pob4agents/core";
import { buildUnparsedCnFloorModWarning } from "../unparsed_floor_mod_guard.js";
import { sameStringArray } from "./fallback_matchers.js";
import { splitLeadingModTags } from "./stat_patterns.js";
import {
  cleanWeGameText,
  hasShamanBondedMarker,
  stripShamanBondedPrefix,
} from "./text_normalize.js";
import type { WeGameTranslator } from "./translate.js";

export const SPECIAL_MOD_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ["craftedMods", "crafted"],
  ["fracturedMods", "fractured"],
  ["desecratedMods", "desecrated"],
  ["mutatedMods", "mutated"],
];

const MOD_LINE_FLAG_KEYS = ["corrupted", "fractured", "crafted", "desecrated", "mutated"] as const;

export interface ParsedWeGameMod {
  readonly lines: readonly string[];
  readonly flags: Record<string, boolean>;
}

export interface WeGameModFidelityCounter {
  totalMods: number;
  untranslatedMods: number;
}

/**
 * Collapse accidental internal line breaks inside a single translated mod line into a single space
 * so PoB2 `<Item>` parsing (`Implicits: N` and explicit mod lines) never splits one mod across rows.
 */
export function collapseSingleModLineBreaks(line: string): string {
  if (!line.includes("\n") && !line.includes("\r")) {
    return line.trim();
  }
  return line.replace(/\s*\r?\n\s*/g, " ").trim();
}

const IMPLICIT_COUNTED_FIELDS: ReadonlySet<string> = new Set([
  "enchantMods",
  "runeMods",
  "implicitMods",
]);

const HANGING_WRAP_WORDS: ReadonlySet<string> = new Set([
  "to",
  "if",
  "you",
  "you've",
  "an",
  "a",
  "the",
  "of",
  "for",
  "with",
  "when",
  "while",
  "and",
  "or",
  "by",
  "from",
  "not",
  "also",
  "among",
  "as",
]);

function lastWordLower(line: string): string {
  const trimmed = line.trimEnd();
  const spaceIdx = trimmed.lastIndexOf(" ");
  return (spaceIdx >= 0 ? trimmed.slice(spaceIdx + 1) : trimmed).toLowerCase();
}

function collapseContinuationLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const ln = raw.trim();
    if (ln.length === 0) {
      continue;
    }
    const prev = out[out.length - 1];
    const { body } = splitLeadingModTags(ln);
    const firstCode = body.charCodeAt(0);
    const isLowercaseContinuation = firstCode >= 97 && firstCode <= 122;
    const isHangingWrap = prev !== undefined && HANGING_WRAP_WORDS.has(lastWordLower(prev));
    // Wrapped continuation of the previous English clause (lowercase continuation or hanging
    // connector like `to` / `if` / `you've`): merge with space so `Implicits: N` matches
    // PoB2 `Item.lua:948-995` and never pulls the first explicit mod into implicits.
    if (prev !== undefined && (isLowercaseContinuation || isHangingWrap)) {
      out[out.length - 1] = `${prev} ${body}`;
    } else {
      out.push(ln);
    }
  }
  return out;
}

function formatMultilineOutput(translated: string, collapseForImplicits: boolean): string[] {
  const raw = translated
    .split("\n")
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);
  if (!collapseForImplicits || raw.length <= 1) {
    return raw;
  }
  return collapseContinuationLines(raw);
}

function readModFlags(flagSrc: Readonly<Record<string, unknown>>): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const flag of MOD_LINE_FLAG_KEYS) {
    const flagVal = readOptionalBoolean(flagSrc, flag);
    if (flagVal !== undefined) {
      flags[flag] = flagVal;
    }
  }
  return flags;
}

function flagSignature(flags: Readonly<Record<string, boolean>>): string {
  return MOD_LINE_FLAG_KEYS.map((k) => `${k}:${flags[k] === true ? 1 : 0}`).join("|");
}

function tryTranslateMultilineWindow(
  slice: readonly string[],
  translator: WeGameTranslator,
  lineIsBonded: boolean,
): { readonly matched: boolean; readonly translated: string } {
  const direct = translator.translateMultilineStat(slice.join("\n"));
  if (direct.matched) {
    return direct;
  }
  if (!lineIsBonded || slice.length < 2) {
    return direct;
  }
  const first = slice[0] ?? "";
  const { tags, body } = splitLeadingModTags(first);
  const strippedFirst = `${tags}${stripShamanBondedPrefix(cleanWeGameText(body))}`;
  const strippedRes = translator.translateMultilineStat(
    [strippedFirst, ...slice.slice(1)].join("\n"),
  );
  if (!strippedRes.matched) {
    return direct;
  }
  const outLines = strippedRes.translated.split("\n");
  const out0 = outLines[0];
  if (out0 !== undefined) {
    const split0 = splitLeadingModTags(out0);
    if (!/^Bonded:/i.test(split0.body)) {
      outLines[0] = `${split0.tags}Bonded: ${split0.body}`;
    }
  }
  return { matched: true, translated: outLines.join("\n") };
}

export function renderParsedModLines(mod: ParsedWeGameMod, fieldName: string): string[] {
  const baseTags: string[] = [];
  if (fieldName === "enchantMods") {
    baseTags.push("{enchant}");
  } else if (fieldName === "runeMods") {
    baseTags.push("{enchant}{rune}");
  }
  for (const key of MOD_LINE_FLAG_KEYS) {
    if (mod.flags[key] === true) {
      baseTags.push(`{${key}}`);
    }
  }
  return mod.lines.map((rawLine) => {
    const ln = collapseSingleModLineBreaks(rawLine);
    let prefix = "";
    for (const tag of baseTags) {
      if (!ln.startsWith(tag) && !prefix.includes(tag)) {
        prefix += tag;
      }
    }
    return `${prefix}${ln}`;
  });
}

function tryTranslateWrappedSingleMod(
  trimmedLines: readonly string[],
  maxWindow: number,
  translator: WeGameTranslator,
  isShaman: boolean,
  warnings: Set<string>,
  fidelity: WeGameModFidelityCounter | undefined,
): { readonly handled: true; readonly line: string | null } | { readonly handled: false } {
  if (trimmedLines.length < 2) {
    return { handled: false };
  }
  const spaceJoined = trimmedLines.join(" ");
  if (!HAS_CJK_RE.test(spaceJoined)) {
    return { handled: false };
  }
  const fullIsBonded = hasShamanBondedMarker(trimmedLines[0] ?? "");
  const hasMultiLineMatch =
    maxWindow >= 2 &&
    tryTranslateMultilineWindow(trimmedLines.slice(0, maxWindow), translator, fullIsBonded).matched;
  if (hasMultiLineMatch || trimmedLines.slice(1).some((ln) => hasShamanBondedMarker(ln))) {
    return { handled: false };
  }
  const compactJoined = trimmedLines.join("");
  const probeJoin = (candidate: string): { matched: boolean; translated: string } => {
    const clean = fullIsBonded ? stripShamanBondedPrefix(cleanWeGameText(candidate)) : candidate;
    return translator.translateStatLine(clean);
  };
  const joinedRes = probeJoin(spaceJoined);
  const finalJoined =
    joinedRes.matched || compactJoined === spaceJoined ? joinedRes : probeJoin(compactJoined);
  if (!finalJoined.matched) {
    return { handled: false };
  }
  if (fidelity !== undefined) {
    fidelity.totalMods += 1;
  }
  if (fullIsBonded && !isShaman) {
    warnings.add("Shaman-only Bonded rune modifier stripped for non-Shaman character.");
    return { handled: true, line: null };
  }
  const collapsed = collapseSingleModLineBreaks(finalJoined.translated);
  if (collapsed.length === 0) {
    return { handled: true, line: null };
  }
  return { handled: true, line: fullIsBonded ? `Bonded: ${collapsed}` : collapsed };
}

export function extractWeGameItemMods(
  item: Readonly<Record<string, unknown>>,
  fieldName: string,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
  fidelity?: WeGameModFidelityCounter | undefined,
): ParsedWeGameMod[] {
  const rawList = item[fieldName];
  if (!isUnknownArray(rawList)) {
    return [];
  }
  const normalizedEntries: Array<{
    readonly trimmedLines: readonly string[];
    readonly flags: Record<string, boolean>;
    readonly sig: string;
  }> = [];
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
    const trimmedLines = rawDesc
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0);
    if (trimmedLines.length === 0) {
      continue;
    }
    const flags = readModFlags(flagSrc);
    normalizedEntries.push({ trimmedLines, flags, sig: flagSignature(flags) });
  }

  const collapseForImplicits = IMPLICIT_COUNTED_FIELDS.has(fieldName);
  const maxWindow = Math.min(3, translator.maxMultilineLines);
  const out: ParsedWeGameMod[] = [];

  let entryIdx = 0;
  while (entryIdx < normalizedEntries.length) {
    const cur = normalizedEntries[entryIdx];
    if (cur === undefined) {
      entryIdx += 1;
      continue;
    }
    // Cross-entry 2-line merge for split WeGame mods (e.g. From Nothing / Heroic Tragedy
    // / 2-line Bonded runes delivered as two consecutive single-line entries with matching flags).
    const next = normalizedEntries[entryIdx + 1];
    if (
      maxWindow >= 2 &&
      next !== undefined &&
      cur.trimmedLines.length === 1 &&
      next.trimmedLines.length === 1 &&
      cur.sig === next.sig
    ) {
      const l0 = cur.trimmedLines[0] ?? "";
      const l1 = next.trimmedLines[0] ?? "";
      const lineIsBonded = hasShamanBondedMarker(l0);
      const nextIsBonded = hasShamanBondedMarker(l1);
      if (!nextIsBonded) {
        const pairRes = tryTranslateMultilineWindow([l0, l1], translator, lineIsBonded);
        if (pairRes.matched) {
          if (fidelity !== undefined) {
            fidelity.totalMods += 1;
          }
          if (lineIsBonded && !isShaman) {
            warnings.add("Shaman-only Bonded rune modifier stripped for non-Shaman character.");
          } else {
            const formatted = formatMultilineOutput(pairRes.translated, collapseForImplicits);
            if (lineIsBonded && formatted[0] !== undefined) {
              const split0 = splitLeadingModTags(formatted[0]);
              if (!/^Bonded:/i.test(split0.body)) {
                formatted[0] = `${split0.tags}Bonded: ${split0.body}`;
              }
            }
            out.push({ lines: formatted, flags: cur.flags });
          }
          entryIdx += 2;
          continue;
        }
      }
    }

    const parsedLines: string[] = [];
    const trimmedLines = cur.trimmedLines;
    // If a single WeGame mod string was accidentally wrapped with `\n` (e.g. Meginord's Girdle)
    // and is NOT a genuine multi-line composite mod in the multiline index, try translating the
    // space-joined / CJK-joined single line before splitting into broken half-mods.
    const wrappedRes = tryTranslateWrappedSingleMod(
      trimmedLines,
      maxWindow,
      translator,
      isShaman,
      warnings,
      fidelity,
    );
    if (wrappedRes.handled) {
      if (wrappedRes.line !== null) {
        out.push({ lines: [wrappedRes.line], flags: cur.flags });
      }
      entryIdx += 1;
      continue;
    }
    let idx = 0;
    while (idx < trimmedLines.length) {
      const trimmed = trimmedLines[idx];
      if (trimmed === undefined) {
        idx += 1;
        continue;
      }
      const lineIsBonded = hasShamanBondedMarker(trimmed);
      if (maxWindow >= 2 && idx + 1 < trimmedLines.length) {
        let matchedWindow = 0;
        const maxWinHere = Math.min(maxWindow, trimmedLines.length - idx);
        for (let win = maxWinHere; win >= 2; win -= 1) {
          const slice = trimmedLines.slice(idx, idx + win);
          if (!lineIsBonded && slice.some((ln) => hasShamanBondedMarker(ln))) {
            continue;
          }
          if (lineIsBonded && slice.slice(1).some((ln) => hasShamanBondedMarker(ln))) {
            continue;
          }
          const multiRes = tryTranslateMultilineWindow(slice, translator, lineIsBonded);
          if (multiRes.matched) {
            if (fidelity !== undefined) {
              fidelity.totalMods += 1;
            }
            if (lineIsBonded && !isShaman) {
              warnings.add("Shaman-only Bonded rune modifier stripped for non-Shaman character.");
            } else {
              const formatted = formatMultilineOutput(multiRes.translated, collapseForImplicits);
              if (lineIsBonded && formatted[0] !== undefined) {
                const split0 = splitLeadingModTags(formatted[0]);
                if (!/^Bonded:/i.test(split0.body)) {
                  formatted[0] = `${split0.tags}Bonded: ${split0.body}`;
                }
              }
              parsedLines.push(...formatted);
            }
            matchedWindow = win;
            break;
          }
        }
        if (matchedWindow > 0) {
          idx += matchedWindow;
          continue;
        }
      }
      if (lineIsBonded) {
        if (!isShaman) {
          warnings.add("Shaman-only Bonded rune modifier stripped for non-Shaman character.");
          idx += 1;
          continue;
        }
        const inner = stripShamanBondedPrefix(cleanWeGameText(trimmed));
        const res = translator.translateStatLine(inner);
        if (fidelity !== undefined) {
          fidelity.totalMods += 1;
          if (!res.matched) {
            fidelity.untranslatedMods += 1;
          }
        }
        if (!res.matched) {
          warnings.add(`Untranslated mod preserved: ${inner}`);
          const floorWarn = buildUnparsedCnFloorModWarning(inner);
          if (floorWarn !== null) {
            warnings.add(floorWarn);
          }
        }
        parsedLines.push(`Bonded: ${collapseSingleModLineBreaks(res.translated)}`);
        idx += 1;
        continue;
      }
      const res = translator.translateStatLine(trimmed);
      if (fidelity !== undefined && res.translated.trim().length > 0) {
        fidelity.totalMods += 1;
        if (!res.matched) {
          fidelity.untranslatedMods += 1;
        }
      }
      if (!res.matched) {
        const collapsedRaw = collapseSingleModLineBreaks(res.translated);
        warnings.add(`Untranslated mod preserved: ${collapsedRaw}`);
        const floorWarn = buildUnparsedCnFloorModWarning(collapsedRaw);
        if (floorWarn !== null) {
          warnings.add(floorWarn);
        }
      }
      const collapsed = collapseSingleModLineBreaks(res.translated);
      if (collapsed.length > 0) {
        parsedLines.push(collapsed);
      }
      idx += 1;
    }
    if (parsedLines.length > 0) {
      out.push({ lines: parsedLines, flags: cur.flags });
    }
    entryIdx += 1;
  }
  return out;
}

export function collectWeGameExplicitMods(
  item: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
  fidelity?: WeGameModFidelityCounter | undefined,
): ParsedWeGameMod[] {
  const mods = extractWeGameItemMods(
    item,
    "explicitMods",
    translator,
    warnings,
    isShaman,
    fidelity,
  );
  const explicitCount = mods.length;

  for (const [fieldName, flag] of SPECIAL_MOD_FIELDS) {
    const earlierCount = mods.length;
    const matchedIndices = new Set<number>();
    const entries = extractWeGameItemMods(
      item,
      fieldName,
      translator,
      warnings,
      isShaman,
      fidelity,
    );
    for (const entry of entries) {
      entry.flags[flag] = true;
      const isCompatible = (idx: number, existing: ParsedWeGameMod): boolean => {
        if (matchedIndices.has(idx) || !sameStringArray(existing.lines, entry.lines)) {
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
