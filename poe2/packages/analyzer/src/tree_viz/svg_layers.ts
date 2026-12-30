// SPDX-License-Identifier: GPL-3.0-only
import { layoutCalloutBoxes } from "./callout_layout.js";
import { sanitizeHexColor, sanitizeSingleLineText } from "./scene_builder.js";
import {
  MAIN_TREE_DEFAULT_BOUNDS,
  MAX_CALLOUT_COUNT,
  MAX_CALLOUT_TEXT_CHARS,
  MAX_SCENE_TITLE_CHARS,
  type TreeCallout,
  type TreeJewelOverlay,
  type TreeScene,
  type TreeSceneTab,
  type TreeVizBaseMap,
  type TreeVizViewportBounds,
} from "./types.js";

const ACCENT_COLORS: Readonly<Record<NonNullable<TreeCallout["accent"]>, string>> = {
  gold: "#f59e0b",
  green: "#22c55e",
  red: "#ef4444",
  cyan: "#38bdf8",
  amber: "#fbbf24",
  purple: "#a855f7",
};

export interface SvgViewportTransform {
  readonly mainW: number;
  readonly totalH: number;
  readonly scale: number;
  readonly toSx: (wx: number) => number;
  readonly toSy: (wy: number) => number;
  readonly inFocus: (wx: number, wy: number, margin?: number) => boolean;
}

export interface SvgNodeSets {
  readonly allocSet: ReadonlySet<number>;
  readonly addSet: ReadonlySet<number>;
  readonly remSet: ReadonlySet<number>;
  readonly keptSet: ReadonlySet<number>;
  readonly ws1: ReadonlySet<number>;
  readonly ws2: ReadonlySet<number>;
  readonly ws3: ReadonlySet<number>;
  readonly ringHits: ReadonlySet<number>;
}

function isIllegalXmlCodeUnit(code: number): boolean {
  return (
    code <= 0x08 ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    code === 0x7f ||
    code === 0xfffe ||
    code === 0xffff
  );
}

/**
 * Strict XML 1.0 text & attribute escaper:
 * escapes `& < > " '`, strips illegal control chars, `U+FFFE`/`U+FFFF`,
 * and lone UTF-16 surrogates (`\uD800-\uDFFF`) while preserving valid surrogate pairs.
 */
export function escapeXml(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text.charAt(i) + text.charAt(i + 1);
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    if (isIllegalXmlCodeUnit(code)) continue;
    const ch = text.charAt(i);
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&apos;";
    else out += ch;
  }
  return out;
}

export function fmtSvgNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return (Math.round(n * 10) / 10).toString();
}

export function buildSvgNodeSets(tab: TreeSceneTab): SvgNodeSets {
  const ringHits = new Set<number>();
  for (const j of tab.jewels) {
    switch (j.kind) {
      case "controlled_metamorphosis":
      case "time_lost":
      case "against_the_darkness":
      case "from_nothing":
      case "entwined_realities":
      case "undying_hate":
        for (const id of j.hitNodeIds) ringHits.add(id);
        break;
      case "megalomaniac":
      case "anoint":
        break;
    }
  }
  return {
    allocSet: new Set<number>(tab.allocated),
    addSet: new Set<number>(tab.diff?.added ?? []),
    remSet: new Set<number>(tab.diff?.removed ?? []),
    keptSet: new Set<number>(tab.diff?.kept ?? []),
    ws1: new Set<number>(tab.weaponSets.ws1),
    ws2: new Set<number>(tab.weaponSets.ws2),
    ws3: new Set<number>(tab.weaponSets.ws3),
    ringHits,
  };
}

function buildStarPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? r : r * 0.46;
    pts.push(`${fmtSvgNum(cx + Math.cos(ang) * rad)},${fmtSvgNum(cy + Math.sin(ang) * rad)}`);
  }
  return pts.join(" ");
}

