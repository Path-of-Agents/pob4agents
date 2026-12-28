// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import { runExtremePipeline } from "@pob4agents/analyzer";
import type { Poe2DbPageLang } from "@pob4agents/build-import";
import {
  AppError,
  EXIT_CODES,
  isUnknownArray,
  parseChangelogLang,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import {
  type ExtremeExportFormat,
  ExtremeExportFormatSchema,
  ExtremeProfileSchema,
  type ExtremeTierName,
  ExtremeTierNameSchema,
  ExtremeUserOverridesSchema,
  type Trade2Realm,
  Trade2RealmSchema,
} from "@pob4agents/schema";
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

function parseOptionalExportFormats(raw: unknown): readonly ExtremeExportFormat[] | undefined {
  if (!isUnknownArray(raw)) {
    return undefined;
  }
  const out: ExtremeExportFormat[] = [];
  for (const entry of raw) {
    const checked = ExtremeExportFormatSchema.safeParse(entry);
    if (checked.success && !out.includes(checked.data)) {
      out.push(checked.data);
    }
  }
  return out.length > 0 ? out : undefined;
}

function parseOptionalTier(raw: unknown): ExtremeTierName | undefined {
  const parsed = ExtremeTierNameSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function parseOptionalRealm(raw: unknown): Trade2Realm | undefined {
  const parsed = Trade2RealmSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function parseOptionalLang(raw: unknown): Poe2DbPageLang | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  return parseChangelogLang(raw) ?? undefined;
}

export function registerExtremeRpcHandler(host: DaemonRpcHost): void {
  host.registerRpcHandler("extreme", async (params) => {
    const directSource = readNonBlankString(params, "source");
    const directSourceLabel = readNonBlankString(params, "source_label");
    const apply = readOptionalBoolean(params, "apply") === true;
    const applyTier = parseOptionalTier(params.apply_tier);
    const exportFormats = parseOptionalExportFormats(params.export_formats);
    const offline = readOptionalBoolean(params, "offline") ?? (host.offline ? true : undefined);
    const realm = parseOptionalRealm(params.realm);
    const lang = parseOptionalLang(params.lang);

    if (offline === true && exportFormats !== undefined && exportFormats.includes("poe2db")) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot use '--export-format poe2db' while offline mode is active; poe2db sharing requires an outbound network request.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const explicitTarget = readNonBlankString(params, "target");
    const ephemeralRequested = readOptionalBoolean(params, "ephemeral_slot") === true;
    if (explicitTarget !== undefined && ephemeralRequested) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot combine an explicit 'target' slot with 'ephemeral_slot=true'; omit 'target' for ephemeral execution or omit 'ephemeral_slot' to target an explicit slot.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (
      directSource !== undefined &&
      apply &&
      (explicitTarget === undefined || ephemeralRequested)
    ) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Combining a direct build 'source' with 'apply=true' requires an explicit 'target' slot so the default 'main' slot is never overwritten unexpectedly.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const useEphemeralSlot = directSource !== undefined && !apply && explicitTarget === undefined;
    const target = useEphemeralSlot
      ? normalizeSlotName(`extreme-tmp-${crypto.randomBytes(4).toString("hex")}`)
      : normalizeSlotName(explicitTarget);

    const rawProfile = readNonBlankString(params, "profile");
    const parsedProfile =
      rawProfile !== undefined ? ExtremeProfileSchema.safeParse(rawProfile) : null;
    const profile = parsedProfile?.success ? parsedProfile.data : undefined;

    const parsedOverrides =
      params.user_overrides !== undefined && params.user_overrides !== null
        ? ExtremeUserOverridesSchema.safeParse(params.user_overrides)
        : null;
    const userOverrides = parsedOverrides?.success ? parsedOverrides.data : undefined;

    try {
      if (directSource !== undefined) {
        await host.loadIntoSlot({
          target,
          source: directSource,
          ...(directSourceLabel !== undefined ? { sourceLabel: directSourceLabel } : {}),
          ...(offline === true ? { offline: true } : {}),
        });
      }

      const rec = host.requireLoadedSlot(target);
      const pool = requireBridgePool(host);

      return await pool.runOnSlot(target, async (client) => {
        await host.ensureSlotRehydrated(target, client);
        const worker = wrapBridgeClientAsAnalyzerWorker(
          client,
          rec,
          host.engineDir,
          () => host.persistSlotsRecovery(),
          pool.getElasticReadonlyPool(),
        );
        const execute = () =>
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
            exportFormats,
            full: readOptionalBoolean(params, "full") === true,
            apply,
            applyTier,
            realm,
            lang,
            env: host.getEnv(),
            offline,
            redTextAck: readNonBlankString(params, "red_text_ack"),
            autonomous: readOptionalBoolean(params, "autonomous") === true,
            slotState: rec,
            engineDir: host.engineDir,
            assetsDir: host.assetsDir,
          });
        const output = apply ? await execute() : await runKeepingRev(rec, execute);
        return Object.fromEntries(Object.entries(output));
      });
    } finally {
      if (useEphemeralSlot) {
        await host.dropSlot?.(target).catch(() => null);
      }
    }
  });
}
