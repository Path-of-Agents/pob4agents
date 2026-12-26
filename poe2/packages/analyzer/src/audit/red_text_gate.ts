// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import { AppError, type BridgeTransport, EXIT_CODES, isUnknownArray } from "@pob4agents/core";
import type {
  RedTextGateCoreItem,
  RedTextGateState,
  RedTextGateSummary,
  RedTextModEntry,
} from "@pob4agents/schema";
import type { AnalyzerWorker } from "../worker_adapter.js";
import { probeAndTriageRedText, type RedTextTriageOptions } from "./red_text.js";

/** Minimal slot state required to track red-text gate verification, acks, and probe degradation. */
export interface RedTextGateSlotState {
  readonly rev: number;
  redTextGate?:
    | {
        readonly rev: number;
        readonly summary: RedTextGateSummary;
        readonly coreSuspects?: readonly RedTextGateCoreItem[] | undefined;
      }
    | undefined;
  redTextProbeDegradedRev?: number | undefined;
  ackedGateKey?: string | undefined;
  lastSoftBannerKey?: string | undefined;
}

export type RedTextGateWarningSurface = "cli" | "mcp";

export interface RedTextGateEvaluationOptions {
  readonly ack?: string | undefined;
  readonly autonomous?: boolean | undefined;
  readonly expectedRev?: number | undefined;
  readonly surface?: RedTextGateWarningSurface | undefined;
}

export interface RedTextGateDecision {
  readonly state: RedTextGateState;
  readonly allowed: boolean;
  readonly acknowledged: boolean;
  readonly autonomous: boolean;
  readonly summary: RedTextGateSummary;
  readonly coreSuspects: readonly RedTextGateCoreItem[];
  readonly warning: string | null;
}

export const RED_TEXT_PROBE_DEGRADED_PREFIX = "[red-text-probe-degraded]" as const;
export const RED_TEXT_PROBE_DEGRADED_WARNING =
  "[red-text-probe-degraded] PoB2 red_text_probe failed; core red-text gate could not be verified (run pob2 audit)" as const;
export const RED_TEXT_PROBE_DEGRADED_WARNING_MCP =
  "[red-text-probe-degraded] PoB2 red_text_probe failed; core red-text gate could not be verified (retry poe2_diagnose_build)" as const;
export const NEEDS_IN_GAME_CHECK_TAG = "NEEDS-IN-GAME-CHECK" as const;

export function toRedTextGateCoreItems(
  entries: readonly (RedTextGateCoreItem | RedTextModEntry)[] | undefined,
): readonly RedTextGateCoreItem[] {
  if (entries === undefined || entries.length === 0) {
    return [];
  }
  return entries.map((e) => ({
    sourceKind: e.sourceKind,
    ...(e.slot !== undefined && e.slot.length > 0 ? { slot: e.slot } : {}),
    sourceName: e.sourceName,
    ...(e.sourceNameZh !== undefined && e.sourceNameZh.length > 0
      ? { sourceNameZh: e.sourceNameZh }
      : {}),
    line: e.line,
    impactSummary: e.impactSummary,
  }));
}

function summarizeCoreItems(items: readonly RedTextGateCoreItem[]): string {
  if (items.length === 0) {
    return "(see pob2 audit for full unsimulated mechanics list)";
  }
  return items
    .slice(0, 5)
    .map((item) => {
      const prefix = item.slot !== undefined ? `${item.slot}/${item.sourceName}` : item.sourceName;
      return `${prefix}: ${item.line}`;
    })
    .join(" | ");
}

function formatRedTextGateWarning(
  summary: RedTextGateSummary,
  surface: RedTextGateWarningSurface = "cli",
): string {
  if (surface === "mcp") {
    return `[RED-TEXT-GATE] ${summary.coreCount} core red-text lines unconfirmed (gateKey=${summary.gateKey ?? "none"}; inspect via poe2_diagnose_build; pass red_text_ack <gateKey> ONLY after explicit user reply, never self-fill)`;
  }
  return `[RED-TEXT-GATE] ${summary.coreCount} core red-text lines unconfirmed (gateKey=${summary.gateKey ?? "none"}; see pob2 audit; pass --red-text-ack <gateKey> ONLY after explicit user reply, never self-fill)`;
}

export function formatAutonomousGateWarning(
  summary: RedTextGateSummary,
  coreSuspects: readonly RedTextGateCoreItem[],
): string {
  const details = summarizeCoreItems(coreSuspects);
  return `[RED-TEXT-GATE: AUTONOMOUS] [${NEEDS_IN_GAME_CHECK_TAG}] ${summary.coreCount} core unsimulated mechanic(s) bypassed via explicit --autonomous (gateKey=${summary.gateKey ?? "none"}); unsimulated: ${details}. Do not inject --custom-mods silently; verify affected outputs in-game.`;
}

