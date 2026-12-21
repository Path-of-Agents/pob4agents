// SPDX-License-Identifier: GPL-3.0-only
export type {
  ExtremeCandidateInput,
  ExtremeCandidateMutation,
  ExtremeVetoContext,
} from "./p4_veto.js";
export {
  resolveTargetTiers,
  selectTierStackingCandidates,
  type TierSelectionResult,
} from "./p5_stacking.js";
export {
  applyInjectAllocatesToXml,
  decodeXmlEntitiesLinear,
  insertSupportGemIntoSkillGroupXml,
  inspectXmlHygiene,
  MAX_SUPPORTS_PER_ACTIVE_GROUP,
  type ParsedXmlHygieneSummary,
  POE2_ASCENDANCY_LOCK_RULES,
  POE2_POOL_EXCLUSION_RULES,
  parseInjectAllocatesSpecs,
  replaceSupportGemInSkillGroupXml,
  updateBuildMainSocketGroupXml,
} from "./rules.js";
export {
  detectKnownTriggerSkillFromText,
  evaluateTriggerModel,
  hasTriggerSkillAssociation,
} from "./trigger_model.js";
