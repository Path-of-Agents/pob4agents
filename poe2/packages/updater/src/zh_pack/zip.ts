// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  compareSemver,
  parseSemverTuple,
  readOptionalString,
  redactUrlCredentials,
} from "@pob4agents/core";
import { atomicWriteFile, UpdateAppError } from "@pob4agents/platform";
import {
  LARGE_DOWNLOAD_IDLE_TIMEOUT_MS,
  METADATA_FETCH_TIMEOUT_MS,
  POBTOOLS_APP_ONLY_PREFIXES,
  POBTOOLS_DATA_ONLY_PREFIXES,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  POBTOOLS_META_FILENAME,
  rewriteGithubUrl,
  trimTrailingSlashes,
} from "../constants.js";
import { fetchWithRetry, type SleepFn } from "../net/download_throttle.js";
import type { HttpFetcher } from "../net/http_types.js";
import {
  fetchPobToolsMetadata,
  isPobToolsIntegrityError,
  isVersionGte,
  type PobToolsAssetDescriptor,
  parseManifestObjectJson,
  pickPobToolsDataAsset,
  readZipAssets,
  requireManifestIdentity,
  resolvePobToolsDataManifest,
  validateSafeTag,
  validateSafeZipAssetName,
} from "./data_tag_advance.js";
import { verifyPobToolsManifest } from "./trust.js";
import { type ExtractZipOptions, extractZipSafely } from "./zip_extract.js";

export {
  type ExtractZipOptions,
  extractZipSafely,
  isPobToolsIntegrityError,
  type PobToolsAssetDescriptor,
};

const REDIRECT_OR_OK_STATUSES: ReadonlySet<number> = new Set([200, 301, 302, 303, 307, 308]);
const DATA_TAG_NUM_RE = /^data-(\d+)$/i;

export interface PobToolsLatestInfo {
  readonly tag: string;
  readonly version: string;
  readonly manifest: Record<string, unknown>;
  readonly dataManifest: Record<string, unknown> | null;
  readonly signatureVerified?: boolean | undefined;
}

export interface StagePobToolsResult {
  readonly stagedFiles: Map<string, string>;
  readonly pobToolsVersion: string;
  readonly pobToolsTag: string;
  readonly dataVersion: string | null;
  readonly signatureVerified?: boolean | undefined;
}

function extractTagFromLocation(location: string): string {
  const markerIdx = location.lastIndexOf("/tag/");
  if (markerIdx >= 0) {
    const raw = trimTrailingSlashes(location.slice(markerIdx + 5).split("?")[0] ?? "");
    const decoded = decodeURIComponent(raw);
    return validateSafeTag(decoded);
  }
  throw new UpdateAppError(
    "POE2-UPDATE-ERROR",
    `Could not extract safe PobTools-zh release tag from Location: '${redactUrlCredentials(location)}'`,
  );
}

function pickPobToolsAppAsset(
  manifest: Readonly<Record<string, unknown>>,
): PobToolsAssetDescriptor | null {
  const zips = readZipAssets(manifest);
  if (zips.length === 0) {
    return null;
  }
  const updateZip = zips.find((a) => a.name.toLowerCase().includes("update"));
  if (updateZip !== undefined) {
    return updateZip;
  }
  const regular = zips.find((a) => {
    const low = a.name.toLowerCase();
    return !low.includes("update") && !low.includes("datav2");
  });
  return regular ?? zips[0] ?? null;
}

