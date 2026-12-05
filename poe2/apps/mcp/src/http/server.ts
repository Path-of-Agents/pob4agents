// SPDX-License-Identifier: GPL-3.0-only
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { type NodeIncomingMessageLike, toNodeHandler } from "@modelcontextprotocol/node";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { type AuthMiddleware, authContextToSdkAuthInfo, DEV_LOCAL_AUTH_CONTEXT } from "../auth.js";
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, type McpServerConfig } from "../config.js";
import { BuildCacheStore } from "../runtime/build_cache.js";
import { McpEnginePool, type McpEngineWorkerFactory } from "../runtime/engine_pool.js";
import type { McpRuntimeServices } from "../tools/types.js";
import { createDualEraMcpHandler } from "./mcp_handler.js";

export interface McpHttpServerOptions {
  readonly config: McpServerConfig;
  readonly authenticateRequest?: AuthMiddleware | undefined;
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
  const reqPath = req.url ?? "/";
  const url = new URL(reqPath, base).toString();
  return new Request(url, { method: "GET", headers });
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(raw);
}

function parsePathname(rawUrl: string | undefined): string {
  if (rawUrl === undefined || rawUrl.length === 0) {
    return "/";
  }
  const qIdx = rawUrl.indexOf("?");
  return qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
}

/**
 * Start the stateless PoE2 MCP Streamable HTTP server (`GET /health`, `POST /mcp`).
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

  const ownsPool = options.enginePool === undefined;
  const cache =
    options.cache ??
    new BuildCacheStore({
      dataDir: config.dataDir,
      maxEntries: config.cacheMaxEntries,
      maxTotalBytes: config.cacheMaxTotalBytes,
      ttlMs: config.cacheTtlMs,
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
    ...(options.onError !== undefined ? { onerror: options.onError } : {}),
  });
  const nodeMcpHandler = toNodeHandler(mcpHandler, {
    ...(options.onError !== undefined ? { onerror: options.onError } : {}),
  });

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const pathname = parsePathname(req.url);

    if (pathname === "/health") {
      if (method !== "GET" && method !== "HEAD") {
        writeJson(res, 405, { ok: false, error: "method_not_allowed" }, { Allow: "GET, HEAD" });
        return;
      }
      if (method === "HEAD") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end();
        return;
      }
      writeJson(res, 200, {
        ok: true,
        service: MCP_SERVER_NAME,
        version: MCP_SERVER_VERSION,
        pool: enginePool.stats(),
        cache: cache.stats(),
      });
      return;
    }

    if (pathname !== "/mcp") {
      writeJson(res, 404, { ok: false, error: "not_found" });
      return;
    }

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
        "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
        "Access-Control-Max-Age": "600",
      });
      res.end();
      return;
    }

    const authResult = await authenticator(buildAuthProbeRequest(req, config));
    if (!authResult.ok) {
      const extra: Record<string, string> = {};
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

    const wrappedReq: NodeIncomingMessageLike = {
      ...(req.method !== undefined ? { method: req.method } : {}),
      ...(req.url !== undefined ? { url: req.url } : {}),
      headers: req.headers,
      auth: authContextToSdkAuthInfo(authResult.auth),
      [Symbol.asyncIterator]: () => req[Symbol.asyncIterator](),
    };
    await nodeMcpHandler(wrappedReq, res);
  };

  const httpServer = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
      if (!res.headersSent) {
        writeJson(res, 500, { ok: false, error: "internal_error" });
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
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
      if (ownsPool) {
        await enginePool.close().catch(() => {});
      }
    },
  };
}
