// SPDX-License-Identifier: GPL-3.0-only
import type { TreeOptimizeMetric } from "@pob4agents/schema";
import type {
  DistanceTier,
  EvaluatedPruneBranch,
  EvaluatedWheelPackage,
  JewelSocketRoiResult,
  Poe2BuildProfile,
  Poe2ProxyJewelTemplate,
  TreeGraph,
  TreeHealthHints,
} from "@pob4agents/solvers";
import type { EquippedItemsResult } from "../inspect.js";
import type { AllocatedTreeResult } from "../inspect_tree_skills.js";
import type { RuntimeTreeTopology } from "../jewel/topology.js";
import type { VersionStampMeta } from "../version_stamp.js";

export type TreePlanMetric = TreeOptimizeMetric;

export interface GlobalPassiveTierItem {
  readonly nodeId: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly kind: "notable" | "keystone";
  readonly tier: DistanceTier;
  readonly pathDist: number;
  readonly pathIds: readonly number[];
  readonly enginePower: number;
  readonly dpsPct?: number | undefined;
  readonly dpsPctPerPt?: number | undefined;
  readonly ehpPct?: number | undefined;
  readonly ehpPctPerPt?: number | undefined;
  readonly scorePerPoint?: number | undefined;
  readonly doNotPathDirectly: boolean;
  readonly advice: string;
}

export interface TreePlanPruneSection {
  readonly maxClusterSize: number;
  readonly totalBranchesFound: number;
  readonly evaluatedCount: number;
  readonly evaluatedBranches: number;
  readonly totalEnumeratedBranches: number;
  readonly safeTotalCount: number;
  readonly protectedTotalCount: number;
  readonly safe: readonly EvaluatedPruneBranch[];
  readonly protected: readonly EvaluatedPruneBranch[];
  readonly weaponSetProtectionDegraded?: boolean | undefined;
}

export interface TreePlanGlobalSection {
  readonly scannedCount: number;
  readonly nearTotal: number;
  readonly midTotal: number;
  readonly farTotal: number;
  readonly near: readonly GlobalPassiveTierItem[];
  readonly mid: readonly GlobalPassiveTierItem[];
  readonly far: readonly GlobalPassiveTierItem[];
}

export interface TreePlanWheelsSection {
  readonly maxPoints: number;
  readonly evaluatedCount: number;
  readonly wheels: readonly EvaluatedWheelPackage[];
}

export interface TreePlanSocketsSection {
  readonly allocatedTotal: number;
  readonly allocatedOccupied: number;
  readonly allocatedEmptyIds: readonly number[];
  readonly proxyTemplate: Poe2ProxyJewelTemplate;
  readonly bestWheelScorePerPt: number;
  readonly sockets: readonly JewelSocketRoiResult[];
}

export interface TreePlanOptions {
  readonly metric?: string | undefined;
  readonly maxPoints?: number | undefined;
  readonly limit?: number | undefined;
  readonly maxClusterSize?: number | undefined;
  readonly protectedNodeIds?: readonly number[] | undefined;
  readonly engineDir?: string | undefined;
  readonly goldRespecPrices?: readonly number[] | undefined;
  readonly independentRootIds?: ReadonlySet<number> | undefined;
  readonly topologyOverride?: RuntimeTreeTopology | undefined;
  readonly graphOverride?: TreeGraph | undefined;
  readonly treeStateOverride?: AllocatedTreeResult | undefined;
  readonly buildInfoOverride?: Readonly<Record<string, unknown>> | undefined;
  readonly itemsOverride?: EquippedItemsResult | null | undefined;
}

export interface TreePlanResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly mode: "plan";
  readonly topologySource: RuntimeTreeTopology["source"];
  readonly characterLevel: number;
  readonly metric: TreePlanMetric;
  readonly dpsKey: string;
  readonly baseDps: number;
  readonly baseEhp: number;
  readonly allocatedCount: number;
  readonly buildProfile: Poe2BuildProfile;
  readonly healthHints: TreeHealthHints;
  readonly prune: TreePlanPruneSection;
  readonly globalPassives: TreePlanGlobalSection;
  readonly wheels: TreePlanWheelsSection;
  readonly jewelSockets: TreePlanSocketsSection;
  readonly warnings?: readonly string[] | undefined;
}

export interface LiveRankWheelsOptions {
  readonly metric?: string | undefined;
  readonly maxPoints?: number | undefined;
  readonly limit?: number | undefined;
  readonly engineDir?: string | undefined;
  readonly goldRespecPrices?: readonly number[] | undefined;
  readonly topologyOverride?: RuntimeTreeTopology | undefined;
  readonly graphOverride?: TreeGraph | undefined;
  readonly treeStateOverride?: AllocatedTreeResult | undefined;
}

export interface LiveRankWheelsResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly mode: "rank-wheels";
  readonly topologySource: RuntimeTreeTopology["source"];
  readonly metric: TreePlanMetric;
  readonly dpsKey: string;
  readonly allocatedCount: number;
  readonly evaluatedCount: number;
  readonly wheels: readonly EvaluatedWheelPackage[];
  readonly warnings?: readonly string[] | undefined;
}
