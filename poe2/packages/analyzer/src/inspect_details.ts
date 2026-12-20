// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { foldHan, isRecord, ownValue, readStringOr } from "@pob4agents/core";
import { translatePoe2ClassOrAscendancy } from "@pob4agents/game-data";
import {
  findTreeLua,
  readTreeLuaNodes,
  resolveDataRoot,
  resolveSwitchableNodeFields,
  type TreeLuaClassOption,
} from "@pob4agents/lua-bridge";
import { type AllocatedTreeNotableEntry, BridgeListSkillsMetaSchema } from "@pob4agents/schema";
import { readNumberArray, readRecord, readStringArray } from "./worker_adapter.js";

type TreeHighlightKind =
  | "ascendancy_notable"
  | "ascendancy_minor"
  | "keystone"
  | "notable"
  | "passive";

interface TreeHighlightNode {
  readonly nodeId: number;
  readonly kind: TreeHighlightKind;
  readonly name: string;
  readonly ascendancyName: string;
  readonly isMultipleChoiceOption: boolean;
  readonly isSwitchable: boolean;
  readonly classOptions?: ReadonlyMap<string, TreeLuaClassOption> | undefined;
  readonly stats: readonly string[];
}

export interface AllocatedQualitySourceNode {
  readonly nodeId: number;
  readonly kind: TreeHighlightKind;
  readonly name: string;
  readonly ascendancyName?: string | undefined;
  readonly stats: readonly string[];
  readonly unlocksGemlingAltQuality: boolean;
}

export interface ResolveTreeHighlightsOptions {
  readonly allocatedNodes: readonly number[];
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly treeLuaText?: string | undefined;
  readonly passivesZh?: ReadonlyMap<string, string> | undefined;
}

interface CachedTreeHighlights {
  readonly mtimeMs: number;
  readonly size: number;
  readonly nodes: ReadonlyMap<number, TreeHighlightNode>;
}

interface CachedL10nDict {
  readonly stamp: string;
  readonly dict: ReadonlyMap<string, string>;
}

const treeHighlightsCache = new Map<string, CachedTreeHighlights>();
const l10nDictCache = new Map<string, CachedL10nDict>();

function fileStatStamp(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

export const QUALITY_MOD_RE =
  /\b(?:(?:skill|gem)s?\b[^.\n]*\bquality\b|\bquality\b[^.\n]*\b(?:skill|gem)s?\b)/i;

const GEMLING_ALT_QUALITY_NOTABLE_NAME = "advanced thaumaturgy";
const GEMLING_ALT_QUALITY_STAT_NEEDLE = "gem quality grants socketed skills an additional effect";

export function isGemlingAltQualityNode(node: {
  readonly name: string;
  readonly stats: readonly string[];
}): boolean {
  if (node.name.trim().toLowerCase() === GEMLING_ALT_QUALITY_NOTABLE_NAME) {
    return true;
  }
  return node.stats.some((s) => s.toLowerCase().includes(GEMLING_ALT_QUALITY_STAT_NEEDLE));
}

/**
 * Resolves whether Gemling Legionnaire's `Advanced Thaumaturgy` alt-quality is active by
 * preferring the live bridge `list_skills.useAltGemQualityStats` flag and falling back to
 * pre-resolved `qualitySourceNodes` or passive tree highlight inspection.
 */
export function resolveUseAltGemQualityFromPayloads(options: {
  readonly skillsPayload: Readonly<Record<string, unknown>>;
  readonly treePayload?: Readonly<Record<string, unknown>> | undefined;
  readonly qualitySourceNodes?: readonly AllocatedQualitySourceNode[] | undefined;
  readonly treeCatalogAvailable?: boolean | undefined;
  readonly engineDir?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}): boolean | undefined {
  const bridgeMeta = BridgeListSkillsMetaSchema.safeParse(options.skillsPayload);
  if (bridgeMeta.success && bridgeMeta.data.useAltGemQualityStats !== undefined) {
    return bridgeMeta.data.useAltGemQualityStats;
  }
  if (options.qualitySourceNodes !== undefined) {
    if (options.treeCatalogAvailable === false) {
      return undefined;
    }
    return options.qualitySourceNodes.some((n) => n.unlocksGemlingAltQuality);
  }
  if (
    options.treePayload !== undefined &&
    options.engineDir !== undefined &&
    options.engineDir.trim().length > 0
  ) {
    const allocNodes = readNumberArray(options.treePayload, "allocatedNodes").map((n) =>
      Math.trunc(n),
    );
    if (allocNodes.length === 0) {
      return false;
    }
    const highlights = resolveAllocatedTreeHighlights({
      allocatedNodes: allocNodes,
      overrides: readRecord(options.treePayload, "overrides"),
      className: readStringOr(options.treePayload, "className").trim() || undefined,
      ascendClassName: readStringOr(options.treePayload, "ascendClassName").trim() || undefined,
      treeVersion: options.treeVersion,
      engineDir: options.engineDir,
      dataDir: options.dataDir,
      lang: options.lang,
      env: options.env,
    });
    if (!highlights.catalogAvailable) {
      return undefined;
    }
    return highlights.qualitySourceNodes.some((n) => n.unlocksGemlingAltQuality);
  }
  return undefined;
}

function readJsonEntriesMap(filePath: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!fs.existsSync(filePath)) {
    return out;
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(raw) || !isRecord(raw.entries)) {
      return out;
    }
    for (const [k, v] of Object.entries(raw.entries)) {
      if (typeof v === "string" && v.trim().length > 0) {
        out.set(k, v.trim());
      }
    }
  } catch {
    return out;
  }
  return out;
}

