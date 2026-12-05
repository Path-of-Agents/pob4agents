// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import { isRecord, readOptionalString } from "@pob4agents/core";
import type { UpstreamProviderCredentials } from "./config.js";

export type UpstreamProviderName = "github" | "google";

export interface UpstreamIdentity {
  readonly provider: UpstreamProviderName;
  readonly userId: string;
  readonly login?: string | undefined;
  readonly email?: string | undefined;
  readonly name?: string | undefined;
}

export interface UpstreamOAuthProvider {
  readonly name: UpstreamProviderName;
  readonly requiresPkce: boolean;
  readonly authorizeOrigin: string;
  buildAuthorizationUrl(params: {
    readonly state: string;
    readonly redirectUri: string;
    readonly codeChallenge?: string | undefined;
  }): string;
  exchangeCodeForIdentity(params: {
    readonly code: string;
    readonly redirectUri: string;
    readonly codeVerifier?: string | undefined;
  }): Promise<UpstreamIdentity>;
}

export interface UpstreamProviderEndpointOverrides {
  readonly authorizeUrl?: string | undefined;
  readonly tokenUrl?: string | undefined;
  readonly userInfoUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;

export function generatePkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

async function fetchJsonRecord(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  label: string,
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(url, init);
  if (!res.ok) {
    throw new Error(`${label} failed with HTTP ${res.status}.`);
  }
  const raw: unknown = await res.json();
  if (!isRecord(raw)) {
    throw new Error(`${label} returned non-object JSON.`);
  }
  return raw;
}

/**
 * Create GitHub upstream OAuth provider (`github:<id>`).
 * Upstream access tokens are discarded immediately after fetching user identity.
 */
export function createGitHubUpstreamProvider(
  creds: UpstreamProviderCredentials,
  overrides: UpstreamProviderEndpointOverrides = {},
): UpstreamOAuthProvider {
  const authorizeUrl = overrides.authorizeUrl ?? "https://github.com/login/oauth/authorize";
  const tokenUrl = overrides.tokenUrl ?? "https://github.com/login/oauth/access_token";
  const userInfoUrl = overrides.userInfoUrl ?? "https://api.github.com/user";
  const fetchImpl = overrides.fetchImpl ?? fetch;
  const timeoutMs = overrides.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;

  return {
    name: "github",
    requiresPkce: false,
    authorizeOrigin: new URL(authorizeUrl).origin,
    buildAuthorizationUrl({ state, redirectUri }) {
      const url = new URL(authorizeUrl);
      url.searchParams.set("client_id", creds.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("scope", "read:user");
      url.searchParams.set("state", state);
      return url.toString();
    },
    async exchangeCodeForIdentity({ code, redirectUri }) {
      const form = new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        code,
        redirect_uri: redirectUri,
      });
      const tokenPayload = await fetchJsonRecord(
        fetchImpl,
        tokenUrl,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        },
        "GitHub token exchange",
      );
      const accessToken = readOptionalString(tokenPayload, "access_token");
      if (accessToken === undefined || accessToken.length === 0) {
        throw new Error("GitHub token exchange did not return an access_token.");
      }

      const userPayload = await fetchJsonRecord(
        fetchImpl,
        userInfoUrl,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "User-Agent": "pob2-mcp",
          },
          signal: AbortSignal.timeout(timeoutMs),
        },
        "GitHub user lookup",
      );

      const rawId = userPayload.id;
      const stableId =
        typeof rawId === "number" && Number.isFinite(rawId)
          ? String(Math.trunc(rawId))
          : typeof rawId === "string" && rawId.trim().length > 0
            ? rawId.trim()
            : null;
      if (stableId === null) {
        throw new Error("GitHub user response missing stable id.");
      }
      const login = readOptionalString(userPayload, "login");
      const email = readOptionalString(userPayload, "email");
      const name = readOptionalString(userPayload, "name");
      return {
        provider: "github",
        userId: `github:${stableId}`,
        ...(login !== undefined ? { login } : {}),
        ...(email !== undefined ? { email } : {}),
        ...(name !== undefined ? { name } : {}),
      };
    },
  };
}

/**
 * Create Google upstream OAuth 2.0 / OIDC provider (`google:<sub>`) with PKCE S256.
 * Upstream access tokens are discarded immediately after fetching userinfo.
 */
export function createGoogleUpstreamProvider(
  creds: UpstreamProviderCredentials,
  overrides: UpstreamProviderEndpointOverrides = {},
): UpstreamOAuthProvider {
  const authorizeUrl = overrides.authorizeUrl ?? "https://accounts.google.com/o/oauth2/v2/auth";
  const tokenUrl = overrides.tokenUrl ?? "https://oauth2.googleapis.com/token";
  const userInfoUrl = overrides.userInfoUrl ?? "https://openidconnect.googleapis.com/v1/userinfo";
  const fetchImpl = overrides.fetchImpl ?? fetch;
  const timeoutMs = overrides.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;

  return {
    name: "google",
    requiresPkce: true,
    authorizeOrigin: new URL(authorizeUrl).origin,
    buildAuthorizationUrl({ state, redirectUri, codeChallenge }) {
      const url = new URL(authorizeUrl);
      url.searchParams.set("client_id", creds.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "openid email profile");
      url.searchParams.set("state", state);
      if (codeChallenge !== undefined && codeChallenge.length > 0) {
        url.searchParams.set("code_challenge", codeChallenge);
        url.searchParams.set("code_challenge_method", "S256");
      }
      return url.toString();
    },
    async exchangeCodeForIdentity({ code, redirectUri, codeVerifier }) {
      const form = new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      });
      if (codeVerifier !== undefined && codeVerifier.length > 0) {
        form.set("code_verifier", codeVerifier);
      }
      const tokenPayload = await fetchJsonRecord(
        fetchImpl,
        tokenUrl,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        },
        "Google token exchange",
      );
      const accessToken = readOptionalString(tokenPayload, "access_token");
      if (accessToken === undefined || accessToken.length === 0) {
        throw new Error("Google token exchange did not return an access_token.");
      }

      const userPayload = await fetchJsonRecord(
        fetchImpl,
        userInfoUrl,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        },
        "Google userinfo lookup",
      );
      const sub = readOptionalString(userPayload, "sub")?.trim();
      if (sub === undefined || sub.length === 0) {
        throw new Error("Google userinfo response missing stable sub.");
      }
      const rawEmail = readOptionalString(userPayload, "email");
      const emailVerified = userPayload.email_verified === true;
      const email = emailVerified ? rawEmail : undefined;
      const name = readOptionalString(userPayload, "name");
      return {
        provider: "google",
        userId: `google:${sub}`,
        ...(email !== undefined ? { email } : {}),
        ...(name !== undefined ? { name } : {}),
      };
    },
  };
}

export function extractNormalizedIdentityKeys(identity: UpstreamIdentity): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [identity.userId, identity.login, identity.email]) {
    if (raw === undefined) {
      continue;
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export function isAllowedIdentityKeys(
  identityKeys: readonly string[],
  allowedUsers: readonly string[],
): boolean {
  if (allowedUsers.length === 0) {
    return true;
  }
  const allowed = new Set(allowedUsers.map((entry) => entry.trim().toLowerCase()));
  return identityKeys.some((candidate) => allowed.has(candidate.trim().toLowerCase()));
}

export function isAllowedUpstreamUser(
  identity: UpstreamIdentity,
  allowedUsers: readonly string[],
): boolean {
  return isAllowedIdentityKeys(extractNormalizedIdentityKeys(identity), allowedUsers);
}
