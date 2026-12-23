// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalNumber, readStringOr } from "@pob4agents/core";
import { getGameDataStore } from "@pob4agents/game-store";
import type { ActiveSkillDetail, ExtremeShadowConfigSpec } from "@pob4agents/schema";
import { type ExtremeCandidateInput, MAX_SUPPORTS_PER_ACTIVE_GROUP } from "@pob4agents/solvers";
import { stripTrailingSupportSuffix } from "../audit/l2_quest_lineage.js";
import { rankBuildSupports } from "../supports/rank_supports.js";
import type { RankedSupportCandidateRow } from "../supports/rank_supports_types.js";
import {
  type AnalyzerWorker,
  readRecordArray,
  readStringArray,
  roundTo,
} from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { isSupportGemRecord } from "./p1_skill_probe.js";
import type { SupportMiningTimeBudget } from "./p3_mining_helpers.js";

const MAX_GEMS_PER_ACTIVE_GROUP = MAX_SUPPORTS_PER_ACTIVE_GROUP + 1;
const MAX_BUFF_GROUPS_TO_MINE = 8;
const MAX_BUFF_CANDIDATES_PER_GROUP = 2;
const BUFF_SUPPORT_EVAL_POOL_CAP = 48;
const BUFF_SUPPORT_TOP_K = 24;

export interface EligiblePersistentBuffGroup {
  readonly groupIndex: number;
  readonly skillName: string;
  readonly existingSupportCount: number;
  readonly openSupportSlots: number;
  readonly spiritReservation: number;
  readonly skillTypes: readonly string[];
}

export interface PersistentBuffSkillMetaInput {
  readonly spiritReservation?: number | undefined;
  readonly skillTypes?: readonly string[] | undefined;
  readonly cannotBeSupported?: boolean | undefined;
}

/**
 * Pure data-driven classification of persistent Spirit buff / reservation skills using
 * real PoB2 skill metadata (`spiritReservationFlat` and `SkillType.*` tags), with zero
 * hardcoded skill-name whitelists.
 */
export function isPersistentSpiritBuffSkillMeta(meta: PersistentBuffSkillMetaInput): boolean {
  if (meta.cannotBeSupported === true) {
    return false;
  }
  if (meta.spiritReservation !== undefined && meta.spiritReservation > 0) {
    return true;
  }
  const types = new Set((meta.skillTypes ?? []).map((t) => t.trim().toLowerCase()));
  if (types.size === 0) {
    return false;
  }
  const hasBuffOrReservationTag =
    types.has("buff") ||
    types.has("hasreservation") ||
    types.has("ongoingskill") ||
    types.has("aura");
  if (types.has("persistent") && hasBuffOrReservationTag) {
    return true;
  }
  return (
    types.has("hasreservation") &&
    (types.has("buff") || types.has("ongoingskill") || types.has("aura"))
  );
}

function remainingTimeoutMs(options: SupportMiningTimeBudget, capMs = 45_000): number {
  const remainingSec = options.maxSeconds - options.elapsedSecondsFn();
  return Math.max(1_000, Math.min(capMs, Math.round(remainingSec * 1_000)));
}

function hasRemainingTime(options: SupportMiningTimeBudget, minSeconds = 3): boolean {
  return options.maxSeconds - options.elapsedSecondsFn() >= minSeconds;
}

function normalizeSupportKey(name: string): string {
  return stripTrailingSupportSuffix(name.trim().toLowerCase());
}

function classifyBuffSupportTier(isLineage: boolean): "budget" | "endgame" {
  return isLineage ? "endgame" : "budget";
}

function isPenetrationSensitiveName(name: string): boolean {
  const low = name.toLowerCase();
  return low.includes("penetration") || low.includes("exposure") || low.includes("weakspot");
}

