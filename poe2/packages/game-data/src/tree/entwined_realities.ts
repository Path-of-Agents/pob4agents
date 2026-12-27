// SPDX-License-Identifier: GPL-3.0-only
import { POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE } from "@pob4agents/core";

/**
 * Oracle ascendancy notable "Entwined Realities" (`AscendancyDruid1Notable1`, `#32905`).
 *
 * PoE2 1.0.1 upgrades its keystone jump radius on the `1_0` passive tree from Medium
 * (`radiusIndex = 2`, `1150 * 0.84 = 966`) to Very Large (`radiusIndex = 4`,
 * `1500 * 0.84 = 1260`). Native tier is decoupled from the 1.0.1 preview override so
 * future upstream trees that natively specify Very Large keep `1260` even when
 * `POB2_DISABLE_ENTWINED_REALITIES_SHIELD=1` is set, while historical (`0_4`/`0_5`)
 * and unknown trees stay at their native tier.
 */
export const ENTWINED_REALITIES_NODE_ID = 32905 as const;
export const ENTWINED_REALITIES_STRING_ID = "AscendancyDruid1Notable1" as const;
export const ENTWINED_REALITIES_NAME = "Entwined Realities" as const;
export const ENTWINED_REALITIES_SMALL_EFFECTIVE_RADIUS = 840 as const;
export const ENTWINED_REALITIES_MEDIUM_RADIUS_INDEX = 2 as const;
export const ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS = 966 as const;
export const ENTWINED_REALITIES_LARGE_EFFECTIVE_RADIUS = 1092 as const;
export const ENTWINED_REALITIES_VERY_LARGE_RADIUS_INDEX = 4 as const;
export const ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS =
  POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE;
export const ENTWINED_REALITIES_RADIUS_TIER = "very_large" as const;
export const ENTWINED_REALITIES_NATIVE_RADIUS_TIER = "medium" as const;
export const ENTWINED_REALITIES_VIZ_LABEL = "Entwined Realities (1.0.1 Very Large)" as const;
export const ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL =
  "Entwined Realities (Very Large)" as const;
export const ENTWINED_REALITIES_NATIVE_VIZ_LABEL = "Entwined Realities (Medium)" as const;

export type EntwinedRealitiesRadiusTier = "small" | "medium" | "large" | "very_large";
export type EntwinedRealitiesRadiusIndex = 1 | 2 | 3 | 4;

export interface EntwinedRealitiesJewelRadiusEntry {
  readonly index: number;
  readonly label: string;
  readonly effectiveOuter: number;
}

export interface ResolveEntwinedRealitiesOptions {
  readonly treeVersion?: string | undefined;
  readonly previewDisabled?: boolean | undefined;
  /** Optional `#32905` native stat lines parsed from `tree.lua` / topology / baseMap. */
  readonly nativeStats?: readonly string[] | undefined;
  /** Optional explicit native radius tier for `#32905`. */
  readonly nativeTier?: EntwinedRealitiesRadiusTier | undefined;
  /** Optional explicit native PoB2 radius index (`1`=Small, `2`=Medium, `3`=Large, `4`=Very Large). */
  readonly nativeRadiusIndex?: number | undefined;
  /** Runtime or parsed `tree.lua` jewel radii entries; preferred over offline fallback values. */
  readonly jewelRadii?: readonly EntwinedRealitiesJewelRadiusEntry[] | undefined;
}

export interface ResolvedEntwinedRealitiesSpec {
  readonly tier: EntwinedRealitiesRadiusTier;
  readonly radiusIndex: EntwinedRealitiesRadiusIndex;
  readonly nativeTier: EntwinedRealitiesRadiusTier;
  readonly nativeRadiusIndex: EntwinedRealitiesRadiusIndex;
  readonly radius: number;
  readonly previewActive: boolean;
  readonly vizLabel: string;
}

const RE_ENTWINED_NATIVE_TIER =
  /non-keystone\s+passive\s+skills\s+in\s+(very\s+large|large|medium|small)\s+radius\s+of\s+allocated\s+keystone\s+passive\s+skills/i;

function normalizeRadiusLabelKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function tierToRadiusIndex(tier: EntwinedRealitiesRadiusTier): EntwinedRealitiesRadiusIndex {
  switch (tier) {
    case "small":
      return 1;
    case "medium":
      return 2;
    case "large":
      return 3;
    case "very_large":
      return 4;
  }
}

function radiusIndexToTier(index: number): EntwinedRealitiesRadiusTier | undefined {
  if (!Number.isInteger(index)) return undefined;
  switch (index) {
    case 1:
      return "small";
    case 2:
      return "medium";
    case 3:
      return "large";
    case 4:
      return "very_large";
    default:
      return undefined;
  }
}

function fallbackRadiusForTier(tier: EntwinedRealitiesRadiusTier): number {
  switch (tier) {
    case "small":
      return ENTWINED_REALITIES_SMALL_EFFECTIVE_RADIUS;
    case "medium":
      return ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS;
    case "large":
      return ENTWINED_REALITIES_LARGE_EFFECTIVE_RADIUS;
    case "very_large":
      return ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS;
  }
}

function nativeVizLabelForTier(tier: EntwinedRealitiesRadiusTier): string {
  switch (tier) {
    case "small":
      return "Entwined Realities (Small)";
    case "medium":
      return ENTWINED_REALITIES_NATIVE_VIZ_LABEL;
    case "large":
      return "Entwined Realities (Large)";
    case "very_large":
      return ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL;
  }
}

/**
 * Parse `#32905` Entwined Realities native radius tier from passive-tree stat lines.
 * Returns `undefined` when no matching keystone-radius line is present.
 */
export function parseEntwinedRealitiesNativeTierFromStats(stats: readonly string[] | undefined):
  | {
      readonly tier: EntwinedRealitiesRadiusTier;
      readonly radiusIndex: EntwinedRealitiesRadiusIndex;
    }
  | undefined {
  if (stats === undefined || stats.length === 0) return undefined;
  for (const line of stats) {
    const m = RE_ENTWINED_NATIVE_TIER.exec(line);
    const rawTier = m?.[1];
    if (rawTier === undefined) continue;
    const norm = normalizeRadiusLabelKey(rawTier);
    if (norm === "small" || norm === "medium" || norm === "large" || norm === "very_large") {
      return { tier: norm, radiusIndex: tierToRadiusIndex(norm) };
    }
  }
  return undefined;
}

type EntwinedRealitiesStatsNode = EntwinedRealitiesNodeIdentity & {
  readonly stats?: readonly string[] | undefined;
};

function isEntwinedNodeMap(
  nodes: ReadonlyMap<number, EntwinedRealitiesStatsNode> | Iterable<EntwinedRealitiesStatsNode>,
): nodes is ReadonlyMap<number, EntwinedRealitiesStatsNode> {
  return nodes instanceof Map;
}

/**
 * Locate `#32905` Entwined Realities inside a node map or iterable and return its native `stats`.
 */
export function findEntwinedRealitiesNativeStats(
  nodes: ReadonlyMap<number, EntwinedRealitiesStatsNode> | Iterable<EntwinedRealitiesStatsNode>,
): readonly string[] | undefined {
  if (isEntwinedNodeMap(nodes)) {
    const direct = nodes.get(ENTWINED_REALITIES_NODE_ID);
    if (direct !== undefined && isEntwinedRealitiesNode(direct)) {
      return direct.stats;
    }
    for (const nd of nodes.values()) {
      if (isEntwinedRealitiesNode(nd)) {
        return nd.stats;
      }
    }
    return undefined;
  }
  for (const nd of nodes) {
    if (isEntwinedRealitiesNode(nd)) {
      return nd.stats;
    }
  }
  return undefined;
}

