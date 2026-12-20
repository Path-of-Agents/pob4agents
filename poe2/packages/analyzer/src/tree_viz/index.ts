// SPDX-License-Identifier: GPL-3.0-only
export {
  classifyTreeRing,
  classifyTreeSector,
  computeClockHour,
  describeNodeAnchor,
  describeNodeAnchors,
} from "./anchors.js";
export {
  type CalloutLayoutBounds,
  type CalloutLayoutInput,
  type CalloutLayoutOptions,
  estimateLabelWidthPx,
  layoutCalloutBoxes,
} from "./callout_layout.js";
export {
  loadTreeVizCnDictionary,
  type TreeVizCnDictionary,
  type TreeVizCnL10nOptions,
} from "./cn_l10n.js";
export {
  computeConnectorArc,
  type ExtractTreeVizBaseMapOptions,
  extractTreeVizBaseMapFromLua,
  findBaseMapNodesInRadius,
  type LoadTreeVizBaseMapOptions,
  loadTreeVizBaseMap,
  ORBIT_STRAIGHT_SENTINEL,
  resolveBaseMapJewelRadius,
} from "./geometry.js";
export {
  escapeInlineJson,
  MAX_TREE_VIZ_HTML_BYTES,
  renderTreeSceneHtml,
} from "./html_renderer.js";
export {
  decodePoe2DbTreeUrl,
  encodePoe2DbTreeUrl,
  POE2DB_V7_WS_BYTE,
} from "./poe2db_tree_url.js";
export { buildTreeScene, sanitizeSingleLineText } from "./scene_builder.js";
export {
  computeSvgFocusBounds,
  escapeXml,
  renderTreeSceneSvg,
} from "./svg_renderer.js";
export {
  type CalloutBox,
  type ControlledMetamorphosisOverlay,
  type ControlledMetamorphosisOverlayInput,
  type DecodedPoe2DbTreeUrl,
  type FromNothingOverlay,
  type FromNothingOverlayInput,
  type IsolatedStarOverlay,
  type IsolatedStarOverlayInput,
  MAIN_TREE_DEFAULT_BOUNDS,
  MAIN_TREE_MAX_RADIUS,
  MAX_CALLOUT_COUNT,
  MAX_CALLOUT_TEXT_CHARS,
  MAX_SCENE_TITLE_CHARS,
  type NodeAnchorInfo,
  type Poe2DbLocale,
  type Poe2DbTreeUrlInput,
  type Poe2DbTreeUrlResult,
  type Poe2DbVisualFeature,
  type RadiusCircleJewelOverlay,
  type RadiusCircleJewelOverlayInput,
  type RenderHtmlOptions,
  type RenderHtmlResult,
  type RenderSvgOptions,
  type RenderSvgResult,
  type TreeAttrOverrideKind,
  type TreeCallout,
  type TreeDiffOverlay,
  type TreeJewelOverlapHotspot,
  type TreeJewelOverlay,
  type TreeJewelOverlayInput,
  type TreePathHighlight,
  type TreeScene,
  type TreeSceneInput,
  type TreeSceneTab,
  type TreeSceneTabInput,
  type TreeVizArc,
  type TreeVizAscendancyIsland,
  type TreeVizBaseMap,
  type TreeVizEdge,
  type TreeVizNode,
  type TreeVizNodeKind,
  type TreeVizViewportBounds,
  type TreeWeaponSetAllocations,
  UNDYING_HATE_R01_DISCLAIMER,
  type UndyingHateOverlay,
  type UndyingHateOverlayInput,
} from "./types.js";
