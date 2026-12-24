// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, ENGINE_SUBDIR, readOptionalString } from "@pob4agents/core";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import { atomicWriteFile, isProgrammingError } from "@pob4agents/platform";
import {
  buildPob2ManifestUrl,
  METADATA_FETCH_TIMEOUT_MS,
  POB2_DEFAULT_BRANCH,
  resolveEngineRef,
  rewriteGithubUrl,
  STATE_DEGRADED_NETWORK,
  STATE_UP_TO_DATE,
} from "../constants.js";
import { EngineLockError } from "../errors.js";
import type { SleepFn } from "../net/download_throttle.js";
import type { HttpFetcher } from "../net/http_types.js";
import { probeRawDirectReachability } from "../net/raw_direct.js";
import { isSignatureVerificationError } from "../net/signature.js";
import {
  evaluatePobToolsUpdate,
  fetchPobToolsLatestInfo,
  isPobToolsIntegrityError,
  type StagePobToolsResult,
  stagePobToolsAssets,
} from "../zh_pack/zip.js";
import { collectDeletedEngineRelPaths, evaluateEngineDowngradeGuard } from "./downgrade_guard.js";
import { assertEngineLockStillHeld, STAGING_DIRNAME, withEngineUpdateLock } from "./engine_lock.js";
import {
  buildManifestCheckErrorSnapshot,
  buildUpToDateOrCheckSnapshot,
  finalizeGithubUpdateSnapshot,
  localVersionMeta,
  type PobToolsCheckResult,
} from "./github_update_snapshots.js";
import { diffPobManifest, hasIncompleteLocalSlimFiles, type PobManifest } from "./manifest.js";
import {
  applyStagedFilesWithGate,
  type EngineProbeFn,
  makeLockSkippedRecord,
  makeSnapshotRecord,
} from "./staging.js";
import {
  downloadManifestEntriesToStaging,
  fetchRemoteManifestForCheck,
  prepareResumableStagingDir,
} from "./staging_download.js";
import type { LocalEngineVersions, PobToolsUpdateStatus, UpdateStateSnapshot } from "./state.js";

export interface GithubIncrementalOptions {
  readonly checkOnly?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly engineRef?: string | null | undefined;
  readonly includeZh?: boolean | undefined;
  readonly rawDirectProbe?: boolean | undefined;
  readonly rawDirectProbeUrl?: string | undefined;
  readonly rawDirectProbeTimeoutMs?: number | undefined;
  readonly concurrency?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly probeFn?: EngineProbeFn | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly requireSignature?: boolean | undefined;
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}

function resolveGameSubdir(activeDir: string, poe2Dir: string): string {
  return path.resolve(poe2Dir) === path.resolve(activeDir) ? "" : ENGINE_SUBDIR;
}

function isFatalUpdateError(err: unknown): boolean {
  return (
    isProgrammingError(err) ||
    isSignatureVerificationError(err) ||
    isPobToolsIntegrityError(err) ||
    (err instanceof AppError && err.code === "POE2-INVALID-ARGS")
  );
}

async function checkPobToolsUpdateState(params: {
  readonly fetcher: HttpFetcher;
  readonly effMirror: string | null;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly localVers: LocalEngineVersions;
  readonly options: GithubIncrementalOptions;
}): Promise<PobToolsCheckResult> {
  const { fetcher, effMirror, env, localVers, options } = params;
  try {
    const toolsInfo = await fetchPobToolsLatestInfo({
      fetcher,
      mirror: effMirror,
      env,
      timeoutMs: METADATA_FETCH_TIMEOUT_MS,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
      pobToolsPublicKeys: options.pobToolsPublicKeys,
    });
    const evalRes = evaluatePobToolsUpdate(localVers, toolsInfo, {
      includeZh: options.includeZh,
      force: options.force,
    });
    return {
      toolsInfo,
      needsZhUpdate: evalRes.needsUpdate,
      expectedDataVersion: evalRes.expectedDataVersion,
      status: evalRes.needsUpdate ? "update_available" : "up_to_date",
      reason: evalRes.reason,
    };
  } catch (err) {
    if (isFatalUpdateError(err)) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    return {
      toolsInfo: null,
      needsZhUpdate: false,
      expectedDataVersion: null,
      status: "failed",
      reason: detail,
    };
  }
}