export function loadL10nDict(
  kind: "passives" | "gems",
  options: {
    readonly engineDir?: string | undefined;
    readonly dataDir?: string | undefined;
    readonly lang?: string | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  },
): ReadonlyMap<string, string> {
  const langRaw = (options.lang ?? "zh-CN").trim().toLowerCase();
  if (langRaw === "en" || langRaw === "en-us" || langRaw === "en-gb") {
    return new Map();
  }
  const engineDir = options.engineDir?.trim();
  const dataDir = options.dataDir?.trim();
  if (!engineDir && !dataDir) {
    return new Map();
  }
  const dataRoot = resolveDataRoot(engineDir || path.dirname(dataDir ?? "."), dataDir, options.env);
  const preferTw = langRaw.includes("tw") || langRaw.includes("hk") || langRaw.includes("cht");
  const poe2Dir = path.join(dataRoot, "poe2");
  const primaryPath = path.join(poe2Dir, preferTw ? "zh-rTW" : "zh-rCN", `${kind}.json`);
  const fallbackTwPath = path.join(poe2Dir, "zh-rTW", `${kind}.json`);
  const stamp = preferTw
    ? fileStatStamp(primaryPath)
    : `${fileStatStamp(primaryPath)}|${fileStatStamp(fallbackTwPath)}`;
  const cacheKey = `${dataRoot}|${preferTw ? "zh-rTW" : "zh-rCN"}|${kind}`;
  const cached = l10nDictCache.get(cacheKey);
  if (cached !== undefined && cached.stamp === stamp) {
    return cached.dict;
  }

  const primary = readJsonEntriesMap(primaryPath);
  if (!preferTw) {
    const tw = readJsonEntriesMap(fallbackTwPath);
    for (const [k, v] of tw) {
      if (!primary.has(k)) {
        primary.set(k, foldHan(v));
      }
    }
  }
  l10nDictCache.set(cacheKey, { stamp, dict: primary });
  return primary;
}

function parseTreeHighlightsFromLua(treeLuaText: string): ReadonlyMap<number, TreeHighlightNode> {
  const out = new Map<number, TreeHighlightNode>();
  for (const node of readTreeLuaNodes(treeLuaText)) {
    if (node.isOnlyImage || node.name.length === 0 || node.isAscendancyStart) {
      continue;
    }
    const isAscNotable = node.ascendancyName.length > 0 && node.isNotable;
    const isRegularNotable = node.ascendancyName.length === 0 && node.isNotable;
    const hasQualityMod =
      node.stats.some((s) => QUALITY_MOD_RE.test(s)) ||
      (node.optionStats?.some((s) => QUALITY_MOD_RE.test(s)) ?? false) ||
      isGemlingAltQualityNode(node);
    const isTrackedMinor =
      !isAscNotable &&
      !node.isKeystone &&
      !isRegularNotable &&
      (hasQualityMod || node.isMultipleChoiceOption);
    if (!isAscNotable && !node.isKeystone && !isRegularNotable && !isTrackedMinor) {
      continue;
    }
    const kind: TreeHighlightKind = isAscNotable
      ? "ascendancy_notable"
      : node.isKeystone
        ? "keystone"
        : isRegularNotable
          ? "notable"
          : node.ascendancyName.length > 0
            ? "ascendancy_minor"
            : "passive";
    out.set(node.id, {
      nodeId: node.id,
      kind,
      name: node.name,
      ascendancyName: node.ascendancyName,
      isMultipleChoiceOption: node.isMultipleChoiceOption,
      isSwitchable: node.isSwitchable,
      ...(node.classOptions !== undefined && node.classOptions.size > 0
        ? { classOptions: node.classOptions }
        : {}),
      stats: node.stats,
    });
  }
  return out;
}

