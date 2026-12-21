// SPDX-License-Identifier: GPL-3.0-only
export {
  type CandidateVetoEvaluation,
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "./p4_veto.js";
export {
  resolveTargetTiers,
  runJointStackingLoop,
  type StackingInput,
  type StackingOutput,
} from "./p5_stacking.js";
export {
  type AscendancyLockRule,
  applyInjectAllocatesToXml,
  checkAscendancyLockViolation,
  checkPoolExclusionViolation,
  classMaxWeaponSets,
  detectAndStripCloneSkillGroups,
  inspectXmlHygiene,
  type ModPoolExclusionRule,
  type ParsedXmlHygieneSummary,
  POE2_ASCENDANCY_LOCK_RULES,
  POE2_POOL_EXCLUSION_RULES,
  parseInjectAllocatesSpecs,
} from "./rules.js";
export {
  evaluateCandidateTrueDps,
  evaluateTriggerModel,
  resolveKnownMinUseTime,
  type TriggerModelInput,
  type TrueDpsCandidateAudit,
} from "./trigger_model.js";
