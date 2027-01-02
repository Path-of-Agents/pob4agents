// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalString,
  stripRichLinks,
} from "@pob4agents/core";
import {
  type D2CoreEngineTables,
  type D2CoreGemMeta,
  extractMetadataTail,
  normalizeGemMetadataKey,
} from "./engine_tables.js";
import { type D2CoreAffinityLookups, describeD2CoreStats } from "./stat_describer.js";

const CONTROLLED_METAMORPHOSIS_RINGS: Readonly<Record<number, string>> = {
  1: "Very Small Ring",
  2: "Small Ring",
  3: "Medium-Small Ring",
  4: "Medium Ring",
  5: "Medium-Large Ring",
  6: "Large Ring",
  7: "Very Large Ring",
  8: "Massive Ring",
};

const BASE_JEWEL_RADIUS_LABELS: Readonly<Record<string, string>> = {
  "1000": "Small",
  "1150": "Medium",
  "1300": "Large",
  "1500": "Very Large",
};

const JEWEL_RADIUS_NODE_TYPE_PREFIX: Readonly<Record<1 | 2, string>> = {
  1: "Small Passive Skills in Radius also grant ",
  2: "Notable Passive Skills in Radius also grant ",
};

interface VerifiedGrantedSkillModSpec {
  readonly skillName: string;
  readonly gemKey?: string | undefined;
  readonly hasLevel: boolean;
}

/**
 * Source-verified PoB2 granted-skill mod IDs absent from `Data/Mod*.lua`
 * (verified against `Data/Bases/{towershield,crestshield,targe}.lua`, `Data/Uniques/*.lua`,
 * `Data/CharacterSkillDisplayMods.lua`, and `Data/TradeSiteStats.lua`).
 */
const VERIFIED_GRANTED_SKILL_MODS: Readonly<Record<string, VerifiedGrantedSkillModSpec>> = {
  ShieldImplicitDisplayRaiseShield1: {
    skillName: "Raise Shield",
    gemKey: "Metadata/Items/Gems/SkillGemShieldBlock",
    hasLevel: false,
  },
  UniqueGrantsCastOnBlock1: {
    skillName: "Cast on Block",
    gemKey: "Metadata/Items/Gems/SkillGemCastOnBlock",
    hasLevel: true,
  },
  UniqueHolyflameLink1: {
    skillName: "Holyflame Link",
    gemKey: "Metadata/Items/Gems/SkillGemHolyflameLink",
    hasLevel: true,
  },
  UniqueAbyssalLivingBomb1: {
    skillName: "Untether",
    hasLevel: true,
  },
};

export interface ParsedRawMod {
  readonly id: string;
  readonly group: string;
  readonly values: Map<string, number>;
}

export function parseItemMods(rawItem: Readonly<Record<string, unknown>>): ParsedRawMod[] {
  if (!isUnknownArray(rawItem.mods)) return [];
  const out: ParsedRawMod[] = [];
  for (const entry of rawItem.mods) {
    if (!isRecord(entry)) continue;
    const id = (readOptionalString(entry, "id") ?? "").trim();
    const group = (readOptionalString(entry, "group") ?? "explicit").trim().toLowerCase();
    const values = new Map<string, number>();
    if (isRecord(entry.values)) {
      for (const [statId, v] of Object.entries(entry.values)) {
        if (typeof v === "number" && Number.isFinite(v)) {
          values.set(statId, v);
        }
      }
    }
    if (id.length > 0 || values.size > 0) {
      out.push({ id, group, values });
    }
  }
  return out;
}

export function resolveItemGemMeta(
  rawKey: string,
  tables: D2CoreEngineTables,
): D2CoreGemMeta | null {
  const norm = normalizeGemMetadataKey(rawKey);
  const direct = tables.gemByGameId.get(norm);
  if (direct !== undefined) return direct;
  const tail = extractMetadataTail(rawKey);
  return (
    tables.gemByTailLower.get(tail) ??
    tables.gemByVariantLower.get(tail) ??
    tables.gemByNameLower.get(rawKey.trim().toLowerCase()) ??
    null
  );
}