async function applyIncrementalManifestUpdate(params: {
  readonly activeDir: string;
  readonly poe2Dir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly localVers: LocalEngineVersions;
  readonly prevEngineRef: string;
  readonly effEngineRef: string;
  readonly branchOverride: string | undefined;
  readonly prevStateEtag: string | null;
  readonly needsEngineUpdate: boolean;
  readonly downgradeBlocked: boolean;
  readonly downgradeReason: string | null;
  readonly remoteManifest: PobManifest | null;
  readonly remoteVer: string | null;
  readonly newEtag: string | null;
  readonly manifestSigVerified: boolean;
  readonly diff: ReturnType<typeof diffPobManifest>;
  readonly zhCheck: PobToolsCheckResult;
  readonly fetcher: HttpFetcher;
  readonly effMirror: string | null;
  readonly skipRawMirror: boolean;
  readonly options: GithubIncrementalOptions;
}): Promise<UpdateStateSnapshot> {
  const {
    activeDir,
    rtDir,
    env,
    options,
    diff,
    remoteManifest,
    remoteVer,
    localVers,
    needsEngineUpdate,
    zhCheck,
  } = params;
  const gameSubdir = resolveGameSubdir(activeDir, params.poe2Dir);
  const remoteRefField =
    params.prevEngineRef !== params.effEngineRef ? { remoteEngineRef: params.effEngineRef } : {};
  const stagingDir = path.join(activeDir, STAGING_DIRNAME);
  // The lock was taken just before this, with nothing fetched under it yet. Each download below
  // is held in memory and verified, and the lock checked again right before it is written.
  prepareResumableStagingDir(stagingDir, gameSubdir);
  const beforeWrite = (): void =>
    assertEngineLockStillHeld(activeDir, "before this one staged its download");

  const staged = new Map<string, string>();
  if (needsEngineUpdate && remoteManifest !== null) {
    const engineStaged = await downloadManifestEntriesToStaging(
      remoteManifest,
      diff.toDownload,
      stagingDir,
      {
        fetcher: params.fetcher,
        mirror: params.effMirror,
        skipRawMirror: params.skipRawMirror,
        branchOverride: params.branchOverride,
        gameSubdir,
        env,
        platform: params.plat,
        beforeWrite,
        concurrency: options.concurrency,
        idleTimeoutMs: options.idleTimeoutMs,
        maxAttempts: options.maxAttempts,
        baseBackoffMs: options.baseBackoffMs,
        maxRetryAfterMs: options.maxRetryAfterMs,
        sleep: options.sleep,
      },
    );
    for (const [rel, full] of engineStaged.entries()) {
      staged.set(rel, full);
    }
    const manifestRel =
      gameSubdir.length > 0 ? path.posix.join(gameSubdir, "manifest.xml") : "manifest.xml";
    const manifestOut = path.join(stagingDir, ...manifestRel.split("/"));
    beforeWrite();
    atomicWriteFile(manifestOut, Buffer.from(remoteManifest.rawXml, "utf8"));
    staged.set(manifestRel, manifestOut);
  }

  let pobToolsRes: StagePobToolsResult | null = null;
  let zhApplyStatus: PobToolsUpdateStatus = zhCheck.status;
  let zhApplyReason = zhCheck.reason;
  if (zhCheck.needsZhUpdate && zhCheck.toolsInfo !== null) {
    try {
      pobToolsRes = await stagePobToolsAssets(stagingDir, zhCheck.toolsInfo, {
        fetcher: params.fetcher,
        includeZh: options.includeZh,
        mirror: params.effMirror,
        env,
        beforeWrite,
        idleTimeoutMs: options.idleTimeoutMs,
        maxAttempts: options.maxAttempts,
        baseBackoffMs: options.baseBackoffMs,
        maxRetryAfterMs: options.maxRetryAfterMs,
        sleep: options.sleep,
      });
      for (const [rel, full] of pobToolsRes.stagedFiles.entries()) {
        staged.set(rel, full);
      }
      zhApplyStatus = "updated";
    } catch (err) {
      // A lock lost before this error, too, leaves `_extract` and the state to the new holder.
      if (err instanceof EngineLockError) {
        throw err;
      }
      beforeWrite();
      fs.rmSync(path.join(stagingDir, "_extract"), { recursive: true, force: true });
      if (isFatalUpdateError(err)) {
        throw err;
      }
      const detail = err instanceof Error ? err.message : String(err);
      zhApplyStatus = "failed";
      zhApplyReason = detail;
      if (!needsEngineUpdate) {
        return makeSnapshotRecord(
          STATE_DEGRADED_NETWORK,
          activeDir,
          rtDir,
          env,
          {
            ...localVersionMeta(localVers),
            remotePobVersion: remoteVer,
            engineRef: params.prevEngineRef,
            ...remoteRefField,
            pobManifestEtag: params.prevStateEtag,
            remotePobToolsVersion: zhCheck.toolsInfo.version,
            remotePobToolsTag: zhCheck.toolsInfo.tag,
            remoteDataVersion: zhCheck.expectedDataVersion,
            pobToolsUpdateStatus: "failed",
            pobToolsUpdateReason: detail,
            networkError: detail,
          },
          { platform: params.plat },
        );
      }
    }
  }

  const deletedRelPaths = collectDeletedEngineRelPaths({
    needsEngineUpdate,
    remoteManifest,
    poe2Dir: params.poe2Dir,
    gameSubdir,
    diffToDelete: diff.toDelete,
  });
  const applyRes = await applyStagedFilesWithGate(activeDir, staged, {
    deletedRelPaths,
    probeFn: options.probeFn,
  });
  return finalizeGithubUpdateSnapshot({
    activeDir,
    rtDir,
    env,
    plat: params.plat,
    localVers,
    remoteVer,
    prevEngineRef: params.prevEngineRef,
    effEngineRef: params.effEngineRef,
    remoteRefField,
    prevStateEtag: params.prevStateEtag,
    newEtag: params.newEtag,
    needsEngineUpdate,
    downgradeBlocked: params.downgradeBlocked,
    downgradeReason: params.downgradeReason,
    remoteManifest,
    manifestSigVerified: params.manifestSigVerified,
    pobToolsRes,
    zhApplyStatus,
    zhApplyReason,
    stagedSize: staged.size,
    deletedCount: deletedRelPaths.length,
    applyRes,
  });
}

