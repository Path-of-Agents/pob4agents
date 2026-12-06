// SPDX-License-Identifier: GPL-3.0-only
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { type NodeIncomingMessageLike, toNodeHandler } from "@modelcontextprotocol/node";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { type AuthMiddleware, authContextToSdkAuthInfo, DEV_LOCAL_AUTH_CONTEXT } from "../auth.js";
import {
  isLoopbackHost,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  type McpServerConfig,
} from "../config.js";
import { BuildCacheStore } from "../runtime/build_cache.js";
import { McpEnginePool, type McpEngineWorkerFactory } from "../runtime/engine_pool.js";
import type { McpRuntimeServices } from "../tools/types.js";
import { createDualEraMcpHandler } from "./mcp_handler.js";
import { resolveClientIp, SlidingWindowRateLimiter } from "./rate_limit.js";

export interface ExtraHttpRouteContext {
  readonly pathname: string;
  readonly method: string;
  readonly clientIp: string;
}

export type ExtraHttpRouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  context: ExtraHttpRouteContext,
) => Promise<boolean> | boolean;

export interface McpHttpServerOptions {
  readonly config: McpServerConfig;
  readonly authenticateRequest?: AuthMiddleware | undefined;
  readonly extraRoutes?: ExtraHttpRouteHandler | undefined;
  readonly workerFactory?: McpEngineWorkerFactory | undefined;
  readonly cache?: BuildCacheStore | undefined;
  readonly enginePool?: McpEnginePool | undefined;
  readonly onError?: ((err: Error) => void) | undefined;
}

export interface RunningMcpHttpServer {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly services: McpRuntimeServices;
  readonly httpServer: http.Server;
  close(): Promise<void>;
}

const CORS_ALLOW_METHODS = "POST, OPTIONS" as const;
const CORS_ALLOW_HEADERS =
  "Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id" as const;
const CORS_EXPOSE_HEADERS = "WWW-Authenticate, Mcp-Session-Id, Retry-After" as const;
const MCP_BODY_MAX_BYTES = 2 * 1024 * 1024;
const ONE_MINUTE_MS = 60 * 1_000;

export const HTTP_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

function buildMcpCorsHeaders(config: McpServerConfig): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": config.corsOrigin,
    "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
    ...(config.corsOrigin !== "*" ? { Vary: "Origin" } : {}),
  };
}

function applySecurityHeaders(res: ServerResponse): void {
  for (const [key, val] of Object.entries(HTTP_SECURITY_HEADERS)) {
    res.setHeader(key, val);
  }
}

function buildAuthProbeRequest(req: IncomingMessage, config: McpServerConfig): Request {
  const headers = new Headers();
  for (const [key, val] of Object.entries(req.headers)) {
    if (val === undefined || key.startsWith(":")) {
      continue;
    }
    if (Array.isArray(val)) {
      for (const item of val) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, val);
    }
  }
  const base = config.publicUrl ?? `http://${config.host}:${config.port}`;
  const url = new URL(req.url ?? "/", base).toString();
  return new Request(url, { method: "GET", headers });
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  res.writeHead(status, {
    ...HTTP_SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function parsePathname(rawUrl: string | undefined): string {
  if (rawUrl === undefined || rawUrl.length === 0) {
    return "/";
  }
  const qIdx = rawUrl.indexOf("?");
  return qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
}

function hasOversizedContentLength(req: IncomingMessage, maxBytes: number): boolean {
  const raw = req.headers["content-length"];
  if (typeof raw !== "string") {
    return false;
  }
  const trimmed = raw.trim();
  return /^\d+$/.test(trimmed) && Number.parseInt(trimmed, 10) > maxBytes;
}

/**
 * Iterate `req` chunks without triggering Node's default `IncomingMessage` `.return() -> destroy()`
 * behavior when `toWebRequest` aborts early on `> maxRequestBodySize`. Calling `req.resume()` on
 * early exit drains kernel recv buffers so the `413` + `Connection: close` response flushes cleanly
 * instead of racing a TCP RST (`ECONNRESET`) on loopback/Windows sockets.
 */
async function* iterateRequestBodyGracefully(req: IncomingMessage): AsyncGenerator<Buffer> {
  const queue: Buffer[] = [];
  let done = false;
  let streamError: Error | null = null;
  let notify: (() => void) | null = null;
  const wake = (): void => {
    const fn = notify;
    notify = null;
    fn?.();
  };
  const onData = (chunk: Buffer | string): void => {
    queue.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    wake();
  };
  const onEnd = (): void => {
    done = true;
    wake();
  };
  const onError = (err: Error): void => {
    streamError = err;
    done = true;
    wake();
  };
  req.on("data", onData);
  req.once("end", onEnd);
  req.once("error", onError);
  try {
    while (true) {
      while (queue.length > 0) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next;
        }
      }
      if (streamError !== null) {
        throw streamError;
      }
      if (done) {
        return;
      }
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
    }
  } finally {
    req.off("data", onData);
    req.off("end", onEnd);
    req.off("error", onError);
    if (!done && !req.destroyed) {
      req.resume();
    }
  }
}