export function clearSlotRedTextGate(rec: RedTextGateSlotState): void {
  rec.redTextGate = undefined;
  rec.redTextProbeDegradedRev = undefined;
  rec.ackedGateKey = undefined;
  rec.lastSoftBannerKey = undefined;
}

export function updateSlotRedTextGate(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  coreSuspects?: readonly RedTextGateCoreItem[] | readonly RedTextModEntry[] | undefined,
): void {
  const prevGateKey = rec.redTextGate?.summary.gateKey ?? null;
  const coreItems =
    coreSuspects !== undefined
      ? toRedTextGateCoreItems(coreSuspects)
      : rec.redTextGate?.summary.gateKey === summary.gateKey
        ? rec.redTextGate.coreSuspects
        : undefined;
  rec.redTextGate = {
    rev: rec.rev,
    summary: {
      required: summary.required,
      coreCount: summary.coreCount,
      gateKey: summary.gateKey,
    },
    ...(coreItems !== undefined && coreItems.length > 0 ? { coreSuspects: coreItems } : {}),
  };
  rec.redTextProbeDegradedRev = undefined;
  if (summary.gateKey === null || rec.ackedGateKey !== summary.gateKey) {
    rec.ackedGateKey = undefined;
  }
  if (summary.gateKey === null || prevGateKey !== summary.gateKey) {
    rec.lastSoftBannerKey = undefined;
  }
}

/**
 * Deduplicate/fold repeated `rc=0` soft-warning banners per `(slot, buildFingerprint, gateKey)`.
 * First presentation on a given build+gateKey returns the full summary (`bannerFolded` omitted);
 * subsequent read-only presentations on the identical build+gateKey return `bannerFolded: true`.
 * Never affects mutation/ranking hard blocks (`enforceSlotRedTextGate` still throws exit code 2).
 */
