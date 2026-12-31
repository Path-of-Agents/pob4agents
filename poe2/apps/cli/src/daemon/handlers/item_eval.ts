// SPDX-License-Identifier: GPL-3.0-only
/**
 * `item_ablate`, `uniques` and `item_db`: engine-backed item evaluation actions.
 *
 * Split out of `analysis.ts` to keep both files inside the code budget. The
 * caller supplies the slot runner, so nothing here reaches into the host.
 */
import { type AnalyzerWorker, ablateItemAffixes, rankUniquesForBuild } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { ModPoolEngine } from "@pob4agents/craft";
import type { DaemonRpcParsedParams } from "@pob4agents/schema";
import { loadCraftEngine } from "../../assets/data_loader.js";
import type { DaemonRpcHost } from "../types.js";

export type ItemEvalHost = Pick<DaemonRpcHost, "registerRpcHandler">;

export interface ItemEvalHandlerOptions {
  readonly assetsDir?: string | undefined;
  readonly getEnv?: (() => Readonly<NodeJS.ProcessEnv>) | undefined;
  readonly craftEngine?: ModPoolEngine | undefined;
}

export type ItemEvalSlotRunner = (
  rawTarget: string | undefined,
  run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
) => Promise<Record<string, unknown>>;

function nonBlank(val: string | null | undefined): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val : undefined;
}

export function registerItemEvalHandlers(
  host: ItemEvalHost,
  runOnSlot: ItemEvalSlotRunner,
  options: ItemEvalHandlerOptions = {},
): void {
  let cachedCraftEngine: ModPoolEngine | null | undefined;
  const resolveCraftEngine = (): ModPoolEngine | undefined => {
    if (options.craftEngine !== undefined) {
      return options.craftEngine;
    }
    if (cachedCraftEngine !== undefined) {
      return cachedCraftEngine ?? undefined;
    }
    try {
      cachedCraftEngine = loadCraftEngine({
        assetsDir: options.assetsDir,
        env: options.getEnv?.(),
      });
    } catch {
      cachedCraftEngine = null;
    }
    return cachedCraftEngine ?? undefined;
  };

  host.registerRpcHandler("item_ablate", async (params) => {
    const slot = nonBlank(params.slot);
    if (slot === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "item_ablate requires a non-empty 'slot' parameter.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const craftEngine = resolveCraftEngine();
    return runOnSlot(nonBlank(params.target), async (worker) =>
      Object.fromEntries(
        Object.entries(
          await ablateItemAffixes(worker, {
            slot,
            rawItemText: nonBlank(params.raw_item_text),
            includeImplicits: params.include_implicits ?? undefined,
            ...(craftEngine !== undefined ? { craftEngine } : {}),
          }),
        ),
      ),
    );
  });

  const uniquesHandler = async (
    params: Readonly<DaemonRpcParsedParams<"uniques">>,
  ): Promise<Record<string, unknown>> => {
    const slot = nonBlank(params.slot);
    if (slot === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "uniques / item_db requires a non-empty 'slot' parameter.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return runOnSlot(nonBlank(params.target), async (worker) =>
      Object.fromEntries(
        Object.entries(
          await rankUniquesForBuild(worker, {
            slot,
            stat: nonBlank(params.stat),
            search: nonBlank(params.search),
            top: params.top ?? undefined,
            evalSanctified: params.eval_sanctified ?? undefined,
            includeRaw: params.include_raw ?? undefined,
            maxScan: params.max_scan ?? undefined,
          }),
        ),
      ),
    );
  };
  host.registerRpcHandler("uniques", uniquesHandler);
  host.registerRpcHandler("item_db", uniquesHandler);
}
