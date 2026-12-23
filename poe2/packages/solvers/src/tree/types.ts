// SPDX-License-Identifier: GPL-3.0-only
import type { NodeUnlockConstraint, NodeUnlockContext } from "@pob4agents/game-data";
import type {
  TreeRouteConflictEntry,
  TreeRouteIneligibleEntry,
  TreeRouteOverCapEntry,
  TreeRouteValidationResult,
} from "@pob4agents/schema";
import type { ResistancePolicy, StatSnapshot } from "../rebalance/types.js";

export const DEFAULT_PRUNE_MAX_CLUSTER_SIZE = 14;
export const MAX_PRUNE_CLUSTER_SIZE = 24;
export const DEFAULT_PRUNE_EVAL_CAP = 128;

export type PassiveNodeKind =
  | "small"
  | "notable"
  | "keystone"
  | "mastery"
  | "jewel"
  | "start"
  | "ascendancy"
  | "ascendancyStart";

export type WeaponSetAllocMode = 0 | 1 | 2 | 3;

export interface TreeNode {
  readonly id: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly kind: PassiveNodeKind;
  readonly isAscendancy: boolean;
  readonly ascendancyName?: string | undefined;
  readonly isClassStart: boolean;
  readonly isAscendancyStart: boolean;
  readonly isJewelSocket: boolean;
  readonly containJewelSocket?: boolean | undefined;
  readonly isMultipleChoice?: boolean | undefined;
  readonly isMultipleChoiceOption?: boolean | undefined;
  readonly isMultipleChoiceVariant?: boolean | undefined;
  readonly isBlighted?: boolean | undefined;
  readonly isMastery?: boolean | undefined;
  readonly isFreeAllocate?: boolean | undefined;
  readonly isQuestReward?: boolean | undefined;
  readonly isOnlyWeaponSet?: boolean | undefined;
  readonly isHideConnection?: boolean | undefined;
  readonly groupId: number;
  readonly stats: readonly string[];
  readonly neighbors: readonly number[];
  readonly disallowWeaponSet?: boolean | undefined;
  readonly unlockConstraint?: NodeUnlockConstraint | undefined;
}

export interface TreeGraph {
  readonly nodes: ReadonlyMap<number, TreeNode>;
  readonly classStartIds: ReadonlySet<number>;
  readonly ascendancyStartIds: ReadonlySet<number>;
  readonly goldRespecPrices: readonly number[];
  readonly entwinedRealitiesRadius?: number | undefined;
}

export interface GoldRespecBreakdown {
  readonly normalCount: number;
  readonly ascendancyCount: number;
  readonly skippedStartCount: number;
  readonly unitGold: number;
  readonly totalGold: number;
}

export interface WheelRankItem {
  readonly wheelId: string;
  readonly groupId: number;
  readonly notableIds: readonly number[];
  readonly notableNames: readonly string[];
  readonly notableNamesZh?: readonly string[] | undefined;
  readonly pathNodeIds: readonly number[];
  readonly pointsNeeded: number;
  readonly metricName: string;
  readonly totalMetricGain: number;
  readonly gainPerPoint: number;
}

export interface PruneCandidate {
  readonly nodeId: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly kind: PassiveNodeKind;
  readonly isAscendancy: boolean;
  readonly removedClusterIds: readonly number[];
  readonly pointsFreed: number;
  readonly metricName: string;
  readonly metricLoss: number;
  readonly lossPerPoint: number;
  readonly goldRespecCost: number;
}

export type PrunableBranchKind = "empty_socket" | "wheel" | "wheel_spur" | "twig" | "leaf";

export interface PrunableBranch {
  readonly key: string;
  readonly anchorNodeId: number;
  readonly nodeIds: readonly number[];
  readonly pointsFreed: number;
  readonly kind: PrunableBranchKind;
  readonly label: string;
  readonly labelZh?: string | undefined;
  readonly notableNames: readonly string[];
  readonly notableNamesZh?: readonly string[] | undefined;
  readonly includesEmptySocketIds: readonly number[];
  readonly includesOccupiedSocketIds: readonly number[];
  readonly lockedBridgeNodeIds?: readonly number[] | undefined;
  readonly goldRespecCost: number;
}

export type PruneProtectionReason =
  | "attr"
  | "defense"
  | "spirit"
  | "reservation"
  | "dps"
  | "bridge"
  | "jewel"
  | "red_text"
  | "weapon_set";

