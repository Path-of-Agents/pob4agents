// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure Isomorphic entrypoint (`@pob4agents/importers/pure`).
 * STRICT INVARIANT: ZERO `node:*` imports and ZERO Node globals across this file and its entire
 * transitive import graph (safe for Web / Browser / Extension reuse).
 */

export {
  classifyImportInput,
  type DecodedBuildPayload,
  decodeBuildPayloadPure,
  extractActiveSpecNodeIds,
  type ImportSourceKind,
  isWeGameShareUrl,
  looksLikeHtmlChallengePage,
  looksLikeLocalFilePath,
  type ParsedImportSource,
  parseShareUrl,
  validateImportUrlGate,
} from "./build_import/classify.js";
export {
  type EquippedItemRawTuple,
  type ResistanceElement,
  type ResOverrideMatch,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
  stripBondedLinesFromItemRaw,
} from "./build_import/fixups/res_override.js";
export {
  convertWeGameBundleToPob2Xml,
  type WeGameConvertOptions,
  type WeGameImportResult,
} from "./build_import/wegame/convert.js";
export {
  collectWeGameExplicitMods,
  extractWeGameItemMods,
  type ParsedWeGameMod,
  renderWeGameItemText,
  SPECIAL_MOD_FIELDS,
} from "./build_import/wegame/item_render.js";
export {
  matchQuestRewardsFromStats,
  type QuestRewardSpecInput,
} from "./build_import/wegame/quest_config.js";
export {
  type SanitizedWeGameBundle,
  sanitizeWeGameItemFields,
  sanitizeWeGameResponses,
  sanitizeWeGameTalentTree,
  WEGAME_METHODS,
  type WeGameMethod,
} from "./build_import/wegame/sanitize.js";
export {
  BUNDLED_COMMON_BASES,
  BUNDLED_COMMON_UNIQUES,
  CATALYST_ZH_TO_EN,
  CLASS_SPECS,
  CLASS_ZH_TO_EN,
  type ClassSpec,
  DEFAULT_QUEST_BOOLEAN_KEYS,
  DEFAULT_QUEST_OPTION_KEYS,
  EQUIPMENT_SLOT_MAP,
  JEWEL_METADATA_ID_TO_BASE,
  PASSIVE_JEWEL_SLOTS,
  RUNE_CN_OVERRIDES,
  RUNE_CN_TO_TW_BRIDGES,
  resolveClassSpecPure,
  resolveJewelBaseFromMetadataId,
} from "./build_import/wegame/tables.js";
export {
  cleanWeGameText,
  type GemCandidate,
  type GemResolution,
  HAS_CJK_RE,
  hasShamanBondedMarker,
  isProgressCounterStat,
  matchBuiltinStatPattern,
  normWeGameKey,
  parseLeadingInt,
  splitLeadingModTags,
  stripShamanBondedPrefix,
  WeGameStatTemplateIndex,
  type WeGameStatTemplateLayer,
  WeGameTranslator,
  type WeGameTranslatorCatalog,
} from "./build_import/wegame/translate.js";
export { decodeXmlEntities, readXmlAttr } from "./build_import/xml_text.js";
export {
  buildCxPriceBook,
  CX_METADATA_TO_CANONICAL_KEY,
  type CxPriceBook,
  type CxPriceQuote,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_CRAFTING_PRICES_EX,
  DEFAULT_DIVINE_RATE_EX,
  HIGH_CONFIDENCE_VOLUME_DIV,
  MIN_TRUSTED_VOLUME_DIV,
  parsePoe2ScoutPayload,
  parsePoeNinjaExchangePayload,
  resolveCxCanonicalKey,
  type SecondaryPriceFeed,
  TIERED_CURRENCY_CHAINS,
} from "./prices/cx_valuation.js";
export {
  COMPLEXITY_BUDGET_AUTH,
  COMPLEXITY_BUDGET_GUEST,
  type ComplexityEstimate,
  type ConsolidatedQueryResult,
  consolidatePseudoStats,
  type DualModePreparedQuery,
  estimateQueryComplexity,
  MAX_FILTERS_PER_COUNT_GROUP,
  MAX_SHARDS_PER_COMMAND,
  PSEUDO_TOTAL_ATTRIBUTES_ID,
  PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID,
  prepareDualModeQuery,
  type ShardedCandidatePlan,
  shardCountCandidates,
} from "./trade/complexity.js";
export {
  type BuiltGradQuery,
  buildWeightedQueryFromGradients,
  FORBIDDEN_WEIGHTED_STAT_IDS,
  focusToEhpWeight,
  type GradDimEntry,
  type GradQueryBuildOptions,
  type LoadBearingResistDeficit,
  type LoadBearingSlotReport,
  type SlotBuildContext,
  type TradeFocusMode,
} from "./trade/grad_mapper.js";
export {
  deflateGzipPure,
  encodeBase64UrlNoPad,
  gzipDecodeBase64Url,
  gzipEncodeBase64UrlNoPad,
} from "./trade/gzip_pure.js";
export { alignTrade2MetaItems, createTrade2ItemLocalizer } from "./trade/item_localize.js";
export {
  type CompactListingRow,
  compactTradeListing,
  computeRobustPriceBand,
  convertPriceToExalted,
  type DeduplicatedListingsResult,
  deduplicateListingsByAccount,
  type RobustPriceBand,
  rerankListingsLocally,
  stripTradeMarkup,
  tradeListingToPob2ItemText,
} from "./trade/live/listings_valuation.js";
export {
  type ApplyTradeFiltersOptions,
  applyTradeFilters,
  assertSecurableStatusOnly,
  type BuiltTrade2Shortlink,
  buildTrade2Shortlink,
  buildTrade2WebResultUrl,
  decodeTrade2Shortlink,
  extractWeightedBodyFromPobQuery,
  lockSecurableQuery,
  type ShortlinkFormat,
  TRADE2_GAME_REALM,
  TRADE2_REALM_HOSTS,
} from "./trade/securable.js";
export {
  type AppraiseReportResult,
  buildAppraiseReport,
  buildShoppingList,
  extractCleanUniqueName,
  type PricedUniqueSlotEntry,
  type ShoppingConsumableRow,
  type ShoppingGemAlert,
  type ShoppingGemInput,
  type ShoppingItemInput,
  type ShoppingListInput,
  type ShoppingListItemEntry,
  type ShoppingListResult,
  type ShoppingLocalizationMap,
  type ShoppingMissingTranslation,
} from "./trade/shopping_list.js";
export {
  AMULET_ANOINT_PREFIX,
  buildControlledMetamorphosisQuery,
  buildFromNothingQuery,
  buildMegalomaniacQuery,
  buildQueryFromSpecialJewelDescriptor,
  buildTimeLostJewelQuery,
  buildTimelessJewelQuery,
  buildUniqueNameOnlyJewelFallback,
  CONTROLLED_METAMORPHOSIS_RING_PREFIX,
  FROM_NOTHING_KEYSTONE_PREFIX,
  isKnownTrade2StatId,
  isValidOfficialTrade2StatId,
  MEGALOMANIAC_ALLOCATES_PREFIX,
  OFFICIAL_TRADE2_STAT_ID_RE,
  type SpecialJewelCommonOptions,
  type SpecialJewelKind,
  type SpecialJewelQueryResult,
  type SpecialJewelTradeDescriptor,
  type SpecialJewelTradeFilterInput,
  TIMELESS_CONQUEROR_OPTIONS,
  TIMELESS_CONQUEROR_PREFIX,
  TIMELOST_RADIUS_PREFIX,
  type TimelessConqueror,
} from "./trade/special_jewels.js";
export {
  extractExactOptionStatFiltersFromItemRaw,
  isExplicitStatFilterSpec,
  type MergeableStatGroupType,
  type MergeStatFiltersOptions,
  mergeStatFiltersIntoQuery,
  parseStatFilterSpec,
} from "./trade/stat_filter_spec.js";
export {
  formatCompoundTrade2StatId,
  indexTrade2StatCatalog,
  isCompoundTrade2StatId,
  type ParsedCompoundTrade2StatId,
  parseCompoundTrade2StatId,
  TRADE2_STAT_GROUP_TYPES,
  type Trade2StatCatalog,
  type Trade2StatCatalogEntry,
  type Trade2StatCatalogGroupType,
  type Trade2StatFilterMode,
} from "./trade/stat_options.js";
export {
  type SearchTrade2StatCatalogOptions,
  searchTrade2StatCatalog,
} from "./trade/stat_search_helpers.js";
export {
  aggregateConsumables,
  type ConsumablesBucket,
  extractAllocatesNotable,
  SOCKET_BOUND_RUNE_NAMES,
  type StrippedItemConsumables,
  stripConsumablesFromItemRaw,
} from "./trade/strip_consumables.js";