export function extractSourceImportSkillLevels(
  rawItem: Readonly<Record<string, unknown>>,
): Map<string, number> {
  const levels = new Map<string, number>();
  if (!isRecord(rawItem.sourceImport) || !isRecord(rawItem.sourceImport.grantedSkillLevels)) {
    return levels;
  }
  for (const [k, v] of Object.entries(rawItem.sourceImport.grantedSkillLevels)) {
    if (typeof v === "number" && Number.isFinite(v) && Math.trunc(v) >= 1) {
      const norm = normalizeGemMetadataKey(k);
      if (norm.length > 0) levels.set(norm, Math.trunc(v));
      const tail = extractMetadataTail(k);
      if (tail.length > 0 && !levels.has(tail)) levels.set(tail, Math.trunc(v));
    }
  }
  return levels;
}

export function lookupSkillLevelFromMaps(
  keys: readonly string[],
  primary?: ReadonlyMap<string, number>,
  secondary?: ReadonlyMap<string, number>,
): number | null {
  for (const map of [primary, secondary]) {
    if (map === undefined || map.size === 0) continue;
    for (const k of keys) {
      if (k.length === 0) continue;
      const lvl = map.get(k);
      if (lvl !== undefined && Number.isFinite(lvl) && Math.trunc(lvl) >= 1) {
        return Math.trunc(lvl);
      }
    }
  }
  return null;
}

function substituteModRanges(template: string, values: ReadonlyMap<string, number>): string {
  const nums = [...values.values()];
  if (nums.length === 0) return template;
  let idx = 0;
  return template.replace(/\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g, (full) => {
    const val = nums[idx];
    idx += 1;
    return val !== undefined ? String(val) : full;
  });
}

function renderSpecialJewelMod(
  mod: ParsedRawMod,
  tables: D2CoreEngineTables,
): { readonly lines: readonly string[]; readonly isEnchant?: boolean } | null {
  const prismSkillId = mod.values.get("unique_jewel_specific_skill_level_+_skill");
  const prismLevel = mod.values.get("unique_jewel_specific_skill_level_+_level");
  if (prismSkillId !== undefined && prismLevel !== undefined) {
    const skillName = tables.specificSkillById.get(Math.trunc(prismSkillId));
    if (skillName !== undefined) {
      const sign = prismLevel >= 0 ? "+" : "";
      return { lines: [`${sign}${prismLevel} to Level of all ${skillName} Skills`] };
    }
  }

  const megaLines: string[] = [];
  for (const key of [
    "unique_jewel_grants_notable_hash_1",
    "unique_jewel_grants_notable_hash_2",
    "unique_jewel_grants_notable_hash_3",
  ]) {
    const hash = mod.values.get(key);
    if (hash !== undefined) {
      const notable = tables.nodeNameByHash.get(Math.trunc(hash));
      if (notable !== undefined) {
        megaLines.push(`Allocates ${notable}`);
      }
    }
  }
  if (megaLines.length > 0) {
    return { lines: megaLines, isEnchant: true };
  }

  const keystoneHash = mod.values.get(
    "local_unique_jewel_disconnected_passives_can_be_allocated_around_keystone_hash",
  );
  if (keystoneHash !== undefined) {
    const keystone = tables.nodeNameByHash.get(Math.trunc(keystoneHash));
    if (keystone !== undefined) {
      return {
        lines: [
          `Passives in Radius of ${keystone} can be Allocated without being connected to your tree`,
        ],
      };
    }
  }

  const ringVal = mod.values.get("local_jewel_variable_ring_radius_value");
  if (ringVal !== undefined) {
    const ringLabel = ownValue(CONTROLLED_METAMORPHOSIS_RINGS, String(Math.trunc(ringVal)));
    if (ringLabel !== undefined) {
      return { lines: [`Only affects Passives in ${ringLabel}`] };
    }
  }

  return null;
}

function applyJewelRadiusNodeTypePrefix(
  lines: readonly string[],
  modId: string,
  tables: D2CoreEngineTables,
): readonly string[] {
  const nodeType = tables.jewelRadiusNodeTypeByModId?.get(modId);
  if (nodeType === undefined) return lines;
  const prefix = JEWEL_RADIUS_NODE_TYPE_PREFIX[nodeType];
  return lines.map((line) => (line.startsWith(prefix) ? line : `${prefix}${line}`));
}

