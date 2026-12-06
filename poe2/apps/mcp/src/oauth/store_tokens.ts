// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type AuthorizationCodeRecord,
  colNullableNumber,
  colNullableString,
  colNumber,
  colString,
  generateOpaqueSecret,
  type IssuedTokenPair,
  normalizeIdentityKeys,
  parseIdentityKeysJson,
  type RefreshRotationResult,
  sha256Hex,
  splitOAuthScopes,
  type VerifiedAccessToken,
} from "./store_types.js";

export interface TokenStoreTtls {
  readonly accessTokenTtlMs: number;
  readonly refreshTokenTtlMs: number;
  readonly authCodeTtlMs: number;
}

function insertTokenRow(
  db: DatabaseSync,
  tokenHash: string,
  tokenType: "access" | "refresh",
  familyId: string,
  userId: string,
  identityKeysJson: string,
  clientId: string,
  resource: string,
  scope: string,
  createdAt: number,
  expiresAt: number,
): void {
  db.prepare(
    `INSERT INTO oauth_tokens
      (token_hash, token_type, family_id, user_id, identity_keys_json, client_id, resource, scope, created_at, expires_at, revoked_at, replaced_by_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
  ).run(
    tokenHash,
    tokenType,
    familyId,
    userId,
    identityKeysJson,
    clientId,
    resource,
    scope,
    createdAt,
    expiresAt,
  );
}

export function createAuthorizationCodeInDb(
  db: DatabaseSync,
  ttls: TokenStoreTtls,
  input: {
    readonly userId: string;
    readonly identityKeys?: readonly string[] | undefined;
    readonly clientId: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly codeChallengeMethod: string;
    readonly resource: string;
    readonly scope: string;
    readonly nowMs?: number | undefined;
  },
): string {
  const now = input.nowMs ?? Date.now();
  const code = generateOpaqueSecret(32);
  const identityKeysJson = JSON.stringify(normalizeIdentityKeys(input.userId, input.identityKeys));
  db.prepare(
    `INSERT INTO oauth_codes
      (code_hash, user_id, identity_keys_json, client_id, redirect_uri, code_challenge, code_challenge_method,
       resource, scope, created_at, expires_at, consumed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    sha256Hex(code),
    input.userId,
    identityKeysJson,
    input.clientId,
    input.redirectUri,
    input.codeChallenge,
    input.codeChallengeMethod,
    input.resource,
    input.scope,
    now,
    now + ttls.authCodeTtlMs,
  );
  return code;
}

export function consumeAuthorizationCodeInDb(
  db: DatabaseSync,
  code: string,
  nowMs: number,
): AuthorizationCodeRecord | null {
  const codeHash = sha256Hex(code);
  db.exec("BEGIN IMMEDIATE");
  try {
    const updated = db
      .prepare(
        `UPDATE oauth_codes SET consumed_at = ?
         WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?`,
      )
      .run(nowMs, codeHash, nowMs);
    if (Number(updated.changes) !== 1) {
      db.exec("ROLLBACK");
      return null;
    }
    const row = db
      .prepare(
        `SELECT user_id, identity_keys_json, client_id, redirect_uri, code_challenge, code_challenge_method,
                resource, scope, expires_at
         FROM oauth_codes WHERE code_hash = ?`,
      )
      .get(codeHash);
    db.exec("COMMIT");
    if (row === undefined) {
      return null;
    }
    const userId = colString(row, "user_id");
    return {
      userId,
      identityKeys: parseIdentityKeysJson(colString(row, "identity_keys_json"), userId),
      clientId: colString(row, "client_id"),
      redirectUri: colString(row, "redirect_uri"),
      codeChallenge: colString(row, "code_challenge"),
      codeChallengeMethod: colString(row, "code_challenge_method"),
      resource: colString(row, "resource"),
      scope: colString(row, "scope"),
      expiresAt: colNumber(row, "expires_at"),
    };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function issueTokenPairInDb(
  db: DatabaseSync,
  ttls: TokenStoreTtls,
  input: {
    readonly userId: string;
    readonly identityKeys?: readonly string[] | undefined;
    readonly clientId: string;
    readonly resource: string;
    readonly scope: string;
    readonly familyId?: string | undefined;
    readonly nowMs?: number | undefined;
  },
): IssuedTokenPair {
  const now = input.nowMs ?? Date.now();
  const familyId = input.familyId ?? `fam_${crypto.randomBytes(16).toString("base64url")}`;
  const accessToken = generateOpaqueSecret(32);
  const refreshToken = generateOpaqueSecret(32);
  const identityKeysJson = JSON.stringify(normalizeIdentityKeys(input.userId, input.identityKeys));

  db.exec("BEGIN IMMEDIATE");
  try {
    insertTokenRow(
      db,
      sha256Hex(accessToken),
      "access",
      familyId,
      input.userId,
      identityKeysJson,
      input.clientId,
      input.resource,
      input.scope,
      now,
      now + ttls.accessTokenTtlMs,
    );
    insertTokenRow(
      db,
      sha256Hex(refreshToken),
      "refresh",
      familyId,
      input.userId,
      identityKeysJson,
      input.clientId,
      input.resource,
      input.scope,
      now,
      now + ttls.refreshTokenTtlMs,
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return {
    accessToken,
    refreshToken,
    tokenType: "Bearer",
    expiresIn: Math.floor(ttls.accessTokenTtlMs / 1_000),
    scope: input.scope,
  };
}

export function verifyAccessTokenInDb(
  db: DatabaseSync,
  rawToken: string,
  expectedResource: string,
  nowMs: number,
): VerifiedAccessToken | null {
  if (rawToken.length === 0) {
    return null;
  }
  const row = db
    .prepare(
      `SELECT user_id, identity_keys_json, client_id, resource, scope, family_id, expires_at
       FROM oauth_tokens
       WHERE token_hash = ? AND token_type = 'access' AND revoked_at IS NULL AND expires_at > ?`,
    )
    .get(sha256Hex(rawToken), nowMs);
  if (row === undefined) {
    return null;
  }
  const resource = colString(row, "resource");
  if (resource !== expectedResource) {
    return null;
  }
  const userId = colString(row, "user_id");
  return {
    userId,
    identityKeys: parseIdentityKeysJson(colString(row, "identity_keys_json"), userId),
    clientId: colString(row, "client_id"),
    resource,
    scopes: splitOAuthScopes(colString(row, "scope")),
    familyId: colString(row, "family_id"),
    expiresAt: colNumber(row, "expires_at"),
  };
}

export function rotateRefreshTokenInDb(
  db: DatabaseSync,
  ttls: TokenStoreTtls,
  rawRefreshToken: string,
  clientId: string,
  expectedResource: string | undefined,
  nowMs: number,
  isUserAllowed?: ((identityKeys: readonly string[]) => boolean) | undefined,
): RefreshRotationResult {
  const oldHash = sha256Hex(rawRefreshToken);
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        `SELECT family_id, user_id, identity_keys_json, client_id, resource, scope, expires_at, revoked_at, replaced_by_hash
         FROM oauth_tokens WHERE token_hash = ? AND token_type = 'refresh'`,
      )
      .get(oldHash);
    if (row === undefined) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "invalid" };
    }
    const familyId = colString(row, "family_id");
    const resource = colString(row, "resource");
    if (colString(row, "client_id") !== clientId) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "client_mismatch" };
    }
    if (expectedResource !== undefined && resource !== expectedResource) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "resource_mismatch" };
    }
    if (
      colNullableString(row, "replaced_by_hash") !== null ||
      colNullableNumber(row, "revoked_at") !== null
    ) {
      db.prepare(
        "UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?",
      ).run(nowMs, familyId);
      db.exec("COMMIT");
      return { ok: false, reason: "reused_revoked_family" };
    }
    if (colNumber(row, "expires_at") <= nowMs) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "expired" };
    }

    const userId = colString(row, "user_id");
    const identityKeys = parseIdentityKeysJson(colString(row, "identity_keys_json"), userId);
    if (isUserAllowed !== undefined && !isUserAllowed(identityKeys)) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "user_not_allowed" };
    }
    const identityKeysJson = JSON.stringify(identityKeys);
    const scope = colString(row, "scope");
    const newAccess = generateOpaqueSecret(32);
    const newRefresh = generateOpaqueSecret(32);
    const newRefreshHash = sha256Hex(newRefresh);
    db.prepare(
      "UPDATE oauth_tokens SET revoked_at = ?, replaced_by_hash = ? WHERE token_hash = ?",
    ).run(nowMs, newRefreshHash, oldHash);
    insertTokenRow(
      db,
      sha256Hex(newAccess),
      "access",
      familyId,
      userId,
      identityKeysJson,
      clientId,
      resource,
      scope,
      nowMs,
      nowMs + ttls.accessTokenTtlMs,
    );
    insertTokenRow(
      db,
      newRefreshHash,
      "refresh",
      familyId,
      userId,
      identityKeysJson,
      clientId,
      resource,
      scope,
      nowMs,
      nowMs + ttls.refreshTokenTtlMs,
    );
    db.exec("COMMIT");
    return {
      ok: true,
      tokens: {
        accessToken: newAccess,
        refreshToken: newRefresh,
        tokenType: "Bearer",
        expiresIn: Math.floor(ttls.accessTokenTtlMs / 1_000),
        scope,
      },
    };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function revokeTokenInDb(db: DatabaseSync, rawToken: string, nowMs: number): boolean {
  if (rawToken.length === 0) {
    return false;
  }
  const tokenHash = sha256Hex(rawToken);
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare("SELECT token_type, family_id FROM oauth_tokens WHERE token_hash = ?")
      .get(tokenHash);
    if (row === undefined) {
      db.exec("ROLLBACK");
      return false;
    }
    if (colString(row, "token_type") === "refresh") {
      db.prepare(
        "UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?",
      ).run(nowMs, colString(row, "family_id"));
    } else {
      db.prepare(
        "UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ?",
      ).run(nowMs, tokenHash);
    }
    db.exec("COMMIT");
    return true;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
