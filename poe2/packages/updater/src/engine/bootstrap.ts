// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { AppError, readOptionalString } from "@pob4agents/core";
import { isValidEngineDir, resolveGameDir } from "@pob4agents/lua-bridge";
import {
  BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  METADATA_FETCH_TIMEOUT_MS,
  POB2_MANIFEST_URL,
  resolveEngineRoot,
  resolveMirror,
  resolveReleaseSource,
  resolveRuntimeDir,
  rewriteGithubUrl,
  STATE_BOOTSTRAP_MISSING,
  STATE_DEGRADED_NETWORK,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "../constants.js";
import { EngineGateError, EngineLockError, isProgrammingError, UpdateAppError } from "../errors.js";
import { ensureWritableDir, type WritableDirFsOps } from "../json_io.js";
import { fetchWithRetry, type SleepFn } from "../net/download_throttle.js";
import { resolveHttpFetcher } from "../net/http_fetch.js";
import { probeRawDirectReachability } from "../net/raw_direct.js";
import {
  decodeResponseText,
  type HttpFetcher,
  verifyFetchedPayloadSignature,
} from "../net/releases.js";
import { isSignatureVerificationError, verifyLocalDirSignature } from "../net/signature.js";
import { recoverIdleEngine, STAGING_DIRNAME, withEngineUpdateLock } from "./engine_lock.js";
import { bootstrapEngineFromGitCode, checkAndApplyGitCodeUpdates } from "./gitcode_bundle.js";
import { bootstrapEngineFromGitHub } from "./github_bootstrap.js";
import { diffPobManifest, type PobManifest, parsePobManifest } from "./manifest.js";
import { ensurePosixPermissions } from "./posix_runtime.js";
import {
  applyStagedFilesWithGate,
  collectFilesMap,
  type EngineProbeFn,
  makeSnapshotRecord,
  runBootstrapPrecheck,
} from "./staging.js";
import {
  downloadManifestEntriesToStaging,
  prepareResumableStagingDir,
} from "./staging_download.js";
import {
  detectLocalVersions,
  loadUpdateState,
  seedFromLocalDir,
  type UpdateStateSnapshot,
} from "./state.js";

export {
  type ApplyStagedResult,
  applyStagedFilesWithGate,
  type BootstrapPrecheckOptions,
  type BootstrapPrecheckResult,
  type EngineProbeFn,
  type EngineProbeResult,
  runBootstrapPrecheck,
} from "./staging.js";

export interface BootstrapEngineOptions {
  readonly targetDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly releaseTag?: string | undefined;
  readonly gitcodeChannelUrl?: string | undefined;
  readonly gitcodeDownloadBase?: string | undefined;
  readonly fromDir?: string | undefined;
  readonly includeZh?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly precheckTimeoutMs?: number | undefined;
  readonly rawDirectProbe?: boolean | undefined;
  readonly rawDirectProbeUrl?: string | undefined;
  readonly rawDirectProbeTimeoutMs?: number | undefined;
  readonly concurrency?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly fetcher?: HttpFetcher | undefined;
  readonly probeFn?: EngineProbeFn | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly runtimeDirFsOps?: WritableDirFsOps | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly requireSignature?: boolean | undefined;
  /** PobTools-zh ECDSA P-256 keys; defaults to its pinned release keys. */
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}

export interface IncrementalUpdateOptions {
  readonly engineDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly releaseTag?: string | undefined;
  readonly gitcodeChannelUrl?: string | undefined;
  readonly gitcodeDownloadBase?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly checkOnly?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly rawDirectProbe?: boolean | undefined;
  readonly rawDirectProbeUrl?: string | undefined;
  readonly rawDirectProbeTimeoutMs?: number | undefined;
  readonly concurrency?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly fetcher?: HttpFetcher | undefined;
  readonly probeFn?: EngineProbeFn | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly runtimeDirFsOps?: WritableDirFsOps | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly requireSignature?: boolean | undefined;
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}

export async function bootstrapEngine(
  options: BootstrapEngineOptions = {},
): Promise<UpdateStateSnapshot> {
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  const rtDir = ensureWritableDir(resolveRuntimeDir(options.runtimeDir, { env, platform: plat }), {
    checkWrite: true,
    fsOps: options.runtimeDirFsOps,
  });
  const engDir = path.resolve(options.targetDir ?? path.join(rtDir, "engine"));

  return withEngineUpdateLock(engDir, async () => {
    if (!options.force && !options.fromDir && isValidEngineDir(engDir, { env, platform: plat })) {
      ensurePosixPermissions(engDir, plat);
      const vers = detectLocalVersions(engDir, rtDir, { env });
      return makeSnapshotRecord(STATE_UP_TO_DATE, engDir, rtDir, env, {
        localPobVersion: vers.localPobVersion,
        remotePobVersion: vers.localPobVersion,
        source: "existing",
      });
    }

    if (options.fromDir) {
      const localSig = verifyLocalDirSignature(options.fromDir, {
        publicKeys: options.publicKeys,
        requireSignature: options.requireSignature,
      });
      const stagingDir = path.join(engDir, STAGING_DIRNAME);
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.mkdirSync(stagingDir, { recursive: true });
      seedFromLocalDir(options.fromDir, stagingDir, { env, platform: plat });
      const staged = collectFilesMap(stagingDir);
      const applyRes = await applyStagedFilesWithGate(engDir, staged, {
        probeFn: options.probeFn,
      });
      if (!applyRes.ok) {
        throw new EngineGateError(
          `Offline PoB2 bootstrap failed gate probe: ${applyRes.error ?? "unknown"}`,
        );
      }
      ensurePosixPermissions(engDir, plat);
      const vers = detectLocalVersions(engDir, rtDir, { env });
      const ver = applyRes.probe?.pobVersion ?? vers.localPobVersion;
      return makeSnapshotRecord(STATE_UPDATED, engDir, rtDir, env, {
        localPobVersion: ver,
        remotePobVersion: ver,
        source: "offline-seed",
        updatedFilesCount: staged.size,
        signatureVerified: localSig.verified,
        ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
      });
    }

    // Online bootstrap: enforce mandatory <= 5s connectivity precheck BEFORE manifest download!
    // The precheck validates the proxy first, so it fails as a precheck error.
    await runBootstrapPrecheck({
      fetcher: options.fetcher,
      proxy: options.proxy,
      mirror: options.mirror,
      source: options.source,
      gitcodeChannelUrl: options.gitcodeChannelUrl,
      env,
      timeoutMs: options.precheckTimeoutMs ?? BOOTSTRAP_PRECHECK_TIMEOUT_MS,
    });
    const fetcher = resolveHttpFetcher({ fetcher: options.fetcher, proxy: options.proxy, env });
    const effSource = resolveReleaseSource(options.source, env);
    if (effSource === "gitcode") {
      return bootstrapEngineFromGitCode({
        engDir,
        rtDir,
        env,
        platform: plat,
        fetcher,
        includeZh: options.includeZh,
        releaseTag: options.releaseTag,
        gitcodeChannelUrl: options.gitcodeChannelUrl,
        gitcodeDownloadBase: options.gitcodeDownloadBase,
        publicKeys: options.publicKeys,
        probeFn: options.probeFn,
        idleTimeoutMs: options.idleTimeoutMs,
        maxAttempts: options.maxAttempts,
        baseBackoffMs: options.baseBackoffMs,
        maxRetryAfterMs: options.maxRetryAfterMs,
        sleep: options.sleep,
      });
    }

    return bootstrapEngineFromGitHub({
      engDir,
      rtDir,
      env,
      platform: plat,
      fetcher,
      mirror: options.mirror,
      includeZh: options.includeZh,
      rawDirectProbe: options.rawDirectProbe,
      rawDirectProbeUrl: options.rawDirectProbeUrl,
      rawDirectProbeTimeoutMs: options.rawDirectProbeTimeoutMs,
      concurrency: options.concurrency,
      idleTimeoutMs: options.idleTimeoutMs,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
      probeFn: options.probeFn,
      publicKeys: options.publicKeys,
      requireSignature: options.requireSignature,
      pobToolsPublicKeys: options.pobToolsPublicKeys,
    });
  });
}

async function applyIncrementalManifestUpdate(params: {
  readonly activeDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly localPobVersion: string | null;
  readonly remoteManifest: PobManifest;
  readonly remoteVer: string | null;
  readonly newEtag: string | null;
  readonly manifestSigVerified: boolean;
  readonly diff: ReturnType<typeof diffPobManifest>;
  readonly fetcher: HttpFetcher;
  readonly effMirror: string | null;
  readonly skipRawMirror: boolean;
  readonly options: IncrementalUpdateOptions;
}): Promise<UpdateStateSnapshot> {
  const {
    activeDir,
    rtDir,
    env,
    plat,
    localPobVersion,
    remoteManifest,
    remoteVer,
    newEtag,
    manifestSigVerified,
    diff,
    fetcher,
    effMirror,
    skipRawMirror,
    options,
  } = params;
  const stagingDir = path.join(activeDir, STAGING_DIRNAME);
  prepareResumableStagingDir(stagingDir);
  const staged = await downloadManifestEntriesToStaging(
    remoteManifest,
    diff.toDownload,
    stagingDir,
    {
      fetcher,
      mirror: effMirror,
      skipRawMirror,
      env,
      platform: plat,
      concurrency: options.concurrency,
      idleTimeoutMs: options.idleTimeoutMs,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
    },
  );
  const manifestOut = path.join(stagingDir, "PoE2", "manifest.xml");
  fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
  fs.writeFileSync(manifestOut, remoteManifest.rawXml, "utf8");
  staged.set("PoE2/manifest.xml", manifestOut);

  const applyRes = await applyStagedFilesWithGate(activeDir, staged, {
    deletedRelPaths: diff.toDelete,
    probeFn: options.probeFn,
  });
  if (!applyRes.ok) {
    return makeSnapshotRecord(STATE_DEGRADED_ROLLBACK, activeDir, rtDir, env, {
      localPobVersion,
      remotePobVersion: remoteVer,
      networkError: applyRes.error ?? "gate_result failed",
      rolledBack: applyRes.rolledBack,
    });
  }
  return makeSnapshotRecord(STATE_UPDATED, activeDir, rtDir, env, {
    localPobVersion: remoteVer,
    remotePobVersion: remoteVer,
    pobManifestEtag: newEtag,
    updatedFilesCount: staged.size,
    deletedFilesCount: diff.toDelete.length,
    signatureVerified: manifestSigVerified,
    manifestSignatureVerified: manifestSigVerified,
    ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
  });
}

const MANIFEST_CHECK_ACCEPT_STATUSES: ReadonlySet<number> = new Set([200, 304]);

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function hasMissingLocalSlimFiles(poe2Dir: string, plat: NodeJS.Platform): boolean {
  const localManifestPath = path.join(poe2Dir, "manifest.xml");
  if (!isRegularFile(localManifestPath)) {
    return true;
  }
  try {
    const localManifest = parsePobManifest(fs.readFileSync(localManifestPath, "utf8"), {
      includeWin32Runtime: plat === "win32",
      slim: true,
    });
    for (const entry of Object.values(localManifest.files)) {
      if (!isRegularFile(path.join(poe2Dir, entry.localRel))) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

async function fetchRemoteManifestForCheck(params: {
  readonly fetcher: HttpFetcher;
  readonly manifestUrl: string;
  readonly prevEtag: string | null;
  readonly plat: NodeJS.Platform;
  readonly options: IncrementalUpdateOptions;
}): Promise<{
  readonly remoteManifest: PobManifest | null;
  readonly newEtag: string | null;
  readonly manifestSigVerified: boolean;
}> {
  const headers: Record<string, string> = params.prevEtag
    ? { "If-None-Match": params.prevEtag }
    : {};
  const resp = await fetchWithRetry(
    params.manifestUrl,
    {
      headers,
      timeoutMs: params.options.force ? METADATA_FETCH_TIMEOUT_MS : 10_000,
    },
    {
      fetcher: params.fetcher,
      label: "PoB2 manifest.xml",
      acceptStatuses: MANIFEST_CHECK_ACCEPT_STATUSES,
      rejectEmptyBody: true,
      maxAttempts: params.options.maxAttempts ?? 3,
      baseBackoffMs: params.options.baseBackoffMs ?? 200,
      maxRetryAfterMs: params.options.maxRetryAfterMs,
      sleep: params.options.sleep,
    },
  );
  if (resp.status === 304) {
    return {
      remoteManifest: null,
      newEtag: resp.headers.etag ?? params.prevEtag,
      manifestSigVerified: false,
    };
  }
  if (resp.status === 200) {
    const sigRes = await verifyFetchedPayloadSignature(params.manifestUrl, resp, params.fetcher, {
      label: "PoE2 manifest.xml",
      publicKeys: params.options.publicKeys,
      requireSignature: params.options.requireSignature,
      timeoutMs: METADATA_FETCH_TIMEOUT_MS,
    });
    return {
      remoteManifest: parsePobManifest(decodeResponseText(resp), {
        includeWin32Runtime: params.plat === "win32",
        slim: true,
      }),
      newEtag: resp.headers.etag ?? params.prevEtag,
      manifestSigVerified: sigRes.verified,
    };
  }
  throw new UpdateAppError("POE2-UPDATE-ERROR", `HTTP ${resp.status} fetching PoB2 manifest`);
}

async function checkAndApplyGithubUpdates(params: {
  readonly activeDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly fetcher: HttpFetcher;
  readonly effMirror: string | null;
  readonly localVers: ReturnType<typeof detectLocalVersions>;
  readonly prev: Readonly<Record<string, unknown>>;
  readonly options: IncrementalUpdateOptions;
}): Promise<UpdateStateSnapshot> {
  const { activeDir, rtDir, env, plat, fetcher, effMirror, localVers, prev, options } = params;
  const skipRawMirror = await probeRawDirectReachability({
    fetcher,
    mirror: effMirror,
    env,
    probeUrl: options.rawDirectProbeUrl,
    timeoutMs: options.rawDirectProbeTimeoutMs,
    enabled: options.rawDirectProbe,
  });
  const poe2Dir = resolveGameDir(activeDir);
  const localSlimIncomplete = hasMissingLocalSlimFiles(poe2Dir, plat);
  const prevEtag =
    options.force || localSlimIncomplete
      ? null
      : (readOptionalString(prev, "pobManifestEtag") ?? null);
  const manifestUrl = rewriteGithubUrl(POB2_MANIFEST_URL, effMirror, env, { skipRawMirror });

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
    if (
      isProgrammingError(err) ||
      isSignatureVerificationError(err) ||
      (err instanceof AppError && err.code === "POE2-INVALID-ARGS")
    ) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    return makeSnapshotRecord(STATE_DEGRADED_NETWORK, activeDir, rtDir, env, {
      localPobVersion: localVers.localPobVersion,
      networkError: detail,
    });
  }

  const diff =
    remoteManifest !== null
      ? diffPobManifest(poe2Dir, remoteManifest, {
          verifyLocalSha1: true,
          slim: true,
          includeWin32Runtime: plat === "win32",
        })
      : { toDownload: [], toDelete: [] };
  const remoteVer = remoteManifest?.version ?? localVers.localPobVersion;
  const needsUpdate =
    diff.toDownload.length > 0 ||
    diff.toDelete.length > 0 ||
    (remoteManifest !== null && remoteVer !== localVers.localPobVersion);

  if (!needsUpdate || options.checkOnly) {
    return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
      localPobVersion: localVers.localPobVersion,
      remotePobVersion: remoteVer,
      pobManifestEtag: options.checkOnly ? prevEtag : newEtag,
      updateAvailable: needsUpdate,
      pobFilesChanged: diff.toDownload.length,
      pobFilesDeleted: diff.toDelete.length,
    });
  }

  try {
    return await withEngineUpdateLock(activeDir, async () => {
      if (remoteManifest === null) {
        return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
          localPobVersion: localVers.localPobVersion,
          remotePobVersion: remoteVer,
        });
      }
      return applyIncrementalManifestUpdate({
        activeDir,
        rtDir,
        env,
        plat,
        localPobVersion: localVers.localPobVersion,
        remoteManifest,
        remoteVer,
        newEtag,
        manifestSigVerified,
        diff,
        fetcher,
        effMirror,
        skipRawMirror,
        options,
      });
    });
  } catch (err) {
    if (err instanceof EngineLockError) {
      return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
        localPobVersion: localVers.localPobVersion,
        remotePobVersion: remoteVer,
        updateAvailable: true,
        updateSkipped: err.message,
      });
    }
    throw err;
  }
}

