// SPDX-License-Identifier: GPL-3.0-only
import { echoArg, echoText, foldHan } from "@pob4agents/core";
import type { CatalogGemEntry } from "@pob4agents/game-data";
import type { StageIntervalPlan } from "./build_planner_tree.js";
import type { BuildPlannerSkillObject, BuildPlannerSupportEntry } from "./build_planner_types.js";
import type {
  ParsedXmlGem,
  ParsedXmlSkillGroup,
  ParsedXmlSkillSet,
  ParsedXmlSkillsSection,
} from "./build_planner_xml.js";

export interface BuildSkillsMappingResult {
  readonly skills: readonly BuildPlannerSkillObject[];
  readonly supportCount: number;
  readonly warnings: readonly string[];
}

interface GemLookupIndex {
  readonly byGemIdLower: ReadonlyMap<string, CatalogGemEntry>;
  readonly bySkillIdLower: ReadonlyMap<string, CatalogGemEntry>;
  readonly byVariantIdLower: ReadonlyMap<string, CatalogGemEntry>;
  readonly byNameLower: ReadonlyMap<string, CatalogGemEntry>;
}

interface ResolvedGemRef {
  readonly id: string;
  readonly isSupport: boolean;
  readonly isMeta: boolean;
  readonly displayName: string;
}

const META_GEM_HINTS = [
  "cast on ",
  "cast when ",
  "cast while ",
  "blasphemy",
  "elemental invocation",
  "reaper's invocation",
  "barrier invocation",
  "meta",
] as const;

function buildGemLookupIndex(gems: readonly CatalogGemEntry[]): GemLookupIndex {
  const byGemIdLower = new Map<string, CatalogGemEntry>();
  const bySkillIdLower = new Map<string, CatalogGemEntry>();
  const byVariantIdLower = new Map<string, CatalogGemEntry>();
  const byNameLower = new Map<string, CatalogGemEntry>();

  for (const gem of gems) {
    if (gem.gemId.length > 0) {
      const k = gem.gemId.toLowerCase();
      if (!byGemIdLower.has(k)) byGemIdLower.set(k, gem);
    }
    if (gem.skillId.length > 0) {
      const k = gem.skillId.toLowerCase();
      if (!bySkillIdLower.has(k)) bySkillIdLower.set(k, gem);
    }
    if (gem.variantId.length > 0) {
      const k = gem.variantId.toLowerCase();
      if (!byVariantIdLower.has(k)) byVariantIdLower.set(k, gem);
    }
    for (const candidate of [gem.name, gem.zhCn, gem.zhTw]) {
      const trimmed = candidate.trim();
      if (trimmed.length === 0) continue;
      const low = trimmed.toLowerCase();
      if (!byNameLower.has(low)) byNameLower.set(low, gem);
      const folded = foldHan(trimmed).toLowerCase();
      if (folded.length > 0 && !byNameLower.has(folded)) {
        byNameLower.set(folded, gem);
      }
    }
  }

  return { byGemIdLower, bySkillIdLower, byVariantIdLower, byNameLower };
}

function isMetadataGemPath(raw: string): boolean {
  return /^Metadata\/Items\/Gems?\//i.test(raw);
}

function inferIsSupportFromId(gemId: string, skillId: string): boolean {
  return /\/SupportGem/i.test(gemId) || /^Support/i.test(skillId) || /Support$/i.test(skillId);
}

function inferIsMetaGem(gemId: string, name: string): boolean {
  if (/MetaGem/i.test(gemId)) {
    return true;
  }
  const low = name.trim().toLowerCase();
  return META_GEM_HINTS.some((hint) => low.startsWith(hint) || low === hint);
}

