// SPDX-License-Identifier: GPL-3.0-only
import { readBooleanOr, readStringOr } from "@pob4agents/core";
import {
  classifySupportEmotionConflict,
  detectDarknessBuildState,
  extractAllocatedNodeIdsFromTree,
  extractAllocatedPassiveTextsFromTree,
  extractDarknessSkillsFromGroups,
  isToggleableActiveItemSlot,
} from "@pob4agents/game-data";
import {
  getGameDataStore,
  resolvePassiveNodesByIds,
  type SupportMetaLookupEntry,
} from "@pob4agents/game-store";
import { KNOWN_LINEAGE_SUPPORTS, stripTrailingSupportSuffix } from "../audit/l2_quest_lineage.js";
import { collectEquippedItemRecords } from "../audit/res_override.js";
import { type AnalyzerWorker, readInteger, readRecordArray } from "../worker_adapter.js";
import type {
  RankedSupportEmotionConflict,
  SkippedSupportConflict,
} from "./rank_supports_types.js";

export interface EquippedGemInfo {
  readonly groupIndex: number;
  readonly gemIndex: number;
  readonly name: string;
  readonly nameLow: string;
  readonly gemIdLow: string;
  readonly skillIdLow: string;
  readonly familiesLow: ReadonlySet<string>;
  readonly isSupport: boolean;
  readonly isLineage: boolean;
  readonly isGlobalReservation: boolean;
}

function collectNormalizedFamilies(
  rawFamily: string | undefined,
  extraFamilies?: readonly string[],
): ReadonlySet<string> {
  const out = new Set<string>();
  const addTokens = (raw: string): void => {
    for (const part of raw.split(",")) {
      const low = part.trim().toLowerCase();
      if (low.length > 0) {
        out.add(low);
      }
    }
  };
  if (rawFamily !== undefined) {
    addTokens(rawFamily);
  }
  if (extraFamilies !== undefined) {
    for (const fam of extraFamilies) {
      addTokens(fam);
    }
  }
  return out;
}

export function resolveSupportMeta(
  gem: Readonly<Record<string, unknown>>,
  metaByKey: ReadonlyMap<string, SupportMetaLookupEntry>,
): SupportMetaLookupEntry | undefined {
  const gemId = readStringOr(gem, "gemId").trim().toLowerCase();
  if (gemId.length > 0) {
    const byId = metaByKey.get(gemId);
    if (byId !== undefined) {
      return byId;
    }
  }
  const skillId = readStringOr(gem, "skillId").trim().toLowerCase();
  if (skillId.length > 0) {
    const bySkill = metaByKey.get(skillId);
    if (bySkill !== undefined) {
      return bySkill;
    }
  }
  const name = (readStringOr(gem, "name") || readStringOr(gem, "nameSpec")).trim().toLowerCase();
  if (name.length > 0) {
    return metaByKey.get(name) ?? metaByKey.get(stripTrailingSupportSuffix(name));
  }
  return undefined;
}

