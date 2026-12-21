// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import {
  formatQualityStatLabel,
  getGemGrantedEffectIds,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
} from "@pob4agents/game-data";
import { getGameDataStore } from "@pob4agents/game-store";
import {
  type ActiveSkillDetail,
  type AllocatedTreeNotableEntry,
  BridgeListSkillsGemMetaSchema,
  type SkillGemlingAltQualityStat,
  type SkillInherentQualityStat,
} from "@pob4agents/schema";
import {
  type AllocatedQualitySourceNode,
  isGemlingAltQualityNode,
  loadL10nDict,
  QUALITY_MOD_RE,
  translateIfDifferent,
} from "./inspect_details.js";
import { readInteger, readRecordArray, roundTo } from "./worker_adapter.js";

export interface ResolveActiveSkillsOptions {
  readonly groups: readonly Readonly<Record<string, unknown>>[];
  readonly mainSocketGroup: number;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly gemsLuaPath?: string | undefined;
  readonly skillsDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly useAltGemQualityStats?: boolean | undefined;
  readonly allocatedAscendancyNotables?: readonly AllocatedTreeNotableEntry[] | undefined;
  readonly allocatedQualitySourceNodes?: readonly AllocatedQualitySourceNode[] | undefined;
  readonly gemLuaSource?:
    | {
        readonly gems: readonly ParsedGemLuaEntry[];
        readonly skills: readonly ParsedSkillQualityEntry[];
      }
    | undefined;
  readonly gemsZh?: ReadonlyMap<string, string> | undefined;
}

interface SkillLookupIndex {
  readonly bySkillId: ReadonlyMap<string, ParsedSkillQualityEntry>;
  readonly byGemId: ReadonlyMap<string, ParsedGemLuaEntry>;
  readonly byGrantedEffectId: ReadonlyMap<string, ParsedGemLuaEntry>;
  readonly byGemName: ReadonlyMap<string, ParsedGemLuaEntry>;
  readonly bySkillName: ReadonlyMap<string, ParsedSkillQualityEntry>;
}

function normalizeGemNameKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function buildSkillLookup(
  gems: readonly ParsedGemLuaEntry[],
  skills: readonly ParsedSkillQualityEntry[],
): SkillLookupIndex {
  const bySkillId = new Map<string, ParsedSkillQualityEntry>();
  const bySkillName = new Map<string, ParsedSkillQualityEntry>();
  for (const sk of skills) {
    bySkillId.set(sk.skillId.toLowerCase(), sk);
    if (!sk.support && !sk.hidden) {
      const nk = normalizeGemNameKey(sk.name);
      if (nk.length > 0 && !bySkillName.has(nk)) {
        bySkillName.set(nk, sk);
      }
      if (sk.baseTypeName !== undefined) {
        const bk = normalizeGemNameKey(sk.baseTypeName);
        if (bk.length > 0 && !bySkillName.has(bk)) {
          bySkillName.set(bk, sk);
        }
      }
    }
  }

  const byGemId = new Map<string, ParsedGemLuaEntry>();
  const byGrantedEffectId = new Map<string, ParsedGemLuaEntry>();
  const byGemName = new Map<string, ParsedGemLuaEntry>();
  for (const g of gems) {
    if (g.isSupport) {
      continue;
    }
    byGemId.set(g.gemId.toLowerCase(), g);
    const nk = normalizeGemNameKey(g.name);
    if (nk.length > 0 && !byGemName.has(nk)) {
      byGemName.set(nk, g);
    }
    for (const effectId of getGemGrantedEffectIds(g)) {
      const ek = effectId.toLowerCase();
      if (!byGrantedEffectId.has(ek)) {
        byGrantedEffectId.set(ek, g);
      }
    }
  }

  return { bySkillId, byGemId, byGrantedEffectId, byGemName, bySkillName };
}

interface FormattedExternalQualityEntry {
  readonly key: string;
  readonly tag: string;
  readonly prefix: string;
  readonly statsText: string;
}

function formatExternalQualityLabel(node: {
  readonly name: string;
  readonly ascendancyName?: string | undefined;
  readonly stats: readonly string[];
  readonly unlocksGemlingAltQuality: boolean;
}): FormattedExternalQualityEntry | null {
  const matchingStats = node.stats.filter((s) => QUALITY_MOD_RE.test(s));
  if (matchingStats.length === 0 && !node.unlocksGemlingAltQuality) {
    return null;
  }
  const tag = node.unlocksGemlingAltQuality ? "[Gemling Alt Quality Unlock]" : "[Quality Bonus]";
  const prefix =
    node.ascendancyName !== undefined && node.ascendancyName.length > 0
      ? `${node.ascendancyName}: ${node.name}`
      : node.name;
  const statsText = (matchingStats.length > 0 ? matchingStats : node.stats).join("; ");
  return { key: `${tag} ${prefix} — ${statsText}`, tag, prefix, statsText };
}

