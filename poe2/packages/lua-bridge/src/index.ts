// SPDX-License-Identifier: GPL-3.0-only
export { locatePoe2Assets, type Poe2AssetLocations } from "./asset_locator.js";
export { type EngineCaps, parseEngineCaps } from "./bridge/caps.js";
export {
  type BatchCallItem,
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
} from "./bridge/client.js";
export {
  computeElasticLaneCount,
  DEFAULT_MIN_FREE_MEM_BYTES,
  DEFAULT_MIN_PARALLEL_CANDIDATES,
  HARD_MAX_TOTAL_LANES,
  isElasticBatchMethod,
} from "./bridge/elastic_batch_sharding.js";
export {
  DEFAULT_ELASTIC_IDLE_TTL_MS,
  type ElasticBuildSnapshot,
  type ElasticBuildSnapshotProvider,
  ElasticReadonlyPool,
  type ElasticReadonlyPoolOptions,
  type ElasticReadonlyPoolStats,
  type ElasticReplicaFactory,
} from "./bridge/elastic_readonly_pool.js";
export { callEvalNodePaths, callEvalUnallocatedNotables } from "./bridge/eval_node_paths.js";
export {
  InProcessLuaWorkerClient,
  type ReadonlyReplicaClient,
  SEA_LUA_WORKER_ASSET_KEY,
} from "./bridge/inprocess_worker_client.js";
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
export { resolveEngineRoot } from "./engine_root.js";
export {
  BridgeContractError,
  detectDroppedItemsAgainstLoaded,
  MAX_UNDO_STEPS,
  sanitizeBridgeError,
  validatePoe2XmlRoot,
  validateRpcMethod,
} from "./guards.js";
export { classifyInvalidItemBaseError } from "./item_base_guard.js";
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
  type LoadBundledTreeLuaOptions,
  loadBundledOrEngineTreeLua,
  loadParsedBundledOrEngineTree,
} from "./tree/bundled.js";
export {
  type AlternateClassStartBinding,
  findDisconnectedPassiveNodes,
  loadTreeGraphFromTree,
  parseTreeGraphFromLua,
  type TreeGraphData,
} from "./tree/graph.js";
export {
  parsePassiveNamesByStringIdFromLua,
  parseTreeLuaNodeBlock,
  readTreeLuaNodes,
  resolveSwitchableNodeFields,
  type TreeLuaClassOption,
  type TreeLuaNode,
  type TreeNodeSwitchContext,
} from "./tree/nodes.js";
export { probeTree10OverlayAvailability } from "./tree/overlay.js";
export {
  detectLatestTreeVersion,
  discoverLatestTreeVersion,
  enumerateJewelSocketsFromLua,
  estimateRespecCost,
  findTreeLua,
  type LoadedQuestRewardsDualAbi,
  loadClassSpecsFromTree,
  loadGoldRespecPrices,
  loadJewelSlotsFromTree,
  loadJewelSocketsFromTree,
  loadPassiveNamesByStringIdFromTree,
  loadQuestKeysFromLua,
  loadQuestRewardNodesFromTree,
  loadQuestRewardsDualAbi,
  loadTreeGrantedSkillsFromTree,
  loadTreeNodeCatalog,
  parseClassSpecsFromLua,
  parseGoldRespecPricesFromLua,
  parseJewelSlotsFromLua,
  parseTreeNodesFromLua,
  type QuestRewardKeys,
  type RespecCostEstimate,
  type RuntimeClassEntry,
  type TreeNodeMeta,
  type TreeQuestRewardNode,
} from "./tree/runtime.js";
export {
  clearTreeGraphMemoryCache,
  type ParsedTreeBundle,
  type ParsedTreeGroupCoord,
  resolveTreeGraphCachePath,
} from "./tree/tree_graph_cache.js";
export { resolveKoffiAddonPath } from "./win/koffi_loader.js";
export { runLuaHostCli } from "./win/lua_host.js";
export { acquireProcessGameDir, getProcessGameDirGuardState } from "./win/process_dir_guard.js";
export {
  buildWinCommandLine,
  CREATE_BREAKAWAY_FROM_JOB,
  CREATE_NO_WINDOW,
  quoteWinArg,
  spawnHiddenWinProcess,
} from "./win/spawn.js";
