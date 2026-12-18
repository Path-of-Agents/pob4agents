// SPDX-License-Identifier: GPL-3.0-only
import http from "node:http";
import https from "node:https";
import { EXIT_CODES, echoUrl, redactUrlCredentials } from "@pob4agents/core";
import {
  METADATA_FETCH_TIMEOUT_MS,
  resolveProxy,
  USER_AGENT,
  validateProxyUrl,
} from "../constants.js";
import { isProgrammingError, toNetworkUpdateError, UpdateAppError } from "../errors.js";
import type { HttpFetcher, HttpFetchInit, HttpFetchResponse } from "./http_types.js";
import { createProxyAgents, PROXY_TUNNEL_SIGNAL, type ProxyAgents } from "./proxy_agents.js";
import { shouldBypassProxy } from "./proxy_bypass.js";

export { isLoopbackUrl, shouldBypassProxy } from "./proxy_bypass.js";

const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function headersOf(raw: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      out[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      out[key.toLowerCase()] = value.join(", ");
    }
  }
  return out;
}

function safeDisplayUrl(rawUrl: string): string {
  return echoUrl(redactUrlCredentials(rawUrl));
}

function makeTimeoutUpdateError(
  kind: "timeout" | "idle_timeout",
  ms: number,
  rawUrl: string,
  cause?: unknown,
): UpdateAppError {
  const safeUrl = safeDisplayUrl(rawUrl);
  const message =
    kind === "idle_timeout"
      ? `Idle read timed out after ${ms} ms fetching ${safeUrl}.`
      : `Timed out after ${ms} ms fetching ${safeUrl}.`;
  return new UpdateAppError("POE2-UPDATE-ERROR", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    cause,
    hint: "Slow or stalled network connection. Retry to resume from .staging, or configure POB2_PROXY / POB2_GITHUB_MIRROR.",
    details: {
      networkError: true,
      timeout: true,
      aborted: false,
      reason: kind,
      url: safeUrl,
      ...(kind === "idle_timeout" ? { idleTimeoutMs: ms } : { timeoutMs: ms }),
    },
  });
}

function makeMaxBytesUpdateError(bytes: number, maxBytes: number, rawUrl: string): UpdateAppError {
  const safeUrl = safeDisplayUrl(rawUrl);
  return new UpdateAppError(
    "POE2-UPDATE-ERROR",
    `Response from ${safeUrl} exceeded maximum allowed size (${bytes} > ${maxBytes} bytes).`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: {
        networkError: false,
        timeout: false,
        aborted: false,
        reason: "max_bytes_exceeded",
        url: safeUrl,
        bytes,
        maxBytes,
      },
    },
  );
}

function parseContentLength(header: string | string[] | undefined): number | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function composeSignals(
  signals: readonly (AbortSignal | null | undefined)[],
): AbortSignal | undefined {
  const active: AbortSignal[] = [];
  for (const s of signals) {
    if (s !== null && s !== undefined) {
      active.push(s);
    }
  }
  if (active.length === 0) {
    return undefined;
  }
  if (active.length === 1) {
    return active[0];
  }
  return AbortSignal.any(active);
}

interface RequestOnceTimeouts {
  readonly externalSignal: AbortSignal | null;
  readonly totalSignal: AbortSignal | null;
  readonly idleTimeoutMs: number | null;
  readonly maxBytes: number | null;
}

