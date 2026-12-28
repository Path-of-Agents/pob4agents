// SPDX-License-Identifier: GPL-3.0-only
export {
  type AbyssalNotableI18nEntry,
  type DesecratedModNameI18nEntry,
  POE2_ABYSSAL_NOTABLES_I18N,
  POE2_DESECRATED_MOD_NAME_I18N,
} from "./catalog/abyssal_notables_i18n.js";
export {
  parseGemsFromWegamePayload,
  parseModsViewSummary,
  parseRuneInstillJson,
  parseWegameCnStatPatchJson,
} from "./catalog/catalog_parsers.js";
export type {
  CatalogGemEntry,
  CraftL10nCatalog,
  ModPoolSummaryEntry,
  RuneInstillData,
  WegameCnStatPatchCatalog,
} from "./catalog/catalog_types.js";
export {
  type BloodmarkedModRecord,
  type CharmEmpowermentRecord,
  parseCharmEmpowermentsLuaText,
  parseModBloodmarkedLuaText,
  parseRenamedBasesLuaText,
} from "./catalog/engine_data_parsers.js";
export {
  classifyGemObtainability,
  type FilteredUnobtainableGemSummary,
  type GemObtainabilityInput,
  type GemObtainabilityResult,
  type GemUnobtainableReason,
  getPatch10RemovedGemNote,
  UNOBTAINABLE_1_0_LABEL,
} from "./catalog/gem_obtainability.js";
export {
  buildGemQualityRulesFromLua,
  formatQualityStatLabel,
  type GemGrantedEffectCarrier,
  type GemQualityRuleRecord,
  type GemQualityRulesFilterOptions,
  type GemQualityStatEntry,
  getGemGrantedEffectIds,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
  parseGemsLuaText,
  parseSkillQualityStatsLuaText,
} from "./catalog/gem_quality_parser.js";
export {
  type ParsedGemSupportEntry,
  type ParsedSkillSupportEntry,
  type ParsedSupportLuaCatalog,
  parseGemsSupportLuaText,
  parseSkillsSupportLuaText,
} from "./catalog/gem_support_parser.js";
export { parseGeneratedUniquesLuaText } from "./catalog/generated_uniques_parser.js";
export {
  POE2_BASE_RENAME_PAIRS,
  POE2_FORGEMARK_RENAME_PAIRS,
  POE2_RUNE_RENAME_PAIRS,
} from "./catalog/item_renames.js";
export {
  type CompanionRecord,
  parseQuestRewardsLuaText,
  parseSpectresLuaText,
  parseUniquesLuaText,
  type QuestRewardRecord,
  type UniqueItemRecord,
  unescapeLuaString,
} from "./catalog/lua_parsers.js";
export {
  POE2_NON_ANOINTABLE_NOTABLES_I18N,
  type Poe2NonAnointableNotableI18n,
} from "./catalog/non_anointable_notables_i18n.js";
export {
  classifySupportObtainability,
  evaluatePatch10SupportGuard,
  getPatch10UnobtainableActiveNote,
  type Patch10SupportGuardState,
  type SupportUnobtainableReason,
} from "./catalog/support_patch10_guard.js";
export {
  auditBaseItemTraps,
  type BaseTrapAudit,
  buildTabletRelicZhToEnMap,
  formatTabletOrRelicForRealm,
  ONE_USE_TABLET_UNIQUE_NAMES,
  RELIC_BASES,
  type RelicBaseEntry,
  type ResolvedTabletOrRelicBase,
  resolveTabletOrRelicBase,
  resolveTabletUnique,
  TABLET_BASES,
  TABLET_UNIQUES,
  type TabletBaseEntry,
  type TabletUniqueEntry,
  type TriRealmNameMap,
} from "./catalog/tablet_relic_dict.js";
export {
  POE2_CLASSES_AND_ASCENDANCIES_I18N,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
  resolvePoe2ClassOrAscendancyEn,
  searchPoe2ClassOrAscendancyI18n,
  translatePoe2ClassOrAscendancy,
} from "./classes/class_i18n.js";
export { POE2_CLASS_SPECS, type Poe2ClassSpec } from "./classes/class_specs.js";
export {
  buildPoe2ClassNameToIdMap,
  getValidPoe2ClassNames,
  POE2_FALLBACK_CLASS_NAMES,
  parseClassesFromTreeLua,
  resolvePoe2Classes,
} from "./classes/class_table.js";
export {
  COOKBOOK_PREFILL_MAX_CHARS,
  decodeCookbookPrefill,
  encodeCookbookPrefill,
} from "./cookbook/cookbook_prefill.js";
export {
  auditCookbookKnowledge,
  type CookbookBuildSignals,
  type CookbookKnowledgeCoverage,
  EMPTY_COOKBOOK_RUNTIME_BUNDLE,
  type GroundCookbookMatch,
  matchCookbookForBuild,
  queryCookbookEntries,
} from "./cookbook/cookbook_runtime.js";
export {
  type CookbookOverlapCandidate,
  type CookbookOverlapWarning,
  type CookbookSubmissionErrorCode,
  validateCookbookSubmissionV2,
} from "./cookbook/cookbook_submission.js";
export {
  type CookbookValidationIssue,
  isCookbookPatchStale,
  isDenylistedCookbookSourceRef,
  scanCookbookInjection,
  validateCookbookCollection,
  validateCookbookEntry,
} from "./cookbook/cookbook_validation.js";
export { POE1_ZH_TO_POE2_ALIAS } from "./guardrails/advisories.js";
export {
  normalizePoe2EquipmentSlot,
  VALID_POE2_EQUIPMENT_SLOTS,
  validateBuildXml,
  validateUrl,
} from "./guardrails/gates.js";
export { classifyImmutableItemFlagLine, detectImmutableItemFlag } from "./guardrails/matcher.js";
export { checkInput, checkInputItemRaw, resolvePoe1ZhAlias } from "./guardrails/rules.js";
export {
  checkPoe1BaseHallucination,
  detectStaleBase,
  detectStaleBaseInItemText,
  expandActiveBasePrefixCandidates,
  findPoe1OnlyBase,
  POE1_ONLY_BASES,
  stripActiveBasePrefixes,
} from "./guardrails/stale_base.js";
export {
  detectUniqueOnlyVerisiumBase,
  extractVerisiumMagicBase,
  formatUniqueOnlyBaseMessage,
  isUniqueOnlyVerisiumBase,
  type UniqueOnlyBaseInfo,
} from "./guardrails/unique_only_bases.js";
export {
  ensurePoe2XmlSkeletonSections,
  type XmlSkeletonCompletionResult,
} from "./guardrails/xml_skeleton.js";
export {
  escapeQuotedGtInXmlTags,
  findXmlOpenTagEnd,
  scanXmlOpenTags,
  scanXmlTagBlocks,
} from "./guardrails/xml_tag_scan.js";
export {
  evaluateFactCardAssertionValue,
  FACT_CARD_PROBE_ASSERTIONS,
  type FactCardProbeAssertion,
  type FactCardProbeOutcome,
  type FactCardProbeRunner,
  type FactCardSelfCheckStatus,
  type GroundVerificationReport,
  getFactCardProbeAssertions,
  parsePatchMajorMinor,
  type VerifiedFactCardEntry,
} from "./knowledge/fact_card_probes.js";
export {
  buildFactCardIndex,
  type FactCard,
  type FactCardIndex,
  parseFactCards,
  queryFactCards,
  type RelatedFactCandidate,
} from "./knowledge/fact_cards.js";
export {
  GROUND_1_0_RISK_SLUGS,
  type Ground10RiskLevel,
  type Ground10RiskMeta,
  type Ground10Surface,
  type GroundRiskOverrideHook,
  type GroundVerificationStatus,
  getGround10RiskMeta,
  getGround10RiskSummary,
} from "./knowledge/ground_risk_1_0.js";
export {
  auditFactKnowledge,
  classifyFactProvenance,
  type FactKnowledgeCoverage,
  type FactProvenance,
  type KnowledgeSourceKind,
  type KnowledgeTrust,
  unquotableFactSlugs,
} from "./knowledge/knowledge_facts.js";
export {
  auditMemory,
  isMemoryStale,
  isQuotable,
  type MemoryAudit,
  type MemoryContext,
  type MemoryEntry,
  type MemoryEvidence,
  type MemorySource,
  type MemorySourceKind,
  type MemoryTrust,
  memoryStaleness,
  parseMemoryStore,
  parsePromotionEvidence,
  selectMemoryForTopic,
  validateMemoryEntry,
} from "./knowledge/knowledge_memory.js";
export {
  buildPoe2ReferenceIndex,
  EMPTY_POE2_REFERENCE_INDEX,
  type Poe2ReferenceIndex,
  queryReferenceEntries,
} from "./knowledge/reference_cards.js";
export {
  compileOfficialCnOverrideTable,
  type OfficialCnOverrideBundle,
  type OfficialCnOverridePayload,
} from "./l10n/cn_override_compiler.js";
export {
  extractLuaReturnTableBody,
  extractLuaTableBody,
  forEachLuaIdBlock,
  forEachLuaKeyedBlock,
  type LuaTableEntryKey,
  luaTopLevelFields,
  matchingBraceEnd,
  parseLuaIntTable,
  splitTopLevelLuaEntries,
  stripLuaComments,
} from "./lua/lua_table.js";
export {
  type AffinityCatalogIndex,
  createAffinityCatalogIndex,
  formatAffinityIgnoreResMutualExclusionNote,
  isPaleSovereignItem,
  looksLikeAffinityGrantLine,
  normalizeAffinityLookupText,
  PALE_SOVEREIGN_OFFICIAL_NAMES,
  parseAffinityCatalog,
  toItemAffinityModInfo,
} from "./mechanics/affinity.js";
export { queryAffinityReferenceEntries } from "./mechanics/affinity_ground.js";
export {
  classifyActiveSkillEmotionConflict,
  classifyKnownRageUnique,
  classifySupportEmotionConflict,
  type DarknessItemInput,
  detectDarknessBuildState,
  isRageGainTradeFilter,
  matchPlayerRageGainMod,
  normalizeWrappedModLines,
} from "./mechanics/emotion_conflict.js";
export {
  extractActiveDarknessItemsFromListing,
  extractAllocatedNodeIdsFromTree,
  extractAllocatedPassiveTextsFromTree,
  extractDarknessSkillsFromGroups,
  isToggleableActiveItemSlot,
} from "./mechanics/emotion_conflict_extract.js";
export {
  classifySquireDefensiveOffhandItem,
  detectSquireDefensiveOffhandRisk,
  formatSquireItemSetTitle,
  hasSquireSignalInPayloads,
  isSquireEquipmentSlotName,
  isSquireItemSetTitle,
  isSquireSkillGemIdentity,
  normalizeSquireEquipmentSlot,
  SQUIRE_ANTI_PRUNING_ADVISORY,
  SQUIRE_ASCENDANCY_NODE_ID,
  SQUIRE_EQUIPMENT_SLOTS,
  SQUIRE_GEM_GAME_ID,
  SQUIRE_GEM_ID,
  SQUIRE_SKILL_ID,
  SQUIRE_SKILL_NAME,
  SQUIRE_SKILL_NAME_ZH_CN,
  SQUIRE_SKILL_NAME_ZH_TW,
  selectSquireItemSetForActiveSet,
} from "./mechanics/squire.js";
export { hasSquireBuildSignal, parseSquireSignalsFromXml } from "./mechanics/squire_xml.js";
export {
  type ActivePartWithSupportsState,
  canGrantedEffectSupportActiveSkill,
  extractExpressionSkillTypes,
  findSupportUnlockers,
  formatSkillTypeExpression,
  resolveActivePartWithSupports,
  type SupportMatcherActivePartInput,
  type SupportMatcherSupportInput,
  type SupportMatchResult,
  type SupportRejectionReason,
} from "./mechanics/support_matcher.js";
export { isTwoHandBlockingOffhand } from "./mechanics/weapon_occupancy.js";
export {
  buildEntwinedRealitiesJumpMap,
  collectEntwinedRealitiesJumpableIds,
  ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS,
  ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL,
  ENTWINED_REALITIES_NODE_ID,
  ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
  ENTWINED_REALITIES_VIZ_LABEL,
  findEntwinedRealitiesNativeStats,
  formatEntwinedRealitiesOverrideNotice,
  hasEntwinedRealitiesAllocated,
  isEntwinedRealitiesTargetEligible,
  resolveEntwinedRealitiesRadius,
} from "./tree/entwined_realities.js";
export {
  evaluateSharedAllocationEligibility,
  evaluateWeaponSetEligibility,
  isStandaloneFreePassive,
  isWeaponSetEligible,
} from "./tree/tree_eligibility.js";
export {
  buildUnlockContextFromInfo,
  collectLockedNodeIds,
  evaluateNodeUnlockConstraint,
  formatNodeUnlockConstraintError,
  isNodeUnlocked,
  type NodeUnlockConstraint,
  type NodeUnlockContext,
  normalizeAscendancyIdentity,
  parseNodeUnlockConstraint,
  parseVariantOverridesFromTreeState,
} from "./tree/tree_unlock.js";
export { parseTreeVersionTuple, selectLatestTreeVersion } from "./tree/tree_version.js";
