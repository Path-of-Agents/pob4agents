// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  foldHan,
  isRecord,
  ownValue,
  readStringOr,
  translatePoe2ClassOrAscendancy,
} from "@pob4agents/core";
import {
  formatQualityStatLabel,
  getGameDataStore,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
} from "@pob4agents/importers";
import { findTreeLua, readTreeLuaNodes, resolveDataRoot } from "@pob4agents/lua-bridge";
import type {
  ActiveSkillDetail,
  AllocatedTreeNotableEntry,
  SkillInherentQualityStat,
} from "@pob4agents/schema";
import { readInteger, readRecordArray, readStringArray, roundTo } from "./worker_adapter.js";

interface TreeHighlightNode {
  readonly nodeId: number;
  readonly kind: "ascendancy_notable" | "keystone" | "notable";
  readonly name: string;
  readonly ascendancyName: string;
  readonly stats: readonly string[];
}

export interface ResolveTreeHighlightsOptions {
  readonly allocatedNodes: readonly number[];
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly treeVersion?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly treeLuaText?: string | undefined;
  readonly passivesZh?: ReadonlyMap<string, string> | undefined;
}

export interface ResolveActiveSkillsOptions {
  readonly groups: readonly Readonly<Record<string, unknown>>[];
  readonly mainSocketGroup: number;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly gemsLuaPath?: string | undefined;
  readonly skillsDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly allocatedAscendancyNotables?: readonly AllocatedTreeNotableEntry[] | undefined;
  readonly gemLuaSource?:
    | {
        readonly gems: readonly ParsedGemLuaEntry[];
        readonly skills: readonly ParsedSkillQualityEntry[];
      }
    | undefined;
  readonly gemsZh?: ReadonlyMap<string, string> | undefined;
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

const QUALITY_MOD_RE = /\bquality\b/i;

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

function loadL10nDict(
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
    if (node.isOnlyImage || node.name.length === 0) {
      continue;
    }
    const isAscNotable =
      node.ascendancyName.length > 0 && node.isNotable && !node.isAscendancyStart;
    const isRegularNotable =
      node.ascendancyName.length === 0 && node.isNotable && !node.isAscendancyStart;
    if (!isAscNotable && !node.isKeystone && !isRegularNotable) {
      continue;
    }
    out.set(node.id, {
      nodeId: node.id,
      kind: isAscNotable ? "ascendancy_notable" : node.isKeystone ? "keystone" : "notable",
      name: node.name,
      ascendancyName: node.ascendancyName,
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

function translateIfDifferent(text: string, dict: ReadonlyMap<string, string>): string | undefined {
  const hit = dict.get(text);
  return hit !== undefined && hit.length > 0 && hit !== text ? hit : undefined;
}

/**
 * Resolve allocated Ascendancy Notables & Keystones with bilingual names and original stat
 * text from PoB2 `TreeData/<ver>/tree.lua` + localization dicts (zero hardcoded 0.5.5 node IDs).
 */
export function resolveAllocatedTreeHighlights(options: ResolveTreeHighlightsOptions): {
  readonly ascendancyNotables: readonly AllocatedTreeNotableEntry[];
  readonly keystones: readonly AllocatedTreeNotableEntry[];
} {
  if (options.allocatedNodes.length === 0) {
    return { ascendancyNotables: [], keystones: [] };
  }
  const catalog = loadTreeHighlights({
    engineDir: options.engineDir,
    treeVersion: options.treeVersion,
    treeLuaText: options.treeLuaText,
  });
  if (catalog.size === 0) {
    return { ascendancyNotables: [], keystones: [] };
  }
  const passivesDict = options.passivesZh ?? loadL10nDict("passives", options);

  const ascendancyNotables: AllocatedTreeNotableEntry[] = [];
  const keystones: AllocatedTreeNotableEntry[] = [];
  const seen = new Set<number>();

  for (const rawId of options.allocatedNodes) {
    const nodeId = Math.trunc(rawId);
    if (seen.has(nodeId)) {
      continue;
    }
    seen.add(nodeId);
    const meta = catalog.get(nodeId);
    if (meta === undefined || meta.kind === "notable") {
      continue;
    }

    const ovRaw = ownValue(options.overrides, String(nodeId));
    const ov = isRecord(ovRaw) ? ovRaw : undefined;
    const ovName = ov !== undefined ? readStringOr(ov, "name").trim() : "";
    const ovNameZh = ov !== undefined ? readStringOr(ov, "nameZh").trim() : "";
    const ovStats = ov !== undefined ? readStringArray(ov, "stats") : [];
    const ovStatsZh = ov !== undefined ? readStringArray(ov, "statsZh") : [];

    const name = ovName.length > 0 ? ovName : meta.name;
    const stats = ovStats.length > 0 ? ovStats : meta.stats;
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
    const ascendancyName = meta.ascendancyName.length > 0 ? meta.ascendancyName : undefined;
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
  return { ascendancyNotables, keystones };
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
    if (meta === undefined) {
      continue;
    }
    const ovRaw = ownValue(options.overrides, String(nodeId));
    const ov = isRecord(ovRaw) ? ovRaw : undefined;
    const ovName = ov !== undefined ? readStringOr(ov, "name").trim() : "";
    const ovNameZh = ov !== undefined ? readStringOr(ov, "nameZh").trim() : "";
    const name = ovName.length > 0 ? ovName : meta.name;
    pushName(name);
    pushName(
      (ovNameZh.length > 0 && ovNameZh !== name ? ovNameZh : undefined) ??
        translateIfDifferent(name, passivesDict),
    );
  }
  return out;
}

function normalizeGemNameKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function buildSkillLookup(
  gems: readonly ParsedGemLuaEntry[],
  skills: readonly ParsedSkillQualityEntry[],
): {
  readonly bySkillId: ReadonlyMap<string, ParsedSkillQualityEntry>;
  readonly byGemId: ReadonlyMap<string, ParsedSkillQualityEntry>;
  readonly byName: ReadonlyMap<string, ParsedSkillQualityEntry>;
} {
  const bySkillId = new Map<string, ParsedSkillQualityEntry>();
  const byName = new Map<string, ParsedSkillQualityEntry>();
  for (const sk of skills) {
    bySkillId.set(sk.skillId.toLowerCase(), sk);
    if (!sk.support && !sk.hidden) {
      const nk = normalizeGemNameKey(sk.name);
      if (nk.length > 0 && !byName.has(nk)) {
        byName.set(nk, sk);
      }
      if (sk.baseTypeName !== undefined) {
        const bk = normalizeGemNameKey(sk.baseTypeName);
        if (bk.length > 0 && !byName.has(bk)) {
          byName.set(bk, sk);
        }
      }
    }
  }
  const byGemId = new Map<string, ParsedSkillQualityEntry>();
  for (const g of gems) {
    if (g.isSupport) {
      continue;
    }
    const sk = bySkillId.get(g.grantedEffectId.toLowerCase());
    if (sk !== undefined) {
      byGemId.set(g.gemId.toLowerCase(), sk);
      const nk = normalizeGemNameKey(g.name);
      if (nk.length > 0 && !byName.has(nk)) {
        byName.set(nk, sk);
      }
    }
  }
  return { bySkillId, byGemId, byName };
}

function collectExternalQualitySources(
  notables: readonly AllocatedTreeNotableEntry[] | undefined,
): readonly string[] {
  if (notables === undefined || notables.length === 0) {
    return [];
  }
  const out: string[] = [];
  for (const node of notables) {
    const matchingStats = node.stats.filter((s) => QUALITY_MOD_RE.test(s));
    if (matchingStats.length === 0) {
      continue;
    }
    const prefix = node.ascendancyName ? `${node.ascendancyName}: ${node.name}` : node.name;
    out.push(`${prefix} — ${matchingStats.join("; ")}`);
  }
  return out;
}

function buildQualitySourceNote(externalSources: readonly string[]): string {
  const base =
    "inherentQualityStats 仅反映该主动技能宝石自身的固有品质效果（来自 PoB2 Data/Skills/*.lua），不包含升华、装备或符文赋予的外部品质加成。";
  if (externalSources.length === 0) {
    return base;
  }
  return `${base} 当前构筑已点升华中存在外部品质加成来源（见 externalQualitySources），请勿将其误判为该技能固有品质属性。`;
}

/**
 * Resolve active/main skill base properties and inherent quality effect text from PoB2
 * `Data/Gems.lua` + `Data/Skills/*.lua`, prioritizing the main socket group first and clearly
 * separating inherent gem quality effects from ascendancy/external quality bonuses.
 */
export function resolveActiveSkillDetails(
  options: ResolveActiveSkillsOptions,
): readonly ActiveSkillDetail[] {
  let source = options.gemLuaSource;
  if (source === undefined) {
    const engineDir = options.engineDir?.trim();
    if (!engineDir && !options.gemsLuaPath && !options.skillsDir) {
      return [];
    }
    try {
      const store = getGameDataStore({
        engineDir,
        gemsLuaPath: options.gemsLuaPath,
        skillsDir: options.skillsDir,
      });
      source = store.getGemLuaSource();
    } catch {
      return [];
    }
  }
  if (source.skills.length === 0) {
    return [];
  }

  const lookup = buildSkillLookup(source.gems, source.skills);
  const gemsDict = options.gemsZh ?? loadL10nDict("gems", options);
  const externalQualitySources = collectExternalQualitySources(options.allocatedAscendancyNotables);
  const qualitySourceNote = buildQualitySourceNote(externalQualitySources);

  // Order groups so the mainSocketGroup comes first, followed by remaining enabled groups.
  const orderedIndices: number[] = [];
  if (options.mainSocketGroup >= 1 && options.mainSocketGroup <= options.groups.length) {
    orderedIndices.push(options.mainSocketGroup - 1);
  }
  for (let i = 0; i < options.groups.length; i += 1) {
    if (i !== options.mainSocketGroup - 1) {
      orderedIndices.push(i);
    }
  }

  const details: ActiveSkillDetail[] = [];
  const seenSkillKeys = new Set<string>();

  for (const gi of orderedIndices) {
    const grp = options.groups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const isMainGroup = gi + 1 === options.mainSocketGroup;
    const rawGems = readRecordArray(grp, "gems");
    const gems = rawGems.length > 0 ? rawGems : readRecordArray(grp, "gemList");

    for (let ji = 0; ji < gems.length; ji += 1) {
      const gem = gems[ji];
      if (
        gem === undefined ||
        gem.enabled === false ||
        gem.support === true ||
        gem.isSupport === true
      ) {
        continue;
      }
      const name = (readStringOr(gem, "name") || readStringOr(gem, "nameSpec")).trim();
      const skillId = readStringOr(gem, "skillId").trim();
      const gemId = readStringOr(gem, "gemId").trim();
      if (name.length === 0 && skillId.length === 0) {
        continue;
      }

      const matched =
        (skillId.length > 0 ? lookup.bySkillId.get(skillId.toLowerCase()) : undefined) ??
        (gemId.length > 0 ? lookup.byGemId.get(gemId.toLowerCase()) : undefined) ??
        lookup.byName.get(normalizeGemNameKey(name));
      if (matched === undefined || matched.support) {
        continue;
      }

      const dedupeKey = `${gi + 1}:${matched.skillId}`;
      if (seenSkillKeys.has(dedupeKey)) {
        continue;
      }
      seenSkillKeys.add(dedupeKey);

      const level = Math.max(0, readInteger(gem, "level", 1));
      const gemQuality = Math.max(0, readInteger(gem, "quality", 0));
      const lvlStats = matched.levels?.[level] ?? matched.levels?.[1];

      const inherentQualityStats: SkillInherentQualityStat[] = [];
      for (const q of matched.qualityStats) {
        if (q.stat.startsWith("dummy_")) {
          continue;
        }
        inherentQualityStats.push({
          stat: q.stat,
          label: formatQualityStatLabel(q.stat, q.valuePerQuality),
          valuePerQuality: q.valuePerQuality,
          totalAtGemQuality: roundTo(gemQuality * q.valuePerQuality, 2),
          isAltQuality: q.isAltQuality,
          source: "skill_inherent_quality",
        });
      }

      const displayName = name.length > 0 ? name : matched.name;
      const rawNameZh = readStringOr(gem, "nameZh").trim();
      const nameZh =
        (rawNameZh.length > 0 && rawNameZh !== displayName ? rawNameZh : undefined) ??
        translateIfDifferent(displayName, gemsDict);

      const critChance = lvlStats?.critChance ?? matched.critChance;
      const attackSpeedMultiplier =
        lvlStats?.attackSpeedMultiplier ?? matched.attackSpeedMultiplier;
      const baseMultiplier = lvlStats?.baseMultiplier ?? matched.baseMultiplier;
      const manaCost = lvlStats?.manaCost ?? matched.manaCost;
      const spiritReservation = lvlStats?.spiritReservation ?? matched.spiritReservation;
      const cooldown = lvlStats?.cooldown ?? matched.cooldown;

      details.push({
        groupIndex: gi + 1,
        gemIndex: ji + 1,
        isMainGroup,
        name: displayName,
        ...(nameZh !== undefined ? { nameZh } : {}),
        ...(matched.skillId.length > 0 ? { skillId: matched.skillId } : {}),
        ...(gemId.length > 0 ? { gemId } : {}),
        level,
        gemQuality,
        ...(matched.description !== undefined ? { description: matched.description } : {}),
        ...(matched.castTime !== undefined ? { castTime: matched.castTime } : {}),
        ...(critChance !== undefined ? { critChance } : {}),
        ...(attackSpeedMultiplier !== undefined ? { attackSpeedMultiplier } : {}),
        ...(baseMultiplier !== undefined ? { baseMultiplier } : {}),
        ...(manaCost !== undefined ? { manaCost } : {}),
        ...(spiritReservation !== undefined ? { spiritReservation } : {}),
        ...(cooldown !== undefined ? { cooldown } : {}),
        ...(matched.skillTypes !== undefined && matched.skillTypes.length > 0
          ? { skillTypes: matched.skillTypes }
          : {}),
        inherentQualityStats,
        qualitySourceNote,
        ...(externalQualitySources.length > 0 ? { externalQualitySources } : {}),
      });
    }
  }

  return details;
}
