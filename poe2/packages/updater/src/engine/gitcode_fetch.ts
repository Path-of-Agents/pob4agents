// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import { EXIT_CODES, isRecord, parseSemverTuple, readOptionalString } from "@pob4agents/core";
import { UpdateAppError } from "@pob4agents/platform";
import {
  LARGE_DOWNLOAD_IDLE_TIMEOUT_MS,
  METADATA_FETCH_TIMEOUT_MS,
  POB2_BUNDLE_MAX_BYTES,
  POB2_ENGINE_BUNDLE_NAME,
  POB2_ZH_PACK_BUNDLE_NAME,
  type ReleaseSource,
  resolveReleaseTagOverride,
} from "../constants.js";
import { fetchWithRetry, type SleepFn } from "../net/download_throttle.js";
import type { HttpFetcher } from "../net/http_types.js";
import { assetUrl, channelJsonUrl, decodeResponseText } from "../net/releases.js";
import { parseSha256Sums, SIG_NAME, SUMS_NAME, verifyManifestSignature } from "../net/signature.js";

const METADATA_RETRY_ATTEMPTS = 3;
const METADATA_BACKOFF_BASE_MS = 200;

export interface GitCodeFetchOptions {
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly fetcher: HttpFetcher;
  readonly source?: ReleaseSource | undefined;
  readonly mirror?: string | null | undefined;
  readonly releaseTag?: string | undefined;
  readonly gitcodeChannelUrl?: string | undefined;
  readonly gitcodeDownloadBase?: string | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
}

export interface VerifiedGitCodeSums {
  readonly sums: Record<string, string>;
  readonly sumsSignatureVerified: boolean;
}

export interface VerifiedGitCodeBundle {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly sha256Verified: boolean;
}

/**
 * Run two async branches under a shared `AbortController`: if either rejects,
 * abort the sibling immediately and wait for BOTH to settle before rethrowing.
 */
export async function runParallelAbortable<A, B>(
  first: (signal: AbortSignal) => Promise<A>,
  second: (signal: AbortSignal) => Promise<B>,
): Promise<readonly [A, B]> {
  const controller = new AbortController();
  let hasError = false;
  let firstError: unknown = null;
  const recordFail = (err: unknown): never => {
    if (!hasError) {
      hasError = true;
      firstError = err;
    }
    if (!controller.signal.aborted) {
      controller.abort(err);
    }
    throw err;
  };
  const [resA, resB] = await Promise.allSettled([
    first(controller.signal).catch(recordFail),
    second(controller.signal).catch(recordFail),
  ]);
  if (hasError) {
    throw firstError;
  }
  if (resA.status === "rejected") {
    throw resA.reason;
  }
  if (resB.status === "rejected") {
    throw resB.reason;
  }
  return [resA.value, resB.value] as const;
}

