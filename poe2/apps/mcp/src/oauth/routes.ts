// SPDX-License-Identifier: GPL-3.0-only
import type { IncomingMessage, ServerResponse } from "node:http";
import { SlidingWindowRateLimiter } from "../http/rate_limit.js";
import type { ExtraHttpRouteHandler } from "../http/server.js";
import {
  CimdError,
  isCimdClientId,
  type ResolveCimdClientOptions,
  resolveCimdClient,
} from "./cimd.js";
import type { OAuthServerConfig } from "./config.js";
import {
  buildBindingSetCookie,
  clearBindingSetCookie,
  HttpBodyTooLargeError,
  isValidPkceChallenge,
  LOGIN_BINDING_COOKIE_NAME,
  normalizeAndValidateResource,
  OAUTH_BODY_MAX_BYTES,
  OAUTH_CORS_HEADERS,
  parseFormOrJsonBody,
  readCookieValue,
  renderProviderSelectorPage,
  SECURITY_HEADERS,
  writeOAuthHtml,
  writeOAuthJson,
  writeOAuthRedirect,
} from "./routes_helpers.js";
import { handleDcrRegister, handleRevokeEndpoint, handleTokenEndpoint } from "./routes_token.js";
import { MAX_OAUTH_STATE_LENGTH, type OAuthClientRecord, type OAuthStore } from "./store.js";
import {
  generatePkcePair,
  isAllowedUpstreamUser,
  type UpstreamIdentity,
  type UpstreamOAuthProvider,
  type UpstreamProviderName,
} from "./upstream.js";

export interface OAuthRouteDependencies {
  readonly config: OAuthServerConfig;
  readonly store: OAuthStore;
  readonly providers: ReadonlyMap<UpstreamProviderName, UpstreamOAuthProvider>;
  readonly cimdOptions?: Omit<ResolveCimdClientOptions, "store"> | undefined;
  readonly nowProvider?: (() => number) | undefined;
}

const ONE_MINUTE_MS = 60 * 1_000;
const ONE_HOUR_MS = 60 * 60 * 1_000;

function writeCorsPreflight(res: ServerResponse): void {
  res.writeHead(204, { ...SECURITY_HEADERS, ...OAUTH_CORS_HEADERS });
  res.end();
}

function writeRateLimited(res: ServerResponse, retryAfterSec: number): void {
  writeOAuthJson(
    res,
    429,
    { error: "rate_limit_exceeded", error_description: "Too many requests." },
    { "Retry-After": String(retryAfterSec) },
  );
}

function buildClientRedirectUrl(
  redirectUri: string,
  params: Readonly<Record<string, string>>,
): string {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    target.searchParams.set(k, v);
  }
  return target.toString();
}

async function resolveClientRecord(
  clientId: string,
  deps: OAuthRouteDependencies,
  nowMs: number,
): Promise<OAuthClientRecord | null> {
  const existing = deps.store.getClient(clientId, nowMs);
  if (existing !== null) {
    return existing;
  }
  if (!isCimdClientId(clientId)) {
    return null;
  }
  try {
    return await resolveCimdClient(clientId, {
      ...deps.cimdOptions,
      store: deps.store,
      nowMs,
    });
  } catch (err) {
    if (err instanceof CimdError) {
      return null;
    }
    throw err;
  }
}

