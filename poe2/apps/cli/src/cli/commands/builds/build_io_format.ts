// SPDX-License-Identifier: GPL-3.0-only
import {
  classifyD2CoreUrl,
  createD2CoreUnsupportedUrlError,
  type ExportPoe2BuildResult,
  type Poe2DbShareResult,
  type WriteGameBuildDirResult,
} from "@pob4agents/build-import";
import { AppError, EXIT_CODES, isRecord, readStringOr } from "@pob4agents/core";
import { pickLocalizedClassField } from "../../display_lang.js";
import { formatEngineWarningText } from "./engine_warnings_format.js";
import { formatSquireSummaryLine } from "./squire_format.js";

/**
 * Apply an explicit CLI `--var <N>` flag to a d2core.com PoE2 planner URL,
 * or throw a clear `POE2-INVALID-ARGS` error when used with a non-d2core source.
 */
export function applyD2CoreVariantFlag(
  rawSource: string,
  variantFlag: number | undefined,
  commandName: string,
): string {
  if (variantFlag === undefined) {
    return rawSource;
  }
  const trimmed = rawSource.trim();
  const classified = classifyD2CoreUrl(trimmed);
  if (classified === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Flag --var on '${commandName}' is only supported for d2core.com PoE2 planner URLs (e.g. 'https://www.d2core.com/poe2/planner?bd=<id>').`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (classified.status === "unsupported") {
    throw createD2CoreUnsupportedUrlError(trimmed, classified);
  }
  const url = new URL(classified.canonicalUrl);
  url.searchParams.set("var", String(variantFlag));
  return url.toString();
}

export function formatLoadMarkdown(
  res: Readonly<Record<string, unknown>>,
  target: string,
  lang = "en",
): string {
  const info = isRecord(res.buildInfo) ? res.buildInfo : {};
  const cls = pickLocalizedClassField(info, "classNameZh", "className", lang, "?");
  const asc = pickLocalizedClassField(info, "ascendClassNameZh", "ascendClassName", lang, "None");
  const lvl = typeof info.level === "number" ? String(info.level) : "?";
  const srcKind = readStringOr(res, "sourceKind", "build");
  const lines: string[] = [
    `Loaded PoE2 build into slot \`${target}\` (${srcKind}): ${cls} / ${asc} Lv${lvl}`,
  ];
  const seen = new Set<string>();
  const pushWarn = (prefix: string, raw: unknown): void => {
    if (typeof raw !== "string") {
      return;
    }
    const text = raw.trim();
    if (text.length === 0 || seen.has(text)) {
      return;
    }
    seen.add(text);
    lines.push(prefix.length > 0 ? `- ${prefix} ${text}` : `- ${text}`);
  };
  const fixups = Array.isArray(res.fixupWarnings) ? res.fixupWarnings : [];
  for (const w of fixups) {
    pushWarn("", w);
  }
  const impWarns = Array.isArray(res.importWarnings) ? res.importWarnings : [];
  for (const w of impWarns) {
    pushWarn("[import]", w);
  }
  const merged = Array.isArray(res.warnings) ? res.warnings : [];
  for (const w of merged) {
    pushWarn("", w);
  }
  const engWarns = Array.isArray(res.engineWarnings) ? res.engineWarnings : [];
  for (const w of engWarns) {
    const text = formatEngineWarningText(w);
    if (text !== null) {
      pushWarn("[engine]", text);
    }
  }
  if (
    typeof res.disconnectedNodesDropped === "number" &&
    res.disconnectedNodesDropped > 0 &&
    !lines.some((ln) => ln.includes("[tree-disconnected]"))
  ) {
    const rawDropped = Array.isArray(res.droppedNodeIds)
      ? res.droppedNodeIds.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
      : [];
    const shown = rawDropped.slice(0, 20).map((n) => Math.trunc(n));
    const more = res.disconnectedNodesDropped - shown.length;
    const idTail =
      shown.length > 0
        ? ` (dropped: [${shown.join(", ")}${more > 0 ? `, +${more} more` : ""}])`
        : "";
    lines.push(
      `- [tree-disconnected] ${res.disconnectedNodesDropped} passive node(s) dropped on load${idTail}.`,
    );
  }
  const notes = isRecord(res.notes) ? res.notes : {};
  if (notes.hasNotes === true) {
    const cnt = typeof notes.lineCount === "number" ? notes.lineCount : 0;
    lines.push(`- Author Notes (${cnt} lines) available via \`pob2 notes\`.`);
  }
  const summary = isRecord(res.importSummary) ? res.importSummary : null;
  if (summary !== null && Array.isArray(summary.variants) && summary.variants.length > 1) {
    const activeIdx =
      typeof summary.activeVariantIndex === "number" ? summary.activeVariantIndex : 1;
    const varLabels = summary.variants
      .filter((v): v is Record<string, unknown> => isRecord(v))
      .map(
        (v) =>
          `#${String(v.index ?? "?")} ${readStringOr(v, "name", "?")}(Lv${String(v.level ?? "?")})`,
      );
    if (varLabels.length > 0) {
      lines.push(
        `- Active variant: #${activeIdx} of ${varLabels.length} (${varLabels.join(" | ")})`,
      );
    }
  }
  const squireLine = formatSquireSummaryLine(res.squire, lang);
  if (squireLine.length > 0) {
    lines.push(squireLine);
  }
  return lines.join("\n");
}

export function formatNotesMarkdown(res: Readonly<Record<string, unknown>>): string {
  const hasNotes = res.hasNotes === true;
  if (!hasNotes) {
    return "No author build notes found.";
  }
  const text = readStringOr(res, "text");
  const count = typeof res.lineCount === "number" ? res.lineCount : 0;
  return `### Author Build Notes (${count} lines)\n\n${text}`;
}

export function formatExportShareMarkdown(
  share: Poe2DbShareResult,
  warnings: readonly string[] = [],
): string {
  const lines: string[] = [`PoE2DB Share Link: ${share.url}`];
  if (share.url !== share.canonicalUrl) {
    lines.push(`Canonical URL: ${share.canonicalUrl}`);
  }
  lines.push(`Raw URL: ${share.rawUrl}`);
  for (const w of warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}

export function formatExportBuildWriteMarkdown(
  result: ExportPoe2BuildResult,
  written: WriteGameBuildDirResult,
  warnings: readonly string[] = [],
): string {
  const lines: string[] = [
    `Wrote PoE2 .build file: ${written.filePath}`,
    `- Name: ${result.build.name}${result.build.ascendancy ? ` (${result.build.ascendancy})` : ""}`,
    `- Contents: ${result.stats.passiveCount} passives, ${result.stats.skillCount} skills, ${result.stats.inventorySlotCount} inventory slots (lang=${result.lang}${result.mergeStages ? `, stages=${result.stats.stageCount}` : ""})`,
  ];
  for (const w of warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}