/**
 * Single source of truth for resolving Entwined Realities (`#32905`) tier and effective radius.
 * Decouples the node's native tier (from `nativeRadiusIndex` / `nativeTier` / `nativeStats`,
 * falling back to Medium when absent) from the 1.0.1 preview override:
 * - Preview activates ONLY when `treeVersion === "1_0"` AND `nativeRadiusIndex < 4` AND not disabled.
 * - When upstream already natively specifies Very Large (`radiusIndex === 4`), `previewActive` is
 *   `false` (auto-retired) and the native Very Large radius (`1260`) is preserved even if
 *   `POB2_DISABLE_ENTWINED_REALITIES_SHIELD=1` is set.
 * - Historical (`0_4`, `0_5`) and unknown versions never activate the 1.0.1 preview and use their
 *   native tier (`jewelRadii` when provided, else PoB2 v0.27.0 calibrated fallback).
 */
export function resolveEntwinedRealitiesRadius(
  options: ResolveEntwinedRealitiesOptions = {},
): ResolvedEntwinedRealitiesSpec {
  const explicitTier =
    options.nativeRadiusIndex !== undefined
      ? radiusIndexToTier(options.nativeRadiusIndex)
      : undefined;
  const parsedFromStats =
    explicitTier === undefined && options.nativeTier === undefined
      ? parseEntwinedRealitiesNativeTierFromStats(options.nativeStats)
      : undefined;
  const nativeTier: EntwinedRealitiesRadiusTier =
    explicitTier ??
    options.nativeTier ??
    parsedFromStats?.tier ??
    ENTWINED_REALITIES_NATIVE_RADIUS_TIER;
  const nativeRadiusIndex: EntwinedRealitiesRadiusIndex = tierToRadiusIndex(nativeTier);

  const normalizedVer = (options.treeVersion ?? "").trim();
  const previewActive =
    normalizedVer === "1_0" &&
    nativeRadiusIndex < ENTWINED_REALITIES_VERY_LARGE_RADIUS_INDEX &&
    options.previewDisabled !== true;
  const tier: EntwinedRealitiesRadiusTier = previewActive
    ? ENTWINED_REALITIES_RADIUS_TIER
    : nativeTier;
  const radiusIndex: EntwinedRealitiesRadiusIndex = previewActive
    ? ENTWINED_REALITIES_VERY_LARGE_RADIUS_INDEX
    : nativeRadiusIndex;

  let resolvedRadius: number | undefined;
  const radii = options.jewelRadii;
  if (radii !== undefined && radii.length > 0) {
    for (const entry of radii) {
      if (
        normalizeRadiusLabelKey(entry.label) === tier &&
        Number.isFinite(entry.effectiveOuter) &&
        entry.effectiveOuter > 0
      ) {
        resolvedRadius = entry.effectiveOuter;
        break;
      }
    }
    if (resolvedRadius === undefined) {
      for (const entry of radii) {
        if (
          entry.index === radiusIndex &&
          Number.isFinite(entry.effectiveOuter) &&
          entry.effectiveOuter > 0
        ) {
          resolvedRadius = entry.effectiveOuter;
          break;
        }
      }
    }
  }

  const radius = resolvedRadius ?? fallbackRadiusForTier(tier);
  const vizLabel = previewActive ? ENTWINED_REALITIES_VIZ_LABEL : nativeVizLabelForTier(tier);

  return {
    tier,
    radiusIndex,
    nativeTier,
    nativeRadiusIndex,
    radius,
    previewActive,
    vizLabel,
  };
}

export interface EntwinedRealitiesNodeIdentity {
  readonly id?: number | undefined;
  readonly nodeId?: number | undefined;
  readonly name?: string | undefined;
  readonly stringId?: string | undefined;
  readonly isAscendancy?: boolean | undefined;
}

export interface EntwinedRealitiesGeometryNode extends EntwinedRealitiesNodeIdentity {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly kind?: string | undefined;
  readonly isKeystone?: boolean | undefined;
  readonly isJewelSocket?: boolean | undefined;
  readonly isClassStart?: boolean | undefined;
  readonly isAscendancyStart?: boolean | undefined;
  readonly isMastery?: boolean | undefined;
  readonly isBlighted?: boolean | undefined;
  readonly isQuestReward?: boolean | undefined;
  readonly isOnlyWeaponSet?: boolean | undefined;
  readonly groupId?: number | undefined;
}

