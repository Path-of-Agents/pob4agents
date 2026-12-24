// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { boundLongTokens, EXIT_CODES, redactSecrets } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  isProgrammingError,
  resolveProxy,
  UpdateAppError,
  validateProxyUrl,
} from "@pob4agents/platform";
import {
  BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  buildPob2ManifestUrl,
  isGitCodeUrl,
  isRawDirectDisabled,
  resolveEngineRef,
  resolveMirror,
  resolveReleaseSource,
  rewriteGithubUrl,
  STATE_UP_TO_DATE,
  STATE_UPDATE_AVAILABLE,
} from "../constants.js";
import { createBootstrapPrecheckError, EngineLockError, isEngineLockTakeover } from "../errors.js";
import type { GitCodeWaiter } from "../net/gitcode_wait.js";
import { resolveHttpFetcher } from "../net/http_fetch.js";
import type { HttpFetcher } from "../net/http_types.js";
import { probeHeadOrRangeGet } from "../net/raw_direct.js";
import { channelJsonUrl } from "../net/releases.js";
import {
  assertEngineLockStillHeld,
  BACKUP_DIRNAME,
  backupFile,
  backupInTheWay,
  discardBackup,
  restoreInterruptedApply,
  STAGING_DIRNAME,
} from "./engine_lock.js";
import {
  safeRealpath,
  verifyPathWithinManagedRoot,
  verifyTargetWithinManagedRoot,
} from "./orphan_cleanup.js";
import { buildUserHint, saveUpdateState, type UpdateStateSnapshot } from "./state.js";

export interface EngineProbeResult {
  readonly ok: boolean;
  readonly pobVersion?: string | undefined;
  readonly error?: string | undefined;
  readonly [key: string]: unknown;
}

export type EngineProbeFn = (engineDir: string) => Promise<EngineProbeResult> | EngineProbeResult;

export interface BootstrapPrecheckOptions {
  readonly fetcher?: HttpFetcher | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly engineRef?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly probeUrl?: string | undefined;
  readonly gitcodeChannelUrl?: string | undefined;
  /** Set by explicit commands, whose fetches wait out a GitCode 403: such a 403 shows the host is reachable. */
  readonly gitcodeWait?: GitCodeWaiter | undefined;
}

export interface BootstrapPrecheckResult {
  readonly ok: true;
  readonly url: string;
  readonly status: number;
  readonly durationMs: number;
  readonly source: string;
  /**
   * The error this precheck would have thrown for the GitCode 403 it let through for a waiting
   * command; the caller throws it if the wait for that file gives up, so the end is as before.
   */
  readonly gitcodeRefusal?: UpdateAppError | undefined;
}

export interface ApplyStagedResult {
  readonly ok: boolean;
  readonly rolledBack: boolean;
  readonly probe: EngineProbeResult | null;
  readonly error?: string | undefined;
}

export function collectFilesMap(rootDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) {
      continue;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, full).replaceAll("\\", "/");
        out.set(rel, full);
      }
    }
  }
  return out;
}

/**
 * #TG-TS2 mandatory `<= 5s` fast connectivity precheck before full manifest/file downloads.
 * Fails fast with `POE2-BOOTSTRAP-PRECHECK-FAILED`, redacted proxy URL (safe on malformed
 * ports), actionable hints, and explicit prohibition against writing custom downloaders.
 */
