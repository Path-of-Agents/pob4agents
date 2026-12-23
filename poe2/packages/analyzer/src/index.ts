// SPDX-License-Identifier: GPL-3.0-only
// ============================================================================
// Worker Adapter & Version Stamp
// ============================================================================

export {
  createBridgeClientWorkerAdapter,
  createBuildSourceResolver,
  type ExportBuildFromWorkerOptions,
  type ExportedBuildData,
  ensureCodeAndXml,
  exportBuildFromWorker,
  extractNotesFromXmlFallback,
  parseBuildInfoFromXml,
  resolveFullPoe2BuildSource,
} from "./bridge_adapter.js";
export {
  augmentPostLoadFixups,
  type BridgeLoadClient,
  type BridgeLoadWithFixupsResult,
  buildLoadFixupExtras,
  computeTreeDisconnectedFixup,
  detectNonShamanBondedFromXml,
  mergeUniqueWarnings,
  runBridgeLoadWithFixups,
} from "./load_fixups.js";
export {
  cxToCraftPriceBook,
  loadCraftEngineFromDir,
  loadCraftJackpotWhitelistFromFile,
  loadRelicPoolFromFile,
  loadRuneInstillCatalogFromDir,
  loadTrade2MetaBundleFromDir,
  loadWaystoneBricksFromFile,
  resolveDefaultLeagueFromMetaDir,
  WAYSTONE_BRICKS_FILE_HINT,
} from "./ssot_loaders.js";
export { buildVersionStamp, TARGET_GAME_PATCH } from "./version_stamp.js";
export {
  type AnalyzerWorker,
  createInMemorySlotHistory,
  createTransportWorkerAdapter,
  makeNoOpError,
  roundTo,
  type SlotHistoryAdapter,
} from "./worker_adapter.js";

// ============================================================================
// Core Build Inspection (`summary`, `notes`, `items`, `skills`, `tree`, `config`, `sets`)
// ============================================================================

export {
  type BuildSetsResult,
  type EvaluateSetSwitchOptions,
  evaluateSetSwitch,
  inspectBuildSets,
  type SetSwitchResult,
  type SetSwitchTargetSpec,
} from "./build_sets.js";
export { formatExtremeMarkdownReport, runExtremePipeline } from "./extreme/index.js";
export {
  type BuildConfigResult,
  buildSummary,
  type EquippedItemsResult,
  extractBuildNotes,
  type InspectItemsOptions,
  inspectBaseline,
  inspectBuildConfig,
  inspectEquippedItems,
} from "./inspect.js";
export {
  type ResolveActiveSkillsOptions,
  resolveActiveSkillDetails,
} from "./inspect_active_skills.js";
export {
  type AllocatedQualitySourceNode,
  resolveAllocatedTreeHighlights,
} from "./inspect_details.js";
export {
  type AllocatedTreeResult,
  type InspectSkillsOptions,
  type InspectTreeOptions,
  inspectAllocatedTree,
  inspectSkillGroups,
  type SkillGroupsResult,
} from "./inspect_tree_skills.js";

// ============================================================================
// Deep Audit, 4-Dim Dehydration, #36, #19, #15 & `diagnose`
// ============================================================================

export { auditBuildAffinities } from "./audit/affinity_audit.js";
export {
  loadConfigOptionsFromEngine,
  type NativeConfigOptionMeta,
  parseConfigOptionsLuaText,
} from "./audit/config_options.js";
export { diagnoseBuild, runDeepAudit } from "./audit/deep_audit.js";
export { parseDiagnoseIncludeSections } from "./audit/intake_sections.js";
export {
  buildCompactIntakePayload,
  compactPinnedIntakeWarning,
  prioritizeIntakeWarnings,
} from "./audit/intake_triage.js";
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
export {
  probeAndTriageRedText,
  triageRedTextProbe,
  triageRedTextWithCookbook,
} from "./audit/red_text.js";
export {
  appendRedTextGateWarningIfNeeded,
  buildRedTextGateRequiredError,
  clearSlotRedTextGate,
  enforceSlotRedTextGate,
  ensureSlotRedTextGate,
  evaluateRedTextGate,
  markSlotRedTextProbeDegraded,
  NEEDS_IN_GAME_CHECK_TAG,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  RED_TEXT_PROBE_DEGRADED_WARNING,
  type RedTextGateDecision,
  type RedTextGateSlotState,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
  stampRedTextGateDecision,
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
  compareBuilds,
  diffBuilds,
  diffBuildXmls,
  type ResolvedBuildSource,
} from "./compare/compare.js";
export {
  computeConfigNormalization,
  extractStrippedConfigDiffs,
} from "./compare/compare_normalize.js";
export { computeComparePrereqDiff } from "./compare/compare_prereqs.js";
export {
  evaluateCompareSlotGaps,
  rankCompareSlotGaps,
} from "./compare/compare_slots.js";
export {
  buildCompareSlotPlan,
  classifyWeaponHandKind,
  computeFallbackUnmetRequirements,
  parseActiveItemSetSnapshot,
  parseItemTextRequirements,
} from "./compare/compare_slots_plan.js";
export { computeTreeDiff } from "./compare/tree_diff.js";
export {
  ablateItemAffixes,
  generateItemAblationVariants,
  rankUniquesForBuild,
} from "./eval/items_eval.js";
export { evaluateRunesLive, parseTooltipMetricDelta } from "./eval/live_eval.js";
export { evaluateInstillsLive } from "./eval/live_instill_eval.js";

// ============================================================================
// CoW `what-if` (`equip | tree | skill | config | apply`) + #TG-TS3 `POE2-NO-OP`
// ============================================================================

