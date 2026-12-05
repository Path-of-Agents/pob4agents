// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp, readStringOr } from "@pob4agents/core";
import { getGameDataStore } from "@pob4agents/importers";
import { matchQuestRewardsFromStats } from "@pob4agents/importers/pure";
import { loadQuestKeysFromLua, type QuestRewardKeys } from "@pob4agents/lua-bridge";
import { readRecord, readRecordArray } from "../worker_adapter.js";
import { extractConfigValuesFromSections } from "../xml_utils.js";

export type PermanentQuestCategory = "spirit" | "resistance" | "skill_points" | "life" | "choice";

export interface StructuredQuestRewardMetadata {
  readonly key?: string | undefined;
  readonly configKey?: string | null | undefined;
  readonly act: string;
  readonly actNumber?: number | null | undefined;
  readonly description?: string | undefined;
  readonly area: string;
  readonly info?: string | undefined;
  readonly type?: string | undefined;
  readonly stat?: string | undefined;
  readonly reward?: string | undefined;
  readonly questPoints?: number | undefined;
  readonly options?: readonly string[] | undefined;
  readonly hasOptions?: boolean | undefined;
  readonly useConfig?: boolean | undefined;
  readonly isPermanent?: boolean | undefined;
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

  const statHintPatterns: RegExp[] = [];
  if (info.length > 0) {
    statHintPatterns.push(new RegExp(escapeRegExp(info), "i"));
  }
  if (statText.length > 0) {
    statHintPatterns.push(new RegExp(escapeRegExp(statText), "i"));
  }
  for (const opt of options) {
    const firstLine = (opt.split(/\r?\n/)[0] ?? "").trim();
    if (firstLine.length > 0) {
      statHintPatterns.push(new RegExp(escapeRegExp(firstLine), "i"));
    }
  }
  if (statHintPatterns.length === 0) {
    statHintPatterns.push(new RegExp(escapeRegExp(key), "i"));
  }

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
    statHintPatterns: [new RegExp(escapeRegExp(key), "i")],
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

function extractCustomModLines(
  configPayload: Readonly<Record<string, unknown>>,
  inputsMap: ReadonlyMap<string, unknown>,
): string[] {
  const chunks: string[] = [];
  const rawTop = configPayload.customMods;
  if (typeof rawTop === "string" && rawTop.trim().length > 0) {
    chunks.push(rawTop);
  } else if (Array.isArray(rawTop)) {
    for (const blk of readRecordArray(configPayload, "customMods")) {
      if (blk.enabled === false) {
        continue;
      }
      const txt = readStringOr(blk, "text");
      if (txt.trim().length > 0) {
        chunks.push(txt);
      }
    }
  }
  const fromInput = inputsMap.get("customMods");
  if (typeof fromInput === "string" && fromInput.trim().length > 0 && chunks.length === 0) {
    chunks.push(fromInput);
  }
  const lines: string[] = [];
  for (const chunk of chunks) {
    for (const ln of chunk.split(/\r?\n/)) {
      const trimmed = ln.trim();
      if (trimmed.length > 0) {
        lines.push(trimmed);
      }
    }
  }
  return lines;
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
  const importedLines = [
    ...(options.importedQuestStats ?? []),
    ...extractCustomModLines(configPayload, inputsMap),
  ];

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

  const aggregatedMatches =
    importedLines.length > 0 && unsatisfiedSpecs.length > 0
      ? matchQuestRewardsFromStats(
          importedLines,
          unsatisfiedSpecs.map((spec) => ({
            configKey: spec.key,
            useConfig: true,
            isPermanent: true,
            stat: spec.stat,
            options: spec.options,
            hasOptions: spec.kind === "option",
          })),
        ).matchedKeys
      : new Set<string>();

  const missedRewards: MissedQuestReward[] = [];
  let missingSpiritTotal = 0;
  let missingSkillPointsTotal = 0;
  const missingResists: Record<string, number> = {};

  for (const spec of unsatisfiedSpecs) {
    const satisfiedInImported =
      aggregatedMatches.has(spec.key) ||
      (importedLines.length > 0 &&
        spec.statHintPatterns.some((pat) => importedLines.some((ln) => pat.test(ln))));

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
