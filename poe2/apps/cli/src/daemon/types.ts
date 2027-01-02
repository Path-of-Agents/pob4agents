// SPDX-License-Identifier: GPL-3.0-only
import type http from "node:http";
import type { BridgeClient, BridgeClientFactory, BridgePool } from "@pob4agents/lua-bridge";
import type { WorkerRssReader } from "@pob4agents/platform";
import type {
  DaemonRpcAction,
  DaemonRpcParsedParams,
  DaemonStateFile,
  RedTextGateCoreItem,
  RedTextGateSummary,
} from "@pob4agents/schema";
import type { HttpFetcher } from "@pob4agents/updater";

export interface DaemonConfig {
  readonly runtimeDir: string;
  readonly engineDir?: string | undefined;
  readonly luaDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly idleTimeoutSec: number;
  readonly workerCount: number;
  readonly disableGlobalIdle?: boolean | undefined;
  readonly offline?: boolean | undefined;
  readonly skipUpdateCheck?: boolean | undefined;
}

export interface DaemonStatus {
  readonly running: boolean;
  readonly mode: "stub";
  readonly runtimeDir?: string | undefined;
}

export interface SlotSnapshotEntry {
  readonly code: string;
  readonly sourceLabel: string | null;
  readonly buildInfo: Record<string, unknown> | null;
}

/** In-memory only (never persisted): captures the last full load result for idempotent reuse. */
export interface SlotLoadSnapshot {
  readonly inputCode: string;
  readonly committedCode: string;
  readonly locale: string | undefined;
  readonly rev: number;
  readonly notes: Record<string, unknown>;
  readonly fixupWarnings: readonly string[];
  readonly loadExtras: Record<string, unknown>;
}

export interface DaemonSlotRecord {
  readonly slotName: string;
  committedCode: string | null;
  sourceLabel: string | null;
  buildInfo: Record<string, unknown> | null;
  rev: number;
  readonly undoStack: SlotSnapshotEntry[];
  readonly redoStack: SlotSnapshotEntry[];
  pendingRehydrate?: boolean | undefined;
  redTextGate?:
    | {
        readonly rev: number;
        readonly summary: RedTextGateSummary;
        readonly coreSuspects?: readonly RedTextGateCoreItem[] | undefined;
      }
    | undefined;
  /** In-memory only (never persisted to slots_recovery.json): rev where red_text_probe failed with no verified gate. */
  redTextProbeDegradedRev?: number | undefined;
  ackedGateKey?: string | undefined;
  /** In-memory only (never persisted): `(buildHash:gateKey)` of the last full soft RED-TEXT-GATE banner shown on this slot. */
  lastSoftBannerKey?: string | undefined;
  /** In-memory only (never persisted to slots_recovery.json): snapshot of the last live load for idempotent fast-path. */
  lastLoadSnapshot?: SlotLoadSnapshot | undefined;
  /** In-memory only (never persisted to slots_recovery.json): marks short-lived scratch slots (e.g. extreme-tmp-*). */
  ephemeral?: boolean | undefined;
}

export interface DaemonManagerOptions {
  readonly runtimeDir: string;
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly luaDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly token: string;
  readonly idleTimeoutSec?: number | undefined;
  readonly disableGlobalIdle?: boolean | undefined;
  readonly offline?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly bridgeClientFactory?: BridgeClientFactory | undefined;
  readonly warmMainWorker?: boolean | undefined;
  readonly maxLiveSlots?: number | undefined;
  readonly maxIdleWorkerRssBytes?: number | undefined;
  readonly readWorkerRssBytes?: WorkerRssReader | undefined;
  readonly fetcher?: HttpFetcher | undefined;
  readonly publicKeys?: readonly string[] | undefined;
}

export interface DaemonServerOptions {
  readonly runtimeDir: string;
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly luaDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly token?: string | undefined;
  readonly idleTimeoutSec?: number | undefined;
  readonly disableGlobalIdle?: boolean | undefined;
  readonly offline?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly bridgeClientFactory?: BridgeClientFactory | undefined;
  readonly warmMainWorker?: boolean | undefined;
  readonly prewarmMainWorker?: boolean | undefined;
  readonly maxIdleWorkerRssBytes?: number | undefined;
  readonly readWorkerRssBytes?: WorkerRssReader | undefined;
  readonly announceStderr?: ((text: string) => void) | undefined;
  readonly headersTimeoutMs?: number | undefined;
  readonly bodyReadTimeoutMs?: number | undefined;
  readonly maxRpcBodyBytes?: number | undefined;
}

export type DaemonRpcHandler<A extends DaemonRpcAction = DaemonRpcAction> = (
  params: Readonly<DaemonRpcParsedParams<A>>,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export interface DaemonRpcHost {
  readonly runtimeDir: string;
  readonly engineDir: string;
  readonly assetsDir: string | undefined;
  readonly dataDir: string | undefined;
  readonly offline: boolean;
  readonly fetcher?: HttpFetcher | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  getUpdateEngineDir(): string;
  getEnv(): Readonly<NodeJS.ProcessEnv>;
  getPlatform(): NodeJS.Platform;
  getBridgePool(): BridgePool | null;
  hasLoadedSlot(rawSlot?: string | null): boolean;
  requireLoadedSlot(rawSlot?: string | null): DaemonSlotRecord;
  getSlotRecord(rawSlot?: string | null): DaemonSlotRecord;
  ensureSlotRehydrated(rawSlot: string, client: BridgeClient): Promise<void>;
  persistSlotsRecovery(): void;
  dropSlot?(rawSlot: string): Promise<void>;
  loadIntoSlot(params: Readonly<DaemonRpcParsedParams<"load">>): Promise<Record<string, unknown>>;
  runBridgeRpc(
    params: Readonly<DaemonRpcParsedParams<"bridge_rpc">>,
  ): Promise<Record<string, unknown>>;
  registerRpcHandler<A extends DaemonRpcAction>(action: A, handler: DaemonRpcHandler<A>): void;
}

export interface RunningDaemonServer {
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly pid: number;
  readonly stateFile: string;
  readonly state: DaemonStateFile;
  readonly httpServer: http.Server;
  stop(): Promise<void>;
}

export interface DaemonClientOptions {
  readonly runtimeDir?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly luaDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly autoStart?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly startupTimeoutMs?: number | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly execPath?: string | undefined;
  readonly cliScriptPath?: string | undefined;
}
