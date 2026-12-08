// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { type GemQualityRuleRecord, getGameDataStore } from "@pob4agents/importers";
import { readFiniteNumber, readInteger, readRecordArray } from "../worker_adapter.js";

// ============================================================================
// #19 Dynamic ~159 Integer Quality (20% / 23% / 30% Q) Breakpoint Jump Detector
// ============================================================================

export interface QualityBreakpointRule {
  readonly gemPattern: string;
  readonly exactGemName?: string | undefined;
  readonly grantedEffectId?: string | undefined;
  readonly statId?: string | undefined;
  readonly statLabel: string;
  readonly valuePerQuality: number;
  readonly source?: "worker" | "engine_lua" | "extra" | "builtin" | undefined;
}

export const BUILTIN_INTEGER_QUALITY_RULES: readonly QualityBreakpointRule[] = [
  { gemPattern: "spark", statLabel: "+1 Projectile", valuePerQuality: 0.2, source: "builtin" },
  { gemPattern: "arc", statLabel: "+1 Chain", valuePerQuality: 0.1, source: "builtin" },
  {
    gemPattern: "lightning arrow",
    statLabel: "+1 Additional Beam",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "galvanic shards",
    statLabel: "+1 Bolt Loaded",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "shockburst shards",
    statLabel: "+1 Bolt Loaded",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "explosive shot",
    statLabel: "+1 Bolt Loaded",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "tempest flurry",
    statLabel: "+1 Max Combo Stage",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "ice strike",
    statLabel: "+1% Base Crit / Shatter Step",
    valuePerQuality: 0.05,
    source: "builtin",
  },
  {
    gemPattern: "bonestorm",
    statLabel: "+1 Bone Projectile",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "ember fusillade",
    statLabel: "+1 Ember Projectile",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "ball lightning",
    statLabel: "+1 Additional Projectile",
    valuePerQuality: 0.05,
    source: "builtin",
  },
  {
    gemPattern: "eye of winter",
    statLabel: "+1 Final Shard",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "raise zombie",
    statLabel: "+1 Maximum Zombie",
    valuePerQuality: 0.05,
    source: "builtin",
  },
  {
    gemPattern: "raging spirits",
    statLabel: "+1 Maximum Raging Spirit",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "skeletal",
    statLabel: "-1% Spirit Reservation Step",
    valuePerQuality: 0.5,
    source: "builtin",
  },
  {
    gemPattern: "herald of",
    statLabel: "+1 Integer Secondary Target/Step",
    valuePerQuality: 0.05,
    source: "builtin",
  },
  {
    gemPattern: "comet",
    statLabel: "+1% Base Crit / Meteor Step",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "frost wall",
    statLabel: "+1 Ice Crystal Segment",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  {
    gemPattern: "flameblast",
    statLabel: "+1 Maximum Stage",
    valuePerQuality: 0.1,
    source: "builtin",
  },
  { gemPattern: "chain", statLabel: "+1 Chain", valuePerQuality: 0.05, source: "builtin" },
  {
    gemPattern: "scattershot",
    statLabel: "+1 Projectile Threshold",
    valuePerQuality: 0.05,
    source: "builtin",
  },
];

/**
 * Default gem quality inspection tiers (`20%` base, `23%` corrupted, `30%` with external
 * gem quality sources such as Gemling Legionnaire / Dialla's / socketed Idols).
 * All gem quality formulas are read dynamically from the engine Lua data when available,
 * avoiding any hardcoded `Advanced Thaumaturgy` overrides.
 */
export const QUALITY_TARGET_TIERS: readonly number[] = [20, 23, 30] as const;

/**
 * PoE2 1.0 intrinsic item quality hard cap (`50%`, raised from `40%` in 0.5.5).
 * Applies strictly to an item's own quality and does not limit external quality sources
 * (e.g. Gemling Legionnaire / passives / socketables).
 */
export const ITEM_INTRINSIC_QUALITY_CAP_PATCH_1_0 = 50 as const;

export interface QualityBreakpointJump {
  readonly gemName: string;
  readonly groupIndex: number;
  readonly currentQuality: number;
  readonly statLabel: string;
  readonly statId?: string | undefined;
  readonly valuePerQuality: number;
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
  readonly catalogRuleCount: number;
  readonly dynamicRuleCount: number;
  readonly catalogSource: "engine_lua" | "injected_dynamic" | "builtin_fallback";
}

export interface DetectQualityBreakpointsOptions {
  readonly qualityRules?: readonly QualityBreakpointRule[] | undefined;
  readonly extraRules?: readonly QualityBreakpointRule[] | undefined;
  readonly engineDir?: string | undefined;
  readonly targetTiers?: readonly number[] | undefined;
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
      statId: rec.stat,
      statLabel: rec.statLabel || rec.stat,
      valuePerQuality: rec.valuePerQuality,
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
    if (rule.grantedEffectId !== undefined && rule.grantedEffectId.trim().length > 0) {
      const ek = rule.grantedEffectId.trim().toLowerCase();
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
  const effKey = skillId.trim().toLowerCase();
  if (effKey.length > 0) {
    const byEff = index.byEffectId.get(effKey);
    if (byEff !== undefined && byEff.length > 0) {
      return byEff;
    }
  }
  const normName = normalizeGemLookupKey(gemName);
  const byName = index.byExactName.get(normName);
  if (byName !== undefined && byName.length > 0) {
    return byName;
  }
  const lowName = gemName.toLowerCase();
  const matched: QualityBreakpointRule[] = [];
  for (const rule of index.patternRules) {
    if (lowName.includes(rule.gemPattern.toLowerCase())) {
      matched.push(rule);
    }
  }
  return matched;
}

export function detectQualityBreakpoints(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  options: DetectQualityBreakpointsOptions = {},
): QualityBreakpointsAudit {
  const tiers = options.targetTiers ?? QUALITY_TARGET_TIERS;
  const maxTargetTier = tiers.length > 0 ? Math.max(...tiers) : 30;

  let dynamicRules: readonly QualityBreakpointRule[] = [];
  let catalogSource: QualityBreakpointsAudit["catalogSource"] = "builtin_fallback";

  if (options.qualityRules !== undefined && options.qualityRules.length > 0) {
    dynamicRules = options.qualityRules;
    catalogSource = "injected_dynamic";
  } else if (options.engineDir !== undefined && options.engineDir.trim().length > 0) {
    try {
      const store = getGameDataStore({ engineDir: options.engineDir });
      const luaRecords = store.getGemQualityRules({ integerBreakpointsOnly: true });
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
  const fallbackRules = [...(options.extraRules ?? []), ...BUILTIN_INTEGER_QUALITY_RULES];
  const breakpoints: QualityBreakpointJump[] = [];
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

      const workerStats = readRecordArray(gem, "qualityStats");
      const matchedSpecs: Array<{
        statId?: string | undefined;
        statLabel: string;
        valuePerQuality: number;
      }> = [];

      for (const qs of workerStats) {
        const perQ = readFiniteNumber(qs, "perQuality", readFiniteNumber(qs, "valuePerQuality", 0));
        const rawStatId = readStringOr(qs, "statId") || readStringOr(qs, "stat");
        const label = readStringOr(qs, "label") || rawStatId || "Quality Stat";
        if (rawStatId.startsWith("dummy_")) {
          continue;
        }
        if (isFractionalBreakpointValue(perQ)) {
          matchedSpecs.push({
            ...(rawStatId.length > 0 ? { statId: rawStatId } : {}),
            statLabel: label,
            valuePerQuality: perQ,
          });
        }
      }

      if (matchedSpecs.length === 0 && dynamicRules.length > 0) {
        for (const rule of resolveDynamicRulesForGem(gemName, skillId, dynamicIndex)) {
          matchedSpecs.push({
            ...(rule.statId !== undefined ? { statId: rule.statId } : {}),
            statLabel: rule.statLabel,
            valuePerQuality: rule.valuePerQuality,
          });
        }
      }

      if (matchedSpecs.length === 0) {
        const low = gemName.toLowerCase();
        for (const rule of fallbackRules) {
          if (
            isFractionalBreakpointValue(rule.valuePerQuality) &&
            low.includes(rule.gemPattern.toLowerCase())
          ) {
            matchedSpecs.push({
              ...(rule.statId !== undefined ? { statId: rule.statId } : {}),
              statLabel: rule.statLabel,
              valuePerQuality: rule.valuePerQuality,
            });
          }
        }
      }

      const seenSpec = new Set<string>();
      for (const spec of matchedSpecs) {
        const dedupeKey = `${spec.statId ?? spec.statLabel.toLowerCase()}:${spec.valuePerQuality}`;
        if (seenSpec.has(dedupeKey)) {
          continue;
        }
        seenSpec.add(dedupeKey);

        const absPerQ = Math.abs(spec.valuePerQuality);
        const sign = spec.valuePerQuality < 0 ? -1 : 1;
        const curMag = Math.floor(currentQuality * absPerQ + 1e-9);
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
          const nextMag = Math.floor(targetQ * absPerQ + 1e-9);
          if (nextMag > curMag) {
            jumps.push({
              targetQuality: targetQ,
              nextFloorValue: sign * nextMag,
              gain: nextMag - curMag,
              qualityNeeded: targetQ - currentQuality,
            });
          }
        }
        const nextExactQ = Math.ceil((curMag + 1 - 1e-9) / absPerQ);
        if (jumps.length > 0) {
          breakpoints.push({
            gemName,
            groupIndex: gi + 1,
            currentQuality,
            statLabel: spec.statLabel,
            ...(spec.statId !== undefined ? { statId: spec.statId } : {}),
            valuePerQuality: spec.valuePerQuality,
            currentFloorValue: curFloor,
            jumps,
            nextExactBreakpointQuality:
              Number.isFinite(nextExactQ) && nextExactQ <= maxTargetTier ? nextExactQ : null,
          });
        }
      }
    }
  }

  return {
    gemsInspected,
    breakpoints,
    catalogRuleCount:
      dynamicRules.length > 0
        ? dynamicRules.length + (options.extraRules?.length ?? 0)
        : fallbackRules.length,
    dynamicRuleCount: dynamicRules.length,
    catalogSource,
  };
}
