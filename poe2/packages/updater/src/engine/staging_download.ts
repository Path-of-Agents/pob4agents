// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ENGINE_SUBDIR, EXIT_CODES } from "@pob4agents/core";
import { atomicWriteFile, UpdateAppError } from "@pob4agents/platform";
import {
  LARGE_DOWNLOAD_IDLE_TIMEOUT_MS,
  METADATA_FETCH_TIMEOUT_MS,
  POB2_BUNDLE_MAX_BYTES,
  resolveDownloadConcurrency,
} from "../constants.js";
import {
  AdaptiveConcurrencyLimiter,
  fetchWithRetry,
  type SleepFn,
} from "../net/download_throttle.js";
import type { HttpFetcher } from "../net/http_types.js";
import { decodeResponseText, verifyFetchedPayloadSignature } from "../net/releases.js";
import {
  buildManifestFileUrl,
  type ManifestFileEntry,
  type PobManifest,
  parsePobManifest,
  verifyPobSha1,
} from "./manifest.js";

export interface DownloadStagingOptions {
  readonly fetcher: HttpFetcher;
  readonly mirror?: string | null | undefined;
  readonly skipRawMirror?: boolean | undefined;
  readonly branchOverride?: string | undefined;
  readonly gameSubdir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  /** Runs right before each verified file is written; a throw stops the batch. */
  readonly beforeWrite?: (() => void) | undefined;
  readonly concurrency?: number | undefined;
  readonly limiter?: AdaptiveConcurrencyLimiter | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly maxFileBytes?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly random?: (() => number) | undefined;
  readonly now?: (() => number) | undefined;
}

function normalizePathKey(absPath: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? absPath.toLowerCase() : absPath;
}

function removeIfNonDirectory(targetPath: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function resolveSafeStagingPath(rootDir: string, localRel: string): string {
  const norm = localRel.replaceAll("\\", "/");
  if (norm.length === 0 || norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", `Unsafe staging path: '${localRel}'.`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  const parts = norm.split("/").filter((seg) => seg.length > 0);
  if (parts.length === 0 || parts.some((seg) => seg === ".." || seg === ".")) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", `Unsafe staging path: '${localRel}'.`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...parts);
  const relFromRoot = path.relative(resolvedRoot, resolvedTarget);
  if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", `Unsafe staging path: '${localRel}'.`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  return resolvedTarget;
}

/**
 * Prepare `.staging` for resumable download: preserve the active game subtree
 * (`PoE2/` or flat root when `gameSubdir === ""`) so SHA-1-valid engine files
 * are reused across retries, while removing symlinks, stale `_extract/`, and
 * stray top-level orphans left by interrupted runs.
 */
export function prepareResumableStagingDir(
  stagingDir: string,
  gameSubdir: string = ENGINE_SUBDIR,
): void {
  const resolved = path.resolve(stagingDir);
  removeIfNonDirectory(resolved);
  fs.mkdirSync(resolved, { recursive: true });
  for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
    if (gameSubdir.length > 0) {
      if (entry.name === gameSubdir && entry.isDirectory() && !entry.isSymbolicLink()) {
        continue;
      }
      fs.rmSync(path.join(resolved, entry.name), { recursive: true, force: true });
      continue;
    }
    if (entry.isSymbolicLink() || entry.name === "_extract" || entry.name.startsWith("_gitcode_")) {
      fs.rmSync(path.join(resolved, entry.name), { recursive: true, force: true });
    }
  }
}

/**
 * Delete files, symlinks, and empty directories under `poe2StagingDir` that are
 * not part of the current manifest target set.
 */
function pruneStagingOrphans(
  poe2StagingDir: string,
  expectedPathKeys: ReadonlySet<string>,
  platform: NodeJS.Platform,
): void {
  if (!fs.existsSync(poe2StagingDir)) {
    return;
  }
  const walk = (dir: string, isRoot: boolean): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        fs.rmSync(full, { force: true });
        continue;
      }
      if (entry.isDirectory()) {
        walk(full, false);
        continue;
      }
      const key = normalizePathKey(path.resolve(full), platform);
      if (!expectedPathKeys.has(key)) {
        fs.rmSync(full, { force: true });
      }
    }
    if (!isRoot) {
      const remaining = fs.readdirSync(dir);
      if (remaining.length === 0) {
        fs.rmdirSync(dir);
      }
    }
  };
  walk(poe2StagingDir, true);
}

function tryReuseStagedFile(outPath: string, expectedSha1: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(outPath);
  } catch {
    return false;
  }
  if (!stat.isFile()) {
    fs.rmSync(outPath, { recursive: true, force: true });
    return false;
  }
  try {
    const existing = fs.readFileSync(outPath);
    if (verifyPobSha1(existing, expectedSha1)) {
      return true;
    }
  } catch {
    // Fall through to remove corrupt/unreadable file and re-download.
  }
  fs.rmSync(outPath, { force: true });
  return false;
}

const MANIFEST_CHECK_ACCEPT_STATUSES: ReadonlySet<number> = new Set([200, 304]);

