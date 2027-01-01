// SPDX-License-Identifier: GPL-3.0-only
import { AppError, err, ok, type Result } from "@pob4agents/core";
import { reconstructRelicPlacements, solveRelicPool } from "./relic/exact_cover.js";
import type { RelicPackRequest, RelicPlacement, RelicSolver } from "./types.js";

export {
  type BlueflameEvent,
  type BlueflameRules,
  type DischargeDamage,
  type DischargeSpend,
  dischargeDamage,
  estimateDischargeHit,
  replayBlueflame,
} from "./blueflame.js";
export {
  type DualDischargeEvent,
  type DualDischargeOptions,
  estimateDualDischarge,
} from "./dual-discharge.js";
export {
  type EarthshatterDpsEstimate,
  type EarthshatterDpsInput,
  estimateEarthshatterDps,
} from "./earthshatter.js";
export {
  applyInjectAllocatesToXml,
  detectKnownTriggerSkillFromText,
  type ExtremeCandidateInput,
  type ExtremeCandidateMutation,
  type ExtremeVetoContext,
  evaluateTriggerModel,
  hasTriggerSkillAssociation,
  insertSupportGemIntoSkillGroupXml,
  inspectXmlHygiene,
  MAX_SUPPORTS_PER_ACTIVE_GROUP,
  type NegativeEnemyEleResists,
  type ParsedXmlHygieneSummary,
  POE2_ASCENDANCY_LOCK_RULES,
  POE2_POOL_EXCLUSION_RULES,
  parseInjectAllocatesSpecs,
  replaceSupportGemInSkillGroupXml,
  resolveKnownMinUseTime,
  resolveTargetTiers,
  selectTierStackingCandidates,
  type TierSelectionResult,
  updateBuildMainSocketGroupXml,
} from "./extreme/index.js";
export { solveFixGaps } from "./rebalance/fix_gaps.js";
export { statSnapshotFromPobStats, stripReplaceableRunesFromItemRaw } from "./rebalance/net_gap.js";
export { inspectAugmentSideEffects } from "./rebalance/rune_effects.js";
export {
  buildDeficitOptionsFromReservations,
  buildOfflineSpiritPackOptions,
  CAMPAIGN_SPIRIT_QUESTS,
  filterCompatibleSpiritOptions,
  type SpiritQuestAbi,
  solveDeficitKnapsack,
  solveForwardSpiritKnapsack,
  solveSpiritPlan,
} from "./rebalance/spirit.js";
export {
  type CurrentSpiritReservation,
  classifySpiritOverloadContext,
  type DuplicateSpiritGroupHint,
  detectDuplicateFreeSpiritGroups,
  parseEngineSpiritReservations,
  type WeaponSetSpiritSnapshot,
} from "./rebalance/spirit_breakdown.js";
export {
  classifyMainSkillDamageStyle,
  type SpiritCompatibilityContext,
} from "./rebalance/spirit_compat.js";
export {
  buildStage5Fallback,
  POE2_CATALYSTS,
  solveAttributeRespec,
  solveCatalystUpgrades,
} from "./rebalance/step_attributes_catalysts.js";

export {
  type AttributeKey,
  type AttributeNodeInfo,
  allHardFloorsMet,
  auditResistances,
  type EquippedSlotAudit,
  effectiveAttrDeficits,
  type FixGapsReport,
  RESISTANCE_POLICY,
  type ResistanceElementAudit,
  type ResistancePolicy,
  resistanceHardDeficits,
  resistanceOvercapNeeds,
  type SpiritKnapsackPlan,
  type SpiritOption,
  type StatSnapshot,
  spiritDeficit,
} from "./rebalance/types.js";
export { gteIntRegex, lteIntRegex, runeCount } from "./regex/compressor.js";
export {
  MAX_REGEX_CHARS,
  parseWaystoneBricksDoc,
  type RegexNumericFilters,
  type StarterCurrency,
  type TabletRegexPreset,
  type WaystoneBrickEntry,
  type WaystoneBricksDoc,
} from "./regex/types.js";
export {
  compileStarterVendorRegex,
  compileTabletRegex,
  compileWaystoneRegex,
  deriveWaystoneBricksForBuild,
  listWaystoneBricks,
  resolveWaystoneBrickKey,
} from "./regex/waystone.js";