export {
  parseKeyValueConfigOverrides,
  type ShadowConfigOverrides,
  validateConfigOverridesRecord,
  withShadowConfigOverrides,
} from "./what_if/config_overrides.js";
export type { WhatIfMutationSpec } from "./what_if/spec.js";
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
// `verify --expect up|down|flat` expectation maths (pure)
// ============================================================================

export {
  DEFAULT_FLAT_TOLERANCE,
  type ExpectationInput,
  type ExpectationOptions,
  type ExpectationOutcome,
  evaluateExpectation,
  PRIMARY_METRIC_ORDER,
  parseExpectation,
  resolveVerifyMetric,
  selectPrimaryMetric,
  type VerifyExpectation,
} from "./verify/expectation.js";

// ============================================================================
// `ablate` — rank what the build loses without each contribution
// ============================================================================

export {
  ABLATE_KINDS,
  type AblateCandidate,
  type AblateKind,
  type AblateMetric,
  type AblateState,
  capCandidates,
  collectCandidates,
  configCandidates,
  gemCandidates,
  isAblateKind,
  isAblateMetric,
  itemCandidates,
  nodeCandidates,
} from "./ablate/candidates.js";
export {
  ABLATE_SKIP_RATIO_LIMIT,
  type AblateOptions,
  type AblateReport,
  runAblate,
} from "./ablate/index.js";
export {
  type AblateCoverage,
  type AblateMeasurement,
  type AblatePair,
  type AblateRow,
  coverageOf,
  DPS_METRIC_KEYS,
  EHP_METRIC_KEYS,
  type HonestyFlags,
  honestyFlags,
  pairCombinations,
  pairInteractions,
  rankMeasurements,
  readDpsDelta,
  readEhpDelta,
} from "./ablate/rank.js";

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
  CONTROLLED_METAMORPHOSIS_RING_TIERS,
  type ControlledMetamorphosisRingTier,
  collectLockedTopologyNodeIds,
  computeShortestPathHops,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  JEWEL_RADIUS_SIZES,
  type JewelTradeQueryDescriptor,
  normalizeJewelRadiusTierKey,
  parseJewelRadiiFromLua,
  parseTreeTopologyFromLua,
  type RuntimeTreeTopology,
  resolveJewelRadius,
  SPECIAL_JEWEL_FAMILIES,
  type SpecialJewelFamily,
  scanSpecialJewelRadar,
} from "./jewel/radar.js";
export { topologyToTreeGraph } from "./jewel/solver_graph.js";
export { rankBuildSupports } from "./supports/rank_supports.js";
export type { RankSupportsMetric } from "./supports/rank_supports_types.js";
export {
  loadOfflineRoutingTree,
  type OfflineRoutingTree,
  resolveOfflineClassAndCap,
  resolveOfflineGraphForClass,
} from "./tree/offline_graph.js";
export { buildTreePlan, rankTreeWheelsLive } from "./tree/plan.js";
export {
  detectSocketOccupancyFromItems,
  extractJewelSlotNodeId,
  normalizeTreeOptimizeMetric,
  resolveNodePowerStatsForMetric,
} from "./tree/plan_helpers.js";
export {
  evaluatePruneBranchesLive,
  preparePruneBranchInventory,
} from "./tree/prune_pipeline.js";
export { applyTreeSpecsToBuildXml, renderSpecXmlSnippet } from "./xml_tree_spec.js";
export {
  buildPoe2DbWeaponSet3Warning,
  inspectBuildXmlWeaponSets,
  parseWeaponSetIndex,
  stripWeaponSetFromBuildXml,
  type WeaponSetIndex,
} from "./xml_weapon_set.js";

// ============================================================================
// Universal Passive Tree Visualization & Offline PoE2DB Degradation (Wave V0)
// ============================================================================

export {
  buildTreeScene,
  type ControlledMetamorphosisOverlay,
  type ControlledMetamorphosisOverlayInput,
  type DecodedPoe2DbTreeUrl,
  decodePoe2DbTreeUrl,
  describeNodeAnchor,
  describeNodeAnchors,
  encodePoe2DbTreeUrl,
  type FromNothingOverlay,
  type FromNothingOverlayInput,
  type IsolatedStarOverlay,
  type IsolatedStarOverlayInput,
  type LoadTreeVizBaseMapOptions,
  loadTreeVizBaseMap,
  loadTreeVizCnDictionary,
  type NodeAnchorInfo,
  type Poe2DbLocale,
  type Poe2DbTreeUrlInput,
  type Poe2DbTreeUrlResult,
  type Poe2DbVisualFeature,
  type RadiusCircleJewelOverlay,
  type RadiusCircleJewelOverlayInput,
  type RenderHtmlOptions,
  type RenderHtmlResult,
  type RenderSvgOptions,
  type RenderSvgResult,
  renderTreeSceneHtml,
  renderTreeSceneSvg,
  type TreeAttrOverrideKind,
  type TreeCallout,
  type TreeDiffOverlay,
  type TreeJewelOverlapHotspot,
  type TreeJewelOverlay,
  type TreeJewelOverlayInput,
  type TreePathHighlight,
  type TreeScene,
  type TreeSceneInput,
  type TreeSceneTab,
  type TreeSceneTabInput,
  type TreeVizArc,
  type TreeVizAscendancyIsland,
  type TreeVizBaseMap,
  type TreeVizCnDictionary,
  type TreeVizCnL10nOptions,
  type TreeVizEdge,
  type TreeVizNode,
  type TreeVizNodeKind,
  type TreeVizViewportBounds,
  type TreeWeaponSetAllocations,
  UNDYING_HATE_R01_DISCLAIMER,
  type UndyingHateOverlay,
  type UndyingHateOverlayInput,
} from "./tree_viz/index.js";
