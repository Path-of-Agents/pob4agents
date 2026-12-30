// SPDX-License-Identifier: GPL-3.0-only
import type { JewelRadiusTier } from "@pob4agents/schema";
import type { ControlledMetamorphosisRingTier } from "../jewel/radii.js";

export const MAX_SCENE_TITLE_CHARS = 120;
export const MAX_CALLOUT_TEXT_CHARS = 80;
export const MAX_CALLOUT_COUNT = 64;
export const MAX_TREE_VIZ_TABS = 16;

/** Main passive tree radial boundary in PoE2 1.0 (ascendancy islands sit at r in [14510, 17080]). */
export const MAIN_TREE_MAX_RADIUS = 13_461;

export const MAIN_TREE_DEFAULT_BOUNDS: TreeVizViewportBounds = {
  minX: -13_200,
  maxX: 13_200,
  minY: -13_200,
  maxY: 13_200,
} as const;

export const UNDYING_HATE_R01_DISCLAIMER =
  "R-01: Undying Hate / Timeless Jewel 仅绘制影响半径，绝不编造未校验种子词缀；具体种子改造须由实时 PoB2 引擎计算。" as const;

export interface TreeVizViewportBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface TreeVizArc {
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
}

export interface TreeVizEdge {
  /** Directed start node ID matching `tree.lua` declaration order so positive/negative orbit sign stays exact. */
  readonly from: number;
  readonly to: number;
  readonly orbit: number;
  readonly arc?: TreeVizArc | undefined;
}

export type TreeVizNodeKind =
  "classStart" | "ascendancyStart" | "keystone" | "notable" | "jewelSocket" | "mastery" | "small";

export interface TreeVizNode {
  readonly nodeId: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly stats: readonly string[];
  readonly x: number;
  readonly y: number;
  readonly kind: TreeVizNodeKind;
  readonly groupId: number;
  readonly orbit?: number | undefined;
  readonly isAscendancy: boolean;
  readonly ascendancyName?: string | undefined;
  readonly isSwitchable?: boolean | undefined;
  readonly isQuestReward?: boolean | undefined;
  readonly isOnlyWeaponSet?: boolean | undefined;
  readonly containJewelSocket?: boolean | undefined;
  readonly isAttribute?: boolean | undefined;
  readonly isMultipleChoiceVariant?: boolean | undefined;
  readonly isBlighted?: boolean | undefined;
  readonly isHideConnection?: boolean | undefined;
  readonly classStartFor?: readonly string[] | undefined;
  readonly neighbors: readonly number[];
}

export interface TreeVizAscendancyIsland {
  readonly ascendancyName: string;
  readonly ascendancyNameZh?: string | undefined;
  readonly bounds: TreeVizViewportBounds;
  readonly nodeIds: readonly number[];
  readonly edges: readonly TreeVizEdge[];
}

export interface TreeVizBaseMap {
  readonly treeVersion: string;
  readonly source: "bundled_tree_1_0" | "engine_tree_lua" | "lua_text";
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly nodes: ReadonlyMap<number, TreeVizNode>;
  readonly groups: ReadonlyMap<number, { readonly x: number; readonly y: number }>;
  readonly mainNodeIds: readonly number[];
  readonly mainEdges: readonly TreeVizEdge[];
  readonly ascendancyIslands: ReadonlyMap<string, TreeVizAscendancyIsland>;
  readonly mainBounds: TreeVizViewportBounds;
  readonly jewelRadii: readonly JewelRadiusTier[];
  readonly maxJewelRadius: number;
  readonly orbitRadii: readonly number[];
  readonly classStartNodeIds: readonly number[];
  readonly keystoneIds: readonly number[];
  readonly jewelSocketIds: readonly number[];
}

export interface TreeDiffOverlay {
  readonly added: readonly number[];
  readonly removed: readonly number[];
  readonly kept: readonly number[];
}

export interface TreeWeaponSetAllocations {
  readonly ws1: readonly number[];
  readonly ws2: readonly number[];
  readonly ws3: readonly number[];
}

export type TreeAttrOverrideKind = "str" | "dex" | "int";

