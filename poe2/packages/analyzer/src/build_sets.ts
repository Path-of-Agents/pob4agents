// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeTransport,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  readOptionalBoolean,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import {
  captureDigest,
  type DigestDiff,
  diffDigest,
  type HeadlineDigest,
  headlineFromDigest,
} from "@pob4agents/lua-bridge";
import type {
  BuildSetEntry,
  BuildSetsSummary,
  SetSwitchAppliedEntry,
  SetSwitchDomain,
  TreeSpecEntry,
  WhatIfMetricDelta,
} from "@pob4agents/schema";
import { attachVersionStamp, type VersionStampMeta } from "./version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  makeNoOpError,
  readInteger,
  readRecordArray,
  roundTo,
  workerStampOptions,
} from "./worker_adapter.js";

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

function readSetId(raw: unknown): number | string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.trunc(raw);
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      return Number.parseInt(trimmed, 10);
    }
    return trimmed;
  }
  return null;
}

function sameSetId(a: number | string | null, b: number | string | null): boolean {
  if (a === null || b === null) {
    return false;
  }
  return String(a) === String(b);
}

export function normalizeBuildSetEntries(
  rawSets: readonly Readonly<Record<string, unknown>>[],
  activeId: number | string | null,
  fallbackPrefix = "Set",
): readonly BuildSetEntry[] {
  const out: BuildSetEntry[] = [];
  for (const row of rawSets) {
    const id = readSetId(row.id);
    if (id === null) {
      continue;
    }
    const rawTitle = readStringOr(row, "title").trim();
    const title =
      rawTitle.length > 0 ? rawTitle : String(id) === "1" ? "Default" : `${fallbackPrefix} #${id}`;
    out.push({
      id,
      title,
      active: sameSetId(id, activeId),
    });
  }
  return out;
}

