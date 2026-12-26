// SPDX-License-Identifier: GPL-3.0-only
import {
  applySlotSoftBannerFolding,
  buildCompactIntakePayload,
  diagnoseBuild,
  evaluateRedTextGate,
  markSlotRedTextProbeDegraded,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import { readOptionalBoolean, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import type { BridgeClient } from "@pob4agents/lua-bridge";
import { DIAGNOSE_INCLUDE_SECTIONS } from "@pob4agents/schema";
import type { DaemonSlotRecord } from "../types.js";
import { wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

export interface LoadIntakeRunOptions {
  readonly target: string;
  readonly engineDir: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly loadResult: Readonly<Record<string, unknown>>;
  readonly preloadedStats?: Readonly<Record<string, unknown>> | undefined;
  readonly preloadedBuildInfo?: Readonly<Record<string, unknown>> | undefined;
  readonly preloadedNotes?:
    | {
        readonly text: string;
        readonly preview: string;
        readonly lineCount: number;
        readonly rawLength: number;
        readonly hasNotes: boolean;
      }
    | undefined;
  readonly persistSlotsRecovery: () => void;
}

/**
 * Execute single-shot composite triage (`load --intake`) inside the active slot lock,
 * reusing the just-loaded baseline `mainOutput` and updating the slot's unified `RedTextGate`.
 */
export async function runLoadIntakeOnClient(
  client: BridgeClient,
  rec: DaemonSlotRecord,
  options: LoadIntakeRunOptions,
): Promise<Record<string, unknown>> {
  const { target, engineDir, params, loadResult, persistSlotsRecovery } = options;
  const worker = wrapBridgeClientAsAnalyzerWorker(client, rec, engineDir, persistSlotsRecovery);
  const ack = readOptionalString(params, "red_text_ack");
  const autonomous = readOptionalBoolean(params, "autonomous") === true;

  const diag = await diagnoseBuild(worker, {
    overcapTarget: readOptionalNumber(params, "overcap"),
    chaosFloor: readOptionalNumber(params, "chaos_floor"),
    engineDir,
    target,
    full: true,
    include: DIAGNOSE_INCLUDE_SECTIONS,
    ...(options.preloadedStats !== undefined ? { preloadedStats: options.preloadedStats } : {}),
    ...(options.preloadedBuildInfo !== undefined
      ? { preloadedBuildInfo: options.preloadedBuildInfo }
      : {}),
    ...(options.preloadedNotes !== undefined ? { preloadedNotes: options.preloadedNotes } : {}),
  });

  const probeDegraded = diag.audit.warnings.some((w) =>
    w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX),
  );
  if (probeDegraded) {
    markSlotRedTextProbeDegraded(rec);
  } else {
    updateSlotRedTextGate(rec, diag.redTextGate, diag.audit.unsupportedMods.coreSuspects);
  }

  const decision = evaluateRedTextGate(rec, diag.redTextGate, { ack, autonomous });
  const consumeSoftBanner = readOptionalBoolean(params, "consume_soft_banner") !== false;
  const foldedSummary = applySlotSoftBannerFolding(rec, decision.summary, rec.committedCode, {
    consumeSoftBanner,
  });
  const extraWarnings =
    decision.warning !== null && (decision.state === "AUTONOMOUS" || decision.state === "BLOCKED")
      ? [decision.warning]
      : [];

  return buildCompactIntakePayload({
    loadResult,
    diagnoseResult: diag,
    redTextGate: foldedSummary,
    warnings: extraWarnings,
  });
}