export async function fetchRemoteManifestForCheck(params: {
  readonly fetcher: HttpFetcher;
  readonly manifestUrl: string;
  readonly prevEtag: string | null;
  readonly plat: NodeJS.Platform;
  readonly options: {
    readonly force?: boolean | undefined;
    readonly maxAttempts?: number | undefined;
    readonly baseBackoffMs?: number | undefined;
    readonly maxRetryAfterMs?: number | undefined;
    readonly sleep?: SleepFn | undefined;
    readonly publicKeys?: readonly string[] | undefined;
    readonly requireSignature?: boolean | undefined;
  };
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

export async function downloadManifestEntriesToStaging(
  manifest: PobManifest,
  entries: readonly ManifestFileEntry[],
  stagingDir: string,
  options: DownloadStagingOptions,
): Promise<Map<string, string>> {
  const staged = new Map<string, string>();
  const platform = options.platform ?? process.platform;
  const resolvedStaging = path.resolve(stagingDir);
  removeIfNonDirectory(resolvedStaging);
  const gameSubdir = options.gameSubdir ?? ENGINE_SUBDIR;
  const targetStagingDir =
    gameSubdir.length > 0 ? path.join(resolvedStaging, gameSubdir) : resolvedStaging;
  if (gameSubdir.length > 0) {
    removeIfNonDirectory(targetStagingDir);
  }
  fs.mkdirSync(targetStagingDir, { recursive: true });

  const resolvedTargets: Array<{
    readonly entry: ManifestFileEntry;
    readonly rel: string;
    readonly outPath: string;
  }> = [];
  const expectedPathKeys = new Set<string>();
  for (const entry of entries) {
    const outPath = resolveSafeStagingPath(targetStagingDir, entry.localRel);
    const normRel = entry.localRel.replaceAll("\\", "/");
    const rel = gameSubdir.length > 0 ? path.posix.join(gameSubdir, normRel) : normRel;
    expectedPathKeys.add(normalizePathKey(outPath, platform));
    resolvedTargets.push({ entry, rel, outPath });
  }

  pruneStagingOrphans(targetStagingDir, expectedPathKeys, platform);

  const pending: typeof resolvedTargets = [];
  for (const item of resolvedTargets) {
    if (tryReuseStagedFile(item.outPath, item.entry.sha1)) {
      staged.set(item.rel, item.outPath);
    } else {
      pending.push(item);
    }
  }

  if (pending.length === 0) {
    return staged;
  }

  const batchController = new AbortController();
  const parentSignal = options.signal;
  const onParentAbort = (): void => {
    batchController.abort(parentSignal?.reason);
  };
  if (parentSignal !== undefined) {
    if (parentSignal.aborted) {
      throw parentSignal.reason ?? new DOMException("Download aborted", "AbortError");
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  const initialConcurrency = resolveDownloadConcurrency(options.concurrency, options.env);
  const limiter =
    options.limiter ??
    new AdaptiveConcurrencyLimiter(initialConcurrency, {
      sleep: options.sleep,
      now: options.now,
    });
  const idleTimeoutMs = options.idleTimeoutMs ?? LARGE_DOWNLOAD_IDLE_TIMEOUT_MS;
  const maxFileBytes =
    options.maxFileBytes !== undefined && Number.isFinite(options.maxFileBytes)
      ? Math.max(0, Math.floor(options.maxFileBytes))
      : POB2_BUNDLE_MAX_BYTES;
  const maxWorkers = Math.max(1, Math.min(initialConcurrency, pending.length));
  let nextIdx = 0;
  let hasError = false;
  let firstError: unknown = null;

  const failBatch = (err: unknown): void => {
    if (!hasError) {
      hasError = true;
      firstError = err;
    }
    if (!batchController.signal.aborted) {
      batchController.abort(err);
    }
  };

  const downloadOne = async (
    item: (typeof pending)[number],
  ): Promise<readonly [string, string] | null> => {
    if (batchController.signal.aborted) {
      return null;
    }
    const url = buildManifestFileUrl(manifest, item.entry, {
      mirror: options.mirror,
      skipRawMirror: options.skipRawMirror,
      branchOverride: options.branchOverride,
      env: options.env,
    });
    const resp = await fetchWithRetry(
      url,
      { idleTimeoutMs, maxBytes: maxFileBytes, signal: batchController.signal },
      {
        fetcher: options.fetcher,
        label: item.entry.localRel,
        limiter,
        signal: batchController.signal,
        maxAttempts: options.maxAttempts,
        baseBackoffMs: options.baseBackoffMs,
        maxBackoffMs: options.maxBackoffMs,
        maxRetryAfterMs: options.maxRetryAfterMs,
        sleep: options.sleep,
        random: options.random,
        now: options.now,
      },
    );
    if (batchController.signal.aborted) {
      return null;
    }
    if (resp.body.byteLength > maxFileBytes) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Downloaded file '${item.entry.localRel}' exceeds maximum allowed size (${resp.body.byteLength} > ${maxFileBytes} bytes).`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          details: {
            file: item.entry.localRel,
            bytes: resp.body.byteLength,
            maxBytes: maxFileBytes,
            reason: "max_bytes_exceeded",
          },
        },
      );
    }
    if (!verifyPobSha1(resp.body, item.entry.sha1)) {
      const got = crypto.createHash("sha1").update(resp.body).digest("hex");
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `SHA1 mismatch for '${item.entry.localRel}': expected ${item.entry.sha1}, got ${got}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (batchController.signal.aborted) {
      return null;
    }
    options.beforeWrite?.();
    atomicWriteFile(item.outPath, resp.body);
    return [item.rel, item.outPath];
  };

  try {
    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < maxWorkers; w += 1) {
      workers.push(
        (async () => {
          while (!batchController.signal.aborted) {
            const idx = nextIdx;
            nextIdx += 1;
            const item = pending[idx];
            if (item === undefined) {
              return;
            }
            try {
              const done = await downloadOne(item);
              if (done !== null) {
                staged.set(done[0], done[1]);
              }
            } catch (err) {
              failBatch(err);
              return;
            }
          }
        })(),
      );
    }
    await Promise.allSettled(workers);
    if (hasError) {
      throw firstError;
    }
    if (parentSignal?.aborted) {
      throw parentSignal.reason ?? new DOMException("Download aborted", "AbortError");
    }
    return staged;
  } finally {
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}
