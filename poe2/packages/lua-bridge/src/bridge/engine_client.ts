// SPDX-License-Identifier: GPL-3.0-only
import type { BridgeTransport } from "@pob4agents/core";
import type { EngineCaps } from "./caps.js";
import type { EngineCall, EngineMethod, EngineMethodParams } from "./methods.js";

export type EngineBackendKind = "lua" | "ts";

/**
 * Common runtime contract implemented by both the LuaJIT `BridgeClient` and the
 * experimental in-process TypeScript `TsEngineClient`.
 */
export interface EngineClient extends BridgeTransport {
  readonly slotName: string;
  lastGoodCode: string | null;
  hasLoadedBuild: boolean;
  buildInfo: Record<string, unknown> | null;

  isAlive(): boolean;
  getWorkerPid(): number | null;
  getGeneration(): number;
  getRequestCount(): number;
  getCaps(): EngineCaps;
  getHelloInfo(): Readonly<Record<string, unknown>>;
  getPobVersion(): string | undefined;
  getBridgeVersion(): string | undefined;
  getTranslateEnabled(): boolean | undefined;
  getStderrTail(): readonly string[];
  recordLoadedBuild(shareCode: string, buildInfo?: Readonly<Record<string, unknown>>): void;
  abort(): void;
  restoreLastGoodBuild(timeoutMs?: number): Promise<boolean>;
  call<M extends EngineMethod>(
    method: M,
    params: EngineMethodParams[M],
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>>;
  callRaw(
    method: string,
    params?: Readonly<Record<string, unknown>>,
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>>;
  callBatch(
    calls: readonly EngineCall[],
    timeoutMs?: number | undefined,
  ): Promise<Array<Record<string, unknown>>>;
  setLocale(lang: string): Promise<Record<string, unknown>>;
  getEngineDiagnostics(): Promise<Record<string, unknown>>;
}