export function renderSvgEdgesAndPaths(
  baseMap: TreeVizBaseMap,
  tab: TreeSceneTab,
  sets: SvgNodeSets,
  vp: SvgViewportTransform,
): string {
  const parts: string[] = [];
  const basePathD: string[] = [];
  const hiEdgeMarkup: string[] = [];
  const { allocSet, addSet, remSet, keptSet, ws1, ws2, ws3 } = sets;

  for (const edge of baseMap.mainEdges) {
    const a = baseMap.nodes.get(edge.from);
    const b = baseMap.nodes.get(edge.to);
    if (a === undefined || b === undefined) continue;
    if (
      !Number.isFinite(a.x) ||
      !Number.isFinite(a.y) ||
      !Number.isFinite(b.x) ||
      !Number.isFinite(b.y)
    ) {
      continue;
    }
    if (!vp.inFocus(a.x, a.y) && !vp.inFocus(b.x, b.y)) continue;

    let d: string;
    if (
      edge.arc !== undefined &&
      Number.isFinite(edge.arc.radius) &&
      edge.arc.radius > 0 &&
      Number.isFinite(edge.arc.startX) &&
      Number.isFinite(edge.arc.startY) &&
      Number.isFinite(edge.arc.endX) &&
      Number.isFinite(edge.arc.endY)
    ) {
      const r = edge.arc.radius * vp.scale;
      d = `M${fmtSvgNum(vp.toSx(edge.arc.startX))} ${fmtSvgNum(vp.toSy(edge.arc.startY))}A${fmtSvgNum(r)} ${fmtSvgNum(r)} 0 0 1 ${fmtSvgNum(vp.toSx(edge.arc.endX))} ${fmtSvgNum(vp.toSy(edge.arc.endY))}`;
    } else {
      d = `M${fmtSvgNum(vp.toSx(a.x))} ${fmtSvgNum(vp.toSy(a.y))}L${fmtSvgNum(vp.toSx(b.x))} ${fmtSvgNum(vp.toSy(b.y))}`;
    }
    basePathD.push(d);

    let hiColor: string | null = null;
    if (
      (addSet.has(a.nodeId) || addSet.has(b.nodeId)) &&
      (addSet.has(a.nodeId) || allocSet.has(a.nodeId) || keptSet.has(a.nodeId)) &&
      (addSet.has(b.nodeId) || allocSet.has(b.nodeId) || keptSet.has(b.nodeId))
    ) {
      hiColor = "#22c55e";
    } else if (
      (remSet.has(a.nodeId) || remSet.has(b.nodeId)) &&
      (remSet.has(a.nodeId) || keptSet.has(a.nodeId)) &&
      (remSet.has(b.nodeId) || keptSet.has(b.nodeId))
    ) {
      hiColor = "#ef4444";
    } else if (ws3.has(a.nodeId) && ws3.has(b.nodeId)) {
      hiColor = "#818cf8";
    } else if (ws2.has(a.nodeId) && ws2.has(b.nodeId)) {
      hiColor = "#22c55e";
    } else if (ws1.has(a.nodeId) && ws1.has(b.nodeId)) {
      hiColor = "#ef4444";
    } else if (
      (allocSet.has(a.nodeId) || keptSet.has(a.nodeId)) &&
      (allocSet.has(b.nodeId) || keptSet.has(b.nodeId))
    ) {
      hiColor = "#eab308";
    }
    if (hiColor !== null) {
      hiEdgeMarkup.push(
        `<path d="${d}" fill="none" stroke="${hiColor}" stroke-width="2.4" stroke-linecap="round"/>`,
      );
    }
  }
  if (basePathD.length > 0) {
    parts.push(
      `<path d="${basePathD.join("")}" fill="none" stroke="#475569" stroke-opacity="0.38" stroke-width="1.3"/>`,
    );
  }
  parts.push(...hiEdgeMarkup);

  for (const p of tab.paths) {
    const pts: string[] = [];
    for (const id of p.nodeIds) {
      const n = baseMap.nodes.get(id);
      if (n !== undefined && Number.isFinite(n.x) && Number.isFinite(n.y)) {
        pts.push(`${fmtSvgNum(vp.toSx(n.x))},${fmtSvgNum(vp.toSy(n.y))}`);
      }
    }
    if (pts.length >= 2) {
      const dashAttr = p.dashed ? ' stroke-dasharray="6 4"' : "";
      const safePathCol = escapeXml(sanitizeHexColor(p.color, "#fb923c"));
      parts.push(
        `<polyline points="${pts.join(" ")}" fill="none" stroke="${safePathCol}" stroke-width="3"${dashAttr}/>`,
      );
    }
  }
  return parts.join("");
}