function requestOnce(
  url: URL,
  init: HttpFetchInit,
  agents: ProxyAgents,
  timeouts: RequestOnceTimeouts,
): Promise<HttpFetchResponse> {
  const isHttps = url.protocol === "https:";
  if (!isHttps && url.protocol !== "http:") {
    return Promise.reject(
      new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Unsupported URL scheme '${url.protocol}' for ${safeDisplayUrl(url.href)}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, details: { networkError: true } },
      ),
    );
  }
  const mod = isHttps ? https : http;
  const method = init.method ?? "GET";
  const idleMs = timeouts.idleTimeoutMs;
  const idleController = idleMs !== null ? new AbortController() : null;
  const signal = composeSignals([
    timeouts.externalSignal,
    timeouts.totalSignal,
    idleController?.signal,
  ]);

  return new Promise((resolve, reject) => {
    let idleTimer: NodeJS.Timeout | null = null;
    let idleTimedOut = false;
    let activeRes: http.IncomingMessage | null = null;
    let settled = false;

    const clearIdleTimer = (): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const cleanup = (): void => {
      clearIdleTimer();
      signal?.removeEventListener("abort", onAbort);
    };

    const finishResolve = (resp: HttpFetchResponse): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(resp);
    };

    const finishReject = (err: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    const armIdleTimer = (): void => {
      if (settled || idleMs === null || idleController === null) {
        return;
      }
      clearIdleTimer();
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        idleController.abort(makeTimeoutUpdateError("idle_timeout", idleMs, url.href));
      }, idleMs);
    };

    // Rejects on abort in any socket state: a proxy can accept CONNECT and then stall the TLS
    // handshake, which neither the tunnel timeout nor the request's signal handling ends.
    const onAbort = (): void => {
      req.destroy();
      activeRes?.destroy();
      if (idleTimedOut && idleMs !== null) {
        finishReject(makeTimeoutUpdateError("idle_timeout", idleMs, url.href));
        return;
      }
      if (timeouts.externalSignal?.aborted) {
        finishReject(
          timeouts.externalSignal.reason ?? new DOMException("Request aborted", "AbortError"),
        );
        return;
      }
      finishReject(signal?.reason);
    };

    const options = {
      method,
      agent: isHttps ? agents.https : agents.http,
      // Hashes and signatures cover the stored bytes, so never accept a
      // content coding a mirror might apply on the fly.
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Encoding": "identity",
        ...(init.headers ?? {}),
      },
      ...(signal !== undefined ? { signal, [PROXY_TUNNEL_SIGNAL]: signal } : {}),
    };
    const req = mod.request(url, options, (res) => {
      activeRes = res;
      // Response headers arrived: reset the idle-read window for body streaming.
      armIdleTimer();
      const maxBytes = timeouts.maxBytes;
      if (maxBytes !== null) {
        const declaredLength = parseContentLength(res.headers["content-length"]);
        if (declaredLength !== null && declaredLength > maxBytes) {
          req.destroy();
          res.destroy();
          finishReject(makeMaxBytesUpdateError(declaredLength, maxBytes, url.href));
          return;
        }
      }
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      res.on("data", (chunk: Buffer) => {
        if (settled) {
          return;
        }
        if (chunk.length > 0) {
          armIdleTimer();
          totalBytes += chunk.length;
          if (maxBytes !== null && totalBytes > maxBytes) {
            chunks.length = 0;
            req.destroy();
            res.destroy();
            finishReject(makeMaxBytesUpdateError(totalBytes, maxBytes, url.href));
            return;
          }
          chunks.push(chunk);
        }
      });
      res.on("error", finishReject);
      res.on("end", () => {
        finishResolve({
          status: res.statusCode ?? 0,
          url: url.href,
          headers: headersOf(res.headers),
          body: new Uint8Array(Buffer.concat(chunks)),
        });
      });
      res.on("close", () => {
        if (!settled && !res.complete) {
          finishReject(
            new Error(
              `Response stream closed prematurely while fetching ${safeDisplayUrl(url.href)}.`,
            ),
          );
        }
      });
    });
    req.on("error", finishReject);
    req.on("close", cleanup);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    // Arm the connect/headers idle timer only after `mod.request(...)` has returned `req`.
    armIdleTimer();
    req.end();
  });
}

/**
 * The updater's HTTP client: node:http(s) through Node's own agent proxy, so a
 * `--proxy` / `POB2_PROXY` (http:// or https://, already validated by the
 * caller) carries every release, manifest and zip download. Redirects are
 * followed unless `redirect: "manual"`; `timeoutMs` bounds the whole chain,
 * while `idleTimeoutMs` resets on every received chunk for slow large downloads.
 */
