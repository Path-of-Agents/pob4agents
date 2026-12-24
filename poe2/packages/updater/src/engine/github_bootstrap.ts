// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { UpdateAppError } from "@pob4agents/platform";
import {
  buildPob2ManifestUrl,
  METADATA_FETCH_TIMEOUT_MS,
  POB2_DEFAULT_BRANCH,
  resolveEngineRef,
  resolveMirror,
  rewriteGithubUrl,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "../constants.js";
import { EngineGateError } from "../errors.js";
import { fetchWithRetry, type SleepFn } from "../net/download_throttle.js";
import type { HttpFetcher } from "../net/http_types.js";
import { probeRawDirectReachability } from "../net/raw_direct.js";
import { decodeResponseText, verifyFetchedPayloadSignature } from "../net/releases.js";
import { fetchPobToolsLatestInfo, stagePobToolsAssets } from "../zh_pack/zip.js";
import {
  buildDowngradeSnapshotFields,
  evaluateEngineDowngradeGuard,
  extractManifestLatestTreeVersion,
} from "./downgrade_guard.js";
import { assertEngineLockStillHeld, STAGING_DIRNAME } from "./engine_lock.js";
import { runParallelAbortable } from "./gitcode_bundle.js";
import { diffPobManifest, parsePobManifest } from "./manifest.js";
import { collectManagedOrphanRelPaths } from "./orphan_cleanup.js";
import { ensurePosixPermissions } from "./posix_runtime.js";
import {
  applyStagedFilesWithGate,
  defaultEngineGateProbe,
  type EngineProbeFn,
  makeSnapshotRecord,
} from "./staging.js";
import {
  downloadManifestEntriesToStaging,
  prepareResumableStagingDir,
} from "./staging_download.js";
import {
  detectLocalVersions,
  loadUpdateStateForEngine,
  type UpdateStateSnapshot,
} from "./state.js";

export interface GitHubBootstrapParams {
  readonly engDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly platform: NodeJS.Platform;
  readonly fetcher: HttpFetcher;
  readonly mirror?: string | null | undefined;
  readonly engineRef?: string | null | undefined;
  readonly force?: boolean | undefined;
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

function checkBootstrapDowngradeGuard(params: {
  readonly engDir: string;
  readonly poe2Dir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly manifest: ReturnType<typeof parsePobManifest>;
  readonly force: boolean;
  readonly explicitEngineRef: boolean;
}): UpdateStateSnapshot | null {
  const localVers = detectLocalVersions(params.engDir, params.rtDir, {
    env: params.env,
    platform: params.plat,
  });
  const downgradeGuard = evaluateEngineDowngradeGuard({
    poe2Dir: params.poe2Dir,
    localPobVersion: localVers.localPobVersion,
    remoteManifest: params.manifest,
    force: params.force,
    explicitEngineRef: params.explicitEngineRef,
  });
  if (!downgradeGuard.blocked) {
    return null;
  }
  const reason =
    downgradeGuard.reason ??
    `Blocked PoB2 engine bootstrap for remote ${params.manifest.branch} (${params.manifest.version}).`;
  if (isValidEngineDir(params.engDir, { env: params.env, platform: params.plat })) {
    return makeSnapshotRecord(
      STATE_UP_TO_DATE,
      params.engDir,
      params.rtDir,
      params.env,
      {
        localPobVersion: localVers.localPobVersion,
        remotePobVersion: params.manifest.version,
        engineRef: localVers.engineRef ?? POB2_DEFAULT_BRANCH,
        ...(localVers.installedEngineSource ? { source: localVers.installedEngineSource } : {}),
        ...(localVers.upstreamCommit ? { upstreamCommit: localVers.upstreamCommit } : {}),
        ...(localVers.latestTreeVersion ? { latestTreeVersion: localVers.latestTreeVersion } : {}),
        ...buildDowngradeSnapshotFields(true, reason),
        updateAvailable: false,
      },
      { persist: false, platform: params.plat },
    );
  }
  throw new UpdateAppError("POE2-UPDATE-ERROR", reason, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

export async function bootstrapEngineFromGitHub(
  params: GitHubBootstrapParams,
): Promise<UpdateStateSnapshot> {
  const { engDir, rtDir, env, platform: plat, fetcher } = params;
  const effMirror = resolveMirror(params.mirror, env);
  const effEngineRef = resolveEngineRef(params.engineRef);
  const rawManifestUrl = buildPob2ManifestUrl(effEngineRef);
  const explicitBranchOverride =
    params.engineRef !== undefined && params.engineRef !== null ? effEngineRef : undefined;
  const skipRawMirror = await probeRawDirectReachability({
    fetcher,
    mirror: effMirror,
    env,
    probeUrl: params.rawDirectProbeUrl ?? rawManifestUrl,
    timeoutMs: params.rawDirectProbeTimeoutMs,
    enabled: params.rawDirectProbe,
  });
  const manifestUrl = rewriteGithubUrl(rawManifestUrl, effMirror, env, { skipRawMirror });
  const [toolsInfo, mResp] = await runParallelAbortable(
    (signal) =>
      fetchPobToolsLatestInfo({
        fetcher,
        mirror: effMirror,
        env,
        timeoutMs: METADATA_FETCH_TIMEOUT_MS,
        signal,
        maxAttempts: params.maxAttempts,
        baseBackoffMs: params.baseBackoffMs,
        maxRetryAfterMs: params.maxRetryAfterMs,
        sleep: params.sleep,
        pobToolsPublicKeys: params.pobToolsPublicKeys,
      }),
    (signal) =>
      fetchWithRetry(
        manifestUrl,
        { timeoutMs: METADATA_FETCH_TIMEOUT_MS, signal },
        {
          fetcher,
          label: "PoB2 manifest.xml",
          rejectEmptyBody: true,
          signal,
          maxAttempts: params.maxAttempts ?? 3,
          baseBackoffMs: params.baseBackoffMs ?? 200,
          maxRetryAfterMs: params.maxRetryAfterMs,
          sleep: params.sleep,
        },
      ),
  );
  const manifestSig = await verifyFetchedPayloadSignature(manifestUrl, mResp, fetcher, {
    label: "PoE2 manifest.xml",
    publicKeys: params.publicKeys,
    requireSignature: params.requireSignature,
    timeoutMs: METADATA_FETCH_TIMEOUT_MS,
  });
  const manifest = parsePobManifest(decodeResponseText(mResp), {
    includeWin32Runtime: plat === "win32",
    slim: true,
  });
  const poe2Dir = path.join(engDir, "PoE2");
  const blockedSnapshot = checkBootstrapDowngradeGuard({
    engDir,
    poe2Dir,
    rtDir,
    env,
    plat,
    manifest,
    force: params.force === true,
    explicitEngineRef: params.engineRef !== undefined && params.engineRef !== null,
  });
  if (blockedSnapshot !== null) {
    return blockedSnapshot;
  }
  const etag = mResp.headers.etag ?? null;
  // The metadata above went to memory; stop before the first write to `.staging` if another
  // updater took the lock over meanwhile. Each download below is held in memory and verified,
  // and the lock checked again right before it is written.
  const beforeWrite = (): void =>
    assertEngineLockStillHeld(engDir, "before this one staged its download");
  beforeWrite();
  const stagingDir = path.join(engDir, STAGING_DIRNAME);
  prepareResumableStagingDir(stagingDir);

  const diff = diffPobManifest(poe2Dir, manifest, {
    verifyLocalSha1: true,
    slim: true,
    includeWin32Runtime: plat === "win32",
  });
  const [pobToolsRes, staged] = await runParallelAbortable(
    (signal) =>
      stagePobToolsAssets(stagingDir, toolsInfo, {
        fetcher,
        includeZh: params.includeZh,
        mirror: effMirror,
        env,
        signal,
        beforeWrite,
        idleTimeoutMs: params.idleTimeoutMs,
        maxAttempts: params.maxAttempts,
        baseBackoffMs: params.baseBackoffMs,
        maxRetryAfterMs: params.maxRetryAfterMs,
        sleep: params.sleep,
      }),
    (signal) =>
      downloadManifestEntriesToStaging(manifest, diff.toDownload, stagingDir, {
        fetcher,
        mirror: effMirror,
        skipRawMirror,
        branchOverride: explicitBranchOverride,
        env,
        platform: plat,
        concurrency: params.concurrency,
        signal,
        beforeWrite,
        idleTimeoutMs: params.idleTimeoutMs,
        maxAttempts: params.maxAttempts,
        baseBackoffMs: params.baseBackoffMs,
        maxRetryAfterMs: params.maxRetryAfterMs,
        sleep: params.sleep,
      }),
  );
  for (const [rel, full] of pobToolsRes.stagedFiles.entries()) {
    staged.set(rel, full);
  }
  const manifestOut = path.join(stagingDir, "PoE2", "manifest.xml");
  beforeWrite();
  fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
  fs.writeFileSync(manifestOut, manifest.rawXml, "utf8");
  staged.set("PoE2/manifest.xml", manifestOut);

  const deletedRelPaths = collectManagedOrphanRelPaths({
    engDir,
    staged,
    newManifest: manifest,
    diffToDelete: diff.toDelete,
    includeWin32Runtime: plat === "win32",
  });
  const gateProbe: EngineProbeFn =
    params.probeFn ?? ((dir) => defaultEngineGateProbe(dir, { env, platform: plat }));
  const applyRes = await applyStagedFilesWithGate(engDir, staged, {
    deletedRelPaths,
    probeFn: gateProbe,
  });
  if (!applyRes.ok) {
    const errMsg = applyRes.error ?? "gate_result failed";
    const local = detectLocalVersions(engDir, rtDir, { env, platform: plat });
    const previous = loadUpdateStateForEngine(engDir, rtDir, { env, platform: plat });
    makeSnapshotRecord(
      STATE_DEGRADED_ROLLBACK,
      engDir,
      rtDir,
      env,
      {
        localPobVersion: local.localPobVersion,
        engineRef: local.installedEngineRef ?? undefined,
        ...(local.installedEngineSource ? { source: local.installedEngineSource } : {}),
        ...(typeof previous.pobManifestEtag === "string"
          ? { pobManifestEtag: previous.pobManifestEtag }
          : {}),
        remotePobVersion: manifest.version,
        remoteEngineRef: effEngineRef,
        networkError: errMsg,
        rolledBack: applyRes.rolledBack,
      },
      { platform: plat },
    );
    throw new EngineGateError(errMsg);
  }

  ensurePosixPermissions(engDir, plat);
  const manifestSigVerified = manifestSig.verified;
  const pobToolsSigVerified = pobToolsRes.signatureVerified === true;
  const nextLatestTree = extractManifestLatestTreeVersion(manifest);
  return makeSnapshotRecord(
    STATE_UPDATED,
    engDir,
    rtDir,
    env,
    {
      localPobVersion: manifest.version,
      remotePobVersion: manifest.version,
      source: "github",
      engineRef: effEngineRef,
      pobToolsVersion: pobToolsRes.pobToolsVersion,
      pobToolsTag: pobToolsRes.pobToolsTag,
      dataVersion: pobToolsRes.dataVersion,
      pobManifestEtag: etag,
      updatedFilesCount: staged.size,
      deletedFilesCount: deletedRelPaths.length,
      ...(nextLatestTree !== null ? { latestTreeVersion: nextLatestTree } : {}),
      signatureVerified: manifestSigVerified && pobToolsSigVerified,
      manifestSignatureVerified: manifestSigVerified,
      pobToolsSignatureVerified: pobToolsSigVerified,
      ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
    },
    { platform: plat },
  );
}
