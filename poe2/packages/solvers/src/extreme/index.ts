// SPDX-License-Identifier: GPL-3.0-only
export {
  type ExtremeCandidateInput,
  type ExtremeCandidateMutation,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "./p4_veto.js";
export {
  resolveTargetTiers,
  type SelectedTierCandidate,
  selectTierStackingCandidates,
  type TierSelectionResult,
} from "./p5_stacking.js";
export {
  applyInjectAllocatesToXml,
  insertSupportGemIntoSkillGroupXml,
  inspectXmlHygiene,
  type ParsedXmlHygieneSummary,
  POE2_ASCENDANCY_LOCK_RULES,
  POE2_POOL_EXCLUSION_RULES,
  parseInjectAllocatesSpecs,
} from "./rules.js";
export { detectKnownTriggerSkillFromText, evaluateTriggerModel } from "./trigger_model.js";