export function collectEquippedSupports(
  groups: readonly Readonly<Record<string, unknown>>[],
  targetGroupIndex: number,
  replaceGemIndex: number | undefined,
  metaByKey: ReadonlyMap<string, SupportMetaLookupEntry>,
  spiritSupportNamesLow: ReadonlySet<string>,
): {
  readonly sameGroup: readonly EquippedGemInfo[];
  readonly buildUnique: readonly EquippedGemInfo[];
  readonly targetWithSupportQueries: readonly string[];
  readonly targetSupportDisplayNames: readonly string[];
} {
  const sameGroup: EquippedGemInfo[] = [];
  const buildUnique: EquippedGemInfo[] = [];
  const targetWithSupportQueries: string[] = [];
  const targetSupportDisplayNames: string[] = [];

  for (let gi = 0; gi < groups.length; gi += 1) {
    const grp = groups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupIdx = gi + 1;
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");

    for (let ji = 0; ji < gems.length; ji += 1) {
      const gem = gems[ji];
      if (gem === undefined || gem.enabled === false) {
        continue;
      }
      const gemIndex = readInteger(gem, "index", ji + 1);
      if (groupIdx === targetGroupIndex && replaceGemIndex === gemIndex) {
        continue;
      }

      const rawName = (readStringOr(gem, "name") || readStringOr(gem, "nameSpec")).trim();
      const gemId = readStringOr(gem, "gemId").trim();
      const skillId = readStringOr(gem, "skillId").trim();
      const meta = resolveSupportMeta(gem, metaByKey);
      const isSupport = readBooleanOr(gem, "support", false) || meta !== undefined;
      if (!isSupport || rawName.length === 0) {
        continue;
      }

      const nameLow = stripTrailingSupportSuffix(rawName.toLowerCase());
      const familiesLow = collectNormalizedFamilies(readStringOr(gem, "gemFamily"), [
        ...(meta?.gemFamily !== undefined ? [meta.gemFamily] : []),
        ...(meta?.gemFamilies ?? []),
      ]);
      const isLineage =
        readBooleanOr(gem, "isLineage", false) ||
        meta?.isLineage === true ||
        KNOWN_LINEAGE_SUPPORTS.has(nameLow);
      const isGlobalReservation =
        readBooleanOr(gem, "hasGlobalEffect", false) ||
        (meta?.spiritReservation !== undefined && meta.spiritReservation > 0) ||
        spiritSupportNamesLow.has(nameLow);

      const info: EquippedGemInfo = {
        groupIndex: groupIdx,
        gemIndex,
        name: meta?.name ?? rawName,
        nameLow,
        gemIdLow: (meta?.gemId ?? gemId).toLowerCase(),
        skillIdLow: (meta?.skillId ?? skillId).toLowerCase(),
        familiesLow,
        isSupport: true,
        isLineage,
        isGlobalReservation,
      };

      if (groupIdx === targetGroupIndex) {
        sameGroup.push(info);
        targetSupportDisplayNames.push(info.name);
        if (meta !== undefined) {
          targetWithSupportQueries.push(meta.skillId);
        }
      }
      if (isLineage || isGlobalReservation) {
        buildUnique.push(info);
      }
    }
  }

  return { sameGroup, buildUnique, targetWithSupportQueries, targetSupportDisplayNames };
}

export function findPrimaryActiveSkillQuery(
  group: Readonly<Record<string, unknown>>,
  metaByKey: ReadonlyMap<string, SupportMetaLookupEntry>,
): string | null {
  const gems =
    readRecordArray(group, "gems").length > 0
      ? readRecordArray(group, "gems")
      : readRecordArray(group, "gemList");
  const activeGems: Readonly<Record<string, unknown>>[] = [];
  for (const gem of gems) {
    if (gem.enabled === false) {
      continue;
    }
    const isSup =
      readBooleanOr(gem, "support", false) || resolveSupportMeta(gem, metaByKey) !== undefined;
    if (!isSup) {
      activeGems.push(gem);
    }
  }
  const mainActiveIdx = readInteger(group, "mainActiveSkill", 1);
  const chosen = activeGems[mainActiveIdx - 1] ?? activeGems[0];
  if (chosen !== undefined) {
    const skillId = readStringOr(chosen, "skillId").trim();
    if (skillId.length > 0) {
      return skillId;
    }
    const name = (readStringOr(chosen, "name") || readStringOr(chosen, "nameSpec")).trim();
    if (name.length > 0) {
      return name;
    }
  }
  const skills = readRecordArray(group, "skills");
  const firstSkill = skills[mainActiveIdx - 1] ?? skills[0];
  if (firstSkill !== undefined) {
    const nm = readStringOr(firstSkill, "name").trim();
    if (nm.length > 0) {
      return nm;
    }
  }
  return null;
}

function matchesEquippedGem(
  cand: {
    readonly gemIdLow: string;
    readonly skillIdLow: string;
    readonly nameLow: string;
    readonly familiesLow: ReadonlySet<string>;
  },
  equipped: EquippedGemInfo,
  matchFamily: boolean,
): boolean {
  if (cand.gemIdLow.length > 0 && cand.gemIdLow === equipped.gemIdLow) {
    return true;
  }
  if (cand.skillIdLow.length > 0 && cand.skillIdLow === equipped.skillIdLow) {
    return true;
  }
  if (cand.nameLow.length > 0 && cand.nameLow === equipped.nameLow) {
    return true;
  }
  if (matchFamily && cand.familiesLow.size > 0 && equipped.familiesLow.size > 0) {
    for (const fam of cand.familiesLow) {
      if (equipped.familiesLow.has(fam)) {
        return true;
      }
    }
  }
  return false;
}

