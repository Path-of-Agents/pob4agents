// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, readOptionalString } from "@pob4agents/core";
import { isValidEngineDir, resolveEngineRoot } from "@pob4agents/lua-bridge";
import {
  ensureWritableDir,
  resolveRuntimeDir,
  UpdateAppError,
  type WritableDirFsOps,
} from "@pob4agents/platform";
import {
  BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  isReleaseBundlesDisabled,
  POB2_DEFAULT_BRANCH,
  resolveEngineRef,
  resolveMirror,
  resolveReleaseSource,
  resolveReleaseTagOverride,
  STATE_BOOTSTRAP_MISSING,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "../constants.js";
import { EngineGateError } from "../errors.js";
import type { SleepFn } from "../net/download_throttle.js";
import { type GitCodeWaiter, isGitCodeNotReadyFor, withGitCodeWait } from "../net/gitcode_wait.js";
import { resolveHttpFetcher } from "../net/http_fetch.js";
import type { HttpFetcher } from "../net/http_types.js";
import { assetUrl, channelJsonUrl } from "../net/releases.js";
import { SUMS_NAME, verifyLocalDirSignature } from "../net/signature.js";
import {
  recoverIdleEngine,
  renewingEngineLockOnWait,
  STAGING_DIRNAME,
  withEngineUpdateLock,
} from "./engine_lock.js";
import { bootstrapEngineFromGitCode, checkAndApplyGitCodeUpdates } from "./gitcode_bundle.js";
import { bootstrapEngineFromGitHub } from "./github_bootstrap.js";
import { checkAndApplyGithubUpdates } from "./github_update.js";
import { type PobManifest, parsePobManifest } from "./manifest.js";
import { collectManagedOrphanRelPaths } from "./orphan_cleanup.js";
import { ensurePosixPermissions } from "./posix_runtime.js";
import {
  applyStagedFilesWithGate,
  collectFilesMap,
  type EngineProbeFn,
  makeSnapshotRecord,
  runBootstrapPrecheck,
} from "./staging.js";
import {
  detectLocalVersions,
  loadUpdateStateForEngine,
  sanitizePobEngineVersion,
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
  readonly engineRef?: string | null | undefined;
  readonly releaseTag?: string | undefined;
  readonly useReleaseBundles?: boolean | undefined;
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
  /** Only explicit commands pass one; without it a GitCode 403 is an answer at once. */
  readonly gitcodeWait?: GitCodeWaiter | undefined;
}

export interface IncrementalUpdateOptions {
  readonly engineDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly engineRef?: string | null | undefined;
  readonly includeZh?: boolean | undefined;
  readonly releaseTag?: string | undefined;
  readonly useReleaseBundles?: boolean | undefined;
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
  readonly gitcodeWait?: GitCodeWaiter | undefined;
}

function shouldUseGithubReleaseBundles(
  source: string,
  options: {
    readonly engineRef?: string | null | undefined;
    readonly releaseTag?: string | undefined;
    readonly useReleaseBundles?: boolean | undefined;
  },
  env: Readonly<NodeJS.ProcessEnv>,
): boolean {
  if (source !== "github") {
    return false;
  }
  if (options.engineRef !== undefined && options.engineRef !== null) {
    return false;
  }
  if (options.useReleaseBundles === false || isReleaseBundlesDisabled(env)) {
    return false;
  }
  return (
    options.useReleaseBundles === true ||
    resolveReleaseTagOverride(options.releaseTag, env) !== null
  );
}

function assertEngineRefCompatibleWithSource(
  source: string,
  engineRef: string | null | undefined,
  effectiveRef: string,
): void {
  if (
    source === "gitcode" &&
    engineRef !== undefined &&
    engineRef !== null &&
    effectiveRef !== POB2_DEFAULT_BRANCH
  ) {
    throw new UpdateAppError(
      "POE2-INVALID-ARGS",
      "Option '--engine-ref' with a non-default branch is only supported with '--source github' (GitCode serves prebuilt release bundles).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
      "POE2-INVALID-ARGS",
    );
  }
}

async function bootstrapEngineFromLocalSeed(params: {
  readonly fromDir: string;
  readonly engDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly options: BootstrapEngineOptions;
}): Promise<UpdateStateSnapshot> {
  const { fromDir, engDir, rtDir, env, plat, options } = params;
  const localSig = verifyLocalDirSignature(fromDir, {
    publicKeys: options.publicKeys,
    requireSignature: options.requireSignature,
  });
  const stagingDir = path.join(engDir, STAGING_DIRNAME);
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  seedFromLocalDir(fromDir, stagingDir, { env, platform: plat });
  const staged = collectFilesMap(stagingDir);
  let seedManifest: PobManifest | null = null;
  const stagedManifestPath = staged.get("PoE2/manifest.xml");
  if (stagedManifestPath !== undefined) {
    try {
      seedManifest = parsePobManifest(fs.readFileSync(stagedManifestPath, "utf8"), {
        includeWin32Runtime: plat === "win32",
        slim: true,
      });
    } catch {
      seedManifest = null;
    }
  }
  const deletedRelPaths = collectManagedOrphanRelPaths({
    engDir,
    staged,
    newManifest: seedManifest,
    includeWin32Runtime: plat === "win32",
  });
  const applyRes = await applyStagedFilesWithGate(engDir, staged, {
    deletedRelPaths,
    probeFn: options.probeFn,
  });
  if (!applyRes.ok) {
    throw new EngineGateError(
      `Offline PoB2 bootstrap failed gate probe: ${applyRes.error ?? "unknown"}`,
    );
  }
  ensurePosixPermissions(engDir, plat);
  const vers = detectLocalVersions(engDir, rtDir, { env, platform: plat });
  const ver = applyRes.probe?.pobVersion ?? vers.localPobVersion;
  return makeSnapshotRecord(
    STATE_UPDATED,
    engDir,
    rtDir,
    env,
    {
      localPobVersion: ver,
      remotePobVersion: ver,
      source: "offline-seed",
      ...(vers.upstreamCommit ? { upstreamCommit: vers.upstreamCommit } : {}),
      ...(vers.latestTreeVersion ? { latestTreeVersion: vers.latestTreeVersion } : {}),
      updatedFilesCount: staged.size,
      deletedFilesCount: deletedRelPaths.length,
      signatureVerified: localSig.verified,
      ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
    },
    { platform: plat },
  );
}

export async function bootstrapEngine(
  options: BootstrapEngineOptions = {},
): Promise<UpdateStateSnapshot> {
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  const effEngineRef = resolveEngineRef(options.engineRef);
  const rtDir = ensureWritableDir(resolveRuntimeDir(options.runtimeDir, { env, platform: plat }), {
    checkWrite: true,
    fsOps: options.runtimeDirFsOps,
  });
  const explicitTargetDir = options.targetDir?.trim();
  const engDir = path.resolve(
    explicitTargetDir !== undefined && explicitTargetDir.length > 0
      ? explicitTargetDir
      : resolveEngineRoot(rtDir, { env, platform: plat, fallbackToDefaultDataDir: false }),
  );

  // Every fetch below runs under the engine lock, which each GitCode wait checks.
  const gitcodeWait = renewingEngineLockOnWait(options.gitcodeWait, engDir);
  return withEngineUpdateLock(engDir, async () => {
    if (options.fromDir) {
      return bootstrapEngineFromLocalSeed({
        fromDir: options.fromDir,
        engDir,
        rtDir,
        env,
        plat,
        options,
      });
    }

    const effSource = resolveReleaseSource(options.source, env);
    assertEngineRefCompatibleWithSource(effSource, options.engineRef, effEngineRef);
    const explicitSourceRequested =
      (options.source !== undefined &&
        options.source !== null &&
        options.source.trim().length > 0) ||
      (env.POB2_SOURCE ?? "").trim().length > 0;
    const explicitRefRequested = options.engineRef !== undefined && options.engineRef !== null;
    if (!options.force && isValidEngineDir(engDir, { env, platform: plat })) {
      const vers = detectLocalVersions(engDir, rtDir, { env, platform: plat });
      const refMatches = !explicitRefRequested || vers.installedEngineRef === effEngineRef;
      const sourceMatches =
        (!explicitSourceRequested && !explicitRefRequested) ||
        vers.installedEngineSource === effSource;
      if (refMatches && sourceMatches) {
        ensurePosixPermissions(engDir, plat);
        return makeSnapshotRecord(
          STATE_UP_TO_DATE,
          engDir,
          rtDir,
          env,
          {
            localPobVersion: vers.localPobVersion,
            remotePobVersion: vers.localPobVersion,
            engineRef: vers.engineRef ?? POB2_DEFAULT_BRANCH,
            source: "existing",
          },
          { persist: false, platform: plat },
        );
      }
    }

    // Validate connectivity before downloading a new install or switching refs.
    const useGithubBundles = shouldUseGithubReleaseBundles(effSource, options, env);
    let bundleProbeUrl: string | undefined;
    if (useGithubBundles) {
      const resolvedReleaseTag = resolveReleaseTagOverride(options.releaseTag, env);
      try {
        bundleProbeUrl =
          resolvedReleaseTag !== null
            ? assetUrl(resolvedReleaseTag, SUMS_NAME, {
                source: "github",
                mirror: options.mirror,
                env,
              })
            : channelJsonUrl({ source: "github", mirror: options.mirror, env });
      } catch {
        // Defer malformed mirror reporting to runBootstrapPrecheck (POE2-BOOTSTRAP-PRECHECK-FAILED).
        bundleProbeUrl = undefined;
      }
    }
    const precheck = await runBootstrapPrecheck({
      fetcher: options.fetcher,
      proxy: options.proxy,
      mirror: options.mirror,
      source: options.source,
      engineRef: options.engineRef,
      probeUrl: bundleProbeUrl,
      gitcodeChannelUrl: options.gitcodeChannelUrl,
      env,
      timeoutMs: options.precheckTimeoutMs ?? BOOTSTRAP_PRECHECK_TIMEOUT_MS,
      gitcodeWait,
    });
    const fetcher = withGitCodeWait(
      resolveHttpFetcher({ fetcher: options.fetcher, proxy: options.proxy, env }),
      gitcodeWait,
    );
    if (effSource === "gitcode" || useGithubBundles) {
      try {
        return await bootstrapEngineFromGitCode({
          engDir,
          rtDir,
          env,
          platform: plat,
          fetcher,
          source: effSource,
          mirror: options.mirror,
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
      } catch (err) {
        // The wait for the file the precheck let through gave up: end as the precheck would have.
        if (precheck.gitcodeRefusal !== undefined && isGitCodeNotReadyFor(err, precheck.url)) {
          throw precheck.gitcodeRefusal;
        }
        throw err;
      }
    }

    return bootstrapEngineFromGitHub({
      engDir,
      rtDir,
      env,
      platform: plat,
      fetcher,
      mirror: options.mirror,
      engineRef: options.engineRef,
      force: options.force,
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

export async function checkAndApplyUpdates(
  options: IncrementalUpdateOptions = {},
): Promise<UpdateStateSnapshot> {
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  const effEngineRef = resolveEngineRef(options.engineRef);
  const persist = options.checkOnly !== true;
  const resolvedRtDir = path.resolve(
    resolveRuntimeDir(options.runtimeDir, { env, platform: plat }),
  );
  const rtDir = options.checkOnly
    ? resolvedRtDir
    : ensureWritableDir(resolvedRtDir, {
        checkWrite: true,
        fsOps: options.runtimeDirFsOps,
      });
  const explicitEngineDir = options.engineDir?.trim();
  const activeDir = path.resolve(
    explicitEngineDir !== undefined && explicitEngineDir.length > 0
      ? explicitEngineDir
      : resolveEngineRoot(rtDir, { env, platform: plat, fallbackToDefaultDataDir: false }),
  );
  const prev = loadUpdateStateForEngine(activeDir, rtDir, { env, platform: plat });

  if (!isValidEngineDir(activeDir, { env, platform: plat })) {
    if (options.offline) {
      return makeSnapshotRecord(
        STATE_BOOTSTRAP_MISSING,
        activeDir,
        rtDir,
        env,
        {
          networkError: "offline mode enabled and no valid PoB2 engine found",
          offline: true,
        },
        { persist, platform: plat },
      );
    }
    if (options.checkOnly) {
      const effSource = resolveReleaseSource(options.source, env);
      assertEngineRefCompatibleWithSource(effSource, options.engineRef, effEngineRef);
      return makeSnapshotRecord(
        STATE_BOOTSTRAP_MISSING,
        activeDir,
        rtDir,
        env,
        {
          source: effSource,
          ...(effSource === "github" ? { engineRef: effEngineRef } : {}),
          updateAvailable: true,
        },
        { persist: false, platform: plat },
      );
    }
    return bootstrapEngine({
      targetDir: activeDir,
      runtimeDir: rtDir,
      proxy: options.proxy,
      mirror: options.mirror,
      source: options.source,
      engineRef: options.engineRef,
      force: options.force,
      includeZh: options.includeZh,
      releaseTag: options.releaseTag,
      useReleaseBundles: options.useReleaseBundles,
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
      gitcodeWait: options.gitcodeWait,
    });
  }

  if (!options.checkOnly) {
    recoverIdleEngine(activeDir);
    ensurePosixPermissions(activeDir, plat);
  }
  const localVers = detectLocalVersions(activeDir, rtDir, { env, platform: plat });
  if (options.offline) {
    return makeSnapshotRecord(
      STATE_UP_TO_DATE,
      activeDir,
      rtDir,
      env,
      {
        localPobVersion: localVers.localPobVersion,
        remotePobVersion:
          sanitizePobEngineVersion(readOptionalString(prev, "remotePobVersion")) ??
          localVers.localPobVersion,
        engineRef: localVers.engineRef ?? POB2_DEFAULT_BRANCH,
        offline: true,
      },
      { persist, platform: plat },
    );
  }

  const effMirror = resolveMirror(options.mirror, env);
  const effSource = resolveReleaseSource(options.source, env);
  assertEngineRefCompatibleWithSource(effSource, options.engineRef, effEngineRef);
  // The release files are fetched under the engine lock, which each GitCode wait checks.
  const fetcher = withGitCodeWait(
    resolveHttpFetcher({ fetcher: options.fetcher, proxy: options.proxy, env }),
    renewingEngineLockOnWait(options.gitcodeWait, activeDir),
  );
  const useGithubBundles = shouldUseGithubReleaseBundles(effSource, options, env);
  if (effSource === "gitcode" || useGithubBundles) {
    return checkAndApplyGitCodeUpdates({
      engDir: activeDir,
      rtDir,
      env,
      platform: plat,
      fetcher,
      source: effSource,
      mirror: options.mirror,
      includeZh: options.includeZh,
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
