// SPDX-License-Identifier: GPL-3.0-only
// ============================================================================
// Worker Adapter & Version Stamp
// ============================================================================

export {
  type BridgeClientWorkerOptions,
  createBridgeClientWorkerAdapter,
  createBuildSourceResolver,
  type ExtractedBuildNotesFallback,
  ensureCodeAndXml,
  extractNotesFromXmlFallback,
  type FullBuildResolutionOptions,
  parseBuildInfoFromXml,
  resolveFullPoe2BuildSource,
} from "./bridge_adapter.js";
export {
  type AugmentPostLoadFixupsResult,
  augmentPostLoadFixups,
  type BondedNonShamanFixup,
  type BridgeLoadClient,
  type BridgeLoadWithFixupsResult,
  buildLoadFixupExtras,
  computeTreeDisconnectedFixup,
  detectNonShamanBondedFromXml,
  exportPostFixupCode,
  mergeUniqueWarnings,
  runBridgeLoadWithFixups,
  type TreeDisconnectedFixup,
} from "./load_fixups.js";
export {
  cxToCraftPriceBook,
  findRepoSsotFile,
  type LoadJackpotWhitelistFileOptions,
  loadCraftEngineFromDir,
  loadCraftJackpotWhitelistFromFile,
  loadRelicPoolFromFile,
  loadRuneInstillCatalogFromDir,
  loadTrade2MetaBundleFromDir,
  loadWaystoneBricksFromFile,
  resolveDefaultLeagueFromMetaDir,
  type SsotFixtureFile,
} from "./ssot_loaders.js";
export { buildVersionStamp } from "./version_stamp.js";
export {
  type AnalyzerWorker,
  createInMemorySlotHistory,
  createTransportWorkerAdapter,
  type InMemorySlotHistory,
  makeNoOpError,
  roundTo,
  type SlotHistoryAdapter,
} from "./worker_adapter.js";

// ============================================================================
// Core Build Inspection (`summary`, `notes`, `items`, `skills`, `tree`, `config`)
// ============================================================================

export {
  buildSummary,
  extractBuildNotes,
  inspectAllocatedTree,
  inspectBaseline,
  inspectBuildConfig,
  inspectEquippedItems,
  inspectSkillGroups,
} from "./inspect.js";

// ============================================================================
// Deep Audit, 4-Dim Dehydration, #36, #19, #15 & `diagnose`
// ============================================================================

export { diagnoseBuild, runDeepAudit } from "./audit/deep_audit.js";
export {
  auditCampaignQuestRewards,
  auditLineageSupportConflicts,
} from "./audit/l2_quest_lineage.js";
export {
  auditIncursionLimbs,
  compareIncursionLimbs,
  detectQualityBreakpoints,
  evaluateManaSustainabilityCurve,
} from "./audit/mana_limbs.js";
export { probeAndTriageRedText, triageRedTextProbe } from "./audit/red_text.js";
export {
  appendRedTextGateWarningIfNeeded,
  clearSlotRedTextGate,
  ensureSlotRedTextGate,
  markSlotRedTextProbeDegraded,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  RED_TEXT_PROBE_DEGRADED_WARNING,
  type RedTextGateSlotState,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
  resolveSlotRedTextGateWarning,
  updateSlotRedTextGate,
} from "./audit/red_text_gate.js";
export { detectWorkerResOverrideLines } from "./audit/res_override.js";
export {
  auditDirtyConfigAttribution,
  auditPaddingEhpSupports,
  evaluateResistancesCapOvercap,
  PADDING_EHP_SUPPORT_GEMS,
} from "./audit/rules.js";

// ============================================================================
// 5-Dim Compare, Tree Diff, Unique Ranker, #37 Ablation & Live Rune/Instill Eval
// ============================================================================

export {
  type BuildSourceResolver,
  compareBuilds,
  diffBuilds,
  diffBuildXmls,
  type ResolvedBuildSource,
} from "./compare/compare.js";
export { computeTreeDiff } from "./compare/tree_diff.js";
export {
  ablateItemAffixes,
  generateItemAblationVariants,
  rankUniquesForBuild,
} from "./eval/items_eval.js";
export {
  evaluateInstillsLive,
  evaluateRunesLive,
  parseTooltipMetricDelta,
} from "./eval/live_eval.js";

// ============================================================================
// CoW `what-if` (`equip | tree | skill | config | apply`) + #TG-TS3 `POE2-NO-OP`
// ============================================================================

export {
  parseConfigValue,
  runWhatIf,
  runWhatIfVariants,
  whatIfApply,
  whatIfConfig,
  whatIfEquip,
  whatIfSkill,
  whatIfTree,
} from "./what_if/what_if.js";

// ============================================================================
// #14 Anti-1.0 Special Jewel Radar & #23/#18 Buy-vs-Craft / Craft For-Slot
// ============================================================================

export {
  type BuyVsCraftOrchestratorReport,
  type CraftBaseQuoteRarity,
  type CraftForSlotReport,
  type CraftSlotCandidateBundle,
  optimizeCraftForSlot,
  orchestrateBuyVsCraft,
  type SecurableMarketPricer,
  type SecurablePriceQuote,
  type SecurableQuoteFlexGroup,
  type SecurableQuoteRequest,
} from "./craft_orchestrator.js";
export {
  orchestrateCraftV2,
  type V1ComparisonSnapshot,
} from "./craft_v2_orchestrator.js";
export {
  computeShortestPathHops,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  JEWEL_RADIUS_SIZES,
  type JewelTradeQueryDescriptor,
  parseTreeTopologyFromLua,
  SPECIAL_JEWEL_FAMILIES,
  type SpecialJewelFamily,
  scanSpecialJewelRadar,
} from "./jewel/radar.js";
export { topologyToTreeGraph } from "./jewel/solver_graph.js";
