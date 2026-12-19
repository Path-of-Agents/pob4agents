// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import {
  isSquireItemSetTitle,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
} from "@pob4agents/game-data";
import { captureDigest, diffDigest, statDrift } from "@pob4agents/lua-bridge";
import type {
  BuildSetEntry,
  BuildSetsSummary,
  SetSwitchDomain,
  TreeSpecEntry,
} from "@pob4agents/schema";
import { type AnalyzerWorker, readInteger, readRecordArray } from "./worker_adapter.js";

export type BuildDigestSnapshot = Awaited<ReturnType<typeof captureDigest>>;

export interface PlannedSwitch {
  readonly domain: SetSwitchDomain;
  readonly fromId: number | string | null;
  readonly toId: number | string;
  readonly fromTitle?: string | undefined;
  readonly toTitle?: string | undefined;
}

export interface RestoreSetSwitchOutcome {
  readonly restored: boolean;
  readonly restoreFallback?: string | undefined;
  readonly warning?: string | undefined;
  readonly error?: unknown;
}

const NUMERIC_ID_TEXT_RE = /^-?\d+(?:\.\d+)?$/;
const POSITIVE_INT_TEXT_RE = /^[1-9]\d*$/;

export function readSetId(raw: unknown): number | string | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (NUMERIC_ID_TEXT_RE.test(trimmed)) {
      if (!POSITIVE_INT_TEXT_RE.test(trimmed)) {
        return null;
      }
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) && String(parsed) === trimmed ? parsed : null;
    }
    return trimmed;
  }
  return null;
}

