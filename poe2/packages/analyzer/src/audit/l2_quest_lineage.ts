// SPDX-License-Identifier: GPL-3.0-only
import { readBooleanOr, readStringOr } from "@pob4agents/core";
import { readRecord, readRecordArray } from "../worker_adapter.js";

export {
  type AuditQuestRewardsOptions,
  auditCampaignQuestRewards,
  type CampaignQuestRewardSpec,
  type CampaignQuestRewardsAudit,
  type MissedQuestReward,
  type PermanentQuestCategory,
  type StructuredQuestRewardMetadata,
} from "./quest_rewards.js";

// ============================================================================
// #36 Lineage Support Gem (`isLineage`) Cross-Group Limit-1 Conflict Detector
// ============================================================================

export const KNOWN_LINEAGE_SUPPORTS: ReadonlySet<string> = new Set([
  "ailith's chimes",
  "arbiter's ignition",
  "atalui's bloodletting",
  "atziri's allure",
  "brutus' brain",
  "cadiro's gambit",
  "dialla's desire",
  "doryani's contingency",
  "einhar's beastrite",
  "esh's radiance",
  "garukhan's resolve",
  "kalisa's crescendo",
  "kulemak's dominion",
  "kurgal's leash",
  "rakiata's flow",
  "rigwald's ferocity",
  "sione's temper",
  "tacati's ire",
  "tecrod's revenge",
  "tul's stillness",
  "uhtred's augury",
  "uhtred's exodus",
  "uhtred's omen",
  "uul-netol's embrace",
  "varashta's blessing",
  "vilenta's propulsion",
  "xoph's pyre",
]);

export interface LineageConflictEntry {
  readonly kind: "lineage_limit_1_conflict" | "same_group_gem_family_conflict";
  readonly severity: "critical" | "warning";
  readonly gemName: string;
  readonly gemFamily?: string | undefined;
  readonly groups: readonly number[];
  readonly message: string;
}

export interface LineageSupportAudit {
  readonly conflicts: readonly LineageConflictEntry[];
  readonly lineageGemsUsed: readonly string[];
  readonly standardSupportsRepeatedAcrossGroupsAllowed: true;
}

export function stripTrailingSupportSuffix(lowerTrimmed: string): string {
  if (!lowerTrimmed.endsWith("support")) {
    return lowerTrimmed;
  }
  const before = lowerTrimmed.slice(0, lowerTrimmed.length - "support".length);
  const trimmedBefore = before.trimEnd();
  return trimmedBefore.length < before.length ? trimmedBefore : lowerTrimmed;
}

function isLineageGemRecord(
  gem: Readonly<Record<string, unknown>>,
  extraLineageNames?: ReadonlySet<string>,
): boolean {
  if (readBooleanOr(gem, "isLineage", false)) {
    return true;
  }
  const tags = readRecord(gem, "tags");
  if (tags.lineage === true) {
    return true;
  }
  const rawName = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim().toLowerCase();
  const stripped = stripTrailingSupportSuffix(rawName);
  return (
    KNOWN_LINEAGE_SUPPORTS.has(stripped) ||
    KNOWN_LINEAGE_SUPPORTS.has(rawName) ||
    (extraLineageNames?.has(stripped) ?? false)
  );
}

export function auditLineageSupportConflicts(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  options: { readonly extraLineageNames?: ReadonlySet<string> | undefined } = {},
): LineageSupportAudit {
  const lineageOccurrences = new Map<string, { displayName: string; groups: number[] }>();
  const conflicts: LineageConflictEntry[] = [];

  for (let gi = 0; gi < skillGroups.length; gi += 1) {
    const grp = skillGroups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupIdx = gi + 1;
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");

    const seenFamiliesInGroup = new Map<string, string[]>();

    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const displayName = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim();
      if (displayName.length === 0) {
        continue;
      }
      const normName = stripTrailingSupportSuffix(displayName.toLowerCase());

      if (isLineageGemRecord(gem, options.extraLineageNames)) {
        const rec = lineageOccurrences.get(normName) ?? { displayName, groups: [] };
        rec.groups.push(groupIdx);
        lineageOccurrences.set(normName, rec);
      }

      const fam = readStringOr(gem, "gemFamily").trim();
      if (fam.length > 0) {
        const list = seenFamiliesInGroup.get(fam) ?? [];
        list.push(displayName);
        seenFamiliesInGroup.set(fam, list);
      }
    }

    for (const [fam, names] of seenFamiliesInGroup.entries()) {
      if (names.length > 1) {
        conflicts.push({
          kind: "same_group_gem_family_conflict",
          severity: "warning",
          gemName: names.join(" / "),
          gemFamily: fam,
          groups: [groupIdx],
          message: `Skill group #${groupIdx} contains ${names.length} supports from the same gemFamily \`${fam}\` (${names.join(", ")}); PoE2 allows max 1 support per gemFamily per skill group.`,
        });
      }
    }
  }

  const lineageGemsUsed: string[] = [];
  for (const rec of lineageOccurrences.values()) {
    lineageGemsUsed.push(rec.displayName);
    if (rec.groups.length > 1) {
      const uniqueGroups = [...new Set(rec.groups)].sort((a, b) => a - b);
      conflicts.push({
        kind: "lineage_limit_1_conflict",
        severity: "critical",
        gemName: rec.displayName,
        groups: uniqueGroups,
        message: `Lineage Support \`${rec.displayName}\` (\`isLineage=true\`) is equipped ${rec.groups.length} times across skill group(s) ${uniqueGroups.map((g) => `#${g}`).join(", ")}; PoE2 enforces a strict 1-per-character limit on Lineage Supports.`,
      });
    }
  }

  lineageGemsUsed.sort((a, b) => a.localeCompare(b));
  return {
    conflicts,
    lineageGemsUsed,
    standardSupportsRepeatedAcrossGroupsAllowed: true,
  };
}
