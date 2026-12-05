// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  consumeAuthorizationCodeInDb,
  createAuthorizationCodeInDb,
  issueTokenPairInDb,
  revokeTokenInDb,
  rotateRefreshTokenInDb,
  type TokenStoreTtls,
  verifyAccessTokenInDb,
} from "./store_tokens.js";
import {
  type AuthorizationCodeRecord,
  type CreateUpstreamSessionInput,
  colNullableNumber,
  colNullableString,
  colNumber,
  colString,
  generateOpaqueSecret,
  type IssuedTokenPair,
  OAUTH_SQLITE_SCHEMA,
  type OAuthClientRecord,
  type OAuthStoreOptions,
  parseRedirectUrisJson,
  type RefreshRotationResult,
  sha256Hex,
  timingSafeUtf8Equal,
  type UpstreamSessionRecord,
  type VerifiedAccessToken,
} from "./store_types.js";

export type {
  AuthorizationCodeRecord,
  CreateUpstreamSessionInput,
  IssuedTokenPair,
  OAuthClientKind,
  OAuthClientRecord,
  OAuthStoreOptions,
  RefreshRotationResult,
  UpstreamSessionRecord,
  VerifiedAccessToken,
} from "./store_types.js";
export { generateOpaqueSecret, MAX_OAUTH_STATE_LENGTH, sha256Hex } from "./store_types.js";

const DEFAULT_MAX_DCR_CLIENTS = 500;
const DEFAULT_MAX_CIMD_CLIENTS = 500;
const DEFAULT_ACCESS_TTL_MS = 60 * 60 * 1_000;
const DEFAULT_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
const DEFAULT_CODE_TTL_MS = 5 * 60 * 1_000;
const DEFAULT_SESSION_TTL_MS = 10 * 60 * 1_000;

/**
 * SQLite-backed OAuth 2.1 store using Node.js 26 built-in `node:sqlite`.
 * Persists only SHA-256 hex digests for tokens, authorization codes, nonces, and cookies.
 */
