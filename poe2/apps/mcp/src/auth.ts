// SPDX-License-Identifier: GPL-3.0-only
import type { AuthInfo } from "@modelcontextprotocol/server";
import { isRecord, readOptionalString } from "@pob4agents/core";

export interface AuthContext {
  readonly userId: string;
  readonly scopes: readonly string[];
}

export type AuthMiddlewareResult =
  | {
      readonly ok: true;
      readonly auth: AuthContext;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 403;
      readonly error: string;
      readonly errorDescription: string;
      readonly wwwAuthenticate?: string | undefined;
    };

/**
 * Pluggable request authenticator seam.
 * Slice 3 drops OAuth 2.1 + RFC 9728 Bearer verification directly behind this interface
 * without touching any tool handler, `BuildCacheStore`, or `McpEnginePool`.
 */
export type AuthMiddleware = (
  request: Request,
) => Promise<AuthMiddlewareResult> | AuthMiddlewareResult;

export const DEV_LOCAL_AUTH_CONTEXT: AuthContext = {
  userId: "dev-local",
  scopes: ["mcp:tools"],
} as const;

/** Pack an `AuthContext` into MCP SDK v2's `AuthInfo` envelope for transport pass-through. */
export function authContextToSdkAuthInfo(auth: AuthContext): AuthInfo {
  return {
    token: "",
    clientId: auth.userId,
    scopes: [...auth.scopes],
    extra: {
      userId: auth.userId,
    },
  };
}

/** Extract `AuthContext` back out of MCP SDK v2's `AuthInfo` without unsafe casts. */
export function extractAuthContextFromSdkAuthInfo(
  authInfo: AuthInfo | undefined,
): AuthContext | null {
  if (authInfo === undefined) {
    return null;
  }
  const extraUserId = isRecord(authInfo.extra)
    ? readOptionalString(authInfo.extra, "userId")
    : undefined;
  const userId = (extraUserId ?? authInfo.clientId).trim();
  if (userId.length === 0) {
    return null;
  }
  return {
    userId,
    scopes: [...authInfo.scopes],
  };
}
