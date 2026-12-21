// SPDX-License-Identifier: GPL-3.0-only
import {
  buildRedTextGateRequiredError,
  RED_TEXT_PROBE_DEGRADED_WARNING,
} from "@pob4agents/analyzer";
import { AppError, isRecord, readStringOr } from "@pob4agents/core";
import { RedTextGateCoreItemSchema, RedTextGateSummarySchema } from "@pob4agents/schema";
import { callDaemon, readDaemonState } from "../../daemon/index.js";
import type { CliCommandContext } from "../types.js";

/** The daemon refused because the target slot has no build loaded (`requireLoadedSlot`). */
export function isNoBuildError(err: unknown): boolean {
  return (
    err instanceof AppError &&
    (String(err.code) === "POE2-NO-BUILD" || err.details?.hasLoadedBuild === false)
  );
}

/**
 * Query a running daemon slot's red-text gate (rehydrating/refreshing and recording
 * `--red-text-ack` if passed) without ever auto-starting a stopped daemon.
 * Throws `RED_TEXT_GATE_REQUIRED` (exit 2) when the live slot is `BLOCKED` and neither
 * valid `--red-text-ack` nor `--autonomous` was provided.
 * Surfaces `[red-text-probe-degraded]` if a live daemon fails to verify the gate.
 */
export async function fetchLiveSlotRedTextGateWarning(
  ctx: CliCommandContext,
  target: string,
): Promise<string | null> {
  if (readDaemonState(ctx.runtimeDir) === null) {
    return null;
  }
  try {
    const res = await callDaemon(
      "slot_red_text_gate",
      {
        target,
        ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
        ...(ctx.flags.autonomous ? { autonomous: true } : {}),
      },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        autoStart: false,
        timeoutMs: 50_000,
      },
    );
    const state = readStringOr(res, "state").toUpperCase();
    if (state === "BLOCKED" || res.allowed === false) {
      const parsedGate = RedTextGateSummarySchema.safeParse(res.gate);
      const summary = parsedGate.success
        ? parsedGate.data
        : {
            required: true,
            coreCount:
              isRecord(res.gate) && typeof res.gate.coreCount === "number" ? res.gate.coreCount : 1,
            gateKey:
              isRecord(res.gate) && typeof res.gate.gateKey === "string" ? res.gate.gateKey : null,
          };
      const rawCore = Array.isArray(res.coreSuspects) ? res.coreSuspects : [];
      const coreSuspects = rawCore
        .map((item) => RedTextGateCoreItemSchema.safeParse(item))
        .filter((r) => r.success)
        .map((r) => r.data);
      throw buildRedTextGateRequiredError(summary, coreSuspects);
    }
    const warning = readStringOr(res, "warning").trim();
    return warning.length > 0 ? warning : null;
  } catch (err) {
    if (err instanceof AppError && err.code === "RED_TEXT_GATE_REQUIRED") {
      throw err;
    }
    if (
      err instanceof AppError &&
      ((err.code === "POE2-DAEMON-ERROR" && err.message === "PoB2 daemon is not running.") ||
        err.code === "POE2-INVALID-ARGS")
    ) {
      return null;
    }
    return RED_TEXT_PROBE_DEGRADED_WARNING;
  }
}
