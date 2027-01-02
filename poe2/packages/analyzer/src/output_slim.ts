// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey, isRecord, ownValue } from "@pob4agents/core";
import type { DigestDiff } from "@pob4agents/lua-bridge";
import type {
  CampaignQuestRewardsAudit,
  DiagnoseFinding,
  MissedQuestReward,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import type { DeepAuditResult } from "./audit/deep_audit_payload.js";
import type { ManaSustainabilityAudit } from "./audit/mana_limbs.js";
import type { BuildSummaryResult } from "./inspect.js";

export const DEFAULT_IMPACTFUL_RED_TEXT_CAP = 8;
export const DEFAULT_MISSED_QUEST_CAP = 1;
export const DEFAULT_DIAGNOSE_FINDINGS_CAP = 12;
export const DEFAULT_DIAGNOSE_NOTES_MAX_CHARS = 1024;
export const DEFAULT_TREE_OVERRIDES_CAP = 15;
export const DEFAULT_WHAT_IF_DELTAS_CAP = 12;
export const DEFAULT_WHAT_IF_VARIANT_DELTAS_CAP = 6;

export interface DiagnoseNotesPayload {
  readonly text: string;
  readonly preview: string;
  readonly lineCount: number;
  readonly rawLength: number;
  readonly hasNotes: boolean;
  readonly truncated?: boolean | undefined;
}

export const DIAGNOSE_SUGGESTED_FIELDS: readonly string[] = [
  "summary",
  "findings",
  "audit.resistances",
  "audit.dehydration",
  "audit.unsupportedMods",
] as const;

export const TREE_INSPECT_SUGGESTED_FIELDS: readonly string[] = [
  "points",
  "ascendancyNotables",
  "keystones",
  "allocatedNodes",
  "weaponSetState",
] as const;

export const WHAT_IF_SUGGESTED_FIELDS: readonly string[] = [
  "ops",
  "delta",
  "before",
  "after",
  "warnings",
] as const;

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  critical: 0,
  warning: 1,
  advisory: 2,
  info: 3,
};

const QUEST_CATEGORY_RANK: Readonly<Record<string, number>> = {
  skill_points: 0,
  spirit: 1,
  resistance: 2,
  life: 3,
  choice: 4,
};

const PRIORITY_DELTA_STATS: Readonly<Record<string, number>> = {
  FullDPS: 0,
  CombinedDPS: 1,
  TotalDPS: 2,
  TotalDotDPS: 3,
  MinionCombinedDPS: 4,
  TotalEHP: 5,
  Life: 6,
  EnergyShield: 7,
  Mana: 8,
  Spirit: 9,
  SpiritUnreserved: 10,
  PhysicalMaximumHitTaken: 11,
  FireMaximumHitTaken: 12,
  ColdMaximumHitTaken: 13,
  LightningMaximumHitTaken: 14,
  ChaosMaximumHitTaken: 15,
  FireResist: 16,
  ColdResist: 17,
  LightningResist: 18,
  ChaosResist: 19,
};

export function slimUnsupportedModsAudit(
  audit: UnsupportedModsAudit,
  options: { readonly full?: boolean | undefined; readonly allRed?: boolean | undefined } = {},
): { readonly audit: UnsupportedModsAudit; readonly truncated: number } {
  if (options.full === true || options.allRed === true) {
    return { audit, truncated: 0 };
  }
  if (audit.impactful.length <= DEFAULT_IMPACTFUL_RED_TEXT_CAP) {
    return { audit, truncated: 0 };
  }
  const truncated = audit.impactful.length - DEFAULT_IMPACTFUL_RED_TEXT_CAP;
  return {
    audit: {
      ...audit,
      impactful: audit.impactful.slice(0, DEFAULT_IMPACTFUL_RED_TEXT_CAP),
      truncatedCount: truncated,
    },
    truncated,
  };
}

export function slimQuestRewardsAudit(
  quest: CampaignQuestRewardsAudit,
  full = false,
): { readonly questRewards: CampaignQuestRewardsAudit; readonly truncated: number } {
  if (full) {
    return { questRewards: quest, truncated: 0 };
  }
  const ranked: MissedQuestReward[] = [...quest.missedRewards].sort((a, b) => {
    const ra = ownValue(QUEST_CATEGORY_RANK, a.category) ?? 9;
    const rb = ownValue(QUEST_CATEGORY_RANK, b.category) ?? 9;
    if (ra !== rb) return ra - rb;
    return a.key.localeCompare(b.key);
  });
  const missedKept = ranked.slice(0, DEFAULT_MISSED_QUEST_CAP);
  const missedTrunc = Math.max(0, ranked.length - missedKept.length);
  const logbookTrunc = quest.missedLogbookBoons?.length ?? 0;
  const totalTrunc = missedTrunc + logbookTrunc;
  if (totalTrunc === 0) {
    return { questRewards: quest, truncated: 0 };
  }
  const { missedLogbookBoons: _omitLogbook, ...questRest } = quest;
  return {
    questRewards: {
      ...questRest,
      missedRewards: missedKept,
      truncatedCount: totalTrunc,
    },
    truncated: totalTrunc,
  };
}

