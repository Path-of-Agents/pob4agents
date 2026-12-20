// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readOptionalNumber, readOptionalString } from "@pob4agents/core";

import type { EngineMethodParams } from "../bridge/methods.js";
import { captureDigest, diffDigest, headlineFromDigest } from "./digest.js";
import { DERIVED_CACHE_STAT_KEYS, stripPobEscapes } from "./helpers.js";
import type {
  BuildDigest,
  BuildScope,
  BuildSnapshot,
  CowSnapshotOptions,
  CowSnapshotResult,
  SnapshotWorker,
  VerifyBuildResult,
} from "./types.js";
import { verifyBuildRestored } from "./verify.js";

export function supportsCowSnapshot(worker: SnapshotWorker): boolean {
  return worker.getCaps().cowSnapshot === true;
}

function captureDerivedStats(
  stats: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!stats) {
    return out;
  }
  for (const key of keys) {
    if (stats[key] !== undefined) {
      out[key] = stats[key];
    }
  }
  return out;
}

export async function takeSnapshot(
  worker: SnapshotWorker,
  options: {
    readonly preferCow?: boolean | undefined;
    readonly freshFallback?: boolean | undefined;
    readonly code?: string | null | undefined;
    readonly baselineDigest?: BuildDigest | undefined;
    readonly derivedStatKeys?: readonly string[] | undefined;
  } = {},
): Promise<BuildSnapshot> {
  const preferCow = options.preferCow ?? true;
  const derivedKeys = options.derivedStatKeys ?? DERIVED_CACHE_STAT_KEYS;
  const capturedLevel =
    options.baselineDigest !== undefined
      ? (readOptionalNumber(options.baselineDigest.buildInfo, "level") ?? null)
      : null;
  const capturedDerivedStats = captureDerivedStats(options.baselineDigest?.stats, derivedKeys);

  if (preferCow && supportsCowSnapshot(worker)) {
    const gen = worker.getGeneration();
    const res = await worker.call("cow_snapshot", {
      isolateDerivedStats: [...derivedKeys],
    });
    const snapId = readOptionalString(res, "snapId");
    if (snapId && snapId.length > 0) {
      let fallbackCode = options.code ?? (options.freshFallback ? null : worker.lastGoodCode);
      if (!fallbackCode) {
        try {
          const exported = await worker.call("export_code", {});
          const codeStr = readOptionalString(exported, "code");
          fallbackCode = codeStr && codeStr.length > 0 ? codeStr : null;
        } catch {
          fallbackCode = null;
        }
      }
      return {
        kind: "cow",
        token: snapId,
        fallbackCode,
        generation: gen,
        capturedLevel,
        capturedDerivedStats,
      };
    }
  }

  let code = options.code ?? null;
  if (!code) {
    const exported = await worker.call("export_code", {});
    const codeStr = readOptionalString(exported, "code");
    if (!codeStr) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        "export_code returned empty code while taking build snapshot.",
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    code = codeStr;
  }
  return {
    kind: "code",
    token: code,
    fallbackCode: code,
    generation: null,
    capturedLevel,
    capturedDerivedStats,
  };
}

export async function dropSnapshot(
  worker: SnapshotWorker,
  snap: BuildSnapshot | null,
): Promise<void> {
  if (snap === null || snap.kind !== "cow") {
    return;
  }
  if (snap.generation !== null && worker.getGeneration() !== snap.generation) {
    return;
  }
  try {
    await worker.call("cow_drop", { snapId: snap.token });
  } catch {
    // Best-effort snapshot release.
  }
}

export async function fallBackToCode(
  worker: SnapshotWorker,
  snap: BuildSnapshot,
  reason: string,
  generationBefore?: number | null,
): Promise<string> {
  if (!snap.fallbackCode) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      `${reason}; no saved build code to restore from`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  await dropSnapshot(worker, snap);
  const restartedAndRestored =
    generationBefore !== undefined &&
    generationBefore !== null &&
    worker.getGeneration() !== generationBefore &&
    worker.lastGoodCode === snap.fallbackCode &&
    worker.hasLoadedBuild;

  let how: string;
  if (restartedAndRestored) {
    how = "the engine restart already restored the saved build code";
  } else {
    await worker.call("import_code", { code: snap.fallbackCode, mode: "replace" });
    how = "restored by re-importing the saved build code";
  }
  snap.kind = "code";
  snap.token = snap.fallbackCode;
  snap.generation = null;
  return `${reason}; ${how}`;
}

