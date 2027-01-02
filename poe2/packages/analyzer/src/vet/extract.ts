// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, readStringOr } from "@pob4agents/core";
import {
  type VetBuildIdentity,
  type VetDehydration,
  type VetFacts,
  VetFactsSchema,
  type VetPanel,
  type VetPricing,
  type VetRedTextGate,
} from "@pob4agents/schema";
import { readFiniteNumber, readOptionalRecord, readRecord } from "../worker_adapter.js";
import { runVetTwoStageAblation, runVetTwoStageAblationSync } from "./ablation.js";
import {
  buildDehydrationFromDiagnoseRecord,
  buildIdentityFromDiagnoseRecord,
  buildPanelFromDiagnoseRecord,
  buildPricingFromSnapshot,
  buildRedTextGateFromDiagnoseRecord,
  readDiagnoseSourceRecord,
} from "./extract_sections.js";
import { deriveVetPolicy } from "./policy.js";
import type { VetExtractionInput, VetXmlSnapshot } from "./types.js";
import { extractVetSnapshotFromNoLinkText, extractVetSnapshotFromXml } from "./xml_extract.js";

function resolveSnapshotForExtraction(
  input: VetExtractionInput,
  src?: Readonly<Record<string, unknown>>,
): VetXmlSnapshot {
  const label = input.sourceLabel?.trim() || "build";
  if (
    input.sourceKind === "no_link_guide" ||
    (input.rawXml === undefined && input.rawText !== undefined && src === undefined)
  ) {
    return extractVetSnapshotFromNoLinkText(input.rawText ?? "", label);
  }
  if (input.rawXml !== undefined && input.rawXml.trim().length > 0) {
    const kind = input.sourceKind === "share_link" ? "share_link" : "xml";
    return extractVetSnapshotFromXml(input.rawXml, kind, label);
  }

  const summary = src !== undefined ? readRecord(src, "summary") : {};
  const buildInfo = readRecord(summary, "build");
  const audit = src !== undefined ? readRecord(src, "audit") : {};
  const lineageRec = readRecord(audit, "lineageSupports");
  const lineageFromDiag = isUnknownArray(lineageRec.lineageGemsUsed)
    ? lineageRec.lineageGemsUsed.filter((s): s is string => typeof s === "string")
    : [];
  const itemsRec = src !== undefined ? readOptionalRecord(src, "items") : undefined;
  const diagItems =
    itemsRec !== undefined && isUnknownArray(itemsRec.slots)
      ? itemsRec.slots.filter((it): it is Record<string, unknown> => isRecord(it))
      : [];
  const skillsRec = src !== undefined ? readOptionalRecord(src, "skills") : undefined;
  const mainGroupRec =
    skillsRec !== undefined ? readOptionalRecord(skillsRec, "mainGroup") : undefined;
  const squireRec = readOptionalRecord(audit, "squire");
  const lv = readFiniteNumber(buildInfo, "level", Number.NaN);

  return {
    sourceKind: input.sourceKind ?? "xml",
    sourceLabel: label,
    level: Number.isFinite(lv) && lv > 0 ? lv : null,
    className: readStringOr(buildInfo, "className").trim() || null,
    ascendClassName: readStringOr(buildInfo, "ascendClassName").trim() || null,
    mainSocketGroup:
      skillsRec !== undefined
        ? Math.max(1, Math.trunc(readFiniteNumber(skillsRec, "mainSocketGroup", 1)))
        : 1,
    mainSkill:
      (mainGroupRec !== undefined
        ? readStringOr(mainGroupRec, "labelZh") || readStringOr(mainGroupRec, "label")
        : "") || null,
    skillGroups: [],
    enabledSkillGroupCount:
      skillsRec !== undefined
        ? (mainGroupRec !== undefined ? 1 : 0) +
          (isUnknownArray(skillsRec.secondaryGroups) ? skillsRec.secondaryGroups.length : 0)
        : 0,
    lineageGems: lineageFromDiag,
    playerItems: diagItems.map((it, idx) => {
      const name = readStringOr(it, "nameZh") || readStringOr(it, "name") || `Item #${idx + 1}`;
      const rarity = (readStringOr(it, "rarity") || "RARE").toUpperCase();
      return {
        itemId: idx + 1,
        slot: readStringOr(it, "slot"),
        name,
        baseName: readStringOr(it, "baseName") || name,
        rarity,
        isUnique: rarity === "UNIQUE",
        isTimelessJewel: /undying hate|timeless/i.test(name),
        isChaseUnique: /temporalis|olroth|mageblood|headhunter|kalandra/i.test(name),
        resists: { fire: 0, cold: 0, lightning: 0, chaos: 0 },
        rawText: name,
      };
    }),
    playerMissingCoreSlots:
      itemsRec !== undefined && isUnknownArray(itemsRec.missingCoreSlots)
        ? itemsRec.missingCoreSlots.filter((s): s is string => typeof s === "string")
        : [],
    squirePresent: squireRec !== undefined,
    squireItems: [],
    squireMissingSlots:
      squireRec !== undefined && isUnknownArray(squireRec.missingSlots)
        ? squireRec.missingSlots.filter((s): s is string => typeof s === "string")
        : [],
    timelessJewels: [],
    chaseUniques: [],
    unpricedRares: [],
    parallelSetsDetected: false,
    parallelSetActiveIndex: null,
    parallelSetVariants: [],
    hasChaosInoculationKeystone: false,
    claimedUnverifiedLines: [],
  };
}