function loadTreeHighlights(options: {
  readonly engineDir?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly treeLuaText?: string | undefined;
}): ReadonlyMap<number, TreeHighlightNode> {
  if (options.treeLuaText !== undefined) {
    return parseTreeHighlightsFromLua(options.treeLuaText);
  }
  const engineDir = options.engineDir?.trim();
  if (!engineDir) {
    return new Map();
  }
  const found = findTreeLua(engineDir, options.treeVersion);
  if (found === null) {
    return new Map();
  }
  try {
    const stat = fs.statSync(found.filePath);
    const cached = treeHighlightsCache.get(found.filePath);
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.nodes;
    }
    const parsed = parseTreeHighlightsFromLua(fs.readFileSync(found.filePath, "utf8"));
    treeHighlightsCache.set(found.filePath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      nodes: parsed,
    });
    return parsed;
  } catch {
    return new Map();
  }
}

export function translateIfDifferent(
  text: string,
  dict: ReadonlyMap<string, string>,
): string | undefined {
  const hit = dict.get(text);
  return hit !== undefined && hit.length > 0 && hit !== text ? hit : undefined;
}

/**
 * Resolve allocated Ascendancy Notables, Keystones, and quality-affecting tree nodes
 * (including small Ascendancy quality nodes, multiple-choice options, and regular notables
 * such as Paragon) from PoB2 `TreeData/<ver>/tree.lua` + localization dicts.
 */
export function resolveAllocatedTreeHighlights(options: ResolveTreeHighlightsOptions): {
  readonly ascendancyNotables: readonly AllocatedTreeNotableEntry[];
  readonly keystones: readonly AllocatedTreeNotableEntry[];
  readonly qualitySourceNodes: readonly AllocatedQualitySourceNode[];
  readonly catalogAvailable: boolean;
} {
  if (options.allocatedNodes.length === 0) {
    return {
      ascendancyNotables: [],
      keystones: [],
      qualitySourceNodes: [],
      catalogAvailable: true,
    };
  }
  const catalog = loadTreeHighlights({
    engineDir: options.engineDir,
    treeVersion: options.treeVersion,
    treeLuaText: options.treeLuaText,
  });
  if (catalog.size === 0) {
    return {
      ascendancyNotables: [],
      keystones: [],
      qualitySourceNodes: [],
      catalogAvailable: false,
    };
  }
  const passivesDict = options.passivesZh ?? loadL10nDict("passives", options);

  const ascendancyNotables: AllocatedTreeNotableEntry[] = [];
  const keystones: AllocatedTreeNotableEntry[] = [];
  const qualitySourceNodes: AllocatedQualitySourceNode[] = [];
  const seen = new Set<number>();

  for (const rawId of options.allocatedNodes) {
    const nodeId = Math.trunc(rawId);
    if (seen.has(nodeId)) {
      continue;
    }
    seen.add(nodeId);
    const meta = catalog.get(nodeId);
    if (meta === undefined) {
      continue;
    }

    const ovRaw = ownValue(options.overrides, String(nodeId));
    const ov = isRecord(ovRaw) ? ovRaw : undefined;
    const ovName = ov !== undefined ? readStringOr(ov, "name").trim() : "";
    const ovNameZh = ov !== undefined ? readStringOr(ov, "nameZh").trim() : "";
    const ovStats = ov !== undefined ? readStringArray(ov, "stats") : [];
    const ovStatsZh = ov !== undefined ? readStringArray(ov, "statsZh") : [];
    const eff = resolveSwitchableNodeFields(meta, {
      className: options.className,
      ascendClassName: options.ascendClassName,
    });

    const name = ovName.length > 0 ? ovName : eff.name;
    const stats = ovStats.length > 0 ? ovStats : eff.stats;
    const ascendancyName = eff.ascendancyName.length > 0 ? eff.ascendancyName : undefined;
    const unlocksGemlingAltQuality = isGemlingAltQualityNode({ name, stats });

    if (unlocksGemlingAltQuality || stats.some((s) => QUALITY_MOD_RE.test(s))) {
      qualitySourceNodes.push({
        nodeId,
        kind: meta.kind,
        name,
        ...(ascendancyName !== undefined ? { ascendancyName } : {}),
        stats,
        unlocksGemlingAltQuality,
      });
    }

    if (meta.kind !== "ascendancy_notable" && meta.kind !== "keystone") {
      continue;
    }

    const nameZh =
      (ovNameZh.length > 0 && ovNameZh !== name ? ovNameZh : undefined) ??
      translateIfDifferent(name, passivesDict);

    let statsZh: readonly string[] | undefined;
    if (ovStatsZh.length > 0 && ovStatsZh.some((s, idx) => s !== stats[idx])) {
      statsZh = ovStatsZh;
    } else if (passivesDict.size > 0 && stats.length > 0) {
      let anyTranslated = false;
      const mapped = stats.map((st) => {
        const tr = translateIfDifferent(st, passivesDict);
        if (tr !== undefined) {
          anyTranslated = true;
          return tr;
        }
        return st;
      });
      if (anyTranslated) {
        statsZh = mapped;
      }
    }

    const langLow = (options.lang ?? "zh-CN").trim().toLowerCase();
    const preferTw = langLow.includes("tw") || langLow.includes("hk") || langLow.includes("cht");
    const ascendancyNameZh =
      ascendancyName !== undefined
        ? (translateIfDifferent(ascendancyName, passivesDict) ??
          translatePoe2ClassOrAscendancy(ascendancyName, preferTw ? "tw" : "cn") ??
          undefined)
        : undefined;

    const entry: AllocatedTreeNotableEntry = {
      nodeId,
      kind: meta.kind,
      name,
      ...(nameZh !== undefined ? { nameZh } : {}),
      ...(ascendancyName !== undefined ? { ascendancyName } : {}),
      ...(ascendancyNameZh !== undefined && ascendancyNameZh !== ascendancyName
        ? { ascendancyNameZh }
        : {}),
      stats,
      ...(statsZh !== undefined ? { statsZh } : {}),
    };

    if (meta.kind === "ascendancy_notable") {
      ascendancyNotables.push(entry);
    } else {
      keystones.push(entry);
    }
  }

  const cmp = (a: AllocatedTreeNotableEntry, b: AllocatedTreeNotableEntry): number =>
    a.name.localeCompare(b.name) || a.nodeId - b.nodeId;
  ascendancyNotables.sort(cmp);
  keystones.sort(cmp);
  qualitySourceNodes.sort(
    (a, b) =>
      Number(b.unlocksGemlingAltQuality) - Number(a.unlocksGemlingAltQuality) ||
      a.name.localeCompare(b.name) ||
      a.nodeId - b.nodeId,
  );
  return { ascendancyNotables, keystones, qualitySourceNodes, catalogAvailable: true };
}

