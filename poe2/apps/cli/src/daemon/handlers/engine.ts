// SPDX-License-Identifier: GPL-3.0-only
import {
  clearSlotRedTextGate,
  ensureSlotRedTextGate,
  markSlotRedTextProbeDegraded,
  recordSlotRedTextAck,
  resolveSlotRedTextGateWarning,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  POB2_ENV_KEYS,
  readOptionalBoolean,
  readOptionalString,
} from "@pob4agents/core";
import { clearGameDataStoreCache } from "@pob4agents/importers";
import { type BridgePool, normalizeSlotName, validateRpcMethod } from "@pob4agents/lua-bridge";
import {
  MAX_BRIDGE_RPC_TIMEOUT_MS,
  MIN_BRIDGE_RPC_TIMEOUT_MS,
  type RedTextGateSummary,
} from "@pob4agents/schema";
import { checkAndApplyUpdates } from "@pob4agents/updater";
import { getActiveLang, setActiveLang } from "../../locale/locale_cfg.js";
import type { DaemonRpcHost } from "../types.js";

// Methods that create or replace a build, or only read the engine, so they
// need no loaded build in the slot first.
const BRIDGE_RPC_SLOT_EXEMPT_METHODS: ReadonlySet<string> = new Set([
  "version",
  "import_code",
  "load_xml",
  "new_build",
  "set_locale",
  "set_translate",
]);

// Strictly read-only bridge methods; any other (or unknown) method is treated as
// potentially mutating LuaJIT state and invalidates the slot's idempotent load cache.
const BRIDGE_RPC_READ_ONLY_METHODS: ReadonlySet<string> = new Set([
  "ping",
  "version",
  "get_engine_diagnostics",
  "export_code",
  "save_xml",
  "get_build_info",
  "get_build_header",
  "get_notes",
  "get_stats",
  "get_sidebar",
  "direct_calc",
  "list_skills",
  "list_config",
  "list_items",
  "list_specs",
  "item_raw",
  "item_tooltip",
  "get_weapon_set_state",
  "get_tree_state",
  "get_tree_topology",
  "tree_data",
  "eval_isolated_node",
  "node_power",
  "eval_node_paths",
  "rank_supports",
  "rank_uniques_slot",
  "trade_generate_query",
  "trade_eval_items",
  "compute_grad_build",
  "deep_audit_probe",
  "eval_honest_dehydration",
  "get_spirit_breakdown",
  "red_text_probe",
]);

const BRIDGE_RPC_BUILD_REPLACE_METHODS: ReadonlySet<string> = new Set([
  "import_code",
  "load_xml",
  "new_build",
]);

function isReadOnlyBridgeRpcMethod(method: string): boolean {
  return BRIDGE_RPC_READ_ONLY_METHODS.has(method) || method.startsWith("inspect_");
}

/**
 * Run `fn` with every engine stopped and every slot held, so nothing spawns
 * an engine on half-swapped files or reads stale game data. Each engine
 * restarts on its next call and re-imports its last build.
 */
function withEnginesStopped<T>(pool: BridgePool, fn: () => Promise<T>): Promise<T> {
  return pool.runExclusive(async () => {
    for (const slot of pool.listSlots()) {
      await pool.getSlot(slot).close();
    }
    try {
      return await fn();
    } finally {
      // Parsed engine data (gems, skills, quest rewards) may have changed on disk.
      clearGameDataStoreCache();
    }
  });
}

async function handleUpdate(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const checkOnly = readOptionalBoolean(params, "check_only") ?? false;
  const engineRef = readOptionalString(params, "engine_ref");
  const run = () =>
    checkAndApplyUpdates({
      engineDir: host.engineDir,
      runtimeDir: host.runtimeDir,
      offline: readOptionalBoolean(params, "offline") ?? host.offline,
      checkOnly,
      force: readOptionalBoolean(params, "force") ?? false,
      proxy: readOptionalString(params, "proxy"),
      mirror: readOptionalString(params, "mirror"),
      source: readOptionalString(params, "source"),
      engineRef,
      useReleaseBundles: engineRef === undefined,
      fetcher: host.fetcher,
      publicKeys: host.publicKeys,
      env: host.getEnv(),
      platform: host.getPlatform(),
    });
  const pool = host.getBridgePool();
  if (checkOnly) {
    return { ...(await run()), ok: true, game: GAME_ID };
  }
  const snap =
    pool === null
      ? await run().finally(clearGameDataStoreCache)
      : await withEnginesStopped(pool, run);
  return { ...snap, ok: true, game: GAME_ID };
}

async function handleLang(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const env = host.getEnv();
  const rawLang = readOptionalString(params, "lang");
  if (rawLang === undefined || rawLang.trim().length === 0) {
    const active = getActiveLang(host.runtimeDir, env);
    return { ok: true, game: GAME_ID, lang: active.lang, source: active.source };
  }
  const saved = setActiveLang(rawLang, host.runtimeDir, env);
  const slotsUpdated: Record<string, unknown> = {};
  const pool = host.getBridgePool();
  if (pool !== null) {
    for (const slot of pool.listSlots()) {
      host.getSlotRecord(slot).lastLoadSnapshot = undefined;
      slotsUpdated[slot] = await pool.runOnSlot(slot, (c) => c.setLocale(saved.lang));
    }
  }
  return {
    ok: true,
    game: GAME_ID,
    lang: saved.lang,
    source: "config",
    configPath: saved.configPath,
    slotsUpdated,
  };
}

/** The daemon's engine pool, or the error that tells the user to run `pob2 bootstrap`. */
export function requireBridgePool(host: DaemonRpcHost): BridgePool {
  const pool = host.getBridgePool();
  if (pool === null) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `No valid PoB2 LuaJIT engine found at '${host.engineDir}'. Run 'pob2 bootstrap' first.`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  return pool;
}

