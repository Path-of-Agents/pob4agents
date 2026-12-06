// SPDX-License-Identifier: GPL-3.0-only
import {
  createMcpHandler,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  isJsonContentType,
  isLegacyRequest,
  type McpHandlerRequestOptions,
  type McpServerFactory,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { extractAuthContextFromSdkAuthInfo } from "../auth.js";
import { McpGuardError } from "../security.js";
import { createPoe2McpServer } from "../tools/register.js";
import type { McpRuntimeServices } from "../tools/types.js";

export interface DualEraMcpHandler {
  readonly fetch: (request: Request, options?: McpHandlerRequestOptions) => Promise<Response>;
  readonly close: () => Promise<void>;
}

export interface DualEraMcpHandlerOptions {
  readonly maxRequestBodySize?: number | undefined;
  readonly onerror?: ((error: Error) => void) | undefined;
}

function jsonRpcErrorResponse(status: number, code: number, message: string): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: { code, message },
      id: null,
    },
    { status },
  );
}

/**
 * Legacy 2025-era clients that only send `Accept: application/json` (or `* / *` / omitted)
 * still expect JSON responses; normalize the header so `WebStandardStreamableHTTPServerTransport`
 * with `enableJsonResponse: true` answers cleanly instead of returning HTTP 406.
 */
function normalizeLegacyAcceptRequest(request: Request): Request {
  const accept = request.headers.get("accept");
  const lower = accept?.toLowerCase() ?? "";
  if (lower.includes("application/json") && lower.includes("text/event-stream")) {
    return request;
  }
  const acceptsJson =
    accept === null ||
    accept.trim().length === 0 ||
    lower.includes("application/json") ||
    lower.includes("*/*");
  if (!acceptsJson) {
    return request;
  }
  const headers = new Headers(request.headers);
  headers.set("accept", "application/json, text/event-stream");
  return new Request(request, { headers });
}

/**
 * Dual-Era stateless Streamable HTTP handler:
 * - Modern `2026-07-28` traffic (per-request `_meta` envelope, `server/discover`,
 *   `Mcp-Method` / `Mcp-Name` / `MCP-Protocol-Version`) is served by SDK v2's `createMcpHandler`.
 * - Legacy `2025-11-25` / `2025-03-26` traffic is routed via `isLegacyRequest()` to a stateless
 *   `WebStandardStreamableHTTPServerTransport` with `enableJsonResponse: true` and single-Accept compatibility.
 */
export function createDualEraMcpHandler(
  services: McpRuntimeServices,
  options: DualEraMcpHandlerOptions = {},
): DualEraMcpHandler {
  const maxRequestBodySize = options.maxRequestBodySize ?? DEFAULT_MAX_REQUEST_BODY_SIZE;
  const factory: McpServerFactory = (reqCtx) => {
    const auth = extractAuthContextFromSdkAuthInfo(reqCtx.authInfo);
    if (auth === null) {
      throw new McpGuardError("POE2-INVALID-ARGS", "Missing authenticated principal.");
    }
    return createPoe2McpServer(services, auth);
  };

  const modernHandler = createMcpHandler(factory, {
    legacy: "reject",
    maxRequestBodySize,
    ...(options.onerror !== undefined ? { onerror: options.onerror } : {}),
  });

  const handleLegacy = async (
    request: Request,
    reqOptions?: McpHandlerRequestOptions,
  ): Promise<Response> => {
    if (request.method.toUpperCase() !== "POST") {
      return jsonRpcErrorResponse(405, -32000, "Method not allowed.");
    }
    if (!isJsonContentType(request.headers.get("content-type"))) {
      return jsonRpcErrorResponse(
        415,
        -32000,
        "Unsupported Media Type: Content-Type must be application/json",
      );
    }
    const normalizedReq = normalizeLegacyAcceptRequest(request);
    const server = await factory({
      era: "legacy",
      ...(reqOptions?.authInfo !== undefined ? { authInfo: reqOptions.authInfo } : {}),
      requestInfo: normalizedReq,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(normalizedReq, {
        ...(reqOptions?.authInfo !== undefined ? { authInfo: reqOptions.authInfo } : {}),
        ...(reqOptions?.parsedBody !== undefined ? { parsedBody: reqOptions.parsedBody } : {}),
      });
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  };

  return {
    async fetch(request: Request, reqOptions?: McpHandlerRequestOptions): Promise<Response> {
      const legacy = await isLegacyRequest(request, reqOptions?.parsedBody, {
        maxRequestBodySize,
      });
      if (legacy) {
        return handleLegacy(request, reqOptions);
      }
      return modernHandler.fetch(request, reqOptions);
    },
    close: () => modernHandler.close(),
  };
}