export interface ControlledMetamorphosisOverlayInput {
  readonly kind: "controlled_metamorphosis";
  readonly socketNodeId: number;
  readonly tier: ControlledMetamorphosisRingTier | string;
  readonly shortestPathNodeIds?: readonly number[] | undefined;
  readonly label?: string | undefined;
  readonly color?: string | undefined;
}

export interface RadiusCircleJewelOverlayInput {
  readonly kind: "time_lost" | "against_the_darkness";
  readonly socketNodeId: number;
  readonly tier: string;
  readonly label?: string | undefined;
  readonly color?: string | undefined;
}

export interface FromNothingOverlayInput {
  readonly kind: "from_nothing";
  readonly keystoneNodeId: number;
  readonly tier?: string | undefined;
  readonly label?: string | undefined;
  readonly color?: string | undefined;
}

export interface EntwinedRealitiesOverlayInput {
  readonly kind: "entwined_realities";
  readonly keystoneNodeId: number;
  readonly tier?: string | undefined;
  readonly label?: string | undefined;
  readonly color?: string | undefined;
}

export interface IsolatedStarOverlayInput {
  readonly kind: "megalomaniac" | "anoint";
  readonly targetNodeIds: readonly number[];
  readonly label?: string | undefined;
  readonly color?: string | undefined;
}

export interface TreeConqueredNodeInfo {
  readonly nodeId: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly originalName?: string | undefined;
  readonly conquerorType?: string | undefined;
  readonly desecrated?: boolean | undefined;
}

export interface UndyingHateOverlayInput {
  readonly kind: "undying_hate";
  readonly socketNodeId: number;
  readonly tier?: string | undefined;
  readonly label?: string | undefined;
  readonly color?: string | undefined;
  readonly liveSimulated?: boolean | undefined;
  readonly conquerorType?: string | undefined;
  readonly guardWarning?: string | undefined;
  readonly conqueredNotables?: readonly TreeConqueredNodeInfo[] | undefined;
}

export type TreeJewelOverlayInput =
  | ControlledMetamorphosisOverlayInput
  | RadiusCircleJewelOverlayInput
  | FromNothingOverlayInput
  | EntwinedRealitiesOverlayInput
  | IsolatedStarOverlayInput
  | UndyingHateOverlayInput;

export interface ControlledMetamorphosisOverlay {
  readonly kind: "controlled_metamorphosis";
  readonly socketNodeId: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly tier: string;
  readonly innerRadius: number;
  readonly outerRadius: number;
  readonly hitNodeIds: readonly number[];
  readonly hitNotableIds: readonly number[];
  readonly shortestPathNodeIds: readonly number[];
  readonly label: string;
  readonly color: string;
}

export interface RadiusCircleJewelOverlay {
  readonly kind: "time_lost" | "against_the_darkness";
  readonly socketNodeId: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly tier: string;
  readonly radius: number;
  readonly hitNodeIds: readonly number[];
  readonly label: string;
  readonly color: string;
}

export interface FromNothingOverlay {
  readonly kind: "from_nothing";
  readonly keystoneNodeId: number;
  readonly keystoneName: string;
  readonly centerX: number;
  readonly centerY: number;
  readonly tier: string;
  readonly radius: number;
  readonly hitNodeIds: readonly number[];
  readonly label: string;
  readonly color: string;
}

export interface EntwinedRealitiesOverlay {
  readonly kind: "entwined_realities";
  readonly keystoneNodeId: number;
  readonly keystoneName: string;
  readonly centerX: number;
  readonly centerY: number;
  readonly tier: string;
  readonly radius: number;
  readonly hitNodeIds: readonly number[];
  readonly label: string;
  readonly color: string;
}

export interface IsolatedStarOverlay {
  readonly kind: "megalomaniac" | "anoint";
  readonly targetNodeIds: readonly number[];
  readonly label: string;
  readonly color: string;
}

export interface UndyingHateOverlay {
  readonly kind: "undying_hate";
  readonly socketNodeId: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly tier: string;
  readonly radius: number;
  readonly hitNodeIds: readonly number[];
  readonly r01Disclaimer?: string | undefined;
  readonly liveSimulated?: boolean | undefined;
  readonly conquerorType?: string | undefined;
  readonly guardWarning?: string | undefined;
  readonly conqueredNotables?: readonly TreeConqueredNodeInfo[] | undefined;
  readonly label: string;
  readonly color: string;
}

