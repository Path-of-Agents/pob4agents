// SPDX-License-Identifier: GPL-3.0-only

import { GAME_ID, isRecord, isUnknownArray, ownValue, readStringOr } from "@pob4agents/core";
import type { DiagnoseFinding, RedTextGateSummary } from "@pob4agents/schema";
import { readFiniteNumber } from "../worker_adapter.js";
import type { DiagnoseResult } from "./deep_audit.js";
import { extractAttrDeficits, truncateUtf8Text } from "./intake_sections.js";

export const INTAKE_MAX_JSON_BYTES = 5_500;

const FINDING_RANK: Readonly<Record<string, number>> = {
  critical: 0,
  warning: 1,
  advisory: 2,
  info: 3,
};

function jsonBytes(val: unknown): number {
  return Buffer.byteLength(JSON.stringify(val, null, 2), "utf8");
}

function buildIntakePanel(
  diagnoseResult: DiagnoseResult,
  rawStats?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const summary = diagnoseResult.summary;
  const def = summary.defence;
  const dehydration = diagnoseResult.audit.dehydration;
  const scenarios = isRecord(dehydration.scenarios) ? dehydration.scenarios : {};
  const pinSc = isRecord(scenarios.PinnacleSustained) ? scenarios.PinnacleSustained : {};
  const rawSc = isRecord(scenarios.Raw) ? scenarios.Raw : {};
  const pinDps = readFiniteNumber(pinSc, "dps", Number.NaN);
  const pinEhp = readFiniteNumber(pinSc, "totalEhp", Number.NaN);
  const rawDps = readFiniteNumber(rawSc, "dps", Number.NaN);
  const dpsRatio = readFiniteNumber(dehydration, "dpsInflationRatio", Number.NaN);
  const ehpRatio = readFiniteNumber(dehydration, "ehpInflationRatio", Number.NaN);

  const resistsRaw = diagnoseResult.audit.resistances.elements;
  const resists = {
    Fire: `${resistsRaw.Fire.final}/${resistsRaw.Fire.cap}${resistsRaw.Fire.overcapBuffer > 0 ? `(+${Math.round(resistsRaw.Fire.overcapBuffer)})` : ""}`,
    Cold: `${resistsRaw.Cold.final}/${resistsRaw.Cold.cap}${resistsRaw.Cold.overcapBuffer > 0 ? `(+${Math.round(resistsRaw.Cold.overcapBuffer)})` : ""}`,
    Lightning: `${resistsRaw.Lightning.final}/${resistsRaw.Lightning.cap}${resistsRaw.Lightning.overcapBuffer > 0 ? `(+${Math.round(resistsRaw.Lightning.overcapBuffer)})` : ""}`,
    Chaos: `${resistsRaw.Chaos.final}/${resistsRaw.Chaos.cap}`,
  };

  const spiritSummary = diagnoseResult.spirit;
  const coreMana = readFiniteNumber(summary.coreStats, "Mana", Number.NaN);
  const mana = Number.isFinite(coreMana)
    ? coreMana
    : rawStats !== undefined
      ? readFiniteNumber(rawStats, "Mana", 0)
      : 0;
  const energyShield = readFiniteNumber(def, "EnergyShield", 0);
  const spiritUnreserved =
    spiritSummary?.unreserved ??
    (rawStats !== undefined
      ? readFiniteNumber(rawStats, "SpiritUnreserved", summary.spirit)
      : summary.spirit);
  const spiritReserved = spiritSummary?.reserved ?? Math.max(0, summary.spirit - spiritUnreserved);

  const physMaxHit = readFiniteNumber(def, "PhysicalMaximumHitTaken", 0);
  const eleMaxHit = readFiniteNumber(def, "EleMaxHit", 0);
  const chaosMaxHit = readFiniteNumber(def, "ChaosMaximumHitTaken", 0);
  const attrDeficits =
    diagnoseResult.attrDeficits ??
    extractAttrDeficits(rawStats ?? summary.coreStats, diagnoseResult.audit.weaponSetSwapAudit);

  return {
    dpsKey: summary.primaryDpsKey,
    dps: Math.round(summary.primaryDps),
    ...(Number.isFinite(pinDps) && pinDps > 0 ? { pinnacleDps: Math.round(pinDps) } : {}),
    ...(Number.isFinite(rawDps) && rawDps > 0 && Number.isFinite(dpsRatio) && dpsRatio >= 1.2
      ? { dpsInflationRatio: dpsRatio }
      : {}),
    totalEhp: Math.round(summary.totalEhp),
    ...(Number.isFinite(pinEhp) && pinEhp > 0 ? { pinnacleEhp: Math.round(pinEhp) } : {}),
    ...(Number.isFinite(ehpRatio) && ehpRatio >= 1.2 ? { ehpInflationRatio: ehpRatio } : {}),
    life: Math.round(summary.life),
    ...(energyShield > 0 ? { energyShield: Math.round(energyShield) } : {}),
    ...(Number.isFinite(mana) && mana > 0 ? { mana: Math.round(mana) } : {}),
    spirit: Math.round(summary.spirit),
    spiritReserved: Math.round(spiritReserved),
    spiritUnreserved: Math.round(spiritUnreserved),
    resists,
    ...(physMaxHit > 0 || eleMaxHit > 0 || chaosMaxHit > 0
      ? {
          maxHit: {
            ...(physMaxHit > 0 ? { phys: Math.round(physMaxHit) } : {}),
            ...(eleMaxHit > 0 ? { ele: Math.round(eleMaxHit) } : {}),
            ...(chaosMaxHit > 0 ? { chaos: Math.round(chaosMaxHit) } : {}),
          },
        }
      : {}),
    ...(attrDeficits !== undefined ? { attrDeficits } : {}),
  };
}

