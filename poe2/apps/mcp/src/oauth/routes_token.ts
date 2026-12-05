// SPDX-License-Identifier: GPL-3.0-only
import type { IncomingMessage, ServerResponse } from "node:http";
import { isRecord } from "@pob4agents/core";
import { isValidOAuthRedirectUri } from "./cimd.js";
import type { OAuthServerConfig } from "./config.js";
import {
  HttpBodyTooLargeError,
  normalizeAndValidateResource,
  OAUTH_BODY_MAX_BYTES,
  parseFormOrJsonBody,
  readBoundedRequestBody,
  verifyPkceS256,
  writeOAuthJson,
} from "./routes_helpers.js";
import type { OAuthStore } from "./store.js";
import { isAllowedIdentityKeys } from "./upstream.js";

export interface OAuthTokenHandlerContext {
  readonly config: OAuthServerConfig;
  readonly store: OAuthStore;
}

export async function handleDcrRegister(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: OAuthTokenHandlerContext,
  nowFn: () => number,
): Promise<void> {
  let rawText: string;
  try {
    rawText = await readBoundedRequestBody(req, OAUTH_BODY_MAX_BYTES);
  } catch (err) {
    if (err instanceof HttpBodyTooLargeError) {
      writeOAuthJson(res, 413, { error: "invalid_client_metadata" });
      return;
    }
    throw err;
  }
  const nowMs = nowFn();

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    writeOAuthJson(res, 400, {
      error: "invalid_client_metadata",
      error_description: "Request body must be valid JSON.",
    });
    return;
  }
  if (!isRecord(parsed)) {
    writeOAuthJson(res, 400, {
      error: "invalid_client_metadata",
      error_description: "Request body must be a JSON object.",
    });
    return;
  }

  const rawUris = parsed.redirect_uris;
  if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 16) {
    writeOAuthJson(res, 400, {
      error: "invalid_redirect_uri",
      error_description: "redirect_uris must be a non-empty array of up to 16 URIs.",
    });
    return;
  }
  const redirectUris: string[] = [];
  for (const item of rawUris) {
    if (typeof item !== "string" || !isValidOAuthRedirectUri(item)) {
      writeOAuthJson(res, 400, {
        error: "invalid_redirect_uri",
        error_description: "One or more redirect_uris are invalid or disallowed.",
      });
      return;
    }
    redirectUris.push(item);
  }

  const authMethod =
    typeof parsed.token_endpoint_auth_method === "string"
      ? parsed.token_endpoint_auth_method.trim()
      : "none";
  if (authMethod !== "none") {
    writeOAuthJson(res, 400, {
      error: "invalid_client_metadata",
      error_description:
        "Only public PKCE clients (token_endpoint_auth_method='none') are supported.",
    });
    return;
  }

  const clientName =
    typeof parsed.client_name === "string" && parsed.client_name.trim().length > 0
      ? parsed.client_name.trim().slice(0, 128)
      : "MCP Client";

  const created = ctx.store.registerDcrClient({
    clientName,
    redirectUris,
    tokenEndpointAuthMethod: "none",
    nowMs,
  });

  writeOAuthJson(res, 201, {
    client_id: created.clientId,
    client_id_issued_at: Math.floor(created.createdAt / 1_000),
    client_name: created.clientName,
    redirect_uris: created.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: created.tokenEndpointAuthMethod,
  });
}

