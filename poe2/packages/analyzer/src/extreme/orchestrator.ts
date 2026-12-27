// SPDX-License-Identifier: GPL-3.0-only
import type { Poe2DbPageLang } from "@pob4agents/build-import";
import { AppError, EXIT_CODES, GAME_ID, redactJsonValue, xmlToShareCode } from "@pob4agents/core";
import { DERIVED_CACHE_STAT_KEYS, withCowSnapshot } from "@pob4agents/lua-bridge";
import {
  EXTREME_EXPERIMENTAL_WARNING_EN,
  EXTREME_EXPERIMENTAL_WARNING_ZH,
  EXTREME_SCHEMA_VERSION,
  type ExtremeAppliedResult,
  type ExtremeArtifacts,
  type ExtremeExportFormat,
  type ExtremeExportPlaceholder,
  type ExtremeOutput,
  ExtremeOutputSchema,
  type ExtremeProfile,
  type ExtremeProtectedSlotSkip,
  type ExtremeShadowConfigSpec,
  type ExtremeTierExportArtifact,
  type ExtremeTierName,
  type ExtremeUserOverrides,
  type Trade2Realm,
} from "@pob4agents/schema";
import { type ExtremeCandidateInput, updateBuildMainSocketGroupXml } from "@pob4agents/solvers";
import {
  enforceSlotRedTextGate,
  type RedTextGateDecision,
  type RedTextGateSlotState,
  updateSlotRedTextGate,
} from "../audit/red_text_gate.js";
import { exportBuildFromWorker } from "../bridge_adapter.js";
import { TARGET_GAME_PATCH } from "../version_stamp.js";
import type { AnalyzerWorker } from "../worker_adapter.js";
import {
  canonicalizePob2XmlForHash,
  type ExtremeP0Result,
  runExtremeP0Hygiene,
  sha256Hex,
} from "./p0_hygiene.js";
import { type ExtremeP1Result, runExtremeP1Audit } from "./p1_audit.js";
import { buildExtremeShadowConfigs } from "./p2_shadow.js";
import { mineExtremeCandidates } from "./p3_mining.js";
import { type CowStackingOutput, runLiveCowStackingLoop } from "./p5_cow_stacker.js";
import {
  applyChosenExtremeTier,
  assertExportFormatsAllowed,
  type ExtremePoe2DbTransport,
  generateExtremeTierExports,
} from "./p6_export.js";
import { applyExportGemPlaceholders, writeExtremeArtifacts } from "./p6_report.js";

export interface RunExtremePipelineOptions {
  readonly targetSlot: string;
  readonly profile?: ExtremeProfile | undefined;
  readonly budgetDiv?: number | undefined;
  readonly overcap?: number | undefined;
  readonly chaosFloor?: number | undefined;
  readonly maxRounds?: number | undefined;
  readonly maxSeconds?: number | undefined;
  readonly mainGroup?: number | undefined;
  readonly injectAllocates?: readonly string[] | undefined;
  readonly userOverrides?: ExtremeUserOverrides | undefined;
  readonly allowInGameUnverified?: boolean | undefined;
  readonly outDir?: string | undefined;
  readonly exportFormats?: readonly ExtremeExportFormat[] | undefined;
  readonly full?: boolean | undefined;
  readonly apply?: boolean | undefined;
  readonly applyTier?: ExtremeTierName | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly lang?: Poe2DbPageLang | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly httpTransport?: ExtremePoe2DbTransport | undefined;
  readonly offline?: boolean | undefined;
  readonly redTextAck?: string | undefined;
  readonly autonomous?: boolean | undefined;
  readonly slotState?: RedTextGateSlotState | undefined;
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly extraCandidates?: readonly ExtremeCandidateInput[] | undefined;
  readonly nowMs?: (() => number) | undefined;
}

interface ShadowPipelineResult {
  readonly p1: ExtremeP1Result;
  readonly gateDecision: RedTextGateDecision;
  readonly shadowConfigs: readonly ExtremeShadowConfigSpec[];
  readonly protectedSlotsSkipped: readonly ExtremeProtectedSlotSkip[];
  readonly stacked: CowStackingOutput;
}