export async function checkAndApplyUpdates(
  options: IncrementalUpdateOptions = {},
): Promise<UpdateStateSnapshot> {
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  const rtDir = ensureWritableDir(resolveRuntimeDir(options.runtimeDir, { env, platform: plat }), {
    checkWrite: true,
    fsOps: options.runtimeDirFsOps,
  });
  const activeDir = path.resolve(
    options.engineDir ?? resolveEngineRoot(rtDir, { env, platform: plat }),
  );
  const prev = loadUpdateState(rtDir, env);

  if (!isValidEngineDir(activeDir, { env, platform: plat })) {
    if (options.offline) {
      return makeSnapshotRecord(STATE_BOOTSTRAP_MISSING, activeDir, rtDir, env, {
        networkError: "offline mode enabled and no valid PoB2 engine found",
        offline: true,
      });
    }
    if (options.checkOnly) {
      const effSource = resolveReleaseSource(options.source, env);
      return makeSnapshotRecord(STATE_BOOTSTRAP_MISSING, activeDir, rtDir, env, {
        source: effSource,
        updateAvailable: true,
      });
    }
    return bootstrapEngine({
      targetDir: activeDir,
      runtimeDir: rtDir,
      proxy: options.proxy,
      mirror: options.mirror,
      source: options.source,
      releaseTag: options.releaseTag,
      gitcodeChannelUrl: options.gitcodeChannelUrl,
      gitcodeDownloadBase: options.gitcodeDownloadBase,
      rawDirectProbe: options.rawDirectProbe,
      rawDirectProbeUrl: options.rawDirectProbeUrl,
      rawDirectProbeTimeoutMs: options.rawDirectProbeTimeoutMs,
      concurrency: options.concurrency,
      idleTimeoutMs: options.idleTimeoutMs,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
      fetcher: options.fetcher,
      probeFn: options.probeFn,
      platform: plat,
      env,
      publicKeys: options.publicKeys,
      requireSignature: options.requireSignature,
      pobToolsPublicKeys: options.pobToolsPublicKeys,
    });
  }

  recoverIdleEngine(activeDir);
  ensurePosixPermissions(activeDir, plat);
  const localVers = detectLocalVersions(activeDir, rtDir, { env });
  if (options.offline) {
    return makeSnapshotRecord(STATE_UP_TO_DATE, activeDir, rtDir, env, {
      localPobVersion: localVers.localPobVersion,
      remotePobVersion: readOptionalString(prev, "remotePobVersion") ?? localVers.localPobVersion,
      offline: true,
    });
  }

  const effMirror = resolveMirror(options.mirror, env);
  const effSource = resolveReleaseSource(options.source, env);
  const fetcher = resolveHttpFetcher({ fetcher: options.fetcher, proxy: options.proxy, env });
  if (effSource === "gitcode") {
    return checkAndApplyGitCodeUpdates({
      engDir: activeDir,
      rtDir,
      env,
      platform: plat,
      fetcher,
      localVers,
      prevState: prev,
      checkOnly: options.checkOnly,
      force: options.force,
      releaseTag: options.releaseTag,
      gitcodeChannelUrl: options.gitcodeChannelUrl,
      gitcodeDownloadBase: options.gitcodeDownloadBase,
      publicKeys: options.publicKeys,
      probeFn: options.probeFn,
      idleTimeoutMs: options.idleTimeoutMs,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
    });
  }
  return checkAndApplyGithubUpdates({
    activeDir,
    rtDir,
    env,
    plat,
    fetcher,
    effMirror,
    localVers,
    prev,
    options,
  });
}
