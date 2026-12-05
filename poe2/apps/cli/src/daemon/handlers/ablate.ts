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
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";

export interface AblateHandlerHost {
  registerRpcHandler(
    action: string,
    handler: (params: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>,
  ): void;
}

/**
 * Runs `run` on the slot's worker behind the red-text gate and stamps the gate
 * warning onto the result. Supplied by `analysis.ts`, which owns the slot
 * record and the gate helpers.
 */
export type AblateGatedRunner = (
  rawTarget: string | undefined,
  ack: string | undefined,
  run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
) => Promise<Record<string, unknown>>;

export function registerAblateHandler(host: AblateHandlerHost, runGated: AblateGatedRunner): void {
  host.registerRpcHandler("ablate", async (params) => {
    const rawKind = (readNonBlankString(params, "kind") ?? "node").trim().toLowerCase();
    if (rawKind !== "all" && !isAblateKind(rawKind)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `ablate --kind must be one of all, ${ABLATE_KINDS.join(", ")}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, details: { kind: rawKind } },
      );
    }
    const rawMetric = (readNonBlankString(params, "metric") ?? "dps").trim().toLowerCase();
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
    const kind: AblateKind | "all" = rawKind === "all" ? "all" : rawKind;
    return runGated(
      readNonBlankString(params, "target"),
      readNonBlankString(params, "red_text_ack"),
      async (worker) =>
        Object.fromEntries(
          Object.entries(
            await runAblate(worker, {
              kind,
              metric: rawMetric,
              top: readOptionalNumber(params, "top"),
              pairs: readOptionalNumber(params, "pairs"),
              maxSingles: readOptionalNumber(params, "max_singles"),
              pairPool: readOptionalNumber(params, "pair_pool"),
              dryRun: readOptionalBoolean(params, "dry_run"),
            }),
          ),
        ),
    );
  });
}
