// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, GAME_ID, redactJsonValue } from "@pob4agents/core";
import {
  EXTREME_EXPERIMENTAL_WARNING_EN,
  EXTREME_EXPERIMENTAL_WARNING_ZH,
  EXTREME_SCHEMA_VERSION,
  type ExtremeArtifacts,
  type ExtremeExportPlaceholder,
  type ExtremeOutput,
  ExtremeOutputSchema,
  type ExtremeProfile,
  type ExtremeUserOverrides,
} from "@pob4agents/schema";
import { type ExtremeCandidateInput, runJointStackingLoop } from "@pob4agents/solvers";
import {
  enforceSlotRedTextGate,
  type RedTextGateSlotState,
  updateSlotRedTextGate,
} from "../audit/red_text_gate.js";
import { exportBuildFromWorker } from "../bridge_adapter.js";
import { TARGET_GAME_PATCH } from "../version_stamp.js";
import type { AnalyzerWorker } from "../worker_adapter.js";
import { runExtremeP0Hygiene, sha256Hex } from "./p0_hygiene.js";
import { runExtremeP1Audit } from "./p1_audit.js";
import { buildExtremeShadowConfigs } from "./p2_shadow.js";
import { mineExtremeCandidates } from "./p3_mining.js";
import { applyExportGemPlaceholders, writeExtremeArtifacts } from "./p6_report.js";

export interface RunExtremePipelineOptions {
  readonly targetSlot: string;
  readonly profile?: ExtremeProfile | undefined;
  readonly budgetDiv?: number | undefined;
  readonly overcap?: number | undefined;
  readonly chaosFloor?: number | undefined;
  readonly maxRounds?: number | undefined;
  readonly maxSeconds?: number | undefined;
  readonly injectAllocates?: readonly string[] | undefined;
  readonly userOverrides?: ExtremeUserOverrides | undefined;
  readonly allowInGameUnverified?: boolean | undefined;
  readonly outDir?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly redTextAck?: string | undefined;
  readonly autonomous?: boolean | undefined;
  readonly slotState?: RedTextGateSlotState | undefined;
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly extraCandidates?: readonly ExtremeCandidateInput[] | undefined;
  readonly nowMs?: (() => number) | undefined;
}

/**
 * End-to-end 7-phase native PoE2 Extreme Optimization Pipeline (P0 -> P6) on a single
 * serial daemon worker with strict zero-mutation SHA-256 verification on `--target`.
 */
