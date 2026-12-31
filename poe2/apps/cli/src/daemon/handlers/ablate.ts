// SPDX-License-Identifier: GPL-3.0-only
/**
 * The `ablate` daemon action.
 *
 * Ablation is a downstream optimisation, so it passes the same red-text gate as
 * `what-if`, `tree prune`, `fix_gaps`, `rune rank` and `instill rank`: the slot
 * record owns the gate state, and the caller supplies the gated runner that
 * checks it before the measurement loop starts. Kept out of `analysis.ts` so
 * that file stays inside the code budget.
 */
import {
  ABLATE_KINDS,
  type AblateKind,
  type AnalyzerWorker,
  isAblateKind,
  isAblateMetric,
  runAblate,
  validateConfigOverridesRecord,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { DaemonRpcHost } from "../types.js";

export type AblateHandlerHost = Pick<DaemonRpcHost, "registerRpcHandler">;

export interface GatedRunnerOptions {
  readonly ack?: string | undefined;
  readonly autonomous?: boolean | undefined;
}

/**
 * Runs `run` on the slot's worker behind the red-text gate and stamps the gate
 * decision onto the result. Supplied by `analysis.ts`, which owns the slot
 * record and the gate helpers.
 */
export type AblateGatedRunner = (
  rawTarget: string | undefined,
  gateOpts: GatedRunnerOptions,
  run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
) => Promise<Record<string, unknown>>;

function nonBlank(val: string | null | undefined): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val : undefined;
}

export function registerAblateHandler(host: AblateHandlerHost, runGated: AblateGatedRunner): void {
  host.registerRpcHandler("ablate", async (params) => {
    const rawKind = (nonBlank(params.kind) ?? "node").trim().toLowerCase();
    if (rawKind !== "all" && !isAblateKind(rawKind)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `ablate --kind must be one of all, ${ABLATE_KINDS.join(", ")}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, details: { kind: rawKind } },
      );
    }
    const rawMetric = (nonBlank(params.metric) ?? "dps").trim().toLowerCase();
    if (!isAblateMetric(rawMetric)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "ablate --metric must be dps or ehp.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          details: { metric: rawMetric },
        },
      );
    }
    const configOverrides = validateConfigOverridesRecord(params.config_overrides, "--config", {
      allowCustomMods: false,
    });
    const kind: AblateKind | "all" = rawKind === "all" ? "all" : rawKind;
    return runGated(
      nonBlank(params.target),
      {
        ack: nonBlank(params.red_text_ack),
        autonomous: params.autonomous === true,
      },
      async (worker) =>
        Object.fromEntries(
          Object.entries(
            await runAblate(worker, {
              kind,
              metric: rawMetric,
              top: params.top ?? undefined,
              pairs: params.pairs ?? undefined,
              maxSingles: params.max_singles ?? undefined,
              pairPool: params.pair_pool ?? undefined,
              dryRun: params.dry_run ?? undefined,
              ...(configOverrides !== undefined ? { configOverrides } : {}),
            }),
          ),
        ),
    );
  });
}
