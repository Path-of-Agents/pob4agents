// SPDX-License-Identifier: GPL-3.0-only
export { loadAffinityCatalog, loadAffinityCatalogFromDir } from "./affinity_catalog.js";
export {
  type DataQueryKind,
  getDataQueryMaxLimit,
  queryGameData,
  queryGameDataWithTotal,
} from "./data_query.js";
export { querySupportsForward, querySupportsReverse } from "./data_query_supports.js";
export {
  ALL_TRANSLATE_DOMAINS,
  exportTranslateCatalog,
  parseTranslateDomains,
  type QueryTranslateBatchResult,
  queryTranslateBatch,
  TRANSLATE_ENTITY_DOMAINS,
  type TranslateDomain,
  type TranslateEntityDomain,
  type TranslateExportEntry,
  type TranslateExportOptions,
  type TranslateExportResult,
} from "./data_query_translate.js";
export { resolvePassiveNodesByIds } from "./data_query_tree.js";
export { enrichCatalogGemsFromEngineLua } from "./engine_triggered_skills.js";
export {
  createEngineDirFactProbeRunner,
  detectInstalledEnginePatch,
  type EnrichedFactCard,
  type GroundBatchLookupResult,
  type GroundLookupResult,
  groundBatchQuery,
  groundQuery,
  MAX_GROUND_BATCH_QUERIES,
  reconcileBatchQueryStatuses,
  verifyGroundFactCards,
} from "./ground_query.js";
export { clearGameDataStoreCache, GameDataStore, getGameDataStore } from "./store.js";
export {
  buildSupportMetaLookup,
  type SupportMetaLookupEntry,
} from "./support_catalog_index.js";
export type {
  SupportsForwardQueryResult,
  SupportsReverseQueryResult,
} from "./support_query_types.js";
export {
  DEFAULT_ZH_TW_DICT_KINDS,
  getStoreRuntimeZhTwLookup,
  type LoadRuntimeZhTwDictOptions,
  loadRuntimeZhTwDict,
  type RuntimeZhTwLookup,
  resolveRuntimeZhTwToEn,
  type ZhTwDictKind,
} from "./zh_tw_runtime.js";
