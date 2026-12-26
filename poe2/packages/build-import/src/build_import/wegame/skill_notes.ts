// SPDX-License-Identifier: GPL-3.0-only
import { countCodepoints, sliceCodepoints } from "@pob4agents/core";
import { stripIllegalXmlChars } from "../xml_text.js";
import { formatWeGameChecklistMarkdown, type WeGameCompletionChecklistItem } from "./checklist.js";
import { cleanWeGameText, type WeGameTranslator } from "./translate.js";

const MAX_SKILL_TOKEN_CHARS = 80;
const MAX_SUPPORTS_PER_NOTE_LINE = 16;
const MAX_PRESERVED_SKILL_NOTE_LINES = 32;
const MAX_PRESERVED_NOTE_LINE_CHARS = 512;

export interface RawSkillNoteEntry {
  readonly rawName: string;
  readonly level: number | null;
  readonly quality: number | null;
}

/**
 * Sanitize a raw WeGame skill/gem label for single-line Author Notes output:
 * strips rich links, illegal XML chars, lone surrogates, and control/newline chars,
 * collapses whitespace, and bounds token length.
 */
export function sanitizeSkillNoteToken(raw: string): string {
  const cleaned = stripIllegalXmlChars(cleanWeGameText(raw));
  let normalized = "";
  let prevSpace = true;
  for (let i = 0; i < cleaned.length; i += 1) {
    const cp = cleaned.charCodeAt(i);
    const isBreakOrCtrl =
      cp <= 0x20 || cp === 0x7f || cp === 0x2028 || cp === 0x2029 || cp === 0x00a0;
    if (isBreakOrCtrl) {
      if (!prevSpace) {
        normalized += " ";
        prevSpace = true;
      }
      continue;
    }
    normalized += cleaned.charAt(i);
    prevSpace = false;
  }
  const trimmed = normalized.trim();
  if (countCodepoints(trimmed) <= MAX_SKILL_TOKEN_CHARS) {
    return trimmed;
  }
  return `${sliceCodepoints(trimmed, MAX_SKILL_TOKEN_CHARS - 3).trimEnd()}...`;
}

function formatLevelQualityTag(level: number | null, quality: number | null): string {
  const parts: string[] = [];
  if (level !== null && Number.isInteger(level) && level > 0) {
    parts.push(`L${level}`);
  }
  if (quality !== null && Number.isInteger(quality) && quality > 0) {
    parts.push(`Q${quality}`);
  }
  return parts.length > 0 ? ` (${parts.join(" ")})` : "";
}

/** Format a single raw gem/skill entry (`名称 (L20 Q20)`), omitting missing L/Q gracefully. */
export function formatRawSkillEntry(entry: RawSkillNoteEntry): string {
  const safeName = sanitizeSkillNoteToken(entry.rawName);
  if (safeName.length === 0) {
    return "";
  }
  return `${safeName}${formatLevelQualityTag(entry.level, entry.quality)}`;
}

function formatSupportList(entries: readonly RawSkillNoteEntry[]): string {
  const formatted: string[] = [];
  for (const sup of entries) {
    const text = formatRawSkillEntry(sup);
    if (text.length > 0) {
      formatted.push(text);
    }
  }
  if (formatted.length <= MAX_SUPPORTS_PER_NOTE_LINE) {
    return formatted.join(", ");
  }
  const shown = formatted.slice(0, MAX_SUPPORTS_PER_NOTE_LINE).join(", ");
  return `${shown} (+${formatted.length - MAX_SUPPORTS_PER_NOTE_LINE} more)`;
}

function clampNoteLine(line: string): string {
  if (countCodepoints(line) <= MAX_PRESERVED_NOTE_LINE_CHARS) {
    return line;
  }
  return `${sliceCodepoints(line, MAX_PRESERVED_NOTE_LINE_CHARS - 3).trimEnd()}...`;
}

/**
 * Format an Author Notes line preserving an unrecognized active skill group and all of its
 * raw CN socketed support gems. Returns `null` when both active name and supports are empty.
 */
export function formatUnrecognizedSkillGroupNote(
  active: RawSkillNoteEntry,
  supports: readonly RawSkillNoteEntry[],
): string | null {
  const activeText = formatRawSkillEntry(active);
  const supportText = formatSupportList(supports);
  if (activeText.length === 0 && supportText.length === 0) {
    return null;
  }
  const head = activeText.length > 0 ? activeText : "<unknown>";
  if (supportText.length === 0) {
    return clampNoteLine(`Unrecognized skill group preserved: ${head}`);
  }
  return clampNoteLine(`Unrecognized skill group preserved: ${head} — ${supportText}`);
}

/**
 * Format an Author Notes line preserving unrecognized support gem(s) attached to a recognized
 * active skill, along with the full support link list when additional supports are linked.
 */