async function handleAuthorize(
  req: IncomingMessage,
  res: ServerResponse,
  deps: OAuthRouteDependencies,
  nowMs: number,
): Promise<void> {
  const url = new URL(req.url ?? "/oauth/authorize", deps.config.publicUrl);
  const q = url.searchParams;
  const responseType = q.get("response_type") ?? "";
  const clientId = (q.get("client_id") ?? "").trim();
  const redirectUri = (q.get("redirect_uri") ?? "").trim();
  const codeChallenge = (q.get("code_challenge") ?? "").trim();
  const codeChallengeMethod = (q.get("code_challenge_method") ?? "").trim();
  const state = q.get("state") ?? "";
  const scope = (q.get("scope") ?? "mcp:tools").trim() || "mcp:tools";
  const resource = normalizeAndValidateResource(
    q.get("resource"),
    deps.config.publicUrl,
    deps.config.resource,
  );

  if (clientId.length === 0 || redirectUri.length === 0) {
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_description: "client_id and redirect_uri are required.",
    });
    return;
  }

  const client = await resolveClientRecord(clientId, deps, nowMs);
  if (client === null || !client.redirectUris.includes(redirectUri)) {
    writeOAuthJson(res, 400, {
      error: "invalid_client",
      error_description: "Unknown client_id or unregistered redirect_uri.",
    });
    return;
  }

  const failRedirect = (error: string, description: string): void => {
    const params: Record<string, string> = {
      error,
      error_description: description,
      iss: deps.config.issuer,
    };
    if (state.length > 0 && state.length <= MAX_OAUTH_STATE_LENGTH) {
      params.state = state;
    }
    writeOAuthRedirect(res, buildClientRedirectUrl(redirectUri, params));
  };

  if (responseType !== "code") {
    failRedirect("unsupported_response_type", "Only response_type=code is supported.");
    return;
  }
  if (codeChallengeMethod !== "S256" || !isValidPkceChallenge(codeChallenge)) {
    failRedirect("invalid_request", "PKCE S256 code_challenge is required.");
    return;
  }
  if (state.length > MAX_OAUTH_STATE_LENGTH) {
    failRedirect("invalid_request", `state exceeds ${MAX_OAUTH_STATE_LENGTH} characters.`);
    return;
  }
  if (resource === null) {
    failRedirect("invalid_target", "Requested resource does not match this MCP server.");
    return;
  }

  const providerList = [...deps.providers.values()];
  const isHttps = deps.config.publicUrl.startsWith("https://");

  if (providerList.length === 1 && providerList[0] !== undefined) {
    const provider = providerList[0];
    const pkce = provider.requiresPkce ? generatePkcePair() : null;
    const session = deps.store.createUpstreamSession({
      provider: provider.name,
      clientId: client.clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      resource,
      scope,
      state,
      ...(pkce !== null ? { pkceVerifier: pkce.verifier } : {}),
      nowMs,
    });
    const upstreamUrl = provider.buildAuthorizationUrl({
      state: session.nonce,
      redirectUri: `${deps.config.publicUrl}/oauth/callback/${provider.name}`,
      ...(pkce !== null ? { codeChallenge: pkce.challenge } : {}),
    });
    writeOAuthRedirect(res, upstreamUrl, {
      "Set-Cookie": buildBindingSetCookie(session.cookieToken, isHttps),
    });
    return;
  }

  const session = deps.store.createUpstreamSession({
    provider: "pending",
    clientId: client.clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    resource,
    scope,
    state,
    nowMs,
  });
  const html = renderProviderSelectorPage({
    clientName: client.clientName,
    nonce: session.nonce,
    providers: providerList.map((p) => p.name),
  });
  writeOAuthHtml(res, 200, html, {
    "Set-Cookie": buildBindingSetCookie(session.cookieToken, isHttps),
  });
}

