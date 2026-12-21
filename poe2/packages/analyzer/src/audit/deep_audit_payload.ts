// SPDX-License-Identifier: GPL-3.0-only

import type { ResOverrideScanResult } from "@pob4agents/build-import/pure";
import { GAME_ID } from "@pob4agents/core";
import type {
  AffinityAuditResult,
  DarknessRageAuditResult,
  DiagnoseCookbookNote,
  DiagnoseFinding,
  EnemyEleResistsContext,
  EngineDiagnostics,
  RedTextGateSummary,
  ResistanceAudit,
  SquireSummary,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import type { TreeHealthHints } from "@pob4agents/solvers";
import type { VersionStampMeta } from "../version_stamp.js";
import { readOptionalRecord, readRecord, readRecordArray } from "../worker_adapter.js";
import {
  type CalcConfidenceLevel,
  computeCalcConfidence,
  type PartialCalcSummary,
} from "./calc_confidence.js";
import {
  type CampaignResistCaveat,
  evaluateCampaignResistCaveat,
} from "./campaign_resist_caveat.js";
import type { CampaignQuestRewardsAudit, LineageSupportAudit } from "./l2_quest_lineage.js";
import type {
  IncursionLimbsAudit,
  ManaSustainabilityAudit,
  QualityBreakpointsAudit,
} from "./mana_limbs.js";
import type { DirtyConfigAudit, PaddingEhpSupportWarning } from "./rules.js";

export interface DeepAuditResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly redTextGate: RedTextGateSummary;
  readonly calcConfidence?: CalcConfidenceLevel | undefined;
  readonly partialCalc?: PartialCalcSummary | undefined;
  readonly dehydration: Readonly<Record<string, unknown>>;
  readonly conversion: Readonly<Record<string, unknown>>;
  readonly tabulateAttribution: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly armour: Readonly<Record<string, unknown>>;
  readonly deflection: Readonly<Record<string, unknown>>;
  readonly block: Readonly<Record<string, unknown>>;
  readonly esChaosCi: Readonly<Record<string, unknown>>;
  readonly pinnacleBuildup: Readonly<Record<string, unknown>>;
  readonly crossbow: Readonly<Record<string, unknown>> | null;
  readonly spirit: Readonly<Record<string, unknown>>;
  readonly charmBloat: Readonly<Record<string, unknown>>;
  readonly bondedRunes: Readonly<Record<string, unknown>>;
  readonly weaponSetSwapAudit: Readonly<Record<string, unknown>>;
  readonly enemyEleResists?: EnemyEleResistsContext | undefined;
  readonly resistances: ResistanceAudit;
  readonly resOverride: ResOverrideScanResult;
  readonly campaignResistCaveat?: CampaignResistCaveat | undefined;
  readonly unsupportedMods: UnsupportedModsAudit;
  readonly cookbookNotes: readonly DiagnoseCookbookNote[];
  readonly dirtyConfig: DirtyConfigAudit;
  readonly paddingEhpSupports: readonly PaddingEhpSupportWarning[];
  readonly questRewards: CampaignQuestRewardsAudit;
  readonly lineageSupports: LineageSupportAudit;
  readonly manaSustainability: ManaSustainabilityAudit;
  readonly qualityBreakpoints: QualityBreakpointsAudit;
  readonly incursionLimbs: IncursionLimbsAudit;
  readonly engineDiagnostics: EngineDiagnostics;
  readonly findings: readonly DiagnoseFinding[];
  readonly warnings: readonly string[];
  readonly affinityAudit?: AffinityAuditResult | undefined;
  readonly darknessRageAudit?: DarknessRageAuditResult | undefined;
  readonly treeHealthHints?: TreeHealthHints | undefined;
  readonly squire?: SquireSummary | undefined;
}

