// SPDX-License-Identifier: GPL-3.0-only
import {
  decodeXmlEntities,
  detectStalePre10BuildWarnings,
  isExplicitLegacyZeroXTree,
} from "@pob4agents/build-import";
import { readNumberOr } from "@pob4agents/core";
import { getPatch10RemovedGemNote } from "@pob4agents/game-data";
import type { TreeNodeMeta } from "@pob4agents/lua-bridge";
import { roundTo } from "../worker_adapter.js";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseActiveTreeSpecFromXml,
  parseXmlAttributes,
} from "../xml_utils.js";
import {
  type CompareAttributePrereqEntry,
  type CompareAttributesPrereqDiff,
  computePostEquipPrereqMargins,
} from "./compare_prereq_margins.js";
import type { CompareSlotAttributionReport } from "./compare_slots.js";

export type { CompareAttributePrereqEntry, CompareAttributesPrereqDiff };

export interface SupportGemLevelDiff {
  readonly name: string;
  readonly mainLevel: number;
  readonly refLevel: number;
  readonly levelDelta: number;
  readonly mainQuality: number;
  readonly refQuality: number;
  readonly qualityDelta: number;
}

export interface SupportGemSpecEntry {
  readonly name: string;
  readonly level: number;
  readonly quality: number;
}

export interface CompareMainSkillPrereqDiff {
  readonly mainActiveName: string;
  readonly refActiveName: string;
  readonly sameActiveSkill: boolean;
  readonly mainLevel: number;
  readonly refLevel: number;
  readonly levelDelta: number;
  readonly mainQuality: number;
  readonly refQuality: number;
  readonly qualityDelta: number;
  readonly mainSupportCount: number;
  readonly refSupportCount: number;
  readonly supportCountDelta: number;
  readonly commonSupports: readonly SupportGemLevelDiff[];
  readonly missingSupports: readonly SupportGemSpecEntry[];
  readonly extraSupports: readonly SupportGemSpecEntry[];
}

export interface CompareProgressionPrereqDiff {
  readonly level: { readonly main: number; readonly ref: number; readonly delta: number };
  readonly passivePoints: { readonly main: number; readonly ref: number; readonly delta: number };
  readonly ascendancyPoints: {
    readonly main: number;
    readonly ref: number;
    readonly delta: number;
    readonly known: boolean;
  };
}

export interface CompareSpiritPrereqDiff {
  readonly mainTotal: number;
  readonly mainUsed: number;
  readonly mainUnreserved: number;
  readonly refTotal: number;
  readonly refUsed: number;
  readonly refUnreserved: number;
  readonly totalDelta: number;
  readonly usedDelta: number;
  readonly gearSpiritDelta: number;
  readonly mainPostEquipTotal: number;
  readonly netMarginAfterEquip: number;
  readonly refReservedExceedsMainTotal: boolean;
  readonly shortfallForRefSetup: number;
}

export type UtilityGroupCategory =
  "aura_buff" | "curse_mark" | "exposure_debuff" | "trigger_meta" | "utility";

export interface MissingUtilitySkillGroup {
  readonly name: string;
  readonly label: string;
  readonly category: UtilityGroupCategory;
  readonly status: "missing" | "disabled_in_main";
  readonly refLevel: number;
  readonly refQuality: number;
  readonly refSupportCount: number;
}

export interface SideStaleBuildInfo {
  readonly isStale: boolean;
  readonly treeVersion: string | null;
  readonly isLegacyZeroXTree: boolean;
  readonly removedGems: readonly string[];
  readonly warnings: readonly string[];
}

export interface CompareStaleBuildReport {
  readonly anyStale: boolean;
  readonly main: SideStaleBuildInfo;
  readonly ref: SideStaleBuildInfo;
  readonly warnings: readonly string[];
}

export interface ComparePrereqDiffReport {
  readonly mainSkill: CompareMainSkillPrereqDiff;
  readonly progression: CompareProgressionPrereqDiff;
  readonly spirit: CompareSpiritPrereqDiff;
  readonly attributes?: CompareAttributesPrereqDiff | undefined;
  readonly missingUtilityGroups: readonly MissingUtilitySkillGroup[];
  readonly staleBuild: CompareStaleBuildReport;
}

