// SPDX-License-Identifier: GPL-3.0-only

/**
 * Oracle ascendancy notable "Entwined Realities" (`AscendancyDruid1Notable1`, `#32905`).
 *
 * PoE2 1.0.1 upgrades its keystone jump radius on the `1_0` passive tree from Medium
 * (`radiusIndex = 2`, `1150 * 0.84 = 966`) to Very Large (`radiusIndex = 4`,
 * `1500 * 0.84 = 1260`). Historical trees (`0_4`, `0_5`) and unknown versions stay at
 * native Medium (`radiusIndex = 2`).
 */
export const ENTWINED_REALITIES_NODE_ID = 32905 as const;
export const ENTWINED_REALITIES_STRING_ID = "AscendancyDruid1Notable1" as const;
export const ENTWINED_REALITIES_NAME = "Entwined Realities" as const;
export const ENTWINED_REALITIES_MEDIUM_RADIUS_INDEX = 2 as const;
export const ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS = 966 as const;
export const ENTWINED_REALITIES_VERY_LARGE_RADIUS_INDEX = 4 as const;
export const ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS = 1260 as const;
export const ENTWINED_REALITIES_RADIUS_TIER = "very_large" as const;
export const ENTWINED_REALITIES_NATIVE_RADIUS_TIER = "medium" as const;
export const ENTWINED_REALITIES_VIZ_LABEL = "Entwined Realities (1.0.1 Very Large)" as const;
export const ENTWINED_REALITIES_NATIVE_VIZ_LABEL = "Entwined Realities (Medium)" as const;

export interface EntwinedRealitiesJewelRadiusEntry {
  readonly index: number;
  readonly label: string;
  readonly effectiveOuter: number;
}

export interface ResolveEntwinedRealitiesOptions {
  readonly treeVersion?: string | undefined;
  readonly previewDisabled?: boolean | undefined;
  /** Runtime or parsed `tree.lua` jewel radii entries; preferred over offline fallback values. */
  readonly jewelRadii?: readonly EntwinedRealitiesJewelRadiusEntry[] | undefined;
}

export interface ResolvedEntwinedRealitiesSpec {
  readonly tier: "very_large" | "medium";
  readonly radiusIndex: 4 | 2;
  readonly radius: number;
  readonly previewActive: boolean;
  readonly vizLabel: string;
}

function normalizeRadiusLabelKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Single source of truth for resolving Entwined Realities (`#32905`) tier and effective radius.
 * - `treeVersion === "1_0"` (and not disabled): 1.0.1 preview `very_large` (`index 4`, `1260` on PoB2 v0.27.0).
 * - `0_4` / `0_5` / missing / unknown / disabled: native `medium` (`index 2`, resolved from
 *   `jewelRadii` when provided, else `966` matching PoB2 v0.27.0 `1150 * 0.84`).
 */
export function resolveEntwinedRealitiesRadius(
  options: ResolveEntwinedRealitiesOptions = {},
): ResolvedEntwinedRealitiesSpec {
  const normalizedVer = (options.treeVersion ?? "").trim();
  const previewActive = normalizedVer === "1_0" && options.previewDisabled !== true;
  const tier: "very_large" | "medium" = previewActive
    ? ENTWINED_REALITIES_RADIUS_TIER
    : ENTWINED_REALITIES_NATIVE_RADIUS_TIER;
  const radiusIndex: 4 | 2 = previewActive
    ? ENTWINED_REALITIES_VERY_LARGE_RADIUS_INDEX
    : ENTWINED_REALITIES_MEDIUM_RADIUS_INDEX;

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

  const radius =
    resolvedRadius ??
    (previewActive
      ? ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS
      : ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS);
  const vizLabel = previewActive
    ? ENTWINED_REALITIES_VIZ_LABEL
    : ENTWINED_REALITIES_NATIVE_VIZ_LABEL;

  return { tier, radiusIndex, radius, previewActive, vizLabel };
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
    return "已依 PoE2 1.0.1 預覽口徑以 Very Large 半徑（1260）模擬先知「虛實交織」(Entwined Realities #32905) 跳點範圍，待上游 PoB2 同步後自動退役。";
  }
  if (low.startsWith("zh")) {
    return "已按 PoE2 1.0.1 预览口径以 Very Large 半径（1260）模拟神谕者「纠缠实相」(Entwined Realities #32905) 跳点范围，待上游 PoB2 同步后自动退役。";
  }
  return "Oracle 'Entwined Realities' (#32905) keystone jump radius is simulated at PoE2 1.0.1 preview Very Large (1260); auto-retires once upstream PoB2 updates.";
}
