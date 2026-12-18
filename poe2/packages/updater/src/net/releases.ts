// SPDX-License-Identifier: GPL-3.0-only
import {
  compareSemver,
  isRecord,
  parseSemverTuple,
  RELEASES_URL,
  readOptionalString,
} from "@pob4agents/core";

import {
  METADATA_FETCH_TIMEOUT_MS,
  POB2_CHANNEL_JSON_URL,
  POB2_DOWNLOAD_BASE,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_DOWNLOAD_BASE,
  POB2_GITCODE_RELEASES_URL,
  resolveReleaseSource,
  rewriteGithubUrl,
  trimTrailingSlashes,
} from "../constants.js";
import { isProgrammingError } from "../errors.js";
import { fetchWithRetry, type SleepFn } from "./download_throttle.js";
import { resolveHttpFetcher } from "./http_fetch.js";
import type { HttpFetcher, HttpFetchInit, HttpFetchResponse } from "./http_types.js";
import {
  extractHeaderSignature,
  parseSha256Sums,
  SIG_NAME,
  type SignatureVerificationResult,
  SUMS_NAME,
  verifyManifestSignature,
  verifySums,
} from "./signature.js";

export type { HttpFetcher, HttpFetchInit, HttpFetchResponse } from "./http_types.js";

const METADATA_RETRY_ATTEMPTS = 3;
const METADATA_BACKOFF_BASE_MS = 200;

export interface ReleaseFetchOptions {
  readonly fetcher?: HttpFetcher | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | null | undefined;
  readonly timeoutMs?: number | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
}

export function decodeResponseText(resp: HttpFetchResponse): string {
  return Buffer.from(resp.body).toString("utf8");
}

export const RELEASE_PLATFORMS = [
  "windows-x64",
  "macos-arm64",
  "macos-x64",
  "linux-x64",
  "linux-arm64",
] as const;

export type ReleasePlatformTag = (typeof RELEASE_PLATFORMS)[number];

