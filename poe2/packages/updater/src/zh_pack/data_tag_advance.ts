// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { compareSemver, isRecord, parseSemverTuple, readOptionalString } from "@pob4agents/core";
import { isAbortError, isProgrammingError, UpdateAppError } from "@pob4agents/platform";
import { POBTOOLS_DOWNLOAD_BASE } from "../constants.js";
import { fetchWithRetry, type SleepFn } from "../net/download_throttle.js";
import type { HttpFetcher, HttpFetchInit, HttpFetchResponse } from "../net/http_types.js";
import { decodeResponseText } from "../net/releases.js";
import { isSignatureVerificationError } from "../net/signature.js";
import { verifyPobToolsManifest } from "./trust.js";

export const MAX_DATA_TAG_ADVANCE = 16;

const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SAFE_ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+()[\]-]{0,199}$/;
const WINDOWS_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i;
const DATA_TAG_SEQ_RE = /^data-(\d{1,9})$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const OK_OR_NOT_FOUND_STATUSES: ReadonlySet<number> = new Set([200, 404]);
const METADATA_RETRY_ATTEMPTS = 3;
const METADATA_BACKOFF_BASE_MS = 200;

const POBTOOLS_INTEGRITY_REASONS: ReadonlySet<string> = new Set([
  "pobtools_unsafe_tag",
  "pobtools_unsafe_asset",
  "pobtools_manifest_identity_mismatch",
  "pobtools_malformed_manifest",
  "pobtools_sha256_mismatch",
  "zip_security",
]);

export interface PobToolsAssetDescriptor {
  readonly name: string;
  readonly sha256: string;
}

export function isPobToolsIntegrityError(err: unknown): boolean {
  if (isSignatureVerificationError(err)) {
    return true;
  }
  if (err instanceof UpdateAppError && isRecord(err.details)) {
    const reason = readOptionalString(err.details, "reason");
    return reason !== undefined && POBTOOLS_INTEGRITY_REASONS.has(reason);
  }
  return false;
}

export function validateSafeTag(rawTag: string): string {
  const tag = rawTag.trim();
  if (tag.length === 0 || tag.includes("..") || !SAFE_TAG_RE.test(tag)) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Refusing PobTools-zh release with unsafe tag: '${tag.slice(0, 80)}'`,
      { details: { reason: "pobtools_unsafe_tag" } },
    );
  }
  return tag;
}

export function validateSafeZipAssetName(rawName: unknown): string {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (
    name.length === 0 ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("..") ||
    path.basename(name) !== name ||
    !SAFE_ASSET_NAME_RE.test(name) ||
    WINDOWS_DEVICE_RE.test(name) ||
    !name.toLowerCase().endsWith(".zip")
  ) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Refusing release asset with unsafe filename: '${String(rawName ?? "").slice(0, 80)}'`,
      { details: { reason: "pobtools_unsafe_asset" } },
    );
  }
  return name;
}

export function isVersionGte(verA: string, verB: string | undefined): boolean {
  if (!verB || verB.trim().length === 0) {
    return true;
  }
  if (parseSemverTuple(verA) === null || parseSemverTuple(verB) === null) {
    return true;
  }
  return compareSemver(verA, verB) >= 0;
}

export function readZipAssets(
  manifest: Readonly<Record<string, unknown>>,
): PobToolsAssetDescriptor[] {
  const rawAssets = manifest.assets;
  if (!Array.isArray(rawAssets)) {
    return [];
  }
  const out: PobToolsAssetDescriptor[] = [];
  for (const item of rawAssets) {
    if (!isRecord(item)) {
      continue;
    }
    const name = readOptionalString(item, "name")?.trim() ?? "";
    const sha256 = (readOptionalString(item, "sha256") ?? "").trim().toLowerCase();
    if (name.toLowerCase().endsWith(".zip")) {
      out.push({ name, sha256 });
    }
  }
  return out;
}

export function pickPobToolsDataAsset(
  dataManifest: Readonly<Record<string, unknown>>,
): PobToolsAssetDescriptor | null {
  const zips = readZipAssets(dataManifest);
  const dataV2 = zips.find((a) => a.name.toLowerCase().includes("datav2"));
  return dataV2 ?? zips[0] ?? null;
}

/**
 * A signed manifest stays valid forever, so check that it is the one that was
 * asked for: a mirror must not replay an older release or swap app for data.
 */
export function requireManifestIdentity(
  manifest: Readonly<Record<string, unknown>>,
  expectedTag: string,
  expectedLine: "app" | "data",
): void {
  const tag = readOptionalString(manifest, "tag");
  const line = readOptionalString(manifest, "line");
  if (tag !== expectedTag || line !== expectedLine) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `PobTools-zh manifest for '${expectedTag}' names tag '${tag ?? ""}' and line '${line ?? ""}' (expected '${expectedTag}' / '${expectedLine}').`,
      { details: { reason: "pobtools_manifest_identity_mismatch" } },
    );
  }
}