export function applySlotSoftBannerFolding(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  buildFingerprint?: string | null | undefined,
  options?: { readonly consumeSoftBanner?: boolean | undefined },
): RedTextGateSummary {
  if (
    !summary.required ||
    summary.gateKey === null ||
    summary.coreCount <= 0 ||
    summary.state !== "BLOCKED" ||
    summary.acknowledged === true ||
    summary.autonomous === true
  ) {
    return summary;
  }
  const cleanFp = buildFingerprint?.trim() ?? "";
  const buildHash =
    cleanFp.length > 0
      ? createHash("sha256").update(cleanFp).digest("hex").slice(0, 16)
      : `rev:${rec.rev}`;
  const compositeKey = `${buildHash}:${summary.gateKey}`;
  if (rec.lastSoftBannerKey === compositeKey) {
    return { ...summary, bannerFolded: true };
  }
  if (options?.consumeSoftBanner !== false) {
    rec.lastSoftBannerKey = compositeKey;
  }
  return summary;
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
    updateSlotRedTextGate(rec, audit.gate, audit.coreSuspects);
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

export function resolveSlotCoreSuspects(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
): readonly RedTextGateCoreItem[] {
  if (summary.coreSuspects !== undefined && summary.coreSuspects.length > 0) {
    return summary.coreSuspects;
  }
  if (
    rec.redTextGate !== undefined &&
    rec.redTextGate.summary.gateKey === summary.gateKey &&
    rec.redTextGate.coreSuspects !== undefined
  ) {
    return rec.redTextGate.coreSuspects;
  }
  return [];
}

/**
 * Unified red-text gate state machine (`CLEAR` / `BLOCKED` / `ACKNOWLEDGED` / `AUTONOMOUS`).
 * Valid matching `--red-text-ack` persists on the slot; `--autonomous` is strictly per-invocation.
 */
export function evaluateRedTextGate(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  options: RedTextGateEvaluationOptions = {},
): RedTextGateDecision {
  const expectedRev = options.expectedRev ?? rec.rev;
  const surface = options.surface ?? "cli";
  recordSlotRedTextAck(rec, summary, options.ack);
  const coreSuspects = resolveSlotCoreSuspects(rec, summary);

  if (!summary.required || summary.gateKey === null || summary.coreCount <= 0) {
    const degradedWarn =
      rec.redTextProbeDegradedRev === expectedRev
        ? surface === "mcp"
          ? RED_TEXT_PROBE_DEGRADED_WARNING_MCP
          : RED_TEXT_PROBE_DEGRADED_WARNING
        : null;
    return {
      state: "CLEAR",
      allowed: true,
      acknowledged: false,
      autonomous: false,
      summary: {
        required: false,
        coreCount: 0,
        gateKey: null,
        state: "CLEAR",
        acknowledged: false,
        autonomous: false,
      },
      coreSuspects: [],
      warning: degradedWarn,
    };
  }

  if (rec.ackedGateKey === summary.gateKey) {
    return {
      state: "ACKNOWLEDGED",
      allowed: true,
      acknowledged: true,
      autonomous: false,
      summary: {
        required: true,
        coreCount: summary.coreCount,
        gateKey: summary.gateKey,
        state: "ACKNOWLEDGED",
        acknowledged: true,
        autonomous: false,
      },
      coreSuspects,
      warning: null,
    };
  }

  if (options.autonomous === true) {
    return {
      state: "AUTONOMOUS",
      allowed: true,
      acknowledged: false,
      autonomous: true,
      summary: {
        required: true,
        coreCount: summary.coreCount,
        gateKey: summary.gateKey,
        state: "AUTONOMOUS",
        acknowledged: false,
        autonomous: true,
        ...(coreSuspects.length > 0 ? { coreSuspects } : {}),
      },
      coreSuspects,
      warning: formatAutonomousGateWarning(summary, coreSuspects),
    };
  }

  return {
    state: "BLOCKED",
    allowed: false,
    acknowledged: false,
    autonomous: false,
    summary: {
      required: true,
      coreCount: summary.coreCount,
      gateKey: summary.gateKey,
      state: "BLOCKED",
      acknowledged: false,
      autonomous: false,
    },
    coreSuspects,
    warning: formatRedTextGateWarning(summary, surface),
  };
}

export function buildRedTextGateRequiredError(
  summary: RedTextGateSummary,
  coreSuspects: readonly RedTextGateCoreItem[] = [],
): AppError {
  const gateKey = summary.gateKey ?? "none";
  const summaryText = summarizeCoreItems(coreSuspects);
  return new AppError(
    "RED_TEXT_GATE_REQUIRED",
    "RedTextGateRequired",
    `[RED-TEXT-GATE] Blocked: ${summary.coreCount} core unsimulated/red-text mechanic(s) require confirmation (gateKey=${gateKey}): ${summaryText}`,
    {
      exitCode: EXIT_CODES.RED_TEXT_GATE_REQUIRED,
      hint: `Inspect with 'pob2 audit', then re-run with '--red-text-ack ${gateKey}' after user confirmation or '--autonomous' for explicit autonomous optimization (${NEEDS_IN_GAME_CHECK_TAG}).`,
      details: {
        state: "BLOCKED",
        gateKey,
        coreCount: summary.coreCount,
        coreSuspects,
      },
    },
  );
}

/**
 * Enforce the unified red-text gate on downstream optimization/mutation commands.
 * Throws `RED_TEXT_GATE_REQUIRED` (exitCode = 2) when state is `BLOCKED`.
 */
export function enforceSlotRedTextGate(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  options: RedTextGateEvaluationOptions = {},
): RedTextGateDecision {
  const decision = evaluateRedTextGate(rec, summary, options);
  if (!decision.allowed) {
    throw buildRedTextGateRequiredError(decision.summary, decision.coreSuspects);
  }
  return decision;
}

export function stampRedTextGateDecision(
  payload: Record<string, unknown>,
  decision: RedTextGateDecision,
): Record<string, unknown> {
  let out: Record<string, unknown> = payload;
  if (decision.warning !== null) {
    const existing = isUnknownArray(out.warnings)
      ? out.warnings.filter((w): w is string => typeof w === "string")
      : [];
    if (!existing.includes(decision.warning)) {
      out = { ...out, warnings: [...existing, decision.warning] };
    }
  }
  if (decision.state === "AUTONOMOUS" || decision.state === "ACKNOWLEDGED") {
    out = { ...out, redTextGate: decision.summary };
  }
  return out;
}

export function resolveSlotRedTextGateWarning(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  expectedRev: number = rec.rev,
  surface: RedTextGateWarningSurface = "cli",
): string | null {
  return evaluateRedTextGate(rec, summary, { expectedRev, surface }).warning;
}

export function appendRedTextGateWarningIfNeeded(
  rec: RedTextGateSlotState,
  summary: RedTextGateSummary,
  ack: string | undefined,
  payload: Record<string, unknown>,
  expectedRev: number = rec.rev,
  surface: RedTextGateWarningSurface = "cli",
): Record<string, unknown> {
  const decision = evaluateRedTextGate(rec, summary, { ack, expectedRev, surface });
  if (decision.warning === null) {
    return payload;
  }
  const existing = isUnknownArray(payload.warnings)
    ? payload.warnings.filter((w): w is string => typeof w === "string")
    : [];
  if (existing.includes(decision.warning)) {
    return payload;
  }
  return { ...payload, warnings: [...existing, decision.warning] };
}
