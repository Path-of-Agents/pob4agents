// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure Isomorphic entrypoint (`@pob4agents/market/pure`).
 * STRICT INVARIANT: ZERO `node:*` imports and ZERO Node globals across this file and its entire
 * transitive import graph (safe for Web / Browser / Extension reuse).
 */

export {
  type CxPriceBook,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_DIVINE_RATE_EX,
  resolveCxCanonicalKey,
} from "./prices/cx_valuation.js";
export {
  buildKnownRageUniqueTradeWarning,
  filterDarknessConflictingTradeQuery,
} from "./trade/emotion_conflict.js";
export type {
  GradDimEntry,
  LoadBearingResistDeficit,
  LoadBearingSlotReport,
  SlotBuildContext,
  TradeFocusMode,
} from "./trade/grad_mapper.js";
export type { LocalizedTrade2QueryResult } from "./trade/item_localize.js";
export { extractExactOptionStatFiltersFromItemRaw } from "./trade/item_option_stats.js";
export {
  buildBasicSecurableQuery,
  buildItemPricerQuery,
  parseItemTextToSecurableQuery,
} from "./trade/query_builders.js";
export {
  applyTradeFilters,
  buildTrade2Shortlink,
  extractWeightedBodyFromPobQuery,
  lockSecurableQuery,
} from "./trade/securable.js";
export {
  type AppraiseReportResult,
  buildAppraiseReport,
  buildShoppingList,
  extractCleanUniqueName,
  type ShoppingGemInput,
  type ShoppingItemInput,
  type ShoppingListInput,
  type ShoppingListResult,
} from "./trade/shopping_list.js";
export {
  OFFICIAL_TRADE2_STAT_ID_RE,
  type SpecialJewelTradeDescriptor,
  type SpecialJewelTradeFilterInput,
} from "./trade/special_jewels.js";
export {
  isExplicitStatFilterSpec,
  type MergeableStatGroupType,
  mergeStatFiltersIntoQuery,
  parseStatFilterSpec,
  type ResolvedStatFilterSpec,
  resolveStatFilterSpec,
} from "./trade/stat_filter_spec.js";
export {
  TRADE2_STAT_GROUP_TYPES,
  type Trade2StatCatalog,
  type Trade2StatCatalogEntry,
} from "./trade/stat_options.js";
export { searchTrade2StatCatalog } from "./trade/stat_search_helpers.js";
