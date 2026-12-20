// SPDX-License-Identifier: GPL-3.0-only
import type { TreeVizArc } from "./types.js";

/** Sentinel orbit value found on 232 edges in PoE2 1.0 `tree_1_0.lua.gz` — always renders as a straight line. */
export const ORBIT_STRAIGHT_SENTINEL = 2_147_483_647;

function finalizeShortArc(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
  r: number,
): TreeVizArc | undefined {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r <= 0) {
    return undefined;
  }
  let angle1 = Math.atan2(y1 - cy, x1 - cx);
  let angle2 = Math.atan2(y2 - cy, x2 - cx);
  if (!Number.isFinite(angle1) || !Number.isFinite(angle2)) {
    return undefined;
  }
  if (angle1 > angle2) {
    const tmp = angle1;
    angle1 = angle2;
    angle2 = tmp;
  }
  let arcAngle = angle2 - angle1;
  if (arcAngle >= Math.PI) {
    const tmp = angle1;
    angle1 = angle2;
    angle2 = tmp;
    arcAngle = Math.PI * 2 - arcAngle;
  }
  const endAngle = angle1 + arcAngle;
  const startX = cx + r * Math.cos(angle1);
  const startY = cy + r * Math.sin(angle1);
  const endX = cx + r * Math.cos(endAngle);
  const endY = cy + r * Math.sin(endAngle);
  if (
    !Number.isFinite(startX) ||
    !Number.isFinite(startY) ||
    !Number.isFinite(endX) ||
    !Number.isFinite(endY)
  ) {
    return undefined;
  }
  return { cx, cy, radius: r, startAngle: angle1, endAngle, startX, startY, endX, endY };
}

/**
 * Exact PoB2 `PassiveTree.lua` (`BuildConnector`) short-arc geometry for nonzero connection `orbit`.
 * Returns `undefined` (degrading safely to a straight connector) for non-finite coordinates,
 * `orbit === 0`, sentinel `2147483647`, out-of-bounds `|orbit| >= orbitRadii.length`,
 * coincident endpoints (`dist <= 1e-6`), or chord exceeding diameter (`dist >= 2 * r`).
 */
export function computeConnectorArc(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  orbit: number,
  orbitRadii: readonly number[],
): TreeVizArc | undefined {
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2) ||
    !Number.isInteger(orbit) ||
    orbit === 0 ||
    orbit === ORBIT_STRAIGHT_SENTINEL
  ) {
    return undefined;
  }
  const absOrbit = Math.abs(orbit);
  if (absOrbit >= orbitRadii.length) {
    return undefined;
  }
  const r = orbitRadii[absOrbit];
  if (r === undefined || !Number.isFinite(r) || r <= 0) {
    return undefined;
  }

  const dx = x2 - x1;
  const dy = y2 - y1;
  const distSq = dx * dx + dy * dy;
  const dist = Math.sqrt(distSq);
  if (!Number.isFinite(dist) || dist <= 1e-6 || dist >= r * 2) {
    return undefined;
  }

  const radicand = r * r - distSq / 4;
  if (!Number.isFinite(radicand) || radicand < 0) {
    return undefined;
  }
  const perp = Math.sqrt(radicand) * (orbit > 0 ? 1 : -1);
  const cx = x1 + dx / 2 + perp * (dy / dist);
  const cy = y1 + dy / 2 - perp * (dx / dist);
  return finalizeShortArc(x1, y1, x2, y2, cx, cy, r);
}

/**
 * PoB2 `PassiveTree.lua` (`BuildConnector`) same-group same-orbit short-arc branch:
 * when `edge.orbit === 0` and both endpoints share `groupId >= 0` and `node.orbit > 0`,
 * connect them along the group's concentric orbit circle centered at `(gx, gy)`.
 */
export function computeGroupOrbitArc(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  gx: number,
  gy: number,
  nodeOrbit: number,
  orbitRadii: readonly number[],
): TreeVizArc | undefined {
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2) ||
    !Number.isFinite(gx) ||
    !Number.isFinite(gy) ||
    !Number.isInteger(nodeOrbit) ||
    nodeOrbit <= 0 ||
    nodeOrbit >= orbitRadii.length
  ) {
    return undefined;
  }
  const r = orbitRadii[nodeOrbit];
  if (r === undefined || !Number.isFinite(r) || r <= 0) {
    return undefined;
  }
  const dist = Math.hypot(x2 - x1, y2 - y1);
  if (!Number.isFinite(dist) || dist <= 1e-6) {
    return undefined;
  }
  return finalizeShortArc(x1, y1, x2, y2, gx, gy, r);
}
