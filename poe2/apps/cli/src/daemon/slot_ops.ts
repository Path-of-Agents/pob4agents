// SPDX-License-Identifier: GPL-3.0-only
import {
  applySlotSoftBannerFolding,
  augmentPostLoadFixups,
  buildLoadFixupExtras,
  clearSlotRedTextGate,
  ensureCodeAndXml,
  evaluateRedTextGate,
  extractNotesFromXmlFallback,
  markSlotRedTextProbeDegraded,
  mergeUniqueWarnings,
  parseBuildInfoFromXml,
  refreshSlotRedTextGate,
  resolveFullPoe2BuildSource,
  runBridgeLoadWithFixups,
} from "@pob4agents/analyzer";
import { isWeGameShareUrl } from "@pob4agents/build-import";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  POB2_ENV_KEYS,
  readOptionalBoolean,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  ensurePoe2XmlSkeletonSections,
  escapeQuotedGtInXmlTags,
  validateBuildXml,
  validateUrl,
} from "@pob4agents/game-data";
import {
  type BridgeClient,
  type BridgePool,
  normalizeSlotName,
  peekHistory,
  pushUndoEntry,
  stepHistory,
} from "@pob4agents/lua-bridge";
import { runLoadIntakeOnClient } from "./handlers/load_intake.js";
import { slotHistoryEntry } from "./handlers/worker_bridge.js";
import type { DaemonSlotRecord } from "./types.js";

export interface DaemonSlotOpsHost {
  readonly engineDir: string;
  readonly offline: boolean;
  getEnv(): Readonly<NodeJS.ProcessEnv>;
  getPlatform(): NodeJS.Platform;
  getBridgePool(): BridgePool | null;
  getSlotRecord(rawSlot?: string | null): DaemonSlotRecord;
  requireLoadedSlot(rawSlot?: string | null): DaemonSlotRecord;
  persistSlotsRecovery(): void;
  scheduleSlotPrewarm(rawSlot?: string): void;
}

function pushUndoSnapshot(rec: DaemonSlotRecord): void {
  const current = slotHistoryEntry(rec);
  if (current !== null) {
    pushUndoEntry(rec, current);
  }
}

function sanitizeDegradedErrorMessage(raw: string): string {
  const clean = raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  const cps = [...clean];
  if (cps.length <= 160) {
    return clean.length > 0 ? clean : "unknown error";
  }
  return `${cps.slice(0, 157).join("")}...`;
}