export function renderSvgJewelsAndNodes(
  baseMap: TreeVizBaseMap,
  scene: TreeScene,
  tab: TreeSceneTab,
  sets: SvgNodeSets,
  vp: SvgViewportTransform,
): string {
  const parts: string[] = [];
  for (const j of tab.jewels) {
    switch (j.kind) {
      case "controlled_metamorphosis": {
        if (
          !Number.isFinite(j.centerX) ||
          !Number.isFinite(j.centerY) ||
          !Number.isFinite(j.outerRadius) ||
          !Number.isFinite(j.innerRadius) ||
          j.outerRadius <= 0
        ) {
          break;
        }
        const cx = vp.toSx(j.centerX);
        const cy = vp.toSy(j.centerY);
        const outR = j.outerRadius * vp.scale;
        const inR = Math.max(0, j.innerRadius) * vp.scale;
        const col = escapeXml(sanitizeHexColor(j.color, "#f59e0b"));
        const ringPath =
          `M${fmtSvgNum(cx - outR)} ${fmtSvgNum(cy)}a${fmtSvgNum(outR)} ${fmtSvgNum(outR)} 0 1 0 ${fmtSvgNum(outR * 2)} 0a${fmtSvgNum(outR)} ${fmtSvgNum(outR)} 0 1 0 ${fmtSvgNum(-outR * 2)} 0` +
          (inR > 0
            ? `M${fmtSvgNum(cx - inR)} ${fmtSvgNum(cy)}a${fmtSvgNum(inR)} ${fmtSvgNum(inR)} 0 1 1 ${fmtSvgNum(inR * 2)} 0a${fmtSvgNum(inR)} ${fmtSvgNum(inR)} 0 1 1 ${fmtSvgNum(-inR * 2)} 0`
            : "");
        parts.push(
          `<path d="${ringPath}" fill="${col}" fill-opacity="0.16" fill-rule="evenodd"/>`,
          `<circle cx="${fmtSvgNum(cx)}" cy="${fmtSvgNum(cy)}" r="${fmtSvgNum(outR)}" fill="none" stroke="${col}" stroke-width="2"/>`,
        );
        if (inR > 0) {
          parts.push(
            `<circle cx="${fmtSvgNum(cx)}" cy="${fmtSvgNum(cy)}" r="${fmtSvgNum(inR)}" fill="none" stroke="${col}" stroke-width="1.6" stroke-dasharray="6 4"/>`,
          );
        }
        break;
      }
      case "time_lost":
      case "against_the_darkness":
      case "from_nothing":
      case "entwined_realities":
      case "undying_hate": {
        if (
          !Number.isFinite(j.centerX) ||
          !Number.isFinite(j.centerY) ||
          !Number.isFinite(j.radius) ||
          j.radius <= 0
        ) {
          break;
        }
        const cx = vp.toSx(j.centerX);
        const cy = vp.toSy(j.centerY);
        const r = j.radius * vp.scale;
        const col = escapeXml(sanitizeHexColor(j.color, "#38bdf8"));
        const dash =
          j.kind === "undying_hate" || j.kind === "entwined_realities"
            ? ' stroke-dasharray="7 4"'
            : "";
        parts.push(
          `<circle cx="${fmtSvgNum(cx)}" cy="${fmtSvgNum(cy)}" r="${fmtSvgNum(r)}" fill="${col}" fill-opacity="0.13" stroke="${col}" stroke-width="2"${dash}/>`,
        );
        break;
      }
      case "megalomaniac":
      case "anoint":
        break;
    }
  }

  for (const hs of tab.overlapHotspots) {
    for (const id of hs.nodeIds) {
      const n = baseMap.nodes.get(id);
      if (n !== undefined && vp.inFocus(n.x, n.y)) {
        parts.push(
          `<circle cx="${fmtSvgNum(vp.toSx(n.x))}" cy="${fmtSvgNum(vp.toSy(n.y))}" r="${fmtSvgNum(Math.max(8, 90 * vp.scale))}" fill="#facc15" fill-opacity="0.28"/>`,
        );
      }
    }
  }

  const { allocSet, addSet, remSet, keptSet, ws1, ws2, ws3, ringHits } = sets;
  for (const id of baseMap.mainNodeIds) {
    const n = baseMap.nodes.get(id);
    if (n === undefined || !vp.inFocus(n.x, n.y, 180)) continue;
    const baseR =
      n.kind === "keystone"
        ? 80
        : n.kind === "notable"
          ? 56
          : n.kind === "jewelSocket"
            ? 58
            : n.kind === "classStart"
              ? 105
              : 30;
    const r = Math.max(2.2, baseR * vp.scale);
    let fill = "#334155";
    let stroke = "#64748b";
    if (n.kind === "keystone") {
      fill = "#451a03";
      stroke = "#f59e0b";
    } else if (n.kind === "jewelSocket") {
      fill = "#1e1b4b";
      stroke = "#38bdf8";
    }
    if (ringHits.has(id)) {
      fill = "#78350f";
      stroke = "#fbbf24";
    }
    if (allocSet.has(id) || keptSet.has(id)) {
      fill = "#eab308";
      stroke = "#fef08a";
    }
    if (ws1.has(id)) {
      fill = "#ef4444";
      stroke = "#fecaca";
    }
    if (ws2.has(id)) {
      fill = "#22c55e";
      stroke = "#bbf7d0";
    }
    if (ws3.has(id)) {
      fill = "#818cf8";
      stroke = "#e0e7ff";
    }
    if (addSet.has(id)) {
      fill = "#16a34a";
      stroke = "#86efac";
    }
    if (remSet.has(id)) {
      fill = "#dc2626";
      stroke = "#fca5a5";
    }
    parts.push(
      `<circle cx="${fmtSvgNum(vp.toSx(n.x))}" cy="${fmtSvgNum(vp.toSy(n.y))}" r="${fmtSvgNum(r)}" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>`,
    );
  }

  const starIds = new Set<number>(scene.anoints);
  for (const j of tab.jewels) {
    if (j.kind === "anoint" || j.kind === "megalomaniac") {
      for (const id of j.targetNodeIds) starIds.add(id);
    }
  }
  for (const id of starIds) {
    const n = baseMap.nodes.get(id);
    if (n !== undefined && vp.inFocus(n.x, n.y)) {
      parts.push(
        `<polygon points="${buildStarPoints(vp.toSx(n.x), vp.toSy(n.y), Math.max(8, 110 * vp.scale))}" fill="#facc15" stroke="#0b0f17" stroke-width="1.2"/>`,
      );
    }
  }
  return parts.join("");
}