export function formatUnrecognizedSupportsNote(
  active: RawSkillNoteEntry,
  resolvedActiveNameEn: string,
  unrecognizedSupports: readonly RawSkillNoteEntry[],
  allSupports: readonly RawSkillNoteEntry[],
): string | null {
  const missingText = formatSupportList(unrecognizedSupports);
  if (missingText.length === 0) {
    return null;
  }
  const safeRawActive = sanitizeSkillNoteToken(active.rawName);
  const safeEnActive = sanitizeSkillNoteToken(resolvedActiveNameEn);
  const lq = formatLevelQualityTag(active.level, active.quality);
  let activeDisplay: string;
  if (safeRawActive.length > 0 && safeEnActive.length > 0 && safeRawActive !== safeEnActive) {
    activeDisplay = `${safeRawActive}${lq} [${safeEnActive}]`;
  } else {
    activeDisplay = `${safeRawActive || safeEnActive || "<unknown>"}${lq}`;
  }
  const allFormattedCount = allSupports.reduce(
    (acc, sup) => acc + (sanitizeSkillNoteToken(sup.rawName).length > 0 ? 1 : 0),
    0,
  );
  const missingFormattedCount = unrecognizedSupports.reduce(
    (acc, sup) => acc + (sanitizeSkillNoteToken(sup.rawName).length > 0 ? 1 : 0),
    0,
  );
  if (allFormattedCount > missingFormattedCount) {
    const allText = formatSupportList(allSupports);
    return clampNoteLine(
      `Unrecognized support(s) preserved for ${activeDisplay}: ${missingText} (all supports: ${allText})`,
    );
  }
  return clampNoteLine(`Unrecognized support(s) preserved for ${activeDisplay}: ${missingText}`);
}

/** Deduplicate preserved skill note lines while preserving order and enforcing a hard line cap. */
export function boundPreservedSkillNotes(lines: readonly string[]): readonly string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of lines) {
    const line = clampNoteLine(rawLine.trim());
    if (line.length === 0 || seen.has(line)) {
      continue;
    }
    seen.add(line);
    unique.push(line);
  }
  if (unique.length <= MAX_PRESERVED_SKILL_NOTE_LINES) {
    return unique;
  }
  const omitted = unique.length - MAX_PRESERVED_SKILL_NOTE_LINES;
  return [
    ...unique.slice(0, MAX_PRESERVED_SKILL_NOTE_LINES),
    `Additional unrecognized skill notes omitted (${omitted} more)`,
  ];
}

const UNTRANSLATED_RUNE_NOTE_RE =
  /^(?:-\s*)?(?:\[import\]\s*)?Untranslated rune preserved:\s*(.+)$/i;

function isStaleResolvedRuneWarning(
  line: string,
  resolvedRunes?: ReadonlySet<string> | undefined,
  translator?: WeGameTranslator | undefined,
): boolean {
  const m = UNTRANSLATED_RUNE_NOTE_RE.exec(line.trim());
  const rawRune = m?.[1]?.trim();
  if (rawRune === undefined || rawRune.length === 0) {
    return false;
  }
  if (resolvedRunes?.has(rawRune) === true) {
    return true;
  }
  if (translator !== undefined) {
    const res = translator.translateRune(rawRune);
    if (res.matched && res.translated.length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Merge optional pre-existing `<Notes>` content with WeGame import warnings and preserved
 * raw skill lines. Never clobbers pre-existing content, drops stale untranslated-rune warnings
 * once a rune is resolved, and deduplicates appended lines.
 */
export function buildWeGameNotesText(params: {
  readonly existingNotes?: string | undefined;
  readonly warnings: readonly string[];
  readonly checklist?: readonly WeGameCompletionChecklistItem[] | undefined;
  readonly preservedSkillNotes: readonly string[];
  readonly resolvedRunes?: ReadonlySet<string> | undefined;
  readonly translator?: WeGameTranslator | undefined;
}): string {
  const existingNorm =
    params.existingNotes !== undefined
      ? params.existingNotes.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trimEnd()
      : "";
  const lines: string[] = [];
  const seen = new Set<string>();

  if (existingNorm.trim().length > 0) {
    for (const ln of existingNorm.split("\n")) {
      if (isStaleResolvedRuneWarning(ln, params.resolvedRunes, params.translator)) {
        continue;
      }
      lines.push(ln);
      const trimmed = ln.trim();
      if (trimmed.length > 0) {
        seen.add(trimmed);
      }
    }
  }

  const appendUnique = (line: string): void => {
    const key = line.trim();
    if (key.length === 0 || seen.has(key)) {
      return;
    }
    seen.add(key);
    lines.push(line);
  };

  appendUnique("WeGame PoE2 CN Import");
  for (const w of params.warnings) {
    if (isStaleResolvedRuneWarning(w, params.resolvedRunes, params.translator)) {
      continue;
    }
    appendUnique(`[import] ${w}`);
  }
  for (const note of boundPreservedSkillNotes(params.preservedSkillNotes)) {
    appendUnique(`[import] ${note}`);
  }
  if (params.checklist !== undefined && params.checklist.length > 0) {
    for (const line of formatWeGameChecklistMarkdown(params.checklist)) {
      appendUnique(line);
    }
  }
  return lines.join("\n");
}
