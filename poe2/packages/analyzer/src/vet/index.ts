// SPDX-License-Identifier: GPL-3.0-only
export { runVetTwoStageAblation, runVetTwoStageAblationSync } from "./ablation.js";
export { extractSourceLabelFromRecord, extractVetFacts, extractVetFactsSync } from "./extract.js";
export { deriveVetPolicy } from "./policy.js";
export {
  renderVetShortCard,
  sanitizeVetCardText,
  VET_MD_CARD_MAX_BYTES,
  VET_QQ_CARD_MAX_BYTES,
} from "./render.js";
export type {
  VetAblationProbeTarget,
  VetCardProjection,
  VetExtractedItem,
  VetExtractedSkillGroup,
  VetExtractionInput,
  VetItemResistContribution,
  VetLiveAblationProbeFn,
  VetLiveAblationResult,
  VetPriceEstimate,
  VetRenderedCard,
  VetRenderOptions,
  VetTradeContext,
  VetXmlSnapshot,
} from "./types.js";
export {
  extractVetSnapshotFromNoLinkText,
  extractVetSnapshotFromXml,
  formatLocalizedClassLabel,
} from "./xml_extract.js";