function compactAffinitySummary(
  rawAffinity: DiagnoseResult["audit"]["affinityAudit"],
): Record<string, unknown> | undefined {
  if (rawAffinity === undefined || rawAffinity.hasPaleSovereign !== true) {
    return undefined;
  }
  return {
    hasPaleSovereign: true,
    eligibleSlotCount: rawAffinity.eligibleSlotCount,
    affinities: rawAffinity.affinities.map((a) => ({
      nameEn: a.nameEn,
      ...(a.nameCn.length > 0 && a.nameCn !== a.nameEn ? { nameCn: a.nameCn } : {}),
      statId: a.statId,
      matchedSlotCount: a.matchedSlotCount,
      unlockedThreshold: a.unlockedThreshold,
      maxThreshold: a.maxThreshold,
      ...(a.nextThreshold !== null
        ? { nextThreshold: a.nextThreshold, missingForNext: a.missingForNext }
        : {}),
    })),
    ...(rawAffinity.conflicts.length > 0
      ? {
          conflicts: rawAffinity.conflicts.slice(0, 4).map((c) => ({
            severity: c.severity,
            message: truncateUtf8Text(c.message, 160),
          })),
        }
      : {}),
  };
}

function collectIntakeWarnings(
  input: CompactIntakeInput,
  summaryWarnings: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (w: unknown): void => {
    if (typeof w !== "string") return;
    const clean = w.trim();
    if (clean.length === 0 || seen.has(clean)) return;
    seen.add(clean);
    out.push(truncateUtf8Text(clean, 180));
  };
  for (const w of input.warnings ?? []) add(w);
  for (const w of input.diagnoseResult.warnings ?? []) add(w);
  for (const w of summaryWarnings) add(w);
  if (isUnknownArray(input.loadResult.warnings)) {
    for (const w of input.loadResult.warnings) add(w);
  }
  return out;
}

export interface CompactIntakeInput {
  readonly loadResult: Readonly<Record<string, unknown>>;
  readonly diagnoseResult: DiagnoseResult;
  readonly redTextGate: RedTextGateSummary;
  readonly rawStats?: Readonly<Record<string, unknown>> | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly maxBytes?: number | undefined;
}

