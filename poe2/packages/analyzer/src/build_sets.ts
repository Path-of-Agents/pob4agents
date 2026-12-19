// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeTransport,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  readStringOr,
} from "@pob4agents/core";
import { isSquireItemSetTitle } from "@pob4agents/game-data";
import {
  captureDigest,
  type DigestDiff,
  diffDigest,
  type HeadlineDigest,
  headlineFromDigest,
} from "@pob4agents/lua-bridge";
import type {
  BuildSetsSummary,
  SetSwitchAppliedEntry,
  SetSwitchDomain,
  WhatIfMetricDelta,
} from "@pob4agents/schema";
import {
  applyDomainSwitchRpc,
  captureFallbackCode,
  fetchSetsSnapshot,
  type PlannedSwitch,
  readSetId,
  restoreAndVerifySetSwitch,
  sameSetId,
} from "./build_sets_snapshot.js";
import { attachVersionStamp, type VersionStampMeta } from "./version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  makeNoOpError,
  roundTo,
  workerStampOptions,
} from "./worker_adapter.js";

export { normalizeBuildSetEntries, normalizeTreeSpecEntries } from "./build_sets_snapshot.js";

export interface BuildSetsResult extends BuildSetsSummary, VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
}

export interface SetSwitchTargetSpec {
  readonly itemSetId?: number | string | undefined;
  readonly skillSetId?: number | string | undefined;
  readonly specId?: number | undefined;
  readonly configSetId?: number | string | undefined;
}

export interface EvaluateSetSwitchOptions {
  readonly commit?: boolean | undefined;
  readonly target?: string | undefined;
}

export interface SetSwitchResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly target: string;
  readonly committed: boolean;
  readonly restored: boolean;
  readonly switches: readonly SetSwitchAppliedEntry[];
  readonly delta: Readonly<Record<string, WhatIfMetricDelta>>;
  readonly before: HeadlineDigest;
  readonly after: HeadlineDigest;
  readonly diff: DigestDiff;
  readonly restoreFallback?: string | undefined;
  readonly undoDepth?: number | undefined;
  readonly redoDepth?: number | undefined;
  readonly warnings?: readonly string[] | undefined;
}

function buildDeltaMap(diff: DigestDiff): Record<string, WhatIfMetricDelta> {
  const out: Record<string, WhatIfMetricDelta> = {};
  for (const row of diff.deltas) {
    if (
      typeof row.before === "number" &&
      typeof row.after === "number" &&
      row.delta !== null &&
      Number.isFinite(row.before) &&
      Number.isFinite(row.after)
    ) {
      out[row.stat] = {
        before: roundTo(row.before, 2),
        after: roundTo(row.after, 2),
        delta: roundTo(row.delta, 2),
        deltaPct: row.pct !== null && Number.isFinite(row.pct) ? roundTo(row.pct, 2) : null,
      };
    }
  }
  return out;
}

/**
 * Inspect all build multi-set lists (`ItemSet`, `SkillSet`, `TreeSpec`, `ConfigSet`)
 * and their currently active IDs via native `bridge.lua` RPCs.
 */
export async function inspectBuildSets(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
): Promise<BuildSetsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const summary = await fetchSetsSnapshot(worker);
  const info = await fetchBuildInfoOrEmpty(worker);
  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      ...summary,
    },
    workerStampOptions(worker, info),
  );
}