interface HttpDispatchDeps {
  readonly config: McpServerConfig;
  readonly cache: BuildCacheStore;
  readonly enginePool: McpEnginePool;
  readonly authenticator: AuthMiddleware;
  readonly extraRoutes: ExtraHttpRouteHandler | undefined;
  readonly ipLimiter: SlidingWindowRateLimiter;
  readonly userLimiter: SlidingWindowRateLimiter;
  readonly nodeMcpHandler: (req: NodeIncomingMessageLike, res: ServerResponse) => Promise<void>;
}

async function dispatchHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpDispatchDeps,
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const pathname = parsePathname(req.url);
  const clientIp = resolveClientIp(req, deps.config.trustProxy);
  applySecurityHeaders(res);

  if (deps.extraRoutes !== undefined) {
    const handled = await deps.extraRoutes(req, res, { pathname, method, clientIp });
    if (handled) {
      return;
    }
  }

  if (pathname === "/health") {
    if (method !== "GET" && method !== "HEAD") {
      writeJson(res, 405, { ok: false, error: "method_not_allowed" }, { Allow: "GET, HEAD" });
      return;
    }
    if (method === "HEAD") {
      res.writeHead(200, {
        ...HTTP_SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end();
      return;
    }
    writeJson(res, 200, {
      ok: true,
      service: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      pool: deps.enginePool.stats(),
      cache: deps.cache.stats(),
    });
    return;
  }

  if (pathname !== "/mcp") {
    writeJson(res, 404, { ok: false, error: "not_found" });
    return;
  }

  const mcpCorsHeaders = buildMcpCorsHeaders(deps.config);

  if (method === "OPTIONS") {
    res.writeHead(204, {
      ...HTTP_SECURITY_HEADERS,
      ...mcpCorsHeaders,
      "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
      "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
      "Access-Control-Max-Age": "600",
    });
    res.end();
    return;
  }

  const ipDecision = deps.ipLimiter.consume(clientIp);
  if (!ipDecision.allowed) {
    writeJson(
      res,
      429,
      { ok: false, error: "rate_limit_exceeded", retry_after: ipDecision.retryAfterSec },
      { ...mcpCorsHeaders, "Retry-After": String(ipDecision.retryAfterSec) },
    );
    return;
  }

  if (hasOversizedContentLength(req, MCP_BODY_MAX_BYTES)) {
    writeJson(
      res,
      413,
      { ok: false, error: "payload_too_large" },
      { ...mcpCorsHeaders, Connection: "close" },
    );
    return;
  }

  const authResult = await deps.authenticator(buildAuthProbeRequest(req, deps.config));
  if (!authResult.ok) {
    const extra: Record<string, string> = { ...mcpCorsHeaders };
    if (authResult.wwwAuthenticate !== undefined) {
      extra["WWW-Authenticate"] = authResult.wwwAuthenticate;
    }
    writeJson(
      res,
      authResult.status,
      {
        ok: false,
        error: authResult.error,
        error_description: authResult.errorDescription,
      },
      extra,
    );
    return;
  }

  const userDecision = deps.userLimiter.consume(authResult.auth.userId);
  if (!userDecision.allowed) {
    writeJson(
      res,
      429,
      { ok: false, error: "user_rate_limit_exceeded", retry_after: userDecision.retryAfterSec },
      { ...mcpCorsHeaders, "Retry-After": String(userDecision.retryAfterSec) },
    );
    return;
  }

  for (const [key, val] of Object.entries(mcpCorsHeaders)) {
    res.setHeader(key, val);
  }

  const wrappedReq: NodeIncomingMessageLike = {
    ...(req.method !== undefined ? { method: req.method } : {}),
    ...(req.url !== undefined ? { url: req.url } : {}),
    headers: req.headers,
    auth: authContextToSdkAuthInfo(authResult.auth),
    [Symbol.asyncIterator]: () => iterateRequestBodyGracefully(req),
  };
  await deps.nodeMcpHandler(wrappedReq, res);
  if (res.statusCode === 413 && !req.destroyed) {
    // Drain in-flight kernel recv buffer while flushing 413 so peers see 413 instead of TCP RST,
    // then hard-destroy if the peer does not close promptly.
    req.resume();
    const killTimer = setTimeout(() => {
      if (!req.destroyed) {
        req.destroy();
      }
    }, 200);
    killTimer.unref();
  }
}

/**
 * Start the stateless PoE2 MCP Streamable HTTP server (`GET /health`, `POST /mcp`, plus optional `extraRoutes`).
 * Refuses to start unauthenticated unless `config.allowDevUnauthenticated` is explicitly true.
 */
export async function startMcpHttpServer(
  options: McpHttpServerOptions,
): Promise<RunningMcpHttpServer> {
  const { config } = options;
  const authenticator: AuthMiddleware =
    options.authenticateRequest ??
    (() => {
      if (config.allowDevUnauthenticated) {
        return { ok: true, auth: DEV_LOCAL_AUTH_CONTEXT };
      }
      return {
        ok: false,
        status: 401,
        error: "unauthorized",
        errorDescription: "Authentication is required.",
      };
    });

  if (options.authenticateRequest === undefined && !config.allowDevUnauthenticated) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Refusing to start MCP HTTP server without authenticateRequest. Supply an AuthMiddleware or explicitly enable allowDevUnauthenticated for local development.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (
    options.authenticateRequest === undefined &&
    config.allowDevUnauthenticated &&
    !isLoopbackHost(config.host)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Refusing to start unauthenticated MCP HTTP server on a non-loopback host.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const ownsPool = options.enginePool === undefined;
  const cache =
    options.cache ??
    new BuildCacheStore({
      dataDir: config.dataDir,
      maxEntries: config.cacheMaxEntries,
      maxTotalBytes: config.cacheMaxTotalBytes,
      ttlMs: config.cacheTtlMs,
      maxLockQueueDepth: config.maxQueueDepth,
    });
  const enginePool =
    options.enginePool ??
    new McpEnginePool({
      poolSize: config.poolSize,
      maxQueueDepth: config.maxQueueDepth,
      requestTimeoutMs: config.requestTimeoutMs,
      engineDir: config.engineDir,
      runtimeDir: config.runtimeDir,
      assetsDir: config.assetsDir,
      workerFactory: options.workerFactory,
    });
  const services: McpRuntimeServices = { config, cache, enginePool };
  const mcpHandler = createDualEraMcpHandler(services, {
    maxRequestBodySize: MCP_BODY_MAX_BYTES,
    ...(options.onError !== undefined ? { onerror: options.onError } : {}),
  });
  const nodeMcpHandler = toNodeHandler(mcpHandler, {
    maxRequestBodySize: MCP_BODY_MAX_BYTES,
    ...(options.onError !== undefined ? { onerror: options.onError } : {}),
  });
  const deps: HttpDispatchDeps = {
    config,
    cache,
    enginePool,
    authenticator,
    extraRoutes: options.extraRoutes,
    ipLimiter: new SlidingWindowRateLimiter({
      limit: config.rateLimitMcpPerMin,
      windowMs: ONE_MINUTE_MS,
    }),
    userLimiter: new SlidingWindowRateLimiter({
      limit: config.rateLimitUserPerMin,
      windowMs: ONE_MINUTE_MS,
    }),
    nodeMcpHandler,
  };

  const httpServer = http.createServer((req, res) => {
    void dispatchHttpRequest(req, res, deps).catch((err) => {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
      if (!res.headersSent) {
        const extra = parsePathname(req.url) === "/mcp" ? buildMcpCorsHeaders(config) : {};
        writeJson(res, 500, { ok: false, error: "internal_error" }, extra);
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(config.port, config.host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const addr = httpServer.address();
  const boundPort = typeof addr === "object" && addr !== null ? addr.port : config.port;
  const host = config.host;
  const url = `http://${host}:${boundPort}`;

  let closed = false;
  return {
    host,
    port: boundPort,
    url,
    services,
    httpServer,
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      await mcpHandler.close().catch(() => {});
      httpServer.closeIdleConnections();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
      if (ownsPool) {
        await enginePool.close().catch(() => {});
      }
    },
  };
}
