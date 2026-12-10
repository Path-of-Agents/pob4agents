// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { type GemQualityRuleRecord, getGameDataStore } from "@pob4agents/importers";
import { BridgeListSkillsGemMetaSchema } from "@pob4agents/schema";
import { readFiniteNumber, readInteger, readRecordArray } from "../worker_adapter.js";

// ============================================================================
// #19 Dynamic ~159 Integer Quality (20% / 23% / 30% Q) Breakpoint Jump Detector
// ============================================================================

export interface QualityBreakpointRule {
  readonly gemPattern: string;
  readonly exactGemName?: string | undefined;
  readonly grantedEffectId?: string | undefined;
  readonly grantedEffectIds?: readonly string[] | undefined;
  readonly statId?: string | undefined;
  readonly statLabel: string;
  readonly valuePerQuality: number;
  readonly isAltQuality?: boolean | undefined;
  readonly source?: "worker" | "engine_lua" | "extra" | "builtin" | undefined;
}

const GEMLING_ALT_LABEL_SUFFIX = " [Gemling: Advanced Thaumaturgy]";

function formatBreakpointLabel(statLabel: string, isAltQuality: boolean): string {
  if (!isAltQuality) {
    return statLabel;
  }
  return statLabel.includes("Advanced Thaumaturgy")
    ? statLabel
    : `${statLabel}${GEMLING_ALT_LABEL_SUFFIX}`;
}

/**
 * Offline-only fallback table containing ONLY verified PoE2 0.5.5 regular inherent `qualityStats`
 * fractional rules (zero Gemling Legionnaire `altQualityStats` such as Spark +0.2 proj or
 * Galvanic Shards / Explosive Shot +0.1 crossbow bolts). Never used when `engine_lua` rules load.
 */
export const BUILTIN_INTEGER_QUALITY_RULES: readonly QualityBreakpointRule[] = [
  {
    gemPattern: "arc",
    exactGemName: "Arc",
    statId: "number_of_chains",
    statLabel: "+1 Chain",
    valuePerQuality: 0.1,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "galvanic shards",
    exactGemName: "Galvanic Shards",
    statId: "base_number_of_projectiles",
    statLabel: "+1 Projectile",
    valuePerQuality: 0.1,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "raging spirits",
    exactGemName: "Raging Spirits",
    statId: "base_number_of_raging_spirits_allowed",
    statLabel: "+1 Maximum Raging Spirit",
    valuePerQuality: 0.1,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "herald of thunder",
    exactGemName: "Herald of Thunder",
    statId: "herald_of_thunder_storm_max_hits",
    statLabel: "+1 Max Storm Hit",
    valuePerQuality: 0.1,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "arctic armour",
    exactGemName: "Arctic Armour",
    statId: "maximum_number_of_arctic_armour_stationary_stacks",
    statLabel: "+1 Maximum Stationary Stack",
    valuePerQuality: 0.05,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "tempest flurry",
    exactGemName: "Tempest Flurry",
    statId: "melee_range_+",
    statLabel: "+1 Melee Range (per 5% Q)",
    valuePerQuality: 0.2,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "ball lightning",
    exactGemName: "Ball Lightning",
    statId: "active_skill_base_area_of_effect_radius",
    statLabel: "+1 Base Area of Effect Radius (per 5% Q)",
    valuePerQuality: 0.2,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "herald of ice",
    exactGemName: "Herald of Ice",
    statId: "active_skill_base_area_of_effect_radius",
    statLabel: "+1 Base Area of Effect Radius (per 5% Q)",
    valuePerQuality: 0.2,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "comet",
    exactGemName: "Comet",
    statId: "base_spell_%_chance_to_echo",
    statLabel: "+1% Spell Echo Chance (per 2% Q)",
    valuePerQuality: 0.5,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "bonestorm",
    exactGemName: "Bonestorm",
    statId: "active_skill_cast_speed_+%_final",
    statLabel: "+1% More Cast Speed (per 2% Q)",
    valuePerQuality: 0.5,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "ember fusillade",
    exactGemName: "Ember Fusillade",
    statId: "ember_fusillade_damage_+%_final_per_ember_fired",
    statLabel: "+1% More Damage per Ember (per 10% Q)",
    valuePerQuality: 0.1,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "temporal chains",
    exactGemName: "Temporal Chains",
    statId: "curse_effect_+%",
    statLabel: "+1% Curse Effect (per 2% Q)",
    valuePerQuality: 0.5,
    isAltQuality: false,
    source: "builtin",
  },
  {
    gemPattern: "barrage",
    exactGemName: "Barrage",
    statId: "empower_barrage_damage_-%_final_with_repeated_projectiles",
    statLabel: "-1% Less Damage with Repeated Projectiles (per 4% Q)",
    valuePerQuality: -0.25,
    isAltQuality: false,
    source: "builtin",
  },
];

