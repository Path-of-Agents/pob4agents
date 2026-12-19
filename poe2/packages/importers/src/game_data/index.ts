// SPDX-License-Identifier: GPL-3.0-only
export {
  clearAffinityCatalogCache,
  loadAffinityCatalog,
  loadAffinityCatalogFromDir,
} from "./affinity_catalog.js";
export { type DataQueryKind, queryGameData } from "./data_query.js";
export { querySupportsForward, querySupportsReverse } from "./data_query_supports.js";
export { type ResolvedPassiveTreeNode, resolvePassiveNodesByIds } from "./data_query_tree.js";
export {
  createEngineDirFactProbeRunner,
  detectInstalledEnginePatch,
  type EnrichedFactCard,
  type GroundBatchLookupResult,
  type GroundLookupOptions,
  type GroundLookupResult,
  groundBatchQuery,
  groundQuery,
  MAX_GROUND_BATCH_QUERIES,
  reconcileBatchQueryStatuses,
  verifyGroundFactCards,
} from "./ground_query.js";
export {
  clearGameDataStoreCache,
  GameDataStore,
  getGameDataStore,
  type MissingTranslationEntry,
} from "./store.js";
export {
  buildSupportMetaLookup,
  type SupportMetaLookupEntry,
} from "./support_catalog_index.js";
export type {
  SupportsForwardQueryResult,
  SupportsReverseQueryResult,
} from "./support_query_types.js";