export function slimManaSustainabilityAudit(
  mana: ManaSustainabilityAudit,
  full = false,
): {
  readonly manaSustainability: ManaSustainabilityAudit & {
    readonly truncatedCount?: number | undefined;
  };
  readonly truncated: number;
} {
  if (full || mana.curve.length <= 1) {
    return { manaSustainability: mana, truncated: 0 };
  }
  const preferredDelta = mana.firstOomLevelDelta ?? 0;
  const preferred =
    mana.curve.find((pt) => pt.levelDelta === preferredDelta) ??
    mana.curve.find((pt) => pt.levelDelta === 0) ??
    mana.curve[0];
  const effective = preferred !== undefined ? [preferred] : [];
  const truncated = Math.max(0, mana.curve.length - effective.length);
  return {
    manaSustainability: {
      ...mana,
      curve: effective,
      ...(truncated > 0 ? { truncatedCount: truncated } : {}),
    },
    truncated,
  };
}

function compactFindingDetails(
  details: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (isPrototypePollutionKey(k)) continue;
    if (Array.isArray(v)) {
      const hasObjectItems = v.some((item) => isRecord(item));
      if (hasObjectItems && v.length > 0) {
        Object.defineProperty(out, `${k}Count`, {
          value: v.length,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      if (v.length > 3) {
        Object.defineProperty(out, k, {
          value: v.slice(0, 3),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        Object.defineProperty(out, `${k}Truncated`, {
          value: v.length - 3,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
    }
    if (isRecord(v) && Buffer.byteLength(JSON.stringify(v), "utf8") > 160) {
      continue;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function slimDiagnoseNotes(
  notes: DiagnoseNotesPayload,
  full = false,
): { readonly notes: DiagnoseNotesPayload; readonly truncated: number } {
  if (full) {
    return { notes, truncated: 0 };
  }
  const codepoints = Array.from(notes.text);
  if (codepoints.length <= DEFAULT_DIAGNOSE_NOTES_MAX_CHARS) {
    return { notes, truncated: 0 };
  }
  const capped = `${codepoints.slice(0, DEFAULT_DIAGNOSE_NOTES_MAX_CHARS - 3).join("")}...`;
  return {
    notes: {
      ...notes,
      text: capped,
      truncated: true,
    },
    truncated: 1,
  };
}

export function slimDiagnoseFindings(
  findings: readonly DiagnoseFinding[],
  full = false,
): { readonly findings: readonly DiagnoseFinding[]; readonly truncated: number } {
  if (full) {
    return { findings, truncated: 0 };
  }
  const sorted = [...findings].sort(
    (a, b) =>
      (ownValue(SEVERITY_RANK, a.severity) ?? 9) - (ownValue(SEVERITY_RANK, b.severity) ?? 9),
  );
  const capped = sorted.slice(0, DEFAULT_DIAGNOSE_FINDINGS_CAP);
  const truncated = Math.max(0, sorted.length - capped.length);
  const slimmed = capped.map((f): DiagnoseFinding => {
    if (f.details === undefined) {
      return f;
    }
    const compact = compactFindingDetails(f.details);
    if (Object.keys(compact).length === 0) {
      const { details: _omitted, ...rest } = f;
      return rest;
    }
    return { ...f, details: compact };
  });
  return { findings: slimmed, truncated };
}

function stripIconField(val: unknown): unknown {
  if (!isRecord(val)) {
    return val;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "icon" || isPrototypePollutionKey(k)) {
      continue;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function slimTreeOverrides(
  overrides: Readonly<Record<string, unknown>>,
  allocatedNodes: readonly number[],
  full = false,
): {
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly overridesTotal: number;
  readonly truncatedCount: number;
} {
  const entries = Object.entries(overrides);
  const overridesTotal = entries.length;
  if (full || overridesTotal === 0) {
    return { overrides, overridesTotal, truncatedCount: 0 };
  }
  const allocSet = new Set<string>(allocatedNodes.map((id) => String(id)));
  const allocatedEntries = entries.filter(([id]) => allocSet.has(id));
  const kept = allocatedEntries.slice(0, DEFAULT_TREE_OVERRIDES_CAP);
  const out: Record<string, unknown> = {};
  for (const [k, v] of kept) {
    if (isPrototypePollutionKey(k)) {
      continue;
    }
    Object.defineProperty(out, k, {
      value: stripIconField(v),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  const truncatedCount = Math.max(0, overridesTotal - kept.length);
  return { overrides: out, overridesTotal, truncatedCount };
}

type StatDeltaRow = DigestDiff["deltas"][number];

function prioritizeDeltaRows(rows: readonly StatDeltaRow[], cap: number): readonly StatDeltaRow[] {
  if (rows.length <= cap) {
    return rows;
  }
  return [...rows]
    .sort((a, b) => {
      const ra = ownValue(PRIORITY_DELTA_STATS, a.stat) ?? 99;
      const rb = ownValue(PRIORITY_DELTA_STATS, b.stat) ?? 99;
      if (ra !== rb) return ra - rb;
      const pctA = Math.abs(a.pct ?? 0);
      const pctB = Math.abs(b.pct ?? 0);
      if (pctB !== pctA) return pctB - pctA;
      return a.stat.localeCompare(b.stat);
    })
    .slice(0, cap);
}

export function slimWhatIfDiff(
  diff: DigestDiff,
  full = false,
  cap = DEFAULT_WHAT_IF_DELTAS_CAP,
): { readonly diff: DigestDiff; readonly truncated: number } {
  if (full || diff.deltas.length <= cap) {
    return { diff, truncated: 0 };
  }
  const deltas = prioritizeDeltaRows(diff.deltas, cap);
  return {
    diff: {
      ...diff,
      deltas,
    },
    truncated: diff.deltas.length - deltas.length,
  };
}

export type SlimmedDiagnoseAudit = Omit<
  DeepAuditResult,
  | "ok"
  | "game"
  | "pob2Version"
  | "gamePatch"
  | "versionStamp"
  | "findings"
  | "engineDiagnostics"
  | "cookbookNotes"
  | "tabulateAttribution"
  | "crossbow"
  | "charmBloat"
  | "bondedRunes"
  | "pinnacleBuildup"
  | "armour"
  | "deflection"
  | "block"
  | "conversion"
> & {
  readonly ok?: true | undefined;
  readonly game?: "poe2" | undefined;
  readonly pob2Version?: string | undefined;
  readonly gamePatch?: string | undefined;
  readonly versionStamp?: DeepAuditResult["versionStamp"] | undefined;
  readonly findings?: DeepAuditResult["findings"] | undefined;
  readonly engineDiagnostics?: DeepAuditResult["engineDiagnostics"] | undefined;
  readonly cookbookNotes?: DeepAuditResult["cookbookNotes"] | undefined;
  readonly tabulateAttribution?: DeepAuditResult["tabulateAttribution"] | undefined;
  readonly crossbow?: DeepAuditResult["crossbow"] | undefined;
  readonly charmBloat?: DeepAuditResult["charmBloat"] | undefined;
  readonly bondedRunes?: DeepAuditResult["bondedRunes"] | undefined;
  readonly pinnacleBuildup?: DeepAuditResult["pinnacleBuildup"] | undefined;
  readonly armour?: DeepAuditResult["armour"] | undefined;
  readonly deflection?: DeepAuditResult["deflection"] | undefined;
  readonly block?: DeepAuditResult["block"] | undefined;
  readonly conversion?: DeepAuditResult["conversion"] | undefined;
};

export function hasActiveEnemyEleResists(enemyRes: DeepAuditResult["enemyEleResists"]): boolean {
  if (enemyRes === undefined) return false;
  return (
    enemyRes.hasInversion ||
    enemyRes.activeExposureSources.length > 0 ||
    enemyRes.activeCurseSources.length > 0 ||
    enemyRes.elementalPenetration > 0 ||
    enemyRes.penetration.Fire > 0 ||
    enemyRes.penetration.Cold > 0 ||
    enemyRes.penetration.Lightning > 0
  );
}

export function slimWeaponSetSwapAuditRecord(
  raw: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const ws2Empty = raw.ws2Empty === true && raw.ws3Populated !== true;
  const hasSwapRisk =
    !ws2Empty &&
    (raw.hasSwapSpiritDrop === true ||
      raw.hasSwapAttrRedText === true ||
      raw.introducesNewAttrDeficit === true ||
      raw.introducesSpiritDeficit === true ||
      raw.disablesAuraOnSwap === true);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPrototypePollutionKey(k)) continue;
    if (!hasSwapRisk && (k === "ws1" || k === "ws2" || k === "ws3")) {
      continue;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function slimDiagnoseSummary(summary: BuildSummaryResult, full = false): BuildSummaryResult {
  if (full) {
    return summary;
  }
  const dedupCore: Record<string, number | string | null> = {};
  for (const [k, v] of Object.entries(summary.coreStats)) {
    if (isPrototypePollutionKey(k)) continue;
    if (
      k === "ChaosMaximumHitTaken" ||
      (!Object.hasOwn(summary.offence, k) && !Object.hasOwn(summary.defence, k)) ||
      k.includes("Nightguard")
    ) {
      dedupCore[k] = v;
    }
  }
  const { weaponSetState: _omitWs, ...restSummary } = summary;
  return {
    ...restSummary,
    coreStats: dedupCore,
  };
}

export function slimEsChaosCiRecord(
  raw: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (raw.isCI === true || raw.chaosImmune === true) {
    return raw;
  }
  const out: Record<string, unknown> = { isCI: false, chaosImmune: false };
  if (typeof raw.energyShield === "number" && raw.energyShield > 0) {
    out.energyShield = raw.energyShield;
  }
  if (typeof raw.chaosResist === "number") {
    out.chaosResist = raw.chaosResist;
  }
  return out;
}

export function slimDehydrationRecord(
  raw: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPrototypePollutionKey(k)) continue;
    if (k === "scenarios" && isRecord(v)) {
      const compactScenarios: Record<string, unknown> = {};
      if (Object.hasOwn(v, "asLoaded")) compactScenarios.asLoaded = v.asLoaded;
      if (Object.hasOwn(v, "SameEnemySustained")) {
        compactScenarios.SameEnemySustained = v.SameEnemySustained;
      }
      if (Object.hasOwn(v, "PinnacleSustained")) {
        compactScenarios.PinnacleSustained = v.PinnacleSustained;
      }
      if (Object.hasOwn(v, "fullBuffedCeiling")) {
        compactScenarios.fullBuffedCeiling = v.fullBuffedCeiling;
      }
      out.scenarios = compactScenarios;
      continue;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function slimDiagnoseAuditBundle(
  audit: DeepAuditResult,
  options: { readonly full?: boolean | undefined; readonly allRed?: boolean | undefined } = {},
): {
  readonly audit: SlimmedDiagnoseAudit;
  readonly findings: readonly DiagnoseFinding[];
  readonly truncatedCount: number;
} {
  if (options.full === true) {
    return { audit, findings: audit.findings, truncatedCount: 0 };
  }
  const unsupSlim = slimUnsupportedModsAudit(audit.unsupportedMods, {
    full: false,
    allRed: options.allRed,
  });
  const questSlim = slimQuestRewardsAudit(audit.questRewards, false);
  const manaSlim = slimManaSustainabilityAudit(audit.manaSustainability, false);
  const findingsSlim = slimDiagnoseFindings(audit.findings, false);
  const truncatedCount =
    unsupSlim.truncated + questSlim.truncated + manaSlim.truncated + findingsSlim.truncated;

  const {
    ok: _dupOk,
    game: _dupGame,
    pob2Version: _dupVer,
    gamePatch: _dupPatch,
    versionStamp: _dupStamp,
    findings: _dupFindings,
    engineDiagnostics: _dupEngineDiagnostics,
    cookbookNotes: _dupCookbookNotes,
    treeHealthHints: _dupTreeHints,
    tabulateAttribution: _tabAttr,
    crossbow: _xbow,
    charmBloat: _charmBloat,
    bondedRunes: _bondedRunes,
    pinnacleBuildup: _pinBuildup,
    armour: _armour,
    deflection: _deflection,
    block: _block,
    conversion: _conversion,
    enemyEleResists: rawEnemyEleResists,
    partialCalc: rawPartialCalc,
    ...slimAuditBase
  } = audit;

  return {
    audit: {
      ...slimAuditBase,
      ...(rawPartialCalc?.isPartial ? { partialCalc: rawPartialCalc } : {}),
      esChaosCi: slimEsChaosCiRecord(audit.esChaosCi),
      dehydration: slimDehydrationRecord(audit.dehydration),
      weaponSetSwapAudit: slimWeaponSetSwapAuditRecord(audit.weaponSetSwapAudit),
      ...(hasActiveEnemyEleResists(rawEnemyEleResists)
        ? { enemyEleResists: rawEnemyEleResists }
        : {}),
      unsupportedMods: unsupSlim.audit,
      questRewards: questSlim.questRewards,
      manaSustainability: manaSlim.manaSustainability,
    },
    findings: findingsSlim.findings,
    truncatedCount,
  };
}
