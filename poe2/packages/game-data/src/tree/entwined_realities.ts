// SPDX-License-Identifier: GPL-3.0-only

/**
 * Oracle ascendancy notable "Entwined Realities" (`AscendancyDruid1Notable1`, `#32905`).
 *
 * PoE2 1.0.1 preview upgrades its keystone jump radius from 1.0.0 Medium (`1150 * 0.84 = 966`)
 * to Very Large (`1500 * 0.84 = 1260`, `radiusIndex = 4` in `data.jewelRadii["0_1"]`).
 * Note: pre-1.0 Medium (`1150 * 1.2 = 1380`) must NEVER be used on the 1.0 passive tree.
 */
export const ENTWINED_REALITIES_NODE_ID = 32905 as const;
export const ENTWINED_REALITIES_STRING_ID = "AscendancyDruid1Notable1" as const;
export const ENTWINED_REALITIES_NAME = "Entwined Realities" as const;
export const ENTWINED_REALITIES_VERY_LARGE_RADIUS_INDEX = 4 as const;
export const ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS = 1260 as const;
export const ENTWINED_REALITIES_RADIUS_TIER = "very_large" as const;
export const ENTWINED_REALITIES_VIZ_LABEL = "Entwined Realities (1.0.1 Very Large)" as const;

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
 * Mirrors PoB2 `PassiveTree.lua` (`keystone.nodesInRadius[4]`) + `PassiveSpec.lua`
 * (`AllocateFromNodeRadius` `{ from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } }`).
 * Only non-Keystone, non-Socket, non-Start, non-Ascendancy, non-Mastery, non-Blighted passives
 * belonging to a real tree group are eligible jump targets.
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
 * Build exact per-Keystone jump-target lists (`dx^2 + dy^2 <= radius^2`, default `1260`)
 * matching live PoB2 `keystone.nodesInRadius[4]` node-for-node.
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
 * under `Entwined Realities` (PoE2 1.0.1 Very Large radius = `1260`).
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
 * ONLY when `Entwined Realities` (`#32905`) is allocated AND the self-retiring override is active.
 */
export function formatEntwinedRealitiesOverrideNotice(lang?: string | undefined): string {
  const low = (lang ?? "").trim().toLowerCase();
  if (low.startsWith("zh")) {
    return "已按 PoE2 1.0.1 预览口径以 Very Large 半径（1260）模拟神谕者「纠缠实相」(Entwined Realities #32905) 跳点范围，待上游 PoB2 同步后自动退役。";
  }
  return "Oracle 'Entwined Realities' (#32905) keystone jump radius is simulated at PoE2 1.0.1 preview Very Large (1260); auto-retires once upstream PoB2 updates.";
}
