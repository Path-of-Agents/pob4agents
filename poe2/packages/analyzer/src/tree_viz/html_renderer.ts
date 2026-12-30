// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, resolveSchemaErrorCode } from "@pob4agents/core";
import { TREE_VIZ_HTML_CLIENT_CORE } from "./html_client.js";
import { TREE_VIZ_HTML_CLIENT_UI } from "./html_client_ui.js";
import { TREE_VIZ_HTML_STYLES } from "./html_styles.js";
import { sanitizeHexColor, sanitizeSingleLineText } from "./scene_builder.js";
import {
  MAX_CALLOUT_COUNT,
  MAX_CALLOUT_TEXT_CHARS,
  MAX_SCENE_TITLE_CHARS,
  MAX_TREE_VIZ_TABS,
  type RenderHtmlOptions,
  type RenderHtmlResult,
  type TreeJewelOverlay,
  type TreeScene,
  type TreeSceneTab,
  type TreeVizBaseMap,
  type TreeVizEdge,
  type TreeVizNode,
  type TreeVizNodeKind,
} from "./types.js";

/** Hard maximum byte budget for Tier 1 single-file interactive HTML (< 512 KB). */
export const MAX_TREE_VIZ_HTML_BYTES = 512 * 1024;

const KIND_CODE: Readonly<Record<TreeVizNodeKind, number>> = {
  classStart: 0,
  ascendancyStart: 1,
  keystone: 2,
  notable: 3,
  jewelSocket: 4,
  mastery: 5,
  small: 6,
};

/**
 * Strictly escape JSON embedded inside `<script>` tags so `<`, `>`, `&`, `\u2028`, `\u2029`
 * can never break out of `<script>` or inject HTML/JS payloads.
 */
export function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function encodeNodeFlags(node: TreeVizNode): number {
  let mask = 0;
  if (node.isQuestReward) mask |= 1;
  if (node.isOnlyWeaponSet) mask |= 2;
  if (node.containJewelSocket) mask |= 4;
  if (node.isSwitchable) mask |= 8;
  if (node.isBlighted) mask |= 16;
  return mask;
}

interface SerializedJewelOverlay {
  readonly kind: TreeJewelOverlay["kind"];
  readonly label: string;
  readonly color: string;
  readonly cx?: number | undefined;
  readonly cy?: number | undefined;
  readonly inR?: number | undefined;
  readonly outR?: number | undefined;
  readonly r?: number | undefined;
  readonly hits?: readonly number[] | undefined;
  readonly path?: readonly number[] | undefined;
  readonly targets?: readonly number[] | undefined;
  readonly r01?: string | undefined;
  readonly liveSimulated?: boolean | undefined;
  readonly conquerorType?: string | undefined;
  readonly conquered?:
    | readonly {
        readonly id: number;
        readonly name: string;
        readonly orig?: string | undefined;
        readonly desecrated?: boolean | undefined;
        readonly conquerorType?: string | undefined;
      }[]
    | undefined;
}