const GRANTED_SKILL_LINE_RE = /^Grants Skill:\s*(?:Level\s+\d+\s+)?(.+)$/i;

function dedupGrantedSkillLines(
  lines: readonly string[],
  emittedGrantedSkills: Set<string>,
): readonly string[] {
  const out: string[] = [];
  for (const line of lines) {
    const match = GRANTED_SKILL_LINE_RE.exec(line.trim());
    if (match?.[1] !== undefined) {
      const normSkill = match[1].trim().toLowerCase();
      if (emittedGrantedSkills.has(normSkill)) continue;
      emittedGrantedSkills.add(normSkill);
    }
    out.push(line);
  }
  return out;
}

const AFFINITY_STAT_SPECS: readonly (readonly [string, keyof D2CoreAffinityLookups, string])[] = [
  ["unique_jewel_conquerors_demand_lesser_affinity_selection", "lesserById", "lesser_affinity"],
  ["unique_jewel_conquerors_demand_medium_affinity_selection", "moderateById", "medium_affinity"],
  ["unique_jewel_conquerors_demand_greater_affinity_selection", "greaterById", "greater_affinity"],
];

function renderAffinitySelectionFallback(
  mod: ParsedRawMod,
  tables: D2CoreEngineTables,
  warnings: Set<string>,
): { readonly matched: boolean; readonly lines: readonly string[] } {
  const lines: string[] = [];
  let matched = false;
  for (const [statKey, mapKey, label] of AFFINITY_STAT_SPECS) {
    const rawVal = mod.values.get(statKey);
    if (rawVal === undefined) continue;
    matched = true;
    const id = Math.trunc(rawVal);
    const name = tables.affinityLookups?.[mapKey].get(id);
    if (name !== undefined) {
      lines.push(`Grants ${name}`);
    } else {
      warnings.add(
        `Unmapped d2core ${label} selection ID '${id}' skipped (${mod.id || "unknown mod"}).`,
      );
    }
  }
  return { matched, lines };
}