function resolveGroupGemMetaFromCatalog(
  activeGem: Readonly<Record<string, unknown>>,
  engineDir: string | undefined,
  assetsDir: string | undefined,
): PersistentBuffSkillMetaInput | null {
  if (engineDir === undefined || engineDir.trim().length === 0) {
    return null;
  }
  try {
    const store = getGameDataStore({ engineDir, assetsDir });
    const source = store.getGemLuaSource();
    const skillIdLow = readStringOr(activeGem, "skillId").trim().toLowerCase();
    const gemIdLow = readStringOr(activeGem, "gemId").trim().toLowerCase();
    const nameLow = (readStringOr(activeGem, "name") || readStringOr(activeGem, "nameSpec"))
      .trim()
      .toLowerCase();
    const matchedGem =
      (gemIdLow.length > 0
        ? source.gems.find((g) => !g.isSupport && g.gemId.toLowerCase() === gemIdLow)
        : undefined) ??
      (nameLow.length > 0
        ? source.gems.find((g) => !g.isSupport && g.name.toLowerCase() === nameLow)
        : undefined);
    const targetSkillIdLow = skillIdLow || matchedGem?.grantedEffectId.toLowerCase() || "";
    const matchedSkill =
      (targetSkillIdLow.length > 0
        ? source.skills.find((s) => !s.support && s.skillId.toLowerCase() === targetSkillIdLow)
        : undefined) ??
      (nameLow.length > 0
        ? source.skills.find((s) => !s.support && s.name.toLowerCase() === nameLow)
        : undefined);
    if (matchedSkill === undefined) {
      return null;
    }
    return {
      spiritReservation: matchedSkill.spiritReservation,
      skillTypes: matchedSkill.skillTypes,
    };
  } catch {
    return null;
  }
}

function extractInlineBuffSkillMeta(
  group: Readonly<Record<string, unknown>>,
  activeGem: Readonly<Record<string, unknown>>,
): PersistentBuffSkillMetaInput {
  const spiritReservation =
    readOptionalNumber(activeGem, "spiritReservation") ??
    readOptionalNumber(activeGem, "spiritReservationFlat") ??
    readOptionalNumber(group, "spiritReservation") ??
    readOptionalNumber(group, "spiritReservationFlat");
  const gemTypes = readStringArray(activeGem, "skillTypes");
  const groupTypes = readStringArray(group, "skillTypes");
  const skillTypes = gemTypes.length > 0 ? gemTypes : groupTypes;
  return {
    ...(spiritReservation !== undefined ? { spiritReservation } : {}),
    ...(skillTypes.length > 0 ? { skillTypes } : {}),
  };
}

/**
 * Scan `p1.skills` for enabled persistent Spirit buff / reservation groups with open support
 * slots (`< 5` supports and `< 6` total gems), skipping the calibrated main output group,
 * disabled groups, synthetic `*(Supports)` clone groups, and already-full 6-link groups.
 */