async function runIntakeWithGateFallback(
  host: DaemonSlotOpsHost,
  client: BridgeClient,
  rec: DaemonSlotRecord,
  input: {
    readonly target: string;
    readonly params: Readonly<Record<string, unknown>>;
    readonly reused: boolean;
    readonly sourceKind: string;
    readonly sourceLabel: string;
    readonly buildInfo: Record<string, unknown>;
    readonly notes: Record<string, unknown>;
    readonly baselineStats?: Record<string, unknown> | undefined;
    readonly warnings: readonly string[];
    readonly loadExtras: Readonly<Record<string, unknown>>;
    readonly fixupWarnings: readonly string[];
    readonly importWarnings: readonly string[];
    readonly importStats: Readonly<Record<string, unknown>>;
    readonly importSummary: Readonly<Record<string, unknown>>;
  },
): Promise<Record<string, unknown>> {
  const baseLoadResult: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    loaded: true,
    ...(input.reused ? { reused: true } : {}),
    target: input.target,
    sourceKind: input.sourceKind,
    sourceLabel: input.sourceLabel,
    rev: rec.rev,
    buildInfo: input.buildInfo,
    ...(input.warnings.length > 0 ? { warnings: input.warnings } : {}),
  };
  const preloadedNotes =
    typeof input.notes.text === "string" &&
    typeof input.notes.preview === "string" &&
    typeof input.notes.lineCount === "number" &&
    typeof input.notes.rawLength === "number" &&
    typeof input.notes.hasNotes === "boolean"
      ? {
          text: input.notes.text,
          preview: input.notes.preview,
          lineCount: input.notes.lineCount,
          rawLength: input.notes.rawLength,
          hasNotes: input.notes.hasNotes,
        }
      : undefined;
  try {
    return await runLoadIntakeOnClient(client, rec, {
      target: input.target,
      engineDir: host.engineDir,
      params: input.params,
      loadResult: baseLoadResult,
      ...(input.baselineStats !== undefined ? { preloadedStats: input.baselineStats } : {}),
      preloadedBuildInfo: input.buildInfo,
      ...(preloadedNotes !== undefined ? { preloadedNotes } : {}),
      persistSlotsRecovery: () => host.persistSlotsRecovery(),
    });
  } catch (err) {
    if (
      err instanceof AppError &&
      (err.code === "POE2-INVALID-ARGS" || err.category === "InvalidArgs")
    ) {
      throw err;
    }
    let gateSummary =
      rec.redTextGate !== undefined && rec.redTextGate.rev === rec.rev
        ? rec.redTextGate.summary
        : undefined;
    if (gateSummary === undefined) {
      gateSummary = await refreshSlotRedTextGate(rec, client).catch(() => {
        markSlotRedTextProbeDegraded(rec);
        return { required: false, coreCount: 0, gateKey: null };
      });
      if (rec.redTextGate?.rev !== rec.rev) {
        markSlotRedTextProbeDegraded(rec);
      }
    }
    const ack = readOptionalString(input.params, "red_text_ack");
    const autonomous = readOptionalBoolean(input.params, "autonomous") === true;
    const decision = evaluateRedTextGate(rec, gateSummary, { ack, autonomous });
    const consumeSoftBanner = readOptionalBoolean(input.params, "consume_soft_banner") !== false;
    const foldedSummary = applySlotSoftBannerFolding(rec, decision.summary, rec.committedCode, {
      consumeSoftBanner,
    });
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = sanitizeDegradedErrorMessage(rawMsg);
    const degradedWarn =
      `[intake-degraded] Build loaded into slot '${input.target}' (rev ${rec.rev}), ` +
      `but composite intake failed (${safeMsg}); run 'pob2 diagnose' to retry.`;
    const extraWarns =
      decision.warning !== null ? [degradedWarn, decision.warning] : [degradedWarn];
    const mergedWarnings = mergeUniqueWarnings(input.warnings, extraWarns);
    return {
      ok: true,
      game: GAME_ID,
      redTextGate: foldedSummary,
      loaded: true,
      intake: true,
      intakeDegraded: true,
      ...(input.reused ? { reused: true } : {}),
      target: input.target,
      sourceKind: input.sourceKind,
      sourceLabel: input.sourceLabel,
      rev: rec.rev,
      undoDepth: rec.undoStack.length,
      redoDepth: rec.redoStack.length,
      buildInfo: input.buildInfo,
      notes: input.notes,
      importWarnings: input.importWarnings,
      ...(Object.keys(input.importStats).length > 0 ? { importStats: input.importStats } : {}),
      fixupWarnings: input.fixupWarnings,
      ...(Object.keys(input.importSummary).length > 0
        ? { importSummary: input.importSummary }
        : {}),
      ...input.loadExtras,
      warnings: mergedWarnings,
    };
  }
}

async function runOfflineNoEngineFixups(
  resolvedXml: string,
  buildInfo: Readonly<Record<string, unknown>>,
): Promise<{
  readonly fixupWarnings: readonly string[];
  readonly loadExtras: Record<string, unknown>;
}> {
  const aug = await augmentPostLoadFixups({
    resolvedXml,
    ascendClassName: readOptionalString(buildInfo, "ascendClassName") ?? "",
    existingWarnings: [],
    existingFixups: [],
  });
  return {
    fixupWarnings: aug.fixupWarnings,
    loadExtras: buildLoadFixupExtras(aug, null),
  };
}

function buildEngineMissingLoadMessage(engineDir: string, intakeRequested: boolean): string {
  if (intakeRequested) {
    return `[engine-missing] No valid PoB2 LuaJIT engine found at '${engineDir}'. Set POB2_ENGINE_DIR=<engine-dir> or run 'pob2 bootstrap' first.`;
  }
  return `[engine-missing] PoB2 engine not found at '${engineDir}'; build was stored without engine calculation. Set POB2_ENGINE_DIR=<engine-dir> or run 'pob2 bootstrap' before running diagnose/what-if.`;
}

function canReuseLoadedSlotSnapshot(
  rec: DaemonSlotRecord,
  client: BridgeClient,
  resolvedCode: string,
  forceReload: boolean,
  explicitBuildInfo: Record<string, unknown> | null,
): boolean {
  const snap = rec.lastLoadSnapshot;
  const committedCode = rec.committedCode;
  return (
    !forceReload &&
    explicitBuildInfo === null &&
    snap !== undefined &&
    committedCode !== null &&
    rec.buildInfo !== null &&
    rec.pendingRehydrate !== true &&
    client.isAlive() &&
    client.hasLoadedBuild &&
    client.lastGoodCode === committedCode &&
    snap.rev === rec.rev &&
    snap.committedCode === committedCode &&
    snap.locale === client.getLocale() &&
    (snap.inputCode === resolvedCode || committedCode === resolvedCode) &&
    rec.redTextGate !== undefined &&
    rec.redTextGate.rev === rec.rev &&
    rec.redTextProbeDegradedRev !== rec.rev
  );
}

