// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { readRecordArray } from "../worker_adapter.js";

export interface EquippedItemDetail {
  readonly slotName: string;
  readonly itemName: string;
  readonly baseName: string;
  readonly nameZh?: string | undefined;
  readonly rarity: string;
  readonly type: string;
  readonly rawText: string;
  readonly inactive?: boolean | undefined;
  readonly shown?: boolean | undefined;
  readonly active?: boolean | undefined;
}

export interface ConstantLifeFlaskContext {
  readonly active: boolean;
  readonly sourceItemName?: string | undefined;
  readonly sourceSlot?: string | undefined;
  readonly flaskName?: string | undefined;
  readonly lessRecoveryPct?: number | undefined;
}

export interface HerbalismSynergyNote {
  readonly gemName: string;
  readonly groupIndex: number;
  readonly groupLabel: string;
  readonly sourceItemName: string;
  readonly flaskName: string;
  readonly lessRecoveryPct?: number | undefined;
}

const CONSTANT_NON_UNIQUE_LIFE_FLASK_RE =
  /non-unique\s+life\s+flasks\s+apply\s+their\s+effects\s+constantly/i;
const LESS_LIFE_FLASK_RECOVERY_RE = /(?:^|\s)(\d{1,3})%\s+less\s+life\s+flask\s+recovery\b/i;
const FLASK_SLOT_RE = /^flask\s+\d{1,2}$/i;
const LIFE_FLASK_RE = /\blife\s+flask\b/i;
const UNIQUE_RARITY_LINE_RE = /^Rarity:\s*UNIQUE\b/im;
const HERBALISM_TERM = "herbalism";

function isNonUniqueLifeFlask(item: EquippedItemDetail): boolean {
  const isFlaskSlot =
    FLASK_SLOT_RE.test(item.slotName.trim()) || item.type.toLowerCase().includes("flask");
  if (!isFlaskSlot) {
    return false;
  }
  const isLifeFlask =
    LIFE_FLASK_RE.test(item.baseName) ||
    LIFE_FLASK_RE.test(item.itemName) ||
    LIFE_FLASK_RE.test(item.rawText);
  if (!isLifeFlask) {
    return false;
  }
  if (item.rarity.trim().toUpperCase() === "UNIQUE") {
    return false;
  }
  if (UNIQUE_RARITY_LINE_RE.test(item.rawText)) {
    return false;
  }
  return true;
}

/**
 * Detect whether the character equips a constant Non-Unique Life Flask enabler
 * (such as `Reverie`) together with at least one equipped non-unique Life Flask.
 */
export function detectConstantLifeFlaskSynergy(
  equippedItems: readonly EquippedItemDetail[],
): ConstantLifeFlaskContext {
  let enabler: EquippedItemDetail | undefined;
  let lessRecoveryPct: number | undefined;
  let lifeFlask: EquippedItemDetail | undefined;

  for (const item of equippedItems) {
    if (enabler === undefined && CONSTANT_NON_UNIQUE_LIFE_FLASK_RE.test(item.rawText)) {
      enabler = item;
      const lessMatch = LESS_LIFE_FLASK_RECOVERY_RE.exec(item.rawText);
      if (lessMatch?.[1] !== undefined) {
        const parsed = Number.parseInt(lessMatch[1], 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          lessRecoveryPct = parsed;
        }
      }
    }
    if (lifeFlask === undefined && isNonUniqueLifeFlask(item)) {
      lifeFlask = item;
    }
  }

  if (enabler === undefined || lifeFlask === undefined) {
    return { active: false };
  }

  return {
    active: true,
    sourceItemName: enabler.itemName || enabler.baseName || enabler.slotName,
    sourceSlot: enabler.slotName,
    flaskName: lifeFlask.itemName || lifeFlask.baseName || lifeFlask.slotName,
    ...(lessRecoveryPct !== undefined ? { lessRecoveryPct } : {}),
  };
}

/**
 * Collect enabled `Herbalism` support gems that synergize with an active
 * constant Non-Unique Life Flask enabler (exempted from `padding_ehp_support`).
 */
export function findHerbalismConstantFlaskSynergies(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  constantLifeFlask: ConstantLifeFlaskContext | undefined,
): readonly HerbalismSynergyNote[] {
  if (constantLifeFlask?.active !== true) {
    return [];
  }
  const sourceItemName = constantLifeFlask.sourceItemName ?? "Reverie";
  const flaskName = constantLifeFlask.flaskName ?? "Life Flask";
  const notes: HerbalismSynergyNote[] = [];
  const seen = new Set<string>();

  for (let gi = 0; gi < skillGroups.length; gi += 1) {
    const grp = skillGroups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupLabel = readStringOr(grp, "label") || `Group #${gi + 1}`;
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");

    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const gemName =
        readStringOr(gem, "nameSpec") || readStringOr(gem, "name") || readStringOr(gem, "skillId");
      const low = gemName.toLowerCase();
      if (
        low === HERBALISM_TERM ||
        low.startsWith(`${HERBALISM_TERM} `) ||
        low.includes(`${HERBALISM_TERM} support`)
      ) {
        const key = `${gi + 1}:${low}`;
        if (!seen.has(key)) {
          seen.add(key);
          notes.push({
            gemName,
            groupIndex: gi + 1,
            groupLabel,
            sourceItemName,
            flaskName,
            ...(constantLifeFlask.lessRecoveryPct !== undefined
              ? { lessRecoveryPct: constantLifeFlask.lessRecoveryPct }
              : {}),
          });
        }
      }
    }
  }

  return notes;
}