export class OAuthStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly maxDcrClients: number;
  private readonly maxCimdClients: number;
  private readonly ttls: TokenStoreTtls;
  private readonly upstreamSessionTtlMs: number;
  private closed = false;

  constructor(options: OAuthStoreOptions) {
    this.maxDcrClients = Math.max(1, Math.trunc(options.maxDcrClients ?? DEFAULT_MAX_DCR_CLIENTS));
    this.maxCimdClients = Math.max(
      1,
      Math.trunc(options.maxCimdClients ?? DEFAULT_MAX_CIMD_CLIENTS),
    );
    this.ttls = {
      accessTokenTtlMs: Math.max(
        1_000,
        Math.trunc(options.accessTokenTtlMs ?? DEFAULT_ACCESS_TTL_MS),
      ),
      refreshTokenTtlMs: Math.max(
        1_000,
        Math.trunc(options.refreshTokenTtlMs ?? DEFAULT_REFRESH_TTL_MS),
      ),
      authCodeTtlMs: Math.max(1_000, Math.trunc(options.authCodeTtlMs ?? DEFAULT_CODE_TTL_MS)),
    };
    this.upstreamSessionTtlMs = Math.max(
      1_000,
      Math.trunc(options.upstreamSessionTtlMs ?? DEFAULT_SESSION_TTL_MS),
    );

    if (options.dbPath === ":memory:") {
      this.dbPath = ":memory:";
      this.db = new DatabaseSync(":memory:");
    } else {
      fs.mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(options.dataDir, 0o700);
      } catch {
        // Non-POSIX filesystems ignore chmod bits.
      }
      this.dbPath = options.dbPath ?? path.join(options.dataDir, "oauth.sqlite");
      this.db = new DatabaseSync(this.dbPath);
      try {
        fs.chmodSync(this.dbPath, 0o600);
      } catch {
        // Non-POSIX filesystems ignore chmod bits.
      }
    }
    this.db.exec(OAUTH_SQLITE_SCHEMA);
    this.ensureIdentityKeysColumn("oauth_codes");
    this.ensureIdentityKeysColumn("oauth_tokens");
  }

  private ensureIdentityKeysColumn(tableName: "oauth_codes" | "oauth_tokens"): void {
    const columns = this.db.prepare(`PRAGMA table_info(${tableName})`).all();
    const hasColumn = columns.some((row) => colString(row, "name") === "identity_keys_json");
    if (!hasColumn) {
      this.db.exec(
        `ALTER TABLE ${tableName} ADD COLUMN identity_keys_json TEXT NOT NULL DEFAULT '[]'`,
      );
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }

  registerDcrClient(input: {
    readonly clientName: string;
    readonly redirectUris: readonly string[];
    readonly tokenEndpointAuthMethod?: string | undefined;
    readonly nowMs?: number | undefined;
  }): OAuthClientRecord {
    const now = input.nowMs ?? Date.now();
    const clientId = `dcr_${crypto.randomBytes(18).toString("base64url")}`;
    const authMethod = input.tokenEndpointAuthMethod ?? "none";
    const urisJson = JSON.stringify([...input.redirectUris]);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO oauth_clients
            (client_id, kind, client_name, redirect_uris_json, token_endpoint_auth_method, created_at, last_used_at, expires_at)
           VALUES (?, 'dcr', ?, ?, ?, ?, ?, NULL)`,
        )
        .run(clientId, input.clientName, urisJson, authMethod, now, now);

      const countRow = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM oauth_clients WHERE kind = 'dcr'")
        .get();
      const overflow =
        (countRow !== undefined ? colNumber(countRow, "cnt") : 0) - this.maxDcrClients;
      if (overflow > 0) {
        this.db
          .prepare(
            `DELETE FROM oauth_clients WHERE client_id IN (
               SELECT client_id FROM oauth_clients WHERE kind = 'dcr'
               ORDER BY last_used_at ASC, created_at ASC LIMIT ?
             )`,
          )
          .run(overflow);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return {
      clientId,
      kind: "dcr",
      clientName: input.clientName,
      redirectUris: [...input.redirectUris],
      tokenEndpointAuthMethod: authMethod,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: null,
    };
  }

  upsertCimdClient(input: {
    readonly clientId: string;
    readonly clientName: string;
    readonly redirectUris: readonly string[];
    readonly tokenEndpointAuthMethod?: string | undefined;
    readonly ttlMs: number;
    readonly nowMs?: number | undefined;
  }): OAuthClientRecord {
    const now = input.nowMs ?? Date.now();
    const expiresAt = now + Math.max(1_000, Math.trunc(input.ttlMs));
    const authMethod = input.tokenEndpointAuthMethod ?? "none";

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "DELETE FROM oauth_clients WHERE kind = 'cimd' AND expires_at IS NOT NULL AND expires_at <= ?",
        )
        .run(now);
      this.db
        .prepare(
          `INSERT INTO oauth_clients
            (client_id, kind, client_name, redirect_uris_json, token_endpoint_auth_method, created_at, last_used_at, expires_at)
           VALUES (?, 'cimd', ?, ?, ?, ?, ?, ?)
           ON CONFLICT(client_id) DO UPDATE SET
             client_name = excluded.client_name,
             redirect_uris_json = excluded.redirect_uris_json,
             token_endpoint_auth_method = excluded.token_endpoint_auth_method,
             last_used_at = excluded.last_used_at,
             expires_at = excluded.expires_at`,
        )
        .run(
          input.clientId,
          input.clientName,
          JSON.stringify([...input.redirectUris]),
          authMethod,
          now,
          now,
          expiresAt,
        );
      const countRow = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM oauth_clients WHERE kind = 'cimd'")
        .get();
      const overflow =
        (countRow !== undefined ? colNumber(countRow, "cnt") : 0) - this.maxCimdClients;
      if (overflow > 0) {
        this.db
          .prepare(
            `DELETE FROM oauth_clients WHERE client_id IN (
               SELECT client_id FROM oauth_clients WHERE kind = 'cimd'
               ORDER BY last_used_at ASC, created_at ASC LIMIT ?
             )`,
          )
          .run(overflow);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return {
      clientId: input.clientId,
      kind: "cimd",
      clientName: input.clientName,
      redirectUris: [...input.redirectUris],
      tokenEndpointAuthMethod: authMethod,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
    };
  }

  getClient(clientId: string, nowMs: number = Date.now()): OAuthClientRecord | null {
    const row = this.db
      .prepare(
        `SELECT client_id, kind, client_name, redirect_uris_json, token_endpoint_auth_method,
                created_at, last_used_at, expires_at
         FROM oauth_clients WHERE client_id = ?`,
      )
      .get(clientId);
    if (row === undefined) {
      return null;
    }
    const expiresAt = colNullableNumber(row, "expires_at");
    if (expiresAt !== null && expiresAt <= nowMs) {
      this.db.prepare("DELETE FROM oauth_clients WHERE client_id = ?").run(clientId);
      return null;
    }
    this.db
      .prepare("UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?")
      .run(nowMs, clientId);
    return {
      clientId: colString(row, "client_id"),
      kind: colString(row, "kind") === "cimd" ? "cimd" : "dcr",
      clientName: colString(row, "client_name"),
      redirectUris: parseRedirectUrisJson(colString(row, "redirect_uris_json")),
      tokenEndpointAuthMethod: colString(row, "token_endpoint_auth_method"),
      createdAt: colNumber(row, "created_at"),
      lastUsedAt: nowMs,
      expiresAt,
    };
  }

  countDcrClients(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM oauth_clients WHERE kind = 'dcr'")
      .get();
    return row !== undefined ? colNumber(row, "cnt") : 0;
  }

  countCimdClients(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM oauth_clients WHERE kind = 'cimd'")
      .get();
    return row !== undefined ? colNumber(row, "cnt") : 0;
  }

  createUpstreamSession(input: CreateUpstreamSessionInput): {
    readonly nonce: string;
    readonly cookieToken: string;
    readonly expiresAt: number;
  } {
    const now = input.nowMs ?? Date.now();
    this.pruneExpired(now);
    const nonce = generateOpaqueSecret(32);
    const cookieToken = generateOpaqueSecret(32);
    const expiresAt = now + Math.max(1_000, Math.trunc(input.ttlMs ?? this.upstreamSessionTtlMs));
    this.db
      .prepare(
        `INSERT INTO upstream_sessions
          (nonce_hash, cookie_hash, provider, client_id, redirect_uri, code_challenge,
           code_challenge_method, resource, scope, state, pkce_verifier, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sha256Hex(nonce),
        sha256Hex(cookieToken),
        input.provider,
        input.clientId,
        input.redirectUri,
        input.codeChallenge,
        input.codeChallengeMethod,
        input.resource,
        input.scope,
        input.state,
        input.pkceVerifier ?? null,
        now,
        expiresAt,
      );
    return { nonce, cookieToken, expiresAt };
  }

  updateUpstreamSessionProvider(
    nonce: string,
    cookieToken: string,
    provider: string,
    pkceVerifier: string | null,
    nowMs: number = Date.now(),
  ): UpstreamSessionRecord | null {
    const nonceHash = sha256Hex(nonce);
    const cookieHash = sha256Hex(cookieToken);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT * FROM upstream_sessions WHERE nonce_hash = ?")
        .get(nonceHash);
      if (
        row === undefined ||
        colNumber(row, "expires_at") <= nowMs ||
        !timingSafeUtf8Equal(colString(row, "cookie_hash"), cookieHash)
      ) {
        this.db.exec("ROLLBACK");
        return null;
      }
      this.db
        .prepare(
          "UPDATE upstream_sessions SET provider = ?, pkce_verifier = ? WHERE nonce_hash = ?",
        )
        .run(provider, pkceVerifier, nonceHash);
      this.db.exec("COMMIT");
      return {
        provider,
        clientId: colString(row, "client_id"),
        redirectUri: colString(row, "redirect_uri"),
        codeChallenge: colString(row, "code_challenge"),
        codeChallengeMethod: colString(row, "code_challenge_method"),
        resource: colString(row, "resource"),
        scope: colString(row, "scope"),
        state: colString(row, "state"),
        pkceVerifier,
        createdAt: colNumber(row, "created_at"),
        expiresAt: colNumber(row, "expires_at"),
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  consumeUpstreamSession(
    nonce: string,
    cookieToken: string,
    expectedProvider: string,
    nowMs: number = Date.now(),
  ): UpstreamSessionRecord | null {
    const nonceHash = sha256Hex(nonce);
    const cookieHash = sha256Hex(cookieToken);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT * FROM upstream_sessions WHERE nonce_hash = ?")
        .get(nonceHash);
      if (
        row === undefined ||
        colNumber(row, "expires_at") <= nowMs ||
        colString(row, "provider") !== expectedProvider ||
        !timingSafeUtf8Equal(colString(row, "cookie_hash"), cookieHash)
      ) {
        this.db.exec("ROLLBACK");
        return null;
      }
      this.db.prepare("DELETE FROM upstream_sessions WHERE nonce_hash = ?").run(nonceHash);
      this.db.exec("COMMIT");
      return {
        provider: expectedProvider,
        clientId: colString(row, "client_id"),
        redirectUri: colString(row, "redirect_uri"),
        codeChallenge: colString(row, "code_challenge"),
        codeChallengeMethod: colString(row, "code_challenge_method"),
        resource: colString(row, "resource"),
        scope: colString(row, "scope"),
        state: colString(row, "state"),
        pkceVerifier: colNullableString(row, "pkce_verifier"),
        createdAt: colNumber(row, "created_at"),
        expiresAt: colNumber(row, "expires_at"),
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  createAuthorizationCode(input: {
    readonly userId: string;
    readonly identityKeys?: readonly string[] | undefined;
    readonly clientId: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly codeChallengeMethod: string;
    readonly resource: string;
    readonly scope: string;
    readonly nowMs?: number | undefined;
  }): string {
    return createAuthorizationCodeInDb(this.db, this.ttls, input);
  }

  consumeAuthorizationCode(
    code: string,
    nowMs: number = Date.now(),
  ): AuthorizationCodeRecord | null {
    return consumeAuthorizationCodeInDb(this.db, code, nowMs);
  }

  issueTokenPair(input: {
    readonly userId: string;
    readonly identityKeys?: readonly string[] | undefined;
    readonly clientId: string;
    readonly resource: string;
    readonly scope: string;
    readonly familyId?: string | undefined;
    readonly nowMs?: number | undefined;
  }): IssuedTokenPair {
    this.pruneExpired(input.nowMs ?? Date.now());
    return issueTokenPairInDb(this.db, this.ttls, input);
  }

  verifyAccessToken(
    rawToken: string,
    expectedResource: string,
    nowMs: number = Date.now(),
  ): VerifiedAccessToken | null {
    return verifyAccessTokenInDb(this.db, rawToken, expectedResource, nowMs);
  }

  rotateRefreshToken(
    rawRefreshToken: string,
    clientId: string,
    expectedResource: string | undefined,
    nowMs: number = Date.now(),
    isUserAllowed?: ((identityKeys: readonly string[]) => boolean) | undefined,
  ): RefreshRotationResult {
    return rotateRefreshTokenInDb(
      this.db,
      this.ttls,
      rawRefreshToken,
      clientId,
      expectedResource,
      nowMs,
      isUserAllowed,
    );
  }

  revokeToken(rawToken: string, nowMs: number = Date.now()): boolean {
    return revokeTokenInDb(this.db, rawToken, nowMs);
  }

  pruneExpired(nowMs: number = Date.now()): void {
    this.db.prepare("DELETE FROM upstream_sessions WHERE expires_at <= ?").run(nowMs);
    this.db
      .prepare("DELETE FROM oauth_codes WHERE expires_at <= ? OR consumed_at IS NOT NULL")
      .run(nowMs);
    this.db
      .prepare("DELETE FROM oauth_clients WHERE expires_at IS NOT NULL AND expires_at <= ?")
      .run(nowMs);
    this.db.prepare("DELETE FROM oauth_tokens WHERE expires_at <= ?").run(nowMs);
  }
}