export async function checkAndApplyGithubUpdates(params: {
  readonly activeDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly fetcher: HttpFetcher;
  readonly effMirror: string | null;
  readonly localVers: LocalEngineVersions;
  readonly prev: Readonly<Record<string, unknown>>;
  readonly options: GithubIncrementalOptions;
}): Promise<UpdateStateSnapshot> {
  const { activeDir, rtDir, env, plat, fetcher, effMirror, localVers, prev, options } = params;
  const effEngineRef = resolveEngineRef(options.engineRef);
  const prevEngineRef = localVers.engineRef ?? POB2_DEFAULT_BRANCH;
  const refChanged = prevEngineRef !== effEngineRef;
  const rawManifestUrl = buildPob2ManifestUrl(effEngineRef);
  const branchOverride =
    options.engineRef !== undefined && options.engineRef !== null ? effEngineRef : undefined;
  const skipRawMirror = await probeRawDirectReachability({
    fetcher,
    mirror: effMirror,
    env,
    probeUrl: options.rawDirectProbeUrl ?? rawManifestUrl,
    timeoutMs: options.rawDirectProbeTimeoutMs,
    enabled: options.rawDirectProbe,
  });
  const poe2Dir = resolveGameDir(activeDir);
  const gameSubdir = resolveGameSubdir(activeDir, poe2Dir);
  const localSlimIncomplete = hasIncompleteLocalSlimFiles(poe2Dir, {
    includeWin32Runtime: plat === "win32",
  });
  const prevStateEtag = readOptionalString(prev, "pobManifestEtag") ?? null;
  const prevEtag = options.force || localSlimIncomplete || refChanged ? null : prevStateEtag;
  const manifestUrl = rewriteGithubUrl(rawManifestUrl, effMirror, env, { skipRawMirror });

  let remoteManifest: PobManifest | null = null;
  let newEtag: string | null = prevEtag;
  let manifestSigVerified = false;
  try {
    const fetched = await fetchRemoteManifestForCheck({
      fetcher,
      manifestUrl,
      prevEtag,
      plat,
      options,
    });
    remoteManifest = fetched.remoteManifest;
    newEtag = fetched.newEtag;
    manifestSigVerified = fetched.manifestSigVerified;
  } catch (err) {
    if (isFatalUpdateError(err)) {
      throw err;
    }
    return buildManifestCheckErrorSnapshot({
      activeDir,
      rtDir,
      env,
      plat,
      localVers,
      prevEngineRef,
      effEngineRef,
      refChanged,
      prevStateEtag,
      detail: err instanceof Error ? err.message : String(err),
      checkOnly: options.checkOnly === true,
    });
  }

  const zhCheck = await checkPobToolsUpdateState({
    fetcher,
    effMirror,
    env,
    localVers,
    options,
  });

  const downgradeGuard =
    remoteManifest !== null
      ? evaluateEngineDowngradeGuard({
          poe2Dir,
          localPobVersion: localVers.localPobVersion,
          remoteManifest,
          force: options.force === true,
          explicitEngineRef: options.engineRef !== undefined && options.engineRef !== null,
        })
      : null;
  const downgradeBlocked = downgradeGuard?.blocked === true;
  const downgradeReason = downgradeGuard?.reason ?? null;

  const diff =
    remoteManifest !== null && !downgradeBlocked
      ? diffPobManifest(poe2Dir, remoteManifest, {
          verifyLocalSha1: true,
          slim: true,
          includeWin32Runtime: plat === "win32",
          gameSubdir,
        })
      : { toDownload: [], toDelete: [] };
  const remoteVer = remoteManifest?.version ?? localVers.localPobVersion;
  const needsEngineUpdate =
    !downgradeBlocked &&
    (diff.toDownload.length > 0 ||
      diff.toDelete.length > 0 ||
      (remoteManifest !== null &&
        (remoteVer !== localVers.localPobVersion || localSlimIncomplete || refChanged)));
  const updateAvailable = needsEngineUpdate || zhCheck.needsZhUpdate;

  if (!updateAvailable || options.checkOnly) {
    return buildUpToDateOrCheckSnapshot({
      activeDir,
      rtDir,
      env,
      localVers,
      remoteVer,
      prevEngineRef,
      effEngineRef,
      refChanged,
      prevStateEtag,
      newEtag,
      downgradeBlocked,
      downgradeReason,
      zhCheck,
      updateAvailable,
      diff,
      checkOnly: options.checkOnly === true,
      plat,
    });
  }

  try {
    return await withEngineUpdateLock(activeDir, async () => {
      if (remoteManifest === null && !zhCheck.needsZhUpdate) {
        return makeSnapshotRecord(
          STATE_UP_TO_DATE,
          activeDir,
          rtDir,
          env,
          {
            ...localVersionMeta(localVers),
            remotePobVersion: remoteVer,
            engineRef: effEngineRef,
            pobToolsUpdateStatus: zhCheck.status,
            pobToolsUpdateReason: zhCheck.reason,
          },
          { platform: plat },
        );
      }
      return applyIncrementalManifestUpdate({
        activeDir,
        poe2Dir,
        rtDir,
        env,
        plat,
        localVers,
        prevEngineRef,
        effEngineRef,
        branchOverride,
        prevStateEtag,
        needsEngineUpdate,
        downgradeBlocked,
        downgradeReason,
        remoteManifest,
        remoteVer,
        newEtag,
        manifestSigVerified,
        diff,
        zhCheck,
        fetcher,
        effMirror,
        skipRawMirror,
        options,
      });
    });
  } catch (err) {
    if (err instanceof EngineLockError) {
      return makeLockSkippedRecord(
        err,
        activeDir,
        rtDir,
        env,
        {
          ...localVersionMeta(localVers),
          remotePobVersion: remoteVer,
          engineRef: prevEngineRef,
          ...(refChanged ? { remoteEngineRef: effEngineRef } : {}),
          pobManifestEtag: prevStateEtag,
          pobToolsUpdateStatus: zhCheck.needsZhUpdate ? "skipped" : zhCheck.status,
          pobToolsUpdateReason: zhCheck.needsZhUpdate ? err.message : zhCheck.reason,
        },
        { platform: plat },
      );
    }
    throw err;
  }
}