export async function runExtremePipeline(
  worker: AnalyzerWorker,
  options: RunExtremePipelineOptions,
): Promise<ExtremeOutput> {
  const now = options.nowMs ?? (() => Date.now());
  const startMs = now();
  const elapsedSecondsFn = (): number => Math.max(0, (now() - startMs) / 1000);

  const profile: ExtremeProfile = options.profile ?? "all";
  const overcap = options.overcap ?? 15;
  const chaosFloor = options.chaosFloor ?? 75;
  const maxRounds = options.maxRounds ?? 3;
  const maxSeconds = options.maxSeconds ?? 180;
  const warnings: string[] = [];

  // Phase P0: Read-only baseline SHA-256 snapshot + XML hygiene
  const p0 = await runExtremeP0Hygiene(worker, {
    targetSlot: options.targetSlot,
    injectAllocates: options.injectAllocates,
  });
  warnings.push(...p0.reportDraft.warnings);

  // Phase P1: Pre-flight self-audit (reuses diagnoseBuild / red-text / baseFlags / bridge / trigger model)
  const p1 = await runExtremeP1Audit(worker, p0, {
    targetSlot: options.targetSlot,
    overcap,
    chaosFloor,
    engineDir: options.engineDir,
    assetsDir: options.assetsDir,
  });
  warnings.push(...p1.warnings);

  // Enforce unified Red-Text Gate (blocks with exitCode=2 unless --autonomous or valid --red-text-ack)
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

  // Phase P2: Native PoB2 Config shadow environments (zero customMods)
  const shadowConfigs = buildExtremeShadowConfigs(p1);

  // Phase P3: Single-daemon serial candidate mining
  const mined = await mineExtremeCandidates(worker, p0, p1, shadowConfigs, {
    engineDir: options.engineDir,
    assetsDir: options.assetsDir,
    maxSeconds,
    elapsedSecondsFn,
  });
  warnings.push(...mined.warnings);

  const allCandidates: readonly ExtremeCandidateInput[] = [
    ...mined.candidates,
    ...(options.extraCandidates ?? []),
  ];

  // Phase P4 + P5: Deterministic 7-Gate Adversarial Veto + Joint Stacking & Cliff Loop
  const stacked = runJointStackingLoop({
    profile,
    candidates: allCandidates,
    baseContext: {
      ascendancyName: p1.baseline.ascendClassName,
      allocatedNodeIds: p1.allocatedSet,
      triggerModel: p1.triggerModel,
      overcapTarget: overcap,
      chaosFloor,
      budgetDivCap: options.budgetDiv,
      hasRakiataInversion: p1.hasRakiataInversion,
      hasLuckyAlready: p1.hasLuckyAlready,
      hasRunicWard: p0.parsed.hasRunicWard,
      hasKalandrasTouch: p0.parsed.hasKalandrasTouch,
      currentWeaponHandedness: p1.currentWeaponHandedness,
      affinityAudit: p1.affinityAudit,
      userOverrides: options.userOverrides,
      allowInGameUnverified: options.allowInGameUnverified,
    },
    maxRounds,
    maxSeconds,
    elapsedSecondsFn,
  });

  // Invariant I1: Re-export `--target` and verify SHA-256 is 100% identical to pre-run snapshot.
  const postExport = await exportBuildFromWorker(worker, {
    includeXml: true,
    fallbackCodeOrXml: p0.baseXml,
  });
  const sourceSha256After = sha256Hex(postExport.xml ?? "");
  const sourceUnmodified = sourceSha256After === p0.sourceSha256Before;
  if (!sourceUnmodified) {
    throw new AppError(
      "POE2-INTERNAL-ERROR",
      "InternalError",
      `Invariant I1 violated: source slot '${options.targetSlot}' SHA-256 drifted during extreme pipeline (${p0.sourceSha256Before.slice(0, 12)} -> ${sourceSha256After.slice(0, 12)}).`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  // Phase P6: Deterministic export artifacts & placeholder mapping
  const replayLines: readonly string[] = [
    `# pob2 extreme replay log`,
    `timestamp=${new Date(startMs).toISOString()}`,
    `schemaVersion=${EXTREME_SCHEMA_VERSION}`,
    `targetGamePatch=${TARGET_GAME_PATCH}`,
    `pob2Version=${p1.diagnose.versionStamp.pob2Version ?? "unknown"}`,
    `treeVersion=${p1.diagnose.versionStamp.treeVersion ?? "unknown"}`,
    `targetSlot=${options.targetSlot}`,
    `profile=${profile}`,
    `overcap=${overcap}`,
    `chaosFloor=${chaosFloor}`,
    `maxRounds=${maxRounds}`,
    `maxSeconds=${maxSeconds}`,
    `sourceSha256=${p0.sourceSha256Before}`,
    `sourceUnmodified=${String(sourceUnmodified)}`,
    `stoppedReason=${stacked.convergence.stoppedReason}`,
  ];

  let artifacts: ExtremeArtifacts | undefined;
  let tiers = stacked.tiers;
  let exportPlaceholders: readonly ExtremeExportPlaceholder[] = applyExportGemPlaceholders(
    p0.baseXml,
    p1.engineMissingGems,
  ).placeholders;

  if (options.outDir !== undefined && options.outDir.trim().length > 0) {
    const written = writeExtremeArtifacts({
      outDir: options.outDir,
      baseXml: p0.baseXml,
      shadowXml: p0.shadowXml,
      tiers: stacked.tiers,
      vetoLedger: stacked.vetoLedger,
      replayLines,
      missingGems: p1.engineMissingGems,
    });
    artifacts = written.artifacts;
    tiers = written.tiersWithPaths;
    exportPlaceholders = written.exportPlaceholders;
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
          ? "Offline mode active; live securable market pricing disabled (no stale cache reused)."
          : "Live market pricing skipped unless explicitly queried; all market checks enforce status.option='securable'.",
    },
    ...(options.userOverrides !== undefined ? { userOverrides: options.userOverrides } : {}),
    ...(artifacts !== undefined ? { artifacts } : {}),
    warnings,
  };

  // Invariant I8 + strict schema validation before returning
  const redacted = redactJsonValue(rawOutput);
  return ExtremeOutputSchema.parse(redacted);
}