/**
 * Assemble a high-density, budget-bounded (`<= 5.5 KB` UTF-8 JSON) single-shot composite
 * triage payload for `pob2 load <src> --intake`.
 */
export function buildCompactIntakePayload(input: CompactIntakeInput): Record<string, unknown> {
  const maxBytes = input.maxBytes ?? INTAKE_MAX_JSON_BYTES;
  const { loadResult, diagnoseResult, redTextGate } = input;
  const summary = diagnoseResult.summary;
  const panel = buildIntakePanel(diagnoseResult, input.rawStats);
  const unsup = diagnoseResult.audit.unsupportedMods;
  const allCoreSuspects = unsup.coreSuspects.map((entry) => ({
    ...(entry.slot !== undefined ? { slot: entry.slot } : {}),
    sourceName: entry.sourceName,
    ...(entry.sourceNameZh !== undefined ? { sourceNameZh: entry.sourceNameZh } : {}),
    line: truncateUtf8Text(entry.line, 120),
    ...(entry.gateQuestionZh !== undefined
      ? { gateQuestionZh: truncateUtf8Text(entry.gateQuestionZh, 120) }
      : {}),
  }));
  const sortedFindings: readonly DiagnoseFinding[] = [...diagnoseResult.findings].sort(
    (a, b) => (ownValue(FINDING_RANK, a.severity) ?? 3) - (ownValue(FINDING_RANK, b.severity) ?? 3),
  );
  const allFindings = sortedFindings.map((f) => ({
    severity: f.severity,
    category: f.category,
    message: truncateUtf8Text(f.message, 150),
  }));
  const mergedWarnings = collectIntakeWarnings(input, summary.warnings);
  const affinity = compactAffinitySummary(diagnoseResult.audit.affinityAudit);

  const state = {
    findingsLimit: 6,
    warningsLimit: 4,
    secondarySkillsLimit: 4,
    spiritReservationsLimit: 8,
    includeItemMeta: true,
    includeItemAnnotations: true,
    coreSuspectsLimit: allCoreSuspects.length,
  };

  const assemble = (): Record<string, unknown> => {
    const itemsVal =
      diagnoseResult.items !== undefined
        ? state.includeItemMeta && state.includeItemAnnotations
          ? diagnoseResult.items
          : {
              ...diagnoseResult.items,
              slots: diagnoseResult.items.slots.map((s) => ({
                slot: s.slot,
                name: s.nameZh ?? s.name,
                ...(state.includeItemAnnotations && s.enchants !== undefined
                  ? { enchants: s.enchants }
                  : {}),
                ...(state.includeItemAnnotations && s.runes !== undefined
                  ? { runes: s.runes }
                  : {}),
                ...(s.runicWard !== undefined ? { runicWard: s.runicWard } : {}),
                ...(s.hasRunicWard === true ? { hasRunicWard: true as const } : {}),
              })),
            }
        : undefined;
    const skillsVal =
      diagnoseResult.skills !== undefined
        ? {
            ...diagnoseResult.skills,
            secondaryGroups: diagnoseResult.skills.secondaryGroups.slice(
              0,
              state.secondarySkillsLimit,
            ),
          }
        : undefined;
    const spiritVal =
      diagnoseResult.spirit !== undefined
        ? {
            ...diagnoseResult.spirit,
            reservations: diagnoseResult.spirit.reservations.slice(
              0,
              state.spiritReservationsLimit,
            ),
          }
        : undefined;
    const findingsSlice = allFindings.slice(0, state.findingsLimit);
    const warningsSlice = mergedWarnings.slice(0, state.warningsLimit);

    return {
      ok: true,
      game: GAME_ID,
      redTextGate,
      loaded: true,
      intake: true,
      target: readStringOr(loadResult, "target", "main"),
      ...(loadResult.reused === true ? { reused: true } : {}),
      sourceKind: readStringOr(loadResult, "sourceKind", "build"),
      sourceLabel: readStringOr(loadResult, "sourceLabel", "inline"),
      ...(typeof loadResult.rev === "number" ? { rev: loadResult.rev } : {}),
      pob2Version: diagnoseResult.pob2Version,
      gamePatch: diagnoseResult.gamePatch,
      versionStamp: diagnoseResult.versionStamp,
      ...(diagnoseResult.reviewFlag !== undefined ? { reviewFlag: diagnoseResult.reviewFlag } : {}),
      build: {
        level: summary.build.level,
        classId: summary.build.classId,
        className: summary.build.className,
        ...(summary.build.classNameZh !== undefined
          ? { classNameZh: summary.build.classNameZh }
          : {}),
        ascendClassName: summary.build.ascendClassName,
        ...(summary.build.ascendClassNameZh !== undefined
          ? { ascendClassNameZh: summary.build.ascendClassNameZh }
          : {}),
        treeVersion: summary.build.treeVersion,
      },
      panel,
      redText: {
        coreCount: unsup.coreSuspects.length,
        impactfulCount: unsup.impactful.length,
        coreSuspects: allCoreSuspects.slice(0, state.coreSuspectsLimit),
      },
      ...(affinity !== undefined ? { affinity } : {}),
      ...(findingsSlice.length > 0 ? { findings: findingsSlice } : {}),
      ...(allFindings.length > findingsSlice.length ? { findingsTotal: allFindings.length } : {}),
      ...(itemsVal !== undefined ? { items: itemsVal } : {}),
      ...(skillsVal !== undefined ? { skills: skillsVal } : {}),
      ...(spiritVal !== undefined ? { spirit: spiritVal } : {}),
      ...(diagnoseResult.notes.hasNotes
        ? { notes: { hasNotes: true, lineCount: diagnoseResult.notes.lineCount } }
        : {}),
      ...(warningsSlice.length > 0 ? { warnings: warningsSlice } : {}),
    };
  };

  const trimSteps: ReadonlyArray<() => boolean> = [
    () => {
      if (!state.includeItemMeta) return false;
      state.includeItemMeta = false;
      return true;
    },
    () => {
      if (state.secondarySkillsLimit <= 2) return false;
      state.secondarySkillsLimit = 2;
      return true;
    },
    () => {
      if (state.findingsLimit <= 3) return false;
      state.findingsLimit = 3;
      return true;
    },
    () => {
      if (state.warningsLimit <= 2) return false;
      state.warningsLimit = 2;
      return true;
    },
    () => {
      if (state.spiritReservationsLimit <= 5) return false;
      state.spiritReservationsLimit = 5;
      return true;
    },
    () => {
      if (state.secondarySkillsLimit <= 0) return false;
      state.secondarySkillsLimit = 0;
      return true;
    },
    () => {
      if (state.findingsLimit <= 1) return false;
      state.findingsLimit = 1;
      return true;
    },
    () => {
      if (state.warningsLimit <= 1 && state.coreSuspectsLimit <= 3) return false;
      state.warningsLimit = 1;
      state.coreSuspectsLimit = Math.min(state.coreSuspectsLimit, 3);
      return true;
    },
    () => {
      if (state.findingsLimit <= 0 && state.spiritReservationsLimit <= 2) return false;
      state.findingsLimit = 0;
      state.spiritReservationsLimit = 2;
      return true;
    },
    () => {
      if (!state.includeItemAnnotations) return false;
      state.includeItemAnnotations = false;
      return true;
    },
  ];

  // Reserve 128B headroom for CLI localized class-name enrichment and trailing newline.
  const targetBytes = Math.max(512, maxBytes - 128);
  let payload = assemble();
  for (const step of trimSteps) {
    if (jsonBytes(payload) <= targetBytes) break;
    if (step()) payload = assemble();
  }
  return payload;
}