function parseOptionalBridgeTimeoutMs(
  params: Readonly<Record<string, unknown>>,
): number | undefined {
  if (!Object.hasOwn(params, "timeoutMs")) {
    return undefined;
  }
  const raw = params.timeoutMs;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < MIN_BRIDGE_RPC_TIMEOUT_MS ||
    raw > MAX_BRIDGE_RPC_TIMEOUT_MS
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `bridge_rpc 'timeoutMs' must be an integer between ${MIN_BRIDGE_RPC_TIMEOUT_MS} and ${MAX_BRIDGE_RPC_TIMEOUT_MS}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return raw;
}

/** One raw bridge method on a slot's engine (the `bridge_rpc` action). */
export async function handleBridgeRpc(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(
    readOptionalString(params, "target") ?? host.getEnv()[POB2_ENV_KEYS.SLOT],
  );
  const method = readOptionalString(params, "method");
  if (method === undefined || method.trim().length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "bridge_rpc requires 'method'.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  validateRpcMethod(method);
  const timeoutMs = parseOptionalBridgeTimeoutMs(params);
  const exempt = BRIDGE_RPC_SLOT_EXEMPT_METHODS.has(method);
  const rec = exempt ? undefined : host.requireLoadedSlot(target);
  const ack = readOptionalString(params, "red_text_ack");
  const pool = requireBridgePool(host);
  const rpcParams = isRecord(params.params) ? params.params : {};
  const result = await pool.runOnSlot(target, async (client) => {
    if (!exempt) {
      await host.ensureSlotRehydrated(target, client);
      if (rec !== undefined && (method === "trade_generate_query" || ack !== undefined)) {
        const gate = await ensureSlotRedTextGate(rec, client).catch(() => {
          markSlotRedTextProbeDegraded(rec);
          return null;
        });
        if (gate !== null) {
          recordSlotRedTextAck(rec, gate, ack);
        }
      }
    }
    const rpcResult = await client.callRaw(method, rpcParams, timeoutMs);
    if (!isReadOnlyBridgeRpcMethod(method)) {
      const slotRec = rec ?? host.getSlotRecord(target);
      slotRec.lastLoadSnapshot = undefined;
      slotRec.rev += 1;
      if (BRIDGE_RPC_BUILD_REPLACE_METHODS.has(method)) {
        slotRec.committedCode = null;
        slotRec.buildInfo = null;
        slotRec.pendingRehydrate = false;
        clearSlotRedTextGate(slotRec);
        client.lastGoodCode = null;
        if (method === "new_build") {
          client.hasLoadedBuild = false;
        }
        host.persistSlotsRecovery();
      }
    }
    return rpcResult;
  });
  return { ok: true, game: GAME_ID, target, method, result };
}

async function handleSlotRedTextGate(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(
    readOptionalString(params, "target") ?? host.getEnv()[POB2_ENV_KEYS.SLOT],
  );
  const ack = readOptionalString(params, "red_text_ack");
  if (!host.hasLoadedSlot(target)) {
    return {
      ok: true,
      game: GAME_ID,
      target,
      loaded: false,
      gate: { required: false, coreCount: 0, gateKey: null },
      ackedGateKey: null,
      warning: null,
    };
  }
  const rec = host.requireLoadedSlot(target);
  const pool = host.getBridgePool();
  let gate: RedTextGateSummary;
  if (pool !== null) {
    try {
      gate = await pool.runOnSlot(target, async (client) => {
        await host.ensureSlotRehydrated(target, client);
        const summary = await ensureSlotRedTextGate(rec, client);
        recordSlotRedTextAck(rec, summary, ack);
        return summary;
      });
    } catch {
      if (rec.redTextGate !== undefined && rec.redTextGate.rev === rec.rev) {
        gate = rec.redTextGate.summary;
        recordSlotRedTextAck(rec, gate, ack);
      } else {
        markSlotRedTextProbeDegraded(rec);
        gate = { required: false, coreCount: 0, gateKey: null };
      }
    }
  } else {
    gate =
      rec.redTextGate?.rev === rec.rev
        ? rec.redTextGate.summary
        : { required: false, coreCount: 0, gateKey: null };
    recordSlotRedTextAck(rec, gate, ack);
  }
  const warning = resolveSlotRedTextGateWarning(rec, gate);
  return {
    ok: true,
    game: GAME_ID,
    target,
    loaded: true,
    gate,
    ackedGateKey: rec.ackedGateKey ?? null,
    warning,
  };
}

/** Engine lifecycle, language, raw bridge calls and CPU-pool probes. */
export function registerEngineRpcHandlers(host: DaemonRpcHost): void {
  host.registerRpcHandler("update", (params) => handleUpdate(host, params));
  host.registerRpcHandler("lang", (params) => handleLang(host, params));
  host.registerRpcHandler("bridge_rpc", (params) => handleBridgeRpc(host, params));
  host.registerRpcHandler("slot_red_text_gate", (params) => handleSlotRedTextGate(host, params));
  host.registerRpcHandler("cpu_ping", async (params) => {
    const pool = await host.getCpuPool();
    const res = await pool.ping(readOptionalString(params, "payload") ?? "ping");
    return { ok: true, game: GAME_ID, ...res };
  });
  host.registerRpcHandler("craft_mdp", async (params) => {
    const pool = await host.getCpuPool();
    const res = await pool.runCraft(readOptionalString(params, "caseId") ?? "wand_3t");
    return { ok: true, game: GAME_ID, ...res };
  });
  host.registerRpcHandler("relic_2d", async () => {
    const pool = await host.getCpuPool();
    const res = await pool.runRelic();
    return { ok: true, game: GAME_ID, ...res };
  });
}