function finalizeVetFacts(params: {
  readonly input: VetExtractionInput;
  readonly snapshot: VetXmlSnapshot;
  readonly identity: VetBuildIdentity;
  readonly panel: VetPanel;
  readonly dehydration: VetDehydration;
  readonly pricing: VetPricing;
  readonly redTextGate: VetRedTextGate;
  readonly probes: readonly VetFacts["ablationProbes"][number][];
  readonly barriers: readonly VetFacts["startupBarriers"][number][];
}): VetFacts {
  const { input, snapshot, identity, panel, dehydration, pricing, redTextGate, probes, barriers } =
    params;
  const allBarriers = [...barriers];
  if (redTextGate.active) {
    allBarriers.unshift({
      id: "BAR-RT",
      kind: "red_text_mechanic",
      name: `未模拟核心机制（${redTextGate.coreCount}条）`,
      dependencyKind: "mechanical_break",
      evidenceTier: "simulated_assumption",
      summaryZh:
        redTextGate.coreSummariesZh[0] ??
        `含 ${redTextGate.coreCount} 条未模拟红字机制，须先确认保护范围`,
    });
  }

  const { policy, evidence, verifyInVideo, missingEvidence, stepDecision } = deriveVetPolicy({
    mode: input.mode,
    snapshot,
    identity,
    panel,
    pricing,
    redTextGate,
    probes,
    barriers: allBarriers,
    tradeContext: input.tradeContext,
  });

  const candidate: VetFacts = {
    schemaVersion: 1,
    mode: input.mode,
    buildIdentity: identity,
    panel,
    dehydration,
    startupBarriers: allBarriers,
    ablationProbes: probes.slice(0, 3),
    pricing,
    redTextGate,
    policy,
    evidence,
    verifyInVideo,
    missingEvidence,
    ...(stepDecision !== undefined ? { stepDecision } : {}),
  };

  return VetFactsSchema.parse(candidate);
}

/** Synchronous pre-compression extraction (offline/deterministic ablation, zero async I/O). */
export function extractVetFactsSync(input: VetExtractionInput): VetFacts {
  const src = readDiagnoseSourceRecord(input.diagnoseResult, input.diagnoseRecord);
  const snapshot = resolveSnapshotForExtraction(input, src);
  const { panel, isCi } = buildPanelFromDiagnoseRecord(snapshot, src, input.rawStats);
  const identity = buildIdentityFromDiagnoseRecord({ snapshot, src, isCi });
  const dehydration = buildDehydrationFromDiagnoseRecord(snapshot, src);
  const pricing = buildPricingFromSnapshot(snapshot, input.tradeContext);
  const redTextGate = buildRedTextGateFromDiagnoseRecord(src);
  const { probes, barriers } = runVetTwoStageAblationSync({
    snapshot,
    panel,
    tradeContext: input.tradeContext,
    precomputedProbes: input.precomputedProbes,
  });
  return finalizeVetFacts({
    input,
    snapshot,
    identity,
    panel,
    dehydration,
    pricing,
    redTextGate,
    probes,
    barriers,
  });
}

/** Extract schema-validated four-state `VetFacts` BEFORE any `intake_budget` truncation. */
export async function extractVetFacts(input: VetExtractionInput): Promise<VetFacts> {
  const src = readDiagnoseSourceRecord(input.diagnoseResult, input.diagnoseRecord);
  const snapshot = resolveSnapshotForExtraction(input, src);
  const { panel, isCi } = buildPanelFromDiagnoseRecord(snapshot, src, input.rawStats);
  const identity = buildIdentityFromDiagnoseRecord({ snapshot, src, isCi });
  const dehydration = buildDehydrationFromDiagnoseRecord(snapshot, src);
  const pricing = buildPricingFromSnapshot(snapshot, input.tradeContext);
  const redTextGate = buildRedTextGateFromDiagnoseRecord(src);
  const { probes, barriers } = await runVetTwoStageAblation({
    snapshot,
    panel,
    redTextGateActive: redTextGate.active,
    tradeContext: input.tradeContext,
    liveProbe: input.liveAblationProbe,
    precomputedProbes: input.precomputedProbes,
  });
  return finalizeVetFacts({
    input,
    snapshot,
    identity,
    panel,
    dehydration,
    pricing,
    redTextGate,
    probes,
    barriers,
  });
}

export function extractSourceLabelFromRecord(rec: unknown, fallback = "build"): string {
  if (!isRecord(rec)) return fallback;
  const s = readStringOr(rec, "sourceLabel").trim();
  return s.length > 0 ? s : fallback;
}
