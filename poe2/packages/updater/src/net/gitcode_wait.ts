// SPDX-License-Identifier: GPL-3.0-only
import { AppError, isRecord } from "@pob4agents/core";
import { isProgrammingError } from "@pob4agents/platform";
import { gitCodeFileOf, isGitCodeUrl, METADATA_FETCH_TIMEOUT_MS } from "../constants.js";
import { defaultSleep, type SleepFn, sleepWithAbort } from "./download_throttle.js";
import { resolveHttpFetcher } from "./http_fetch.js";
import type { HttpFetcher } from "./http_types.js";
import { isHeadForbiddenUrl, probeHeadOrRangeGet } from "./raw_direct.js";

// GitCode answers HTTP 403 for a file it has not served since the file changed and serves it
// minutes later (66 s to 7.5 min seen after releases), so an explicit command asks again this
// often, for up to this much waiting per file.
export const GITCODE_WAIT_POLL_MS = 20_000;
export const GITCODE_WAIT_BUDGET_MS = 8 * 60_000;

/** One wait for a GitCode file, reported before it starts; `waitedMs` is the time waited so far. */
export interface GitCodeWaitEvent {
  readonly file: string;
  readonly retryInMs: number;
  readonly waitedMs: number;
  readonly budgetMs: number;
}

export interface GitCodeWaitOptions {
  readonly onWait: (event: GitCodeWaitEvent) => void;
  /** Once per file, when its budget is spent and the 403 goes on to the caller. */
  readonly onGiveUp?: ((event: GitCodeWaitEvent) => void) | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly pollMs?: number | undefined;
  readonly budgetMs?: number | undefined;
}

/**
 * Patience with GitCode's HTTP 403 for a changed file, shared by the fetches of one command so
 * that each file has its own budget. Only explicit, interactive commands create one: a fetch
 * without it (an automatic check, the daemon) takes a GitCode 403 as the answer at once.
 */
export interface GitCodeWaiter {
  /** Wait before `file` is asked for again; false, without waiting, once its budget is spent. */
  wait(file: string, signal?: AbortSignal): Promise<boolean>;
}

export function createGitCodeWaiter(options: GitCodeWaitOptions): GitCodeWaiter {
  const pollMs = options.pollMs ?? GITCODE_WAIT_POLL_MS;
  const budgetMs = options.budgetMs ?? GITCODE_WAIT_BUDGET_MS;
  const sleep = options.sleep ?? defaultSleep;
  const waitedByFile = new Map<string, number>();
  const givenUp = new Set<string>();
  return {
    async wait(file, signal) {
      const waitedMs = waitedByFile.get(file) ?? 0;
      const retryInMs = Math.min(pollMs, budgetMs - waitedMs);
      if (retryInMs <= 0) {
        if (!givenUp.has(file)) {
          givenUp.add(file);
          options.onGiveUp?.({ file, retryInMs: 0, waitedMs, budgetMs });
        }
        return false;
      }
      options.onWait({ file, retryInMs, waitedMs, budgetMs });
      waitedByFile.set(file, waitedMs + retryInMs);
      await sleepWithAbort(sleep, retryInMs, signal);
      return true;
    },
  };
}

/**
 * `fetcher`, except that a GitCode 403 is asked for again after each wait `waiter` grants. The
 * requested URL's host decides, as in the installers, so a GitCode download that a redirect
 * took to another host waits as well.
 */
export function withGitCodeWait(
  fetcher: HttpFetcher,
  waiter: GitCodeWaiter | undefined,
): HttpFetcher {
  if (waiter === undefined) {
    return fetcher;
  }
  return async (url, init) => {
    while (true) {
      const resp = await fetcher(url, init);
      if (
        resp.status !== 403 ||
        !isGitCodeUrl(url) ||
        !(await waiter.wait(gitCodeFileOf(url), init?.signal))
      ) {
        return resp;
      }
    }
  };
}

/**
 * The GitCode URL a failed fetch (`details.gitcodeNotReady`, set by `fetchWithRetry`) or an
 * update snapshot reports as answering HTTP 403, else null.
 */
export function gitCodeNotReadyUrl(value: unknown): string | null {
  const record = value instanceof AppError ? value.details : value;
  if (!isRecord(record)) {
    return null;
  }
  const url = record.gitcodeNotReady;
  return typeof url === "string" && isGitCodeUrl(url) ? url : null;
}

/** Whether `value` (an error or snapshot) reports the GitCode file at `url` as answering 403. */
export function isGitCodeNotReadyFor(value: unknown, url: string): boolean {
  const refused = gitCodeNotReadyUrl(value);
  return refused !== null && gitCodeFileOf(refused) === gitCodeFileOf(url);
}

// A cache-bust `t` as old as the refused fetch must not keep a cached answer alive.
function withFreshCacheBust(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("t")) {
      return url;
    }
    parsed.searchParams.set("t", String(Math.floor(Date.now() / 1000)));
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Wait until GitCode serves `url`, which answered HTTP 403 to a fetch that did not wait (the
 * daemon's `update` action): each wait `waiter` grants comes first, then one GET. True once
 * that answers anything but 403, or fails (the caller's next try tells then); false once the
 * file's budget is spent. Every true costs a wait, so retrying after it stays bounded.
 */
export async function waitUntilGitCodeServes(
  url: string,
  waiter: GitCodeWaiter,
  options: {
    readonly fetcher?: HttpFetcher | undefined;
    readonly proxy?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): Promise<boolean> {
  const fetcher = resolveHttpFetcher(options);
  while (await waiter.wait(gitCodeFileOf(url))) {
    try {
      const resp = await probeHeadOrRangeGet(
        fetcher,
        withFreshCacheBust(url),
        METADATA_FETCH_TIMEOUT_MS,
        // A plain GET on raw.gitcode.com, as the bootstrap precheck sends (its CDN caches a bad
        // body for other requests to a cold file); 1 byte of a release download (100+ MB).
        { avoidHead: true, useRangeFallback: !isHeadForbiddenUrl(url) },
      );
      if (resp.status !== 403) {
        return true;
      }
    } catch (err) {
      if (isProgrammingError(err)) {
        throw err;
      }
      return true;
    }
  }
  return false;
}