export async function fetchPobToolsLatestInfo(options: {
  readonly fetcher: HttpFetcher;
  readonly mirror?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  /** PobTools-zh ECDSA P-256 keys; defaults to its pinned release keys. */
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}): Promise<PobToolsLatestInfo> {
  const timeoutMs = options.timeoutMs ?? METADATA_FETCH_TIMEOUT_MS;
  const via = (url: string): string => rewriteGithubUrl(url, options.mirror, options.env);
  const retryOpts = {
    signal: options.signal,
    maxAttempts: options.maxAttempts,
    baseBackoffMs: options.baseBackoffMs,
    maxRetryAfterMs: options.maxRetryAfterMs,
    sleep: options.sleep,
  };
  const latestResp = await fetchPobToolsMetadata(
    options.fetcher,
    via(POBTOOLS_LATEST_URL),
    "PobTools-zh releases/latest",
    { redirect: "manual", timeoutMs, signal: options.signal },
    { ...retryOpts, acceptStatuses: REDIRECT_OR_OK_STATUSES },
  );

  let tag: string;
  if (
    latestResp.status === 301 ||
    latestResp.status === 302 ||
    latestResp.status === 303 ||
    latestResp.status === 307 ||
    latestResp.status === 308
  ) {
    tag = extractTagFromLocation(latestResp.headers.location ?? "");
  } else if (latestResp.status === 200 && latestResp.url.includes("/tag/")) {
    tag = extractTagFromLocation(latestResp.url);
  } else {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Unexpected HTTP ${latestResp.status} from PobTools-zh releases/latest.`,
    );
  }

  const manifestUrl = via(`${POBTOOLS_DOWNLOAD_BASE}/${tag}/PobTools-manifest-${tag}.json`);
  const mResp = await fetchPobToolsMetadata(
    options.fetcher,
    manifestUrl,
    "PobTools-zh manifest JSON",
    { timeoutMs, signal: options.signal },
    { ...retryOpts, rejectEmptyBody: true },
  );
  // The asset sha256 values below are trusted only because this manifest is
  // signed, so a missing signature fails like PobTools-zh's own client does.
  const appLabel = `PobTools-manifest-${tag}.json`;
  const sigOutcome = await verifyPobToolsManifest(manifestUrl, mResp, options.fetcher, {
    label: appLabel,
    publicKeys: options.pobToolsPublicKeys,
    timeoutMs,
    signal: options.signal,
  });
  const parsedManifest = parseManifestObjectJson(mResp, appLabel);
  requireManifestIdentity(parsedManifest, tag, "app");

  const version = (readOptionalString(parsedManifest, "version") ?? tag.replace(/^v/i, "")).trim();
  const dataManifest = await resolvePobToolsDataManifest({
    rawDataTag: readOptionalString(parsedManifest, "dataTag"),
    appVersion: version,
    fetcher: options.fetcher,
    via,
    timeoutMs,
    signal: options.signal,
    maxAttempts: options.maxAttempts,
    baseBackoffMs: options.baseBackoffMs,
    maxRetryAfterMs: options.maxRetryAfterMs,
    sleep: options.sleep,
    pobToolsPublicKeys: options.pobToolsPublicKeys,
  });

  return {
    tag,
    version,
    manifest: parsedManifest,
    dataManifest,
    signatureVerified: sigOutcome.verified,
  };
}

// The zip is trusted through the sha256 in its signed PobTools-zh manifest.
// Uses stalled-read (idle) timeout instead of a fixed total timeout so slow
// links finish downloading the 51 MB archive while truly stalled streams abort.
async function downloadAndVerifyZip(
  url: string,
  expectedSha256: string,
  assetName: string,
  fetcher: HttpFetcher,
  options: {
    readonly signal?: AbortSignal | undefined;
    readonly idleTimeoutMs?: number | undefined;
    readonly maxAttempts?: number | undefined;
    readonly baseBackoffMs?: number | undefined;
    readonly maxRetryAfterMs?: number | undefined;
    readonly sleep?: SleepFn | undefined;
  } = {},
): Promise<Uint8Array> {
  const idleTimeoutMs = options.idleTimeoutMs ?? LARGE_DOWNLOAD_IDLE_TIMEOUT_MS;
  const resp = await fetchWithRetry(
    url,
    { idleTimeoutMs, signal: options.signal },
    {
      fetcher,
      label: assetName,
      signal: options.signal,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
    },
  );
  const actual = crypto.createHash("sha256").update(resp.body).digest("hex").toLowerCase();
  if (expectedSha256.length === 0 || actual !== expectedSha256) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `SHA256 mismatch for '${assetName}': expected ${expectedSha256 || "<missing>"}, got ${actual}.`,
      { details: { reason: "pobtools_sha256_mismatch" } },
    );
  }
  return resp.body;
}

export function resolvePobToolsExpectedDataVersion(
  toolsInfo: PobToolsLatestInfo,
  includeZh = true,
): string | null {
  if (!includeZh || toolsInfo.dataManifest === null) {
    return null;
  }
  const minApp = readOptionalString(toolsInfo.dataManifest, "minApp");
  if (!isVersionGte(toolsInfo.version, minApp)) {
    return null;
  }
  if (pickPobToolsDataAsset(toolsInfo.dataManifest) === null) {
    return null;
  }
  const rawTag =
    readOptionalString(toolsInfo.dataManifest, "tag") ??
    readOptionalString(toolsInfo.manifest, "dataTag") ??
    "";
  return validateSafeTag(rawTag);
}

export interface PobToolsUpdateEvaluation {
  readonly needsUpdate: boolean;
  readonly reason: string;
  readonly expectedDataVersion: string | null;
}

export function evaluatePobToolsUpdate(
  localVers: {
    readonly pobToolsVersion: string | null;
    readonly pobToolsTag: string | null;
    readonly dataVersion: string | null;
  },
  toolsInfo: PobToolsLatestInfo,
  options: {
    readonly includeZh?: boolean | undefined;
    readonly force?: boolean | undefined;
  } = {},
): PobToolsUpdateEvaluation {
  const includeZh = options.includeZh !== false;
  const expectedDataVersion = resolvePobToolsExpectedDataVersion(toolsInfo, includeZh);
  if (options.force === true) {
    return { needsUpdate: true, reason: "force refresh requested", expectedDataVersion };
  }

  const localVer = localVers.pobToolsVersion?.trim() || null;
  const localTag = localVers.pobToolsTag?.trim() || null;
  if (localVer === null && localTag === null) {
    return {
      needsUpdate: true,
      reason: `local PobTools-zh version missing -> ${toolsInfo.tag}`,
      expectedDataVersion,
    };
  }
  if (
    localVer !== null &&
    parseSemverTuple(localVer) !== null &&
    parseSemverTuple(toolsInfo.version) !== null
  ) {
    const cmp = compareSemver(toolsInfo.version, localVer);
    if (cmp > 0) {
      return {
        needsUpdate: true,
        reason: `PobTools-zh ${localVer} -> ${toolsInfo.version}`,
        expectedDataVersion,
      };
    }
    if (cmp < 0) {
      return {
        needsUpdate: false,
        reason: `local PobTools-zh ${localVer} is ahead of remote ${toolsInfo.version}`,
        expectedDataVersion,
      };
    }
  } else if (localTag !== toolsInfo.tag && localVer !== toolsInfo.version) {
    return {
      needsUpdate: true,
      reason: `PobTools-zh ${localTag ?? localVer ?? "unknown"} -> ${toolsInfo.tag}`,
      expectedDataVersion,
    };
  }

  if (includeZh && expectedDataVersion !== null) {
    const localData = localVers.dataVersion?.trim() || null;
    if (localData === null) {
      return {
        needsUpdate: true,
        reason: `PobTools-zh data pack missing -> ${expectedDataVersion}`,
        expectedDataVersion,
      };
    }
    if (localData !== expectedDataVersion) {
      const mLocal = DATA_TAG_NUM_RE.exec(localData);
      const mRemote = DATA_TAG_NUM_RE.exec(expectedDataVersion);
      if (mLocal?.[1] !== undefined && mRemote?.[1] !== undefined) {
        const localNum = Number.parseInt(mLocal[1], 10);
        const remoteNum = Number.parseInt(mRemote[1], 10);
        if (remoteNum > localNum) {
          return {
            needsUpdate: true,
            reason: `PobTools-zh data ${localData} -> ${expectedDataVersion}`,
            expectedDataVersion,
          };
        }
        return {
          needsUpdate: false,
          reason: `local PobTools-zh data ${localData} is up to date (remote ${expectedDataVersion})`,
          expectedDataVersion,
        };
      }
      return {
        needsUpdate: true,
        reason: `PobTools-zh data ${localData} -> ${expectedDataVersion}`,
        expectedDataVersion,
      };
    }
  }

  return { needsUpdate: false, reason: "already up to date", expectedDataVersion };
}

export async function stagePobToolsAssets(
  stagingDir: string,
  toolsInfo: PobToolsLatestInfo,
  options: {
    readonly fetcher: HttpFetcher;
    readonly includeZh?: boolean | undefined;
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly signal?: AbortSignal | undefined;
    /** Runs right before each verified zip is extracted into `stagingDir`; a throw stops it. */
    readonly beforeWrite?: (() => void) | undefined;
    readonly idleTimeoutMs?: number | undefined;
    readonly maxAttempts?: number | undefined;
    readonly baseBackoffMs?: number | undefined;
    readonly maxRetryAfterMs?: number | undefined;
    readonly sleep?: SleepFn | undefined;
  },
): Promise<StagePobToolsResult> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("Download aborted", "AbortError");
  }
  const stagedFiles = new Map<string, string>();
  const via = (url: string): string => rewriteGithubUrl(url, options.mirror, options.env);
  const extractRoot = path.join(stagingDir, "_extract");

  const appAsset = pickPobToolsAppAsset(toolsInfo.manifest);
  if (appAsset === null) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      "No PobTools-zh app zip asset found in manifest.",
    );
  }
  const safeAppName = validateSafeZipAssetName(appAsset.name);
  const appUrl = via(
    `${POBTOOLS_DOWNLOAD_BASE}/${toolsInfo.tag}/${encodeURIComponent(safeAppName)}`,
  );
  const appBytes = await downloadAndVerifyZip(
    appUrl,
    appAsset.sha256,
    safeAppName,
    options.fetcher,
    options,
  );
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("Download aborted", "AbortError");
  }
  // Nothing in `stagingDir` changes until the app zip is in memory and verified.
  options.beforeWrite?.();
  fs.rmSync(extractRoot, { recursive: true, force: true });
  const appExtracted = extractZipSafely(
    appBytes,
    path.join(extractRoot, path.parse(safeAppName).name),
    {
      skipPrefixes: ["PoE1", "PoE2"],
      onlyPrefixes: POBTOOLS_APP_ONLY_PREFIXES,
    },
  );
  for (const [rel, full] of appExtracted.entries()) {
    stagedFiles.set(rel, full);
  }

  let installedDataVer: string | null = null;
  const includeZh = options.includeZh !== false;
  if (includeZh && toolsInfo.dataManifest !== null) {
    const minApp = readOptionalString(toolsInfo.dataManifest, "minApp");
    if (isVersionGte(toolsInfo.version, minApp)) {
      const dataAsset = pickPobToolsDataAsset(toolsInfo.dataManifest);
      if (dataAsset !== null) {
        const rawTag =
          readOptionalString(toolsInfo.dataManifest, "tag") ??
          readOptionalString(toolsInfo.manifest, "dataTag") ??
          "";
        const safeDataTag = validateSafeTag(rawTag);
        const safeDataName = validateSafeZipAssetName(dataAsset.name);
        const dataUrl = via(
          `${POBTOOLS_DOWNLOAD_BASE}/${safeDataTag}/${encodeURIComponent(safeDataName)}`,
        );
        const dataBytes = await downloadAndVerifyZip(
          dataUrl,
          dataAsset.sha256,
          safeDataName,
          options.fetcher,
          options,
        );
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new DOMException("Download aborted", "AbortError");
        }
        options.beforeWrite?.();
        const dataExtracted = extractZipSafely(
          dataBytes,
          path.join(extractRoot, path.parse(safeDataName).name),
          {
            skipPrefixes: ["PoE1", "PoE2"],
            onlyPrefixes: POBTOOLS_DATA_ONLY_PREFIXES,
          },
        );
        for (const [rel, full] of dataExtracted.entries()) {
          stagedFiles.set(rel, full);
        }
        installedDataVer = safeDataTag;
      }
    }
  }

  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("Download aborted", "AbortError");
  }
  const metaPath = path.join(stagingDir, POBTOOLS_META_FILENAME);
  atomicWriteFile(
    metaPath,
    Buffer.from(
      `${JSON.stringify(
        {
          pobToolsVersion: toolsInfo.version,
          pobToolsTag: toolsInfo.tag,
          dataVersion: installedDataVer,
        },
        null,
        2,
      )}\n`,
      "utf8",
    ),
  );
  stagedFiles.set(POBTOOLS_META_FILENAME, metaPath);

  return {
    stagedFiles,
    pobToolsVersion: toolsInfo.version,
    pobToolsTag: toolsInfo.tag,
    dataVersion: installedDataVer,
    signatureVerified: toolsInfo.signatureVerified === true,
  };
}
