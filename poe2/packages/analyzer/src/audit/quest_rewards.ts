// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp } from "@pob4agents/core";
import { getGameDataStore } from "@pob4agents/importers";
import { matchQuestRewardsFromStats, type QuestRewardSpecInput } from "@pob4agents/importers/pure";
import { loadQuestKeysFromLua, type QuestRewardKeys } from "@pob4agents/lua-bridge";
import { extractActiveCustomModLines, isCustomModCommentLine } from "../custom_mods.js";
import { readRecord } from "../worker_adapter.js";
import { extractConfigValuesFromSections } from "../xml_utils.js";

export type PermanentQuestCategory = "spirit" | "resistance" | "skill_points" | "life" | "choice";

export interface StructuredQuestRewardMetadata extends Omit<QuestRewardSpecInput, "configKey"> {
  readonly key?: string | undefined;
  readonly configKey?: string | null | undefined;
  readonly act: string;
  readonly actNumber?: number | null | undefined;
  readonly description?: string | undefined;
  readonly area: string;
  readonly info?: string | undefined;
  readonly type?: string | undefined;
  readonly questPoints?: number | undefined;
}

export interface CampaignQuestRewardSpec {
  readonly key: string;
  readonly act: string;
  readonly area: string;
  readonly label: string;
  readonly kind: "boolean" | "option";
  readonly category: PermanentQuestCategory;
  readonly stat?: string | undefined;
  readonly options?: readonly string[] | undefined;
  readonly spiritBonus?: number | undefined;
  readonly skillPointsBonus?: number | undefined;
  readonly resistBonus?: Readonly<Record<string, number>> | undefined;
  readonly statHintPatterns: readonly RegExp[];
}

export interface MissedQuestReward {
  readonly key: string;
  readonly act: string;
  readonly label: string;
  readonly kind: "boolean" | "option";
  readonly category: PermanentQuestCategory;
  readonly spiritBonus?: number | undefined;
  readonly skillPointsBonus?: number | undefined;
  readonly resistBonus?: Readonly<Record<string, number>> | undefined;
}

export interface CampaignQuestRewardsAudit {
  readonly source: "QuestRewards.lua" | "skipped";
  readonly skipped: boolean;
  readonly skipReason?: string | undefined;
  readonly checkedCount: number;
  readonly missedRewards: readonly MissedQuestReward[];
  readonly missingSpiritTotal: number;
  readonly missingSkillPointsTotal: number;
  readonly missingResists: Readonly<Record<string, number>>;
  readonly expectedQuestPointsFromLua?: number | undefined;
  readonly catalystJewelGuard: string;
}

export interface AuditQuestRewardsOptions {
  readonly engineDir?: string | undefined;
  readonly questMetadata?: readonly StructuredQuestRewardMetadata[] | undefined;
  readonly questKeysOverride?: QuestRewardKeys | undefined;
  readonly importedQuestStats?: readonly string[] | undefined;
  readonly expectedCampaignSkillPoints?: number | undefined;
  readonly reportedCampaignSkillPoints?: number | undefined;
}

const CATALYST_JEWEL_GUARD =
  "Breach Catalysts apply to jewellery (Rings/Amulets) only; never recommend Breach Catalysts on normal jewels.";

function exactLineRegex(text: string): RegExp {
  return new RegExp(`^\\s*${escapeRegExp(text.trim())}\\s*$`, "i");
}