export async function runBootstrapPrecheck(
  options: BootstrapPrecheckOptions = {},
): Promise<BootstrapPrecheckResult> {
  const env = options.env ?? process.env;
  const effTimeout = Math.min(
    Math.max(100, options.timeoutMs ?? BOOTSTRAP_PRECHECK_TIMEOUT_MS),
    BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  );
  const effProxy = resolveProxy(options.proxy, env);
  const effEngineRef = resolveEngineRef(options.engineRef);
  const rawManifestUrl = buildPob2ManifestUrl(effEngineRef);
  let effSource: string;
  let effMirror: string | null;

  try {
    if (effProxy !== null) {
      validateProxyUrl(effProxy);
    }
    effSource = resolveReleaseSource(options.source, env);
    effMirror = resolveMirror(options.mirror, env);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw createBootstrapPrecheckError(detail, {
      proxy: effProxy ?? undefined,
      source: options.source ?? undefined,
      mirror: options.mirror ?? undefined,
      timeoutMs: effTimeout,
      cause: err,
    });
  }

  const probeUrl =
    options.probeUrl ??
    (effSource === "gitcode"
      ? channelJsonUrl({
          source: effSource,
          mirror: effMirror,
          env,
          gitcodeChannelUrl: options.gitcodeChannelUrl,
        })
      : rewriteGithubUrl(rawManifestUrl, effMirror, env));
  const fetcher = resolveHttpFetcher({
    fetcher: options.fetcher,
    proxy: effProxy,
    env,
  });
  const started = Date.now();

  try {
    let effectiveProbeUrl = probeUrl;
    let resp = await probeHeadOrRangeGet(fetcher, effectiveProbeUrl, effTimeout, {
      avoidHead: effSource === "gitcode",
    });
    if (
      resp.status === 429 &&
      effMirror !== null &&
      effSource !== "gitcode" &&
      options.probeUrl === undefined &&
      !isRawDirectDisabled(env)
    ) {
      const remaining = effTimeout - (Date.now() - started);
      if (remaining > 0) {
        try {
          const directResp = await probeHeadOrRangeGet(fetcher, rawManifestUrl, remaining, {
            useRangeFallback: true,
          });
          if (directResp.status >= 200 && directResp.status < 400) {
            resp = directResp;
            effectiveProbeUrl = rawManifestUrl;
          }
        } catch {
          // Keep the mirror 429 error below when direct fallback is unreachable.
        }
      }
    }
    const refusal =
      resp.status < 200 || resp.status >= 400
        ? createBootstrapPrecheckError(`HTTP ${resp.status} from upstream`, {
            url: effectiveProbeUrl,
            proxy: effProxy ?? undefined,
            source: effSource,
            mirror: effMirror ?? undefined,
            timeoutMs: effTimeout,
          })
        : undefined;
    const gitcodeWillWait =
      options.gitcodeWait !== undefined && resp.status === 403 && isGitCodeUrl(effectiveProbeUrl);
    if (refusal !== undefined && !gitcodeWillWait) {
      throw refusal;
    }
    return {
      ok: true,
      url: effectiveProbeUrl,
      status: resp.status,
      durationMs: Math.max(0, Date.now() - started),
      source: effSource,
      ...(refusal !== undefined ? { gitcodeRefusal: refusal } : {}),
    };
  } catch (err) {
    if (
      isProgrammingError(err) ||
      (err instanceof UpdateAppError && err.contractCode === "POE2-BOOTSTRAP-PRECHECK-FAILED")
    ) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw createBootstrapPrecheckError(detail, {
      url: probeUrl,
      proxy: effProxy ?? undefined,
      source: effSource,
      mirror: effMirror ?? undefined,
      timeoutMs: effTimeout,
      cause: err,
    });
  }
}