export function renderSvgCallouts(
  baseMap: TreeVizBaseMap,
  tab: TreeSceneTab,
  vp: SvgViewportTransform,
): string {
  const calloutInputs = tab.callouts.slice(0, MAX_CALLOUT_COUNT).flatMap((c) => {
    const n = baseMap.nodes.get(c.nodeId);
    if (n === undefined || !vp.inFocus(n.x, n.y)) return [];
    return [
      {
        nodeId: c.nodeId,
        anchorX: vp.toSx(n.x),
        anchorY: vp.toSy(n.y),
        text: sanitizeSingleLineText(c.text, MAX_CALLOUT_TEXT_CHARS),
        accent: c.accent,
      },
    ];
  });
  for (const j of tab.jewels) {
    if (j.kind !== "undying_hate") continue;
    if (j.r01Disclaimer !== undefined && vp.inFocus(j.centerX, j.centerY)) {
      calloutInputs.push({
        nodeId: j.socketNodeId,
        anchorX: vp.toSx(j.centerX),
        anchorY: vp.toSy(j.centerY),
        text: `[R-01] ${j.label}`,
        accent: "red",
      });
    } else if (j.conqueredNotables !== undefined) {
      for (const c of j.conqueredNotables.slice(0, 6)) {
        const nd = baseMap.nodes.get(c.nodeId);
        if (nd === undefined || !vp.inFocus(nd.x, nd.y)) continue;
        const badge = c.desecrated ? "[亵渎]" : "[征服]";
        const disp = c.nameZh ?? c.name;
        const txt = c.originalName ? `${badge} ${disp} <- ${c.originalName}` : `${badge} ${disp}`;
        calloutInputs.push({
          nodeId: c.nodeId,
          anchorX: vp.toSx(nd.x),
          anchorY: vp.toSy(nd.y),
          text: sanitizeSingleLineText(txt, MAX_CALLOUT_TEXT_CHARS),
          accent: c.desecrated ? "purple" : "cyan",
        });
      }
    }
  }
  const boxes = layoutCalloutBoxes(calloutInputs, {
    minX: 8,
    maxX: vp.mainW - 8,
    minY: 8,
    maxY: vp.totalH - 8,
  });
  const parts: string[] = [];
  for (const b of boxes) {
    const col = ACCENT_COLORS[b.accent];
    parts.push(
      `<line x1="${fmtSvgNum(b.anchorX)}" y1="${fmtSvgNum(b.anchorY)}" x2="${fmtSvgNum(b.boxX + b.width / 2)}" y2="${fmtSvgNum(b.boxY + b.height / 2)}" stroke="${col}" stroke-width="1.2"/>`,
      `<rect x="${fmtSvgNum(b.boxX)}" y="${fmtSvgNum(b.boxY)}" width="${fmtSvgNum(b.width)}" height="${fmtSvgNum(b.height)}" rx="4" fill="#0f172a" fill-opacity="0.94" stroke="${col}" stroke-width="1.2"/>`,
      `<text x="${fmtSvgNum(b.boxX + 7)}" y="${fmtSvgNum(b.boxY + b.height / 2 + 4)}" fill="#f8fafc" font-size="11" font-family="sans-serif">${escapeXml(b.text)}</text>`,
    );
  }
  return parts.join("");
}

