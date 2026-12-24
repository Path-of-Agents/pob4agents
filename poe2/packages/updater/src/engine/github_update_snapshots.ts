// SPDX-License-Identifier: GPL-3.0-only
import {
  STATE_DEGRADED_NETWORK,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATE_AVAILABLE,
  STATE_UPDATED,
} from "../constants.js";
import type { PobToolsLatestInfo, StagePobToolsResult } from "../zh_pack/zip.js";
import {
  buildDowngradeSnapshotFields,
  extractManifestLatestTreeVersion,
} from "./downgrade_guard.js";
import type { diffPobManifest, PobManifest } from "./manifest.js";
import { type applyStagedFilesWithGate, makeSnapshotRecord } from "./staging.js";
import type { LocalEngineVersions, PobToolsUpdateStatus, UpdateStateSnapshot } from "./state.js";

export interface PobToolsCheckResult {
  readonly toolsInfo: PobToolsLatestInfo | null;
  readonly needsZhUpdate: boolean;
  readonly expectedDataVersion: string | null;
  readonly status: PobToolsUpdateStatus;
  readonly reason: string;
}

export function localVersionMeta(localVers: LocalEngineVersions): Partial<UpdateStateSnapshot> {
  return {
    localPobVersion: localVers.localPobVersion,
    pobToolsVersion: localVers.pobToolsVersion,
    pobToolsTag: localVers.pobToolsTag,
    dataVersion: localVers.dataVersion,
  };
}

export function finalizeGithubUpdateSnapshot(params: {
  readonly activeDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly localVers: LocalEngineVersions;
  readonly remoteVer: string | null;
  readonly prevEngineRef: string;
  readonly effEngineRef: string;
  readonly remoteRefField: Readonly<Record<string, string>>;
  readonly prevStateEtag: string | null;
  readonly newEtag: string | null;
  readonly needsEngineUpdate: boolean;
  readonly downgradeBlocked: boolean;
  readonly downgradeReason: string | null;
  readonly remoteManifest: PobManifest | null;
  readonly manifestSigVerified: boolean;
  readonly pobToolsRes: StagePobToolsResult | null;
  readonly zhApplyStatus: PobToolsUpdateStatus;
  readonly zhApplyReason: string;
  readonly stagedSize: number;
  readonly deletedCount: number;
  readonly applyRes: Awaited<ReturnType<typeof applyStagedFilesWithGate>>;
}): UpdateStateSnapshot {
  const { activeDir, rtDir, env, localVers, remoteVer, pobToolsRes, applyRes } = params;
  if (!applyRes.ok) {
    return makeSnapshotRecord(
      STATE_DEGRADED_ROLLBACK,
      activeDir,
      rtDir,
      env,
      {
        ...localVersionMeta(localVers),
        remotePobVersion: remoteVer,
        engineRef: params.prevEngineRef,
        ...params.remoteRefField,
        pobManifestEtag: params.prevStateEtag,
        pobToolsUpdateStatus: pobToolsRes !== null ? "failed" : params.zhApplyStatus,
        pobToolsUpdateReason:
          pobToolsRes !== null ? (applyRes.error ?? "gate_result failed") : params.zhApplyReason,
        networkError: applyRes.error ?? "gate_result failed",
        rolledBack: applyRes.rolledBack,
      },
      { platform: params.plat },
    );
  }
  const pobToolsSigVerified = pobToolsRes?.signatureVerified === true;
  const combinedSigVerified =
    params.needsEngineUpdate && pobToolsRes !== null
      ? params.manifestSigVerified && pobToolsSigVerified
      : params.needsEngineUpdate
        ? params.manifestSigVerified
        : pobToolsSigVerified;
  const nextLatestTree =
    params.needsEngineUpdate && params.remoteManifest !== null
      ? extractManifestLatestTreeVersion(params.remoteManifest)
      : (localVers.latestTreeVersion ?? null);
  const nextUpstreamCommit = params.needsEngineUpdate ? null : (localVers.upstreamCommit ?? null);
  return makeSnapshotRecord(
    STATE_UPDATED,
    activeDir,
    rtDir,
    env,
    {
      localPobVersion: params.needsEngineUpdate ? remoteVer : localVers.localPobVersion,
      remotePobVersion: remoteVer,
      source: "github",
      engineRef: params.downgradeBlocked ? params.prevEngineRef : params.effEngineRef,
      pobManifestEtag: params.downgradeBlocked ? params.prevStateEtag : params.newEtag,
      pobToolsVersion: pobToolsRes?.pobToolsVersion ?? localVers.pobToolsVersion,
      pobToolsTag: pobToolsRes?.pobToolsTag ?? localVers.pobToolsTag,
      dataVersion: pobToolsRes?.dataVersion ?? localVers.dataVersion,
      pobToolsUpdateStatus: params.zhApplyStatus,
      pobToolsUpdateReason: params.zhApplyReason,
      updatedFilesCount: params.stagedSize,
      deletedFilesCount: params.deletedCount,
      signatureVerified: combinedSigVerified,
      ...(params.needsEngineUpdate
        ? { manifestSignatureVerified: params.manifestSigVerified }
        : {}),
      ...(pobToolsRes !== null ? { pobToolsSignatureVerified: pobToolsSigVerified } : {}),
      ...(nextUpstreamCommit !== null ? { upstreamCommit: nextUpstreamCommit } : {}),
      ...(nextLatestTree !== null ? { latestTreeVersion: nextLatestTree } : {}),
      ...buildDowngradeSnapshotFields(params.downgradeBlocked, params.downgradeReason),
      ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
    },
    { platform: params.plat },
  );
}