export const QUALITY_TARGET_TIERS: readonly number[] = [20, 23, 30] as const;

const KNOWN_EXPOSURE_QUALITY_STAT_IDS = new Set<string>([
  "skill_base_oil_exposure_-_to_total_elemental_resistance",
  "active_skill_all_elemental_exposure_compounding_magnitude_cap",
  "active_skill_all_elemental_exposure_magnitude",
  "all_exposure_on_hit_magnitude",
  "exposure_effect_+%",
  "inflict_exposure_on_hit_%_chance",
  "base_inflict_fire_exposure_on_hit_%_chance",
  "base_inflict_cold_exposure_on_hit_%_chance",
  "base_inflict_lightning_exposure_on_hit_%_chance",
]);

const EXPOSURE_NON_MAGNITUDE_RE = /(?:duration|avoid|immune|on_self|taken)/i;

/**
 * Returns true when a gem quality stat scales or inflicts enemy Elemental Exposure
 * (lowering pre-inversion enemy elemental resistance, which becomes a DPS loss under
 * `HitsInvertEleResChance > 0` such as Rakiata's Flow).
 */
export function isExposureQualityStat(statId: string | undefined, statLabel?: string): boolean {
  const id = statId?.trim().toLowerCase() ?? "";
  if (id.length > 0) {
    if (KNOWN_EXPOSURE_QUALITY_STAT_IDS.has(id)) {
      return true;
    }
    return id.includes("exposure") && !EXPOSURE_NON_MAGNITUDE_RE.test(id);
  }
  const label = statLabel?.trim() ?? "";
  return /\bexposure\b/i.test(label) && !EXPOSURE_NON_MAGNITUDE_RE.test(label);
}

export interface QualityNegativeSynergyEntry {
  readonly gemName: string;
  readonly groupIndex: number;
  readonly currentQuality: number;
  readonly effectiveQuality?: number | undefined;
  readonly statLabel: string;
  readonly statId?: string | undefined;
  readonly valuePerQuality: number;
  readonly isAltQuality: boolean;
  readonly qualitySource: "skill_inherent_quality" | "ascendancy_gemling_alt_quality";
  readonly currentFloorValue: number;
  readonly reason: "resistance_inversion_exposure_anti_synergy";
  readonly recommendedDirection: "lower_quality_or_0q";
}

export interface QualityBreakpointJump {
  readonly gemName: string;
  readonly groupIndex: number;
  readonly currentQuality: number;
  readonly effectiveQuality?: number | undefined;
  readonly statLabel: string;
  readonly statId?: string | undefined;
  readonly valuePerQuality: number;
  readonly isAltQuality?: boolean | undefined;
  readonly qualitySource?: "skill_inherent_quality" | "ascendancy_gemling_alt_quality" | undefined;
  readonly currentFloorValue: number;
  readonly jumps: ReadonlyArray<{
    readonly targetQuality: number;
    readonly nextFloorValue: number;
    readonly gain: number;
    readonly qualityNeeded: number;
  }>;
  readonly nextExactBreakpointQuality: number | null;
}