export interface PruneGuardrailResult {
  readonly safe: boolean;
  readonly violations: readonly string[];
  readonly protectionReasons: readonly PruneProtectionReason[];
  readonly protectionTag?: string | undefined;
}

export type PrunePriorityTier =
  | "empty_socket"
  | "dead_twig"
  | "low_roi_detour"
  | "low_impact"
  | "protected";

export interface ParentProtectedClusterNote {
  readonly rootNodeId: number;
  readonly rootName: string;
  readonly rootNameZh?: string | undefined;
  readonly pointsFreed: number;
  readonly blockedBy: readonly string[];
}

export interface EvaluatedPruneBranch extends PrunableBranch {
  readonly dpsKey: string;
  readonly dpsDelta: number;
  readonly dpsPct: number;
  readonly dpsPctPerPt: number;
  readonly ehpDelta: number;
  readonly ehpPct: number;
  readonly ehpPctPerPt: number;
  readonly spiritUnreservedDelta: number;
  readonly priorityTier: PrunePriorityTier;
  readonly guardrails: PruneGuardrailResult;
  readonly parentProtectedCluster?: ParentProtectedClusterNote | undefined;
}

export interface SteinerPathExtraOptions {
  readonly forbidNodeIds?: ReadonlySet<number> | undefined;
  readonly weaponSetEligibleOnly?: boolean | undefined;
  readonly entwinedJumpTargets?: ReadonlySet<number> | undefined;
}

export interface SteinerPathResult {
  readonly ok: true;
  readonly targetNodeIds: readonly number[];
  readonly connectedTargets: readonly number[];
  readonly unreachableTargets: readonly number[];
  readonly addedNodeIds: readonly number[];
  readonly totalPoints: number;
  readonly algorithm: "exact_dreyfus_wagner" | "metric_closure_mst";
}

export interface TreeRouteValidateInput {
  readonly graph: TreeGraph;
  readonly rootIds: readonly number[];
  readonly ascendancyName?: string | undefined;
  readonly ascendancyRootIds?: readonly number[] | undefined;
  readonly shared: readonly number[];
  readonly ws1?: readonly number[] | undefined;
  readonly ws2?: readonly number[] | undefined;
  readonly ws3?: readonly number[] | undefined;
  readonly forbidNodeIds?: readonly number[] | undefined;
  readonly wsCap: number;
  readonly unlockContext?: NodeUnlockContext | undefined;
}

export interface TreeRouteSolveInput {
  readonly graph: TreeGraph;
  readonly rootIds: readonly number[];
  readonly ascendancyName?: string | undefined;
  readonly ascendancyRootIds?: readonly number[] | undefined;
  readonly sharedTargets: readonly number[];
  readonly ws1Targets?: readonly number[] | undefined;
  readonly ws2Targets?: readonly number[] | undefined;
  readonly ws3Targets?: readonly number[] | undefined;
  readonly forbidNodeIds?: readonly number[] | undefined;
  readonly wsCap: number;
  readonly autoPromoteBridges?: boolean | undefined;
  readonly unlockContext?: NodeUnlockContext | undefined;
}

export interface TreeRoutePointSummary {
  readonly sharedPoints: number;
  readonly ascendancyPoints: number;
  readonly ws1Points: number;
  readonly ws2Points: number;
  readonly ws3Points: number;
  readonly totalPassivePoints: number;
  readonly wsCap: number;
  readonly weaponSetCount: 2 | 3;
}

export interface TreeRouteUnreachableSummary {
  readonly shared: readonly number[];
  readonly ws1: readonly number[];
  readonly ws2: readonly number[];
  readonly ws3: readonly number[];
}

export interface TreeRouteSolveResult {
  readonly ok: boolean;
  readonly shared: readonly number[];
  readonly ws1: readonly number[];
  readonly ws2: readonly number[];
  readonly ws3: readonly number[];
  readonly allAllocated: readonly number[];
  readonly points: TreeRoutePointSummary;
  readonly unknownNodeIds: readonly number[];
  readonly unreachable: TreeRouteUnreachableSummary;
  readonly conflicts: readonly TreeRouteConflictEntry[];
  readonly ineligible: readonly TreeRouteIneligibleEntry[];
  readonly overCap: readonly TreeRouteOverCapEntry[];
  readonly bridgeCandidates: readonly number[];
  readonly promotedBridges: readonly number[];
  readonly validation: TreeRouteValidationResult;
}

