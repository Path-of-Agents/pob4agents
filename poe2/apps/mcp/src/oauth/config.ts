// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  DEFAULT_MCP_MAX_DCR_CLIENTS,
  DEFAULT_MCP_RATE_LIMIT_DCR_PER_HOUR,
  DEFAULT_MCP_RATE_LIMIT_OAUTH_PER_MIN,
} from "../config.js";

export interface UpstreamProviderCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface OAuthServerConfig {
  readonly publicUrl: string;
  readonly issuer: string;
  readonly resource: string;
  readonly resourceMetadataUrl: string;
  readonly github: UpstreamProviderCredentials | undefined;
  readonly google: UpstreamProviderCredentials | undefined;
  readonly allowedUsers: readonly string[];
  readonly maxDcrClients: number;
  readonly rateLimitDcrPerHour: number;
  readonly rateLimitOAuthPerMin: number;
  readonly allowHttpLoopback: boolean;
}

export interface OAuthServerConfigOverrides {
  readonly publicUrl?: string | undefined;
  readonly github?: UpstreamProviderCredentials | undefined;
  readonly google?: UpstreamProviderCredentials | undefined;
  readonly allowedUsers?: readonly string[] | undefined;
  readonly maxDcrClients?: number | undefined;
  readonly rateLimitDcrPerHour?: number | undefined;
  readonly rateLimitOAuthPerMin?: number | undefined;
  readonly allowHttpLoopback?: boolean | undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

function isLoopbackHostname(hostname: string): boolean {
  const low = hostname.toLowerCase();
  return low === "127.0.0.1" || low === "localhost" || low === "::1" || low === "[::1]";
}

/**
 * Validate and normalize canonical `POB2_MCP_PUBLIC_URL` for OAuth 2.1 `issuer` and
 * RFC 9728 `resource`. Production strictly requires `https://`; `http://` is permitted
 * only for explicit loopback testing.
 */
export function validateOAuthPublicUrl(rawUrl: string, allowHttpLoopback: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "POB2_MCP_PUBLIC_URL must be a valid URL.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "POB2_MCP_PUBLIC_URL must not contain userinfo credentials.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "POB2_MCP_PUBLIC_URL must not contain query parameters or fragments.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (parsed.protocol === "https:") {
    return parsed.toString().replace(/\/+$/, "");
  }
  if (parsed.protocol === "http:" && allowHttpLoopback && isLoopbackHostname(parsed.hostname)) {
    return parsed.toString().replace(/\/+$/, "");
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    "POB2_MCP_PUBLIC_URL must use https:// in production (http:// is allowed only for explicit loopback tests).",
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function parseProviderCredentials(
  name: string,
  override: UpstreamProviderCredentials | undefined,
  envId: string | undefined,
  envSecret: string | undefined,
): UpstreamProviderCredentials | undefined {
  if (override !== undefined) {
    const clientId = override.clientId.trim();
    const clientSecret = override.clientSecret.trim();
    if (clientId.length === 0 || clientSecret.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `${name} OAuth requires both clientId and clientSecret.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return { clientId, clientSecret };
  }
  const clientId = nonEmpty(envId);
  const clientSecret = nonEmpty(envSecret);
  if (clientId === undefined && clientSecret === undefined) {
    return undefined;
  }
  if (clientId === undefined || clientSecret === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `${name} OAuth configuration is incomplete: both CLIENT_ID and CLIENT_SECRET are required.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return { clientId, clientSecret };
}

function parseAllowedUsers(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim().length === 0) {
    return [];
  }
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

function parseBoundedInt(
  override: number | undefined,
  envRaw: string | undefined,
  envName: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (override !== undefined) {
    if (!Number.isInteger(override) || override < min || override > max) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `${envName} must be an integer between ${min} and ${max}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return override;
  }
  if (envRaw === undefined || envRaw.trim().length === 0) {
    return fallback;
  }
  const trimmed = envRaw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Environment variable ${envName} must be an integer.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < min || value > max) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Environment variable ${envName} must be between ${min} and ${max}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return value;
}

/**
 * Load optional OAuth 2.1 configuration.
 * Returns `null` when neither GitHub nor Google upstream OAuth is configured.
 * Throws `POE2-INVALID-ARGS` if an upstream provider is configured without a valid `publicUrl`.
 */
export function loadOAuthServerConfig(
  overrides: OAuthServerConfigOverrides = {},
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): OAuthServerConfig | null {
  const github = parseProviderCredentials(
    "GitHub",
    overrides.github,
    env.POB2_MCP_GITHUB_CLIENT_ID,
    env.POB2_MCP_GITHUB_CLIENT_SECRET,
  );
  const google = parseProviderCredentials(
    "Google",
    overrides.google,
    env.POB2_MCP_GOOGLE_CLIENT_ID,
    env.POB2_MCP_GOOGLE_CLIENT_SECRET,
  );

  if (github === undefined && google === undefined) {
    return null;
  }

  const rawPublicUrl = nonEmpty(overrides.publicUrl) ?? nonEmpty(env.POB2_MCP_PUBLIC_URL);
  if (rawPublicUrl === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "POB2_MCP_PUBLIC_URL is required when GitHub or Google OAuth is enabled.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const allowHttpLoopback = overrides.allowHttpLoopback === true;
  const publicUrl = validateOAuthPublicUrl(rawPublicUrl, allowHttpLoopback);
  const allowedUsers =
    overrides.allowedUsers !== undefined
      ? overrides.allowedUsers.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0)
      : parseAllowedUsers(env.POB2_MCP_ALLOWED_USERS);

  return {
    publicUrl,
    issuer: publicUrl,
    resource: `${publicUrl}/mcp`,
    resourceMetadataUrl: `${publicUrl}/.well-known/oauth-protected-resource/mcp`,
    github,
    google,
    allowedUsers,
    maxDcrClients: parseBoundedInt(
      overrides.maxDcrClients,
      env.POB2_MCP_MAX_DCR_CLIENTS,
      "POB2_MCP_MAX_DCR_CLIENTS",
      DEFAULT_MCP_MAX_DCR_CLIENTS,
      1,
      50_000,
    ),
    rateLimitDcrPerHour: parseBoundedInt(
      overrides.rateLimitDcrPerHour,
      env.POB2_MCP_RATE_LIMIT_DCR_PER_HOUR,
      "POB2_MCP_RATE_LIMIT_DCR_PER_HOUR",
      DEFAULT_MCP_RATE_LIMIT_DCR_PER_HOUR,
      1,
      1_000,
    ),
    rateLimitOAuthPerMin: parseBoundedInt(
      overrides.rateLimitOAuthPerMin,
      env.POB2_MCP_RATE_LIMIT_OAUTH_PER_MIN,
      "POB2_MCP_RATE_LIMIT_OAUTH_PER_MIN",
      DEFAULT_MCP_RATE_LIMIT_OAUTH_PER_MIN,
      1,
      10_000,
    ),
    allowHttpLoopback,
  };
}