export function discoverEligiblePersistentBuffGroups(
  p1: {
    readonly selectedMainSocketGroup: number;
    readonly skills: Pick<ExtremeP1Result["skills"], "groups" | "activeSkillDetails">;
  },
  options?: { readonly engineDir?: string | undefined; readonly assetsDir?: string | undefined },
): readonly EligiblePersistentBuffGroup[] {
  const detailsByGroup = new Map<number, ActiveSkillDetail[]>();
  for (const detail of p1.skills.activeSkillDetails) {
    const existing = detailsByGroup.get(detail.groupIndex);
    if (existing !== undefined) {
      existing.push(detail);
    } else {
      detailsByGroup.set(detail.groupIndex, [detail]);
    }
  }

  const eligible: EligiblePersistentBuffGroup[] = [];
  for (let i = 0; i < p1.skills.groups.length; i += 1) {
    const grp = p1.skills.groups[i];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupIndex = i + 1;
    if (groupIndex === p1.selectedMainSocketGroup) {
      continue;
    }
    const labelLow = readStringOr(grp, "label").trim().toLowerCase();
    if (labelLow.endsWith("(supports)")) {
      continue;
    }
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    if (gems.length === 0 || gems.length >= MAX_GEMS_PER_ACTIVE_GROUP) {
      continue;
    }

    let totalSupportCount = 0;
    const enabledActives: Readonly<Record<string, unknown>>[] = [];
    for (const gem of gems) {
      if (isSupportGemRecord(gem)) {
        totalSupportCount += 1;
      } else if (gem.enabled !== false) {
        enabledActives.push(gem);
      }
    }
    if (totalSupportCount >= MAX_SUPPORTS_PER_ACTIVE_GROUP || enabledActives.length === 0) {
      continue;
    }

    const openSupportSlots = Math.min(
      MAX_SUPPORTS_PER_ACTIVE_GROUP - totalSupportCount,
      MAX_GEMS_PER_ACTIVE_GROUP - gems.length,
    );
    if (openSupportSlots <= 0) {
      continue;
    }

    const groupDetails = detailsByGroup.get(groupIndex) ?? [];
    let matchedMeta: {
      readonly skillName: string;
      readonly spiritReservation: number;
      readonly skillTypes: readonly string[];
    } | null = null;

    for (const detail of groupDetails) {
      if (
        isPersistentSpiritBuffSkillMeta({
          spiritReservation: detail.spiritReservation,
          skillTypes: detail.skillTypes,
        })
      ) {
        matchedMeta = {
          skillName: detail.name,
          spiritReservation: detail.spiritReservation ?? 0,
          skillTypes: detail.skillTypes ?? [],
        };
        break;
      }
    }

    if (matchedMeta === null) {
      for (const activeGem of enabledActives) {
        const inlineMeta = extractInlineBuffSkillMeta(grp, activeGem);
        const resolved = isPersistentSpiritBuffSkillMeta(inlineMeta)
          ? inlineMeta
          : resolveGroupGemMetaFromCatalog(activeGem, options?.engineDir, options?.assetsDir);
        if (resolved !== null && isPersistentSpiritBuffSkillMeta(resolved)) {
          const gemName =
            (readStringOr(activeGem, "name") || readStringOr(activeGem, "nameSpec")).trim() ||
            readStringOr(grp, "label").trim() ||
            `SkillGroup#${groupIndex}`;
          matchedMeta = {
            skillName: gemName,
            spiritReservation: resolved.spiritReservation ?? 0,
            skillTypes: resolved.skillTypes ?? [],
          };
          break;
        }
      }
    }

    if (matchedMeta === null) {
      continue;
    }

    eligible.push({
      groupIndex,
      skillName: matchedMeta.skillName,
      existingSupportCount: totalSupportCount,
      openSupportSlots,
      spiritReservation: matchedMeta.spiritReservation,
      skillTypes: matchedMeta.skillTypes,
    });
  }

  return eligible;
}

function scoreBuffSupportRow(row: RankedSupportCandidateRow): number {
  return row.dpsPct + row.ehpPct * 0.5;
}

/**
 * Select Top 1-2 strictly positive, zero-extra-spirit, non-overflowing buff support rows.
 * When the #1 row is a Lineage gem, prefer the strongest non-Lineage row for #2 so lower
 * budget/balanced tiers always receive an actionable normal buff support alongside endgame.
 */
export function selectTopZeroSpiritBuffRows(
  rows: readonly RankedSupportCandidateRow[],
  claimedSupportKeys: ReadonlySet<string>,
  maxCount = MAX_BUFF_CANDIDATES_PER_GROUP,
): readonly RankedSupportCandidateRow[] {
  const viable = rows
    .filter((row) => {
      if (row.spiritOverflow || row.spiritUnreservedAfter < 0 || row.spiritDelta < 0) {
        return false;
      }
      if (row.dpsPct < -0.1 || row.ehpPct < -0.1) {
        return false;
      }
      if (row.dpsPct <= 0 && row.ehpPct <= 0) {
        return false;
      }
      const key = normalizeSupportKey(row.name);
      return key.length > 0 && !claimedSupportKeys.has(key);
    })
    .sort(
      (a, b) =>
        scoreBuffSupportRow(b) - scoreBuffSupportRow(a) ||
        b.dpsDelta - a.dpsDelta ||
        b.ehpDelta - a.ehpDelta ||
        a.name.localeCompare(b.name),
    );

  const picked: RankedSupportCandidateRow[] = [];
  const pickedKeys = new Set<string>();
  const first = viable[0];
  if (first === undefined || maxCount <= 0) {
    return picked;
  }
  picked.push(first);
  pickedKeys.add(normalizeSupportKey(first.name));
  if (maxCount === 1) {
    return picked;
  }

  if (first.isLineage) {
    const bestNormal = viable.find(
      (row) => !row.isLineage && !pickedKeys.has(normalizeSupportKey(row.name)),
    );
    if (bestNormal !== undefined) {
      picked.push(bestNormal);
      pickedKeys.add(normalizeSupportKey(bestNormal.name));
    }
  }

  for (const row of viable) {
    if (picked.length >= maxCount) {
      break;
    }
    const key = normalizeSupportKey(row.name);
    if (pickedKeys.has(key)) {
      continue;
    }
    picked.push(row);
    pickedKeys.add(key);
  }
  return picked;
}