export function buildManifestCheckErrorSnapshot(params: {
  readonly activeDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly plat: NodeJS.Platform;
  readonly localVers: LocalEngineVersions;
  readonly prevEngineRef: string;
  readonly effEngineRef: string;
  readonly refChanged: boolean;
  readonly prevStateEtag: string | null;
  readonly detail: string;
  readonly checkOnly: boolean;
}): UpdateStateSnapshot {
  return makeSnapshotRecord(
    STATE_DEGRADED_NETWORK,
    params.activeDir,
    params.rtDir,
    params.env,
    {
      ...localVersionMeta(params.localVers),
      engineRef: params.prevEngineRef,
      ...(params.refChanged ? { remoteEngineRef: params.effEngineRef } : {}),
      pobManifestEtag: params.prevStateEtag,
      pobToolsUpdateStatus: "skipped",
      pobToolsUpdateReason: "skipped because PoB2 engine manifest check failed",
      networkError: params.detail,
    },
    { persist: !params.checkOnly, platform: params.plat },
  );
}

export function buildUpToDateOrCheckSnapshot(params: {
  readonly activeDir: string;
  readonly rtDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly localVers: LocalEngineVersions;
  readonly remoteVer: string | null;
  readonly prevEngineRef: string;
  readonly effEngineRef: string;
  readonly refChanged: boolean;
  readonly prevStateEtag: string | null;
  readonly newEtag: string | null;
  readonly downgradeBlocked: boolean;
  readonly downgradeReason: string | null;
  readonly zhCheck: PobToolsCheckResult;
  readonly updateAvailable: boolean;
  readonly diff: ReturnType<typeof diffPobManifest>;
  readonly checkOnly: boolean;
  readonly plat: NodeJS.Platform;
}): UpdateStateSnapshot {
  const { localVers, zhCheck, downgradeBlocked } = params;
  return makeSnapshotRecord(
    params.updateAvailable ? STATE_UPDATE_AVAILABLE : STATE_UP_TO_DATE,
    params.activeDir,
    params.rtDir,
    params.env,
    {
      ...localVersionMeta(localVers),
      remotePobVersion: params.remoteVer,
      engineRef: params.checkOnly || downgradeBlocked ? params.prevEngineRef : params.effEngineRef,
      ...(params.refChanged ? { remoteEngineRef: params.effEngineRef } : {}),
      pobManifestEtag: params.checkOnly || downgradeBlocked ? params.prevStateEtag : params.newEtag,
      ...(localVers.upstreamCommit ? { upstreamCommit: localVers.upstreamCommit } : {}),
      ...(localVers.latestTreeVersion ? { latestTreeVersion: localVers.latestTreeVersion } : {}),
      ...buildDowngradeSnapshotFields(downgradeBlocked, params.downgradeReason),
      ...(zhCheck.toolsInfo !== null
        ? {
            remotePobToolsVersion: zhCheck.toolsInfo.version,
            remotePobToolsTag: zhCheck.toolsInfo.tag,
            remoteDataVersion: zhCheck.expectedDataVersion,
          }
        : {}),
      pobToolsUpdateStatus: zhCheck.status,
      pobToolsUpdateReason: zhCheck.reason,
      updateAvailable: params.updateAvailable,
      pobFilesChanged: params.diff.toDownload.length,
      pobFilesDeleted: params.diff.toDelete.length,
    },
    { persist: !params.checkOnly, platform: params.plat },
  );
}
