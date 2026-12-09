// SPDX-License-Identifier: GPL-3.0-only
export { locatePoe2Assets, type Poe2AssetLocations } from "./asset_locator.js";
export { type EngineCaps, parseEngineCaps } from "./bridge/caps.js";
export {
  type BatchCallItem,
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
} from "./bridge/client.js";
export type { EngineBackendKind, EngineClient } from "./bridge/engine_client.js";
export type {
  EngineCall,
  EngineCaller,
  EngineMethod,
  EngineMethodParams,
} from "./bridge/methods.js";
export {
  AsyncMutex,
  type BridgeClientFactory,
  BridgePool,
  normalizeSlotName,
} from "./bridge/pool.js";
export {
  buildEngineLaunchSpec,
  type EngineLaunchSpec,
  isValidEngineDir,
  POSIX_LUAJIT_COMMIT,
  POSIX_LUAUTF8_TAG,
  resolveDataRoot,
  resolveGameDir,
  resolvePinnedLuajitBinary,
  stripSessionSecretsFromEnv,
} from "./engine_command.js";
export {
  type CreateEngineClientOptions,
  createEngineClient,
} from "./engine_factory.js";
export {
  BridgeContractError,
  detectDroppedItemsAgainstLoaded,
  isPidAlive,
  MAX_UNDO_STEPS,
  resolveSchemaErrorCode,
  sanitizeBridgeError,
  validatePoe2XmlRoot,
  validateRpcMethod,
} from "./guards.js";
export { findUpDir, isRunningAsSea, resolveRealExecPath, toPosixPath } from "./paths.js";
export {
  type HistoryDirection,
  peekHistory,
  pushUndoEntry,
  stepHistory,
  type UndoRedoStacks,
} from "./snapshot/history.js";
export {
  BuildTransaction,
  captureDigest,
  cleanPointsRecord,
  compactDigestSummary,
  DERIVED_CACHE_STAT_KEYS,
  type DigestDiff,
  diffDigest,
  type HeadlineDigest,
  headlineFromDigest,
  parseNumericOrNull,
  restoreSnapshot,
  type SnapshotWorker,
  statDrift,
  takeSnapshot,
  withCowSnapshot,
} from "./snapshot/index.js";
export {
  findDisconnectedPassiveNodes,
  loadTreeGraphFromTree,
  parseTreeGraphFromLua,
  type TreeGraphData,
} from "./tree/graph.js";
export { readTreeLuaNodes } from "./tree/nodes.js";
export {
  discoverLatestTreeVersion,
  enumerateJewelSocketsFromLua,
  estimateRespecCost,
  findTreeLua,
  loadClassSpecsFromTree,
  loadGoldRespecPrices,
  loadJewelSlotsFromTree,
  loadJewelSocketsFromTree,
  loadQuestKeysFromLua,
  loadTreeGrantedSkillsFromTree,
  loadTreeNodeCatalog,
  parseGoldRespecPricesFromLua,
  parseJewelSlotsFromLua,
  parseTreeNodesFromLua,
  type QuestRewardKeys,
  type RespecCostEstimate,
  type TreeNodeMeta,
} from "./tree/runtime.js";
export {
  TsEngineClient,
  type TsEngineClientOptions,
} from "./ts_engine/client.js";
export {
  resolveEngineBackend,
  resolveTsEngineConfig,
  type TsDataSourceKind,
  type TsEngineConfig,
} from "./ts_engine/config.js";
export {
  createFilesystemSnapshotSource,
  loadTsEngineRuntime,
  makeTsUnsupportedError,
  type TsEngineRuntime,
  UNSUPPORTED_METHOD_REASONS,
} from "./ts_engine/protocol.js";
export { resolveKoffiAddonPath } from "./win/koffi_loader.js";
export { runLuaHostCli } from "./win/lua_host.js";
export {
  buildWinCommandLine,
  CREATE_BREAKAWAY_FROM_JOB,
  CREATE_NO_WINDOW,
  quoteWinArg,
  spawnHiddenWinProcess,
} from "./win/spawn.js";