export interface QualityBreakpointsAudit {
  readonly gemsInspected: number;
  readonly breakpoints: readonly QualityBreakpointJump[];
  readonly negativeSynergies?: readonly QualityNegativeSynergyEntry[] | undefined;
  readonly catalogRuleCount: number;
  readonly dynamicRuleCount: number;
  readonly catalogSource: "engine_lua" | "injected_dynamic" | "builtin_fallback";
}

export interface DetectQualityBreakpointsOptions {
  readonly qualityRules?: readonly QualityBreakpointRule[] | undefined;
  readonly extraRules?: readonly QualityBreakpointRule[] | undefined;
  readonly engineDir?: string | undefined;
  readonly targetTiers?: readonly number[] | undefined;
  readonly useAltGemQualityStats?: boolean | undefined;
  readonly hitsInvertEleResChance?: number | undefined;
}

function normalizeGemLookupKey(raw: string): string {
  const collapsed = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return collapsed.endsWith(" support") ? collapsed.slice(0, -" support".length) : collapsed;
}

function isFractionalBreakpointValue(val: number): boolean {
  const abs = Math.abs(val);
  return Number.isFinite(abs) && abs > 0 && abs < 1;
}

export function qualityRulesFromGemRecords(
  records: readonly GemQualityRuleRecord[],
): readonly QualityBreakpointRule[] {
  const out: QualityBreakpointRule[] = [];
  for (const rec of records) {
    if (rec.stat.startsWith("dummy_")) {
      continue;
    }
    if (!rec.isIntegerBreakpoint && !isFractionalBreakpointValue(rec.valuePerQuality)) {
      continue;
    }
    if (!isFractionalBreakpointValue(rec.valuePerQuality)) {
      continue;
    }
    out.push({
      gemPattern: rec.gemName.toLowerCase(),
      exactGemName: rec.gemName,
      grantedEffectId: rec.grantedEffectId,
      ...(rec.gemGrantedEffectIds !== undefined && rec.gemGrantedEffectIds.length > 0
        ? { grantedEffectIds: rec.gemGrantedEffectIds }
        : {}),
      statId: rec.stat,
      statLabel: formatBreakpointLabel(rec.statLabel || rec.stat, rec.isAltQuality),
      valuePerQuality: rec.valuePerQuality,
      isAltQuality: rec.isAltQuality,
      source: "engine_lua",
    });
  }
  return out;
}

interface DynamicRuleIndex {
  readonly byEffectId: ReadonlyMap<string, readonly QualityBreakpointRule[]>;
  readonly byExactName: ReadonlyMap<string, readonly QualityBreakpointRule[]>;
  readonly patternRules: readonly QualityBreakpointRule[];
}

function buildDynamicRuleIndex(rules: readonly QualityBreakpointRule[]): DynamicRuleIndex {
  const byEffectId = new Map<string, QualityBreakpointRule[]>();
  const byExactName = new Map<string, QualityBreakpointRule[]>();
  const patternRules: QualityBreakpointRule[] = [];

  for (const rule of rules) {
    if (!isFractionalBreakpointValue(rule.valuePerQuality)) {
      continue;
    }
    const effectKeys = new Set<string>();
    if (rule.grantedEffectId !== undefined && rule.grantedEffectId.trim().length > 0) {
      effectKeys.add(rule.grantedEffectId.trim().toLowerCase());
    }
    if (rule.grantedEffectIds !== undefined) {
      for (const eid of rule.grantedEffectIds) {
        const trimmed = eid.trim().toLowerCase();
        if (trimmed.length > 0) {
          effectKeys.add(trimmed);
        }
      }
    }
    for (const ek of effectKeys) {
      const arr = byEffectId.get(ek) ?? [];
      arr.push(rule);
      byEffectId.set(ek, arr);
    }
    if (rule.exactGemName !== undefined && rule.exactGemName.trim().length > 0) {
      const nk = normalizeGemLookupKey(rule.exactGemName);
      const arr = byExactName.get(nk) ?? [];
      arr.push(rule);
      byExactName.set(nk, arr);
    } else if (rule.gemPattern.trim().length > 0) {
      patternRules.push(rule);
    }
  }
  return { byEffectId, byExactName, patternRules };
}