export interface WeaponSetCandidateNode {
  readonly nodeId: number;
  readonly preferredSet: 1 | 2 | 3;
  readonly metricGain: number;
  readonly metricName: string;
  readonly roleTag?: string | undefined;
  readonly reason?: string | undefined;
  readonly dpsPct?: number | undefined;
  readonly ehpPct?: number | undefined;
}

export interface WeaponSetBudgetSummary {
  readonly set: 1 | 2 | 3;
  readonly used: number;
  readonly max: number;
  readonly totalGain: number;
  readonly connected: boolean;
  readonly nodeIds: readonly number[];
  readonly role?: string | undefined;
}

export interface WeaponSetAssignedNode {
  readonly nodeId: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly weaponSet: 1 | 2 | 3;
  readonly pointsCost: number;
  readonly pathNodeIds: readonly number[];
  readonly metricGain: number;
  readonly metricName: string;
  readonly dpsPct?: number | undefined;
  readonly ehpPct?: number | undefined;
  readonly reason?: string | undefined;
}

export interface WeaponSetPlanInput {
  readonly graph: TreeGraph;
  readonly sharedNodeIds: readonly number[];
  readonly currentWs1NodeIds?: readonly number[] | undefined;
  readonly currentWs2NodeIds?: readonly number[] | undefined;
  readonly currentWs3NodeIds?: readonly number[] | undefined;
  readonly candidates: readonly WeaponSetCandidateNode[];
  readonly characterLevel: number;
  readonly maxWeaponSetPoints?: number | undefined;
  readonly weaponSetCount?: 2 | 3 | undefined;
  readonly setRoles?: Readonly<Record<number, string>> | undefined;
  readonly unlockContext?: NodeUnlockContext | undefined;
}

export interface WeaponSetPlanResult {
  readonly ok: true;
  readonly weaponSetCount: 2 | 3;
  readonly maxWeaponSetPoints: number;
  readonly sharedNodeIds: readonly number[];
  readonly ws1NodeIds: readonly number[];
  readonly ws2NodeIds: readonly number[];
  readonly ws3NodeIds?: readonly number[] | undefined;
  readonly allocModes: Readonly<Record<number, WeaponSetAllocMode>>;
  readonly ws1PointsUsed: number;
  readonly ws2PointsUsed: number;
  readonly ws3PointsUsed?: number | undefined;
  readonly ws1TotalGain: number;
  readonly ws2TotalGain: number;
  readonly ws3TotalGain?: number | undefined;
  readonly ws1Connected: boolean;
  readonly ws2Connected: boolean;
  readonly ws3Connected?: boolean | undefined;
  readonly weaponSets: readonly WeaponSetBudgetSummary[];
  readonly assignments: readonly WeaponSetAssignedNode[];
  readonly respecGoldCost: number;
  readonly rejectedNodeIds: readonly number[];
  readonly warnings: readonly string[];
}

export interface WeaponSwapGapFinding {
  readonly severity: "critical" | "warning";
  readonly code:
    | "SWAP_RESISTANCE_CAP_DROP"
    | "SWAP_RESISTANCE_OVERCAP_DROP"
    | "SWAP_CHAOS_RES_DROP"
    | "SWAP_ATTRIBUTE_SHORTFALL"
    | "SWAP_SPIRIT_OVER_RESERVED"
    | "SWAP_EHP_DROP";
  readonly message: string;
}

export interface WeaponSwapSurvivalAudit {
  readonly ok: true;
  readonly policy: ResistancePolicy;
  readonly swapSafe: boolean;
  readonly overcapTargetPct: number;
  readonly chaosFloorPct: number;
  readonly ehpDropPct: number;
  readonly findings: readonly WeaponSwapGapFinding[];
  readonly ws1Summary: {
    readonly spiritUnreserved: number;
    readonly totalEhp: number;
  };
  readonly ws2Summary: {
    readonly spiritUnreserved: number;
    readonly totalEhp: number;
  };
}

export interface WeaponSwapAuditOptions {
  readonly ws1: StatSnapshot;
  readonly ws2: StatSnapshot;
  readonly overcapTargetPct?: number | undefined;
  readonly chaosFloorPct?: number | undefined;
  readonly maxAcceptableEhpDropPct?: number | undefined;
}