export function createHttpFetcher(
  options: {
    readonly proxy?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): HttpFetcher {
  const env = options.env ?? process.env;
  const proxy = options.proxy ?? null;
  const direct: ProxyAgents = { http: http.globalAgent, https: https.globalAgent };
  const proxied: ProxyAgents | null = proxy === null ? null : createProxyAgents(proxy);

  return async (rawUrl: string, init: HttpFetchInit = {}): Promise<HttpFetchResponse> => {
    const externalSignal = init.signal ?? null;
    if (externalSignal?.aborted) {
      throw toNetworkUpdateError(
        externalSignal.reason ?? new DOMException("Request aborted", "AbortError"),
        { url: rawUrl, reason: "aborted" },
      );
    }
    const maxBytes =
      init.maxBytes !== undefined && Number.isFinite(init.maxBytes)
        ? Math.max(0, Math.floor(init.maxBytes))
        : null;
    const idleTimeoutMs =
      init.idleTimeoutMs !== undefined ? Math.max(1, Math.floor(init.idleTimeoutMs)) : null;
    const totalTimeoutMs =
      init.timeoutMs !== undefined
        ? Math.max(1, Math.floor(init.timeoutMs))
        : idleTimeoutMs === null
          ? METADATA_FETCH_TIMEOUT_MS
          : null;

    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch (err) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Invalid request URL '${safeDisplayUrl(rawUrl)}'.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          cause: err,
          details: { networkError: true, reason: "invalid_url" },
        },
      );
    }

    const totalController = totalTimeoutMs !== null ? new AbortController() : null;
    let totalTimedOut = false;
    const totalTimer =
      totalController !== null && totalTimeoutMs !== null
        ? setTimeout(() => {
            totalTimedOut = true;
            totalController.abort(new Error(`Timed out after ${totalTimeoutMs} ms`));
          }, totalTimeoutMs)
        : null;

    try {
      for (let hop = 0; ; hop += 1) {
        if (externalSignal?.aborted) {
          throw toNetworkUpdateError(
            externalSignal.reason ?? new DOMException("Request aborted", "AbortError"),
            { url: url.href, reason: "aborted" },
          );
        }
        const agents = proxied !== null && !shouldBypassProxy(url.href, env) ? proxied : direct;
        let resp: HttpFetchResponse;
        try {
          resp = await requestOnce(url, init, agents, {
            externalSignal,
            totalSignal: totalController?.signal ?? null,
            idleTimeoutMs,
            maxBytes,
          });
        } catch (err) {
          if (isProgrammingError(err)) {
            throw err;
          }
          if (err instanceof UpdateAppError) {
            throw err;
          }
          if (totalTimedOut && totalTimeoutMs !== null) {
            throw makeTimeoutUpdateError("timeout", totalTimeoutMs, url.href, err);
          }
          if (externalSignal?.aborted) {
            const abortReason =
              externalSignal.reason ??
              (err instanceof Error ? err : new DOMException("Request aborted", "AbortError"));
            throw toNetworkUpdateError(abortReason, {
              url: url.href,
              reason: "aborted",
            });
          }
          throw toNetworkUpdateError(err, {
            url: url.href,
            ...(totalTimeoutMs !== null ? { timeoutMs: totalTimeoutMs } : {}),
            ...(idleTimeoutMs !== null ? { idleTimeoutMs } : {}),
          });
        }
        const location = resp.headers.location;
        if (
          init.redirect === "manual" ||
          !REDIRECT_STATUSES.has(resp.status) ||
          location === undefined
        ) {
          return resp;
        }
        if (hop >= MAX_REDIRECTS) {
          throw new UpdateAppError(
            "POE2-UPDATE-ERROR",
            `Too many redirects (>${MAX_REDIRECTS}) fetching ${safeDisplayUrl(rawUrl)}.`,
            { exitCode: EXIT_CODES.INVALID_ARGS, details: { networkError: true } },
          );
        }
        try {
          url = new URL(location, url);
        } catch (err) {
          throw new UpdateAppError(
            "POE2-UPDATE-ERROR",
            `Invalid redirect Location '${safeDisplayUrl(location)}' while fetching ${safeDisplayUrl(url.href)}.`,
            {
              exitCode: EXIT_CODES.INVALID_ARGS,
              cause: err,
              details: { networkError: true, reason: "invalid_redirect" },
            },
          );
        }
      }
    } finally {
      if (totalTimer !== null) {
        clearTimeout(totalTimer);
      }
    }
  };
}

/**
 * The caller's fetcher, or the updater's own one through the effective proxy
 * (`proxy`, then `POB2_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`).
 * An invalid or unsupported proxy URL throws `POE2-INVALID-ARGS`.
 */
export function resolveHttpFetcher(options: {
  readonly fetcher?: HttpFetcher | undefined;
  readonly proxy?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}): HttpFetcher {
  if (options.fetcher !== undefined) {
    return options.fetcher;
  }
  const env = options.env ?? process.env;
  const raw = resolveProxy(options.proxy, env);
  return createHttpFetcher({ proxy: raw === null ? null : validateProxyUrl(raw), env });
}