export function sameSetId(a: number | string | null, b: number | string | null): boolean {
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
  lang?: string | undefined,
): readonly TreeSpecEntry[] {
  const out: TreeSpecEntry[] = [];
  const classLocale = resolvePoe2ClassLocale(lang);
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
    const rawClassNameZh = readOptionalString(row, "classNameZh");
    const classNameZh =
      classLocale !== null
        ? resolveLocalizedPoe2ClassName(className, rawClassNameZh, classLocale)
        : rawClassNameZh?.trim() || undefined;
    const ascendClassName = readStringOr(row, "ascendClassName").trim() || undefined;
    const rawAscendClassNameZh = readOptionalString(row, "ascendClassNameZh");
    const ascendClassNameZh =
      classLocale !== null
        ? resolveLocalizedPoe2ClassName(ascendClassName, rawAscendClassNameZh, classLocale)
        : rawAscendClassNameZh?.trim() || undefined;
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

export async function fetchSetsSnapshot(
  worker: AnalyzerWorker,
  requiredDomains?: ReadonlySet<SetSwitchDomain>,
  options?: { readonly includeSquireItemSets?: boolean | undefined },
): Promise<BuildSetsSummary> {
  const shouldFetch = (domain: SetSwitchDomain): boolean =>
    requiredDomains === undefined || requiredDomains.has(domain);

  let activeItemSetId: number | string | null = null;
  let itemSets: readonly BuildSetEntry[] = [];
  if (shouldFetch("item_set")) {
    try {
      const res = await worker.call("list_items", {});
      activeItemSetId = readSetId(res.activeItemSetId);
      const normalized = normalizeBuildSetEntries(
        readRecordArray(res, "itemSets"),
        activeItemSetId,
        "Item Set",
      );
      itemSets =
        options?.includeSquireItemSets === true
          ? normalized
          : normalized.filter((entry) => entry.active || !isSquireItemSetTitle(entry.title));
    } catch (error) {
      if (requiredDomains?.has("item_set")) {
        throw wrapSnapshotError("ItemSet", error);
      }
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
      specs = normalizeTreeSpecEntries(
        readRecordArray(res, "specs"),
        activeSpecId,
        worker.getLocale?.(),
      );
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

export async function applyDomainSwitchRpc(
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

export async function captureFallbackCode(worker: AnalyzerWorker): Promise<string | null> {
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

function describeDigestDrift(
  before: BuildDigestSnapshot,
  after: BuildDigestSnapshot,
): string | null {
  const differing = statDrift(before.stats, after.stats);
  const diff = diffDigest(before, after);
  for (const row of diff.deltas) {
    if (!differing.includes(row.stat)) {
      differing.push(row.stat);
    }
  }
  if (before.primaryDpsKey !== after.primaryDpsKey) {
    differing.push("primaryDpsKey");
  }
  if (
    before.pointsUsed !== after.pointsUsed ||
    JSON.stringify(diff.pointsBefore) !== JSON.stringify(diff.pointsAfter)
  ) {
    differing.push("points");
  }
  if (diff.newWarnings.length > 0 || diff.resolvedWarnings.length > 0) {
    differing.push("warnings");
  }
  if (differing.length === 0) {
    return null;
  }
  const unique = [...new Set(differing)].sort();
  const sample = unique.slice(0, 5).join(", ");
  return `${unique.length} digest field(s) drifted after restore (${sample})`;
}

async function verifyRestoredDigest(
  worker: AnalyzerWorker,
  beforeDigest: BuildDigestSnapshot,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  try {
    const afterRestore = await captureDigest(worker);
    const drift = describeDigestDrift(beforeDigest, afterRestore);
    if (drift === null) {
      return { ok: true };
    }
    return { ok: false, reason: drift };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `post-restore captureDigest failed (${msg})` };
  }
}

async function restoreAppliedSwitches(
  worker: AnalyzerWorker,
  appliedSwitches: readonly PlannedSwitch[],
  fallbackCode: string | null,
): Promise<{
  readonly restored: boolean;
  readonly usedFallbackImport: boolean;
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
    return { restored: true, usedFallbackImport: false };
  }
  if (fallbackCode !== null && fallbackCode.length > 0) {
    try {
      await worker.call("import_code", { code: fallbackCode, mode: "replace" });
      const reason = restoreErr instanceof Error ? restoreErr.message : String(restoreErr);
      return {
        restored: true,
        usedFallbackImport: true,
        restoreFallback: `Direct set restore failed (${reason}); restored via import_code fallback.`,
      };
    } catch (fbErr) {
      return { restored: false, usedFallbackImport: true, error: fbErr };
    }
  }
  return { restored: false, usedFallbackImport: false, error: restoreErr };
}

/**
 * Restore all applied set switches in reverse order (with `import_code` fallback) and,
 * on normal `commit: false` paths, re-capture and compare the worker's digest against
 * `beforeDigest`. Any post-restore drift retries once via `import_code` when available,
 * and marks `restored: false` with an explicit warning if state still cannot be verified.
 */
export async function restoreAndVerifySetSwitch(
  worker: AnalyzerWorker,
  appliedSwitches: readonly PlannedSwitch[],
  fallbackCode: string | null,
  beforeDigest: BuildDigestSnapshot,
  verifyDigest: boolean,
): Promise<RestoreSetSwitchOutcome> {
  const base = await restoreAppliedSwitches(worker, appliedSwitches, fallbackCode);
  if (!base.restored) {
    return { restored: false, error: base.error };
  }
  if (!verifyDigest) {
    return {
      restored: true,
      ...(base.restoreFallback !== undefined ? { restoreFallback: base.restoreFallback } : {}),
    };
  }

  const firstCheck = await verifyRestoredDigest(worker, beforeDigest);
  if (firstCheck.ok) {
    return {
      restored: true,
      ...(base.restoreFallback !== undefined ? { restoreFallback: base.restoreFallback } : {}),
    };
  }

  if (!base.usedFallbackImport && fallbackCode !== null && fallbackCode.length > 0) {
    try {
      await worker.call("import_code", { code: fallbackCode, mode: "replace" });
    } catch (fbErr) {
      const fbMsg = fbErr instanceof Error ? fbErr.message : String(fbErr);
      return {
        restored: false,
        warning: `[set-restore-unverified] Post-restore state drift detected (${firstCheck.reason}) and import_code fallback failed (${fbMsg}); worker slot must be reloaded.`,
      };
    }
    const secondCheck = await verifyRestoredDigest(worker, beforeDigest);
    if (secondCheck.ok) {
      return {
        restored: true,
        restoreFallback: `Post-restore state drift detected (${firstCheck.reason}); restored and verified via import_code fallback.`,
      };
    }
    return {
      restored: false,
      warning: `[set-restore-unverified] Post-restore state remained drifted after import_code fallback (${secondCheck.reason}); worker slot must be reloaded.`,
    };
  }

  return {
    restored: false,
    ...(base.restoreFallback !== undefined ? { restoreFallback: base.restoreFallback } : {}),
    warning: `[set-restore-unverified] Post-restore state verification failed (${firstCheck.reason}); worker slot must be reloaded.`,
  };
}