function resolvePlannedSwitch(
  domain: SetSwitchDomain,
  label: string,
  requestedRaw: number | string,
  currentId: number | string | null,
  available: readonly { readonly id: number | string; readonly title: string }[],
): PlannedSwitch | null {
  const requested = readSetId(requestedRaw);
  if (requested === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid ${label} ID '${echoArg(String(requestedRaw))}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (
    domain === "tree_spec" &&
    (typeof requested !== "number" || !Number.isSafeInteger(requested) || requested <= 0)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid ${label} index '${echoArg(String(requestedRaw))}'; expected positive safe 1-based integer.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const matched = available.find((entry) => sameSetId(entry.id, requested));
  if (available.length > 0 && matched === undefined) {
    const availIds = available.map((e) => `${e.id} (${e.title})`).join(", ");
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `${label} '${echoArg(String(requested))}' not found. Available: ${availIds}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const canonicalToId = matched !== undefined ? matched.id : requested;
  if (sameSetId(currentId, canonicalToId)) {
    return null;
  }
  const fromEntry = available.find((entry) => sameSetId(entry.id, currentId));
  return {
    domain,
    fromId: currentId,
    toId: canonicalToId,
    ...(fromEntry !== undefined ? { fromTitle: fromEntry.title } : {}),
    ...(matched !== undefined ? { toTitle: matched.title } : {}),
  };
}

function collectRequestedDomains(targetSpec: SetSwitchTargetSpec): Set<SetSwitchDomain> {
  const domains = new Set<SetSwitchDomain>();
  if (targetSpec.specId !== undefined) domains.add("tree_spec");
  if (targetSpec.itemSetId !== undefined) domains.add("item_set");
  if (targetSpec.skillSetId !== undefined) domains.add("skill_set");
  if (targetSpec.configSetId !== undefined) domains.add("config_set");
  return domains;
}

function planSetSwitches(
  targetSpec: SetSwitchTargetSpec,
  currentSets: BuildSetsSummary,
): PlannedSwitch[] {
  const planned: PlannedSwitch[] = [];
  if (targetSpec.specId !== undefined) {
    const sw = resolvePlannedSwitch(
      "tree_spec",
      "TreeSpec",
      targetSpec.specId,
      currentSets.activeSpecId,
      currentSets.specs,
    );
    if (sw !== null) planned.push(sw);
  }
  const requestedItemSetId = targetSpec.itemSetId;
  if (requestedItemSetId !== undefined) {
    const requestedSquireSet = currentSets.itemSets.find(
      (entry) => sameSetId(entry.id, requestedItemSetId) && isSquireItemSetTitle(entry.title),
    );
    if (requestedSquireSet !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `ItemSet '${echoArg(String(requestedSquireSet.id))}' (${echoArg(requestedSquireSet.title)}) is a Knight Squire [Squire] equipment set and cannot be activated as player equipment.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const sw = resolvePlannedSwitch(
      "item_set",
      "ItemSet",
      requestedItemSetId,
      currentSets.activeItemSetId,
      currentSets.itemSets.filter((entry) => entry.active || !isSquireItemSetTitle(entry.title)),
    );
    if (sw !== null) planned.push(sw);
  }
  if (targetSpec.skillSetId !== undefined) {
    const sw = resolvePlannedSwitch(
      "skill_set",
      "SkillSet",
      targetSpec.skillSetId,
      currentSets.activeSkillSetId,
      currentSets.skillSets,
    );
    if (sw !== null) planned.push(sw);
  }
  if (targetSpec.configSetId !== undefined) {
    const sw = resolvePlannedSwitch(
      "config_set",
      "ConfigSet",
      targetSpec.configSetId,
      currentSets.activeConfigSetId,
      currentSets.configSets,
    );
    if (sw !== null) planned.push(sw);
  }
  return planned;
}

/**
 * Trial-switch (default `commit: false`) or commit (`commit: true`) any combination of
 * `ItemSet`, `SkillSet`, `TreeSpec`, and `ConfigSet`, computing before/after headline deltas.
 * When `commit: false` (or if switching/exporting throws), all switched sets are reliably
 * restored in reverse order inside `finally` with `import_code` fallback and post-restore
 * digest verification against `beforeDigest`.
 */
export async function evaluateSetSwitch(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  targetSpec: SetSwitchTargetSpec,
  options: EvaluateSetSwitchOptions = {},
): Promise<SetSwitchResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const commit = options.commit === true;
  const target = options.target ?? worker.slotName;
  const requestedDomains = collectRequestedDomains(targetSpec);

  if (requestedDomains.size === 0) {
    throw makeNoOpError(
      "No set switch target specified; pass at least one of itemSetId, skillSetId, specId, or configSetId (POE2-NO-OP).",
    );
  }

  const currentSets = await fetchSetsSnapshot(worker, requestedDomains, {
    includeSquireItemSets: requestedDomains.has("item_set"),
  });
  const planned = planSetSwitches(targetSpec, currentSets);
  if (planned.length === 0) {
    throw makeNoOpError("All requested set targets are already active (POE2-NO-OP).");
  }

  const beforeDigest = await captureDigest(worker);
  const beforeCodeForHistory = commit ? worker.lastGoodCode : null;
  const fallbackCode = await captureFallbackCode(worker);

  const appliedSwitches: PlannedSwitch[] = [];
  let committed = false;
  let restored = false;
  let restoreFallback: string | undefined;
  let restoreWarning: string | undefined;
  let caughtErr: unknown;
  let pendingRestoreErr: unknown;
  let afterDigest: Awaited<ReturnType<typeof captureDigest>> | undefined;
  let undoDepth: number | undefined;
  let redoDepth: number | undefined;

  try {
    for (const sw of planned) {
      await applyDomainSwitchRpc(worker, sw.domain, sw.toId);
      appliedSwitches.push(sw);
    }
    afterDigest = await captureDigest(worker);

    if (commit) {
      const exported = await worker.call("export_code", {});
      const afterCode = readStringOr(exported, "code").trim();
      if (afterCode.length === 0) {
        throw new AppError(
          "POE2-BRIDGE-ERROR",
          "BridgeError",
          "Committed set switch produced an empty build share code from export_code; rolling back.",
          { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
        );
      }
      worker.lastGoodCode = afterCode;
      worker.hasLoadedBuild = true;
      if (worker.slotHistory !== undefined) {
        worker.slotHistory.recordCommit(beforeCodeForHistory, afterCode);
        const depths = worker.slotHistory.getDepths();
        undoDepth = depths.undoDepth;
        redoDepth = depths.redoDepth;
      }
      committed = true;
    }
  } catch (error) {
    caughtErr = error;
    throw error;
  } finally {
    if (!committed && appliedSwitches.length > 0) {
      try {
        const outcome = await restoreAndVerifySetSwitch(
          worker,
          appliedSwitches,
          fallbackCode,
          beforeDigest,
          caughtErr === undefined,
        );
        restored = outcome.restored;
        restoreFallback = outcome.restoreFallback;
        restoreWarning = outcome.warning;
        if (!outcome.restored) {
          worker.hasLoadedBuild = false;
        }
        if (!outcome.restored && outcome.warning === undefined && caughtErr === undefined) {
          pendingRestoreErr =
            outcome.error ??
            new AppError(
              "POE2-BRIDGE-ERROR",
              "BridgeError",
              "Failed to restore build sets after trial switch.",
              { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
            );
        }
      } catch (restoreCrash) {
        worker.hasLoadedBuild = false;
        if (caughtErr === undefined) {
          pendingRestoreErr = restoreCrash;
        }
      }
    }
  }

  if (pendingRestoreErr !== undefined) {
    throw pendingRestoreErr;
  }

  const resolvedAfter = afterDigest ?? beforeDigest;
  const diff = diffDigest(beforeDigest, resolvedAfter);
  const delta = buildDeltaMap(diff);
  const info = await fetchBuildInfoOrEmpty(worker);

  const switches: SetSwitchAppliedEntry[] = appliedSwitches.map((sw) => ({
    domain: sw.domain,
    fromId: sw.fromId,
    toId: sw.toId,
    ...(sw.fromTitle !== undefined ? { fromTitle: sw.fromTitle } : {}),
    ...(sw.toTitle !== undefined ? { toTitle: sw.toTitle } : {}),
  }));

  const warnings: string[] = [];
  if (restoreFallback !== undefined) {
    warnings.push(restoreFallback);
  }
  if (restoreWarning !== undefined) {
    warnings.push(restoreWarning);
  }

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      target,
      committed,
      restored,
      switches,
      delta,
      before: headlineFromDigest(beforeDigest),
      after: headlineFromDigest(resolvedAfter),
      diff,
      ...(restoreFallback !== undefined ? { restoreFallback } : {}),
      ...(undoDepth !== undefined ? { undoDepth } : {}),
      ...(redoDepth !== undefined ? { redoDepth } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    workerStampOptions(worker, info),
  );
}