/**
 * Resolve bilingual names of all allocated Keystones, Ascendancy Notables, and regular
 * Passive Notables from `tree.lua` (used for Cookbook `passives` trigger matching).
 */
export function resolveAllocatedPassiveNames(
  options: ResolveTreeHighlightsOptions,
): readonly string[] {
  if (options.allocatedNodes.length === 0) {
    return [];
  }
  const catalog = loadTreeHighlights({
    engineDir: options.engineDir,
    treeVersion: options.treeVersion,
    treeLuaText: options.treeLuaText,
  });
  if (catalog.size === 0) {
    return [];
  }
  const passivesDict = options.passivesZh ?? loadL10nDict("passives", options);
  const out: string[] = [];
  const seenIds = new Set<number>();
  const seenNames = new Set<string>();
  const pushName = (raw: string | undefined): void => {
    if (raw === undefined) {
      return;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !seenNames.has(trimmed)) {
      seenNames.add(trimmed);
      out.push(trimmed);
    }
  };
  for (const rawId of options.allocatedNodes) {
    const nodeId = Math.trunc(rawId);
    if (seenIds.has(nodeId)) {
      continue;
    }
    seenIds.add(nodeId);
    const meta = catalog.get(nodeId);
    if (
      meta === undefined ||
      (meta.kind !== "ascendancy_notable" && meta.kind !== "keystone" && meta.kind !== "notable")
    ) {
      continue;
    }
    const ovRaw = ownValue(options.overrides, String(nodeId));
    const ov = isRecord(ovRaw) ? ovRaw : undefined;
    const ovName = ov !== undefined ? readStringOr(ov, "name").trim() : "";
    const ovNameZh = ov !== undefined ? readStringOr(ov, "nameZh").trim() : "";
    const eff = resolveSwitchableNodeFields(meta, {
      className: options.className,
      ascendClassName: options.ascendClassName,
    });
    const name = ovName.length > 0 ? ovName : eff.name;
    pushName(name);
    pushName(
      (ovNameZh.length > 0 && ovNameZh !== name ? ovNameZh : undefined) ??
        translateIfDifferent(name, passivesDict),
    );
  }
  return out;
}