export function renderMinimapGroup(
  baseMap: TreeVizBaseMap,
  focus: TreeVizViewportBounds,
  mapX: number,
  mapY: number,
  mapSize: number,
): string {
  const rawMb = baseMap.mainBounds;
  const mb =
    Number.isFinite(rawMb.minX) &&
    Number.isFinite(rawMb.maxX) &&
    Number.isFinite(rawMb.minY) &&
    Number.isFinite(rawMb.maxY) &&
    rawMb.maxX > rawMb.minX &&
    rawMb.maxY > rawMb.minY
      ? rawMb
      : MAIN_TREE_DEFAULT_BOUNDS;
  const spanX = Math.max(1, mb.maxX - mb.minX);
  const spanY = Math.max(1, mb.maxY - mb.minY);
  const scale = (mapSize - 16) / Math.max(spanX, spanY);
  const ox = mapX + mapSize / 2;
  const oy = mapY + mapSize / 2;
  const mcx = (mb.minX + mb.maxX) / 2;
  const mcy = (mb.minY + mb.maxY) / 2;
  const toMx = (x: number): number => ox + (x - mcx) * scale;
  const toMy = (y: number): number => oy + (y - mcy) * scale;

  const parts: string[] = [
    `<g id="minimap">`,
    `<rect x="${fmtSvgNum(mapX)}" y="${fmtSvgNum(mapY)}" width="${fmtSvgNum(mapSize)}" height="${fmtSvgNum(mapSize)}" rx="8" fill="#0f172a" fill-opacity="0.92" stroke="#334155" stroke-width="1"/>`,
    `<circle cx="${fmtSvgNum(ox)}" cy="${fmtSvgNum(oy)}" r="${fmtSvgNum((mapSize - 18) / 2)}" fill="none" stroke="#1e293b" stroke-width="1"/>`,
  ];

  const dotCoords: string[] = [];
  for (const id of baseMap.mainNodeIds) {
    const n = baseMap.nodes.get(id);
    if (n === undefined || n.kind === "small" || !Number.isFinite(n.x) || !Number.isFinite(n.y)) {
      continue;
    }
    dotCoords.push(`M${fmtSvgNum(toMx(n.x))} ${fmtSvgNum(toMy(n.y))}h0.1`);
  }
  if (dotCoords.length > 0) {
    parts.push(
      `<path d="${dotCoords.join("")}" stroke="#475569" stroke-width="1.8" stroke-linecap="round"/>`,
    );
  }

  const rx = toMx(focus.minX);
  const ry = toMy(focus.minY);
  const rw = Math.max(8, (focus.maxX - focus.minX) * scale);
  const rh = Math.max(8, (focus.maxY - focus.minY) * scale);
  parts.push(
    `<rect x="${fmtSvgNum(rx)}" y="${fmtSvgNum(ry)}" width="${fmtSvgNum(rw)}" height="${fmtSvgNum(rh)}" fill="#f59e0b" fill-opacity="0.18" stroke="#f59e0b" stroke-width="1.5"/>`,
    `<text x="${fmtSvgNum(mapX + 8)}" y="${fmtSvgNum(mapY + 14)}" fill="#94a3b8" font-size="10" font-family="sans-serif">全树方位</text>`,
    `</g>`,
  );
  return parts.join("");
}