export type TreeJewelOverlay =
  | ControlledMetamorphosisOverlay
  | RadiusCircleJewelOverlay
  | FromNothingOverlay
  | EntwinedRealitiesOverlay
  | IsolatedStarOverlay
  | UndyingHateOverlay;

export interface TreeJewelOverlapHotspot {
  readonly nodeIds: readonly number[];
  readonly socketNodeIds: readonly number[];
  readonly overlapCount: number;
  readonly centerX: number;
  readonly centerY: number;
}

export interface TreePathHighlight {
  readonly id: string;
  readonly label: string;
  readonly nodeIds: readonly number[];
  readonly color: string;
  readonly dashed?: boolean | undefined;
}

export interface TreeCallout {
  readonly nodeId: number;
  readonly text: string;
  readonly accent?: "gold" | "green" | "red" | "cyan" | "amber" | "purple" | undefined;
}

export interface TreeSceneTabInput {
  readonly id: string;
  readonly label: string;
  readonly allocated?: readonly number[] | undefined;
  readonly diff?: Partial<TreeDiffOverlay> | undefined;
  readonly weaponSets?: Partial<TreeWeaponSetAllocations> | undefined;
  readonly jewels?: readonly TreeJewelOverlayInput[] | undefined;
  readonly paths?: readonly Partial<TreePathHighlight>[] | undefined;
  readonly callouts?: readonly TreeCallout[] | undefined;
  readonly focusNodeIds?: readonly number[] | undefined;
  readonly ascendancyName?: string | undefined;
}

export interface TreeSceneTab {
  readonly id: string;
  readonly label: string;
  readonly allocated: readonly number[];
  readonly diff?: TreeDiffOverlay | undefined;
  readonly weaponSets: TreeWeaponSetAllocations;
  readonly jewels: readonly TreeJewelOverlay[];
  readonly overlapHotspots: readonly TreeJewelOverlapHotspot[];
  readonly paths: readonly TreePathHighlight[];
  readonly callouts: readonly TreeCallout[];
  readonly focusNodeIds: readonly number[];
  readonly ascendancyName?: string | undefined;
}