export interface ComputeComparePrereqDiffOptions {
  readonly catalog?: ReadonlyMap<number, TreeNodeMeta> | null | undefined;
  readonly mainLevel?: number | undefined;
  readonly refLevel?: number | undefined;
  readonly mainStats?: Readonly<Record<string, unknown>> | undefined;
  readonly refStats?: Readonly<Record<string, unknown>> | undefined;
  readonly slotAttribution?: CompareSlotAttributionReport | undefined;
}

interface ParsedGemEntry {
  readonly name: string;
  readonly skillId: string;
  readonly level: number;
  readonly quality: number;
  readonly enabled: boolean;
  readonly isSupport: boolean;
}

interface ParsedSkillGroup {
  readonly index: number;
  readonly label: string;
  readonly enabled: boolean;
  readonly mainActiveSkill: number;
  readonly gems: readonly ParsedGemEntry[];
}

const DEFAULT_ATTACK_NAMES = new Set([
  "defaultattack",
  "default attack",
  "melee",
  "unarmed",
  "move",
  "interact",
]);

const CURSE_MARK_RE =
  /\b(?:curse|mark|conductivity|flammability|frostbite|despair|enfeeble|temporal chains|vulnerability|elemental weakness|sniper's mark|voltaic mark|freezing mark)\b/i;
const EXPOSURE_DEBUFF_RE =
  /\b(?:exposure|frost bomb|orb of storms|solar orb|eye of winter|wither|dark effigy|contagion|blasphemy)\b/i;
const TRIGGER_META_RE =
  /\b(?:cast on|cast when|combat frenzy|charge regulation|lingering illusion|barrier invocation|elemental invocation|reaper's invocation)\b/i;
const AURA_BUFF_RE =
  /\b(?:herald|wind dancer|ghost dance|arctic armour|grim feast|archmage|blink|berserk|time of need|overwhelming presence|scavenged plating|alchemist's boon|magma barrier|withering presence|purity|conflux|mana remnants|barkskin|banner)\b/i;

function parseIntAttr(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim() ?? "";
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : fallback;
}

function isLikelySupportGem(attrs: Readonly<Record<string, string>>, idxInGroup: number): boolean {
  const explicit = (attrs.support ?? attrs.isSupport)?.trim().toLowerCase();
  if (explicit === "true" || explicit === "1") return true;
  if (explicit === "false" || explicit === "0") return false;
  const gemId = decodeXmlEntities(attrs.gemId ?? "").toLowerCase();
  const skillId = decodeXmlEntities(attrs.skillId ?? "").toLowerCase();
  const variantId = decodeXmlEntities(attrs.variantId ?? "").toLowerCase();
  const nameSpec = decodeXmlEntities(attrs.nameSpec ?? "").toLowerCase();
  if (gemId.includes("skillgem")) {
    return false;
  }
  if (
    gemId.includes("support") ||
    skillId.includes("support") ||
    variantId.includes("support") ||
    nameSpec.includes("support")
  ) {
    return true;
  }
  if (gemId.length > 0 || skillId.length > 0) {
    return false;
  }
  return idxInGroup > 0;
}

function parseSkillGroupsFromXml(xml: string): {
  readonly mainSocketGroup: number;
  readonly groups: readonly ParsedSkillGroup[];
} {
  const buildBlock = findFirstXmlTag(xml, "Build");
  const mainSocketGroup =
    buildBlock !== null
      ? parseIntAttr(parseXmlAttributes(buildBlock.header).mainSocketGroup, 1)
      : 1;

  const skillsBlock = findFirstXmlTag(xml, "Skills");
  if (skillsBlock === null) return { mainSocketGroup, groups: [] };

  const activeSetId = (parseXmlAttributes(skillsBlock.header).activeSkillSet ?? "1").trim() || "1";
  const skillSets = findXmlTagBlocks(skillsBlock.inner, "SkillSet");
  const chosenSet =
    skillSets.find((s) => (parseXmlAttributes(s.header).id ?? "").trim() === activeSetId) ??
    skillSets[0];
  const container = chosenSet !== undefined ? chosenSet.inner : skillsBlock.inner;

  const groups: ParsedSkillGroup[] = [];
  const skillBlocks = findXmlTagBlocks(container, "Skill");
  for (const sb of skillBlocks) {
    const attrs = parseXmlAttributes(sb.header);
    if ((attrs.removed ?? "").trim().toLowerCase() === "true") continue;
    const enabled = (attrs.enabled ?? "true").trim().toLowerCase() !== "false";
    const label = decodeXmlEntities(attrs.label ?? "").trim();
    const mainActiveSkill = parseIntAttr(attrs.mainActiveSkill, 1);
    const gemBlocks = findXmlTagBlocks(sb.inner, "Gem");
    const gems: ParsedGemEntry[] = [];
    for (let gi = 0; gi < gemBlocks.length; gi += 1) {
      const gb = gemBlocks[gi];
      if (gb === undefined) continue;
      const gAttrs = parseXmlAttributes(gb.header);
      const name = decodeXmlEntities(gAttrs.nameSpec ?? gAttrs.skillId ?? "").trim();
      if (name.length === 0) continue;
      gems.push({
        name,
        skillId: decodeXmlEntities(gAttrs.skillId ?? "").trim(),
        level: parseIntAttr(gAttrs.level, 1),
        quality: parseIntAttr(gAttrs.quality, 0),
        enabled: (gAttrs.enabled ?? "true").trim().toLowerCase() !== "false",
        isSupport: isLikelySupportGem(gAttrs, gi),
      });
    }
    groups.push({ index: groups.length + 1, label, enabled, mainActiveSkill, gems });
  }
  return { mainSocketGroup, groups };
}

function normSkillKey(name: string): string {
  return name.trim().toLowerCase();
}

function isDefaultAttackGem(gem: ParsedGemEntry): boolean {
  return (
    DEFAULT_ATTACK_NAMES.has(normSkillKey(gem.name)) ||
    DEFAULT_ATTACK_NAMES.has(normSkillKey(gem.skillId))
  );
}

function classifyUtilityCategory(name: string, label: string): UtilityGroupCategory {
  const combined = `${name} ${label}`;
  if (CURSE_MARK_RE.test(combined)) return "curse_mark";
  if (EXPOSURE_DEBUFF_RE.test(combined)) return "exposure_debuff";
  if (TRIGGER_META_RE.test(combined)) return "trigger_meta";
  if (AURA_BUFF_RE.test(combined)) return "aura_buff";
  return "utility";
}

function extractPlayerStatFromXml(xml: string, statName: string): number | null {
  const buildBlock = findFirstXmlTag(xml, "Build");
  if (buildBlock === null) return null;
  for (const ps of findXmlTagBlocks(buildBlock.inner, "PlayerStat")) {
    const attrs = parseXmlAttributes(ps.header);
    if (attrs.stat === statName && attrs.value !== undefined) {
      const parsed = Number(attrs.value.trim());
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function readSpiritFromSide(
  xml: string,
  stats: Readonly<Record<string, unknown>> | undefined,
): { readonly total: number; readonly used: number; readonly unreserved: number } {
  const total =
    stats !== undefined && typeof stats.Spirit === "number" && Number.isFinite(stats.Spirit)
      ? stats.Spirit
      : (extractPlayerStatFromXml(xml, "Spirit") ?? 0);
  const unreserved =
    stats !== undefined &&
    typeof stats.SpiritUnreserved === "number" &&
    Number.isFinite(stats.SpiritUnreserved)
      ? stats.SpiritUnreserved
      : (extractPlayerStatFromXml(xml, "SpiritUnreserved") ?? total);
  return {
    total: roundTo(total, 2),
    used: Math.max(0, roundTo(total - unreserved, 2)),
    unreserved: roundTo(unreserved, 2),
  };
}

function countTreeProgression(
  nodes: ReadonlySet<number>,
  catalog: ReadonlyMap<number, TreeNodeMeta> | null | undefined,
): { readonly passive: number; readonly ascendancy: number; readonly ascendancyKnown: boolean } {
  if (catalog === undefined || catalog === null || catalog.size === 0) {
    return { passive: nodes.size, ascendancy: 0, ascendancyKnown: false };
  }
  let passive = 0;
  let ascendancy = 0;
  for (const nid of nodes) {
    const meta = catalog.get(nid);
    if (meta?.isClassStart === true || meta?.isAscendancyStart === true) continue;
    if (meta?.isAscendancy === true) ascendancy += 1;
    else passive += 1;
  }
  return { passive, ascendancy, ascendancyKnown: true };
}

function stripRemovedSkillBlocksFromXml(xml: string): string {
  const skillsBlock = findFirstXmlTag(xml, "Skills");
  if (skillsBlock === null || skillsBlock.selfClosing) return xml;
  const skillBlocks = findXmlTagBlocks(skillsBlock.inner, "Skill");
  let skillsInner = skillsBlock.inner;
  for (let i = skillBlocks.length - 1; i >= 0; i -= 1) {
    const sb = skillBlocks[i];
    if (sb === undefined) continue;
    if ((parseXmlAttributes(sb.header).removed ?? "").trim().toLowerCase() === "true") {
      skillsInner = `${skillsInner.slice(0, sb.start)}${skillsInner.slice(sb.end)}`;
    }
  }
  if (skillsInner === skillsBlock.inner) return xml;
  return `${xml.slice(0, skillsBlock.start)}${skillsBlock.openTag}${skillsInner}</Skills>${xml.slice(skillsBlock.end)}`;
}

function inspectStaleSide(xml: string): SideStaleBuildInfo {
  const activeXml = stripRemovedSkillBlocksFromXml(xml);
  const spec = parseActiveTreeSpecFromXml(activeXml);
  const treeVersion = spec.treeVersion;
  const isLegacyZeroXTree = isExplicitLegacyZeroXTree(treeVersion);
  const removedGems = new Set<string>();
  const skills = parseSkillGroupsFromXml(activeXml);
  for (const grp of skills.groups) {
    for (const gem of grp.gems) {
      if (getPatch10RemovedGemNote(gem.name) !== undefined) {
        removedGems.add(gem.name);
      }
    }
  }
  const warnings = detectStalePre10BuildWarnings(activeXml);
  const sortedRemoved = [...removedGems].sort();
  return {
    isStale: isLegacyZeroXTree || sortedRemoved.length > 0 || warnings.length > 0,
    treeVersion,
    isLegacyZeroXTree,
    removedGems: sortedRemoved,
    warnings,
  };
}

function pickGroupActiveAndSupports(group: ParsedSkillGroup | undefined): {
  readonly active: ParsedGemEntry | undefined;
  readonly supports: readonly ParsedGemEntry[];
} {
  if (group === undefined) return { active: undefined, supports: [] };
  const enabledGems = group.gems.filter((g) => g.enabled);
  const actives = enabledGems.filter((g) => !g.isSupport);
  const activeIdx = Math.max(
    0,
    Math.min(group.mainActiveSkill - 1, Math.max(0, actives.length - 1)),
  );
  const active = actives[activeIdx] ?? enabledGems[0];
  const supports = enabledGems.filter((g) => g !== active && g.isSupport);
  return { active, supports };
}

export function computeComparePrereqDiff(
  mainXml: string,
  refXml: string,
  options: ComputeComparePrereqDiffOptions = {},
): ComparePrereqDiffReport {
  const mainSkills = parseSkillGroupsFromXml(mainXml);
  const refSkills = parseSkillGroupsFromXml(refXml);
  const mainPick = pickGroupActiveAndSupports(
    mainSkills.groups[mainSkills.mainSocketGroup - 1] ?? mainSkills.groups[0],
  );
  const refPick = pickGroupActiveAndSupports(
    refSkills.groups[refSkills.mainSocketGroup - 1] ?? refSkills.groups[0],
  );

  const mainSupportMap = new Map<string, ParsedGemEntry>();
  for (const s of mainPick.supports) {
    const key = normSkillKey(s.name);
    if (!mainSupportMap.has(key)) mainSupportMap.set(key, s);
  }
  const refSupportMap = new Map<string, ParsedGemEntry>();
  for (const s of refPick.supports) {
    const key = normSkillKey(s.name);
    if (!refSupportMap.has(key)) refSupportMap.set(key, s);
  }

  const commonSupports: SupportGemLevelDiff[] = [];
  const missingSupports: SupportGemSpecEntry[] = [];
  const extraSupports: SupportGemSpecEntry[] = [];

  for (const [key, rSup] of refSupportMap) {
    const mSup = mainSupportMap.get(key);
    if (mSup !== undefined) {
      commonSupports.push({
        name: rSup.name,
        mainLevel: mSup.level,
        refLevel: rSup.level,
        levelDelta: rSup.level - mSup.level,
        mainQuality: mSup.quality,
        refQuality: rSup.quality,
        qualityDelta: rSup.quality - mSup.quality,
      });
    } else {
      missingSupports.push({ name: rSup.name, level: rSup.level, quality: rSup.quality });
    }
  }
  for (const [key, mSup] of mainSupportMap) {
    if (!refSupportMap.has(key)) {
      extraSupports.push({ name: mSup.name, level: mSup.level, quality: mSup.quality });
    }
  }
  commonSupports.sort(
    (a, b) =>
      Math.abs(b.levelDelta) +
        Math.abs(b.qualityDelta) -
        (Math.abs(a.levelDelta) + Math.abs(a.qualityDelta)) || a.name.localeCompare(b.name),
  );

  const mainActiveName = mainPick.active?.name ?? "None";
  const refActiveName = refPick.active?.name ?? "None";
  const mainGemLevel = mainPick.active?.level ?? 0;
  const refGemLevel = refPick.active?.level ?? 0;
  const mainGemQuality = mainPick.active?.quality ?? 0;
  const refGemQuality = refPick.active?.quality ?? 0;

  const mainSpec = parseActiveTreeSpecFromXml(mainXml);
  const refSpec = parseActiveTreeSpecFromXml(refXml);
  const mainLv =
    options.mainLevel ?? mainSpec.level ?? readNumberOr(options.mainStats ?? {}, "Level", 1);
  const refLv =
    options.refLevel ?? refSpec.level ?? readNumberOr(options.refStats ?? {}, "Level", 1);
  const mainProg = countTreeProgression(mainSpec.nodes, options.catalog);
  const refProg = countTreeProgression(refSpec.nodes, options.catalog);

  const mainSpirit = readSpiritFromSide(mainXml, options.mainStats);
  const refSpirit = readSpiritFromSide(refXml, options.refStats);
  const postEquipMargins = computePostEquipPrereqMargins({
    mainXml,
    refXml,
    mainStats: options.mainStats,
    refStats: options.refStats,
    slotAttribution: options.slotAttribution,
    extractPlayerStat: extractPlayerStatFromXml,
  });
  const mainPostEquipTotal = roundTo(mainSpirit.total + postEquipMargins.gearSpiritDelta, 2);
  const netMarginAfterEquip = roundTo(mainPostEquipTotal - refSpirit.used, 2);
  const shortfallForRefSetup = Math.max(0, roundTo(refSpirit.used - mainPostEquipTotal, 2));

  const mainActiveBySkill = new Map<string, boolean>();
  for (const grp of mainSkills.groups) {
    for (const gem of grp.gems) {
      if (gem.isSupport || isDefaultAttackGem(gem)) continue;
      const key = normSkillKey(gem.name);
      const isEnabled = grp.enabled && gem.enabled;
      const prev = mainActiveBySkill.get(key);
      if (prev === undefined || isEnabled) mainActiveBySkill.set(key, isEnabled);
    }
  }

  const missingUtilityGroups: MissingUtilitySkillGroup[] = [];
  const seenUtility = new Set<string>();
  for (const grp of refSkills.groups) {
    if (!grp.enabled || grp.index === refSkills.mainSocketGroup) continue;
    const enabledActives = grp.gems.filter(
      (g) => g.enabled && !g.isSupport && !isDefaultAttackGem(g),
    );
    const supCount = grp.gems.filter((g) => g.enabled && g.isSupport).length;
    for (const active of enabledActives) {
      const key = normSkillKey(active.name);
      if (seenUtility.has(key)) continue;
      const mainState = mainActiveBySkill.get(key);
      if (mainState === true) continue;
      seenUtility.add(key);
      missingUtilityGroups.push({
        name: active.name,
        label: grp.label.length > 0 ? grp.label : active.name,
        category: classifyUtilityCategory(active.name, grp.label),
        status: mainState === false ? "disabled_in_main" : "missing",
        refLevel: active.level,
        refQuality: active.quality,
        refSupportCount: supCount,
      });
    }
  }

  const mainStale = inspectStaleSide(mainXml);
  const refStale = inspectStaleSide(refXml);
  const staleWarnings: string[] = [];
  if (mainStale.isStale) {
    for (const w of mainStale.warnings) {
      staleWarnings.push(w.replace("[stale-pre-1.0-build]", "[stale-pre-1.0-build] (Main)"));
    }
  }
  if (refStale.isStale) {
    for (const w of refStale.warnings) {
      staleWarnings.push(
        `${w.replace("[stale-pre-1.0-build]", "[stale-pre-1.0-build] (Ref)")} Do not copy directly onto a PoE2 1.0 build.`,
      );
    }
  }

  return {
    mainSkill: {
      mainActiveName,
      refActiveName,
      sameActiveSkill: normSkillKey(mainActiveName) === normSkillKey(refActiveName),
      mainLevel: mainGemLevel,
      refLevel: refGemLevel,
      levelDelta: refGemLevel - mainGemLevel,
      mainQuality: mainGemQuality,
      refQuality: refGemQuality,
      qualityDelta: refGemQuality - mainGemQuality,
      mainSupportCount: mainPick.supports.length,
      refSupportCount: refPick.supports.length,
      supportCountDelta: refPick.supports.length - mainPick.supports.length,
      commonSupports,
      missingSupports,
      extraSupports,
    },
    progression: {
      level: { main: mainLv, ref: refLv, delta: refLv - mainLv },
      passivePoints: {
        main: mainProg.passive,
        ref: refProg.passive,
        delta: refProg.passive - mainProg.passive,
      },
      ascendancyPoints: {
        main: mainProg.ascendancy,
        ref: refProg.ascendancy,
        delta: refProg.ascendancy - mainProg.ascendancy,
        known: mainProg.ascendancyKnown && refProg.ascendancyKnown,
      },
    },
    spirit: {
      mainTotal: mainSpirit.total,
      mainUsed: mainSpirit.used,
      mainUnreserved: mainSpirit.unreserved,
      refTotal: refSpirit.total,
      refUsed: refSpirit.used,
      refUnreserved: refSpirit.unreserved,
      totalDelta: roundTo(refSpirit.total - mainSpirit.total, 2),
      usedDelta: roundTo(refSpirit.used - mainSpirit.used, 2),
      gearSpiritDelta: postEquipMargins.gearSpiritDelta,
      mainPostEquipTotal,
      netMarginAfterEquip,
      refReservedExceedsMainTotal: refSpirit.used > mainPostEquipTotal,
      shortfallForRefSetup,
    },
    ...(postEquipMargins.attributes !== undefined
      ? { attributes: postEquipMargins.attributes }
      : {}),
    missingUtilityGroups,
    staleBuild: {
      anyStale: mainStale.isStale || refStale.isStale,
      main: mainStale,
      ref: refStale,
      warnings: staleWarnings,
    },
  };
}
