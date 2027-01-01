// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { AppError, EXIT_CODES, echoArg, echoText } from "@pob4agents/core";
import { extractLuaTableBody, splitTopLevelLuaEntries } from "@pob4agents/game-data";
import { locatePoe2Assets, readTreeLuaNodes } from "@pob4agents/lua-bridge";
import { CLASS_SPECS } from "../build_import/wegame/tables.js";
import {
  buildStageIntervalPlans,
  collectOrderedSpecNodeIds,
  isProgressionSpecSequence,
  type StageIntervalPlan,
} from "./build_planner_stages.js";
import type {
  BuildPlannerLang,
  BuildPlannerParallelVariant,
  BuildPlannerPassiveEntry,
  BuildPlannerPassiveObject,
  BuildPlannerStageSummary,
  BuildPlannerWeaponSet,
} from "./build_planner_types.js";
import type { ParsedXmlBuildMeta, ParsedXmlSpec } from "./build_planner_xml.js";

export type { StageIntervalPlan };

export interface TreeNodeExportMeta {
  readonly id: number;
  readonly stringId: string;
  readonly name: string;
  readonly isAttribute: boolean;
  readonly isQuestReward: boolean;
  readonly ascendancyName: string;
}

export interface TreeAscendancyEntry {
  readonly classId: number;
  readonly className: string;
  readonly ascendId: number;
  readonly ascendName: string;
  readonly internalId: string;
}

export interface BundledTree10Index {
  readonly nodesById: ReadonlyMap<number, TreeNodeExportMeta>;
  readonly ascendancies: readonly TreeAscendancyEntry[];
  readonly sourcePath: string;
}

export interface BuildPassivesMappingResult {
  readonly passives: readonly BuildPlannerPassiveEntry[];
  readonly ascendancyInternalId: string | undefined;
  readonly stagePlans: readonly StageIntervalPlan[];
  readonly stageSummaries: readonly BuildPlannerStageSummary[];
  readonly parallelVariants?: readonly BuildPlannerParallelVariant[] | undefined;
  readonly weaponSet1Nodes: number;
  readonly weaponSet2Nodes: number;
  readonly weaponSet3Nodes: number;
  readonly warnings: readonly string[];
}

interface CachedTreeIndex {
  readonly filePath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly index: BundledTree10Index;
}

let CACHED_TREE_INDEX: CachedTreeIndex | null = null;

const LUA_STR_NAME_RE = /(?:\[\s*"name"\s*\]|\bname)\s*=\s*"([^"]+)"/;
const LUA_INT_ID_RE = /(?:\[\s*"integerId"\s*\]|\bintegerId)\s*=\s*(\d+)/;
const LUA_ASC_ID_RE = /(?:\[\s*"id"\s*\]|\bid)\s*=\s*"([^"]+)"/;
const LUA_ASC_INTERNAL_ID_RE = /(?:\[\s*"internalId"\s*\]|\binternalId)\s*=\s*"([^"]+)"/;
const LUA_ASC_INDEX_RE = /^\[\s*(\d+)\s*\]\s*=/;

function parseAscendanciesFromTreeLua(luaText: string): TreeAscendancyEntry[] {
  const classesBody = extractLuaTableBody(luaText, "classes", { topLevelReturn: true });
  if (classesBody === null || classesBody.length === 0) {
    return [];
  }
  const out: TreeAscendancyEntry[] = [];
  for (const classEntry of splitTopLevelLuaEntries(classesBody)) {
    const ascBody = extractLuaTableBody(classEntry, "ascendancies");
    const head = ascBody !== null ? classEntry.replace(ascBody, "") : classEntry;
    const className = LUA_STR_NAME_RE.exec(head)?.[1]?.trim() ?? "";
    const rawClassId = LUA_INT_ID_RE.exec(head)?.[1];
    if (className.length === 0 || rawClassId === undefined || ascBody === null) {
      continue;
    }
    const classId = Number.parseInt(rawClassId, 10);
    let fallbackIdx = 0;
    for (const ascEntry of splitTopLevelLuaEntries(ascBody)) {
      fallbackIdx += 1;
      const explicitIdx = LUA_ASC_INDEX_RE.exec(ascEntry.trimStart())?.[1];
      const ascendId = explicitIdx !== undefined ? Number.parseInt(explicitIdx, 10) : fallbackIdx;
      const ascName =
        LUA_STR_NAME_RE.exec(ascEntry)?.[1]?.trim() ??
        LUA_ASC_ID_RE.exec(ascEntry)?.[1]?.trim() ??
        "";
      const internalId = LUA_ASC_INTERNAL_ID_RE.exec(ascEntry)?.[1]?.trim() ?? "";
      if (ascName.length > 0 && internalId.length > 0) {
        out.push({ classId, className, ascendId, ascendName: ascName, internalId });
      }
    }
  }
  return out;
}

