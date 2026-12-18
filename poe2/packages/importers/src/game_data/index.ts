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
  type PassiveTreeByIdEntryType,
  queryTreeDataByIds,
  type TreeDataByIdOptions,
  type TreeDataByIdResult,
} from "./data_query_tree_by_id.js";
export {
  classifyGemObtainability,
  type FilteredUnobtainableGemSummary,
  type GemObtainabilityInput,
  type GemObtainabilityResult,
  type GemUnobtainableReason,
  UNOBTAINABLE_1_0_LABEL,
} from "./gem_obtainability.js";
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
export { GROUND_1_0_RISK_SLUGS, getGround10RiskSummary } from "./ground_risk_1_0.js";
export {
  buildGemQualityRulesFromLua,
  formatQualityStatLabel,
  type GemGrantedEffectCarrier,
  type GemQualityRuleRecord,
  getGemGrantedEffectIds,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
  parseGemsLuaText,
  parseQuestRewardsLuaText,
  parseSkillQualityStatsLuaText,
  parseSpectresLuaText,
  parseUniquesLuaText,
} from "./lua_parsers.js";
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
export {
  auditBaseItemTraps,
  formatTabletOrRelicForRealm,
  ONE_USE_TABLET_UNIQUE_NAMES,
  RELIC_BASES,
  resolveTabletOrRelicBase,
  resolveTabletUnique,
  TABLET_BASES,
  TABLET_UNIQUES,
} from "./tablet_relic_dict.js";