export function renderLegendColumn(
  scene: TreeScene,
  tab: TreeSceneTab,
  x: number,
  width: number,
  height: number,
): string {
  const parts: string[] = [
    `<g id="legend">`,
    `<rect x="${fmtSvgNum(x)}" y="0" width="${fmtSvgNum(width)}" height="${fmtSvgNum(height)}" fill="#111827"/>`,
    `<line x1="${fmtSvgNum(x)}" y1="0" x2="${fmtSvgNum(x)}" y2="${fmtSvgNum(height)}" stroke="#1f2937" stroke-width="1"/>`,
  ];

  let y = 26;
  const safeTitle = escapeXml(sanitizeSingleLineText(scene.title, MAX_SCENE_TITLE_CHARS));
  parts.push(
    `<text x="${fmtSvgNum(x + 14)}" y="${fmtSvgNum(y)}" fill="#f8fafc" font-size="14" font-weight="700" font-family="sans-serif">${safeTitle}</text>`,
  );
  y += 20;
  const sub = scene.subtitle
    ? `${scene.subtitle} · PoE2 ${scene.treeVersion}`
    : `PoE2 ${scene.treeVersion} · ${tab.label}`;
  parts.push(
    `<text x="${fmtSvgNum(x + 14)}" y="${fmtSvgNum(y)}" fill="#94a3b8" font-size="11" font-family="sans-serif">${escapeXml(sanitizeSingleLineText(sub, 44))}</text>`,
  );
  y += 18;
  parts.push(
    `<line x1="${fmtSvgNum(x + 14)}" y1="${fmtSvgNum(y)}" x2="${fmtSvgNum(x + width - 14)}" y2="${fmtSvgNum(y)}" stroke="#1e293b" stroke-width="1"/>`,
  );
  y += 20;

  const baseRows: Array<readonly [string, string]> = [
    ["#eab308", `已点天赋 (${tab.allocated.length})`],
  ];
  if (tab.diff !== undefined) {
    baseRows.push(["#22c55e", `新增节点 (+${tab.diff.added.length})`]);
    baseRows.push(["#ef4444", `移除节点 (-${tab.diff.removed.length})`]);
  }
  if (tab.weaponSets.ws1.length > 0)
    baseRows.push(["#ef4444", `武器组 WS1 (${tab.weaponSets.ws1.length})`]);
  if (tab.weaponSets.ws2.length > 0)
    baseRows.push(["#22c55e", `武器组 WS2 (${tab.weaponSets.ws2.length})`]);
  if (tab.weaponSets.ws3.length > 0)
    baseRows.push(["#818cf8", `武器组 WS3 (${tab.weaponSets.ws3.length})`]);

  const regularJewelRows: Array<readonly [string, string]> = [];
  const entwinedJewels: TreeJewelOverlay[] = [];
  for (const j of tab.jewels) {
    if (j.kind === "entwined_realities") {
      entwinedJewels.push(j);
    } else {
      regularJewelRows.push([j.color, sanitizeSingleLineText(j.label, 48)]);
    }
  }
  const erSummaryRow: readonly [string, string] | null = (() => {
    const first = entwinedJewels[0];
    if (first === undefined) return null;
    if (entwinedJewels.length === 1) {
      return [first.color, sanitizeSingleLineText(first.label, 48)];
    }
    const prefix = first.label.split(" · ")[0] ?? first.label;
    return [first.color, sanitizeSingleLineText(`${prefix} ×${entwinedJewels.length}`, 48)];
  })();

  const pathRows: Array<readonly [string, string]> = tab.paths.map((p) => [
    p.color,
    sanitizeSingleLineText(p.label, 34),
  ]);

  const MAX_LEGEND_ROWS = 14;
  const rows: Array<readonly [string, string]> = [
    ...baseRows,
    ...(erSummaryRow !== null ? [erSummaryRow] : []),
    ...regularJewelRows,
    ...pathRows,
  ];
  const visibleRows = rows.slice(0, MAX_LEGEND_ROWS);

  for (const [col, label] of visibleRows) {
    const safeCol = escapeXml(sanitizeHexColor(col, "#f59e0b"));
    parts.push(
      `<circle cx="${fmtSvgNum(x + 20)}" cy="${fmtSvgNum(y - 4)}" r="4.5" fill="${safeCol}"/>`,
      `<text x="${fmtSvgNum(x + 32)}" y="${fmtSvgNum(y)}" fill="#e2e8f0" font-size="11" font-family="sans-serif">${escapeXml(label)}</text>`,
    );
    y += 19;
  }

  if (tab.jewels.some((j) => j.kind === "undying_hate" && j.r01Disclaimer !== undefined)) {
    y += 6;
    parts.push(
      `<rect x="${fmtSvgNum(x + 12)}" y="${fmtSvgNum(y - 12)}" width="${fmtSvgNum(width - 24)}" height="36" rx="5" fill="#450a0a" stroke="#ef4444" stroke-width="1"/>`,
      `<text x="${fmtSvgNum(x + 18)}" y="${fmtSvgNum(y + 2)}" fill="#fecaca" font-size="10" font-family="sans-serif">R-01: 离线回退仅绘制影响圈</text>`,
      `<text x="${fmtSvgNum(x + 18)}" y="${fmtSvgNum(y + 16)}" fill="#fca5a5" font-size="10" font-family="sans-serif">单构筑征服大点需活引擎实时计算</text>`,
    );
    y += 40;
  }
  const conqRows = tab.jewels.flatMap((j) =>
    j.kind === "undying_hate" && j.liveSimulated ? (j.conqueredNotables ?? []) : [],
  );
  if (conqRows.length > 0 && y < height - 36) {
    y += 4;
    for (const c of conqRows.slice(0, 6)) {
      if (y > height - 16) break;
      const col = c.desecrated ? "#c084fc" : "#38bdf8";
      const badge = c.desecrated ? "亵渎" : "征服";
      const lbl = c.originalName
        ? `[${badge}] ${c.nameZh ?? c.name} <- ${c.originalName}`
        : `[${badge}] ${c.nameZh ?? c.name}`;
      parts.push(
        `<circle cx="${fmtSvgNum(x + 20)}" cy="${fmtSvgNum(y - 4)}" r="4" fill="${col}"/>`,
        `<text x="${fmtSvgNum(x + 30)}" y="${fmtSvgNum(y)}" fill="#e2e8f0" font-size="10" font-family="sans-serif">${escapeXml(sanitizeSingleLineText(lbl, 38))}</text>`,
      );
      y += 16;
    }
  }

  if (scene.anchors.size > 0 && y < height - 48) {
    y += 10;
    parts.push(
      `<text x="${fmtSvgNum(x + 14)}" y="${fmtSvgNum(y)}" fill="#fbbf24" font-size="11" font-weight="700" font-family="sans-serif">方位地标</text>`,
    );
    y += 16;
    let shown = 0;
    for (const info of scene.anchors.values()) {
      if (shown >= 10 || y > height - 16) break;
      parts.push(
        `<text x="${fmtSvgNum(x + 14)}" y="${fmtSvgNum(y)}" fill="#cbd5e1" font-size="10" font-family="sans-serif">${escapeXml(sanitizeSingleLineText(info.summary, 36))}</text>`,
      );
      y += 16;
      shown += 1;
    }
  }

  parts.push(`</g>`);
  return parts.join("");
}