export async function executeDaemonSlotLoad(
  host: DaemonSlotOpsHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const env = host.getEnv();
  const target = normalizeSlotName(readOptionalString(params, "target") ?? env[POB2_ENV_KEYS.SLOT]);
  const rawInput =
    readOptionalString(params, "code") ??
    readOptionalString(params, "xml") ??
    readOptionalString(params, "xml_code") ??
    readOptionalString(params, "source");
  if (rawInput === undefined || rawInput.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "RPC 'load' requires a non-empty 'code', 'xml', or 'source' payload.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const trimmedInput = rawInput.trim();
  const explicitSourceLabel = readOptionalString(params, "sourceLabel");
  validateUrl(trimmedInput, { expectedGame: "poe2", cliSubcommand: "load" });
  if (trimmedInput.startsWith("<")) {
    validateBuildXml(trimmedInput, {
      expectedGame: "poe2",
      sourceHint: explicitSourceLabel ?? "load",
    });
  }
  const shouldOverlapPrewarm =
    trimmedInput.startsWith("<") ||
    /^https?:\/\//i.test(trimmedInput) ||
    /^pob2:\/\//i.test(trimmedInput) ||
    isWeGameShareUrl(trimmedInput);
  if (shouldOverlapPrewarm) {
    host.scheduleSlotPrewarm(target);
  }

  const buildsDir = readOptionalString(params, "builds_dir");
  const proxy = readOptionalString(params, "proxy");
  const offline = readOptionalBoolean(params, "offline") ?? (host.offline ? true : undefined);
  const strict = readOptionalBoolean(params, "strict");
  const resolved = await resolveFullPoe2BuildSource(rawInput, {
    engineDir: host.engineDir,
    buildsDirs: buildsDir !== undefined ? [buildsDir] : undefined,
    env,
    proxy,
    offline,
    strict,
    platform: host.getPlatform(),
    ...(explicitSourceLabel !== undefined ? { sourceHint: explicitSourceLabel } : {}),
  });
  const sourceLabel = explicitSourceLabel ?? resolved.sourceLabel;
  const escapedXml = escapeQuotedGtInXmlTags(resolved.xml);
  const skeleton = ensurePoe2XmlSkeletonSections(escapedXml);
  const loadXml = skeleton.xml;
  const loadCode =
    skeleton.changed || escapedXml !== resolved.xml ? xmlToShareCode(loadXml) : resolved.code;
  const rec = host.getSlotRecord(target);

  const forceReload = readOptionalBoolean(params, "force") === true;
  const intakeRequested = readOptionalBoolean(params, "intake") === true;
  const explicitBuildInfo = isRecord(params.buildInfo) ? params.buildInfo : null;
  let buildInfo: Record<string, unknown> =
    explicitBuildInfo !== null ? { ...explicitBuildInfo } : { ...parseBuildInfoFromXml(loadXml) };
  let notes: Record<string, unknown> = { ...extractNotesFromXmlFallback(loadXml) };
  let fixupWarnings: readonly string[] = [];
  let loadExtras: Record<string, unknown> = {};
  let effectiveCode = loadCode;
  let reused = false;
  let baselineStats: Record<string, unknown> | undefined;
  let intakePayload: Record<string, unknown> | null = null;
  // Commit under the slot lock so concurrent loads never split record and engine.
  const commitRecord = (): void => {
    pushUndoSnapshot(rec);
    rec.committedCode = effectiveCode;
    rec.sourceLabel = sourceLabel;
    rec.buildInfo = buildInfo;
    rec.pendingRehydrate = false;
    rec.rev += 1;
    rec.lastLoadSnapshot = undefined;
    clearSlotRedTextGate(rec);
    host.getBridgePool()?.getElasticReadonlyPool()?.invalidateSlot(target);
    host.persistSlotsRecovery();
  };

  const bridgePool = host.getBridgePool();
  const engineMissingWarning =
    bridgePool === null ? buildEngineMissingLoadMessage(host.engineDir, false) : null;
  if (intakeRequested && bridgePool === null) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      buildEngineMissingLoadMessage(host.engineDir, true),
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Set POB2_ENGINE_DIR=<engine-dir> or run 'pob2 bootstrap' to install the PoB2 engine.",
      },
    );
  }
  if (bridgePool !== null) {
    await bridgePool.runOnSlot(target, async (client) => {
      const snap = rec.lastLoadSnapshot;
      const committedCode = rec.committedCode;
      const cachedBuildInfo = rec.buildInfo;
      if (
        snap !== undefined &&
        committedCode !== null &&
        cachedBuildInfo !== null &&
        canReuseLoadedSlotSnapshot(rec, client, resolved.code, forceReload, explicitBuildInfo)
      ) {
        reused = true;
        effectiveCode = committedCode;
        buildInfo = { ...cachedBuildInfo };
        notes = { ...snap.notes };
        fixupWarnings = [...snap.fixupWarnings];
        loadExtras = { ...snap.loadExtras };
        if (rec.sourceLabel !== sourceLabel) {
          rec.sourceLabel = sourceLabel;
          host.persistSlotsRecovery();
        }
      } else {
        const res = await runBridgeLoadWithFixups(client, loadCode, loadXml);
        effectiveCode = res.effectiveCode;
        buildInfo = res.buildInfo;
        notes = { ...res.notes };
        fixupWarnings = res.fixupWarnings;
        loadExtras = res.loadExtras;
        baselineStats = res.baselineStats;
        commitRecord();
        if (!intakeRequested) {
          await refreshSlotRedTextGate(rec, client).catch(() => markSlotRedTextProbeDegraded(rec));
        }
        rec.lastLoadSnapshot = {
          inputCode: resolved.code,
          committedCode: effectiveCode,
          locale: client.getLocale(),
          rev: rec.rev,
          notes: { ...notes },
          fixupWarnings: [...fixupWarnings],
          loadExtras: { ...loadExtras },
        };
      }

      if (intakeRequested) {
        intakePayload = await runIntakeWithGateFallback(host, client, rec, {
          target,
          params,
          reused,
          sourceKind: resolved.sourceKind,
          sourceLabel,
          buildInfo,
          notes,
          ...(baselineStats !== undefined ? { baselineStats } : {}),
          warnings: mergeUniqueWarnings(resolved.warnings, fixupWarnings),
          loadExtras,
          fixupWarnings,
          importWarnings: resolved.warnings,
          importStats: resolved.stats,
          importSummary: resolved.summary,
        });
      }
    });
  } else {
    const offlineFixup = await runOfflineNoEngineFixups(loadXml, buildInfo);
    fixupWarnings = offlineFixup.fixupWarnings;
    loadExtras = offlineFixup.loadExtras;
    commitRecord();
  }

  if (intakePayload !== null) {
    return intakePayload;
  }

  const allWarnings = mergeUniqueWarnings(
    resolved.warnings,
    fixupWarnings,
    engineMissingWarning !== null ? [engineMissingWarning] : [],
  );
  return {
    ok: true,
    game: GAME_ID,
    loaded: true,
    ...(reused ? { reused: true } : {}),
    target,
    sourceKind: resolved.sourceKind,
    sourceLabel,
    rev: rec.rev,
    undoDepth: rec.undoStack.length,
    redoDepth: rec.redoStack.length,
    buildInfo,
    notes,
    importWarnings: resolved.warnings,
    ...(Object.keys(resolved.stats).length > 0 ? { importStats: resolved.stats } : {}),
    fixupWarnings,
    ...(Object.keys(resolved.summary).length > 0 ? { importSummary: resolved.summary } : {}),
    ...loadExtras,
    ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
  };
}

