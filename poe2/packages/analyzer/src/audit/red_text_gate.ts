// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, isUnknownArray } from "@pob4agents/core";
import type { RedTextGateSummary } from "@pob4agents/schema";
import type { AnalyzerWorker } from "../worker_adapter.js";
import { probeAndTriageRedText, type RedTextTriageOptions } from "./red_text.js";

/** Minimal slot state required to track red-text gate verification, acks, and probe degradation. */
export interface RedTextGateSlotState {
  readonly rev: number;
  redTextGate?: { readonly rev: number; readonly summary: RedTextGateSummary } | undefined;
  redTextProbeDegradedRev?: number | undefined;
  ackedGateKey?: string | undefined;
}

export type RedTextGateWarningSurface = "cli" | "mcp";

export const RED_TEXT_PROBE_DEGRADED_PREFIX = "[red-text-probe-degraded]" as const;
export const RED_TEXT_PROBE_DEGRADED_WARNING =
  "[red-text-probe-degraded] PoB2 red_text_probe failed; core red-text gate could not be verified (run pob2 audit)" as const;
export const RED_TEXT_PROBE_DEGRADED_WARNING_MCP =
  "[red-text-probe-degraded] PoB2 red_text_probe failed; core red-text gate could not be verified (retry poe2_diagnose_build)" as const;

function formatRedTextGateWarning(
  summary: RedTextGateSummary,
  surface: RedTextGateWarningSurface = "cli",
): string {
  if (surface === "mcp") {
    return `[RED-TEXT-GATE] ${summary.coreCount} core red-text lines unconfirmed (gateKey=${summary.gateKey ?? "none"}; inspect via poe2_diagnose_build; pass red_text_ack <gateKey> ONLY after explicit user reply, never self-fill)`;
  }
  return `[RED-TEXT-GATE] ${summary.coreCount} core red-text lines unconfirmed (gateKey=${summary.gateKey ?? "none"}; see pob2 audit; pass --red-text-ack <gateKey> ONLY after explicit user reply, never self-fill)`;
}

export function clearSlotRedTextGate(rec: RedTextGateSlotState): void {
  rec.redTextGate = undefined;
  rec.redTextProbeDegradedRev = undefined;
  rec.ackedGateKey = undefined;
}

export function updateSlotRedTextGate(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
): void {
  rec.redTextGate = { rev: rec.rev, summary };
  rec.redTextProbeDegradedRev = undefined;
  if (summary.gateKey === null || rec.ackedGateKey !== summary.gateKey) {
    rec.ackedGateKey = undefined;
  }
}

export function markSlotRedTextProbeDegraded(rec: RedTextGateSlotState): void {
  if (rec.redTextGate !== undefined && rec.redTextGate.rev === rec.rev) {
    return;
  }
  rec.redTextGate = undefined;
  rec.redTextProbeDegradedRev = rec.rev;
}

export async function refreshSlotRedTextGate(
  rec: RedTextGateSlotState,
  worker: AnalyzerWorker | BridgeTransport,
  options?: RedTextTriageOptions,
): Promise<RedTextGateSummary> {
  const { audit, probeOk } = await probeAndTriageRedText(worker, options);
  if (probeOk) {
    updateSlotRedTextGate(rec, audit.gate);
    return audit.gate;
  }
  if (rec.redTextGate !== undefined && rec.redTextGate.rev === rec.rev) {
    return rec.redTextGate.summary;
  }
  markSlotRedTextProbeDegraded(rec);
  return audit.gate;
}

export async function ensureSlotRedTextGate(
  rec: RedTextGateSlotState,
  worker: AnalyzerWorker | BridgeTransport,
): Promise<RedTextGateSummary> {
  if (rec.redTextGate !== undefined && rec.redTextGate.rev === rec.rev) {
    return rec.redTextGate.summary;
  }
  return refreshSlotRedTextGate(rec, worker);
}

export function recordSlotRedTextAck(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  ack: string | undefined,
): void {
  if (ack === undefined || summary.gateKey === null) {
    return;
  }
  if (ack.trim() === summary.gateKey) {
    rec.ackedGateKey = summary.gateKey;
  }
}

export function resolveSlotRedTextGateWarning(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  expectedRev: number = rec.rev,
  surface: RedTextGateWarningSurface = "cli",
): string | null {
  if (summary.required && summary.gateKey !== null) {
    if (rec.ackedGateKey === summary.gateKey) {
      return null;
    }
    return formatRedTextGateWarning(summary, surface);
  }
  if (rec.redTextProbeDegradedRev === expectedRev) {
    return surface === "mcp"
      ? RED_TEXT_PROBE_DEGRADED_WARNING_MCP
      : RED_TEXT_PROBE_DEGRADED_WARNING;
  }
  return null;
}

export function appendRedTextGateWarningIfNeeded(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  ack: string | undefined,
  payload: Record<string, unknown>,
  expectedRev: number = rec.rev,
  surface: RedTextGateWarningSurface = "cli",
): Record<string, unknown> {
  recordSlotRedTextAck(rec, summary, ack);
  const warning = resolveSlotRedTextGateWarning(rec, summary, expectedRev, surface);
  if (warning === null) {
    return payload;
  }
  const existing = isUnknownArray(payload.warnings)
    ? payload.warnings.filter((w): w is string => typeof w === "string")
    : [];
  if (existing.includes(warning)) {
    return payload;
  }
  return { ...payload, warnings: [...existing, warning] };
}