export function isEntwinedRealitiesNode(node: EntwinedRealitiesNodeIdentity | undefined): boolean {
  if (node === undefined) {
    return false;
  }
  if (node.id === ENTWINED_REALITIES_NODE_ID || node.nodeId === ENTWINED_REALITIES_NODE_ID) {
    return true;
  }
  if (node.stringId === ENTWINED_REALITIES_STRING_ID) {
    return true;
  }
  return (
    node.isAscendancy !== false &&
    node.name?.trim().toLowerCase() === ENTWINED_REALITIES_NAME.toLowerCase()
  );
}

export function hasEntwinedRealitiesAllocated(
  allocatedIds: Iterable<number>,
  lookupNode?: ((id: number) => EntwinedRealitiesNodeIdentity | undefined) | undefined,
): boolean {
  for (const id of allocatedIds) {
    if (id === ENTWINED_REALITIES_NODE_ID) {
      return true;
    }
    if (lookupNode !== undefined && isEntwinedRealitiesNode(lookupNode(id))) {
      return true;
    }
  }
  return false;
}

/**
 * Exact PoB2 engine eligibility contract for `Entwined Realities` (`#32905`):
 * 1. `PassiveTree.lua` (`keystone.nodesInRadius[radiusIndex]`): excludes the keystone itself,
 *    blighted/anoint-only nodes (`isBlighted`), proxy/groupless nodes (`groupId < 0`),
 *    image-only nodes (`OnlyImage`), and jewel sockets (`isSocket`).
 * 2. `PassiveSpec.lua` (`AllocateFromNodeRadius` `{ from = "Keystone", to = { "Notable", "Normal" } }`):
 *    restricts jump allocation strictly to main-tree `Notable` and `Normal` passives,
 *    excluding `Keystone`, `Socket`, `ClassStart`, `AscendClassStart`, `Mastery`, ascendancy
 *    passives, and quest-reward nodes.
 */
export function isEntwinedRealitiesTargetEligible(node: EntwinedRealitiesGeometryNode): boolean {
  if (
    node.isKeystone === true ||
    node.kind === "keystone" ||
    node.isJewelSocket === true ||
    node.kind === "jewel" ||
    node.kind === "jewelSocket" ||
    node.isClassStart === true ||
    node.kind === "start" ||
    node.kind === "classStart" ||
    node.isAscendancyStart === true ||
    node.kind === "ascendancyStart" ||
    node.isAscendancy === true ||
    node.kind === "ascendancy" ||
    node.isMastery === true ||
    node.kind === "mastery" ||
    node.isBlighted === true ||
    node.isQuestReward === true
  ) {
    return false;
  }
  if (node.groupId !== undefined && node.groupId < 0) {
    return false;
  }
  return true;
}

