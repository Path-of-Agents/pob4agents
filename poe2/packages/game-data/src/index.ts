// SPDX-License-Identifier: GPL-3.0-only
export { POE2_BASE_RENAME_PAIRS, POE2_RUNE_RENAME_PAIRS } from "./catalog/item_renames.js";
export {
  POE2_CLASSES_AND_ASCENDANCIES_I18N,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
  resolvePoe2ClassOrAscendancyEn,
  searchPoe2ClassOrAscendancyI18n,
  translatePoe2ClassOrAscendancy,
} from "./classes/class_i18n.js";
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
  findPoe1OnlyBase,
  POE1_ONLY_BASES,
} from "./guardrails/stale_base.js";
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
} from "./knowledge/fact_cards.js";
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
  extractLuaReturnTableBody,
  extractLuaTableBody,
  forEachLuaIdBlock,
  luaTopLevelFields,
  matchingBraceEnd,
  parseLuaIntTable,
  splitTopLevelLuaEntries,
  stripLuaComments,
} from "./lua/lua_table.js";
export {
  type AffinityCatalogIndex,
  createAffinityCatalogIndex,
  isPaleSovereignItem,
  looksLikeAffinityGrantLine,
  normalizeAffinityLookupText,
  parseAffinityCatalog,
  toItemAffinityModInfo,
} from "./mechanics/affinity.js";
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
  isSquireEquipmentSlotName,
  isSquireItemSetTitle,
  isSquireSkillGemIdentity,
  normalizeSquireEquipmentSlot,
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
export { parseSquireSignalsFromXml } from "./mechanics/squire_xml.js";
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
export { evaluateWeaponSetEligibility, isWeaponSetEligible } from "./tree/tree_eligibility.js";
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