async function runPhasesInsideShadowCow(params: {
  readonly worker: AnalyzerWorker;
  readonly p0: ExtremeP0Result;
  readonly options: RunExtremePipelineOptions;
  readonly profile: ExtremeProfile;
  readonly overcap: number;
  readonly chaosFloor: number;
  readonly maxRounds: number;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
  readonly warnings: string[];
}): Promise<ShadowPipelineResult> {
  const { worker, p0, options, warnings } = params;
  const needsShadowImport = p0.shadowXml !== p0.baseXml;
  if (needsShadowImport) {
    await worker.call(
      "import_code",
      { code: xmlToShareCode(p0.shadowXml), mode: "replace" },
      30_000,
    );
  }

  const p1 = await runExtremeP1Audit(worker, p0, {
    targetSlot: options.targetSlot,
    overcap: params.overcap,
    chaosFloor: params.chaosFloor,
    mainGroup: options.mainGroup,
    engineDir: options.engineDir,
    assetsDir: options.assetsDir,
  });
  warnings.push(...p1.warnings);
  if (p1.effectiveShadowXml !== p0.baseXml) {
    // Keep inner CoW snapshots (P3 mining / P5 stacking) aligned with the calibrated shadow state;
    // outer runExtremePipeline's finally restores the original worker.lastGoodCode.
    worker.lastGoodCode = xmlToShareCode(p1.effectiveShadowXml);
  }

  const gateSlotState: RedTextGateSlotState = options.slotState ?? { rev: 1 };
  updateSlotRedTextGate(
    gateSlotState,
    p1.diagnose.redTextGate,
    p1.diagnose.audit.unsupportedMods.coreSuspects,
  );
  const gateDecision = enforceSlotRedTextGate(gateSlotState, p1.diagnose.redTextGate, {
    ack: options.redTextAck,
    autonomous: options.autonomous,
  });
  if (gateDecision.warning !== null && !warnings.includes(gateDecision.warning)) {
    warnings.push(gateDecision.warning);
  }

  const plannedShadows = buildExtremeShadowConfigs(p1);
  const mined = await mineExtremeCandidates(worker, p1, plannedShadows, {
    engineDir: options.engineDir,
    assetsDir: options.assetsDir,
    realm: options.realm,
    userOverrides: options.userOverrides,
    p0,
    maxSeconds: params.maxSeconds,
    elapsedSecondsFn: params.elapsedSecondsFn,
  });
  warnings.push(...mined.warnings);

  const shadowConfigs = plannedShadows.map((sc) => ({
    ...sc,
    applied: mined.appliedShadowNames.has(sc.name),
  }));

  const allCandidates: readonly ExtremeCandidateInput[] = [
    ...mined.candidates,
    ...(options.extraCandidates ?? []),
  ];

  const stacked = await runLiveCowStackingLoop({
    worker,
    shadowXml: p1.effectiveShadowXml,
    p1,
    profile: params.profile,
    candidates: allCandidates,
    baseContext: {
      ascendancyName: p1.baseline.ascendClassName,
      allocatedNodeIds: p1.allocatedSet,
      lockedBridgeNodeIds: new Set<number>(p1.baseline.lockedBridgeNodeIds),
      triggerModel: p1.triggerModel,
      overcapTarget: params.overcap,
      chaosFloor: params.chaosFloor,
      budgetDivCap: options.budgetDiv,
      hasRakiataInversion: p1.hasRakiataInversion,
      hasNegativeEnemyResist: p1.hasNegativeEnemyResist,
      negativeEnemyEleResists: p1.negativeEnemyEleResists,
      hasLuckyAlready: p1.hasLuckyAlready,
      hasRunicWard: p0.parsed.hasRunicWard,
      hasUhtredsChalice: p0.parsed.hasUhtredsChalice,
      hasKalandrasTouch: p0.parsed.hasKalandrasTouch,
      isSpellBuild: p1.buildProfile.isSpell && !p1.buildProfile.isAttack,
      isCritBuild: p1.isCritBuild,
      hasCritTriggerOrDependency: p1.hasCritTriggerOrDependency,
      hasExistingControlledDestruction: p1.hasExistingControlledDestruction,
      currentWeaponHandedness: p1.currentWeaponHandedness,
      isMomBuild:
        p1.buildProfile.hasMindOverMatter === true || (p1.baseline.mindOverMatterPct ?? 0) > 0,
      ...(p1.baseline.mindOverMatterPct !== undefined
        ? { baselineMindOverMatterPct: p1.baseline.mindOverMatterPct }
        : {}),
      ...(p1.baseline.manaUnreserved !== undefined
        ? { baselineManaUnreserved: p1.baseline.manaUnreserved }
        : {}),
      ...(p1.baseline.manaRegenRecovery !== undefined
        ? { baselineManaRegenRecovery: p1.baseline.manaRegenRecovery }
        : {}),
      ...(p1.baseline.manaRecoup !== undefined
        ? { baselineManaRecoup: p1.baseline.manaRecoup }
        : {}),
      affinityAudit: p1.affinityAudit,
      userOverrides: options.userOverrides,
      allowInGameUnverified: options.allowInGameUnverified,
    },
    maxRounds: params.maxRounds,
    maxSeconds: params.maxSeconds,
    elapsedSecondsFn: params.elapsedSecondsFn,
    assetsDir: options.assetsDir,
  });

  return {
    p1,
    gateDecision,
    shadowConfigs,
    protectedSlotsSkipped: mined.protectedSlotsSkipped,
    stacked,
  };
}

