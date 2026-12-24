// SPDX-License-Identifier: GPL-3.0-only
import { performance } from "node:perf_hooks";
import {
  buildSvgNodeSets,
  escapeXml,
  renderLegendColumn,
  renderMinimapGroup,
  renderSvgCallouts,
  renderSvgEdgesAndPaths,
  renderSvgJewelsAndNodes,
  type SvgViewportTransform,
} from "./svg_layers.js";
import {
  MAIN_TREE_DEFAULT_BOUNDS,
  type RenderSvgOptions,
  type RenderSvgResult,
  type TreeScene,
  type TreeSceneTab,
  type TreeVizBaseMap,
  type TreeVizViewportBounds,
} from "./types.js";

export { escapeXml };

function isFiniteBounds(b: TreeVizViewportBounds): boolean {
  return (
    Number.isFinite(b.minX) &&
    Number.isFinite(b.maxX) &&
    Number.isFinite(b.minY) &&
    Number.isFinite(b.maxY) &&
    b.maxX > b.minX &&
    b.maxY > b.minY
  );
}

function sanitizeBounds(b: TreeVizViewportBounds): TreeVizViewportBounds {
  return isFiniteBounds(b) ? b : MAIN_TREE_DEFAULT_BOUNDS;
}

function resolveActiveTab(scene: TreeScene, tabId: string | undefined): TreeSceneTab {
  if (tabId !== undefined) {
    const matched = scene.tabs.find((t) => t.id === tabId);
    if (matched !== undefined) return matched;
  }
  if (scene.tabs.length > 0 && scene.tabs[0] !== undefined) {
    return scene.tabs[0];
  }
  return {
    id: "root",
    label: scene.title,
    allocated: scene.allocated,
    ...(scene.diff !== undefined ? { diff: scene.diff } : {}),
    weaponSets: scene.weaponSets,
    jewels: scene.jewels,
    overlapHotspots: scene.overlapHotspots,
    paths: scene.paths,
    callouts: scene.callouts,
    focusNodeIds: scene.focusNodeIds,
    ...(scene.ascendClassName !== undefined ? { ascendancyName: scene.ascendClassName } : {}),
  };
}

function clampToBounds(
  focus: TreeVizViewportBounds,
  outer: TreeVizViewportBounds,
): TreeVizViewportBounds {
  const safeOuter = sanitizeBounds(outer);
  const clamped: TreeVizViewportBounds = {
    minX: Math.max(safeOuter.minX, focus.minX),
    maxX: Math.min(safeOuter.maxX, focus.maxX),
    minY: Math.max(safeOuter.minY, focus.minY),
    maxY: Math.min(safeOuter.maxY, focus.maxY),
  };
  return isFiniteBounds(clamped) ? clamped : safeOuter;
}

/**
 * Compute tight main-tree focus bounding box prioritizing:
 * explicit `focusNodeIds` -> Diff (`added`/`removed`) -> Jewel rings/circles -> Paths -> Allocated -> full main tree.
 */
export function computeSvgFocusBounds(
  baseMap: TreeVizBaseMap,
  tab: TreeSceneTab,
  padding = 700,
): TreeVizViewportBounds {
  const safeMainBounds = sanitizeBounds(baseMap.mainBounds);
  const safePadding = Number.isFinite(padding) && padding >= 0 ? padding : 700;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let hasAny = false;

  const includePoint = (x: number, y: number, extra = 0): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(extra)) {
      return;
    }
    const safeExtra = Math.max(0, extra);
    hasAny = true;
    if (x - safeExtra < minX) minX = x - safeExtra;
    if (x + safeExtra > maxX) maxX = x + safeExtra;
    if (y - safeExtra < minY) minY = y - safeExtra;
    if (y + safeExtra > maxY) maxY = y + safeExtra;
  };
  const includeIds = (ids: readonly number[]): void => {
    for (const id of ids) {
      const n = baseMap.nodes.get(id);
      if (n !== undefined && !n.isAscendancy) {
        includePoint(n.x, n.y, 120);
      }
    }
  };

  if (tab.focusNodeIds.length > 0) {
    includeIds(tab.focusNodeIds);
  }
  if (
    !hasAny &&
    tab.diff !== undefined &&
    (tab.diff.added.length > 0 || tab.diff.removed.length > 0)
  ) {
    includeIds(tab.diff.added);
    includeIds(tab.diff.removed);
  }
  if (!hasAny && tab.jewels.length > 0) {
    for (const j of tab.jewels) {
      switch (j.kind) {
        case "controlled_metamorphosis":
          includePoint(j.centerX, j.centerY, j.outerRadius);
          includeIds(j.shortestPathNodeIds);
          break;
        case "megalomaniac":
        case "anoint":
          includeIds(j.targetNodeIds);
          break;
        case "time_lost":
        case "against_the_darkness":
        case "from_nothing":
        case "entwined_realities":
        case "undying_hate":
          includePoint(j.centerX, j.centerY, j.radius);
          break;
      }
    }
  }
  if (!hasAny && tab.paths.length > 0) {
    for (const p of tab.paths) includeIds(p.nodeIds);
  }
  if (!hasAny && tab.allocated.length > 0) {
    includeIds(tab.allocated);
  }
  if (
    !hasAny ||
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY)
  ) {
    return safeMainBounds;
  }

  const raw: TreeVizViewportBounds = {
    minX: minX - safePadding,
    maxX: maxX + safePadding,
    minY: minY - safePadding,
    maxY: maxY + safePadding,
  };
  const clamped = clampToBounds(raw, safeMainBounds);
  const w = clamped.maxX - clamped.minX;
  const h = clamped.maxY - clamped.minY;
  if (w < 1200 || h < 1200) {
    const cx = (clamped.minX + clamped.maxX) / 2;
    const cy = (clamped.minY + clamped.maxY) / 2;
    const half = Math.max(650, w / 2, h / 2);
    return clampToBounds(
      { minX: cx - half, maxX: cx + half, minY: cy - half, maxY: cy + half },
      safeMainBounds,
    );
  }
  return clamped;
}