export function releasePlatformTag(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ReleasePlatformTag {
  if (platform === "win32") {
    return "windows-x64";
  }
  const osPart = platform === "darwin" ? "macos" : "linux";
  const normArch = arch === "arm64" ? "arm64" : "x64";
  if (osPart === "macos") {
    return normArch === "arm64" ? "macos-arm64" : "macos-x64";
  }
  return normArch === "arm64" ? "linux-arm64" : "linux-x64";
}

export function seaArchiveExtension(platformTag: string): "zip" | "tar.gz" {
  return platformTag === "windows-x64" ? "zip" : "tar.gz";
}

export function seaArchiveName(version: string, platformTag?: string | undefined): string {
  const cleanVer = version.trim().replace(/^(?:poe2-)?v/i, "");
  const tag = platformTag ?? releasePlatformTag();
  return `pob4agents2-${cleanVer}-${tag}.${seaArchiveExtension(tag)}`;
}

export function seaArchiveAliasName(platformTag?: string | undefined): string {
  const tag = platformTag ?? releasePlatformTag();
  return `pob4agents2-${tag}.${seaArchiveExtension(tag)}`;
}

export function isNewerReleaseVersion(candidate: string, current: string): boolean {
  if (parseSemverTuple(candidate) === null || parseSemverTuple(current) === null) {
    return false;
  }
  return compareSemver(candidate, current) > 0;
}

export function releasesPageUrl(
  options: {
    readonly source?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): string {
  return resolveReleaseSource(options.source, options.env) === "gitcode"
    ? POB2_GITCODE_RELEASES_URL
    : RELEASES_URL;
}

function appendCacheBustQuery(rawUrl: string, cacheBust: string): string {
  const hashIdx = rawUrl.indexOf("#");
  const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}t=${encodeURIComponent(cacheBust)}${hash}`;
}

export function channelJsonUrl(
  options: {
    readonly source?: string | null | undefined;
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly gitcodeChannelUrl?: string | undefined;
    readonly cacheBust?: string | number | undefined;
  } = {},
): string {
  const effSource = resolveReleaseSource(options.source, options.env);
  if (effSource === "gitcode") {
    const custom = options.gitcodeChannelUrl?.trim();
    const baseUrl = custom && custom.length > 0 ? custom : POB2_GITCODE_CHANNEL_JSON_URL;
    const stamp =
      options.cacheBust !== undefined
        ? String(options.cacheBust)
        : String(Math.floor(Date.now() / 1000));
    return appendCacheBustQuery(baseUrl, stamp);
  }
  return rewriteGithubUrl(POB2_CHANNEL_JSON_URL, options.mirror, options.env);
}

export function assetUrl(
  tag: string,
  name: string,
  options: {
    readonly source?: string | null | undefined;
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly gitcodeDownloadBase?: string | undefined;
  } = {},
): string {
  const effSource = resolveReleaseSource(options.source, options.env);
  if (effSource === "gitcode") {
    const custom =
      options.gitcodeDownloadBase !== undefined
        ? trimTrailingSlashes(options.gitcodeDownloadBase.trim())
        : "";
    const base = custom.length > 0 ? custom : POB2_GITCODE_DOWNLOAD_BASE;
    return `${base}/${tag}/${name}`;
  }
  return rewriteGithubUrl(`${POB2_DOWNLOAD_BASE}/${tag}/${name}`, options.mirror, options.env);
}

/**
 * Resolve latest stable `poe2-vX.Y.Z` tag via static `bucket/pob2.json`
 * (GitHub or GitCode channel discovery; does not rely on `/releases/latest` redirects).
 */
export async function latestReleaseTag(options: ReleaseFetchOptions = {}): Promise<string | null> {
  const fetcher = resolveHttpFetcher(options);
  const url = channelJsonUrl({
    source: options.source,
    mirror: options.mirror,
    env: options.env,
  });
  try {
    const resp = await fetchWithRetry(
      url,
      { timeoutMs: options.timeoutMs ?? METADATA_FETCH_TIMEOUT_MS, signal: options.signal },
      {
        fetcher,
        label: "bucket/pob2.json",
        rejectEmptyBody: true,
        retryOnTransportError: false,
        retryOnHttpStatus: false,
        signal: options.signal,
        maxAttempts: options.maxAttempts ?? METADATA_RETRY_ATTEMPTS,
        baseBackoffMs: options.baseBackoffMs ?? METADATA_BACKOFF_BASE_MS,
        sleep: options.sleep,
      },
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeResponseText(resp));
    } catch {
      return null;
    }
    if (!isRecord(parsed)) {
      return null;
    }
    const ver = (readOptionalString(parsed, "version") ?? "").trim();
    if (ver.length === 0 || parseSemverTuple(ver) === null) {
      return null;
    }
    return ver.startsWith("poe2-v") ? ver : `poe2-v${ver.replace(/^v/i, "")}`;
  } catch (err) {
    if (isProgrammingError(err)) {
      throw err;
    }
    return null;
  }
}

/**
 * Fetch and Ed25519-verify `SHA256SUMS.txt` + `SHA256SUMS.txt.sig` for `tag`.
 * Returns null if either download fails or Ed25519 verification fails.
 */
export async function fetchSignedSums(
  tag: string,
  options: ReleaseFetchOptions = {},
): Promise<Record<string, string> | null> {
  const fetcher = resolveHttpFetcher(options);
  const sumsUrl = assetUrl(tag, SUMS_NAME, options);
  const sigUrl = assetUrl(tag, SIG_NAME, options);
  const init: HttpFetchInit = {
    timeoutMs: options.timeoutMs ?? METADATA_FETCH_TIMEOUT_MS,
    signal: options.signal,
  };
  const retryCommon = {
    fetcher,
    rejectEmptyBody: true,
    retryOnTransportError: false,
    retryOnHttpStatus: false,
    signal: options.signal,
    maxAttempts: options.maxAttempts ?? METADATA_RETRY_ATTEMPTS,
    baseBackoffMs: options.baseBackoffMs ?? METADATA_BACKOFF_BASE_MS,
    sleep: options.sleep,
  };

  try {
    const [sumsResp, sigResp] = await Promise.all([
      fetchWithRetry(sumsUrl, init, { ...retryCommon, label: `${tag}/${SUMS_NAME}` }),
      fetchWithRetry(sigUrl, init, { ...retryCommon, label: `${tag}/${SIG_NAME}` }),
    ]);
    const sigText = decodeResponseText(sigResp);
    if (!verifySums(sumsResp.body, sigText, options.publicKeys)) {
      return null;
    }
    return parseSha256Sums(decodeResponseText(sumsResp));
  } catch (err) {
    if (isProgrammingError(err)) {
      throw err;
    }
    return null;
  }
}

/**
 * Verify Ed25519 signature metadata on a fetched manifest or archive response.
 * Checks the `X-Ed25519-Signature` header, else the `<url>.sig` sidecar.
 * Fail-closed (`SignatureVerificationError`) on invalid/tampered signature or missing required sig.
 */
export async function verifyFetchedPayloadSignature(
  url: string,
  resp: HttpFetchResponse,
  fetcher: HttpFetcher,
  options: {
    readonly label: string;
    readonly publicKeys?: readonly string[] | undefined;
    readonly requireSignature?: boolean | undefined;
    readonly timeoutMs?: number | undefined;
  },
): Promise<SignatureVerificationResult> {
  const headerSig = extractHeaderSignature(resp.headers);
  if (headerSig !== null) {
    return verifyManifestSignature(resp.body, headerSig, {
      label: options.label,
      publicKeys: options.publicKeys,
      requireSignature: options.requireSignature,
      source: "header",
    });
  }
  let sidecarSig: string | null = null;
  try {
    const sigResp = await fetcher(`${url}.sig`, { timeoutMs: options.timeoutMs ?? 5_000 });
    if (sigResp.status === 200) {
      sidecarSig = decodeResponseText(sigResp).trim();
    }
  } catch {
    // Missing or unreachable optional .sig sidecar handled below.
  }
  return verifyManifestSignature(resp.body, sidecarSig, {
    label: options.label,
    publicKeys: options.publicKeys,
    requireSignature: options.requireSignature,
    source: "sidecar_sig",
  });
}
