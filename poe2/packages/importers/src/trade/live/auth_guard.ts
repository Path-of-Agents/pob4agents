// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  APP_DIR_NAME,
  AppError,
  EXIT_CODES,
  readOptionalString,
  redactSecrets,
  trimTrailingChars,
} from "@pob4agents/core";
import type {
  Trade2AuthContext,
  Trade2AuthTier,
  Trade2DegradedReason,
  Trade2Realm,
} from "@pob4agents/schema";
import { isRecord } from "../../shared/guards.js";
import { COMPLEXITY_BUDGET_AUTH, COMPLEXITY_BUDGET_GUEST } from "../complexity.js";
import { TRADE2_REALM_HOSTS } from "../securable.js";

/**
 * SINGLE-FILE EXIT BOUNDARY (`CONTRACT.md` §4.4):
 * - This is the ONLY module in `@pob4agents/importers` permitted to read
 *   `POB2_POESESSID`, `POB2_POE_COOKIE`, `POB2_CN_POESESSID`, `POB2_CN_TRADE_BASE_URL`,
 *   or restricted local `secrets.json`.
 * - Immediately purges `POB2_POESESSID`, `POB2_POE_COOKIE`, and `POB2_CN_POESESSID`
 *   from `process.env` after loading into closure-private memory so spawned LuaJIT
 *   workers and background daemons NEVER inherit session cookies.
 * - Upper layers ONLY observe `authTier: "auth" | "guest" | "none"` — NEVER raw cookies.
 * - Future removal of temporary INTL/TW `POB2_POESESSID` requires editing ONLY this file.
 */

export const TRADE2_SESSION_ENV_VARS = [
  "POB2_POESESSID",
  "POB2_POE_COOKIE",
  "POB2_CN_POESESSID",
] as const;

const OFFICIAL_HOST_WHITELIST: Readonly<Record<Trade2Realm, string>> = {
  intl: "www.pathofexile.com",
  tw: "pathofexile.tw",
  cn: "poe.game.qq.com",
};

const FORBIDDEN_CLI_COOKIE_FLAG_RE = /^--?(?:cookie|poesessid|cn-poesessid|session-cookie)(?:=|$)/i;

export interface Trade2AuthHeadersResolution {
  readonly ok: boolean;
  readonly authTier: Trade2AuthTier;
  readonly headers: Readonly<Record<string, string>>;
  readonly degradedReason?: Trade2DegradedReason | undefined;
  readonly errorMessage?: string | undefined;
}

/**
 * Pluggable single-file Trade2 auth abstraction.
 * Upper layers MUST consume ONLY this interface and NEVER read `POB2_*POESESSID*` directly.
 */
export interface Trade2AuthProvider {
  getAuthContext(realm: Trade2Realm): Trade2AuthContext;
  hasConfiguredSession(realm: Trade2Realm): boolean;
  getBaseUrl(realm: Trade2Realm): string;
  resolveRequestHeaders(realm: Trade2Realm, targetUrl: string): Trade2AuthHeadersResolution;
  markSessionExpired(realm: Trade2Realm): Trade2DegradedReason;
  getSessionExpiredNotice(realm: Trade2Realm): string;
  redact(text: string): string;
}

export interface CreateTrade2AuthProviderOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly secretsPath?: string | null | undefined;
  readonly purgeEnv?: boolean | undefined;
  readonly testLoopbackBaseUrls?: Readonly<Partial<Record<Trade2Realm, string>>> | undefined;
}

/**
 * Reject any CLI argv attempt to pass cookies/sessions (`CONTRACT.md` §4.4).
 */
export function assertNoCookieCliArgs(argv: readonly string[]): void {
  for (const arg of argv) {
    if (FORBIDDEN_CLI_COOKIE_FLAG_RE.test(arg.trim())) {
      throw new AppError(
        "POE2-COOKIE-LEAK-BLOCK",
        "SecurityBlock",
        "Passing session cookies via CLI arguments (--cookie / --poesessid) is permanently forbidden. Set POB2_POESESSID or POB2_CN_POESESSID in the local environment or restricted secrets.json.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
}

export function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    return (
      u.protocol === "http:" &&
      u.hostname === "127.0.0.1" &&
      u.username === "" &&
      u.password === "" &&
      u.port !== ""
    );
  } catch {
    return false;
  }
}

export function isAllowedRealmCookieTarget(
  realm: Trade2Realm,
  targetUrl: string,
  allowedLoopbackOrigin: string | null,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl.trim());
  } catch {
    return false;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return false;
  }
  const officialHost = OFFICIAL_HOST_WHITELIST[realm];
  if (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === officialHost &&
    parsed.port === ""
  ) {
    return true;
  }
  if (
    allowedLoopbackOrigin !== null &&
    isLoopbackHttpUrl(targetUrl) &&
    parsed.origin === allowedLoopbackOrigin
  ) {
    return true;
  }
  return false;
}

