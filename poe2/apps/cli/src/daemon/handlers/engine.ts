// SPDX-License-Identifier: GPL-3.0-only
import {
  clearSlotRedTextGate,
  enforceSlotRedTextGate,
  ensureSlotRedTextGate,
  evaluateRedTextGate,
  markSlotRedTextProbeDegraded,
  recordSlotRedTextAck,
  validateConfigVarFromEngine,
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
import { clearGameDataStoreCache } from "@pob4agents/game-store";
import {
  type BridgePool,
  isElasticBatchMethod,
  normalizeSlotName,
  validateRpcMethod,
} from "@pob4agents/lua-bridge";
import {
  MAX_BRIDGE_RPC_TIMEOUT_MS,
  MIN_BRIDGE_RPC_TIMEOUT_MS,
  type RedTextGateSummary,
} from "@pob4agents/schema";
import { checkAndApplyUpdates } from "@pob4agents/updater";
import { getActiveLang, setActiveLang } from "../../locale/locale_cfg.js";
import type { DaemonRpcHost } from "../types.js";
import { createSlotElasticSnapshotProvider } from "./worker_bridge.js";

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
  "eval_unallocated_notables",
  "eval_compare_slots",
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
      engineDir: host.getUpdateEngineDir(),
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
  const autonomous = readOptionalBoolean(params, "autonomous") === true;
  const pool = requireBridgePool(host);
  const rpcParams = isRecord(params.params) ? params.params : {};
  if (method === "set_config" || method === "reset_config") {
    const rawVar = typeof rpcParams.var === "string" ? rpcParams.var : "";
    validateConfigVarFromEngine(rawVar, {
      engineDir: host.engineDir,
      dataDir: host.dataDir,
      env: host.getEnv(),
    });
  }
  const result = await pool.runOnSlot(target, async (client) => {
    if (!exempt) {
      await host.ensureSlotRehydrated(target, client);
      if (rec !== undefined && (method === "trade_generate_query" || ack !== undefined)) {
        const gate = await ensureSlotRedTextGate(rec, client).catch(() => {
          markSlotRedTextProbeDegraded(rec);
          return null;
        });
        if (gate !== null) {
          if (method === "trade_generate_query") {
            enforceSlotRedTextGate(rec, gate, { ack, autonomous });
          } else {
            recordSlotRedTextAck(rec, gate, ack);
          }
        }
      }
    }
    const elasticPool = pool.getElasticReadonlyPool();
    const rpcResult =
      !exempt && rec !== undefined && elasticPool !== null && isElasticBatchMethod(method)
        ? await elasticPool.executeBatchCall(
            client,
            createSlotElasticSnapshotProvider(client, rec),
            method,
            rpcParams,
            timeoutMs,
          )
        : await client.callRaw(method, rpcParams, timeoutMs);
    if (!isReadOnlyBridgeRpcMethod(method)) {
      const slotRec = rec ?? host.getSlotRecord(target);
      slotRec.lastLoadSnapshot = undefined;
      slotRec.rev += 1;
      client.lastGoodCode = null;
      elasticPool?.invalidateSlot(target);
      if (BRIDGE_RPC_BUILD_REPLACE_METHODS.has(method)) {
        slotRec.committedCode = null;
        slotRec.buildInfo = null;
        slotRec.pendingRehydrate = false;
        clearSlotRedTextGate(slotRec);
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
  const autonomous = readOptionalBoolean(params, "autonomous") === true;
  if (!host.hasLoadedSlot(target)) {
    return {
      ok: true,
      game: GAME_ID,
      target,
      loaded: false,
      state: "CLEAR",
      allowed: true,
      gate: {
        required: false,
        coreCount: 0,
        gateKey: null,
        state: "CLEAR",
        acknowledged: false,
        autonomous: false,
      },
      coreSuspects: [],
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
        return ensureSlotRedTextGate(rec, client);
      });
    } catch {
      if (rec.redTextGate !== undefined && rec.redTextGate.rev === rec.rev) {
        gate = rec.redTextGate.summary;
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
  }
  const decision = evaluateRedTextGate(rec, gate, { ack, autonomous });
  return {
    ok: true,
    game: GAME_ID,
    target,
    loaded: true,
    state: decision.state,
    allowed: decision.allowed,
    gate: decision.summary,
    coreSuspects: decision.coreSuspects,
    ackedGateKey: rec.ackedGateKey ?? null,
    warning: decision.warning,
  };
}

/** Engine lifecycle, language and raw bridge calls. */
export function registerEngineRpcHandlers(host: DaemonRpcHost): void {
  host.registerRpcHandler("update", (params) => handleUpdate(host, params));
  host.registerRpcHandler("lang", (params) => handleLang(host, params));
  host.registerRpcHandler("bridge_rpc", (params) => handleBridgeRpc(host, params));
  host.registerRpcHandler("slot_red_text_gate", (params) => handleSlotRedTextGate(host, params));
}
