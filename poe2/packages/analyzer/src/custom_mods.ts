// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, ownValue, readStringOr } from "@pob4agents/core";
import { readRecordArray } from "./worker_adapter.js";

export interface ExtractCustomModsOptions {
  readonly strictTopLevel?: boolean | undefined;
  readonly inputsMap?: ReadonlyMap<string, unknown> | undefined;
}

export function normalizeMultilineText(raw: string): string {
  return raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
}

export function isCustomModCommentLine(trimmedLine: string): boolean {
  return trimmedLine.startsWith("#") || trimmedLine.startsWith("//");
}

/**
 * Shared `customMods` extractor across `analyzer` (`inspect`, `what_if`, `audit/quest_rewards`).
 * - Handles both string `customMods` and `bridge.lua` array blocks (`{ title, text, enabled }`).
 * - Non-empty arrays whose entries are all `enabled: false` NEVER fall through to `inputs.customMods`.
 * - When `strictTopLevel` is true, any defined top-level `cfg.customMods` is authoritative and
 *   never falls through to `inputs`/`sections`.
 */
export function extractNormalizedCustomMods(
  cfg: Readonly<Record<string, unknown>>,
  options: ExtractCustomModsOptions = {},
): string {
  const strictTop = options.strictTopLevel === true;
  const raw = ownValue(cfg, "customMods");
  if (raw !== undefined) {
    if (typeof raw === "string") {
      const normalized = normalizeMultilineText(raw);
      if (strictTop || normalized.length > 0) {
        return normalized;
      }
    } else if (Array.isArray(raw)) {
      const parts: string[] = [];
      for (const entry of raw) {
        if (!isRecord(entry) || entry.enabled === false) {
          continue;
        }
        const text = typeof entry.text === "string" ? entry.text : "";
        if (text.length > 0) {
          parts.push(text);
        }
      }
      const normalized = normalizeMultilineText(parts.join("\n"));
      if (strictTop || raw.length > 0 || normalized.length > 0) {
        return normalized;
      }
    } else if (strictTop) {
      return "";
    }
  }

  const fromMap = options.inputsMap?.get("customMods");
  if (typeof fromMap === "string") {
    const normalized = normalizeMultilineText(fromMap);
    if (normalized.length > 0) {
      return normalized;
    }
  }

  for (const containerKey of ["input", "inputs"] as const) {
    const container = ownValue(cfg, containerKey);
    if (isRecord(container)) {
      const inputRaw = ownValue(container, "customMods");
      if (typeof inputRaw === "string") {
        const normalized = normalizeMultilineText(inputRaw);
        if (normalized.length > 0) {
          return normalized;
        }
      }
    }
  }

  for (const sec of readRecordArray(cfg, "sections")) {
    for (const item of readRecordArray(sec, "items")) {
      if (readStringOr(item, "var") === "customMods") {
        const val = ownValue(item, "value");
        if (typeof val === "string") {
          const normalized = normalizeMultilineText(val);
          if (normalized.length > 0) {
            return normalized;
          }
        }
      }
    }
  }
  return "";
}

/**
 * Split active `customMods` into trimmed non-empty lines, ignoring PoB2 `#` and `//` comments.
 */
export function extractActiveCustomModLines(
  cfg: Readonly<Record<string, unknown>>,
  options: ExtractCustomModsOptions = {},
): string[] {
  const text = extractNormalizedCustomMods(cfg, options);
  if (text.length === 0) {
    return [];
  }
  const lines: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length > 0 && !isCustomModCommentLine(trimmed)) {
      lines.push(trimmed);
    }
  }
  return lines;
}