export function checkCandidateConflict(
  cand: {
    readonly gemId: string;
    readonly skillId: string;
    readonly name: string;
    readonly gemFamily?: string | undefined;
    readonly gemFamilies?: readonly string[] | undefined;
    readonly isLineage: boolean;
    readonly spiritReservation?: number | undefined;
  },
  sameGroup: readonly EquippedGemInfo[],
  buildUnique: readonly EquippedGemInfo[],
  spiritSupportNamesLow: ReadonlySet<string>,
): SkippedSupportConflict | null {
  const key = {
    gemIdLow: cand.gemId.toLowerCase(),
    skillIdLow: cand.skillId.toLowerCase(),
    nameLow: stripTrailingSupportSuffix(cand.name.trim().toLowerCase()),
    familiesLow: collectNormalizedFamilies(cand.gemFamily, cand.gemFamilies),
  };

  for (const eq of sameGroup) {
    if (matchesEquippedGem(key, eq, true)) {
      return {
        name: cand.name,
        skillId: cand.skillId,
        ...(cand.gemFamily !== undefined ? { gemFamily: cand.gemFamily } : {}),
        reason: "same_group_family_conflict",
        conflictWith: eq.name,
        conflictGroupIndex: eq.groupIndex,
      };
    }
  }

  const candIsBuildUnique =
    cand.isLineage ||
    (cand.spiritReservation !== undefined && cand.spiritReservation > 0) ||
    spiritSupportNamesLow.has(key.nameLow) ||
    KNOWN_LINEAGE_SUPPORTS.has(key.nameLow);

  if (candIsBuildUnique) {
    for (const eq of buildUnique) {
      if (matchesEquippedGem(key, eq, false)) {
        return {
          name: cand.name,
          skillId: cand.skillId,
          ...(cand.gemFamily !== undefined ? { gemFamily: cand.gemFamily } : {}),
          reason: "build_unique_support_conflict",
          conflictWith: eq.name,
          conflictGroupIndex: eq.groupIndex,
        };
      }
    }
  }
  return null;
}

export function buildSupportEmotionConflictInfo(cand: {
  readonly name: string;
  readonly skillId: string;
  readonly gemId: string;
}): RankedSupportEmotionConflict | undefined {
  const kind = classifySupportEmotionConflict(cand);
  if (kind === null) {
    return undefined;
  }
  if (kind === "darkness_to_rage_bridge") {
    return {
      kind,
      note: "Intentional Darkness->Rage bridge: converts consumed Darkness into Rage (100%).",
    };
  }
  return {
    kind,
    note: "Rage gain removes Darkness in PoE2 1.0 (mutually exclusive Emotion resources; unmodeled in PoB2).",
  };
}

export async function detectDarknessForSupportRanking(
  worker: AnalyzerWorker,
  groups: readonly Readonly<Record<string, unknown>>[],
  candidates?: readonly Readonly<{
    readonly name?: string | undefined;
    readonly skillId?: string | undefined;
    readonly gemId?: string | undefined;
  }>[],
): Promise<boolean> {
  if (
    candidates !== undefined &&
    !candidates.some((c) => classifySupportEmotionConflict(c) !== null)
  ) {
    return false;
  }
  const enabledSkills = extractDarknessSkillsFromGroups(groups);
  if (detectDarknessBuildState({ enabledSkills }).active) {
    return true;
  }
  const treePayload: Record<string, unknown> = await worker
    .call("get_tree_state", {})
    .catch((): Record<string, unknown> => ({}));
  const allocatedNodeIds = extractAllocatedNodeIdsFromTree(treePayload);
  const inlineTexts = extractAllocatedPassiveTextsFromTree(treePayload);
  let allocatedNodeTexts = inlineTexts;
  if (allocatedNodeIds.length > 0 && inlineTexts.length === 0) {
    try {
      const store = getGameDataStore({ engineDir: worker.engineDir });
      allocatedNodeTexts = [...resolvePassiveNodesByIds(store, allocatedNodeIds)];
    } catch {
      allocatedNodeTexts = inlineTexts;
    }
  }
  if (detectDarknessBuildState({ allocatedNodeIds, allocatedNodeTexts }).active) {
    return true;
  }
  const records = await collectEquippedItemRecords(worker).catch(() => []);
  const equippedItems = records
    .filter(
      (it) =>
        it.rawText.length > 0 &&
        it.inactive !== true &&
        it.shown !== false &&
        !(isToggleableActiveItemSlot(it.slotName) && it.active === false),
    )
    .map((it) => ({
      slotName: it.slotName,
      itemName: it.itemName,
      ...(it.nameZh !== undefined ? { nameZh: it.nameZh } : {}),
      rawText: it.rawText,
    }));
  return equippedItems.length > 0 && detectDarknessBuildState({ equippedItems }).active;
}
