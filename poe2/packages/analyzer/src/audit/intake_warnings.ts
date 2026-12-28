// SPDX-License-Identifier: GPL-3.0-only

import { SQUIRE_ANTI_PRUNING_ADVISORY } from "@pob4agents/game-data";
import { truncateUtf8Text } from "./intake_sections.js";
import { RED_TEXT_PROBE_DEGRADED_PREFIX } from "./red_text_gate.js";

export const SQUIRE_GEAR_MISSING_PREFIX = "[squire-6slot-missing]" as const;
export const SQUIRE_GUARDRAIL_PREFIX = "[squire-guardrail]" as const;

const PINNED_INTAKE_WARNING_PREFIXES = [
  "[intake-degraded]",
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  SQUIRE_GEAR_MISSING_PREFIX,
  "[RED-TEXT-GATE",
  SQUIRE_GUARDRAIL_PREFIX,
] as const;

function isSquireEquipmentGapWarning(trimmed: string): boolean {
  return (
    trimmed.startsWith(SQUIRE_GEAR_MISSING_PREFIX) ||
    trimmed.includes("骑士侍从 6 槽装备") ||
    trimmed.includes("Knight Squire's 6-slot equipment") ||
    trimmed.includes("squireGear 6-slot equipment")
  );
}

function isSquireGuardrailWarning(trimmed: string): boolean {
  return (
    trimmed.startsWith(SQUIRE_GUARDRAIL_PREFIX) ||
    trimmed === SQUIRE_ANTI_PRUNING_ADVISORY ||
    trimmed.includes("Summon Squire (Esteemed Mentor):")
  );
}

function pinnedIntakeWarningRank(trimmed: string): number {
  if (trimmed.startsWith("[intake-degraded]")) return 0;
  if (trimmed.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX)) return 1;
  if (isSquireEquipmentGapWarning(trimmed)) return 2;
  if (trimmed.startsWith("[RED-TEXT-GATE")) return 3;
  if (isSquireGuardrailWarning(trimmed)) return 4;
  return -1;
}

/** Prefix Squire 6-slot gap & anti-pruning warnings so truncations keep them pinned. */
export function normalizePinnedIntakeWarning(warning: string): string {
  const trimmed = warning.trimStart();
  if (isSquireEquipmentGapWarning(trimmed) && !trimmed.startsWith(SQUIRE_GEAR_MISSING_PREFIX)) {
    return `${SQUIRE_GEAR_MISSING_PREFIX} ${trimmed}`;
  }
  if (isSquireGuardrailWarning(trimmed) && !trimmed.startsWith(SQUIRE_GUARDRAIL_PREFIX)) {
    return `${SQUIRE_GUARDRAIL_PREFIX} ${trimmed}`;
  }
  return warning;
}

export function prioritizeIntakeWarnings(warnings: readonly string[]): {
  readonly pinned: readonly string[];
  readonly others: readonly string[];
} {
  const pinnedRanked: Array<{
    readonly warning: string;
    readonly rank: number;
    readonly index: number;
  }> = [];
  const others: string[] = [];
  for (let i = 0; i < warnings.length; i += 1) {
    const w = warnings[i];
    if (w === undefined) continue;
    const trimmed = w.trimStart();
    const rank = pinnedIntakeWarningRank(trimmed);
    if (rank >= 0 || PINNED_INTAKE_WARNING_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
      pinnedRanked.push({ warning: w, rank: rank >= 0 ? rank : 5, index: i });
    } else {
      others.push(w);
    }
  }
  pinnedRanked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return { pinned: pinnedRanked.map((entry) => entry.warning), others };
}

export function compactPinnedIntakeWarning(warning: string): string {
  const trimmed = warning.trimStart();
  if (trimmed.startsWith("[intake-degraded]")) {
    return "[intake-degraded]";
  }
  if (trimmed.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX)) {
    return RED_TEXT_PROBE_DEGRADED_PREFIX;
  }
  if (trimmed.startsWith("[RED-TEXT-GATE: AUTONOMOUS]")) {
    return "[RED-TEXT-GATE: AUTONOMOUS]";
  }
  if (trimmed.startsWith("[RED-TEXT-GATE")) {
    return "[RED-TEXT-GATE]";
  }
  if (isSquireEquipmentGapWarning(trimmed)) {
    return SQUIRE_GEAR_MISSING_PREFIX;
  }
  if (isSquireGuardrailWarning(trimmed)) {
    return SQUIRE_GUARDRAIL_PREFIX;
  }
  return trimmed;
}

export function truncatePinnedIntakeWarning(warning: string, maxBytes: number): string {
  const normalized = normalizePinnedIntakeWarning(warning);
  const truncated = truncateUtf8Text(normalized, maxBytes);
  const compact = compactPinnedIntakeWarning(normalized);
  if (
    compact !== normalized.trimStart() &&
    prioritizeIntakeWarnings([truncated]).pinned.length === 0
  ) {
    return compact;
  }
  return truncated;
}