async function handleProviderLogin(
  req: IncomingMessage,
  res: ServerResponse,
  deps: OAuthRouteDependencies,
  method: string,
  nowMs: number,
): Promise<void> {
  let nonce = "";
  let providerNameRaw = "";
  if (method === "POST") {
    try {
      const form = await parseFormOrJsonBody(req, OAUTH_BODY_MAX_BYTES);
      nonce = (form.get("nonce") ?? "").trim();
      providerNameRaw = (form.get("provider") ?? "").trim().toLowerCase();
    } catch (err) {
      if (err instanceof HttpBodyTooLargeError) {
        writeOAuthJson(res, 413, { error: "invalid_request" });
        return;
      }
      writeOAuthJson(res, 400, { error: "invalid_request" });
      return;
    }
  } else {
    const url = new URL(req.url ?? "/oauth/login", deps.config.publicUrl);
    nonce = (url.searchParams.get("nonce") ?? "").trim();
    providerNameRaw = (url.searchParams.get("provider") ?? "").trim().toLowerCase();
  }

  const cookieToken = readCookieValue(req, LOGIN_BINDING_COOKIE_NAME);
  const provider =
    providerNameRaw === "github" || providerNameRaw === "google"
      ? deps.providers.get(providerNameRaw)
      : undefined;
  if (provider === undefined || nonce.length === 0 || cookieToken === null) {
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_description: "Invalid login selection or missing browser binding cookie.",
    });
    return;
  }

  const pkce = provider.requiresPkce ? generatePkcePair() : null;
  const updated = deps.store.updateUpstreamSessionProvider(
    nonce,
    cookieToken,
    provider.name,
    pkce !== null ? pkce.verifier : null,
    nowMs,
  );
  if (updated === null) {
    writeOAuthJson(res, 400, {
      error: "invalid_request",
      error_description: "Login session expired or binding cookie mismatch.",
    });
    return;
  }

  const upstreamUrl = provider.buildAuthorizationUrl({
    state: nonce,
    redirectUri: `${deps.config.publicUrl}/oauth/callback/${provider.name}`,
    ...(pkce !== null ? { codeChallenge: pkce.challenge } : {}),
  });
  writeOAuthRedirect(res, upstreamUrl);
}

async function handleUpstreamCallback(
  req: IncomingMessage,
  res: ServerResponse,
  deps: OAuthRouteDependencies,
  providerName: UpstreamProviderName,
  nowMs: number,
): Promise<void> {
  const provider = deps.providers.get(providerName);
  const isHttps = deps.config.publicUrl.startsWith("https://");
  const clearCookie = { "Set-Cookie": clearBindingSetCookie(isHttps) };
  if (provider === undefined) {
    writeOAuthJson(res, 404, { error: "not_found" }, clearCookie);
    return;
  }

  const url = new URL(req.url ?? "/", deps.config.publicUrl);
  const nonce = (url.searchParams.get("state") ?? "").trim();
  const upstreamCode = (url.searchParams.get("code") ?? "").trim();
  const upstreamErr = (url.searchParams.get("error") ?? "").trim();
  const cookieToken = readCookieValue(req, LOGIN_BINDING_COOKIE_NAME);

  if (nonce.length === 0 || cookieToken === null) {
    writeOAuthJson(
      res,
      400,
      {
        error: "invalid_request",
        error_description: "Missing OAuth callback state or browser binding cookie.",
      },
      clearCookie,
    );
    return;
  }

  const session = deps.store.consumeUpstreamSession(nonce, cookieToken, providerName, nowMs);
  if (session === null) {
    writeOAuthJson(
      res,
      400,
      {
        error: "invalid_request",
        error_description: "OAuth session expired, already used, or failed CSRF binding check.",
      },
      clearCookie,
    );
    return;
  }

  const redirectErr = (error: string, desc: string): void => {
    const params: Record<string, string> = {
      error,
      error_description: desc,
      iss: deps.config.issuer,
    };
    if (session.state.length > 0) {
      params.state = session.state;
    }
    writeOAuthRedirect(res, buildClientRedirectUrl(session.redirectUri, params), clearCookie);
  };

  if (upstreamErr.length > 0 || upstreamCode.length === 0) {
    redirectErr("access_denied", "Upstream identity provider denied authorization.");
    return;
  }

  let identity: UpstreamIdentity;
  try {
    identity = await provider.exchangeCodeForIdentity({
      code: upstreamCode,
      redirectUri: `${deps.config.publicUrl}/oauth/callback/${provider.name}`,
      ...(session.pkceVerifier !== null ? { codeVerifier: session.pkceVerifier } : {}),
    });
  } catch {
    redirectErr("server_error", "Failed to verify identity with upstream provider.");
    return;
  }

  if (!isAllowedUpstreamUser(identity, deps.config.allowedUsers)) {
    redirectErr("access_denied", "User account is not permitted on this MCP server.");
    return;
  }

  const localCode = deps.store.createAuthorizationCode({
    userId: identity.userId,
    clientId: session.clientId,
    redirectUri: session.redirectUri,
    codeChallenge: session.codeChallenge,
    codeChallengeMethod: session.codeChallengeMethod,
    resource: session.resource,
    scope: session.scope,
    nowMs,
  });

  const redirectParams: Record<string, string> = {
    code: localCode,
    iss: deps.config.issuer,
  };
  if (session.state.length > 0) {
    redirectParams.state = session.state;
  }
  writeOAuthRedirect(res, buildClientRedirectUrl(session.redirectUri, redirectParams), clearCookie);
}

