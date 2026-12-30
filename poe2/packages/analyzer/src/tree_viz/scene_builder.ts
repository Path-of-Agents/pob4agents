// SPDX-License-Identifier: GPL-3.0-only
import { isTruthyEnv, ownValue, POB2_ENV_KEYS } from "@pob4agents/core";
import { describeNodeAnchors } from "./anchors.js";
import { computeCircleOverlapHotspots, resolveJewelsList } from "./scene_jewels.js";
import {
  MAX_CALLOUT_COUNT,
  MAX_CALLOUT_TEXT_CHARS,
  MAX_SCENE_TITLE_CHARS,
  MAX_TREE_VIZ_TABS,
  type TreeAttrOverrideKind,
  type TreeCallout,
  type TreeDiffOverlay,
  type TreeJewelOverlay,
  type TreePathHighlight,
  type TreeScene,
  type TreeSceneInput,
  type TreeSceneTab,
  type TreeSceneTabInput,
  type TreeVizBaseMap,
  type TreeWeaponSetAllocations,
} from "./types.js";

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** Strict hex color whitelist preventing CSS/SVG `url(...)` or `javascript:` injection. */
export function sanitizeHexColor(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  if (SAFE_HEX_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  return SAFE_HEX_COLOR_RE.test(fallback) ? fallback : "#f59e0b";
}

export function sanitizeSingleLineText(raw: string, maxChars: number): string {
  let out = "";
  let prevSpace = false;
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += ch;
      prevSpace = false;
    }
  }
  const cleaned = out.trim();
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= maxChars) return cleaned;
  return codePoints.slice(0, maxChars).join("");
}

function isReadonlyMap<K, V>(
  value: ReadonlyMap<K, V> | Readonly<Record<string, V>>,
): value is ReadonlyMap<K, V> {
  return value instanceof Map;
}

