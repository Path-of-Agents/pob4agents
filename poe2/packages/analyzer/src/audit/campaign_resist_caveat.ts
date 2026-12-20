// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoB2 ISS #2836 low-level campaign resistance penalty calibration caveat.
 *
 * When `charLevel < 65`, `resistancePenalty` is unset or still at endgame `-60`,
 * and elemental resistances appear uncapped, emits a structured calibration hint
 * so agents do not misdiagnose campaign builds as severely resist-starved.
 * Pure check over already-fetched config/audit data — NEVER reads `Client.txt`.
 */
import { isRecord, readStringOr } from "@pob4agents/core";
import type { CampaignResistCaveat, DiagnoseFinding, ResistanceAudit } from "@pob4agents/schema";
import { readRecordArray } from "../worker_adapter.js";

export type { CampaignResistCaveat };

export const CAMPAIGN_RESIST_MAX_LEVEL = 65;
export const ENDGAME_DEFAULT_RESIST_PENALTY = -60;

export interface CampaignResistCaveatInput {
  readonly charLevel?: number | undefined;
  readonly configPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly resAudit: ResistanceAudit;
}

function parseOptionalIntValue(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.trunc(val);
  }
  if (typeof val === "string" && /^-?\d+$/.test(val.trim())) {
    return Number.parseInt(val.trim(), 10);
  }
  return null;
}

function readPenaltyFromRecord(rec: unknown): number | null {
  if (!isRecord(rec)) return null;
  for (const [k, v] of Object.entries(rec)) {
    if (k.trim().toLowerCase() !== "resistancepenalty") continue;
    const parsed = parseOptionalIntValue(v);
    if (parsed !== null) return parsed;
  }
  return null;
}

export function readConfiguredResistancePenalty(
  configPayload: Readonly<Record<string, unknown>> | undefined,
): number | null {
  if (configPayload === undefined) return null;
  for (const section of readRecordArray(configPayload, "sections")) {
    for (const item of readRecordArray(section, "items")) {
      const varName = readStringOr(item, "var").trim().toLowerCase();
      if (varName !== "resistancepenalty") continue;
      const parsed = parseOptionalIntValue(item.value);
      if (parsed !== null) return parsed;
    }
  }
  const fromInputs = readPenaltyFromRecord(configPayload.inputs);
  if (fromInputs !== null) return fromInputs;
  return readPenaltyFromRecord(configPayload.vars);
}

export function evaluateCampaignResistCaveat(
  input: CampaignResistCaveatInput,
): CampaignResistCaveat | null {
  const { charLevel, configPayload, resAudit } = input;
  if (
    charLevel === undefined ||
    !Number.isFinite(charLevel) ||
    charLevel < 1 ||
    charLevel >= CAMPAIGN_RESIST_MAX_LEVEL
  ) {
    return null;
  }
  if (resAudit.allElementalCapped) {
    return null;
  }
  const configuredPenalty = readConfiguredResistancePenalty(configPayload);
  if (configuredPenalty !== null && configuredPenalty !== ENDGAME_DEFAULT_RESIST_PENALTY) {
    return null;
  }

  const uncappedElements: ("Fire" | "Cold" | "Lightning")[] = [];
  for (const elem of ["Fire", "Cold", "Lightning"] as const) {
    if (!resAudit.elements[elem].capped) {
      uncappedElements.push(elem);
    }
  }
  if (uncappedElements.length === 0) {
    return null;
  }

  const penaltyLabel =
    configuredPenalty === null ? "未显式设置（默认按终局 -60%）" : `${configuredPenalty}%`;
  const message = `当前角色等级 Lv.${Math.trunc(charLevel)}（<65 剧情开荒阶段），配置项 resistancePenalty=${penaltyLabel}，导致 ${uncappedElements.join("/")} 抗性按终局惩罚显示缺抗（ISS #2836）；请先按当前剧情章节校准 resistancePenalty（如 0 / -10 / -20 / -30 / -40 / -50）后再评估补抗缺口。`;

  const finding: DiagnoseFinding = {
    category: "campaign_resist_penalty_caveat",
    severity: "advisory",
    code: "POE2-CAMPAIGN-RESIST-PENALTY",
    message,
    details: {
      charLevel: Math.trunc(charLevel),
      configuredResistancePenalty: configuredPenalty,
      uncappedElements,
    },
  };

  return {
    triggered: true,
    charLevel: Math.trunc(charLevel),
    configuredResistancePenalty: configuredPenalty,
    uncappedElements,
    message,
    finding,
  };
}