export interface TreeSceneInput {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
  readonly secondaryAscendClassId?: number | undefined;
  readonly allocated?: readonly number[] | undefined;
  readonly diff?: Partial<TreeDiffOverlay> | undefined;
  readonly weaponSets?: Partial<TreeWeaponSetAllocations> | undefined;
  readonly attrOverrides?:
    | ReadonlyMap<number, TreeAttrOverrideKind>
    | Readonly<Record<string, TreeAttrOverrideKind>>
    | undefined;
  readonly variantOverrides?:
    | ReadonlyMap<number, number>
    | Readonly<Record<string, number>>
    | undefined;
  readonly anoints?: readonly number[] | undefined;
  readonly jewels?: readonly TreeJewelOverlayInput[] | undefined;
  readonly paths?: readonly Partial<TreePathHighlight>[] | undefined;
  readonly callouts?: readonly TreeCallout[] | undefined;
  readonly tabs?: readonly TreeSceneTabInput[] | undefined;
  readonly focusNodeIds?: readonly number[] | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export interface TreeScene {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly treeVersion: string;
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
  readonly secondaryAscendClassId?: number | undefined;
  readonly allocated: readonly number[];
  readonly diff?: TreeDiffOverlay | undefined;
  readonly weaponSets: TreeWeaponSetAllocations;
  readonly attrOverrides: ReadonlyMap<number, TreeAttrOverrideKind>;
  readonly variantOverrides: ReadonlyMap<number, number>;
  readonly anoints: readonly number[];
  readonly jewels: readonly TreeJewelOverlay[];
  readonly overlapHotspots: readonly TreeJewelOverlapHotspot[];
  readonly paths: readonly TreePathHighlight[];
  readonly callouts: readonly TreeCallout[];
  readonly tabs: readonly TreeSceneTab[];
  readonly focusNodeIds: readonly number[];
  readonly anchors: ReadonlyMap<number, NodeAnchorInfo>;
  readonly specialNodes: Readonly<{
    readonly questRewardIds: readonly number[];
    readonly onlyWeaponSetIds: readonly number[];
    readonly containJewelSocketIds: readonly number[];
  }>;
}

export interface NodeAnchorInfo {
  readonly nodeId: number;
  readonly clockHour: number;
  readonly clockLabel: string;
  readonly sector: string;
  readonly ring: "内环" | "中环" | "外环" | "升华岛";
  readonly nearestLandmarkId?: number | undefined;
  readonly nearestLandmarkName?: string | undefined;
  readonly smallLabelZh?: string | undefined;
  readonly displayName: string;
  readonly summary: string;
}

export interface CalloutBox {
  readonly nodeId: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly boxX: number;
  readonly boxY: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
  readonly accent: NonNullable<TreeCallout["accent"]>;
}

export interface RenderHtmlOptions {
  readonly activeTabId?: string | undefined;
  readonly includeAscendancyPanel?: boolean | undefined;
}

export interface RenderHtmlResult {
  readonly html: string;
  readonly byteLength: number;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly tabCount: number;
}

export interface RenderSvgOptions {
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly tabId?: string | undefined;
  readonly showMinimap?: boolean | undefined;
  readonly showLegend?: boolean | undefined;
  readonly padding?: number | undefined;
}

export interface RenderSvgResult {
  readonly svg: string;
  readonly byteLength: number;
  readonly focusBounds: TreeVizViewportBounds;
  readonly renderMs: number;
}

export type Poe2DbLocale = "cn" | "tw" | "us";

export type Poe2DbVisualFeature =
  | "diff_overlay"
  | "jewel_dual_rings"
  | "jewel_circles"
  | "from_nothing_halo"
  | "entwined_realities_halo"
  | "anoint_markers"
  | "undying_hate_r01_badge"
  | "callouts"
  | "paths"
  | "multi_tab"
  | "ascendancy_split_view"
  | "variant_overrides"
  | "mastery_effects"
  | "extended_nodes";

export interface Poe2DbTreeUrlInput {
  readonly classId: number;
  readonly ascendClassId?: number | undefined;
  readonly secondaryAscendClassId?: number | undefined;
  readonly nodes: readonly number[];
  readonly weaponSets?: Partial<TreeWeaponSetAllocations> | undefined;
  readonly attrOverrides?:
    | ReadonlyMap<number, number>
    | Readonly<Record<string, number>>
    | undefined;
  readonly variantOverrides?:
    | ReadonlyMap<number, number>
    | Readonly<Record<string, number>>
    | undefined;
  readonly extendedNodes?: readonly number[] | undefined;
  readonly masteryEffects?:
    | readonly { readonly effectId: number; readonly nodeId: number }[]
    | undefined;
  readonly locale?: Poe2DbLocale | undefined;
  readonly forceVersion?: 6 | 7 | undefined;
  readonly scene?: TreeScene | undefined;
}

export interface Poe2DbTreeUrlResult {
  readonly url: string;
  readonly payload: string;
  readonly version: 6 | 7;
  readonly locale: Poe2DbLocale;
  readonly nodeCount: number;
  readonly weaponSetCounts: Readonly<{
    readonly ws1: number;
    readonly ws2: number;
    readonly ws3: number;
  }>;
  readonly overrideCount: number;
  readonly omittedVisualFeatures: readonly Poe2DbVisualFeature[];
  readonly recommendLocalHtml: boolean;
  readonly degradationNotes: readonly string[];
}

export interface DecodedPoe2DbTreeUrl {
  readonly version: 6 | 7;
  readonly classId: number;
  readonly ascendClassId: number;
  readonly secondaryAscendClassId: number;
  readonly nodes: readonly number[];
  readonly extendedNodes: readonly number[];
  readonly masteryEffects: readonly { readonly effectId: number; readonly nodeId: number }[];
  readonly weaponSets: TreeWeaponSetAllocations;
  readonly attrOverrides: ReadonlyMap<number, number>;
}
