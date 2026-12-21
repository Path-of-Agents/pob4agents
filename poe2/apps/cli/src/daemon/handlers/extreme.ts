// SPDX-License-Identifier: GPL-3.0-only
import { runExtremePipeline } from "@pob4agents/analyzer";
import {
  isUnknownArray,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import { ExtremeProfileSchema, ExtremeUserOverridesSchema } from "@pob4agents/schema";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { runKeepingRev, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

function parseOptionalStringArray(raw: unknown): readonly string[] | undefined {
  if (!isUnknownArray(raw)) {
    return undefined;
  }
  const items = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return items.length > 0 ? items : undefined;
}

export function registerExtremeRpcHandler(host: DaemonRpcHost): void {
  host.registerRpcHandler("extreme", async (params) => {
    const target = normalizeSlotName(readNonBlankString(params, "target"));
    const rec = host.requireLoadedSlot(target);
    const pool = requireBridgePool(host);

    const rawProfile = readNonBlankString(params, "profile");
    const parsedProfile =
      rawProfile !== undefined ? ExtremeProfileSchema.safeParse(rawProfile) : null;
    const profile = parsedProfile?.success ? parsedProfile.data : undefined;

    const parsedOverrides =
      params.user_overrides !== undefined && params.user_overrides !== null
        ? ExtremeUserOverridesSchema.safeParse(params.user_overrides)
        : null;
    const userOverrides = parsedOverrides?.success ? parsedOverrides.data : undefined;

    return pool.runOnSlot(target, async (client) => {
      await host.ensureSlotRehydrated(target, client);
      const worker = wrapBridgeClientAsAnalyzerWorker(client, rec, host.engineDir, () =>
        host.persistSlotsRecovery(),
      );
      const output = await runKeepingRev(rec, () =>
        runExtremePipeline(worker, {
          targetSlot: target,
          profile,
          budgetDiv: readOptionalNumber(params, "budget_div"),
          overcap: readOptionalNumber(params, "overcap"),
          chaosFloor: readOptionalNumber(params, "chaos_floor"),
          maxRounds: readOptionalNumber(params, "max_rounds"),
          maxSeconds: readOptionalNumber(params, "max_seconds"),
          injectAllocates: parseOptionalStringArray(params.inject_allocates),
          userOverrides,
          allowInGameUnverified: readOptionalBoolean(params, "allow_in_game_unverified"),
          outDir: readNonBlankString(params, "out_dir"),
          offline: readOptionalBoolean(params, "offline") ?? (host.offline ? true : undefined),
          redTextAck: readNonBlankString(params, "red_text_ack"),
          autonomous: readOptionalBoolean(params, "autonomous") === true,
          slotState: rec,
          engineDir: host.engineDir,
          assetsDir: host.assetsDir,
        }),
      );
      return Object.fromEntries(Object.entries(output));
    });
  });
}