function resolveGemRef(gem: ParsedXmlGem, index: GemLookupIndex): ResolvedGemRef | null {
  const fromGemId =
    gem.gemId.length > 0 ? index.byGemIdLower.get(gem.gemId.toLowerCase()) : undefined;
  const fromSkillId =
    fromGemId === undefined && gem.skillId.length > 0
      ? index.bySkillIdLower.get(gem.skillId.toLowerCase())
      : undefined;
  const fromVariant =
    fromGemId === undefined && fromSkillId === undefined && gem.variantId.length > 0
      ? index.byVariantIdLower.get(gem.variantId.toLowerCase())
      : undefined;
  const normName = gem.nameSpec.trim();
  const fromName =
    fromGemId === undefined &&
    fromSkillId === undefined &&
    fromVariant === undefined &&
    normName.length > 0
      ? (index.byNameLower.get(normName.toLowerCase()) ??
        index.byNameLower.get(foldHan(normName).toLowerCase()))
      : undefined;

  const catalogHit = fromGemId ?? fromSkillId ?? fromVariant ?? fromName;
  if (catalogHit !== undefined) {
    if (catalogHit.isItemGranted || !isMetadataGemPath(catalogHit.gemId)) {
      return null;
    }
    return {
      id: catalogHit.gemId,
      isSupport: catalogHit.isSupport,
      isMeta: !catalogHit.isSupport && inferIsMetaGem(catalogHit.gemId, catalogHit.name),
      displayName: catalogHit.name,
    };
  }

  if (isMetadataGemPath(gem.gemId)) {
    const isSupport = inferIsSupportFromId(gem.gemId, gem.skillId);
    const displayName = normName || gem.skillId || gem.gemId;
    return {
      id: gem.gemId,
      isSupport,
      isMeta: !isSupport && inferIsMetaGem(gem.gemId, displayName),
      displayName,
    };
  }
  return null;
}

function convertSkillGroups(
  groups: readonly ParsedXmlSkillGroup[],
  index: GemLookupIndex,
  levelInterval: readonly [number, number] | undefined,
  warnings: Set<string>,
): BuildPlannerSkillObject[] {
  const out: BuildPlannerSkillObject[] = [];

  for (const group of groups) {
    if (!group.enabled) {
      continue;
    }
    if (group.source.toLowerCase().startsWith("item:")) {
      continue;
    }

    const actives: ResolvedGemRef[] = [];
    const supports: string[] = [];
    const seenSupports = new Set<string>();

    for (const gem of group.gems) {
      if (!gem.enabled) {
        continue;
      }
      const resolved = resolveGemRef(gem, index);
      if (resolved === null) {
        const label = gem.nameSpec || gem.skillId || gem.gemId;
        if (label.length > 0 && !group.source) {
          warnings.add(`Skipped non-gem or unmapped skill '${echoText(label)}' in .build export.`);
        }
        continue;
      }
      if (resolved.isSupport) {
        if (!seenSupports.has(resolved.id)) {
          seenSupports.add(resolved.id);
          supports.push(resolved.id);
        }
      } else if (resolved.isMeta) {
        warnings.add(
          `Skipped Meta gem '${echoText(resolved.displayName)}' (${echoText(resolved.id)}); PoE2 Build Planner does not currently support Meta gems.`,
        );
      } else {
        actives.push(resolved);
      }
    }

    const supportEntries: BuildPlannerSupportEntry[] =
      levelInterval !== undefined
        ? supports.map((id) => ({ id, level_interval: levelInterval }))
        : supports;

    for (const active of actives) {
      const noteParts: string[] = [];
      if (
        group.label.length > 0 &&
        group.label.toLowerCase() !== active.displayName.toLowerCase()
      ) {
        noteParts.push(group.label);
      }
      const additionalText = noteParts.length > 0 ? noteParts.join(" | ") : undefined;
      out.push({
        id: active.id,
        ...(levelInterval !== undefined ? { level_interval: levelInterval } : {}),
        ...(additionalText !== undefined ? { additional_text: additionalText } : {}),
        ...(supportEntries.length > 0 ? { support_skills: supportEntries } : {}),
      });
    }
  }
  return out;
}

function skillSignature(skill: BuildPlannerSkillObject): string {
  const supportIds = (skill.support_skills ?? [])
    .map((s) => (typeof s === "string" ? s : s.id))
    .join(",");
  return `${skill.id}\0${skill.additional_text ?? ""}\0${supportIds}`;
}