async function flushDerivedStatsAfterCowRestore(
  worker: SnapshotWorker,
  snap: BuildSnapshot,
  derivedKeys: readonly string[],
  differing: readonly string[] | undefined,
): Promise<void> {
  const caps = worker.getCaps();
  const derivedKeySet = new Set(derivedKeys);
  const onlyDerivedDiffered =
    differing !== undefined &&
    differing.length > 0 &&
    differing.every((key) => derivedKeySet.has(key));
  if (caps.clearDerivedCache === true) {
    try {
      const clearRes = await worker.call("clear_derived_cache", {
        stats: [...derivedKeys],
        baseline: snap.capturedDerivedStats,
      });
      if (clearRes.matchesBaseline === true && onlyDerivedDiffered) {
        return;
      }
    } catch {
      // Optional engine capability; proceed with level + pump resync.
    }
  }
  if (snap.capturedLevel !== null) {
    try {
      await worker.call("set_build_field", {
        field: "level",
        value: snap.capturedLevel,
      });
    } catch {
      // Non-fatal if engine does not implement set_build_field.
    }
  }
  try {
    await worker.call("pump", { seconds: 0 });
  } catch {
    // Best-effort full recalculation pump.
  }
}

export async function restoreSnapshot(
  worker: SnapshotWorker,
  snap: BuildSnapshot,
  options: {
    readonly drop?: boolean | undefined;
    readonly rebuild?: boolean | undefined;
    readonly derivedStatKeys?: readonly string[] | undefined;
  } = {},
): Promise<string | null> {
  const drop = options.drop ?? false;
  const rebuild = options.rebuild ?? true;
  const derivedKeys = options.derivedStatKeys ?? DERIVED_CACHE_STAT_KEYS;

  if (snap.kind === "cow") {
    let reason = "the engine restarted since the CoW snapshot";
    let generationBefore: number | null = null;
    if (snap.generation === null || worker.getGeneration() === snap.generation) {
      generationBefore = worker.getGeneration();
      const params: EngineMethodParams["cow_restore"] = {
        snapId: snap.token,
        clearDerivedStats: [...derivedKeys],
        ...(drop ? { drop: true } : {}),
        ...(rebuild ? {} : { rebuild: false }),
      };
      try {
        await worker.call("cow_restore", params);
        return null;
      } catch (error) {
        if (!snap.fallbackCode) {
          throw error;
        }
        const raw = error instanceof Error ? error.message : String(error);
        const firstLine = stripPobEscapes(raw).split(/\r?\n/)[0]?.trim() || "CoW restore error";
        reason = `CoW restore failed (${firstLine.slice(0, 200)})`;
      }
    }
    return fallBackToCode(worker, snap, reason, generationBefore);
  }

  await worker.call("import_code", { code: snap.token, mode: "replace" });
  return null;
}

export class BuildTransaction {
  readonly worker: SnapshotWorker;
  readonly scope: BuildScope;
  readonly willCommit: boolean;
  readonly derivedStatKeys: readonly string[];

  base: BuildSnapshot | null = null;
  beforeCode: string | null = null;
  verifyDigest: BuildDigest | null = null;
  stale = false;
  readonly notes: string[] = [];

  private sentAt: number | null = null;
  private entryCode: string | null = null;
  private closed = false;
  private committed = false;

  constructor(
    worker: SnapshotWorker,
    options: {
      readonly scope?: BuildScope | undefined;
      readonly willCommit?: boolean | undefined;
      readonly derivedStatKeys?: readonly string[] | undefined;
    } = {},
  ) {
    this.worker = worker;
    this.scope = options.scope ?? "ACTIVE_SETS";
    this.willCommit = options.willCommit ?? false;
    this.derivedStatKeys = options.derivedStatKeys ?? DERIVED_CACHE_STAT_KEYS;
  }

  get useCow(): boolean {
    return this.scope === "ACTIVE_SETS" && !this.willCommit && supportsCowSnapshot(this.worker);
  }

  async begin(baselineDigest?: BuildDigest): Promise<void> {
    this.entryCode = this.worker.lastGoodCode;
    if (baselineDigest !== undefined) {
      this.verifyDigest = baselineDigest;
    }
    this.base = await takeSnapshot(this.worker, {
      preferCow: this.useCow,
      freshFallback: true,
      code: this.worker.lastGoodCode,
      baselineDigest,
      derivedStatKeys: this.derivedStatKeys,
    });
    this.beforeCode = this.base.kind === "code" ? this.base.token : this.base.fallbackCode;
    this.sentAt = this.worker.getRequestCount();
  }

  async fresh(): Promise<void> {
    if (this.stale) {
      await this.worker.call("pump", { seconds: 0 });
      this.stale = false;
    }
  }