export async function executeDaemonSlotUndoRedo(
  host: DaemonSlotOpsHost,
  direction: "undo" | "redo",
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(
    readOptionalString(params, "target") ?? host.getEnv()[POB2_ENV_KEYS.SLOT],
  );
  // Runs under the slot lock, and the stacks move only after the engine has
  // accepted the restored build, so a failed import leaves history intact.
  const apply = async (client: BridgeClient | null): Promise<Record<string, unknown>> => {
    const rec = host.requireLoadedSlot(target);
    const nextEntry = peekHistory(rec, direction);
    if (nextEntry === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Build slot '${target}' ${direction} stack is empty.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    // call() respawns a dead engine, so the engine confirms every restore.
    if (client !== null) {
      const restoredCode = ensureCodeAndXml(nextEntry.code).code;
      await client.call("import_code", { code: restoredCode, mode: "replace" });
      const info = await client.call("get_build_info", {}).catch(() => nextEntry.buildInfo);
      client.recordLoadedBuild(restoredCode, info ?? undefined);
    }

    stepHistory(rec, direction, slotHistoryEntry(rec));
    rec.committedCode = nextEntry.code;
    rec.sourceLabel = nextEntry.sourceLabel;
    rec.buildInfo = nextEntry.buildInfo;
    rec.pendingRehydrate = false;
    rec.rev += 1;
    rec.lastLoadSnapshot = undefined;
    clearSlotRedTextGate(rec);
    host.getBridgePool()?.getElasticReadonlyPool()?.invalidateSlot(target);
    host.persistSlotsRecovery();
    if (client !== null) {
      await refreshSlotRedTextGate(rec, client).catch(() => markSlotRedTextProbeDegraded(rec));
    }

    return {
      ok: true,
      game: GAME_ID,
      action: direction,
      target,
      rev: rec.rev,
      undoDepth: rec.undoStack.length,
      redoDepth: rec.redoStack.length,
      sourceLabel: rec.sourceLabel,
    };
  };

  const bridgePool = host.getBridgePool();
  return bridgePool !== null ? bridgePool.runOnSlot(target, apply) : apply(null);
}
