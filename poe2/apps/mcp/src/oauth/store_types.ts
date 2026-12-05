// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";

export type OAuthClientKind = "dcr" | "cimd";

export interface OAuthClientRecord {
  readonly clientId: string;
  readonly kind: OAuthClientKind;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
  readonly tokenEndpointAuthMethod: string;
  readonly createdAt: number;
  readonly lastUsedAt: number;
  readonly expiresAt: number | null;
}

export interface UpstreamSessionRecord {
  readonly provider: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly resource: string;
  readonly scope: string;
  readonly state: string;
  readonly pkceVerifier: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface CreateUpstreamSessionInput {
  readonly provider: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly resource: string;
  readonly scope: string;
  readonly state: string;
  readonly pkceVerifier?: string | undefined;
  readonly ttlMs?: number | undefined;
  readonly nowMs?: number | undefined;
}

export interface AuthorizationCodeRecord {
  readonly userId: string;
  readonly identityKeys: readonly string[];
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly resource: string;
  readonly scope: string;
  readonly expiresAt: number;
}

export interface IssuedTokenPair {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly tokenType: "Bearer";
  readonly expiresIn: number;
  readonly scope: string;
}

export interface VerifiedAccessToken {
  readonly userId: string;
  readonly identityKeys: readonly string[];
  readonly clientId: string;
  readonly resource: string;
  readonly scopes: readonly string[];
  readonly familyId: string;
  readonly expiresAt: number;
}

export type RefreshRotationResult =
  | { readonly ok: true; readonly tokens: IssuedTokenPair }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid"
        | "expired"
        | "client_mismatch"
        | "resource_mismatch"
        | "reused_revoked_family"
        | "user_not_allowed";
    };

export interface OAuthStoreOptions {
  readonly dataDir: string;
  readonly dbPath?: string | undefined;
  readonly maxDcrClients?: number | undefined;
  readonly maxCimdClients?: number | undefined;
  readonly accessTokenTtlMs?: number | undefined;
  readonly refreshTokenTtlMs?: number | undefined;
  readonly authCodeTtlMs?: number | undefined;
  readonly upstreamSessionTtlMs?: number | undefined;
}

export const MAX_OAUTH_STATE_LENGTH = 8_192 as const;

export const OAUTH_SQLITE_SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    client_name TEXT NOT NULL,
    redirect_uris_json TEXT NOT NULL,
    token_endpoint_auth_method TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    expires_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_clients_kind_lru
    ON oauth_clients(kind, last_used_at);

  CREATE TABLE IF NOT EXISTS upstream_sessions (
    nonce_hash TEXT PRIMARY KEY,
    cookie_hash TEXT NOT NULL,
    provider TEXT NOT NULL,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    code_challenge_method TEXT NOT NULL,
    resource TEXT NOT NULL,
    scope TEXT NOT NULL,
    state TEXT NOT NULL,
    pkce_verifier TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    identity_keys_json TEXT NOT NULL DEFAULT '[]',
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    code_challenge_method TEXT NOT NULL,
    resource TEXT NOT NULL,
    scope TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS oauth_tokens (
    token_hash TEXT PRIMARY KEY,
    token_type TEXT NOT NULL,
    family_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    identity_keys_json TEXT NOT NULL DEFAULT '[]',
    client_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    scope TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    replaced_by_hash TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_tokens_family
    ON oauth_tokens(family_id);
  CREATE INDEX IF NOT EXISTS idx_oauth_tokens_expires
    ON oauth_tokens(expires_at);
`;

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateOpaqueSecret(byteLen = 32): string {
  return crypto.randomBytes(Math.max(32, byteLen)).toString("base64url");
}

export function timingSafeUtf8Equal(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function colString(row: Record<string, SQLOutputValue>, key: string): string {
  const val = row[key];
  return typeof val === "string" ? val : "";
}

export function colNullableString(row: Record<string, SQLOutputValue>, key: string): string | null {
  const val = row[key];
  return typeof val === "string" ? val : null;
}

export function colNumber(row: Record<string, SQLOutputValue>, key: string): number {
  const val = row[key];
  if (typeof val === "number") {
    return val;
  }
  if (typeof val === "bigint") {
    return Number(val);
  }
  return 0;
}

export function colNullableNumber(row: Record<string, SQLOutputValue>, key: string): number | null {
  const val = row[key];
  if (val === null || val === undefined) {
    return null;
  }
  return typeof val === "number" ? val : typeof val === "bigint" ? Number(val) : null;
}

export function parseRedirectUrisJson(rawJson: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

export function normalizeIdentityKeys(
  userId: string,
  identityKeys?: readonly string[] | undefined,
): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    const norm = raw.trim().toLowerCase();
    if (norm.length > 0 && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  };
  add(userId);
  if (identityKeys !== undefined) {
    for (const key of identityKeys) {
      add(key);
    }
  }
  return out;
}

export function parseIdentityKeysJson(rawJson: string, userId: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) {
      return normalizeIdentityKeys(userId);
    }
    const entries = parsed.filter((entry): entry is string => typeof entry === "string");
    return normalizeIdentityKeys(userId, entries);
  } catch {
    return normalizeIdentityKeys(userId);
  }
}

export function splitOAuthScopes(scope: string): readonly string[] {
  const parts = scope
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts : ["mcp:tools"];
}