export function parseBundledTree10IndexFromLua(
  luaText: string,
  sourcePath = "inline:tree_1_0.lua",
): BundledTree10Index {
  const parsedNodes = readTreeLuaNodes(luaText);
  const nodesById = new Map<number, TreeNodeExportMeta>();
  for (const node of parsedNodes) {
    const sid = node.stringId.trim();
    if (sid.length > 0) {
      nodesById.set(node.id, {
        id: node.id,
        stringId: sid,
        name: node.name,
        isAttribute: node.isAttribute,
        isQuestReward: node.isQuestReward,
        ascendancyName: node.ascendancyName,
      });
    }
  }
  const parsedAsc = parseAscendanciesFromTreeLua(luaText);
  const ascendancies: TreeAscendancyEntry[] =
    parsedAsc.length > 0
      ? parsedAsc
      : CLASS_SPECS.filter((c) => c.ascendancyInternalId.length > 0).map((c) => ({
          classId: c.classId,
          className: c.className,
          ascendId: c.ascendId,
          ascendName: c.ascendancyName,
          internalId: c.ascendancyInternalId,
        }));
  return { nodesById, ascendancies, sourcePath };
}

/**
 * Load the bundled PoE2 1.0 passive tree `nodeId -> stringId` index from
 * `poe2/assets/data/tree_1_0.lua.gz` via `locatePoe2Assets()`.
 */