export {
  buildRelicTradeQuery,
  parseRelicShapeKey,
  parseRelicStatFilter,
  validateRelicAffixes,
} from "./relic/affix_and_trade.js";
export { reconstructRelicPlacements, solveRelicPool } from "./relic/exact_cover.js";
export {
  parseRelicPoolDoc,
  RELIC_R10_DISCLOSURE,
  type RelicPoolDoc,
  type RelicShapeKey,
} from "./relic/types.js";

export {
  type InstillRecipe,
  lookupInstillByRecipe,
  lookupRune,
  parseRuneInstillCatalog,
  type RuneEntry,
  type RuneInstillCatalog,
  type SpiritSupportEntry,
  searchInstills,
} from "./rune/catalog.js";
export { resolveDefaultSlotForItemType } from "./rune/item_types.js";
export {
  checkSocketableLimitConflict,
  getSocketableLimitInfo,
  isLimitOneSocketable,
  remainingRunesOnTargetItem,
} from "./rune/limit_rules.js";
export {
  formatOrderedRecipe,
  isExcludedJewelEmotion,
  normalizeEmotionName,
  type PriceLookup,
  priceInstillRecipe,
  resolveRunePriceEx,
} from "./rune/pricing.js";
export {
  computeParetoFrontier,
  type ParetoRankingReport,
  type RankedCandidate,
  rankInstillationsOffline,
  rankRunesOffline,
  resolveDefaultRuneMetric,
  scoreStatLinesOffline,
} from "./rune/ranker.js";
export {
  buildSingleSocketRunePlan,
  type SingleSocketRunePlan,
} from "./rune/single_socket.js";
export {
  applyAnointToAmuletRaw,
  applyRunesToItemRaw,
  eligibleRunesForItem,
  extractExistingAnoint,
  resolveItemAugmentTypes,
  resolveRuneEffectsForItem,
  socketEffectMultiplier,
} from "./rune/socket_rules.js";
export { detectEhpMonotonicityAnomaly } from "./shared/ehp_monotonicity.js";
export {
  isRecord,
  isUnknownArray,
  parseRealm,
  type Realm,
  roundDecimals,
} from "./shared/guards.js";
export { buildCnL1DegradedNotice, inspectTablet } from "./tablet/inspect.js";
export {
  isExcludedDefaultTradeLeague,
  type ResolvedRealmMetaPair,
  resolveRealmMetaBundle,
  resolveSemanticIntent,
  selectDefaultTradeLeague,
  TABLET_SEMANTIC_INTENTS,
} from "./tablet/meta_resolver.js";
export {
  canonicalUniqueName,
  DEFAULT_TABLET_SLOTS,
  evaluateBuildWarnings,
  extractBuildStatsSnapshot,
  parseBudget,
  parseStrategy,
  planTablet,
  STRATEGY_BASES,
  TABLET_VERSION_CONFIG,
  unlockedSlotsForWaystone,
} from "./tablet/plan.js";
export {
  type BuildStatsSnapshot,
  CANONICAL_TABLET_BASES,
  type CandidateStat,
  ONE_USE_TABLET_UNIQUES,
  type OpenSlots,
  PSEUDO_USES_REMAINING_ID,
  type RawTrade2RealmDocs,
  type ReverseRollAudit,
  TABLET_STRATEGIES,
  TABLET_UNIQUE_BASE_MAP,
  type TabletBudget,
  type TabletStrategy,
  type TabletVerdict,
  TEN_USE_TABLET_UNIQUES,
  type Trade2StatFilter,
  type Trade2StatGroup,
} from "./tablet/types.js";
export {
  computeTreeHealthHints,
  computeWeaponSetSparePoints,
  type TreeHealthHints,
  type WeaponSetSparePointsSummary,
} from "./tree/health_hints.js";
export {
  buildTreeGraph,
  computeGoldRespecCost,
  pruneNodes,
  rankWheels,
  steinerShortestPath,
} from "./tree/optimizers.js";
export {
  type BuildProfileHintInput,
  buildPoe2ProxyJewelTemplate,
  inferPoe2BuildProfile,
  type Poe2BuildProfile,
  type Poe2ProxyJewelTemplate,
  type PrimaryDamageType,
} from "./tree/proxy_jewel.js";
export {
  DEFAULT_PRUNE_EVAL_CAP,
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  enumeratePrunableBranches,
  MAX_PRUNE_CLUSTER_SIZE,
  prioritizePruneBranches,
  validateProtectedNodeIds,
} from "./tree/prune.js";
export {
  evaluatePoe2PruneGuardrails,
  rankEvaluatedPruneBranches,
} from "./tree/prune_guardrails.js";
export {
  extractRedTextMechanicTags,
  findLoadBearingBridgeNodes,
} from "./tree/prune_red_text.js";
export { solveTreeRoute, validateTreeRoute } from "./tree/route.js";
export { bfsDistancesFromSources, reconstructPath } from "./tree/steiner.js";
export type {
  EvaluatedPruneBranch,
  GoldRespecBreakdown,
  PassiveNodeKind,
  PrunableBranch,
  PruneCandidate,
  SteinerPathResult,
  TreeGraph,
  TreeNode,
  WeaponSetAllocMode,
  WeaponSetCandidateNode,
  WeaponSetPlanInput,
  WeaponSetPlanResult,
  WeaponSwapAuditOptions,
  WeaponSwapGapFinding,
  WeaponSwapSurvivalAudit,
  WheelRankItem,
} from "./tree/types.js";
export {
  auditWeaponSwapSurvival,
  MANIFOLD_MASTER_NODE_ID,
  MAX_WEAPON_SET_POINTS,
  planWeaponSetAllocation,
  resolveEffectiveWeaponSetCount,
} from "./tree/weapon_set.js";
export {
  buildMinimalWheelPackages,
  classifyDistanceTier,
  computeConcreteMetricDelta,
  computeMetricScorePerPoint,
  type DistanceTier,
  type EvaluatedWheelPackage,
  evaluateJewelSocketTrafficLight,
  isSocketRegionBridge,
  type JewelSocketRoiResult,
  pruneDominatedWheelPackages,
  type WheelPackageCandidate,
} from "./tree/wheel_packages.js";
export type {
  RelicItem,
  RelicPackRequest,
  RelicPlacement,
  RelicSolveResult,
  RelicSolver,
} from "./types.js";