function normalizeCookieHeader(raw: string): {
  readonly header: string;
  readonly secretTokens: readonly string[];
} {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { header: "", secretTokens: [] };
  }
  const tokens = new Set<string>();
  const addToken = (val: string): void => {
    const clean = val.trim();
    if (clean.length >= 3) {
      tokens.add(clean);
    }
  };
  if (trimmed.includes("=")) {
    addToken(trimmed);
    const body = trimmed.replace(/^cookie\s*:\s*/i, "").trim();
    addToken(body);
    for (const part of body.split(";")) {
      const pair = part.trim();
      if (pair.length === 0) {
        continue;
      }
      addToken(pair);
      const eqIdx = pair.indexOf("=");
      if (eqIdx >= 0) {
        const rawVal = pair.slice(eqIdx + 1).trim();
        addToken(rawVal);
        if (
          rawVal.length >= 2 &&
          ((rawVal.startsWith('"') && rawVal.endsWith('"')) ||
            (rawVal.startsWith("'") && rawVal.endsWith("'")))
        ) {
          addToken(rawVal.slice(1, -1));
        }
      }
    }
    return { header: trimmed, secretTokens: [...tokens] };
  }
  const header = `POESESSID=${trimmed}`;
  addToken(header);
  addToken(trimmed);
  return { header, secretTokens: [...tokens] };
}

function defaultSecretsFilePath(): string {
  return path.join(os.homedir(), ".config", APP_DIR_NAME, "secrets.json");
}

function readRestrictedSecretsFile(secretsPath: string): {
  readonly intl?: string | undefined;
  readonly tw?: string | undefined;
  readonly cn?: string | undefined;
} {
  if (!fs.existsSync(secretsPath)) {
    return {};
  }
  try {
    const st = fs.statSync(secretsPath);
    if (!st.isFile()) {
      return {};
    }
    // On POSIX, refuse group/world-readable secrets files (`mode & 0o077 !== 0`).
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
      return {};
    }
    const parsed: unknown = JSON.parse(fs.readFileSync(secretsPath, "utf8"));
    if (!isRecord(parsed)) {
      return {};
    }
    const shared = readOptionalString(parsed, "poesessid")?.trim();
    return {
      intl: (readOptionalString(parsed, "intlPoesessid") ?? shared)?.trim() || undefined,
      tw: (readOptionalString(parsed, "twPoesessid") ?? shared)?.trim() || undefined,
      cn: readOptionalString(parsed, "cnPoesessid")?.trim() || undefined,
    };
  } catch {
    return {};
  }
}

export function dropTrade2SessionEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of TRADE2_SESSION_ENV_VARS) {
    delete env[key];
  }
}

/**
 * Create the single-file `Trade2AuthProvider`.
 * Immediately purges `POB2_POESESSID`, `POB2_POE_COOKIE`, and `POB2_CN_POESESSID` from `env`!
 */