export function loadBundledTree10Index(
  options: {
    readonly assetsDir?: string | undefined;
    readonly treeLuaText?: string | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): BundledTree10Index {
  if (options.treeLuaText !== undefined) {
    return parseBundledTree10IndexFromLua(options.treeLuaText);
  }
  const assets = locatePoe2Assets({
    assetsDir: options.assetsDir,
    env: options.env ?? process.env,
  });
  const gzPath = path.join(assets.dataDir, "tree_1_0.lua.gz");
  if (!fs.existsSync(gzPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Bundled PoE2 1.0 passive tree data 'tree_1_0.lua.gz' not found under '${assets.dataDir}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const stat = fs.statSync(gzPath);
  if (
    CACHED_TREE_INDEX !== null &&
    CACHED_TREE_INDEX.filePath === gzPath &&
    CACHED_TREE_INDEX.size === stat.size &&
    CACHED_TREE_INDEX.mtimeMs === stat.mtimeMs
  ) {
    return CACHED_TREE_INDEX.index;
  }
  const luaText = zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
  const index = parseBundledTree10IndexFromLua(luaText, gzPath);
  CACHED_TREE_INDEX = { filePath: gzPath, size: stat.size, mtimeMs: stat.mtimeMs, index };
  return index;
}

/**
 * Invariant (1): enforce `weapon_set` strictly within `0..3` (`0`=shared, `1..3`=WS1..WS3).
 */
export function assertValidWeaponSet(ws: number): BuildPlannerWeaponSet {
  if (ws === 0 || ws === 1 || ws === 2 || ws === 3) {
    return ws;
  }
  throw new AppError(
    "POE2-SCHEMA-RANGE",
    "SchemaValidationError",
    `Invalid passive weapon_set value '${String(ws)}'; PoE2 1.0 Build Planner requires weapon_set in 0..3 (0/omitted=shared, 1..3=WS1..WS3).`,
    { exitCode: EXIT_CODES.INVALID_ARGS, details: { weaponSet: ws } },
  );
}

function formatAttributeOverrideHint(attr: "str" | "dex" | "int", lang: BuildPlannerLang): string {
  if (lang === "zh-CN") {
    if (attr === "str") return "<m>{<red>{推荐选择：+5 力量}}";
    if (attr === "dex") return "<m>{<green>{推荐选择：+5 敏捷}}";
    return "<m>{<blue>{推荐选择：+5 智慧}}";
  }
  if (lang === "zh-TW") {
    if (attr === "str") return "<m>{<red>{推薦選擇：+5 力量}}";
    if (attr === "dex") return "<m>{<green>{推薦選擇：+5 敏捷}}";
    return "<m>{<blue>{推薦選擇：+5 智慧}}";
  }
  if (attr === "str") return "<m>{<red>{Strength +5 is recommended}}";
  if (attr === "dex") return "<m>{<green>{Dexterity +5 is recommended}}";
  return "<m>{<blue>{Intelligence +5 is recommended}}";
}

function resolveAscendancyForSpecs(
  specs: readonly ParsedXmlSpec[],
  buildMeta: ParsedXmlBuildMeta,
  index: BundledTree10Index,
): string | undefined {
  // Prefer the last spec with an explicit ascendClassId > 0 (endgame stage when merging).
  for (let i = specs.length - 1; i >= 0; i -= 1) {
    const sp = specs[i];
    if (sp === undefined || sp.classId === undefined || sp.ascendClassId === undefined) {
      continue;
    }
    if (sp.ascendClassId <= 0) {
      continue;
    }
    const hit = index.ascendancies.find(
      (a) => a.classId === sp.classId && a.ascendId === sp.ascendClassId,
    );
    if (hit !== undefined) {
      return hit.internalId;
    }
  }
  const ascName = buildMeta.ascendClassName.trim().toLowerCase();
  if (ascName.length > 0 && ascName !== "none") {
    const byName = index.ascendancies.find((a) => a.ascendName.toLowerCase() === ascName);
    if (byName !== undefined) {
      return byName.internalId;
    }
    const byInternal = index.ascendancies.find((a) => a.internalId.toLowerCase() === ascName);
    if (byInternal !== undefined) {
      return byInternal.internalId;
    }
  }
  return undefined;
}

interface SpecPassiveAllocation {
  readonly nodeId: number;
  readonly stringId: string;
  readonly weaponSet: BuildPlannerWeaponSet;
  readonly attrHint: string | undefined;
}

function resolveSpecAllocations(
  spec: ParsedXmlSpec,
  index: BundledTree10Index,
  lang: BuildPlannerLang,
  unknownNodeIds: Set<number>,
): SpecPassiveAllocation[] {
  if (spec.invalidWeaponSets.length > 0) {
    const shown = spec.invalidWeaponSets.slice(0, 5).map((s) => `<WeaponSet${echoArg(s)}>`);
    const extra =
      spec.invalidWeaponSets.length > shown.length
        ? `, +${spec.invalidWeaponSets.length - shown.length} more`
        : "";
    throw new AppError(
      "POE2-SCHEMA-RANGE",
      "SchemaValidationError",
      `Invalid XML weapon set tag(s) ${shown.join(", ")}${extra}; PoE2 1.0 Build Planner supports only <WeaponSet1>, <WeaponSet2>, and <WeaponSet3> (weapon_set 1..3; omit tag for shared/0).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { invalidWeaponSets: spec.invalidWeaponSets.slice(0, 10).map((s) => echoArg(s)) },
      },
    );
  }
  const orderedIds = collectOrderedSpecNodeIds(spec);
  const allocations: SpecPassiveAllocation[] = [];

  for (const nodeId of orderedIds) {
    const meta = index.nodesById.get(nodeId);
    if (meta === undefined || meta.stringId.trim().length === 0) {
      unknownNodeIds.add(nodeId);
      continue;
    }
    const attrHint = spec.strNodes.has(nodeId)
      ? formatAttributeOverrideHint("str", lang)
      : spec.dexNodes.has(nodeId)
        ? formatAttributeOverrideHint("dex", lang)
        : spec.intNodes.has(nodeId)
          ? formatAttributeOverrideHint("int", lang)
          : undefined;

    const sets: BuildPlannerWeaponSet[] = [];
    if (spec.ws1.has(nodeId)) sets.push(assertValidWeaponSet(1));
    if (spec.ws2.has(nodeId)) sets.push(assertValidWeaponSet(2));
    if (spec.ws3.has(nodeId)) sets.push(assertValidWeaponSet(3));
    if (sets.length === 0) {
      sets.push(assertValidWeaponSet(0));
    }
    for (const weaponSet of sets) {
      allocations.push({ nodeId, stringId: meta.stringId, weaponSet, attrHint });
    }
  }
  return allocations;
}

function failClosedOnUnknownNodes(
  unknownNodeIds: ReadonlySet<number>,
  treeNodeIndexSize: number,
): void {
  if (unknownNodeIds.size === 0) {
    return;
  }
  const sorted = [...unknownNodeIds].sort((a, b) => a - b);
  const shown = sorted.slice(0, 20);
  const extra = sorted.length > shown.length ? `, +${sorted.length - shown.length} more` : "";
  throw new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `Failed to export PoE2 .build: ${sorted.length} passive node ID(s) could not be resolved against bundled tree_1_0.lua.gz (${treeNodeIndexSize} indexed nodes): [${shown.join(", ")}${extra}]. Failing closed to prevent broken '?' nodes in the in-game Build Planner.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "Ensure the build targets PoE2 1.0 passive tree node IDs (treeVersion='1_0') and remove stale or unrecognized node IDs before exporting.",
      details: {
        reason: "unknown_passive_node_ids",
        unknownNodeCount: sorted.length,
        unknownNodeIds: sorted,
        treeNodeIndexSize,
      },
    },
  );
}

function makePassiveEntry(
  stringId: string,
  weaponSet: BuildPlannerWeaponSet,
  levelInterval: readonly [number, number] | undefined,
  attrHint: string | undefined,
): BuildPlannerPassiveEntry {
  const validWs = assertValidWeaponSet(weaponSet);
  const needsObject = validWs !== 0 || levelInterval !== undefined || attrHint !== undefined;
  if (!needsObject) {
    return stringId;
  }
  const obj: BuildPlannerPassiveObject = {
    id: stringId,
    ...(levelInterval !== undefined ? { level_interval: levelInterval } : {}),
    ...(validWs !== 0 ? { weapon_set: validWs } : {}),
    ...(attrHint !== undefined ? { additional_text: attrHint } : {}),
  };
  return obj;
}

/**
 * Convert parsed PoB2 `<Spec>` stage(s) into validated `.build` passive entries and ascendancy ID.
 * Fails closed on any passive node ID missing from `tree_1_0.lua.gz` or any weapon_set outside `0..3`.
 */
export function buildPlannerPassivesFromSpecs(params: {
  readonly specs: readonly ParsedXmlSpec[];
  readonly activeSpecIndex: number;
  readonly mergeStages: boolean;
  readonly buildMeta: ParsedXmlBuildMeta;
  readonly treeIndex: BundledTree10Index;
  readonly lang: BuildPlannerLang;
}): BuildPassivesMappingResult {
  const { specs, activeSpecIndex, mergeStages, buildMeta, treeIndex, lang } = params;
  const warnings: string[] = [];

  if (specs.length === 0) {
    return {
      passives: [],
      ascendancyInternalId: resolveAscendancyForSpecs([], buildMeta, treeIndex),
      stagePlans: [],
      stageSummaries: [],
      weaponSet1Nodes: 0,
      weaponSet2Nodes: 0,
      weaponSet3Nodes: 0,
      warnings,
    };
  }

  const activeSpec = specs[activeSpecIndex - 1] ?? specs[0];
  let chosenSpecs: readonly ParsedXmlSpec[];
  let parallelVariants: readonly BuildPlannerParallelVariant[] | undefined;
  if (mergeStages && specs.length > 1 && !isProgressionSpecSequence(specs)) {
    // Do NOT fabricate evenly-spaced 1-100 level transitions for parallel variants (e.g. Mapping vs Bossing).
    chosenSpecs = activeSpec !== undefined ? [activeSpec] : [];
    parallelVariants = specs.map((sp) => ({
      index: sp.index,
      title: sp.title || `Set ${sp.index}`,
      passiveCount: collectOrderedSpecNodeIds(sp).length,
      isActive: activeSpec !== undefined && sp.index === activeSpec.index,
    }));
    const listed = parallelVariants
      .map((v) => `#${v.index} '${echoText(v.title)}' (${v.passiveCount} nodes)`)
      .join(", ");
    const activeTitle = activeSpec?.title
      ? echoText(activeSpec.title)
      : `Set ${activeSpec?.index ?? 1}`;
    warnings.push(
      `[parallel-tree-variants] Detected ${specs.length} passive Sets without explicit level hints and without strictly increasing node counts (${listed}); skipped fabricating 1-100 level transitions and exported active Set '${activeTitle}' only. Pick one variant explicitly to export another Set.`,
    );
  } else {
    chosenSpecs = mergeStages
      ? specs
      : [activeSpec].filter((s): s is ParsedXmlSpec => s !== undefined);
  }

  for (const sp of chosenSpecs) {
    if (sp.treeVersion.length > 0 && sp.treeVersion !== "1_0") {
      warnings.push(
        `Spec #${sp.index}${sp.title ? ` (${echoText(sp.title)})` : ""} declares treeVersion='${echoArg(sp.treeVersion)}'; mapped against bundled PoE2 1.0 tree_1_0.lua.gz.`,
      );
    }
  }

  const stagePlans = buildStageIntervalPlans(chosenSpecs);
  const unknownNodeIds = new Set<number>();
  const stageAllocations = stagePlans.map((plan) =>
    resolveSpecAllocations(plan.spec, treeIndex, lang, unknownNodeIds),
  );

  // Invariant (3): fail closed if ANY allocated passive node ID cannot be resolved.
  failClosedOnUnknownNodes(unknownNodeIds, treeIndex.nodesById.size);

  const stageSummaries: BuildPlannerStageSummary[] = stagePlans.map((plan, idx) => ({
    index: plan.spec.index,
    title: plan.title,
    levelInterval: plan.levelInterval,
    passiveCount: stageAllocations[idx]?.length ?? 0,
  }));

  const ascendancyInternalId = resolveAscendancyForSpecs(chosenSpecs, buildMeta, treeIndex);
  const passives: BuildPlannerPassiveEntry[] = [];
  let ws1Count = 0;
  let ws2Count = 0;
  let ws3Count = 0;

  const countWs = (ws: BuildPlannerWeaponSet): void => {
    if (ws === 1) ws1Count += 1;
    else if (ws === 2) ws2Count += 1;
    else if (ws === 3) ws3Count += 1;
  };

  if (stagePlans.length <= 1) {
    const allocs = stageAllocations[0] ?? [];
    for (const alloc of allocs) {
      countWs(alloc.weaponSet);
      passives.push(makePassiveEntry(alloc.stringId, alloc.weaponSet, undefined, alloc.attrHint));
    }
  } else {
    // Invariant (5): merge multiple `<Spec>` stages cleanly into contiguous level_interval spans.
    interface TrackedKey {
      readonly stringId: string;
      readonly weaponSet: BuildPlannerWeaponSet;
      readonly attrHint: string | undefined;
      readonly stageIndices: number[];
    }
    const orderedKeys: string[] = [];
    const tracked = new Map<string, TrackedKey>();

    for (let sIdx = 0; sIdx < stageAllocations.length; sIdx += 1) {
      const allocs = stageAllocations[sIdx] ?? [];
      for (const alloc of allocs) {
        const key = `${alloc.stringId}\0${alloc.weaponSet}\0${alloc.attrHint ?? ""}`;
        let entry = tracked.get(key);
        if (entry === undefined) {
          entry = {
            stringId: alloc.stringId,
            weaponSet: alloc.weaponSet,
            attrHint: alloc.attrHint,
            stageIndices: [],
          };
          tracked.set(key, entry);
          orderedKeys.push(key);
        }
        if (entry.stageIndices[entry.stageIndices.length - 1] !== sIdx) {
          entry.stageIndices.push(sIdx);
        }
      }
    }

    for (const key of orderedKeys) {
      const entry = tracked.get(key);
      if (entry === undefined || entry.stageIndices.length === 0) {
        continue;
      }
      let spanStart = entry.stageIndices[0] ?? 0;
      let spanEnd = spanStart;
      const emitSpan = (startIdx: number, endIdx: number): void => {
        const minLv = stagePlans[startIdx]?.levelInterval[0] ?? 1;
        const maxLv = stagePlans[endIdx]?.levelInterval[1] ?? 100;
        countWs(entry.weaponSet);
        passives.push(
          makePassiveEntry(entry.stringId, entry.weaponSet, [minLv, maxLv], entry.attrHint),
        );
      };
      for (let k = 1; k < entry.stageIndices.length; k += 1) {
        const cur = entry.stageIndices[k] ?? spanEnd;
        if (cur === spanEnd + 1) {
          spanEnd = cur;
        } else {
          emitSpan(spanStart, spanEnd);
          spanStart = cur;
          spanEnd = cur;
        }
      }
      emitSpan(spanStart, spanEnd);
    }
  }

  return {
    passives,
    ascendancyInternalId,
    stagePlans,
    stageSummaries,
    ...(parallelVariants !== undefined ? { parallelVariants } : {}),
    weaponSet1Nodes: ws1Count,
    weaponSet2Nodes: ws2Count,
    weaponSet3Nodes: ws3Count,
    warnings,
  };
}