/**
 * Phase P3 data-driven zero-extra-spirit persistent buff support miner:
 * Reuses `rankBuildSupports` (`support_rank_kernel.lua` with `keepMainSocketGroup: true`)
 * to mine Top 1-2 zero-extra-spirit supports per eligible persistent buff group while
 * enforcing `spiritUnreserved >= 0` and cross-group support deduplication.
 */
export async function mineZeroSpiritBuffSupportCandidatesLive(
  worker: AnalyzerWorker,
  p1: {
    readonly selectedMainSocketGroup: number;
    readonly skills: Pick<ExtremeP1Result["skills"], "groups" | "activeSkillDetails">;
    readonly baseline: ExtremeP1Result["baseline"];
  },
  shadows: readonly ExtremeShadowConfigSpec[],
  options: SupportMiningTimeBudget,
  appliedShadowNames: Set<string>,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (worker.getCaps().supportRankKernel !== true || !hasRemainingTime(options, 3)) {
    return [];
  }
  if (p1.baseline.spiritUnreserved < 0) {
    warnings.push(
      `Zero-spirit buff support mining skipped: baseline SpiritUnreserved is already negative (${p1.baseline.spiritUnreserved}).`,
    );
    return [];
  }

  const engineDir = options.engineDir ?? worker.engineDir;
  const buffGroups = discoverEligiblePersistentBuffGroups(p1, {
    engineDir,
    assetsDir: options.assetsDir,
  });
  if (buffGroups.length === 0) {
    return [];
  }

  const subzeroSpec = shadows.find((s) => s.name === "SHADOW_SUBZERO_RES");
  const bossSpec = shadows.find((s) => s.name === "SHADOW_BOSS");
  const claimedSupportKeys = new Set<string>();
  const out: ExtremeCandidateInput[] = [];

  for (const target of buffGroups.slice(0, MAX_BUFF_GROUPS_TO_MINE)) {
    if (!hasRemainingTime(options, 3)) {
      break;
    }
    try {
      const rawRank = await rankBuildSupports(worker, {
        engineDir,
        assetsDir: options.assetsDir,
        group: target.groupIndex,
        keepMainSocketGroup: true,
        zeroExtraSpiritOnly: true,
        excludeSupportNames: claimedSupportKeys,
        rank: "dps",
        top: BUFF_SUPPORT_TOP_K,
        maxCandidates: BUFF_SUPPORT_EVAL_POOL_CAP,
        timeoutMs: remainingTimeoutMs(options, 45_000),
      });

      const chosenRows = selectTopZeroSpiritBuffRows(
        rawRank.ranked,
        claimedSupportKeys,
        MAX_BUFF_CANDIDATES_PER_GROUP,
      );
      if (chosenRows.length === 0) {
        continue;
      }

      const needsShadow = chosenRows.some((r) => r.dpsPct > 1.5);
      const subzeroByName = new Map<string, number>();
      let subzeroSucceeded = false;
      if (needsShadow && subzeroSpec !== undefined && hasRemainingTime(options, 5)) {
        const subRes = await rankBuildSupports(worker, {
          engineDir,
          assetsDir: options.assetsDir,
          group: target.groupIndex,
          keepMainSocketGroup: true,
          zeroExtraSpiritOnly: true,
          excludeSupportNames: claimedSupportKeys,
          rank: "dps",
          top: BUFF_SUPPORT_EVAL_POOL_CAP,
          maxCandidates: BUFF_SUPPORT_EVAL_POOL_CAP,
          configOverrides: subzeroSpec.configOverrides,
          timeoutMs: remainingTimeoutMs(options, 45_000),
        }).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(
            `SHADOW_SUBZERO_RES buff support pass failed on '${target.skillName}' (${msg.slice(0, 100)}).`,
          );
          return null;
        });
        if (subRes !== null) {
          subzeroSucceeded = true;
          appliedShadowNames.add("SHADOW_SUBZERO_RES");
          for (const row of subRes.ranked) {
            subzeroByName.set(row.name.toLowerCase(), row.dpsPct);
          }
        }
      }

      const bossByName = new Map<string, number>();
      if (needsShadow && bossSpec !== undefined && hasRemainingTime(options, 5)) {
        const bossRes = await rankBuildSupports(worker, {
          engineDir,
          assetsDir: options.assetsDir,
          group: target.groupIndex,
          keepMainSocketGroup: true,
          zeroExtraSpiritOnly: true,
          excludeSupportNames: claimedSupportKeys,
          rank: "dps",
          top: BUFF_SUPPORT_EVAL_POOL_CAP,
          maxCandidates: BUFF_SUPPORT_EVAL_POOL_CAP,
          configOverrides: bossSpec.configOverrides,
          timeoutMs: remainingTimeoutMs(options, 45_000),
        }).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(
            `SHADOW_BOSS buff support pass failed on '${target.skillName}' (${msg.slice(0, 100)}).`,
          );
          return null;
        });
        if (bossRes !== null) {
          appliedShadowNames.add("SHADOW_BOSS");
          for (const row of bossRes.ranked) {
            bossByName.set(row.name.toLowerCase(), row.dpsPct);
          }
        }
      }

      const primaryPicked = chosenRows[0];
      if (primaryPicked !== undefined) {
        claimedSupportKeys.add(normalizeSupportKey(primaryPicked.name));
      }

      for (const row of chosenRows) {
        const lowName = row.name.toLowerCase();
        const shadowSubzero = subzeroByName.get(lowName);
        const shadowBoss = bossByName.get(lowName);
        const shadowMissingForPen =
          (!subzeroSucceeded || shadowSubzero === undefined) &&
          row.dpsPct > 1.5 &&
          isPenetrationSensitiveName(row.name);
        const modLines: string[] = [row.name];
        if (row.gemFamily !== undefined && row.gemFamily.length > 0) {
          modLines.push(`Family: ${row.gemFamily}`);
        }
        out.push({
          id: `buff_support:g${target.groupIndex}:${lowName.replace(/[^a-z0-9]+/g, "_")}`,
          label: `Buff Support (${target.skillName}): ${row.name}`,
          kind: "support",
          tierHint: classifyBuffSupportTier(row.isLineage),
          slot: `SkillGroup#${target.groupIndex}`,
          gemName: row.name,
          isLineage: row.isLineage,
          ...(row.isLineage ? { estimatedCostDiv: 12 } : {}),
          deltaDpsPct: roundTo(row.dpsPct, 2),
          deltaEhpPct: roundTo(row.ehpPct, 2),
          spiritUnreservedAfter: roundTo(row.spiritUnreservedAfter, 2),
          ...(shadowSubzero !== undefined
            ? { shadowSubzeroDpsPct: roundTo(shadowSubzero, 2) }
            : {}),
          ...(shadowBoss !== undefined ? { shadowBossDpsPct: roundTo(shadowBoss, 2) } : {}),
          ...(shadowMissingForPen ? { shadowUnavailable: true } : {}),
          modLines,
          mutation: {
            kind: "support_add",
            groupIndex: target.groupIndex,
            gemName: row.name,
            gemId: row.gemId,
            skillId: row.skillId,
            level: row.level,
            quality: row.quality,
          },
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(
        `Zero-spirit buff support mining skipped for SkillGroup#${target.groupIndex} ('${target.skillName}'): ${msg.slice(0, 120)}`,
      );
    }
  }

  return out;
}