function collectExternalQualitySources(
  qualityNodes: readonly AllocatedQualitySourceNode[] | undefined,
  ascendancyNotables: readonly AllocatedTreeNotableEntry[] | undefined,
): readonly string[] {
  const rawNodes: ReadonlyArray<{
    readonly name: string;
    readonly ascendancyName?: string | undefined;
    readonly stats: readonly string[];
    readonly unlocksGemlingAltQuality: boolean;
  }> =
    qualityNodes !== undefined && qualityNodes.length > 0
      ? qualityNodes
      : (ascendancyNotables ?? []).map((n) => ({
          name: n.name,
          ascendancyName: n.ascendancyName,
          stats: n.stats,
          unlocksGemlingAltQuality: isGemlingAltQualityNode(n),
        }));

  const counts = new Map<string, FormattedExternalQualityEntry & { count: number }>();
  const order: string[] = [];

  for (const node of rawNodes) {
    const entry = formatExternalQualityLabel(node);
    if (entry === null) {
      continue;
    }
    const existing = counts.get(entry.key);
    if (existing !== undefined) {
      existing.count += 1;
    } else {
      counts.set(entry.key, { ...entry, count: 1 });
      order.push(entry.key);
    }
  }

  return order.map((key) => {
    const rec = counts.get(key);
    if (rec === undefined || rec.count <= 1) {
      return key;
    }
    return `${rec.tag} ${rec.prefix} (×${rec.count}) — ${rec.statsText}`;
  });
}

function resolveUseAltGemQuality(options: ResolveActiveSkillsOptions): boolean {
  if (options.useAltGemQualityStats !== undefined) {
    return options.useAltGemQualityStats === true;
  }
  if (options.allocatedQualitySourceNodes?.some((n) => n.unlocksGemlingAltQuality)) {
    return true;
  }
  return options.allocatedAscendancyNotables?.some((n) => isGemlingAltQualityNode(n)) ?? false;
}

function buildQualitySourceNote(
  useAltGemQualityStats: boolean,
  externalSources: readonly string[],
): string {
  const inherentRule =
    "inherentQualityStats 仅反映该主动技能宝石自身的常规固有品质效果（来自 PoB2 Data/Skills/*.lua qualityStats，全职业通用）；totalAtGemQuality 按宝石自身 gemQuality 计算，存在外部品质加值时另在 totalAtEffectiveQuality 给出 effectiveQuality 下的合计值。";
  const altRule = useAltGemQualityStats
    ? "gemlingAltQualityStats 反映古灵使徒升华大点 Advanced Thaumaturgy 解锁的异质品质效果（altQualityStats），当前构筑已激活（active=true），但仍属升华赋予而非技能固有品质。"
    : "gemlingAltQualityStats 仅为古灵使徒升华大点 Advanced Thaumaturgy 专属异质品质（altQualityStats）；当前构筑未激活（active=false，totalAtGemQuality=0），严禁将其当作已生效效果或技能固有品质。";
  if (externalSources.length === 0) {
    return `${inherentRule} ${altRule}`;
  }
  return `${inherentRule} ${altRule} 外部品质加值与解锁来源见 externalQualitySources，请勿将其误判为该技能固有品质属性。`;
}

function collectRelatedSkills(
  primarySkill: ParsedSkillQualityEntry | undefined,
  matchedGem: ParsedGemLuaEntry | undefined,
  lookup: SkillLookupIndex,
): readonly ParsedSkillQualityEntry[] {
  const out: ParsedSkillQualityEntry[] = [];
  const seen = new Set<string>();
  const addById = (effectId: string): void => {
    const sk = lookup.bySkillId.get(effectId.toLowerCase());
    if (sk !== undefined && !seen.has(sk.skillId)) {
      seen.add(sk.skillId);
      out.push(sk);
    }
  };
  if (matchedGem !== undefined) {
    for (const effectId of getGemGrantedEffectIds(matchedGem)) {
      addById(effectId);
    }
  }
  if (primarySkill !== undefined && !seen.has(primarySkill.skillId)) {
    seen.add(primarySkill.skillId);
    out.unshift(primarySkill);
  }
  return out;
}