function parseStructuredQuestSpec(meta: StructuredQuestRewardMetadata): CampaignQuestRewardSpec {
  const actLabel = (meta.description?.trim() || meta.act.trim() || "Campaign").trim();
  const area = meta.area.trim();
  const info = (meta.info?.trim() || meta.type?.trim() || "").trim();
  const statText = (meta.stat?.trim() || meta.reward?.trim() || "").trim();
  const options = meta.options ?? [];
  const kind: "boolean" | "option" =
    options.length > 0 || meta.hasOptions === true ? "option" : "boolean";
  const key = meta.key?.trim() || meta.configKey?.trim() || `quest${actLabel}${area}${info}`;

  let category: PermanentQuestCategory = kind === "option" ? "choice" : "life";
  let spiritBonus: number | undefined;
  let skillPointsBonus: number | undefined;
  let resistBonus: Record<string, number> | undefined;

  if (meta.questPoints !== undefined && meta.questPoints > 0) {
    category = "skill_points";
    skillPointsBonus = meta.questPoints;
  } else {
    const spMatch = /\+(\d+)\s+.*(?:passive\s+)?skill\s+point/i.exec(statText);
    const spiritMatch = /\+(\d+)\s+to\s+spirit/i.exec(statText);
    const allResMatch = /\+(\d+)%\s+to\s+all\s+elemental\s+resistances/i.exec(statText);
    const singleResMatch = /\+(\d+)%\s+to\s+(fire|cold|lightning|chaos)\s+resistance/i.exec(
      statText,
    );

    if (spMatch?.[1] !== undefined) {
      category = "skill_points";
      skillPointsBonus = Number.parseInt(spMatch[1], 10);
    } else if (spiritMatch?.[1] !== undefined) {
      category = "spirit";
      spiritBonus = Number.parseInt(spiritMatch[1], 10);
    } else if (allResMatch?.[1] !== undefined) {
      const amt = Number.parseInt(allResMatch[1], 10);
      category = "resistance";
      resistBonus = { Fire: amt, Cold: amt, Lightning: amt };
    } else if (singleResMatch?.[1] !== undefined && singleResMatch[2] !== undefined) {
      const amt = Number.parseInt(singleResMatch[1], 10);
      const el =
        singleResMatch[2].charAt(0).toUpperCase() + singleResMatch[2].slice(1).toLowerCase();
      category = "resistance";
      resistBonus = { [el]: amt };
    } else if (kind === "option") {
      category = "choice";
    } else if (/\blife\b/i.test(statText)) {
      category = "life";
    } else {
      category = "choice";
    }
  }

  // Anchored identity hints only: numeric stat/option lines are accounted for exclusively by
  // matchQuestRewardsFromStats() to avoid double-counting or substring collisions (e.g. 125% vs 25%).
  const statHintPatterns: RegExp[] = [];
  if (info.length > 0) {
    statHintPatterns.push(exactLineRegex(info));
  }
  statHintPatterns.push(exactLineRegex(key));

  const detailSuffix =
    statText.length > 0
      ? ` (${statText})`
      : options.length > 0
        ? ` (${options.length} choices)`
        : "";
  const label = `${actLabel} ${area}${info.length > 0 ? ` — ${info}` : ""}${detailSuffix}`.trim();

  return {
    key,
    act: actLabel,
    area,
    label,
    kind,
    category,
    ...(statText.length > 0 ? { stat: statText } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(spiritBonus !== undefined ? { spiritBonus } : {}),
    ...(skillPointsBonus !== undefined ? { skillPointsBonus } : {}),
    ...(resistBonus !== undefined ? { resistBonus } : {}),
    statHintPatterns,
  };
}

function classifyLegacyQuestKey(key: string, kind: "boolean" | "option"): CampaignQuestRewardSpec {
  const actMatch = /^quest(Act\s*\d+|Interlude\s*\d+|Epilog)/i.exec(key);
  const act = actMatch?.[1] ?? "Campaign";
  const category: PermanentQuestCategory = kind === "option" ? "choice" : "life";
  return {
    key,
    act,
    area: key,
    label: `${act}: ${key.replace(/^quest/, "")}`,
    kind,
    category,
    statHintPatterns: [exactLineRegex(key)],
  };
}

function resolveQuestSpecs(options: AuditQuestRewardsOptions): {
  readonly source: "QuestRewards.lua" | "skipped";
  readonly skipReason?: string | undefined;
  readonly specs: readonly CampaignQuestRewardSpec[];
  readonly expectedQuestPointsFromLua?: number | undefined;
} {
  let structured: readonly StructuredQuestRewardMetadata[] = [];
  if (options.questMetadata !== undefined && options.questMetadata.length > 0) {
    structured = options.questMetadata;
  } else if (options.engineDir !== undefined && options.engineDir.trim().length > 0) {
    try {
      const store = getGameDataStore({ engineDir: options.engineDir });
      const fromLua = store.getQuestRewards();
      if (fromLua.length > 0) {
        structured = fromLua;
      }
    } catch {
      structured = [];
    }
  }

  if (structured.length > 0) {
    const specs: CampaignQuestRewardSpec[] = [];
    let questPointsTotal = 0;

    for (const meta of structured) {
      if (meta.isPermanent === false) {
        continue;
      }
      const qp = meta.questPoints ?? 0;
      const tracksConfig =
        meta.useConfig !== false || (meta.key !== undefined && meta.key.trim().length > 0);
      if (meta.useConfig === false && qp > 0) {
        questPointsTotal += qp;
        continue;
      }
      if (!tracksConfig) {
        continue;
      }
      specs.push(parseStructuredQuestSpec(meta));
    }

    return {
      source: "QuestRewards.lua",
      specs,
      ...(questPointsTotal > 0 ? { expectedQuestPointsFromLua: questPointsTotal } : {}),
    };
  }

  const legacyKeys =
    options.questKeysOverride ??
    (options.engineDir !== undefined ? loadQuestKeysFromLua(options.engineDir) : null);
  if (
    legacyKeys !== null &&
    (legacyKeys.booleanKeys.length > 0 || legacyKeys.optionKeys.length > 0)
  ) {
    return {
      source: "QuestRewards.lua",
      specs: [
        ...legacyKeys.booleanKeys.map((k) => classifyLegacyQuestKey(k, "boolean")),
        ...legacyKeys.optionKeys.map((k) => classifyLegacyQuestKey(k, "option")),
      ],
    };
  }

  return {
    source: "skipped",
    skipReason:
      "Data/QuestRewards.lua is unavailable; skipped campaign quest reward audit to avoid stale hardcoded 0.x Interlude assumptions.",
    specs: [],
  };
}

export function auditCampaignQuestRewards(
  configPayload: Readonly<Record<string, unknown>>,
  options: AuditQuestRewardsOptions = {},
): CampaignQuestRewardsAudit {
  const resolved = resolveQuestSpecs(options);
  if (resolved.source === "skipped") {
    return {
      source: "skipped",
      skipped: true,
      ...(resolved.skipReason !== undefined ? { skipReason: resolved.skipReason } : {}),
      checkedCount: 0,
      missedRewards: [],
      missingSpiritTotal: 0,
      missingSkillPointsTotal: 0,
      missingResists: {},
      catalystJewelGuard: CATALYST_JEWEL_GUARD,
    };
  }

  const inputsMap = extractConfigValuesFromSections(configPayload);
  for (const [k, v] of Object.entries(readRecord(configPayload, "vars"))) {
    inputsMap.set(k, v);
  }
  for (const [k, v] of Object.entries(readRecord(configPayload, "inputs"))) {
    inputsMap.set(k, v);
  }

  const importedQuestLines = (options.importedQuestStats ?? [])
    .flatMap((raw) => raw.split(/\r?\n/))
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !isCustomModCommentLine(ln));
  const customModLines = extractActiveCustomModLines(configPayload, { inputsMap });

  const unsatisfiedSpecs: CampaignQuestRewardSpec[] = [];
  for (const spec of resolved.specs) {
    const val = inputsMap.get(spec.key);
    const satisfiedInConfig =
      spec.kind === "boolean"
        ? val === true
        : typeof val === "string" && val.trim().length > 0 && val.trim().toLowerCase() !== "none";
    if (!satisfiedInConfig) {
      unsatisfiedSpecs.push(spec);
    }
  }

  const toSpecInput = (spec: CampaignQuestRewardSpec) => {
    const fallbackStat = spec.stat?.trim() ?? "";
    const effectiveOptions =
      spec.options !== undefined && spec.options.length > 0
        ? spec.options
        : spec.kind === "option" && fallbackStat.length > 0
          ? [fallbackStat]
          : spec.options;
    return {
      configKey: spec.key,
      useConfig: true,
      isPermanent: true,
      stat: spec.stat,
      options: effectiveOptions,
      hasOptions: spec.kind === "option",
    };
  };
  const structuredSpecs = unsatisfiedSpecs.filter(
    (spec) => spec.stat !== undefined || (spec.options !== undefined && spec.options.length > 0),
  );

  // Layered attribution: solve importedQuestStats first so external customMods cannot cancel
  // negative tradeoffs (e.g. Qimah Option 7) to zero; then solve remaining quests via customMods.
  const aggregatedMatches = new Set<string>();
  const remainingLines: string[] = [];

  if (importedQuestLines.length > 0 && structuredSpecs.length > 0) {
    const pass1 = matchQuestRewardsFromStats(importedQuestLines, structuredSpecs.map(toSpecInput));
    for (const k of pass1.matchedKeys) aggregatedMatches.add(k);
    remainingLines.push(...pass1.remainingCustomMods);
  } else {
    remainingLines.push(...importedQuestLines);
  }

  const stillUnsatisfiedStructured = structuredSpecs.filter(
    (spec) => !aggregatedMatches.has(spec.key),
  );
  if (customModLines.length > 0 && stillUnsatisfiedStructured.length > 0) {
    const pass2 = matchQuestRewardsFromStats([], stillUnsatisfiedStructured.map(toSpecInput), {
      filteredCustomModLines: customModLines,
    });
    for (const k of pass2.matchedKeys) aggregatedMatches.add(k);
    remainingLines.push(...pass2.remainingCustomMods);
  } else {
    remainingLines.push(...customModLines);
  }
  const consumedRemaining = new Set<number>();

  const missedRewards: MissedQuestReward[] = [];
  let missingSpiritTotal = 0;
  let missingSkillPointsTotal = 0;
  const missingResists: Record<string, number> = {};

  for (const spec of unsatisfiedSpecs) {
    let satisfiedInImported = aggregatedMatches.has(spec.key);
    if (!satisfiedInImported && remainingLines.length > 0) {
      const hitIdx = remainingLines.findIndex(
        (ln, idx) =>
          !consumedRemaining.has(idx) && spec.statHintPatterns.some((pat) => pat.test(ln)),
      );
      if (hitIdx >= 0) {
        consumedRemaining.add(hitIdx);
        satisfiedInImported = true;
      }
    }

    if (!satisfiedInImported) {
      missedRewards.push({
        key: spec.key,
        act: spec.act,
        label: spec.label,
        kind: spec.kind,
        category: spec.category,
        ...(spec.spiritBonus !== undefined ? { spiritBonus: spec.spiritBonus } : {}),
        ...(spec.skillPointsBonus !== undefined ? { skillPointsBonus: spec.skillPointsBonus } : {}),
        ...(spec.resistBonus !== undefined ? { resistBonus: spec.resistBonus } : {}),
      });
      if (spec.spiritBonus !== undefined) missingSpiritTotal += spec.spiritBonus;
      if (spec.skillPointsBonus !== undefined) missingSkillPointsTotal += spec.skillPointsBonus;
      if (spec.resistBonus !== undefined) {
        for (const [el, amt] of Object.entries(spec.resistBonus)) {
          missingResists[el] = (missingResists[el] ?? 0) + amt;
        }
      }
    }
  }

  const expectedPoints = options.expectedCampaignSkillPoints ?? resolved.expectedQuestPointsFromLua;
  if (
    expectedPoints !== undefined &&
    options.reportedCampaignSkillPoints !== undefined &&
    options.reportedCampaignSkillPoints < expectedPoints
  ) {
    const deficit = expectedPoints - options.reportedCampaignSkillPoints;
    missingSkillPointsTotal += deficit;
    missedRewards.push({
      key: "campaign_passive_skill_points",
      act: "Campaign",
      label: `Campaign Permanent Skill Points (${options.reportedCampaignSkillPoints}/${expectedPoints}; missing ${deficit} point(s))`,
      kind: "boolean",
      category: "skill_points",
      skillPointsBonus: deficit,
    });
  }

  return {
    source: "QuestRewards.lua",
    skipped: false,
    checkedCount: resolved.specs.length,
    missedRewards,
    missingSpiritTotal,
    missingSkillPointsTotal,
    missingResists,
    ...(resolved.expectedQuestPointsFromLua !== undefined
      ? { expectedQuestPointsFromLua: resolved.expectedQuestPointsFromLua }
      : {}),
    catalystJewelGuard: CATALYST_JEWEL_GUARD,
  };
}