export interface DeepAuditBasePayloadInput {
  readonly probe: Readonly<Record<string, unknown>>;
  readonly dehydration: Readonly<Record<string, unknown>>;
  readonly enemyEleResists: EnemyEleResistsContext | null;
  readonly resAudit: ResistanceAudit;
  readonly resOverride: ResOverrideScanResult;
  readonly unsupportedMods: UnsupportedModsAudit;
  readonly cookbookNotes: readonly DiagnoseCookbookNote[];
  readonly dirtyConfig: DirtyConfigAudit;
  readonly paddingEhpSupports: readonly PaddingEhpSupportWarning[];
  readonly questRewards: CampaignQuestRewardsAudit;
  readonly lineageSupports: LineageSupportAudit;
  readonly manaSustainability: ManaSustainabilityAudit;
  readonly qualityBreakpoints: QualityBreakpointsAudit;
  readonly incursionLimbs: IncursionLimbsAudit;
  readonly diag: EngineDiagnostics;
  readonly findings: readonly DiagnoseFinding[];
  readonly warnings: readonly string[];
  readonly affinityAudit: AffinityAuditResult | null;
  readonly darknessRageAudit: DarknessRageAuditResult | null;
  readonly treeHealthHints: TreeHealthHints;
  readonly squire: SquireSummary | undefined;
  readonly charLevel?: number | undefined;
  readonly configPayload?: Readonly<Record<string, unknown>> | undefined;
}

export function assembleDeepAuditBasePayload(
  input: DeepAuditBasePayloadInput,
): Omit<DeepAuditResult, keyof VersionStampMeta> {
  const { calcConfidence, partialCalc } = computeCalcConfidence({
    unsupportedMods: input.unsupportedMods,
    squire: input.squire,
    diag: input.diag,
    warnings: input.warnings,
  });
  const campaignResistCaveat = evaluateCampaignResistCaveat({
    charLevel: input.charLevel,
    configPayload: input.configPayload,
    resAudit: input.resAudit,
  });
  const findings =
    campaignResistCaveat !== null
      ? [...input.findings, campaignResistCaveat.finding]
      : input.findings;

  return {
    ok: true as const,
    game: GAME_ID,
    redTextGate: input.unsupportedMods.gate,
    calcConfidence,
    partialCalc,
    dehydration: input.dehydration,
    conversion: readRecord(input.probe, "conversion"),
    tabulateAttribution: readRecordArray(input.probe, "tabulateAttribution"),
    armour: readRecord(input.probe, "armour"),
    deflection: readRecord(input.probe, "deflection"),
    block: readRecord(input.probe, "block"),
    esChaosCi: readRecord(input.probe, "esChaosCi"),
    pinnacleBuildup: readRecord(input.probe, "pinnacleBuildup"),
    crossbow: readOptionalRecord(input.probe, "crossbow") ?? null,
    spirit: readRecord(input.probe, "spirit"),
    charmBloat: readRecord(input.probe, "charmBloat"),
    bondedRunes: readRecord(input.probe, "bondedRunes"),
    weaponSetSwapAudit: readRecord(input.probe, "weaponSetSwapAudit"),
    ...(input.enemyEleResists !== null ? { enemyEleResists: input.enemyEleResists } : {}),
    resistances: input.resAudit,
    resOverride: input.resOverride,
    ...(campaignResistCaveat !== null ? { campaignResistCaveat } : {}),
    unsupportedMods: input.unsupportedMods,
    cookbookNotes: input.cookbookNotes,
    dirtyConfig: input.dirtyConfig,
    paddingEhpSupports: input.paddingEhpSupports,
    questRewards: input.questRewards,
    lineageSupports: input.lineageSupports,
    manaSustainability: input.manaSustainability,
    qualityBreakpoints: input.qualityBreakpoints,
    incursionLimbs: input.incursionLimbs,
    engineDiagnostics: input.diag,
    findings,
    warnings: input.warnings,
    ...(input.affinityAudit !== null ? { affinityAudit: input.affinityAudit } : {}),
    ...(input.darknessRageAudit !== null ? { darknessRageAudit: input.darknessRageAudit } : {}),
    ...(input.treeHealthHints.hasIssues ? { treeHealthHints: input.treeHealthHints } : {}),
    ...(input.squire !== undefined ? { squire: input.squire } : {}),
  };
}