function buildSkillQualityStatsBuckets(
  relatedSkills: readonly ParsedSkillQualityEntry[],
  gemQuality: number,
  effectiveQuality: number | undefined,
  useAltGemQualityStats: boolean,
): {
  readonly inherentQualityStats: readonly SkillInherentQualityStat[];
  readonly gemlingAltQualityStats: readonly SkillGemlingAltQualityStat[];
} {
  const inherentQualityStats: SkillInherentQualityStat[] = [];
  const seenInherentStats = new Set<string>();
  const gemlingAltQualityStats: SkillGemlingAltQualityStat[] = [];
  const seenAltStats = new Set<string>();
  const hasEffectiveDelta = effectiveQuality !== undefined && effectiveQuality !== gemQuality;

  for (const sk of relatedSkills) {
    for (const q of sk.qualityStats) {
      const dedupeKey = `${q.stat}:${q.valuePerQuality}`;
      if (q.stat.startsWith("dummy_") || seenInherentStats.has(dedupeKey)) {
        continue;
      }
      seenInherentStats.add(dedupeKey);
      inherentQualityStats.push({
        stat: q.stat,
        label: formatQualityStatLabel(q.stat, q.valuePerQuality),
        valuePerQuality: q.valuePerQuality,
        totalAtGemQuality: roundTo(gemQuality * q.valuePerQuality, 2),
        ...(hasEffectiveDelta
          ? { totalAtEffectiveQuality: roundTo(effectiveQuality * q.valuePerQuality, 2) }
          : {}),
        source: "skill_inherent_quality",
      });
    }
    for (const q of sk.altQualityStats) {
      const dedupeKey = `${q.stat}:${q.valuePerQuality}`;
      if (q.stat.startsWith("dummy_") || seenAltStats.has(dedupeKey)) {
        continue;
      }
      seenAltStats.add(dedupeKey);
      if (useAltGemQualityStats) {
        gemlingAltQualityStats.push({
          stat: q.stat,
          label: formatQualityStatLabel(q.stat, q.valuePerQuality),
          valuePerQuality: q.valuePerQuality,
          totalAtGemQuality: roundTo(gemQuality * q.valuePerQuality, 2),
          ...(hasEffectiveDelta
            ? { totalAtEffectiveQuality: roundTo(effectiveQuality * q.valuePerQuality, 2) }
            : {}),
          active: true,
          source: "ascendancy_gemling_alt_quality",
        });
      } else {
        gemlingAltQualityStats.push({
          stat: q.stat,
          label: formatQualityStatLabel(q.stat, q.valuePerQuality),
          valuePerQuality: q.valuePerQuality,
          totalAtGemQuality: 0,
          active: false,
          source: "ascendancy_gemling_alt_quality",
        });
      }
    }
  }
  return { inherentQualityStats, gemlingAltQualityStats };
}