export function createTrade2AuthProvider(
  options: CreateTrade2AuthProviderOptions = {},
): Trade2AuthProvider {
  const env = options.env ?? process.env;
  const secretsPath =
    options.secretsPath === undefined ? defaultSecretsFilePath() : options.secretsPath;
  const fileSecrets = secretsPath !== null ? readRestrictedSecretsFile(secretsPath) : {};

  // Read env credentials first, then immediately purge them from process.env!
  const rawFullCookie = (env.POB2_POE_COOKIE ?? "").trim();
  const rawIntlSess = (env.POB2_POESESSID ?? "").trim();
  const rawCnSess = (env.POB2_CN_POESESSID ?? "").trim();
  const rawCnBaseUrl = (env.POB2_CN_TRADE_BASE_URL ?? "").trim();

  if (options.purgeEnv !== false) {
    dropTrade2SessionEnv(env);
  }

  const privateHeaders = new Map<Trade2Realm, string>();
  const privateSecretTokenSet = new Set<string>();

  const registerSecretTokensOnly = (raw: string | undefined): void => {
    if (raw === undefined || raw.trim().length === 0) {
      return;
    }
    const norm = normalizeCookieHeader(raw);
    for (const token of norm.secretTokens) {
      privateSecretTokenSet.add(token);
    }
  };

  const registerCookie = (realm: Trade2Realm, raw: string | undefined): void => {
    if (raw === undefined || raw.trim().length === 0) {
      return;
    }
    const norm = normalizeCookieHeader(raw);
    if (norm.header.length > 0) {
      privateHeaders.set(realm, norm.header);
      for (const token of norm.secretTokens) {
        privateSecretTokenSet.add(token);
      }
    }
  };

  // INTL / TW (temporary & removable until GGG approves an official replacement)
  const intlSource = rawFullCookie || rawIntlSess || fileSecrets.intl;
  const twSource = rawFullCookie || rawIntlSess || fileSecrets.tw;
  registerCookie("intl", intlSource);
  registerCookie("tw", twSource);
  if (rawFullCookie.length > 0 && rawIntlSess.length > 0) {
    registerSecretTokensOnly(rawIntlSess);
  }

  // CN (long-term tiered support)
  const cnSource = rawCnSess || fileSecrets.cn;
  registerCookie("cn", cnSource);
  const privateSecretTokens = [...privateSecretTokenSet];

  // Resolve per-realm base URLs & validate CN loopback override
  const baseUrls: Record<Trade2Realm, string> = { ...TRADE2_REALM_HOSTS };
  const loopbackOrigins: Record<Trade2Realm, string | null> = {
    intl: null,
    tw: null,
    cn: null,
  };
  let cnBaseRejected = false;

  // Test-only explicit loopback URLs (strictly http://127.0.0.1:<port>)
  for (const r of ["intl", "tw", "cn"] as const) {
    const testUrl = options.testLoopbackBaseUrls?.[r]?.trim();
    if (testUrl !== undefined && testUrl.length > 0) {
      if (isLoopbackHttpUrl(testUrl)) {
        const origin = new URL(testUrl).origin;
        baseUrls[r] = origin;
        loopbackOrigins[r] = origin;
      } else if (r === "cn") {
        cnBaseRejected = true;
      }
    }
  }

  if (rawCnBaseUrl.length > 0) {
    if (isLoopbackHttpUrl(rawCnBaseUrl)) {
      const origin = new URL(rawCnBaseUrl).origin;
      baseUrls.cn = origin;
      loopbackOrigins.cn = origin;
    } else if (trimTrailingChars(rawCnBaseUrl, "/").toLowerCase() === TRADE2_REALM_HOSTS.cn) {
      baseUrls.cn = TRADE2_REALM_HOSTS.cn;
    } else {
      // Non-loopback POB2_CN_TRADE_BASE_URL MUST be rejected when CN cookie is set!
      cnBaseRejected = true;
    }
  }

  const expiredRealms = new Set<Trade2Realm>();

  const computeTier = (realm: Trade2Realm): Trade2AuthTier => {
    if (realm === "cn" && cnBaseRejected && privateHeaders.has("cn")) {
      return "none";
    }
    if (!expiredRealms.has(realm) && privateHeaders.has(realm)) {
      return "auth";
    }
    return realm === "cn" ? "none" : "guest";
  };

  const redact = (text: string): string => redactSecrets(text, privateSecretTokens);

  return {
    getAuthContext(realm: Trade2Realm): Trade2AuthContext {
      const authTier = computeTier(realm);
      const complexityBudget =
        authTier === "auth"
          ? COMPLEXITY_BUDGET_AUTH
          : authTier === "guest"
            ? COMPLEXITY_BUDGET_GUEST
            : 0;
      const degradedReason: Trade2DegradedReason | undefined =
        realm === "cn" && cnBaseRejected && privateHeaders.has("cn")
          ? "host_rejected"
          : expiredRealms.has(realm)
            ? realm === "cn"
              ? "cn_session_expired"
              : "intl_session_expired"
            : undefined;
      return {
        realm,
        authTier,
        complexityBudget,
        host: OFFICIAL_HOST_WHITELIST[realm],
        ...(degradedReason !== undefined ? { degradedReason } : {}),
      };
    },

    hasConfiguredSession(realm: Trade2Realm): boolean {
      return privateHeaders.has(realm);
    },

    getBaseUrl(realm: Trade2Realm): string {
      return baseUrls[realm];
    },

    resolveRequestHeaders(realm: Trade2Realm, targetUrl: string): Trade2AuthHeadersResolution {
      if (realm === "cn" && cnBaseRejected && privateHeaders.has("cn")) {
        return {
          ok: false,
          authTier: "none",
          headers: {},
          degradedReason: "host_rejected",
          errorMessage:
            "Blocked non-loopback POB2_CN_TRADE_BASE_URL while POB2_CN_POESESSID is set (strict host whitelist: poe.game.qq.com or http://127.0.0.1:<port>).",
        };
      }

      const tier = computeTier(realm);
      if (tier !== "auth") {
        return { ok: true, authTier: tier, headers: {} };
      }

      const cookieHeader = privateHeaders.get(realm);
      if (cookieHeader === undefined) {
        return { ok: true, authTier: realm === "cn" ? "none" : "guest", headers: {} };
      }

      if (!isAllowedRealmCookieTarget(realm, targetUrl, loopbackOrigins[realm])) {
        return {
          ok: false,
          authTier: realm === "cn" ? "none" : "guest",
          headers: {},
          degradedReason: "host_rejected",
          errorMessage: `Refused to send '${realm}' session cookie to non-whitelisted target '${redact(targetUrl)}'.`,
        };
      }

      return {
        ok: true,
        authTier: "auth",
        headers: { Cookie: cookieHeader },
      };
    },

    markSessionExpired(realm: Trade2Realm): Trade2DegradedReason {
      expiredRealms.add(realm);
      return realm === "cn" ? "cn_session_expired" : "intl_session_expired";
    },

    getSessionExpiredNotice(realm: Trade2Realm): string {
      if (realm === "cn") {
        return "Configured POB2_CN_POESESSID expired or was rejected by Trade2; downgraded to L0 shortlink mode. Refresh or unset local POB2_CN_POESESSID.";
      }
      return "Configured POB2_POESESSID expired or was rejected by Trade2; downgraded to Guest L1 + L0 shortlink mode. Refresh or unset local POB2_POESESSID.";
    },

    redact,
  };
}