export function renderSingleD2CoreMod(
  mod: ParsedRawMod,
  tables: D2CoreEngineTables,
  warnings: Set<string>,
  sourceImportSkillLevels: ReadonlyMap<string, number>,
  fromItemSkillLevels: ReadonlyMap<string, number> | undefined,
  emittedGrantedSkills: Set<string>,
): {
  readonly lines: readonly string[];
  readonly forceImplicit?: boolean;
  readonly forceEnchant?: boolean;
} {
  const special = renderSpecialJewelMod(mod, tables);
  if (special !== null) {
    return {
      lines: special.lines,
      ...(special.isEnchant ? { forceImplicit: true, forceEnchant: true } : {}),
    };
  }

  let unresolvedFormatterWarned = false;
  const fromStatDesc = describeD2CoreStats(mod.values, tables.statDescIndex, {
    nodeNameByHash: tables.nodeNameByHash,
    specificSkillById: tables.specificSkillById,
    affinityLookups: tables.affinityLookups,
    onUnresolvedFormatter: (formatterKey, value) => {
      unresolvedFormatterWarned = true;
      warnings.add(
        `Unmapped d2core ${formatterKey} selection ID '${value}' skipped (${mod.id || "unknown mod"}).`,
      );
    },
  });
  if (fromStatDesc.length > 0) {
    return {
      lines: dedupGrantedSkillLines(
        applyJewelRadiusNodeTypePrefix(fromStatDesc, mod.id, tables),
        emittedGrantedSkills,
      ),
    };
  }
  if (unresolvedFormatterWarned) {
    return { lines: [] };
  }

  const fromModTable = tables.modTextById.get(mod.id);
  if (fromModTable !== undefined && fromModTable.length > 0) {
    const rendered = fromModTable.map((t) =>
      stripRichLinks(substituteModRanges(t, mod.values), { strictPipe: true }),
    );
    return {
      lines: dedupGrantedSkillLines(
        applyJewelRadiusNodeTypePrefix(rendered, mod.id, tables),
        emittedGrantedSkills,
      ),
    };
  }

  const affinityFallback = renderAffinitySelectionFallback(mod, tables, warnings);
  if (affinityFallback.matched) {
    return { lines: affinityFallback.lines };
  }

  const verifiedGrant = ownValue(VERIFIED_GRANTED_SKILL_MODS, mod.id);
  if (verifiedGrant !== undefined) {
    const normSkill = verifiedGrant.skillName.toLowerCase();
    if (emittedGrantedSkills.has(normSkill)) {
      return { lines: [] };
    }
    emittedGrantedSkills.add(normSkill);
    let level: number | null = null;
    if (verifiedGrant.hasLevel) {
      const keys = [normSkill];
      if (verifiedGrant.gemKey !== undefined) {
        keys.unshift(
          normalizeGemMetadataKey(verifiedGrant.gemKey),
          extractMetadataTail(verifiedGrant.gemKey),
        );
        const gemMeta = resolveItemGemMeta(verifiedGrant.gemKey, tables);
        if (gemMeta !== null) {
          keys.push(gemMeta.skillId.trim().toLowerCase(), gemMeta.name.trim().toLowerCase());
        }
      }
      level = lookupSkillLevelFromMaps(keys, sourceImportSkillLevels, fromItemSkillLevels);
      if (level === null) {
        warnings.add(
          `d2core granted skill "${verifiedGrant.skillName}" level unknown; exported without level (PoB2 defaults to Level 1).`,
        );
      }
    }
    return {
      lines: [
        level !== null
          ? `Grants Skill: Level ${level} ${verifiedGrant.skillName}`
          : `Grants Skill: ${verifiedGrant.skillName}`,
      ],
      forceImplicit: true,
    };
  }

  // Hidden base-weapon/item stats and base jewel radius header stat are handled natively by PoB2
  // bases or emitted as `Radius:` headers, so they have no separate mod line.
  if (
    mod.values.size > 0 &&
    [...mod.values.keys()].every(
      (k) => k.includes("_hidden_") || k === "local_jewel_effect_base_radius",
    )
  ) {
    return { lines: [] };
  }

  if (mod.id.length > 0) {
    warnings.add(`Unresolved d2core mod skipped: ${mod.id}`);
  }
  return { lines: [] };
}

export function applyModTag(line: string, group: string, forceEnchant: boolean): string {
  if (line.startsWith("{")) return line;
  if (forceEnchant || group === "enchant") return `{enchant}${line}`;
  if (group === "crafted") return `{crafted}${line}`;
  if (group === "fractured") return `{fractured}${line}`;
  if (group === "desecrated" || group === "veiled") return `{desecrated}${line}`;
  return line;
}

export function detectJewelRadius(
  uniqueName: string,
  baseName: string,
  mods: readonly ParsedRawMod[],
): { readonly radius?: string; readonly isHistoric?: boolean } {
  const normUnique = uniqueName.trim().toLowerCase();
  const hasFromNothingStat = mods.some((m) =>
    m.values.has("local_unique_jewel_disconnected_passives_can_be_allocated_around_keystone_hash"),
  );
  if (normUnique === "from nothing" || hasFromNothingStat) {
    return { radius: "Small" };
  }
  const hasRingStat = mods.some((m) => m.values.has("local_jewel_variable_ring_radius_value"));
  if (normUnique === "controlled metamorphosis" || hasRingStat) {
    return { radius: "Variable" };
  }
  const hasTimelessStat = mods.some((m) =>
    m.values.has("local_unique_jewel_alternate_tree_version"),
  );
  if (
    baseName === "Timeless Jewel" ||
    normUnique === "heroic tragedy" ||
    normUnique === "undying hate" ||
    hasTimelessStat
  ) {
    return { radius: "Very Large", isHistoric: true };
  }
  if (normUnique === "against the darkness") {
    return { radius: "Small" };
  }
  for (const m of mods) {
    const baseRad = m.values.get("local_jewel_effect_base_radius");
    if (baseRad !== undefined) {
      const label = ownValue(BASE_JEWEL_RADIUS_LABELS, String(Math.trunc(baseRad)));
      if (label !== undefined) {
        return { radius: label };
      }
    }
  }
  if (baseName.startsWith("Time-Lost ")) {
    return { radius: "Small" };
  }
  return {};
}