export async function handleTokenEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: OAuthTokenHandlerContext,
  nowFn: () => number,
): Promise<void> {
  let body: Map<string, string>;
  try {
    body = await parseFormOrJsonBody(req, OAUTH_BODY_MAX_BYTES);
  } catch (err) {
    if (err instanceof HttpBodyTooLargeError) {
      writeOAuthJson(res, 413, { error: "invalid_request" });
      return;
    }
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_description: "Malformed token request body.",
    });
    return;
  }
  const nowMs = nowFn();

  const grantType = (body.get("grant_type") ?? "").trim();
  const clientId = (body.get("client_id") ?? "").trim();

  if (grantType === "authorization_code") {
    const code = (body.get("code") ?? "").trim();
    const redirectUri = (body.get("redirect_uri") ?? "").trim();
    const codeVerifier = (body.get("code_verifier") ?? "").trim();
    const rawResource = body.get("resource") ?? null;

    if (
      code.length === 0 ||
      clientId.length === 0 ||
      redirectUri.length === 0 ||
      codeVerifier.length === 0
    ) {
      writeOAuthJson(res, 400, {
        error: "invalid_request",
        error_description: "code, client_id, redirect_uri, and code_verifier are required.",
      });
      return;
    }

    const record = ctx.store.consumeAuthorizationCode(code, nowMs);
    if (record === null) {
      writeOAuthJson(res, 400, {
        error: "invalid_grant",
        error_description: "Authorization code is invalid, expired, or already used.",
      });
      return;
    }
    if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
      writeOAuthJson(res, 400, {
        error: "invalid_grant",
        error_description: "Authorization code client_id or redirect_uri mismatch.",
      });
      return;
    }
    if (!verifyPkceS256(codeVerifier, record.codeChallenge)) {
      writeOAuthJson(res, 400, {
        error: "invalid_grant",
        error_description: "PKCE code_verifier verification failed.",
      });
      return;
    }
    if (rawResource !== null && rawResource.trim().length > 0) {
      const normalized = normalizeAndValidateResource(
        rawResource,
        ctx.config.publicUrl,
        ctx.config.resource,
      );
      if (normalized === null || normalized !== record.resource) {
        writeOAuthJson(res, 400, {
          error: "invalid_target",
          error_description: "Requested resource does not match authorization grant.",
        });
        return;
      }
    }
    if (!isAllowedIdentityKeys(record.identityKeys, ctx.config.allowedUsers)) {
      writeOAuthJson(res, 403, {
        error: "access_denied",
        error_description: "User account is not permitted on this MCP server.",
      });
      return;
    }

    const tokens = ctx.store.issueTokenPair({
      userId: record.userId,
      identityKeys: record.identityKeys,
      clientId: record.clientId,
      resource: record.resource,
      scope: record.scope,
      nowMs,
    });
    writeOAuthJson(res, 200, {
      access_token: tokens.accessToken,
      token_type: tokens.tokenType,
      expires_in: tokens.expiresIn,
      refresh_token: tokens.refreshToken,
      scope: tokens.scope,
    });
    return;
  }

  if (grantType === "refresh_token") {
    const refreshToken = (body.get("refresh_token") ?? "").trim();
    const rawResource = body.get("resource") ?? null;
    if (refreshToken.length === 0 || clientId.length === 0) {
      writeOAuthJson(res, 400, {
        error: "invalid_request",
        error_description: "refresh_token and client_id are required.",
      });
      return;
    }
    let expectedResource: string | undefined;
    if (rawResource !== null && rawResource.trim().length > 0) {
      const normalized = normalizeAndValidateResource(
        rawResource,
        ctx.config.publicUrl,
        ctx.config.resource,
      );
      if (normalized === null) {
        writeOAuthJson(res, 400, {
          error: "invalid_target",
          error_description: "Requested resource does not match this MCP server.",
        });
        return;
      }
      expectedResource = normalized;
    }
    const rotated = ctx.store.rotateRefreshToken(
      refreshToken,
      clientId,
      expectedResource,
      nowMs,
      (identityKeys) => isAllowedIdentityKeys(identityKeys, ctx.config.allowedUsers),
    );
    if (!rotated.ok) {
      if (rotated.reason === "user_not_allowed") {
        writeOAuthJson(res, 403, {
          error: "access_denied",
          error_description: "User account is not permitted on this MCP server.",
        });
        return;
      }
      writeOAuthJson(res, 400, {
        error: "invalid_grant",
        error_description: "Refresh token is invalid, expired, or revoked.",
      });
      return;
    }
    writeOAuthJson(res, 200, {
      access_token: rotated.tokens.accessToken,
      token_type: rotated.tokens.tokenType,
      expires_in: rotated.tokens.expiresIn,
      refresh_token: rotated.tokens.refreshToken,
      scope: rotated.tokens.scope,
    });
    return;
  }

  writeOAuthJson(res, 400, {
    error: "unsupported_grant_type",
    error_description: "Supported grant types: authorization_code, refresh_token.",
  });
}

export async function handleRevokeEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: OAuthTokenHandlerContext,
  nowFn: () => number,
): Promise<void> {
  let body: Map<string, string>;
  try {
    body = await parseFormOrJsonBody(req, OAUTH_BODY_MAX_BYTES);
  } catch (err) {
    if (err instanceof HttpBodyTooLargeError) {
      writeOAuthJson(res, 413, { error: "invalid_request" });
      return;
    }
    writeOAuthJson(res, 400, { error: "invalid_request" });
    return;
  }
  const nowMs = nowFn();
  const token = (body.get("token") ?? "").trim();
  if (token.length > 0) {
    ctx.store.revokeToken(token, nowMs);
  }
  writeOAuthJson(res, 200, { ok: true });
}