function mergeMultiStageSkillSets(
  skillSets: readonly ParsedXmlSkillSet[],
  stagePlans: readonly StageIntervalPlan[],
  index: GemLookupIndex,
  warnings: Set<string>,
): BuildPlannerSkillObject[] {
  interface TrackedSkill {
    readonly base: BuildPlannerSkillObject;
    readonly stageIndices: number[];
  }
  const orderedKeys: string[] = [];
  const tracked = new Map<string, TrackedSkill>();

  for (let sIdx = 0; sIdx < stagePlans.length; sIdx += 1) {
    const skillSet = skillSets[sIdx];
    if (skillSet === undefined) {
      continue;
    }
    const stageSkills = convertSkillGroups(skillSet.groups, index, undefined, warnings);
    for (const sk of stageSkills) {
      const key = skillSignature(sk);
      let entry = tracked.get(key);
      if (entry === undefined) {
        entry = { base: sk, stageIndices: [] };
        tracked.set(key, entry);
        orderedKeys.push(key);
      }
      if (entry.stageIndices[entry.stageIndices.length - 1] !== sIdx) {
        entry.stageIndices.push(sIdx);
      }
    }
  }

  const out: BuildPlannerSkillObject[] = [];
  for (const key of orderedKeys) {
    const entry = tracked.get(key);
    if (entry === undefined || entry.stageIndices.length === 0) {
      continue;
    }
    let spanStart = entry.stageIndices[0] ?? 0;
    let spanEnd = spanStart;
    const emitSpan = (startIdx: number, endIdx: number): void => {
      const interval: readonly [number, number] = [
        stagePlans[startIdx]?.levelInterval[0] ?? 1,
        stagePlans[endIdx]?.levelInterval[1] ?? 100,
      ];
      const supports: BuildPlannerSupportEntry[] | undefined =
        entry.base.support_skills !== undefined && entry.base.support_skills.length > 0
          ? entry.base.support_skills.map((sup) => ({
              id: typeof sup === "string" ? sup : sup.id,
              level_interval: interval,
            }))
          : undefined;
      out.push({
        id: entry.base.id,
        level_interval: interval,
        ...(entry.base.additional_text !== undefined
          ? { additional_text: entry.base.additional_text }
          : {}),
        ...(supports !== undefined ? { support_skills: supports } : {}),
      });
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
  return out;
}

export function buildPlannerSkillsFromXml(params: {
  readonly skillsSection: ParsedXmlSkillsSection;
  readonly catalogGems: readonly CatalogGemEntry[];
  readonly mergeStages: boolean;
  readonly stagePlans: readonly StageIntervalPlan[];
}): BuildSkillsMappingResult {
  const { skillsSection, catalogGems, mergeStages, stagePlans } = params;
  const warnings = new Set<string>();
  if (skillsSection.skillSets.length === 0) {
    return { skills: [], supportCount: 0, warnings: [] };
  }

  const index = buildGemLookupIndex(catalogGems);
  let skills: BuildPlannerSkillObject[];

  if (
    mergeStages &&
    stagePlans.length > 1 &&
    skillsSection.skillSets.length === stagePlans.length
  ) {
    skills = mergeMultiStageSkillSets(skillsSection.skillSets, stagePlans, index, warnings);
  } else {
    if (
      mergeStages &&
      stagePlans.length > 1 &&
      skillsSection.skillSets.length > 1 &&
      skillsSection.skillSets.length !== stagePlans.length
    ) {
      warnings.add(
        `SkillSet count (${skillsSection.skillSets.length}) does not match Spec stage count (${stagePlans.length}); exported active SkillSet #${echoArg(skillsSection.activeSkillSetId)}.`,
      );
    }
    const activeSet =
      skillsSection.skillSets.find((s) => s.id === skillsSection.activeSkillSetId) ??
      skillsSection.skillSets[0];
    skills =
      activeSet !== undefined
        ? convertSkillGroups(activeSet.groups, index, undefined, warnings)
        : [];
  }

  let supportCount = 0;
  for (const sk of skills) {
    supportCount += sk.support_skills?.length ?? 0;
  }
  return { skills, supportCount, warnings: [...warnings] };
}
