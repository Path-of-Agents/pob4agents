// SPDX-License-Identifier: GPL-3.0-only
import { translatePoe2ClassOrAscendancy } from "@pob4agents/game-data";
import {
  MAIN_TREE_MAX_RADIUS,
  type NodeAnchorInfo,
  type TreeVizBaseMap,
  type TreeVizNode,
} from "./types.js";

const INNER_RING_MAX = 4_500;
const MID_RING_MAX = 9_000;
const KEYSTONE_PREFER_DISTANCE = 2_400;

/**
 * Deterministic 12-hour clock position from tree-space `(x, y)` coordinates
 * (`y` increases downward in PoE2 tree space: north = `(0, -R)` = 12 o'clock).
 */
export function computeClockHour(x: number, y: number): number {
  if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6) {
    return 12;
  }
  const angleDeg = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
  const rounded = Math.round(angleDeg / 30) % 12;
  return rounded === 0 ? 12 : rounded;
}

/**
 * Map tree-space angle to PoE2 1.0's 6 symmetric class sectors (60° wedges aligned with class starts):
 * - 12点 (0°): 女巫/术士 (Witch/Sorceress)
 * - 2点 (60°): 武僧/暗影 (Monk/Shadow)
 * - 4点 (120°): 游侠/猎手 (Ranger/Huntress)
 * - 6点 (180°): 佣兵/决斗者 (Mercenary/Duelist)
 * - 8点 (240°): 战士 (Warrior)
 * - 10点 (300°): 德鲁伊 (Druid)
 */
export function classifyTreeSector(x: number, y: number): string {
  const angleDeg = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
  if (angleDeg >= 330 || angleDeg < 30) return "女巫/术士";
  if (angleDeg < 90) return "武僧/暗影";
  if (angleDeg < 150) return "游侠/猎手";
  if (angleDeg < 210) return "佣兵/决斗者";
  if (angleDeg < 270) return "战士";
  return "德鲁伊";
}

export function classifyTreeRing(
  x: number,
  y: number,
  isAscendancy: boolean,
): NodeAnchorInfo["ring"] {
  const r = Math.hypot(x, y);
  if (isAscendancy || r > MAIN_TREE_MAX_RADIUS) {
    return "升华岛";
  }
  if (r < INNER_RING_MAX) return "内环";
  if (r < MID_RING_MAX) return "中环";
  return "外环";
}

function getPreferredDisplayName(node: TreeVizNode): string {
  if (node.nameZh !== undefined && node.nameZh.length > 0) {
    return node.nameZh;
  }
  return node.name.length > 0 ? node.name : `#${node.nodeId}`;
}

function findNearestLandmark(
  baseMap: TreeVizBaseMap,
  target: TreeVizNode,
): TreeVizNode | undefined {
  if (target.isAscendancy && target.ascendancyName !== undefined) {
    const island = baseMap.ascendancyIslands.get(target.ascendancyName);
    if (island !== undefined) {
      let best: TreeVizNode | undefined;
      let bestDistSq = Number.POSITIVE_INFINITY;
      for (const id of island.nodeIds) {
        if (id === target.nodeId) continue;
        const cand = baseMap.nodes.get(id);
        if (cand === undefined || (cand.kind !== "notable" && cand.kind !== "keystone")) continue;
        const dx = cand.x - target.x;
        const dy = cand.y - target.y;
        const dSq = dx * dx + dy * dy;
        if (
          dSq < bestDistSq ||
          (dSq === bestDistSq && best !== undefined && cand.nodeId < best.nodeId)
        ) {
          bestDistSq = dSq;
          best = cand;
        }
      }
      if (best !== undefined) return best;
    }
  }

  let bestKs: TreeVizNode | undefined;
  let bestKsDistSq = Number.POSITIVE_INFINITY;
  for (const ksId of baseMap.keystoneIds) {
    if (ksId === target.nodeId) continue;
    const ks = baseMap.nodes.get(ksId);
    if (ks === undefined || ks.isAscendancy) continue;
    const dx = ks.x - target.x;
    const dy = ks.y - target.y;
    const dSq = dx * dx + dy * dy;
    if (
      dSq < bestKsDistSq ||
      (dSq === bestKsDistSq && bestKs !== undefined && ks.nodeId < bestKs.nodeId)
    ) {
      bestKsDistSq = dSq;
      bestKs = ks;
    }
  }
  if (bestKs !== undefined && bestKsDistSq <= KEYSTONE_PREFER_DISTANCE * KEYSTONE_PREFER_DISTANCE) {
    return bestKs;
  }

  let bestNotable: TreeVizNode | undefined;
  let bestNotableDistSq = Number.POSITIVE_INFINITY;
  for (const id of baseMap.mainNodeIds) {
    if (id === target.nodeId) continue;
    const cand = baseMap.nodes.get(id);
    if (cand === undefined || (cand.kind !== "notable" && cand.kind !== "keystone")) continue;
    const dx = cand.x - target.x;
    const dy = cand.y - target.y;
    const dSq = dx * dx + dy * dy;
    if (
      dSq < bestNotableDistSq ||
      (dSq === bestNotableDistSq && bestNotable !== undefined && cand.nodeId < bestNotable.nodeId)
    ) {
      bestNotableDistSq = dSq;
      bestNotable = cand;
    }
  }
  return bestNotable ?? bestKs;
}

