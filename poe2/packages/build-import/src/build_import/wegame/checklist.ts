// SPDX-License-Identifier: GPL-3.0-only

export interface WeGameCompletionChecklistItem {
  readonly id:
    | "campaign_spirit_100"
    | "weapon_set_skill_bindings"
    | "persistent_spirit_toggles"
    | "pale_sovereign_affinity_tags"
    | "ambiguous_cn_base_names";
  readonly status: "verify_required" | "detected";
  readonly title: string;
  readonly detail: string;
  readonly action: string;
}

export interface BuildWeGameChecklistInput {
  readonly level: number;
  readonly questModLines: readonly string[];
  readonly hasSwapWeaponOrTreeWs: boolean;
  readonly skillGroupsCount: number;
  readonly hasPaleSovereign: boolean;
  readonly fixedUniqueTagsRestored: number;
  readonly ambiguousCnBases?: readonly string[] | undefined;
}

const SPIRIT_QUEST_RE = /\+\d+\s+to\s+spirit|精魂/i;

/**
 * Build a structured actionable completion checklist of PoE2 fields that the CN WeGame API
 * omits or only partially exports so agents and players can complete imports in one shot.
 */
export function buildWeGameCompletionChecklist(
  input: BuildWeGameChecklistInput,
): readonly WeGameCompletionChecklistItem[] {
  const hasSpiritQuest = input.questModLines.some((ln) => SPIRIT_QUEST_RE.test(ln));
  const items: WeGameCompletionChecklistItem[] = [
    {
      id: "campaign_spirit_100",
      status: hasSpiritQuest ? "detected" : "verify_required",
      title: "Campaign +100 Spirit quest rewards",
      detail: hasSpiritQuest
        ? "Spirit quest reward entries were detected in WeGame quest_stats; verify total campaign Spirit equals +100 (Act 1 King in the Mists +30, Act 3 Ignagduk +30, Act 4/Interlude +40)."
        : `WeGame bundle for Lv${input.level} omitted or did not confirm campaign +100 Spirit quest rewards; missing campaign Spirit causes false Spirit deficits.`,
      action:
        "Run `pob2 diagnose --include spirit` to audit missing QuestRewards and apply via `pob2 what-if config` or tree quest nodes if absent.",
    },
    {
      id: "weapon_set_skill_bindings",
      status: "verify_required",
      title: "Active skill WS1/WS2/WS3 weapon-set bindings",
      detail: input.hasSwapWeaponOrTreeWs
        ? `WeGame API does not export per-skill WS1/WS2/WS3 weapon-set bindings (${input.skillGroupsCount} skill group(s) with swap weapons or multi-WS passive nodes detected).`
        : "WeGame API does not export per-skill WS1/WS2/WS3 weapon-set bindings.",
      action:
        "Inspect active skill bindings via `pob2 skills` and assign weapon-set flags (`set1`/`set2`/`set3`) before comparing swap DPS or Spirit.",
    },
    {
      id: "persistent_spirit_toggles",
      status: "verify_required",
      title: "Permanent Spirit buff / aura toggle states",
      detail:
        "WeGame API does not export on/off toggle states for persistent Spirit reservations (buffs, heralds, meta gems, permanent minions).",
      action:
        "Run `pob2 spirit` (or `pob2 diagnose --include spirit`) and disable inactive Spirit reservations via `pob2 what-if skill`.",
    },
  ];

  if (input.hasPaleSovereign) {
    items.push({
      id: "pale_sovereign_affinity_tags",
      status: "verify_required",
      title: "Pale Sovereign's Demand (苍白王谕) equipped-item {tags:...}",
      detail:
        input.fixedUniqueTagsRestored > 0
          ? `Deterministically restored {tags:...} on ${input.fixedUniqueTagsRestored} fixed unique mod line(s) from static game data; rare/magic item {tags:...} are omitted by WeGame API and intentionally not guessed.`
          : "WeGame API omits PoB2 {tags:...} metadata on equipped gear; rare/magic item tags are intentionally not guessed and may leave Affinity thresholds unsettled in PoB2 v0.28.1.",
      action:
        "Run `pob2 diagnose` to review `audit.affinityAudit` slot-tag matching and confirm protected Affinity slots before optimizing.",
    });
  }

  if (input.ambiguousCnBases !== undefined && input.ambiguousCnBases.length > 0) {
    items.push({
      id: "ambiguous_cn_base_names",
      status: "verify_required",
      title: "Ambiguous Chinese item base name(s)",
      detail: `WeGame payload lacked distinguishing base defense/requirement signals for homonym CN base(s): ${input.ambiguousCnBases.join("; ")}.`,
      action:
        "Inspect equipped base items via `pob2 items` and confirm the intended English PoE2 base before evaluating defenses or crafting legality.",
    });
  }

  return items;
}

export function formatWeGameChecklistMarkdown(
  checklist: readonly WeGameCompletionChecklistItem[],
): readonly string[] {
  if (checklist.length === 0) {
    return [];
  }
  const lines: string[] = ["WeGame Import Completion Checklist:"];
  for (const item of checklist) {
    const tag = item.status === "detected" ? "[CHECK]" : "[TODO]";
    lines.push(`- ${tag} ${item.title}: ${item.detail} -> ${item.action}`);
  }
  return lines;
}