function resolveNodeNumericId(node: EntwinedRealitiesGeometryNode): number | null {
  const id = node.id ?? node.nodeId;
  return id !== undefined && Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Build exact per-Keystone jump-target lists (`dx^2 + dy^2 <= radius^2`, inclusive boundary)
 * matching live PoB2 `keystone.nodesInRadius[radiusIndex]` node-for-node.
 */
export function buildEntwinedRealitiesJumpMap(
  nodes: Iterable<EntwinedRealitiesGeometryNode>,
  radius: number = ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
): Map<number, readonly number[]> {
  const effRadius =
    Number.isFinite(radius) && radius > 0 ? radius : ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS;
  const radiusSq = effRadius * effRadius;

  const keystones: Array<{ readonly id: number; readonly x: number; readonly y: number }> = [];
  const candidates: Array<{ readonly id: number; readonly x: number; readonly y: number }> = [];

  for (const nd of nodes) {
    const id = resolveNodeNumericId(nd);
    if (id === null || nd.x === undefined || nd.y === undefined) {
      continue;
    }
    if (!Number.isFinite(nd.x) || !Number.isFinite(nd.y)) {
      continue;
    }
    if ((nd.isKeystone === true || nd.kind === "keystone") && nd.isAscendancy !== true) {
      keystones.push({ id, x: nd.x, y: nd.y });
      continue;
    }
    if (isEntwinedRealitiesTargetEligible(nd)) {
      candidates.push({ id, x: nd.x, y: nd.y });
    }
  }

  const out = new Map<number, readonly number[]>();
  for (const ks of keystones) {
    const minX = ks.x - effRadius;
    const maxX = ks.x + effRadius;
    const minY = ks.y - effRadius;
    const maxY = ks.y + effRadius;
    const hits: number[] = [];
    for (const c of candidates) {
      if (c.id === ks.id) continue;
      if (c.x < minX || c.x > maxX || c.y < minY || c.y > maxY) continue;
      const dx = c.x - ks.x;
      const dy = c.y - ks.y;
      if (dx * dx + dy * dy <= radiusSq) {
        hits.push(c.id);
      }
    }
    if (hits.length > 0) {
      hits.sort((a, b) => a - b);
      out.set(ks.id, hits);
    }
  }
  return out;
}

/**
 * Collect all eligible non-Keystone node IDs jump-allocatable from `allocatedKeystoneIds`
 * under `Entwined Realities` (`dx^2 + dy^2 <= radius^2`, inclusive boundary).
 */
export function collectEntwinedRealitiesJumpableIds(
  nodes: Iterable<EntwinedRealitiesGeometryNode>,
  allocatedKeystoneIds: ReadonlySet<number>,
  radius: number = ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
): Set<number> {
  if (allocatedKeystoneIds.size === 0) {
    return new Set<number>();
  }
  const effRadius =
    Number.isFinite(radius) && radius > 0 ? radius : ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS;
  const radiusSq = effRadius * effRadius;

  const activeKeystones: Array<{ readonly id: number; readonly x: number; readonly y: number }> =
    [];
  const candidates: Array<{ readonly id: number; readonly x: number; readonly y: number }> = [];

  for (const nd of nodes) {
    const id = resolveNodeNumericId(nd);
    if (id === null || nd.x === undefined || nd.y === undefined) {
      continue;
    }
    if (!Number.isFinite(nd.x) || !Number.isFinite(nd.y)) {
      continue;
    }
    if (allocatedKeystoneIds.has(id) && (nd.isKeystone === true || nd.kind === "keystone")) {
      activeKeystones.push({ id, x: nd.x, y: nd.y });
      continue;
    }
    if (isEntwinedRealitiesTargetEligible(nd)) {
      candidates.push({ id, x: nd.x, y: nd.y });
    }
  }

  const out = new Set<number>();
  for (const ks of activeKeystones) {
    const minX = ks.x - effRadius;
    const maxX = ks.x + effRadius;
    const minY = ks.y - effRadius;
    const maxY = ks.y + effRadius;
    for (const c of candidates) {
      if (c.id === ks.id || out.has(c.id)) continue;
      if (c.x < minX || c.x > maxX || c.y < minY || c.y > maxY) continue;
      const dx = c.x - ks.x;
      const dy = c.y - ks.y;
      if (dx * dx + dy * dy <= radiusSq) {
        out.add(c.id);
      }
    }
  }
  return out;
}

/**
 * Format the compact 1-line transparent simulation notice shown in `diagnose` / `tree`
 * ONLY when `Entwined Realities` (`#32905`) is allocated AND the 1.0.1 self-retiring override
 * is active on `treeVersion == "1_0"`.
 */
export function formatEntwinedRealitiesOverrideNotice(lang?: string | undefined): string {
  const low = (lang ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (low === "zh-tw" || low === "zh-hk" || low === "zh-hant" || low.startsWith("zh-hant-")) {
    return `已依 PoE2 1.0.1 預覽口徑以 Very Large 半徑（${ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS}）模擬先知「虛實交織」(Entwined Realities #32905) 跳點範圍，待上游 PoB2 同步後自動退役。`;
  }
  if (low.startsWith("zh")) {
    return `已按 PoE2 1.0.1 预览口径以 Very Large 半径（${ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS}）模拟神谕者「纠缠实相」(Entwined Realities #32905) 跳点范围，待上游 PoB2 同步后自动退役。`;
  }
  return `Oracle 'Entwined Realities' (#32905) keystone jump radius is simulated at PoE2 1.0.1 preview Very Large (${ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS}); auto-retires once upstream PoB2 updates.`;
}
