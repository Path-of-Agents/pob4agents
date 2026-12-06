// SPDX-License-Identifier: GPL-3.0-only
export {
  callDaemon,
  getDaemonStatus,
  type HttpRpcReply,
  hasRunningDaemon,
  httpPostRpc,
  stopDaemon,
} from "./client.js";
export { registerAnalysisRpcHandlers } from "./handlers/analysis.js";
export { registerRebalanceRuneRpcHandlers } from "./handlers/rebalance_rune.js";
export {
  createSlotHistoryBridge,
  wrapBridgeClientAsAnalyzerWorker,
} from "./handlers/worker_bridge.js";
export { DaemonManager } from "./manager.js";
export {
  acquireDaemonStartLock,
  buildDaemonSpawnCommand,
  clearDaemonBootError,
  type DaemonSpawnCommandSpec,
  guardForeignDaemonState,
  isPidAlive,
  readDaemonBootError,
  readDaemonState,
  releaseDaemonStartLock,
  removeDaemonStateIfOwned,
  resolveDaemonBootErrorPath,
  resolveDaemonHost,
  resolveDaemonIdleSec,
  resolveDaemonLockPath,
  resolveDaemonLogPath,
  resolveDaemonPort,
  resolveDaemonStatePath,
  spawnHiddenDaemon,
  writeDaemonBootError,
  writeDaemonState,
} from "./runtime.js";
export { runDaemonUntilStopped, startDaemonServer } from "./server.js";
export { readSlotRecoveryFile, resolveSlotRecoveryPath } from "./slot_recovery.js";
export type {
  DaemonClientOptions,
  DaemonConfig,
  DaemonManagerOptions,
  DaemonRpcHandler,
  DaemonRpcHost,
  DaemonServerOptions,
  DaemonSlotRecord,
  DaemonStatus,
  RunningDaemonServer,
  SlotSnapshotEntry,
} from "./types.js";