  async rollback(): Promise<string | null> {
    if (this.closed) {
      return null;
    }
    const untouched = this.sentAt !== null && this.worker.getRequestCount() === this.sentAt;
    if (untouched) {
      await this.release();
      return null;
    }
    this.closed = true;
    if (this.base === null) {
      return null;
    }
    const note = await restoreSnapshot(this.worker, this.base, {
      drop: true,
      rebuild: true,
      derivedStatKeys: this.derivedStatKeys,
    });
    if (!this.committed) {
      this.worker.lastGoodCode = this.entryCode;
    }
    if (note) {
      this.notes.push(note);
    }
    return note;
  }

  async verify(beforeDigest: BuildDigest): Promise<VerifyBuildResult> {
    if (this.base === null) {
      return { verified: true, detail: "no snapshot to verify" };
    }
    await this.fresh();
    if (this.base.kind !== "cow") {
      return verifyBuildRestored(this.worker, beforeDigest, { code: this.base.token });
    }

    let check = await verifyBuildRestored(this.worker, beforeDigest);
    if (check.verified) {
      return check;
    }

    // #34-B4 mitigation: explicitly isolate/clear derived stats (e.g. Tribute) and
    // force level + pump recalculation before declaring drift and falling back to re-import.
    await flushDerivedStatsAfterCowRestore(
      this.worker,
      this.base,
      this.derivedStatKeys,
      check.differing,
    );
    check = await verifyBuildRestored(this.worker, beforeDigest);
    if (check.verified || !this.base.fallbackCode) {
      return check;
    }

    const note = await fallBackToCode(
      this.worker,
      this.base,
      `CoW restore drifted (${check.detail})`,
    );
    this.notes.push(note);
    const recheck = await verifyBuildRestored(this.worker, beforeDigest, {
      code: this.base.token,
    });
    return { ...recheck, fallback: note };
  }

  async rollbackVerified(beforeDigest: BuildDigest): Promise<VerifyBuildResult> {
    const note = await this.rollback();
    const check = await this.verify(beforeDigest);
    if (note && !check.fallback) {
      return { ...check, fallback: note };
    }
    return check;
  }

  async release(): Promise<void> {
    this.closed = true;
    await dropSnapshot(this.worker, this.base);
  }

  async commit(): Promise<string> {
    // Export while the snapshot is still held: if the engine cannot export the edited
    // build, the edit is undone instead of left in the engine behind the slot's record.
    let exported: Readonly<Record<string, unknown>>;
    try {
      exported = await this.worker.call("export_code", {});
    } catch (error) {
      await this.rollback().catch(() => null);
      throw error;
    }
    await this.release();
    this.committed = true;
    const afterCode = readOptionalString(exported, "code") ?? "";
    if (afterCode.length > 0) {
      this.worker.lastGoodCode = afterCode;
      this.worker.hasLoadedBuild = true;
    }
    return afterCode;
  }

  isCommitted(): boolean {
    return this.committed;
  }
}

export async function withCowSnapshot<T>(
  worker: SnapshotWorker,
  mutateFn: (worker: SnapshotWorker) => Promise<T>,
  options: CowSnapshotOptions = {},
): Promise<CowSnapshotResult<T>> {
  const apply = options.apply ?? false;
  const scope = options.scope ?? "ACTIVE_SETS";
  const verifyRestore = options.verifyRestore ?? true;
  const derivedKeys = options.isolatedDerivedStats ?? DERIVED_CACHE_STAT_KEYS;

  const digestBefore = await captureDigest(worker);
  const tx = new BuildTransaction(worker, {
    scope,
    willCommit: apply,
    derivedStatKeys: derivedKeys,
  });
  await tx.begin(digestBefore);

  let detail: T;
  let digestAfter: BuildDigest;
  try {
    detail = await mutateFn(worker);
    digestAfter = await captureDigest(worker);
  } catch (error) {
    try {
      await tx.rollbackVerified(digestBefore);
    } catch {
      // Preserve original mutation error.
    }
    throw error;
  }

  const diff = diffDigest(digestBefore, digestAfter);
  let verified = true;
  let mode: string;

  if (apply) {
    await tx.commit();
    mode = "APPLIED";
  } else {
    if (verifyRestore) {
      const check = await tx.rollbackVerified(digestBefore);
      verified = check.verified;
      if (!check.verified && tx.notes.length === 0) {
        tx.notes.push(`restore check: ${check.detail}`);
      }
    } else {
      await tx.rollback();
    }
    mode = "WHAT-IF (not applied; pass --apply to persist)";
  }

  const restoreFallback = tx.notes.length > 0 ? tx.notes.join("; ") : undefined;
  return {
    game: "poe2",
    applied: apply,
    mode,
    detail,
    before: headlineFromDigest(digestBefore),
    after: headlineFromDigest(digestAfter),
    beforeStats: digestBefore.stats,
    afterStats: digestAfter.stats,
    diff,
    verified,
    ...(restoreFallback !== undefined ? { restoreFallback } : {}),
  };
}