function serializeJewel(j: TreeJewelOverlay): SerializedJewelOverlay {
  const safeColor = sanitizeHexColor(j.color, "#f59e0b");
  switch (j.kind) {
    case "controlled_metamorphosis":
      return {
        kind: j.kind,
        label: sanitizeSingleLineText(j.label, MAX_CALLOUT_TEXT_CHARS),
        color: safeColor,
        cx: Math.round(j.centerX),
        cy: Math.round(j.centerY),
        inR: Math.round(j.innerRadius),
        outR: Math.round(j.outerRadius),
        hits: j.hitNodeIds,
        ...(j.shortestPathNodeIds.length > 0 ? { path: j.shortestPathNodeIds } : {}),
      };
    case "megalomaniac":
    case "anoint":
      return {
        kind: j.kind,
        label: sanitizeSingleLineText(j.label, MAX_CALLOUT_TEXT_CHARS),
        color: safeColor,
        targets: j.targetNodeIds,
      };
    case "undying_hate":
      return {
        kind: j.kind,
        label: sanitizeSingleLineText(j.label, MAX_CALLOUT_TEXT_CHARS),
        color: safeColor,
        cx: Math.round(j.centerX),
        cy: Math.round(j.centerY),
        r: Math.round(j.radius),
        hits: j.hitNodeIds,
        ...(j.r01Disclaimer !== undefined ? { r01: j.r01Disclaimer } : {}),
        ...(j.liveSimulated ? { liveSimulated: true } : {}),
        ...(j.conquerorType !== undefined ? { conquerorType: j.conquerorType } : {}),
        ...(j.conqueredNotables !== undefined && j.conqueredNotables.length > 0
          ? {
              conquered: j.conqueredNotables.map((c) => ({
                id: c.nodeId,
                name: sanitizeSingleLineText(c.nameZh ?? c.name, 48),
                ...(c.originalName !== undefined
                  ? { orig: sanitizeSingleLineText(c.originalName, 48) }
                  : {}),
                ...(c.desecrated ? { desecrated: true } : {}),
                ...(c.conquerorType !== undefined ? { conquerorType: c.conquerorType } : {}),
              })),
            }
          : {}),
      };
    case "time_lost":
    case "against_the_darkness":
    case "from_nothing":
    case "entwined_realities":
      return {
        kind: j.kind,
        label: sanitizeSingleLineText(j.label, MAX_CALLOUT_TEXT_CHARS),
        color: safeColor,
        cx: Math.round(j.centerX),
        cy: Math.round(j.centerY),
        r: Math.round(j.radius),
        hits: j.hitNodeIds,
      };
  }
}

function encodePackedEdge(
  baseMap: TreeVizBaseMap,
  edge: TreeVizEdge,
  aIdx: number,
  bIdx: number,
): number[] {
  if (edge.orbit !== 0) {
    return [aIdx, bIdx, edge.orbit];
  }
  if (edge.arc === undefined) {
    return [aIdx, bIdx];
  }
  const fromNode = baseMap.nodes.get(edge.from);
  const toNode = baseMap.nodes.get(edge.to);
  if (
    fromNode !== undefined &&
    toNode !== undefined &&
    fromNode.orbit !== undefined &&
    fromNode.orbit > 0
  ) {
    const dx = toNode.x - fromNode.x;
    const dy = toNode.y - fromNode.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 1e-6 && dist < edge.arc.radius * 2 - 1e-3) {
      const mx = fromNode.x + dx / 2;
      const my = fromNode.y + dy / 2;
      const dot = (edge.arc.cx - mx) * dy - (edge.arc.cy - my) * dx;
      const signedOrbit = dot >= 0 ? fromNode.orbit : -fromNode.orbit;
      return [aIdx, bIdx, signedOrbit];
    }
  }
  return [
    aIdx,
    bIdx,
    0,
    Math.round(edge.arc.cx),
    Math.round(edge.arc.cy),
    Math.round(edge.arc.radius),
  ];
}

function serializeView(tab: TreeSceneTab): Record<string, unknown> {
  return {
    id: tab.id,
    label: sanitizeSingleLineText(tab.label, 48),
    alloc: tab.allocated,
    ...(tab.diff !== undefined ? { diff: tab.diff } : {}),
    ws: tab.weaponSets,
    jewels: tab.jewels.map(serializeJewel),
    hotspots: tab.overlapHotspots.map((h) => ({ ids: h.nodeIds, count: h.overlapCount })),
    paths: tab.paths.map((p) => ({
      id: p.id,
      label: sanitizeSingleLineText(p.label, MAX_CALLOUT_TEXT_CHARS),
      ids: p.nodeIds,
      color: sanitizeHexColor(p.color, "#fb923c"),
      ...(p.dashed ? { dashed: true } : {}),
    })),
    callouts: tab.callouts.slice(0, MAX_CALLOUT_COUNT).map((c) => ({
      id: c.nodeId,
      text: sanitizeSingleLineText(c.text, MAX_CALLOUT_TEXT_CHARS),
      ...(c.accent !== undefined ? { accent: c.accent } : {}),
    })),
    focus: tab.focusNodeIds,
  };
}