export async function resolveGitCodeReleaseTag(options: {
  readonly fetcher: HttpFetcher;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly source?: ReleaseSource | undefined;
  readonly mirror?: string | null | undefined;
  readonly releaseTag?: string | undefined;
  readonly gitcodeChannelUrl?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
}): Promise<string> {
  const override = resolveReleaseTagOverride(options.releaseTag, options.env);
  if (override !== null) {
    return override;
  }
  const source = options.source ?? "gitcode";
  const sourceLabel = source === "github" ? "GitHub" : "GitCode";
  const url = channelJsonUrl({
    source,
    mirror: options.mirror,
    env: options.env,
    gitcodeChannelUrl: options.gitcodeChannelUrl,
  });
  const resp = await fetchWithRetry(
    url,
    { timeoutMs: METADATA_FETCH_TIMEOUT_MS, signal: options.signal },
    {
      fetcher: options.fetcher,
      label: `${sourceLabel} bucket/pob2.json`,
      rejectEmptyBody: true,
      signal: options.signal,
      maxAttempts: options.maxAttempts ?? METADATA_RETRY_ATTEMPTS,
      baseBackoffMs: options.baseBackoffMs ?? METADATA_BACKOFF_BASE_MS,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
    },
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeResponseText(resp));
  } catch (err) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `${sourceLabel} bucket/pob2.json is not valid JSON.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        cause: err,
      },
    );
  }
  if (!isRecord(parsed)) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `${sourceLabel} bucket/pob2.json must be a JSON object.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const ver = (readOptionalString(parsed, "version") ?? "").trim();
  if (ver.length === 0 || parseSemverTuple(ver) === null) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `${sourceLabel} bucket/pob2.json has invalid version '${ver}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return ver.startsWith("poe2-v") ? ver : `poe2-v${ver.replace(/^v/i, "")}`;
}

export function extractRequiredBundleShas(
  sums: Readonly<Record<string, string>>,
  tag: string,
  source: ReleaseSource = "gitcode",
): { readonly engineSha: string; readonly zhPackSha: string } {
  const engineSha = Object.hasOwn(sums, POB2_ENGINE_BUNDLE_NAME)
    ? sums[POB2_ENGINE_BUNDLE_NAME]?.trim().toLowerCase()
    : undefined;
  if (!engineSha) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Release '${tag}' does not list '${POB2_ENGINE_BUNDLE_NAME}' in ${SUMS_NAME}. Wait for a PoE2 release with dual engine bundles or install offline with --from-dir.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { source, tag, missingAsset: POB2_ENGINE_BUNDLE_NAME },
      },
    );
  }
  const zhPackSha = Object.hasOwn(sums, POB2_ZH_PACK_BUNDLE_NAME)
    ? sums[POB2_ZH_PACK_BUNDLE_NAME]?.trim().toLowerCase()
    : undefined;
  if (!zhPackSha) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Release '${tag}' does not list '${POB2_ZH_PACK_BUNDLE_NAME}' in ${SUMS_NAME}. Wait for a PoE2 release with dual engine bundles or install offline with --from-dir.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { source, tag, missingAsset: POB2_ZH_PACK_BUNDLE_NAME },
      },
    );
  }
  return { engineSha, zhPackSha };
}

export async function fetchVerifiedGitCodeSums(
  tag: string,
  options: GitCodeFetchOptions,
): Promise<VerifiedGitCodeSums> {
  const source = options.source ?? "gitcode";
  const sumsUrl = assetUrl(tag, SUMS_NAME, {
    source,
    mirror: options.mirror,
    env: options.env,
    gitcodeDownloadBase: options.gitcodeDownloadBase,
  });
  const sigUrl = assetUrl(tag, SIG_NAME, {
    source,
    mirror: options.mirror,
    env: options.env,
    gitcodeDownloadBase: options.gitcodeDownloadBase,
  });
  const retryCommon = {
    fetcher: options.fetcher,
    rejectEmptyBody: true,
    maxAttempts: options.maxAttempts ?? METADATA_RETRY_ATTEMPTS,
    baseBackoffMs: options.baseBackoffMs ?? METADATA_BACKOFF_BASE_MS,
    maxRetryAfterMs: options.maxRetryAfterMs,
    sleep: options.sleep,
  };
  const [sumsResp, sigResp] = await runParallelAbortable(
    (signal) =>
      fetchWithRetry(
        sumsUrl,
        { timeoutMs: METADATA_FETCH_TIMEOUT_MS, signal },
        { ...retryCommon, label: `${tag}/${SUMS_NAME}`, signal },
      ),
    (signal) =>
      fetchWithRetry(
        sigUrl,
        { timeoutMs: METADATA_FETCH_TIMEOUT_MS, signal },
        { ...retryCommon, label: `${tag}/${SIG_NAME}`, signal },
      ),
  );
  const sigResult = verifyManifestSignature(sumsResp.body, decodeResponseText(sigResp), {
    publicKeys: options.publicKeys,
    label: `${tag}/${SUMS_NAME}`,
    requireSignature: true,
    source: "sidecar_sig",
  });
  return {
    sums: parseSha256Sums(decodeResponseText(sumsResp)),
    sumsSignatureVerified: sigResult.verified,
  };
}

export async function downloadAndVerifyGitCodeBundle(
  tag: string,
  bundleName: string,
  expectedSha256: string,
  signal: AbortSignal,
  options: GitCodeFetchOptions,
): Promise<VerifiedGitCodeBundle> {
  const source = options.source ?? "gitcode";
  const sourceLabel = source === "github" ? "GitHub" : "GitCode";
  const url = assetUrl(tag, bundleName, {
    source,
    mirror: options.mirror,
    env: options.env,
    gitcodeDownloadBase: options.gitcodeDownloadBase,
  });
  const idleTimeoutMs = options.idleTimeoutMs ?? LARGE_DOWNLOAD_IDLE_TIMEOUT_MS;
  const resp = await fetchWithRetry(
    url,
    { idleTimeoutMs, maxBytes: POB2_BUNDLE_MAX_BYTES, signal },
    {
      fetcher: options.fetcher,
      label: bundleName,
      rejectEmptyBody: true,
      signal,
      maxAttempts: options.maxAttempts,
      baseBackoffMs: options.baseBackoffMs,
      maxRetryAfterMs: options.maxRetryAfterMs,
      sleep: options.sleep,
    },
  );
  if (resp.body.byteLength > POB2_BUNDLE_MAX_BYTES) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `${sourceLabel} bundle '${bundleName}' exceeds maximum allowed size (${resp.body.byteLength} > ${POB2_BUNDLE_MAX_BYTES} bytes).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          source,
          tag,
          asset: bundleName,
          bytes: resp.body.byteLength,
          maxBytes: POB2_BUNDLE_MAX_BYTES,
          reason: "max_bytes_exceeded",
        },
      },
    );
  }
  const expected = expectedSha256.trim().toLowerCase();
  const actual = crypto.createHash("sha256").update(resp.body).digest("hex").toLowerCase();
  if (actual !== expected) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `SHA256 mismatch for '${bundleName}': expected ${expectedSha256}, got ${actual}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { source, tag, asset: bundleName } },
    );
  }
  return { bytes: resp.body, sha256: actual, sha256Verified: actual === expected };
}
