// SPDX-License-Identifier: GPL-3.0-only
export { type RunExtremePipelineOptions, runExtremePipeline } from "./orchestrator.js";
export { type ExtremeP0Result, runExtremeP0Hygiene, sha256Hex } from "./p0_hygiene.js";
export { type ExtremeP1Result, runExtremeP1Audit } from "./p1_audit.js";
export { buildExtremeShadowConfigs } from "./p2_shadow.js";
export {
  type ExtremeMiningOptions,
  type ExtremeMiningResult,
  mineExtremeCandidates,
} from "./p3_mining.js";
export {
  applyExportGemPlaceholders,
  formatExtremeMarkdownReport,
  writeExtremeArtifacts,
} from "./p6_report.js";