export function normalizeTreeSpecEntries(
  rawSpecs: readonly Readonly<Record<string, unknown>>[],
  activeSpecId: number | null,
): readonly TreeSpecEntry[] {
  const out: TreeSpecEntry[] = [];
  for (let i = 0; i < rawSpecs.length; i += 1) {
    const row = rawSpecs[i];
    if (row === undefined) {
      continue;
    }
    const id = readInteger(row, "index", readInteger(row, "id", i + 1));
    if (id <= 0) {
      continue;
    }
    const rawTitle = readStringOr(row, "title").trim();
    const title = rawTitle.length > 0 ? rawTitle : id === 1 ? "Default" : `Tree #${id}`;
    const treeVersion = readStringOr(row, "treeVersion").trim() || undefined;
    const className = readStringOr(row, "className").trim() || undefined;
    const classNameZh = readStringOr(row, "classNameZh").trim() || undefined;
    const ascendClassName = readStringOr(row, "ascendClassName").trim() || undefined;
    const ascendClassNameZh = readStringOr(row, "ascendClassNameZh").trim() || undefined;
    const pointsRaw = readOptionalNumber(row, "points");
    const points =
      pointsRaw !== undefined && Number.isFinite(pointsRaw) && pointsRaw >= 0
        ? Math.trunc(pointsRaw)
        : undefined;
    const active =
      activeSpecId !== null ? id === activeSpecId : readOptionalBoolean(row, "active") === true;

    out.push({
      id,
      title,
      active,
      ...(treeVersion !== undefined ? { treeVersion } : {}),
      ...(className !== undefined ? { className } : {}),
      ...(classNameZh !== undefined && classNameZh !== className ? { classNameZh } : {}),
      ...(ascendClassName !== undefined ? { ascendClassName } : {}),
      ...(ascendClassNameZh !== undefined && ascendClassNameZh !== ascendClassName
        ? { ascendClassNameZh }
        : {}),
      ...(points !== undefined ? { points } : {}),
    });
  }
  return out;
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

function wrapSnapshotError(label: string, error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return new AppError(
    "POE2-BRIDGE-ERROR",
    "BridgeError",
    `Failed to inspect ${label} before set switch: ${msg}`,
    { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE, cause: error },
  );
}

async function fetchSetsSnapshot(
  worker: AnalyzerWorker,
  requiredDomains?: ReadonlySet<SetSwitchDomain>,
): Promise<BuildSetsSummary> {
  const shouldFetch = (domain: SetSwitchDomain): boolean =>
    requiredDomains === undefined || requiredDomains.has(domain);

  let activeItemSetId: number | string | null = null;
  let itemSets: readonly BuildSetEntry[] = [];
  if (shouldFetch("item_set")) {
    try {
      const res = await worker.call("list_items", {});
      activeItemSetId = readSetId(res.activeItemSetId);
      itemSets = normalizeBuildSetEntries(
        readRecordArray(res, "itemSets"),
        activeItemSetId,
        "Item Set",
      );
    } catch (error) {
      if (requiredDomains?.has("item_set")) {
        throw wrapSnapshotError("ItemSet", error);
      }
      // Graceful fallback when RPC is unavailable in minimal mocks during read-only inspection.
    }
  }

  let activeSkillSetId: number | string | null = null;
  let skillSets: readonly BuildSetEntry[] = [];
  if (shouldFetch("skill_set")) {
    try {
      const res = await worker.call("list_skills", {});
      activeSkillSetId = readSetId(res.activeSkillSetId);
      skillSets = normalizeBuildSetEntries(
        readRecordArray(res, "skillSets"),
        activeSkillSetId,
        "Skill Set",
      );
    } catch (error) {
      if (requiredDomains?.has("skill_set")) {
        throw wrapSnapshotError("SkillSet", error);
      }
    }
  }

  let activeSpecId: number | null = null;
  let specs: readonly TreeSpecEntry[] = [];
  if (shouldFetch("tree_spec")) {
    try {
      const res = await worker.call("list_specs", {});
      const rawActive = readInteger(res, "activeSpec", 0);
      activeSpecId = rawActive > 0 ? rawActive : null;
      specs = normalizeTreeSpecEntries(readRecordArray(res, "specs"), activeSpecId);
    } catch (error) {
      if (requiredDomains?.has("tree_spec")) {
        throw wrapSnapshotError("TreeSpec", error);
      }
    }
  }

  let activeConfigSetId: number | string | null = null;
  let configSets: readonly BuildSetEntry[] = [];
  if (shouldFetch("config_set")) {
    try {
      const res = await worker.call("list_config", {});
      activeConfigSetId = readSetId(res.activeConfigSetId);
      configSets = normalizeBuildSetEntries(
        readRecordArray(res, "configSets"),
        activeConfigSetId,
        "Config Set",
      );
    } catch (error) {
      if (requiredDomains?.has("config_set")) {
        throw wrapSnapshotError("ConfigSet", error);
      }
    }
  }

  return {
    activeItemSetId,
    itemSets,
    activeSkillSetId,
    skillSets,
    activeSpecId,
    specs,
    activeConfigSetId,
    configSets,
  };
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

interface PlannedSwitch {
  readonly domain: SetSwitchDomain;
  readonly fromId: number | string | null;
  readonly toId: number | string;
  readonly fromTitle?: string | undefined;
  readonly toTitle?: string | undefined;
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
  if (domain === "tree_spec" && (typeof requested !== "number" || requested <= 0)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid ${label} index '${echoArg(String(requestedRaw))}'; expected positive 1-based integer.`,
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

async function applyDomainSwitchRpc(
  worker: AnalyzerWorker,
  domain: SetSwitchDomain,
  targetId: number | string,
): Promise<void> {
  switch (domain) {
    case "tree_spec":
      await worker.call("set_active_spec", { index: Number(targetId) });
      return;
    case "item_set":
      await worker.call("set_item_set", { id: targetId });
      return;
    case "skill_set":
      await worker.call("set_skill_set", { id: targetId });
      return;
    case "config_set":
      await worker.call("set_config_set", { id: targetId });
      return;
  }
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
  if (targetSpec.itemSetId !== undefined) {
    const sw = resolvePlannedSwitch(
      "item_set",
      "ItemSet",
      targetSpec.itemSetId,
      currentSets.activeItemSetId,
      currentSets.itemSets,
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

async function captureFallbackCode(worker: AnalyzerWorker): Promise<string | null> {
  if (worker.lastGoodCode !== null && worker.lastGoodCode.length > 0) {
    return worker.lastGoodCode;
  }
  try {
    const exp = await worker.call("export_code", {});
    const codeStr = readStringOr(exp, "code").trim();
    return codeStr.length > 0 ? codeStr : null;
  } catch {
    return null;
  }
}

async function restoreAppliedSwitches(
  worker: AnalyzerWorker,
  appliedSwitches: readonly PlannedSwitch[],
  fallbackCode: string | null,
): Promise<{
  readonly restored: boolean;
  readonly restoreFallback?: string | undefined;
  readonly error?: unknown;
}> {
  let restoreErr: unknown;
  for (let i = appliedSwitches.length - 1; i >= 0; i -= 1) {
    const sw = appliedSwitches[i];
    if (sw === undefined) {
      continue;
    }
    if (sw.fromId === null) {
      restoreErr = new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `Cannot directly restore ${sw.domain}: original active set ID was unavailable.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
      break;
    }
    try {
      await applyDomainSwitchRpc(worker, sw.domain, sw.fromId);
    } catch (err) {
      restoreErr = err;
      break;
    }
  }
  if (restoreErr === undefined) {
    return { restored: true };
  }
  if (fallbackCode !== null && fallbackCode.length > 0) {
    try {
      await worker.call("import_code", { code: fallbackCode, mode: "replace" });
      const reason = restoreErr instanceof Error ? restoreErr.message : String(restoreErr);
      return {
        restored: true,
        restoreFallback: `Direct set restore failed (${reason}); restored via import_code fallback.`,
      };
    } catch (fbErr) {
      return { restored: false, error: fbErr };
    }
  }
  return { restored: false, error: restoreErr };
}

/**
 * Trial-switch (default `commit: false`) or commit (`commit: true`) any combination of
 * `ItemSet`, `SkillSet`, `TreeSpec`, and `ConfigSet`, computing before/after headline deltas.
 * When `commit: false` (or if switching/exporting throws), all switched sets are reliably
 * restored in reverse order inside `finally` with `import_code` fallback.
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

  const currentSets = await fetchSetsSnapshot(worker, requestedDomains);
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
      const outcome = await restoreAppliedSwitches(worker, appliedSwitches, fallbackCode);
      restored = outcome.restored;
      restoreFallback = outcome.restoreFallback;
      if (!outcome.restored && caughtErr === undefined) {
        pendingRestoreErr =
          outcome.error ??
          new AppError(
            "POE2-BRIDGE-ERROR",
            "BridgeError",
            "Failed to restore build sets after trial switch.",
            { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
          );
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
