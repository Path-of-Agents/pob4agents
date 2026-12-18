// SPDX-License-Identifier: GPL-3.0-only
export {
  COMPLEXITY_BUDGET_AUTH,
  COMPLEXITY_BUDGET_GUEST,
  consolidatePseudoStats,
  estimateQueryComplexity,
  MAX_SHARDS_PER_COMMAND,
  PSEUDO_TOTAL_ATTRIBUTES_ID,
  PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID,
  prepareDualModeQuery,
  shardCountCandidates,
} from "./complexity.js";
export {
  buildKnownRageUniqueTradeWarning,
  filterDarknessConflictingTradeQuery,
} from "./emotion_conflict.js";
export {
  buildWeightedQueryFromGradients,
  FORBIDDEN_WEIGHTED_STAT_IDS,
  type GradDimEntry,
  type LoadBearingResistDeficit,
  type LoadBearingSlotReport,
  type SlotBuildContext,
  type TradeFocusMode,
} from "./grad_mapper.js";
export {
  deflateGzipPure,
  encodeBase64UrlNoPad,
  gzipDecodeBase64Url,
  gzipEncodeBase64UrlNoPad,
} from "./gzip_pure.js";
export type { LocalizedTrade2QueryResult } from "./item_localize.js";
export {
  type LocalizeTrade2QueryOptions,
  localizeTrade2QueryForRealm,
} from "./item_localize_loader.js";
export {
  assertNoCookieCliArgs,
  createTrade2AuthProvider,
  isAllowedRealmCookieTarget,
  type Trade2AuthProvider,
} from "./live/auth_guard.js";
export { computeRobustPriceBand, deduplicateListingsByAccount } from "./live/listings_valuation.js";
export { GGGRateLimiter, getGGGRateLimiter, parseRateLimitHeaders } from "./live/rate_limiter.js";
export {
  type EvaluatedCandidateItem,
  priceSingleItem,
  recommendForSlot,
} from "./live/single_pricer.js";
export {
  type SearchSpecialJewelsResult,
  searchSpecialJewelsLive,
} from "./live/special_jewels_live.js";
export { createTrade2Client, Trade2Client } from "./live/trade2_client.js";
export {
  findBundledTrade2MetaDir,
  type LoadedTrade2MetaBundle,
  loadTrade2MetaBundle,
  type RawTrade2RealmDocs,
  readTrade2RealmDocs,
  resolveTrade2MetaFixtureDir,
} from "./meta_store.js";
export {
  buildBasicSecurableQuery,
  buildItemPricerQuery,
  parseItemTextToSecurableQuery,
} from "./query_builders.js";
export {
  applyTradeFilters,
  assertSecurableStatusOnly,
  buildTrade2Shortlink,
  decodeTrade2Shortlink,
  extractWeightedBodyFromPobQuery,
  lockSecurableQuery,
  TRADE2_REALM_HOSTS,
} from "./securable.js";
export {
  type AppraiseReportResult,
  buildAppraiseReport,
  buildShoppingList,
  extractCleanUniqueName,
  type ShoppingGemInput,
  type ShoppingItemInput,
  type ShoppingListInput,
  type ShoppingListResult,
} from "./shopping_list.js";
export {
  buildControlledMetamorphosisQuery,
  buildFromNothingQuery,
  buildMegalomaniacQuery,
  buildQueryFromSpecialJewelDescriptor,
  buildTimeLostJewelQuery,
  buildTimelessJewelQuery,
  isKnownTrade2StatId,
  OFFICIAL_TRADE2_STAT_ID_RE,
  type SpecialJewelTradeDescriptor,
  type SpecialJewelTradeFilterInput,
} from "./special_jewels.js";
export {
  extractExactOptionStatFiltersFromItemRaw,
  isExplicitStatFilterSpec,
  type MergeableStatGroupType,
  mergeStatFiltersIntoQuery,
  parseStatFilterSpec,
} from "./stat_filter_spec.js";
export {
  formatCompoundTrade2StatId,
  indexTrade2StatCatalog,
  isCompoundTrade2StatId,
  parseCompoundTrade2StatId,
  TRADE2_STAT_GROUP_TYPES,
  type Trade2StatCatalog,
  type Trade2StatCatalogEntry,
} from "./stat_options.js";
export { searchTrade2StatCatalog } from "./stat_search_helpers.js";
export { stripConsumablesFromItemRaw } from "./strip_consumables.js";
