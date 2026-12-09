// SPDX-License-Identifier: GPL-3.0-only
import { BridgeClient, type BridgeClientOptions } from "./bridge/client.js";
import type { EngineBackendKind, EngineClient } from "./bridge/engine_client.js";
import { TsEngineClient } from "./ts_engine/client.js";
import {
  resolveEngineBackend,
  resolveTsEngineConfig,
  type TsEngineConfig,
} from "./ts_engine/config.js";
import type { TsEngineRuntime } from "./ts_engine/protocol.js";

export interface CreateEngineClientOptions extends BridgeClientOptions {
  readonly backend?: EngineBackendKind | undefined;
  readonly tsConfig?: TsEngineConfig | undefined;
  readonly sharedTsRuntime?: TsEngineRuntime | undefined;
}

/**
 * Create either the default LuaJIT `BridgeClient` or the experimental in-process
 * `TsEngineClient` based on `POB2_ENGINE` (or explicit `backend` override).
 * Never falls back silently from `ts` to `lua`.
 */
export function createEngineClient(options: CreateEngineClientOptions): EngineClient {
  const backend = options.backend ?? resolveEngineBackend(options.env);
  if (backend === "ts") {
    const config = options.tsConfig ?? resolveTsEngineConfig({ env: options.env });
    return new TsEngineClient({
      slotName: options.slotName,
      config,
      sharedRuntime: options.sharedTsRuntime,
      env: options.env,
      lang: options.lang,
    });
  }
  return new BridgeClient(options);
}