export function parseManifestObjectJson(
  resp: HttpFetchResponse,
  label: string,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeResponseText(resp));
  } catch (err) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Malformed PobTools-zh manifest JSON for '${label}': ${err instanceof Error ? err.message : String(err)}`,
      { cause: err, details: { reason: "pobtools_malformed_manifest" } },
    );
  }
  if (!isRecord(parsed)) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `PobTools-zh manifest JSON for '${label}' is not an object.`,
      { details: { reason: "pobtools_malformed_manifest" } },
    );
  }
  return parsed;
}

export function parseDataTagNumber(tag: string): number | null {
  const match = DATA_TAG_SEQ_RE.exec(tag);
  if (match?.[1] === undefined) {
    return null;
  }
  const num = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(num) ? num : null;
}

export async function fetchPobToolsMetadata(
  fetcher: HttpFetcher,
  url: string,
  label: string,
  init: HttpFetchInit,
  options: {
    readonly acceptStatuses?: ReadonlySet<number> | undefined;
    readonly rejectEmptyBody?: boolean | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly maxAttempts?: number | undefined;
    readonly baseBackoffMs?: number | undefined;
    readonly maxRetryAfterMs?: number | undefined;
    readonly sleep?: SleepFn | undefined;
  } = {},
): Promise<HttpFetchResponse> {
  return fetchWithRetry(url, init, {
    fetcher,
    label,
    acceptStatuses: options.acceptStatuses,
    rejectEmptyBody: options.rejectEmptyBody,
    signal: options.signal,
    maxAttempts: options.maxAttempts ?? METADATA_RETRY_ATTEMPTS,
    baseBackoffMs: options.baseBackoffMs ?? METADATA_BACKOFF_BASE_MS,
    maxRetryAfterMs: options.maxRetryAfterMs,
    sleep: options.sleep,
  });
}

export interface ResolvePobToolsDataManifestOptions {
  readonly rawDataTag: string | undefined;
  readonly appVersion: string;
  readonly fetcher: HttpFetcher;
  readonly via: (url: string) => string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly pobToolsPublicKeys?: readonly string[] | undefined;
}

async function fetchVerifiedDataManifest(
  candidateTag: string,
  options: ResolvePobToolsDataManifestOptions,
): Promise<Record<string, unknown> | null> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("Download aborted", "AbortError");
  }
  const url = options.via(
    `${POBTOOLS_DOWNLOAD_BASE}/${candidateTag}/PobTools-manifest-${candidateTag}.json`,
  );
  const resp = await fetchPobToolsMetadata(
    options.fetcher,
    url,
    "PobTools-zh data manifest JSON",
    { timeoutMs: options.timeoutMs, signal: options.signal },
    {
      signal: options.signal,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
      acceptStatuses: OK_OR_NOT_FOUND_STATUSES,
      rejectEmptyBody: true,
    },
  );
  if (resp.status === 404) {
    return null;
  }
  const label = `PobTools-manifest-${candidateTag}.json`;
  await verifyPobToolsManifest(url, resp, options.fetcher, {
    label,
    publicKeys: options.pobToolsPublicKeys,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  });
  const parsed = parseManifestObjectJson(resp, label);
  requireManifestIdentity(parsed, candidateTag, "data");
  return parsed;
}

/**
 * Fetch the baseline data manifest pinned by `appManifest.dataTag` (fail-closed
 * on any status other than 200/404, signature error, or identity mismatch),
 * then boundedly probe sequential `data-(n+1)` releases up to `MAX_DATA_TAG_ADVANCE`
 * steps to discover signed, compatible data-only updates published after the app release.
 *
 * Security errors (signature, identity, malformed JSON, unsafe asset) always fail
 * closed; non-security transient transport/HTTP errors during the optional forward
 * probe preserve the last verified compatible manifest so `pob2 update` stays resilient.
 */
export async function resolvePobToolsDataManifest(
  options: ResolvePobToolsDataManifestOptions,
): Promise<Record<string, unknown> | null> {
  const rawTag = options.rawDataTag?.trim();
  if (!rawTag || rawTag.length === 0) {
    return null;
  }
  const safeBaseTag = validateSafeTag(rawTag);
  // Baseline dataTag keeps strict fail-closed semantics (404 = absent; non-200/404 throws).
  const baseline = await fetchVerifiedDataManifest(safeBaseTag, options);
  if (baseline === null) {
    return null;
  }
  const baseNum = parseDataTagNumber(safeBaseTag);
  if (baseNum === null) {
    return baseline;
  }

  let bestManifest = baseline;
  for (let step = 1; step <= MAX_DATA_TAG_ADVANCE; step += 1) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new DOMException("Download aborted", "AbortError");
    }
    const candidateTag = `data-${baseNum + step}`;
    let candidate: Record<string, unknown> | null;
    try {
      candidate = await fetchVerifiedDataManifest(candidateTag, options);
    } catch (err) {
      if (
        isPobToolsIntegrityError(err) ||
        isProgrammingError(err) ||
        options.signal?.aborted ||
        isAbortError(err)
      ) {
        throw err;
      }
      break;
    }
    if (candidate === null) {
      break;
    }
    const candidateMinApp = readOptionalString(candidate, "minApp");
    if (!isVersionGte(options.appVersion, candidateMinApp)) {
      break;
    }
    const candidateAsset = pickPobToolsDataAsset(candidate);
    if (candidateAsset === null) {
      break;
    }
    validateSafeZipAssetName(candidateAsset.name);
    if (!SHA256_HEX_RE.test(candidateAsset.sha256)) {
      break;
    }
    bestManifest = candidate;
  }
  return bestManifest;
}
