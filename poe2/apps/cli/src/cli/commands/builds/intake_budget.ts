// SPDX-License-Identifier: GPL-3.0-only
import { RED_TEXT_PROBE_DEGRADED_PREFIX } from "@pob4agents/analyzer";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readStringOr,
  redactJsonValue,
  redactSecrets,
} from "@pob4agents/core";
import { normalizeCliEnvelope } from "../../output.js";

export const CLI_INTAKE_MAX_JSON_BYTES = 5_500;
export const CLI_INTAKE_WARNING_MAX_CHARS = 180;

const PINNED_INTAKE_WARNING_PREFIXES = [
  "[intake-degraded]",
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  "[RED-TEXT-GATE",
] as const;

const PINNED_WARNING_MIN_BYTES = 160;

function isPinnedIntakeWarning(warning: string): boolean {
  const trimmed = warning.trimStart();
  return PINNED_INTAKE_WARNING_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function prioritizeIntakeWarnings(warnings: readonly string[]): {
  readonly pinned: readonly string[];
  readonly others: readonly string[];
} {
  const pinned: string[] = [];
  const others: string[] = [];
  for (const w of warnings) {
    if (isPinnedIntakeWarning(w)) {
      pinned.push(w);
    } else {
      others.push(w);
    }
  }
  return { pinned, others };
}

export function truncateWarningChars(raw: string, maxChars = CLI_INTAKE_WARNING_MAX_CHARS): string {
  const clean = raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  const cps = [...clean];
  if (cps.length <= maxChars) {
    return clean;
  }
  const suffix = "...";
  const keep = Math.max(0, maxChars - suffix.length);
  return `${cps.slice(0, keep).join("")}${suffix}`;
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const suffix = "...";
  const budget = Math.max(0, maxBytes - suffix.length);
  let bytes = 0;
  let cut = 0;
  for (const ch of text) {
    const cb = Buffer.byteLength(ch, "utf8");
    if (bytes + cb > budget) break;
    bytes += cb;
    cut += ch.length;
  }
  return `${text.slice(0, cut)}${suffix}`;
}

export function measureFinalIntakeStdoutBytes(payload: Readonly<Record<string, unknown>>): number {
  const normalized = normalizeCliEnvelope(payload, true);
  const redacted = redactJsonValue(normalized);
  const serialized = redactSecrets(JSON.stringify(redacted, null, 2));
  return Buffer.byteLength(`${serialized}\n`, "utf8");
}

function capStringField(rec: Record<string, unknown>, key: string, maxBytes: number): void {
  const val = ownValue(rec, key);
  if (typeof val === "string") {
    rec[key] = truncateUtf8Bytes(val, maxBytes);
  }
}

function trimIntakeWarningsForBudget(next: Record<string, unknown>, maxBytes: number): boolean {
  if (!isUnknownArray(next.warnings)) {
    return measureFinalIntakeStdoutBytes(next) <= maxBytes;
  }
  const rawWarns = next.warnings.filter((w): w is string => typeof w === "string");
  const { pinned, others } = prioritizeIntakeWarnings(rawWarns);
  const prioritized = [...pinned, ...others];

  for (const [count, byteCap] of [
    [6, 180],
    [4, 140],
    [2, 120],
    [1, 100],
  ] as const) {
    const keepCount = Math.max(count, pinned.length);
    next.warnings = prioritized
      .slice(0, keepCount)
      .map((w, idx) =>
        truncateUtf8Bytes(
          w,
          idx < pinned.length ? Math.max(byteCap, PINNED_WARNING_MIN_BYTES) : byteCap,
        ),
      );
    if (measureFinalIntakeStdoutBytes(next) <= maxBytes) {
      return true;
    }
  }
  if (pinned.length > 0) {
    next.warnings = pinned.map((w) => truncateUtf8Bytes(w, PINNED_WARNING_MIN_BYTES));
    if (measureFinalIntakeStdoutBytes(next) <= maxBytes) {
      return true;
    }
  }
  return false;
}

function trimItemsAndSkillsForBudget(next: Record<string, unknown>): void {
  capStringField(next, "sourceLabel", 80);
  capStringField(next, "reviewFlag", 120);
  if (isRecord(next.items) && isUnknownArray(next.items.slots)) {
    next.items = {
      ...next.items,
      slots: next.items.slots.map((slot) => {
        if (!isRecord(slot)) return slot;
        const displayName = readStringOr(slot, "nameZh") || readStringOr(slot, "name");
        return {
          slot: readStringOr(slot, "slot"),
          name: truncateUtf8Bytes(displayName, 48),
          ...(typeof slot.runicWard === "number" ? { runicWard: slot.runicWard } : {}),
          ...(slot.hasRunicWard === true ? { hasRunicWard: true as const } : {}),
        };
      }),
    };
  }
  if (isRecord(next.skills)) {
    const mg = isRecord(next.skills.mainGroup) ? next.skills.mainGroup : null;
    next.skills = {
      ...next.skills,
      secondaryGroups: [],
      ...(mg !== null
        ? {
            mainGroup: {
              ...mg,
              label: truncateUtf8Bytes(readStringOr(mg, "label"), 48),
              ...(typeof mg.labelZh === "string"
                ? { labelZh: truncateUtf8Bytes(mg.labelZh, 48) }
                : {}),
              gems: (isUnknownArray(mg.gems) ? mg.gems : [])
                .slice(0, 6)
                .map((g) => (typeof g === "string" ? truncateUtf8Bytes(g, 40) : g)),
            },
          }
        : {}),
    };
  }
}

function trimSecondarySectionsForBudget(next: Record<string, unknown>, maxBytes: number): boolean {
  const rawFindings = next.findings;
  if (isUnknownArray(rawFindings)) {
    for (const limit of [3, 1, 0] as const) {
      if (limit === 0) {
        delete next.findings;
      } else {
        next.findings = rawFindings.slice(0, limit);
      }
      if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return true;
    }
  }
  if (isRecord(next.spirit)) {
    next.spirit = { ...next.spirit, reservations: [] };
    if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return true;
  }
  if (isRecord(next.affinity)) {
    const { conflicts: _omitConflicts, ...rest } = next.affinity;
    next.affinity = rest;
    if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return true;
  }
  const rawRedText = next.redText;
  if (isRecord(rawRedText) && isUnknownArray(rawRedText.coreSuspects)) {
    next.redText = {
      ...rawRedText,
      coreSuspects: rawRedText.coreSuspects.slice(0, 1).map((entry) =>
        isRecord(entry)
          ? {
              ...(typeof entry.slot === "string" ? { slot: entry.slot } : {}),
              sourceName: truncateUtf8Bytes(readStringOr(entry, "sourceName"), 48),
              ...(typeof entry.sourceNameZh === "string"
                ? { sourceNameZh: truncateUtf8Bytes(entry.sourceNameZh, 48) }
                : {}),
              line: truncateUtf8Bytes(readStringOr(entry, "line"), 80),
            }
          : entry,
      ),
    };
    if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return true;
    next.redText = { ...rawRedText, coreSuspects: [] };
    if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return true;
  }
  return false;
}

/**
 * Final CLI-side byte-budget guard for `load --intake --json`, run after pre-resolved warning
 * merging and class localization and measured against the exact redacted pretty JSON + newline
 * output emitted to stdout. Preserves the minimal core envelope (`ok`, `game`, `redTextGate`,
 * `loaded`, `intake`, `target`, `panel`).
 */
export function enforceCliIntakeByteBudget(
  payload: Record<string, unknown>,
  maxBytes = CLI_INTAKE_MAX_JSON_BYTES,
): Record<string, unknown> {
  if (measureFinalIntakeStdoutBytes(payload) <= maxBytes) {
    return payload;
  }
  const next: Record<string, unknown> = { ...payload };

  // Drop bulky non-core raw-load sections first so long notes or import metadata do not
  // crush core intake warnings before the space is reclaimed.
  for (const key of [
    "notes",
    "importStats",
    "importSummary",
    "importWarnings",
    "fixupWarnings",
    "postLoadFixups",
  ] as const) {
    if (Object.hasOwn(next, key)) {
      delete next[key];
      if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return next;
    }
  }

  if (trimIntakeWarningsForBudget(next, maxBytes)) return next;

  trimItemsAndSkillsForBudget(next);
  if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return next;

  if (trimSecondarySectionsForBudget(next, maxBytes)) return next;

  if (isUnknownArray(next.warnings)) {
    const rawWarns = next.warnings.filter((w): w is string => typeof w === "string");
    const { pinned } = prioritizeIntakeWarnings(rawWarns);
    if (pinned.length === 0 && next.intakeDegraded !== true) {
      delete next.warnings;
    } else if (pinned.length > 0) {
      next.warnings = pinned.map((w) => truncateUtf8Bytes(w, PINNED_WARNING_MIN_BYTES));
    }
    if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return next;
  }
  if (isRecord(next.skills) && isRecord(next.skills.mainGroup)) {
    next.skills = { ...next.skills, mainGroup: { ...next.skills.mainGroup, gems: [] } };
  }
  for (const key of [
    "affinity",
    "skills",
    "spirit",
    "items",
    "reviewFlag",
    "findingsTotal",
  ] as const) {
    if (Object.hasOwn(next, key)) {
      delete next[key];
      if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return next;
    }
  }
  capStringField(next, "sourceLabel", 24);
  if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return next;
  for (const key of ["versionStamp", "redText", "buildInfo"] as const) {
    if (Object.hasOwn(next, key)) {
      delete next[key];
      if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return next;
    }
  }
  if (isUnknownArray(next.warnings)) {
    const rawWarns = next.warnings.filter((w): w is string => typeof w === "string");
    const { pinned } = prioritizeIntakeWarnings(rawWarns);
    if (pinned.length > 0) {
      for (const byteCap of [120, 80, 48] as const) {
        next.warnings = pinned.map((w) => truncateUtf8Bytes(w, byteCap));
        if (measureFinalIntakeStdoutBytes(next) <= maxBytes) return next;
      }
    }
    delete next.warnings;
  }
  return next;
}