/**
 * Render Tier 2 focused two-column SVG (`< 10ms`, zero native deps):
 * left column zooms onto the Diff / Jewel / Path focus bounding box with bottom-left full-tree
 * minimap and 2D non-overlapping callouts; right column renders the Chinese legend & anchors.
 */
export function renderTreeSceneSvg(
  baseMap: TreeVizBaseMap,
  scene: TreeScene,
  options: RenderSvgOptions = {},
): RenderSvgResult {
  const startMs = performance.now();
  const rawW = options.width !== undefined && Number.isFinite(options.width) ? options.width : 1080;
  const rawH =
    options.height !== undefined && Number.isFinite(options.height) ? options.height : 680;
  const totalW = Math.max(480, Math.trunc(rawW));
  const totalH = Math.max(360, Math.trunc(rawH));
  const showLegend = options.showLegend !== false;
  const legendW = showLegend ? Math.min(300, Math.floor(totalW * 0.28)) : 0;
  const mainW = totalW - legendW;
  const tab = resolveActiveTab(scene, options.tabId);
  const focus = sanitizeBounds(computeSvgFocusBounds(baseMap, tab, options.padding ?? 700));

  const spanX = Math.max(1, focus.maxX - focus.minX);
  const spanY = Math.max(1, focus.maxY - focus.minY);
  const rawScale = Math.min((mainW - 32) / spanX, (totalH - 32) / spanY);
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  const fcx = (focus.minX + focus.maxX) / 2;
  const fcy = (focus.minY + focus.maxY) / 2;
  const vp: SvgViewportTransform = {
    mainW,
    totalH,
    scale,
    toSx: (wx: number): number =>
      Number.isFinite(wx) ? mainW / 2 + (wx - fcx) * scale : mainW / 2,
    toSy: (wy: number): number =>
      Number.isFinite(wy) ? totalH / 2 + (wy - fcy) * scale : totalH / 2,
    inFocus: (wx: number, wy: number, margin = 400): boolean =>
      Number.isFinite(wx) &&
      Number.isFinite(wy) &&
      Number.isFinite(margin) &&
      wx >= focus.minX - margin &&
      wx <= focus.maxX + margin &&
      wy >= focus.minY - margin &&
      wy <= focus.maxY + margin,
  };

  const sets = buildSvgNodeSets(tab);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">`,
    `<defs><clipPath id="main-clip"><rect x="0" y="0" width="${mainW}" height="${totalH}"/></clipPath></defs>`,
    `<rect x="0" y="0" width="${totalW}" height="${totalH}" fill="#0b0f17"/>`,
    `<g clip-path="url(#main-clip)">`,
    renderSvgEdgesAndPaths(baseMap, tab, sets, vp),
    renderSvgJewelsAndNodes(baseMap, scene, tab, sets, vp),
    renderSvgCallouts(baseMap, tab, vp),
  ];

  if (options.showMinimap !== false) {
    const mapSize = Math.min(156, Math.floor(Math.min(mainW, totalH) * 0.28));
    parts.push(renderMinimapGroup(baseMap, focus, 12, totalH - mapSize - 12, mapSize));
  }

  parts.push(`</g>`);
  if (showLegend) {
    parts.push(renderLegendColumn(scene, tab, mainW, legendW, totalH));
  }
  parts.push(`</svg>`);

  const svg = parts.join("");
  const renderMs = Math.round((performance.now() - startMs) * 100) / 100;
  return {
    svg,
    byteLength: Buffer.byteLength(svg, "utf8"),
    focusBounds: focus,
    renderMs,
  };
}