/**
 * Resolve active/main skill base properties, inherent quality stats, and Gemling Legionnaire
 * `Advanced Thaumaturgy` alt-quality stats from PoB2 `Data/Gems.lua` + `Data/Skills/*.lua`,
 * aggregating multi-effect gems (`additionalGrantedEffectId1..N`, including `hidden` sub-effects)
 * while strictly separating inherent quality from ascendancy alt-quality and external bonuses.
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
  const useAltGemQualityStats = resolveUseAltGemQuality(options);
  const externalQualitySources = collectExternalQualitySources(
    options.allocatedQualitySourceNodes,
    options.allocatedAscendancyNotables,
  );
  const qualitySourceNote = buildQualitySourceNote(useAltGemQualityStats, externalQualitySources);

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
      if (name.length === 0 && skillId.length === 0 && gemId.length === 0) {
        continue;
      }

      const matchedGem =
        (gemId.length > 0 ? lookup.byGemId.get(gemId.toLowerCase()) : undefined) ??
        (skillId.length > 0 ? lookup.byGrantedEffectId.get(skillId.toLowerCase()) : undefined) ??
        lookup.byGemName.get(normalizeGemNameKey(name));
      const primarySkill =
        (skillId.length > 0 ? lookup.bySkillId.get(skillId.toLowerCase()) : undefined) ??
        (matchedGem !== undefined
          ? lookup.bySkillId.get(matchedGem.grantedEffectId.toLowerCase())
          : undefined) ??
        lookup.bySkillName.get(normalizeGemNameKey(name));

      const relatedSkills = collectRelatedSkills(primarySkill, matchedGem, lookup);
      const anchorSkill = primarySkill ?? relatedSkills[0];
      if (anchorSkill === undefined || anchorSkill.support || matchedGem?.isSupport === true) {
        continue;
      }

      const dedupeKey = `${gi + 1}:${anchorSkill.skillId}`;
      if (seenSkillKeys.has(dedupeKey)) {
        continue;
      }
      seenSkillKeys.add(dedupeKey);

      const level = Math.max(0, readInteger(gem, "level", 1));
      const gemQuality = Math.max(0, readInteger(gem, "quality", 0));
      const bridgeMeta = BridgeListSkillsGemMetaSchema.safeParse(gem);
      const effectiveQuality = bridgeMeta.success ? bridgeMeta.data.effectiveQuality : undefined;
      const statSetIndex = bridgeMeta.success ? bridgeMeta.data.statSetIndex : undefined;
      const statSetLabel = bridgeMeta.success ? bridgeMeta.data.statSetLabel : undefined;
      const statSetCount = bridgeMeta.success ? bridgeMeta.data.statSetCount : undefined;
      const availableStatSets = bridgeMeta.success ? bridgeMeta.data.availableStatSets : undefined;

      const { inherentQualityStats, gemlingAltQualityStats } = buildSkillQualityStatsBuckets(
        relatedSkills,
        gemQuality,
        effectiveQuality,
        useAltGemQualityStats,
      );

      const displayName = name.length > 0 ? name : (matchedGem?.name ?? anchorSkill.name);
      const rawNameZh = readStringOr(gem, "nameZh").trim();
      const nameZh =
        (rawNameZh.length > 0 && rawNameZh !== displayName ? rawNameZh : undefined) ??
        translateIfDifferent(displayName, gemsDict);

      const lvlStats = anchorSkill.levels?.[level] ?? anchorSkill.levels?.[1];
      const critChance = lvlStats?.critChance ?? anchorSkill.critChance;
      const attackSpeedMultiplier =
        lvlStats?.attackSpeedMultiplier ?? anchorSkill.attackSpeedMultiplier;
      const baseMultiplier = lvlStats?.baseMultiplier ?? anchorSkill.baseMultiplier;
      const manaCost = lvlStats?.manaCost ?? anchorSkill.manaCost;
      const spiritReservation = lvlStats?.spiritReservation ?? anchorSkill.spiritReservation;
      const cooldown = lvlStats?.cooldown ?? anchorSkill.cooldown;

      details.push({
        groupIndex: gi + 1,
        gemIndex: ji + 1,
        isMainGroup,
        name: displayName,
        ...(nameZh !== undefined ? { nameZh } : {}),
        ...(anchorSkill.skillId.length > 0 ? { skillId: anchorSkill.skillId } : {}),
        ...(gemId.length > 0
          ? { gemId }
          : matchedGem !== undefined
            ? { gemId: matchedGem.gemId }
            : {}),
        level,
        gemQuality,
        ...(effectiveQuality !== undefined ? { effectiveQuality } : {}),
        ...(statSetIndex !== undefined ? { statSetIndex } : {}),
        ...(statSetLabel !== undefined ? { statSetLabel } : {}),
        ...(statSetCount !== undefined ? { statSetCount } : {}),
        ...(availableStatSets !== undefined ? { availableStatSets } : {}),
        ...(anchorSkill.description !== undefined ? { description: anchorSkill.description } : {}),
        ...(anchorSkill.castTime !== undefined ? { castTime: anchorSkill.castTime } : {}),
        ...(critChance !== undefined ? { critChance } : {}),
        ...(attackSpeedMultiplier !== undefined ? { attackSpeedMultiplier } : {}),
        ...(baseMultiplier !== undefined ? { baseMultiplier } : {}),
        ...(manaCost !== undefined ? { manaCost } : {}),
        ...(spiritReservation !== undefined ? { spiritReservation } : {}),
        ...(cooldown !== undefined ? { cooldown } : {}),
        ...(anchorSkill.skillTypes !== undefined && anchorSkill.skillTypes.length > 0
          ? { skillTypes: anchorSkill.skillTypes }
          : {}),
        inherentQualityStats,
        gemlingAltQualityStats,
        qualitySourceNote,
        ...(externalQualitySources.length > 0 ? { externalQualitySources } : {}),
      });
    }
  }

  return details;
}