function packCompactTreeData(
  baseMap: TreeVizBaseMap,
  scene: TreeScene,
  options: RenderHtmlOptions,
): {
  readonly payload: Record<string, unknown>;
  readonly nodeCount: number;
  readonly edgeCount: number;
} {
  const strings: string[] = [];
  const strIndex = new Map<string, number>();
  const intern = (s: string): number => {
    const existing = strIndex.get(s);
    if (existing !== undefined) return existing;
    const idx = strings.length;
    strings.push(s);
    strIndex.set(s, idx);
    return idx;
  };

  const statTuples: number[][] = [];
  const statTupleIndex = new Map<string, number>();
  const internStats = (stats: readonly string[]): number => {
    if (stats.length === 0) return -1;
    const indices = stats.map((line) => intern(line));
    const key = indices.join(",");
    const existing = statTupleIndex.get(key);
    if (existing !== undefined) return existing;
    const idx = statTuples.length;
    statTuples.push(indices);
    statTupleIndex.set(key, idx);
    return idx;
  };

  const mainIdxById = new Map<number, number>();
  const packedNodes: number[][] = [];
  for (const id of baseMap.mainNodeIds) {
    const node = baseMap.nodes.get(id);
    if (node === undefined) continue;
    mainIdxById.set(id, packedNodes.length);
    const nIdx = intern(node.name);
    const zIdx = node.nameZh !== undefined && node.nameZh.length > 0 ? intern(node.nameZh) : -1;
    const sIdx = internStats(node.stats);
    const flags = encodeNodeFlags(node);
    const row = [
      node.nodeId,
      Math.round(node.x),
      Math.round(node.y),
      KIND_CODE[node.kind],
      nIdx,
      zIdx,
      sIdx,
    ];
    if (flags !== 0) row.push(flags);
    packedNodes.push(row);
  }

  const packedEdges: number[][] = [];
  for (const edge of baseMap.mainEdges) {
    const a = mainIdxById.get(edge.from);
    const b = mainIdxById.get(edge.to);
    if (a === undefined || b === undefined) continue;
    packedEdges.push(encodePackedEdge(baseMap, edge, a, b));
  }

  const rootTab: TreeSceneTab = {
    id: "root",
    label: sanitizeSingleLineText(scene.title, 48),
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

  const anchorList: Array<{ readonly id: number; readonly summary: string }> = [];
  const anchorById: Record<string, string> = Object.assign(Object.create(null), {});
  for (const [id, info] of scene.anchors.entries()) {
    const safeSummary = sanitizeSingleLineText(info.summary, MAX_CALLOUT_TEXT_CHARS);
    anchorList.push({ id, summary: safeSummary });
    anchorById[String(id)] = safeSummary;
  }

  let ascIslandPayload: Record<string, unknown> | undefined;
  const activeAscName = scene.ascendClassName;
  if (options.includeAscendancyPanel !== false && activeAscName !== undefined) {
    const island = baseMap.ascendancyIslands.get(activeAscName);
    if (island !== undefined) {
      const ascIdxById = new Map<number, number>();
      const ascNodes: number[][] = [];
      for (const nid of island.nodeIds) {
        const nd = baseMap.nodes.get(nid);
        if (nd === undefined) continue;
        ascIdxById.set(nid, ascNodes.length);
        ascNodes.push([
          nd.nodeId,
          Math.round(nd.x),
          Math.round(nd.y),
          KIND_CODE[nd.kind],
          0,
          0,
          0,
          encodeNodeFlags(nd),
        ]);
      }
      const ascEdges: number[][] = [];
      for (const e of island.edges) {
        const a = ascIdxById.get(e.from);
        const b = ascIdxById.get(e.to);
        if (a !== undefined && b !== undefined) ascEdges.push([a, b]);
      }
      ascIslandPayload = {
        name: island.ascendancyName,
        ...(island.ascendancyNameZh !== undefined ? { zh: island.ascendancyNameZh } : {}),
        bounds: island.bounds,
        nodes: ascNodes,
        edges: ascEdges,
      };
    }
  }

  return {
    nodeCount: packedNodes.length,
    edgeCount: packedEdges.length,
    payload: {
      title: sanitizeSingleLineText(scene.title, MAX_SCENE_TITLE_CHARS),
      treeVersion: scene.treeVersion,
      mainBounds: baseMap.mainBounds,
      R: baseMap.orbitRadii,
      S: strings,
      T: statTuples,
      N: packedNodes,
      E: packedEdges,
      anoints: scene.anoints,
      activeTabId: options.activeTabId ?? scene.tabs[0]?.id ?? "root",
      rootView: serializeView(rootTab),
      tabs: scene.tabs.slice(0, MAX_TREE_VIZ_TABS).map(serializeView),
      anchors: anchorList,
      anchorById,
      ...(ascIslandPayload !== undefined ? { ascIsland: ascIslandPayload } : {}),
    },
  };
}

/**
 * Render a zero-network, single-file interactive Canvas2D HTML document (`< 512 KB`)
 * for Tier 1 harnesses (Orca inline visual / local `--open` fallback / MCP Apps).
 */
export function renderTreeSceneHtml(
  baseMap: TreeVizBaseMap,
  scene: TreeScene,
  options: RenderHtmlOptions = {},
): RenderHtmlResult {
  const safeTitle = sanitizeSingleLineText(scene.title, MAX_SCENE_TITLE_CHARS);
  const safeSubtitle =
    scene.subtitle !== undefined
      ? sanitizeSingleLineText(scene.subtitle, MAX_SCENE_TITLE_CHARS)
      : "";
  const { payload, nodeCount, edgeCount } = packCompactTreeData(baseMap, scene, options);
  const encodedJson = escapeInlineJson(payload);

  const html = [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtmlText(safeTitle)}</title>`,
    `<style>${TREE_VIZ_HTML_STYLES}</style>`,
    "</head>",
    "<body>",
    '<div id="app">',
    '  <div id="topbar">',
    '    <div class="title-box">',
    `      <div class="title-main">${escapeHtmlText(safeTitle)}</div>`,
    safeSubtitle.length > 0
      ? `      <div class="title-sub">${escapeHtmlText(safeSubtitle)}</div>`
      : "",
    "    </div>",
    '    <div id="tabs"></div>',
    '    <div class="controls">',
    '      <input id="search" type="search" placeholder="搜索节点中/英/ID..." autocomplete="off">',
    '      <span id="search-count"></span>',
    '      <button id="btn-fit" type="button" class="ctrl-btn">聚焦区域</button>',
    '      <button id="btn-full" type="button" class="ctrl-btn">全树视图</button>',
    '      <button id="btn-asc" type="button" class="ctrl-btn" style="display:none">升华岛</button>',
    '      <button id="btn-png" type="button" class="ctrl-btn">导出 PNG</button>',
    "    </div>",
    "  </div>",
    '  <div id="stage">',
    '    <canvas id="tree-canvas"></canvas>',
    '    <div id="status"></div>',
    '    <div id="legend"></div>',
    '    <div id="asc-panel"><div id="asc-head"><span id="asc-title">升华岛</span></div><canvas id="asc-canvas"></canvas></div>',
    '    <div id="tooltip"></div>',
    "  </div>",
    "</div>",
    `<script id="tree-viz-data" type="application/json">${encodedJson}</script>`,
    `<script>${TREE_VIZ_HTML_CLIENT_CORE}\n${TREE_VIZ_HTML_CLIENT_UI}</script>`,
    "</body>",
    "</html>",
  ]
    .filter((line) => line.length > 0)
    .join("\n");

  const byteLength = Buffer.byteLength(html, "utf8");
  if (byteLength > MAX_TREE_VIZ_HTML_BYTES) {
    throw new AppError(
      resolveSchemaErrorCode("POE2-TREE-VIZ-HTML-TOO-LARGE", "POE2-INVALID-ARGS"),
      "InvalidArgs",
      `Rendered Tier 1 interactive HTML (${byteLength} bytes) exceeds hard budget (${MAX_TREE_VIZ_HTML_BYTES} bytes).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        ruleId: "POE2_TREE_VIZ_HTML_TOO_LARGE",
        details: { byteLength, maxBytes: MAX_TREE_VIZ_HTML_BYTES },
      },
    );
  }
  return {
    html,
    byteLength,
    nodeCount,
    edgeCount,
    tabCount: Math.max(1, Math.min(scene.tabs.length, MAX_TREE_VIZ_TABS)),
  };
}