function dedupeValidIds(
  ids: readonly number[] | undefined,
  baseMap: TreeVizBaseMap,
): readonly number[] {
  if (ids === undefined || ids.length === 0) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of ids) {
    const id = Math.trunc(raw);
    if (Number.isSafeInteger(id) && id > 0 && baseMap.nodes.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function normalizeWeaponSets(
  raw: Partial<TreeWeaponSetAllocations> | undefined,
  baseMap: TreeVizBaseMap,
): TreeWeaponSetAllocations {
  return {
    ws1: dedupeValidIds(raw?.ws1, baseMap),
    ws2: dedupeValidIds(raw?.ws2, baseMap),
    ws3: dedupeValidIds(raw?.ws3, baseMap),
  };
}

function normalizeDiff(
  raw: Partial<TreeDiffOverlay> | undefined,
  baseMap: TreeVizBaseMap,
): TreeDiffOverlay | undefined {
  if (raw === undefined) return undefined;
  const added = dedupeValidIds(raw.added, baseMap);
  const removed = dedupeValidIds(raw.removed, baseMap);
  const kept = dedupeValidIds(raw.kept, baseMap);
  if (added.length === 0 && removed.length === 0 && kept.length === 0) {
    return undefined;
  }
  return { added, removed, kept };
}

function normalizeAttrOverrides(
  raw: TreeSceneInput["attrOverrides"],
  baseMap: TreeVizBaseMap,
): ReadonlyMap<number, TreeAttrOverrideKind> {
  const out = new Map<number, TreeAttrOverrideKind>();
  if (raw === undefined) return out;
  const entries: Iterable<readonly [number | string, TreeAttrOverrideKind | undefined]> =
    isReadonlyMap(raw)
      ? raw.entries()
      : Object.keys(raw).map((k) => [k, ownValue(raw, k)] as const);
  for (const [rawKey, val] of entries) {
    const id = typeof rawKey === "number" ? Math.trunc(rawKey) : Number.parseInt(rawKey, 10);
    if (
      Number.isSafeInteger(id) &&
      id > 0 &&
      baseMap.nodes.has(id) &&
      (val === "str" || val === "dex" || val === "int")
    ) {
      out.set(id, val);
    }
  }
  return out;
}

function normalizeVariantOverrides(
  raw: TreeSceneInput["variantOverrides"],
  baseMap: TreeVizBaseMap,
): ReadonlyMap<number, number> {
  const out = new Map<number, number>();
  if (raw === undefined) return out;
  const entries: Iterable<readonly [number | string, number | undefined]> = isReadonlyMap(raw)
    ? raw.entries()
    : Object.keys(raw).map((k) => [k, ownValue(raw, k)] as const);
  for (const [rawKey, val] of entries) {
    const id = typeof rawKey === "number" ? Math.trunc(rawKey) : Number.parseInt(rawKey, 10);
    if (
      Number.isSafeInteger(id) &&
      id > 0 &&
      baseMap.nodes.has(id) &&
      typeof val === "number" &&
      Number.isSafeInteger(val) &&
      val >= 0
    ) {
      out.set(id, val);
    }
  }
  return out;
}

const JEWEL_SANITIZERS = {
  sanitizeHexColor,
  sanitizeSingleLineText,
  dedupeValidIds,
} as const;

function normalizePaths(
  rawPaths: readonly Partial<TreePathHighlight>[] | undefined,
  baseMap: TreeVizBaseMap,
): readonly TreePathHighlight[] {
  if (rawPaths === undefined || rawPaths.length === 0) return [];
  const out: TreePathHighlight[] = [];
  for (let i = 0; i < rawPaths.length; i += 1) {
    const p = rawPaths[i];
    if (p === undefined) continue;
    const nodeIds = dedupeValidIds(p.nodeIds, baseMap);
    if (nodeIds.length === 0) continue;
    out.push({
      id: sanitizeSingleLineText(p.id ?? `path-${i + 1}`, 40) || `path-${i + 1}`,
      label: sanitizeSingleLineText(p.label ?? `路线 ${i + 1}`, MAX_CALLOUT_TEXT_CHARS),
      nodeIds,
      color: sanitizeHexColor(p.color, "#fb923c"),
      ...(p.dashed ? { dashed: true } : {}),
    });
  }
  return out;
}

function normalizeCallouts(
  rawCallouts: readonly TreeCallout[] | undefined,
  baseMap: TreeVizBaseMap,
): readonly TreeCallout[] {
  if (rawCallouts === undefined || rawCallouts.length === 0) return [];
  const out: TreeCallout[] = [];
  for (const c of rawCallouts) {
    if (out.length >= MAX_CALLOUT_COUNT) break;
    const id = Math.trunc(c.nodeId);
    if (!baseMap.nodes.has(id)) continue;
    const text = sanitizeSingleLineText(c.text, MAX_CALLOUT_TEXT_CHARS);
    if (text.length === 0) continue;
    out.push({
      nodeId: id,
      text,
      ...(c.accent !== undefined ? { accent: c.accent } : {}),
    });
  }
  return out;
}

function resolveTab(
  baseMap: TreeVizBaseMap,
  input: TreeSceneTabInput,
  idx: number,
  previewDisabled: boolean,
): TreeSceneTab {
  const allocated = dedupeValidIds(input.allocated, baseMap);
  const jewels = resolveJewelsList(
    baseMap,
    input.jewels,
    allocated,
    previewDisabled,
    JEWEL_SANITIZERS,
  );
  const diff = normalizeDiff(input.diff, baseMap);
  return {
    id: sanitizeSingleLineText(input.id, 40) || `tab-${idx + 1}`,
    label: sanitizeSingleLineText(input.label, 48) || `视图 ${idx + 1}`,
    allocated,
    ...(diff !== undefined ? { diff } : {}),
    weaponSets: normalizeWeaponSets(input.weaponSets, baseMap),
    jewels,
    overlapHotspots: computeCircleOverlapHotspots(baseMap, jewels),
    paths: normalizePaths(input.paths, baseMap),
    callouts: normalizeCallouts(input.callouts, baseMap),
    focusNodeIds: dedupeValidIds(input.focusNodeIds, baseMap),
    ...(input.ascendancyName !== undefined && input.ascendancyName.trim().length > 0
      ? { ascendancyName: input.ascendancyName.trim() }
      : {}),
  };
}

/**
 * Construct a strongly typed, sanitized, bounds-enforced `TreeScene` over a 1.0 `TreeVizBaseMap`,
 * ready for Layer 0 anchors, Tier 1 interactive HTML, Tier 2 focused SVG, and Tier 3 PoE2DB URL.
 */
export function buildTreeScene(baseMap: TreeVizBaseMap, input: TreeSceneInput): TreeScene {
  const title = sanitizeSingleLineText(input.title, MAX_SCENE_TITLE_CHARS) || "PoE2 1.0 天赋树";
  const subtitle =
    input.subtitle !== undefined
      ? sanitizeSingleLineText(input.subtitle, MAX_SCENE_TITLE_CHARS)
      : undefined;

  const allocated = dedupeValidIds(input.allocated, baseMap);
  const diff = normalizeDiff(input.diff, baseMap);
  const weaponSets = normalizeWeaponSets(input.weaponSets, baseMap);
  const attrOverrides = normalizeAttrOverrides(input.attrOverrides, baseMap);
  const variantOverrides = normalizeVariantOverrides(input.variantOverrides, baseMap);
  const env = input.env ?? process.env;
  const previewDisabled = isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_ENTWINED_REALITIES_SHIELD]);
  const anoints = dedupeValidIds(input.anoints, baseMap);
  const jewels = resolveJewelsList(
    baseMap,
    input.jewels,
    allocated,
    previewDisabled,
    JEWEL_SANITIZERS,
  );
  const overlapHotspots = computeCircleOverlapHotspots(baseMap, jewels);
  const paths = normalizePaths(input.paths, baseMap);
  const callouts = normalizeCallouts(input.callouts, baseMap);
  const focusNodeIds = dedupeValidIds(input.focusNodeIds, baseMap);
  const tabs = (input.tabs ?? [])
    .slice(0, MAX_TREE_VIZ_TABS)
    .map((t, idx) => resolveTab(baseMap, t, idx, previewDisabled));

  const anchorTargetIds = new Set<number>([
    ...anoints,
    ...focusNodeIds,
    ...callouts.map((c) => c.nodeId),
    ...(diff?.added ?? []),
    ...(diff?.removed ?? []),
  ]);
  for (const p of paths) {
    for (const id of p.nodeIds) anchorTargetIds.add(id);
  }
  const collectJewelAnchors = (list: readonly TreeJewelOverlay[]): void => {
    for (const j of list) {
      switch (j.kind) {
        case "from_nothing":
        case "entwined_realities":
          anchorTargetIds.add(j.keystoneNodeId);
          break;
        case "megalomaniac":
        case "anoint":
          for (const id of j.targetNodeIds) anchorTargetIds.add(id);
          break;
        case "controlled_metamorphosis":
          anchorTargetIds.add(j.socketNodeId);
          for (const id of j.hitNotableIds) anchorTargetIds.add(id);
          break;
        case "time_lost":
        case "against_the_darkness":
        case "undying_hate":
          anchorTargetIds.add(j.socketNodeId);
          break;
      }
    }
  };
  collectJewelAnchors(jewels);
  for (const tab of tabs) {
    for (const id of tab.focusNodeIds) anchorTargetIds.add(id);
    for (const c of tab.callouts) anchorTargetIds.add(c.nodeId);
    collectJewelAnchors(tab.jewels);
  }

  const questRewardIds: number[] = [];
  const onlyWeaponSetIds: number[] = [];
  const containJewelSocketIds: number[] = [];
  for (const node of baseMap.nodes.values()) {
    if (node.isQuestReward) questRewardIds.push(node.nodeId);
    if (node.isOnlyWeaponSet) onlyWeaponSetIds.push(node.nodeId);
    if (node.containJewelSocket) containJewelSocketIds.push(node.nodeId);
  }
  questRewardIds.sort((a, b) => a - b);
  onlyWeaponSetIds.sort((a, b) => a - b);
  containJewelSocketIds.sort((a, b) => a - b);

  const className = input.className ?? baseMap.className;
  const ascendClassName = input.ascendClassName ?? baseMap.ascendClassName;

  return {
    title,
    ...(subtitle !== undefined && subtitle.length > 0 ? { subtitle } : {}),
    treeVersion: baseMap.treeVersion,
    ...(className !== undefined ? { className } : {}),
    ...(ascendClassName !== undefined ? { ascendClassName } : {}),
    ...(input.classId !== undefined ? { classId: input.classId } : {}),
    ...(input.ascendClassId !== undefined ? { ascendClassId: input.ascendClassId } : {}),
    ...(input.secondaryAscendClassId !== undefined
      ? { secondaryAscendClassId: input.secondaryAscendClassId }
      : {}),
    allocated,
    ...(diff !== undefined ? { diff } : {}),
    weaponSets,
    attrOverrides,
    variantOverrides,
    anoints,
    jewels,
    overlapHotspots,
    paths,
    callouts,
    tabs,
    focusNodeIds,
    anchors: describeNodeAnchors(baseMap, [...anchorTargetIds]),
    specialNodes: {
      questRewardIds,
      onlyWeaponSetIds,
      containJewelSocketIds,
    },
  };
}
