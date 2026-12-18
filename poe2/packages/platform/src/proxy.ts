// SPDX-License-Identifier: GPL-3.0-only
import { EXIT_CODES, echoText, redactUrlCredentials } from "@pob4agents/core";
import { UpdateAppError } from "./errors.js";
import { HOST_PORT_RE, hasControlOrWhitespace, splitHttpSchemeAuthorityRest } from "./url_parts.js";

// Generic variables other tools share; only POB2_PROXY is pob2's own.
const SHARED_PROXY_ENV_VARS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
] as const;

const SOCKS_PROXY_RE = /^socks[45]?h?:\/\//i;

/**
 * The effective proxy: `proxy` (`--proxy`), then `POB2_PROXY`, then the first
 * shared variable that is not a socks URL. pob2 cannot speak SOCKS, and a
 * shell-wide socks `ALL_PROXY` is meant for other tools, so it is skipped;
 * an explicit socks proxy is returned and fails validation.
 */
export function resolveProxy(
  proxy?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string | null {
  if (proxy !== undefined && proxy !== null && proxy.trim().length > 0) {
    return proxy.trim();
  }
  const own = (env.POB2_PROXY ?? "").trim();
  if (own.length > 0) {
    return own;
  }
  for (const key of SHARED_PROXY_ENV_VARS) {
    const val = (env[key] ?? "").trim();
    if (val.length > 0 && !SOCKS_PROXY_RE.test(val)) {
      return val;
    }
  }
  return null;
}

export function validateProxyUrl(proxy: string): string {
  const cleaned = proxy.trim();
  const safe = echoText(redactUrlCredentials(cleaned));
  if (cleaned.length === 0 || hasControlOrWhitespace(cleaned)) {
    throw new UpdateAppError(
      "POE2-INVALID-ARGS",
      `Invalid proxy URL '${safe}': must not be empty or contain whitespace/control characters.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
      "POE2-INVALID-ARGS",
    );
  }
  if (SOCKS_PROXY_RE.test(cleaned)) {
    throw new UpdateAppError(
      "POE2-INVALID-ARGS",
      `Unsupported proxy URL '${safe}': pob2 supports http:// and https:// proxies only. Set POB2_PROXY or --proxy to an HTTP proxy, or unset it to go direct.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
      "POE2-INVALID-ARGS",
    );
  }
  const urlParts = splitHttpSchemeAuthorityRest(cleaned);
  if (urlParts === null) {
    throw new UpdateAppError(
      "POE2-INVALID-ARGS",
      `Invalid proxy URL '${safe}': expected an http:// or https:// scheme with host.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
      "POE2-INVALID-ARGS",
    );
  }
  const { authority } = urlParts;
  const atIdx = authority.lastIndexOf("@");
  if (atIdx >= 0) {
    try {
      // Node decodes the credentials when it builds the proxy agent; fail here instead.
      decodeURIComponent(authority.slice(0, atIdx));
    } catch {
      throw new UpdateAppError(
        "POE2-INVALID-ARGS",
        `Invalid proxy URL '${safe}': the user name or password is not valid percent-encoding (write '%' as '%25').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
        "POE2-INVALID-ARGS",
      );
    }
  }
  const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
  const hpMatch = HOST_PORT_RE.exec(hostPort);
  if (hpMatch === null || !hpMatch[1]) {
    throw new UpdateAppError(
      "POE2-INVALID-ARGS",
      `Invalid proxy URL '${safe}': missing host.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
      "POE2-INVALID-ARGS",
    );
  }
  const portStr = hpMatch[2];
  if (portStr !== undefined) {
    if (!/^\d+$/.test(portStr)) {
      throw new UpdateAppError(
        "POE2-INVALID-ARGS",
        `Invalid proxy URL '${safe}': invalid port.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
        "POE2-INVALID-ARGS",
      );
    }
    const portNum = Number.parseInt(portStr, 10);
    if (portNum < 1 || portNum > 65535) {
      throw new UpdateAppError(
        "POE2-INVALID-ARGS",
        `Invalid proxy URL '${safe}': port out of range (1..65535).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
        "POE2-INVALID-ARGS",
      );
    }
  }
  return cleaned;
}
