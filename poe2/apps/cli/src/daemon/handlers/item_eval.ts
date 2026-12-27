// SPDX-License-Identifier: GPL-3.0-only
/**
 * `item_ablate`, `uniques` and `item_db`: engine-backed item evaluation actions.
 *
 * Split out of `analysis.ts` to keep both files inside the code budget. The
 * caller supplies the slot runner, so nothing here reaches into the host.
 */
import { type AnalyzerWorker, ablateItemAffixes, rankUniquesForBuild } from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import type { ModPoolEngine } from "@pob4agents/craft";
import { loadCraftEngine } from "../../assets/data_loader.js";

export interface ItemEvalHost {
  registerRpcHandler(
    action: string,
    handler: (params: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>,
  ): void;
}

export interface ItemEvalHandlerOptions {
  readonly assetsDir?: string | undefined;
  readonly getEnv?: (() => Readonly<NodeJS.ProcessEnv>) | undefined;
  readonly craftEngine?: ModPoolEngine | undefined;
}

export type ItemEvalSlotRunner = (
  rawTarget: string | undefined,
  run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
) => Promise<Record<string, unknown>>;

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
    const slot = readNonBlankString(params, "slot");
    if (slot === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "item_ablate requires a non-empty 'slot' parameter.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const craftEngine = resolveCraftEngine();
    return runOnSlot(readNonBlankString(params, "target"), async (worker) =>
      Object.fromEntries(
        Object.entries(
          await ablateItemAffixes(worker, {
            slot,
            rawItemText: readNonBlankString(params, "raw_item_text"),
            includeImplicits: readOptionalBoolean(params, "include_implicits"),
            ...(craftEngine !== undefined ? { craftEngine } : {}),
          }),
        ),
      ),
    );
  });

  const uniquesHandler = async (
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    const slot = readNonBlankString(params, "slot");
    if (slot === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "uniques / item_db requires a non-empty 'slot' parameter.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return runOnSlot(readNonBlankString(params, "target"), async (worker) =>
      Object.fromEntries(
        Object.entries(
          await rankUniquesForBuild(worker, {
            slot,
            stat: readNonBlankString(params, "stat"),
            search: readNonBlankString(params, "search"),
            top: readOptionalNumber(params, "top"),
            evalSanctified: readOptionalBoolean(params, "eval_sanctified"),
            includeRaw: readOptionalBoolean(params, "include_raw"),
            maxScan: readOptionalNumber(params, "max_scan"),
          }),
        ),
      ),
    );
  };
  host.registerRpcHandler("uniques", uniquesHandler);
  host.registerRpcHandler("item_db", uniquesHandler);
}
