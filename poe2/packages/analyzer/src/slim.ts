// SPDX-License-Identifier: GPL-3.0-only
import type { DeepAuditResult } from "./audit/deep_audit_payload.js";
import { hasEngineDiagnosticIssues } from "./inspect_slim.js";
import {
  hasActiveEnemyEleResists,
  slimDehydrationRecord,
  slimDiagnoseFindings,
  slimEsChaosCiRecord,
  slimManaSustainabilityAudit,
  slimQuestRewardsAudit,
  slimUnsupportedModsAudit,
  slimWeaponSetSwapAuditRecord,
} from "./output_slim.js";

export const AUDIT_SUGGESTED_FIELDS: readonly string[] = [
  "redTextGate",
  "findings",
  "resistances",
  "dehydration",
  "unsupportedMods",
  "warnings",
] as const;

export function slimStandaloneAuditResult(
  audit: DeepAuditResult,
  options: { readonly full: boolean; readonly allRed: boolean },
): Record<string, unknown> {
  if (options.full) {
    return Object.fromEntries(Object.entries(audit));
  }
  const unsup = slimUnsupportedModsAudit(audit.unsupportedMods, {
    full: false,
    allRed: options.allRed,
  });
  const quest = slimQuestRewardsAudit(audit.questRewards, false);
  const mana = slimManaSustainabilityAudit(audit.manaSustainability, false);
  const findingsSlim = slimDiagnoseFindings(audit.findings, false);
  const truncatedCount =
    unsup.truncated + quest.truncated + mana.truncated + findingsSlim.truncated;

  const {
    ok,
    game,
    redTextGate,
    tabulateAttribution: _tabAttr,
    crossbow: _xbow,
    charmBloat: _charmBloat,
    bondedRunes: _bondedRunes,
    pinnacleBuildup: _pinBuildup,
    armour: _armour,
    deflection: _deflection,
    block: _block,
    conversion: _conversion,
    engineDiagnostics: rawEngineDiag,
    partialCalc: rawPartialCalc,
    enemyEleResists: rawEnemyEleResists,
    ...restAudit
  } = audit;

  return {
    ok,
    game,
    redTextGate,
    ...restAudit,
    ...(rawPartialCalc?.isPartial ? { partialCalc: rawPartialCalc } : {}),
    esChaosCi: slimEsChaosCiRecord(audit.esChaosCi),
    dehydration: slimDehydrationRecord(audit.dehydration),
    weaponSetSwapAudit: slimWeaponSetSwapAuditRecord(audit.weaponSetSwapAudit),
    ...(hasActiveEnemyEleResists(rawEnemyEleResists)
      ? { enemyEleResists: rawEnemyEleResists }
      : {}),
    unsupportedMods: unsup.audit,
    questRewards: quest.questRewards,
    manaSustainability: mana.manaSustainability,
    ...(hasEngineDiagnosticIssues(rawEngineDiag) ? { engineDiagnostics: rawEngineDiag } : {}),
    findings: findingsSlim.findings,
    ...(truncatedCount > 0 ? { truncatedCount, suggestedFields: AUDIT_SUGGESTED_FIELDS } : {}),
  };
}