/**
 * Create the `ExtraHttpRouteHandler` implementing RFC 9728, RFC 8414, RFC 7591 DCR,
 * CIMD, PKCE S256 OAuth 2.1 authorization, GitHub/Google callbacks, token rotation, and revocation.
 */
export function createOAuthRouteHandler(deps: OAuthRouteDependencies): ExtraHttpRouteHandler {
  const dcrLimiter = new SlidingWindowRateLimiter({
    limit: deps.config.rateLimitDcrPerHour,
    windowMs: ONE_HOUR_MS,
  });
  const oauthLimiter = new SlidingWindowRateLimiter({
    limit: deps.config.rateLimitOAuthPerMin,
    windowMs: ONE_MINUTE_MS,
  });
  const nowFn = deps.nowProvider ?? (() => Date.now());

  return async (req, res, { pathname, method, clientIp }): Promise<boolean> => {
    const nowMs = nowFn();

    if (
      pathname === "/.well-known/oauth-protected-resource" ||
      pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "GET") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, OPTIONS" });
        return true;
      }
      writeOAuthJson(res, 200, {
        resource: deps.config.resource,
        authorization_servers: [deps.config.issuer],
        scopes_supported: ["mcp:tools"],
        bearer_methods_supported: ["header"],
      });
      return true;
    }

    if (pathname === "/.well-known/oauth-authorization-server") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "GET") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, OPTIONS" });
        return true;
      }
      writeOAuthJson(res, 200, {
        issuer: deps.config.issuer,
        authorization_endpoint: `${deps.config.publicUrl}/oauth/authorize`,
        token_endpoint: `${deps.config.publicUrl}/oauth/token`,
        registration_endpoint: `${deps.config.publicUrl}/oauth/register`,
        revocation_endpoint: `${deps.config.publicUrl}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ["mcp:tools"],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
      });
      return true;
    }

    if (pathname === "/oauth/register") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "POST") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
        return true;
      }
      const dcrLimit = dcrLimiter.consume(clientIp, nowMs);
      if (!dcrLimit.allowed) {
        writeRateLimited(res, dcrLimit.retryAfterSec);
        return true;
      }
      await handleDcrRegister(req, res, deps, nowMs);
      return true;
    }

    if (pathname === "/oauth/authorize") {
      if (method !== "GET") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec);
        return true;
      }
      await handleAuthorize(req, res, deps, nowMs);
      return true;
    }

    if (pathname === "/oauth/login") {
      if (method !== "POST" && method !== "GET") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, POST" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec);
        return true;
      }
      await handleProviderLogin(req, res, deps, method, nowMs);
      return true;
    }

    if (pathname === "/oauth/callback/github" || pathname === "/oauth/callback/google") {
      if (method !== "GET") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec);
        return true;
      }
      const providerName: UpstreamProviderName =
        pathname === "/oauth/callback/github" ? "github" : "google";
      await handleUpstreamCallback(req, res, deps, providerName, nowMs);
      return true;
    }

    if (pathname === "/oauth/token") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "POST") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec);
        return true;
      }
      await handleTokenEndpoint(req, res, deps, nowMs);
      return true;
    }

    if (pathname === "/oauth/revoke") {
      if (method === "OPTIONS") {
        writeCorsPreflight(res);
        return true;
      }
      if (method !== "POST") {
        writeOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
        return true;
      }
      const limit = oauthLimiter.consume(clientIp, nowMs);
      if (!limit.allowed) {
        writeRateLimited(res, limit.retryAfterSec);
        return true;
      }
      await handleRevokeEndpoint(req, res, deps, nowMs);
      return true;
    }

    return false;
  };
}