/**
 * Layer 0 deterministic spatial anchor for any PoE2 1.0 passive node:
 * 12-hour clock + class sector + inner/mid/outer ring + nearest official-CN landmark
 * (e.g. `#58953 · 8点钟·战士中环·近「坚毅意志」`), with concise CN labels for small passives
 * and English fallback whenever an official CN translation does not exist.
 */
export function describeNodeAnchor(
  baseMap: TreeVizBaseMap,
  nodeId: number,
): NodeAnchorInfo | undefined {
  const node = baseMap.nodes.get(nodeId);
  if (node === undefined) return undefined;

  const clockHour = computeClockHour(node.x, node.y);
  const clockLabel = `${clockHour}点钟`;
  const ring = classifyTreeRing(node.x, node.y, node.isAscendancy);
  const ascZh =
    node.ascendancyName !== undefined
      ? (translatePoe2ClassOrAscendancy(node.ascendancyName, "cn") ?? node.ascendancyName)
      : undefined;
  const sector = ring === "升华岛" ? (ascZh ?? "升华") : classifyTreeSector(node.x, node.y);
  const landmark = findNearestLandmark(baseMap, node);
  const nearestLandmarkName =
    landmark !== undefined ? getPreferredDisplayName(landmark) : undefined;
  const smallLabelZh = node.kind === "small" ? node.nameZh : undefined;
  const displayName = getPreferredDisplayName(node);

  const landmarkPart = nearestLandmarkName !== undefined ? `·近「${nearestLandmarkName}」` : "";
  const locationPart =
    ring === "升华岛"
      ? `升华岛(${sector})${landmarkPart}`
      : `${clockLabel}·${sector}${ring}${landmarkPart}`;

  const summary =
    node.kind === "small" && smallLabelZh !== undefined
      ? `#${node.nodeId} ${smallLabelZh} · ${locationPart}`
      : `#${node.nodeId} · ${locationPart}`;

  return {
    nodeId: node.nodeId,
    clockHour,
    clockLabel,
    sector,
    ring,
    ...(landmark !== undefined ? { nearestLandmarkId: landmark.nodeId } : {}),
    ...(nearestLandmarkName !== undefined ? { nearestLandmarkName } : {}),
    ...(smallLabelZh !== undefined ? { smallLabelZh } : {}),
    displayName,
    summary,
  };
}

/** Batch-resolve Layer 0 anchor labels for a list of node IDs in deterministic ascending order. */
export function describeNodeAnchors(
  baseMap: TreeVizBaseMap,
  nodeIds: readonly number[],
): ReadonlyMap<number, NodeAnchorInfo> {
  const out = new Map<number, NodeAnchorInfo>();
  const unique = [...new Set(nodeIds)].sort((a, b) => a - b);
  for (const id of unique) {
    const info = describeNodeAnchor(baseMap, id);
    if (info !== undefined) {
      out.set(id, info);
    }
  }
  return out;
}