function assertApplyBoundarySafe(
  eng: string,
  stagedFiles: ReadonlyMap<string, string>,
  deletedRelPaths: readonly string[],
): string {
  const engReal = safeRealpath(eng);
  if (engReal === null) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      "Refused engine file swap: cannot resolve managed engine directory realpath.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  for (const relPath of stagedFiles.keys()) {
    const check = verifyTargetWithinManagedRoot(eng, engReal, relPath, {
      forbidDirectoryTarget: true,
    });
    if (!check.safe) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Refused engine file write outside managed boundary: ${check.reason ?? relPath}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
  for (const relDel of deletedRelPaths) {
    const check = verifyTargetWithinManagedRoot(eng, engReal, relDel);
    if (!check.safe) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Refused engine file delete outside managed boundary: ${check.reason ?? relDel}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
  return engReal;
}

export async function applyStagedFilesWithGate(
  engineDir: string,
  stagedFiles: ReadonlyMap<string, string>,
  options: {
    readonly deletedRelPaths?: readonly string[] | undefined;
    readonly probeFn?: EngineProbeFn | undefined;
  } = {},
): Promise<ApplyStagedResult> {
  const eng = path.resolve(engineDir);
  const bakDir = path.join(eng, BACKUP_DIRNAME);
  const stagingDir = path.join(eng, STAGING_DIRNAME);
  const deletedRelPaths = options.deletedRelPaths ?? [];
  // Before the first write (restoring an interrupted swap writes), and outside the try below,
  // whose cleanup would delete the `.staging` of an updater that took the lock over during the
  // downloads. This is the one check every path passes before it swaps.
  assertEngineLockStillHeld(eng, "before this one applied its files");
  restoreInterruptedApply(eng);

  const blocked = backupInTheWay(eng);
  if (blocked !== null) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw new EngineLockError(blocked);
  }

  // Preflight every staged write target and every delete target BEFORE creating `.backup`
  // or touching any file on disk; abort immediately with zero side effects on symlink/junction
  // traversal or root escape.
  let engReal: string;
  try {
    engReal = assertApplyBoundarySafe(eng, stagedFiles, deletedRelPaths);
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }

  fs.mkdirSync(bakDir, { recursive: true });

  const backedUp: Array<readonly [string, string]> = [];
  const created: string[] = [];
  let kept = false;
  let rolledBack = false;

  const rollback = (): boolean => {
    let whole = true;
    for (let i = backedUp.length - 1; i >= 0; i -= 1) {
      const pair = backedUp[i];
      if (!pair) {
        continue;
      }
      const [dst, bak] = pair;
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (fs.existsSync(bak)) {
          fs.renameSync(bak, dst);
        }
      } catch {
        try {
          if (fs.existsSync(bak)) {
            fs.copyFileSync(bak, dst);
          }
        } catch {
          whole = false;
        }
      }
    }
    for (let i = created.length - 1; i >= 0; i -= 1) {
      const createdPath = created[i];
      if (!createdPath) {
        continue;
      }
      try {
        if (fs.existsSync(createdPath)) {
          fs.rmSync(createdPath, { force: true });
        }
      } catch {
        whole = false;
      }
    }
    return whole;
  };

  try {
    for (const [relPath, stagedSrc] of stagedFiles.entries()) {
      const dst = path.join(eng, relPath);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (fs.existsSync(dst)) {
        const bak = path.join(bakDir, relPath);
        backupFile(dst, bak);
        backedUp.push([dst, bak]);
      } else {
        created.push(dst);
      }
      fs.renameSync(stagedSrc, dst);
    }

    for (const relDel of deletedRelPaths) {
      const check = verifyPathWithinManagedRoot(eng, engReal, relDel);
      if (!check.safe || check.lstat === null || !check.lstat.isFile()) {
        continue;
      }
      const bak = path.join(bakDir, relDel);
      backupFile(check.fullPath, bak);
      backedUp.push([check.fullPath, bak]);
      fs.rmSync(check.fullPath, { force: true });
    }

    const probe = options.probeFn ? await options.probeFn(eng) : { ok: true };
    if (!probe.ok) {
      rolledBack = rollback();
      return {
        ok: false,
        rolledBack,
        probe,
        error: probe.error ?? "engine gate probe failed",
      };
    }
    kept = true;
    return { ok: true, rolledBack: false, probe };
  } catch (err) {
    rolledBack = rollback();
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, rolledBack, probe: null, error: detail };
  } finally {
    if (kept) {
      discardBackup(eng);
    } else if (rolledBack) {
      fs.rmSync(bakDir, { recursive: true, force: true });
    }
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function defaultEngineGateProbe(
  engineDir: string,
  options: {
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): EngineProbeResult {
  if (!isValidEngineDir(engineDir, { env: options.env, platform: options.platform })) {
    return {
      ok: false,
      error: `PoE2 engine layout incomplete at '${engineDir}' (requires PoE2/Launch.lua, runtime DLLs/luajit, and Data/bridge/bridge.lua).`,
    };
  }
  return { ok: true };
}

export function makeSnapshotRecord(
  stateName: string,
  engDir: string,
  rtDir: string,
  env: Readonly<NodeJS.ProcessEnv>,
  fields: Partial<UpdateStateSnapshot> = {},
  options: {
    readonly persist?: boolean | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): UpdateStateSnapshot {
  // Invariant: `up_to_date` and `updateAvailable: true` must never co-exist in one snapshot.
  const effectiveState =
    stateName === STATE_UP_TO_DATE && fields.updateAvailable === true
      ? STATE_UPDATE_AVAILABLE
      : stateName;
  // A network error may name a host built from a pasted --mirror (#TG-TS1).
  const cleanErr = fields.networkError ? boundLongTokens(redactSecrets(fields.networkError)) : null;
  const cleanPobToolsReason =
    typeof fields.pobToolsUpdateReason === "string"
      ? boundLongTokens(redactSecrets(fields.pobToolsUpdateReason))
      : fields.pobToolsUpdateReason;
  const snapshot: UpdateStateSnapshot = {
    game: "poe2",
    state: effectiveState,
    localPobVersion: fields.localPobVersion ?? null,
    remotePobVersion: fields.remotePobVersion ?? null,
    checkedAt: Date.now() / 1000,
    engineDir: engDir,
    networkError: cleanErr,
    userHint:
      fields.userHint ??
      buildUserHint(effectiveState, {
        localPobVersion: fields.localPobVersion,
        networkError: cleanErr,
        rolledBack: fields.rolledBack,
        source: fields.source,
      }),
    ...(fields.rolledBack !== undefined ? { rolledBack: fields.rolledBack } : {}),
    ...(fields.source !== undefined ? { source: fields.source } : {}),
    ...(fields.engineRef !== undefined ? { engineRef: fields.engineRef } : {}),
    ...(fields.remoteEngineRef !== undefined ? { remoteEngineRef: fields.remoteEngineRef } : {}),
    ...(fields.releaseTag !== undefined ? { releaseTag: fields.releaseTag } : {}),
    ...(fields.remoteReleaseTag !== undefined ? { remoteReleaseTag: fields.remoteReleaseTag } : {}),
    ...(fields.offline !== undefined ? { offline: fields.offline } : {}),
    ...(fields.updateAvailable !== undefined ? { updateAvailable: fields.updateAvailable } : {}),
    ...(fields.updateSkipped !== undefined ? { updateSkipped: fields.updateSkipped } : {}),
    ...(fields.gitcodeNotReady !== undefined ? { gitcodeNotReady: fields.gitcodeNotReady } : {}),
    ...(fields.pobManifestEtag !== undefined ? { pobManifestEtag: fields.pobManifestEtag } : {}),
    ...(fields.pobToolsVersion !== undefined ? { pobToolsVersion: fields.pobToolsVersion } : {}),
    ...(fields.pobToolsTag !== undefined ? { pobToolsTag: fields.pobToolsTag } : {}),
    ...(fields.dataVersion !== undefined ? { dataVersion: fields.dataVersion } : {}),
    ...(fields.remotePobToolsVersion !== undefined
      ? { remotePobToolsVersion: fields.remotePobToolsVersion }
      : {}),
    ...(fields.remotePobToolsTag !== undefined
      ? { remotePobToolsTag: fields.remotePobToolsTag }
      : {}),
    ...(fields.remoteDataVersion !== undefined
      ? { remoteDataVersion: fields.remoteDataVersion }
      : {}),
    ...(fields.pobToolsUpdateStatus !== undefined
      ? { pobToolsUpdateStatus: fields.pobToolsUpdateStatus }
      : {}),
    ...(cleanPobToolsReason !== undefined ? { pobToolsUpdateReason: cleanPobToolsReason } : {}),
    ...(fields.updatedFilesCount !== undefined
      ? { updatedFilesCount: fields.updatedFilesCount }
      : {}),
    ...(fields.deletedFilesCount !== undefined
      ? { deletedFilesCount: fields.deletedFilesCount }
      : {}),
    ...(fields.pobFilesChanged !== undefined ? { pobFilesChanged: fields.pobFilesChanged } : {}),
    ...(fields.pobFilesDeleted !== undefined ? { pobFilesDeleted: fields.pobFilesDeleted } : {}),
    ...(fields.signatureVerified !== undefined
      ? { signatureVerified: fields.signatureVerified }
      : {}),
    ...(fields.manifestSignatureVerified !== undefined
      ? { manifestSignatureVerified: fields.manifestSignatureVerified }
      : {}),
    ...(fields.pobToolsSignatureVerified !== undefined
      ? { pobToolsSignatureVerified: fields.pobToolsSignatureVerified }
      : {}),
    ...(fields.engineBundleSha256 !== undefined
      ? { engineBundleSha256: fields.engineBundleSha256 }
      : {}),
    ...(fields.zhPackBundleSha256 !== undefined
      ? { zhPackBundleSha256: fields.zhPackBundleSha256 }
      : {}),
    ...(fields.upstreamCommit !== undefined ? { upstreamCommit: fields.upstreamCommit } : {}),
    ...(fields.latestTreeVersion !== undefined
      ? { latestTreeVersion: fields.latestTreeVersion }
      : {}),
    ...(fields.engineDowngradeBlocked !== undefined
      ? { engineDowngradeBlocked: fields.engineDowngradeBlocked }
      : {}),
    ...(fields.engineUpdateSkippedReason !== undefined
      ? { engineUpdateSkippedReason: fields.engineUpdateSkippedReason }
      : {}),
    ...(fields.probe !== undefined ? { probe: fields.probe } : {}),
  };
  if (options.persist !== false) {
    saveUpdateState(snapshot, rtDir, env, { platform: options.platform });
  }
  return snapshot;
}

/**
 * The `update_available` snapshot of an update that stepped aside for another updater's lock,
 * `fields` describing what is installed. It is saved unless the lock was taken over midway
 * (`isEngineLockTakeover`): that updater may have saved its finished update already.
 */
export function makeLockSkippedRecord(
  err: EngineLockError,
  engDir: string,
  rtDir: string,
  env: Readonly<NodeJS.ProcessEnv>,
  fields: Partial<UpdateStateSnapshot>,
  options: { readonly platform?: NodeJS.Platform | undefined } = {},
): UpdateStateSnapshot {
  return makeSnapshotRecord(
    STATE_UPDATE_AVAILABLE,
    engDir,
    rtDir,
    env,
    { ...fields, updateAvailable: true, updateSkipped: err.message },
    { persist: !isEngineLockTakeover(err), platform: options.platform },
  );
}