function resolveDynamicRulesForGem(
  gemName: string,
  skillId: string,
  index: DynamicRuleIndex,
): readonly QualityBreakpointRule[] {
  const combined: QualityBreakpointRule[] = [];
  const seen = new Set<string>();
  const pushRule = (rule: QualityBreakpointRule): void => {
    const key = `${rule.statId ?? rule.statLabel.toLowerCase()}:${rule.valuePerQuality}:${rule.isAltQuality === true ? "alt" : "std"}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    combined.push(rule);
  };

  // Multi-effect gems index all sub-effect rules under every gemGrantedEffectId, so an
  // effectId hit is authoritative and does not bleed unrelated same-name rules from byExactName.
  const effKey = skillId.trim().toLowerCase();
  if (effKey.length > 0) {
    for (const r of index.byEffectId.get(effKey) ?? []) {
      pushRule(r);
    }
    if (combined.length > 0) {
      return combined;
    }
  }
  const normName = normalizeGemLookupKey(gemName);
  for (const r of index.byExactName.get(normName) ?? []) {
    pushRule(r);
  }
  if (combined.length > 0) {
    return combined;
  }

  const lowName = gemName.toLowerCase();
  for (const rule of index.patternRules) {
    if (lowName.includes(rule.gemPattern.toLowerCase())) {
      pushRule(rule);
    }
  }
  return combined;
}

interface MatchedQualitySpec {
  readonly statId?: string | undefined;
  readonly statLabel: string;
  readonly valuePerQuality: number;
  readonly isAltQuality: boolean;
}

function evaluateBreakpointSpec(
  gemName: string,
  groupIndex: number,
  currentQuality: number,
  effectiveQuality: number,
  spec: MatchedQualitySpec,
  tiers: readonly number[],
): QualityBreakpointJump | null {
  if (!isFractionalBreakpointValue(spec.valuePerQuality)) {
    return null;
  }
  const absPerQ = Math.abs(spec.valuePerQuality);
  const sign = spec.valuePerQuality < 0 ? -1 : 1;
  const externalBonus = effectiveQuality - currentQuality;
  const curMag = Math.floor(effectiveQuality * absPerQ + 1e-9);
  const curFloor = sign * curMag;
  const jumps: Array<{
    readonly targetQuality: number;
    readonly nextFloorValue: number;
    readonly gain: number;
    readonly qualityNeeded: number;
  }> = [];
  for (const targetQ of tiers) {
    if (targetQ <= currentQuality) {
      continue;
    }
    const targetEffQ = Math.max(0, targetQ + externalBonus);
    const nextMag = Math.floor(targetEffQ * absPerQ + 1e-9);
    if (nextMag > curMag) {
      jumps.push({
        targetQuality: targetQ,
        nextFloorValue: sign * nextMag,
        gain: nextMag - curMag,
        qualityNeeded: targetQ - currentQuality,
      });
    }
  }
  if (jumps.length === 0) {
    return null;
  }
  const nextEffQ = Math.ceil((curMag + 1 - 1e-9) / absPerQ);
  const nextGemQ = Math.max(currentQuality + 1, nextEffQ - externalBonus);
  return {
    gemName,
    groupIndex,
    currentQuality,
    ...(effectiveQuality !== currentQuality ? { effectiveQuality } : {}),
    statLabel: spec.statLabel,
    ...(spec.statId !== undefined ? { statId: spec.statId } : {}),
    valuePerQuality: spec.valuePerQuality,
    ...(spec.isAltQuality
      ? {
          isAltQuality: true,
          qualitySource: "ascendancy_gemling_alt_quality" as const,
        }
      : {
          isAltQuality: false,
          qualitySource: "skill_inherent_quality" as const,
        }),
    currentFloorValue: curFloor,
    jumps,
    nextExactBreakpointQuality: Number.isFinite(nextGemQ) && nextGemQ <= 30 ? nextGemQ : null,
  };
}

export function detectQualityBreakpoints(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  options: DetectQualityBreakpointsOptions = {},
): QualityBreakpointsAudit {
  const tiers = options.targetTiers ?? QUALITY_TARGET_TIERS;
  const includeAltQuality = options.useAltGemQualityStats === true;
  const hasResistanceInversion =
    typeof options.hitsInvertEleResChance === "number" &&
    Number.isFinite(options.hitsInvertEleResChance) &&
    options.hitsInvertEleResChance > 0;

  let dynamicRules: readonly QualityBreakpointRule[] = [];
  let catalogSource: QualityBreakpointsAudit["catalogSource"] = "builtin_fallback";

  if (options.qualityRules !== undefined && options.qualityRules.length > 0) {
    dynamicRules = options.qualityRules.filter((r) => includeAltQuality || r.isAltQuality !== true);
    catalogSource = "injected_dynamic";
  } else if (options.engineDir !== undefined && options.engineDir.trim().length > 0) {
    try {
      const store = getGameDataStore({ engineDir: options.engineDir });
      const luaRecords = store.getGemQualityRules({
        integerBreakpointsOnly: true,
        includeAltQuality,
      });
      const converted = qualityRulesFromGemRecords(luaRecords);
      if (converted.length > 0) {
        dynamicRules = converted;
        catalogSource = "engine_lua";
      }
    } catch {
      dynamicRules = [];
    }
  }

  const dynamicIndex = buildDynamicRuleIndex(dynamicRules);
  const filteredExtraRules = (options.extraRules ?? []).filter(
    (r) => includeAltQuality || r.isAltQuality !== true,
  );
  const extraRulesIndex = buildDynamicRuleIndex(filteredExtraRules);
  // NEVER fall back to BUILTIN_INTEGER_QUALITY_RULES when authoritative engine_lua (or injected)
  // dynamic rules are loaded — otherwise non-breakpoint skills (e.g. non-Gemling Spark) would get
  // false breakpoint jumps from static fallback patterns. Keep caller extraRules indexed separately
  // so builtin exact names never shadow caller overrides.
  const builtinFallbackIndex =
    catalogSource === "builtin_fallback"
      ? buildDynamicRuleIndex(BUILTIN_INTEGER_QUALITY_RULES)
      : null;
  const breakpoints: QualityBreakpointJump[] = [];
  const negativeSynergies: QualityNegativeSynergyEntry[] = [];
  let gemsInspected = 0;

  for (let gi = 0; gi < skillGroups.length; gi += 1) {
    const grp = skillGroups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");

    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      gemsInspected += 1;
      const gemName = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim();
      if (gemName.length === 0) {
        continue;
      }
      const skillId = (
        readStringOr(gem, "skillId") ||
        readStringOr(gem, "grantedEffectId") ||
        readStringOr(gem, "gemId")
      ).trim();
      const currentQuality = Math.max(0, readInteger(gem, "quality", 0));
      const gemBridgeMeta = BridgeListSkillsGemMetaSchema.safeParse(gem);
      const effectiveQuality =
        gemBridgeMeta.success && gemBridgeMeta.data.effectiveQuality !== undefined
          ? gemBridgeMeta.data.effectiveQuality
          : currentQuality;

      const workerStats = readRecordArray(gem, "qualityStats");
      const matchedSpecs: MatchedQualitySpec[] = [];

      for (const qs of workerStats) {
        const perQ = readFiniteNumber(qs, "perQuality", readFiniteNumber(qs, "valuePerQuality", 0));
        const rawStatId = readStringOr(qs, "statId") || readStringOr(qs, "stat");
        const isAlt = qs.isAltQuality === true;
        if (isAlt && !includeAltQuality) {
          continue;
        }
        const label = formatBreakpointLabel(
          readStringOr(qs, "label") || rawStatId || "Quality Stat",
          isAlt,
        );
        if (rawStatId.startsWith("dummy_")) {
          continue;
        }
        if (isFractionalBreakpointValue(perQ)) {
          matchedSpecs.push({
            ...(rawStatId.length > 0 ? { statId: rawStatId } : {}),
            statLabel: label,
            valuePerQuality: perQ,
            isAltQuality: isAlt,
          });
        }
      }

      const pushResolvedRules = (rules: readonly QualityBreakpointRule[]): void => {
        for (const rule of rules) {
          const isAlt = rule.isAltQuality === true;
          matchedSpecs.push({
            ...(rule.statId !== undefined ? { statId: rule.statId } : {}),
            statLabel: formatBreakpointLabel(rule.statLabel, isAlt),
            valuePerQuality: rule.valuePerQuality,
            isAltQuality: isAlt,
          });
        }
      };

      if (matchedSpecs.length === 0) {
        if (dynamicRules.length > 0) {
          pushResolvedRules(resolveDynamicRulesForGem(gemName, skillId, dynamicIndex));
        } else if (builtinFallbackIndex !== null) {
          pushResolvedRules(resolveDynamicRulesForGem(gemName, skillId, builtinFallbackIndex));
        }
      }

      if (filteredExtraRules.length > 0) {
        pushResolvedRules(resolveDynamicRulesForGem(gemName, skillId, extraRulesIndex));
      }

      const seenSpec = new Set<string>();
      for (const spec of matchedSpecs) {
        const dedupeKey = `${spec.statId ?? spec.statLabel.toLowerCase()}:${spec.valuePerQuality}:${spec.isAltQuality ? "alt" : "std"}`;
        if (seenSpec.has(dedupeKey)) {
          continue;
        }
        seenSpec.add(dedupeKey);
        const suppressForInversion =
          hasResistanceInversion &&
          isExposureQualityStat(spec.statId, spec.statLabel) &&
          !(includeAltQuality && !spec.isAltQuality);
        if (suppressForInversion) {
          const absPerQ = Math.abs(spec.valuePerQuality);
          const sign = spec.valuePerQuality < 0 ? -1 : 1;
          const curFloor = sign * Math.floor(effectiveQuality * absPerQ + 1e-9);
          negativeSynergies.push({
            gemName,
            groupIndex: gi + 1,
            currentQuality,
            ...(effectiveQuality !== currentQuality ? { effectiveQuality } : {}),
            statLabel: spec.statLabel,
            ...(spec.statId !== undefined ? { statId: spec.statId } : {}),
            valuePerQuality: spec.valuePerQuality,
            isAltQuality: spec.isAltQuality,
            qualitySource: spec.isAltQuality
              ? "ascendancy_gemling_alt_quality"
              : "skill_inherent_quality",
            currentFloorValue: curFloor,
            reason: "resistance_inversion_exposure_anti_synergy",
            recommendedDirection: "lower_quality_or_0q",
          });
          continue;
        }
        const jump = evaluateBreakpointSpec(
          gemName,
          gi + 1,
          currentQuality,
          effectiveQuality,
          spec,
          tiers,
        );
        if (jump !== null) {
          breakpoints.push(jump);
        }
      }
    }
  }

  return {
    gemsInspected,
    breakpoints,
    ...(negativeSynergies.length > 0 ? { negativeSynergies } : {}),
    catalogRuleCount:
      dynamicRules.length > 0
        ? dynamicRules.length + filteredExtraRules.length
        : filteredExtraRules.length + BUILTIN_INTEGER_QUALITY_RULES.length,
    dynamicRuleCount: dynamicRules.length,
    catalogSource,
  };
}