function buildExtremeReplayLines(params: {
  readonly startMs: number;
  readonly p0: ExtremeP0Result;
  readonly p1: ExtremeP1Result;
  readonly targetSlot: string;
  readonly profile: ExtremeProfile;
  readonly overcap: number;
  readonly chaosFloor: number;
  readonly maxRounds: number;
  readonly maxSeconds: number;
  readonly sourceUnmodified: boolean;
  readonly stoppedReason: string;
}): readonly string[] {
  return [
    "# pob2 extreme replay log",
    `timestamp=${new Date(params.startMs).toISOString()}`,
    `schemaVersion=${EXTREME_SCHEMA_VERSION}`,
    `targetGamePatch=${TARGET_GAME_PATCH}`,
    `pob2Version=${params.p1.diagnose.versionStamp.pob2Version ?? "unknown"}`,
    `treeVersion=${params.p1.diagnose.versionStamp.treeVersion ?? "unknown"}`,
    `targetSlot=${params.targetSlot}`,
    `profile=${params.profile}`,
    `overcap=${params.overcap}`,
    `chaosFloor=${params.chaosFloor}`,
    `maxRounds=${params.maxRounds}`,
    `maxSeconds=${params.maxSeconds}`,
    `sourceSha256=${params.p0.sourceSha256Before}`,
    `sourceUnmodified=${String(params.sourceUnmodified)}`,
    ...(params.p1.mainSocketGroupCalibrated
      ? [
          `mainSocketGroupCalibrated=${params.p1.originalMainSocketGroup}->${params.p1.selectedMainSocketGroup} (${params.p1.originalMainSkillName} -> ${params.p1.selectedMainSkillName})`,
        ]
      : []),
    `stoppedReason=${params.stoppedReason}`,
  ];
}

/**
 * End-to-end 7-phase native PoE2 Extreme Optimization Pipeline (P0 -> P6) on a single
 * serial daemon worker with strict zero-mutation SHA-256 verification on `--target`.
 */
