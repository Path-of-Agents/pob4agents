// SPDX-License-Identifier: GPL-3.0-only
import type { AuthMiddleware } from "../auth.js";
import type { OAuthServerConfig } from "./config.js";
import type { OAuthStore } from "./store.js";
import { isAllowedIdentityKeys } from "./upstream.js";

const BEARER_PREFIX = /^Bearer\s+(.+)$/i;

export function buildWwwAuthenticateHeader(config: OAuthServerConfig, scope = "mcp:tools"): string {
  return `Bearer resource_metadata="${config.resourceMetadataUrl}", scope="${scope}"`;
}

/**
 * Create the Slice 3 OAuth 2.1 + RFC 9728 Bearer verification middleware plugging directly
 * into Slice 2's `AuthMiddleware` seam.
 */
export function createOAuthBearerMiddleware(
  config: OAuthServerConfig,
  store: OAuthStore,
  nowProvider: () => number = () => Date.now(),
): AuthMiddleware {
  const wwwAuthenticate = buildWwwAuthenticateHeader(config);

  return (request: Request) => {
    const authHeader = request.headers.get("authorization");
    if (authHeader === null) {
      return {
        ok: false,
        status: 401,
        error: "invalid_token",
        errorDescription: "Missing Authorization Bearer token.",
        wwwAuthenticate,
      };
    }
    const match = BEARER_PREFIX.exec(authHeader.trim());
    const rawToken = match?.[1]?.trim();
    if (rawToken === undefined || rawToken.length === 0) {
      return {
        ok: false,
        status: 401,
        error: "invalid_token",
        errorDescription: "Malformed Authorization header; expected Bearer token.",
        wwwAuthenticate,
      };
    }

    const verified = store.verifyAccessToken(rawToken, config.resource, nowProvider());
    if (verified === null) {
      return {
        ok: false,
        status: 401,
        error: "invalid_token",
        errorDescription: "Access token is invalid, expired, revoked, or audience-mismatched.",
        wwwAuthenticate,
      };
    }
    if (!isAllowedIdentityKeys(verified.identityKeys, config.allowedUsers)) {
      return {
        ok: false,
        status: 401,
        error: "invalid_token",
        errorDescription: "User account is no longer permitted by server allowlist.",
        wwwAuthenticate,
      };
    }

    return {
      ok: true,
      auth: {
        userId: verified.userId,
        scopes: verified.scopes,
      },
    };
  };
}