export function validateRelicGridDimensions(
  gridWidth: number,
  gridHeight: number,
): Result<{ readonly gridWidth: number; readonly gridHeight: number }> {
  if (!Number.isInteger(gridWidth) || !Number.isInteger(gridHeight)) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Relic grid dimensions must be positive integers",
      ),
    );
  }
  if (gridWidth <= 0 || gridHeight <= 0 || gridWidth > 16 || gridHeight > 16) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Relic grid dimensions out of range: ${gridWidth}x${gridHeight}`,
      ),
    );
  }
  return ok({ gridWidth, gridHeight });
}

export function createRelicSolver(blockedCells: readonly number[] = []): RelicSolver {
  return {
    solve(request: RelicPackRequest) {
      const dims = validateRelicGridDimensions(request.gridWidth, request.gridHeight);
      if (!dims.ok) {
        return dims;
      }
      const totalCells = request.gridWidth * request.gridHeight;
      const legalCells = Math.max(1, totalCells - blockedCells.length);
      const board = {
        rows: request.gridHeight,
        cols: request.gridWidth,
        blockedCells,
        legalCells,
      };
      const poolRelics = request.relics.map((r) => ({
        id: r.id,
        width: r.width,
        height: r.height,
        score: Math.max(0, Math.round(r.score)),
        tags: [],
      }));
      const solved = solveRelicPool({
        board,
        maxTagCaps: {},
        relics: poolRelics,
      });
      const best = solved.top5[0];
      if (best === undefined) {
        return ok({ totalScore: 0, placedCount: 0, placements: [] });
      }
      const coords = reconstructRelicPlacements(board, poolRelics, best.relicIds) ?? [];
      const placements: RelicPlacement[] = coords.map((p) => ({
        relicId: p.relicId,
        x: p.col,
        y: p.row,
        rotated: false,
      }));
      return ok({
        totalScore: best.score,
        placedCount: placements.length,
        placements,
      });
    },
  };
}