export async function runExtremePipeline(
  worker: AnalyzerWorker,
  options: RunExtremePipelineOptions,
): Promise<ExtremeOutput> {
  assertExportFormatsAllowed(options.exportFormats, options.offline);
  const now = options.nowMs ?? (() => Date.now());
  const startMs = now();
  const elapsedSecondsFn = (): number => Math.max(0, (now() - startMs) / 1000);

  const profile: ExtremeProfile = options.profile ?? "all";
  const overcap = options.overcap ?? 15;
  const chaosFloor = options.chaosFloor ?? 75;
  const maxRounds = options.maxRounds ?? 3;
  const maxSeconds = options.maxSeconds ?? 180;
  const warnings: string[] = [];

  const p0 = await runExtremeP0Hygiene(worker, {
    targetSlot: options.targetSlot,
    injectAllocates: options.injectAllocates,
  });
  warnings.push(...p0.reportDraft.warnings);

  const origLastGoodCode = worker.lastGoodCode;
  worker.lastGoodCode = p0.baseCode;
  let outerCow: Awaited<ReturnType<typeof withCowSnapshot<ShadowPipelineResult>>>;
  try {
    outerCow = await withCowSnapshot(
      worker,
      (w) =>
        runPhasesInsideShadowCow({
          worker: w,
          p0,
          options,
          profile,
          overcap,
          chaosFloor,
          maxRounds,
          maxSeconds,
          elapsedSecondsFn,
          warnings,
        }),
      {
        apply: false,
        scope: "REPLACES_BUILD",
        verifyRestore: true,
        isolatedDerivedStats: DERIVED_CACHE_STAT_KEYS,
      },
    );
  } finally {
    worker.lastGoodCode = origLastGoodCode;
  }

  if (!outerCow.verified) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      `Invariant I1 violated: CoW restore verification failed on '${options.targetSlot}' (${outerCow.restoreFallback ?? "drift detected"}).`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  const postExport = await exportBuildFromWorker(worker, {
    includeXml: true,
    requireWorkerExport: true,
    sourceHint: "extreme_post_verify",
  });
  let sourceSha256After = sha256Hex(canonicalizePob2XmlForHash(postExport.xml ?? ""));
  let sourceUnmodified = sourceSha256After === p0.sourceSha256Before;
  if (!sourceUnmodified) {
    throw new AppError(
      "POE2-INTERNAL-ERROR",
      "InternalError",
      `Invariant I1 violated: source slot '${options.targetSlot}' SHA-256 drifted during extreme pipeline (${p0.sourceSha256Before.slice(0, 12)} -> ${sourceSha256After.slice(0, 12)}).`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  const { p1, gateDecision, shadowConfigs, protectedSlotsSkipped, stacked } = outerCow.detail;
  const replayLines = buildExtremeReplayLines({
    startMs,
    p0,
    p1,
    targetSlot: options.targetSlot,
    profile,
    overcap,
    chaosFloor,
    maxRounds,
    maxSeconds,
    sourceUnmodified,
    stoppedReason: stacked.convergence.stoppedReason,
  });

  let artifacts: ExtremeArtifacts | undefined;
  let tiers = stacked.tiers;
  let exportPlaceholders: readonly ExtremeExportPlaceholder[] =
    p1.engineMissingGems.length > 0
      ? applyExportGemPlaceholders(p1.effectiveShadowXml, p1.engineMissingGems).placeholders
      : [];

  if (options.outDir !== undefined && options.outDir.trim().length > 0) {
    // Align exported extreme-base.xml's mainSocketGroup with auto-calibrated shadow/candidates
    // so side-by-side PoB2 GUI comparisons match baseline DPS without mutating the source slot.
    const exportBaseXml = p1.mainSocketGroupCalibrated
      ? updateBuildMainSocketGroupXml(p0.baseXml, p1.selectedMainSocketGroup)
      : p0.baseXml;
    const written = writeExtremeArtifacts({
      outDir: options.outDir,
      baseXml: exportBaseXml,
      shadowXml: p1.effectiveShadowXml,
      tiers: stacked.tiers,
      tierXmlByTier: stacked.tierXmlByTier,
      vetoLedger: stacked.vetoLedger,
      replayLines,
      missingGems: p1.engineMissingGems,
    });
    artifacts = written.artifacts;
    tiers = written.tiersWithPaths;
    exportPlaceholders = written.exportPlaceholders;
  }

  let tierExports: readonly ExtremeTierExportArtifact[] = [];
  if (options.exportFormats !== undefined && options.exportFormats.length > 0) {
    tierExports = await generateExtremeTierExports({
      exportFormats: options.exportFormats,
      tiers,
      tierXmlByTier: stacked.tierXmlByTier,
      fallbackXml: p1.effectiveShadowXml,
      outDir: options.outDir,
      inlinePayloads: options.full === true,
      offline: options.offline,
      lang: options.lang,
      assetsDir: options.assetsDir,
      env: options.env,
      httpTransport: options.httpTransport,
    });
  }

  let applied: ExtremeAppliedResult | null | undefined;
  if (options.apply === true) {
    const applyOutcome = await applyChosenExtremeTier({
      worker,
      targetSlot: options.targetSlot,
      p0,
      tiers,
      tierXmlByTier: stacked.tierXmlByTier,
      applyTier: options.applyTier,
    });
    applied = applyOutcome.applied;
    sourceSha256After = applyOutcome.sourceSha256After;
    sourceUnmodified = applyOutcome.sourceUnmodified;
    if (applyOutcome.warning !== undefined) {
      warnings.push(applyOutcome.warning);
    }
  }

  const rawOutput: ExtremeOutput = {
    ok: true,
    game: GAME_ID,
    schemaVersion: EXTREME_SCHEMA_VERSION,
    mode: "extreme",
    experimental: true,
    experimentalWarning: EXTREME_EXPERIMENTAL_WARNING_EN,
    experimentalWarningZh: EXTREME_EXPERIMENTAL_WARNING_ZH,
    targetSlot: options.targetSlot,
    profile,
    gate: gateDecision.summary,
    hygiene: {
      ...p0.reportDraft,
      sourceSha256After,
      sourceUnmodified,
    },
    triggerModel: p1.triggerModel,
    engineMissingGems: p1.engineMissingGems,
    shadowConfigs,
    baseline: p1.baseline,
    tiers,
    vetoLedger: stacked.vetoLedger,
    nonLinearOverlays: p1.nonLinearOverlays,
    exportPlaceholders,
    inGameChecks: p1.inGameChecks,
    convergence: stacked.convergence,
    priceSnapshot: {
      enabled: false,
      statusOption: "securable",
      priceSnapshotAt: new Date(now()).toISOString(),
      note:
        options.offline === true
          ? "Offline mode active; live /api/trade2 market pricing is permanently disabled inside extreme (0-API securable trade links only)."
          : "Live /api/trade2 market pricing is disabled inside extreme; surviving unique candidates carry 0-API offline status.option='securable' trade links.",
    },
    ...(protectedSlotsSkipped.length > 0 ? { protectedSlotsSkipped } : {}),
    ...(tierExports.length > 0 ? { tierExports } : {}),
    ...(applied !== undefined ? { applied } : {}),
    ...(options.userOverrides !== undefined ? { userOverrides: options.userOverrides } : {}),
    ...(artifacts !== undefined ? { artifacts } : {}),
    warnings,
  };

  return ExtremeOutputSchema.parse(redactJsonValue(rawOutput));
}
