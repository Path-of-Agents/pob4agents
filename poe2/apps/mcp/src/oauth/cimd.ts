// SPDX-License-Identifier: GPL-3.0-only
import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import {
  createPinnedLookup,
  isPrivateOrBlockedIp,
  type PinnedDnsAddress,
} from "@pob4agents/importers";
import { z } from "zod";
import type { OAuthClientRecord, OAuthStore } from "./store.js";

export { isPrivateOrBlockedIp };

export type CimdErrorReason =
  | "invalid_client_id"
  | "ssrf_blocked"
  | "redirect_blocked"
  | "fetch_failed"
  | "too_large"
  | "invalid_metadata";

export class CimdError extends Error {
  readonly reason: CimdErrorReason;

  constructor(reason: CimdErrorReason, message: string) {
    super(message);
    this.name = "CimdError";
    this.reason = reason;
  }
}

export interface DnsAddressRecord {
  readonly address: string;
  readonly family: number;
}

export type DnsLookupAllFn = (hostname: string) => Promise<readonly DnsAddressRecord[]>;

export interface ResolveCimdClientOptions {
  readonly store?: OAuthStore | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly dnsLookup?: DnsLookupAllFn | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxBodyBytes?: number | undefined;
  readonly nowMs?: number | undefined;
}

const DEFAULT_CIMD_TIMEOUT_MS = 5_000;
const DEFAULT_CIMD_MAX_BYTES = 32 * 1024;
const MIN_CACHE_TTL_MS = 60 * 1_000;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1_000;
const MAX_CACHE_TTL_MS = 60 * 60 * 1_000;

const CIMD_DOC_SCHEMA = z.object({
  client_id: z.string().min(1),
  client_name: z.string().min(1).max(256).optional(),
  redirect_uris: z.array(z.string().min(1)).min(1).max(32),
  token_endpoint_auth_method: z.string().min(1).max(64).optional(),
});

/**
 * Check whether `clientId` conforms to MCP 2026-07-28 Client ID Metadata Document URL rules:
 * `https://` scheme, non-empty path (not just `/`), no userinfo, no fragment.
 */
export function isCimdClientId(clientId: string): boolean {
  if (!clientId.startsWith("https://")) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(clientId);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0 || parsed.hash.length > 0) {
    return false;
  }
  if (parsed.hostname.length === 0 || parsed.pathname === "/" || parsed.pathname.length === 0) {
    return false;
  }
  return true;
}

export function isValidOAuthRedirectUri(rawUri: string): boolean {
  if (rawUri.includes("*") || rawUri.length > 2_048) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    return false;
  }
  if (parsed.hash.length > 0) {
    return false;
  }
  if (parsed.protocol === "https:") {
    return parsed.hostname.length > 0;
  }
  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
  }
  return false;
}

function parseCacheTtlMs(cacheControl: string | null): number {
  if (cacheControl === null) {
    return DEFAULT_CACHE_TTL_MS;
  }
  const match = /\bmax-age\s*=\s*(\d+)\b/i.exec(cacheControl);
  if (match?.[1] === undefined) {
    return DEFAULT_CACHE_TTL_MS;
  }
  const seconds = Number.parseInt(match[1], 10);
  if (!Number.isFinite(seconds)) {
    return DEFAULT_CACHE_TTL_MS;
  }
  return Math.min(MAX_CACHE_TTL_MS, Math.max(MIN_CACHE_TTL_MS, seconds * 1_000));
}

async function readBoundedFetchText(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) {
        break;
      }
      total += step.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new CimdError("too_large", `CIMD metadata response exceeded ${maxBytes} byte limit.`);
      }
      chunks.push(step.value);
    }
  } catch (err) {
    if (err instanceof CimdError) {
      throw err;
    }
    await reader.cancel().catch(() => {});
    throw new CimdError("fetch_failed", "Failed reading CIMD metadata response stream.");
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

interface RawCimdHttpResult {
  readonly status: number;
  readonly cacheControl: string | null;
  readonly text: string;
}

/**
 * Fetch a CIMD document over HTTPS pinned directly to pre-validated IP addresses
 * (prevents DNS Rebinding TOCTOU while keeping original `Host` header and TLS SNI).
 */
function fetchCimdPinnedHttps(
  parsed: URL,
  pinnedAddresses: readonly PinnedDnsAddress[],
  timeoutMs: number,
  maxBodyBytes: number,
): Promise<RawCimdHttpResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: CimdError | null, value?: RawCimdHttpResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(deadline);
      if (err !== null) {
        reject(err);
      } else if (value !== undefined) {
        resolve(value);
      }
    };

    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
    const req = https.request(
      {
        protocol: "https:",
        hostname: bareHost,
        servername: net.isIP(bareHost) === 0 ? bareHost : undefined,
        port: parsed.port ? Number.parseInt(parsed.port, 10) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        headers: {
          Host: parsed.host,
          Accept: "application/json",
        },
        lookup: createPinnedLookup(pinnedAddresses),
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const ccRaw = res.headers["cache-control"];
        const cacheControl = typeof ccRaw === "string" ? ccRaw : null;

        if (status >= 300 && status < 400) {
          res.destroy();
          finish(new CimdError("redirect_blocked", "CIMD metadata endpoint must not redirect."));
          return;
        }
        if (status !== 200) {
          res.destroy();
          finish(new CimdError("fetch_failed", `CIMD metadata endpoint returned HTTP ${status}.`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
          total += buf.byteLength;
          if (total > maxBodyBytes) {
            res.destroy();
            finish(
              new CimdError(
                "too_large",
                `CIMD metadata response exceeded ${maxBodyBytes} byte limit.`,
              ),
            );
            return;
          }
          chunks.push(buf);
        });
        res.on("end", () => {
          finish(null, {
            status,
            cacheControl,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", () => {
          finish(new CimdError("fetch_failed", "Failed reading CIMD metadata response stream."));
        });
      },
    );

    const deadline = setTimeout(() => {
      req.destroy();
      finish(new CimdError("fetch_failed", "Timed out fetching CIMD client metadata document."));
    }, timeoutMs);

    req.on("timeout", () => {
      req.destroy();
      finish(new CimdError("fetch_failed", "Timed out fetching CIMD client metadata document."));
    });
    req.on("error", () => {
      finish(new CimdError("fetch_failed", "Failed to fetch CIMD client metadata document."));
    });
    req.end();
  });
}

async function fetchCimdWithInjectedFetch(
  fetchImpl: typeof fetch,
  clientId: string,
  timeoutMs: number,
  maxBodyBytes: number,
): Promise<RawCimdHttpResult> {
  let response: Response;
  try {
    response = await fetchImpl(clientId, {
      method: "GET",
      redirect: "manual",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new CimdError("fetch_failed", "Failed to fetch CIMD client metadata document.");
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    throw new CimdError("redirect_blocked", "CIMD metadata endpoint must not redirect.");
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new CimdError("fetch_failed", `CIMD metadata endpoint returned HTTP ${response.status}.`);
  }
  const text = await readBoundedFetchText(response, maxBodyBytes);
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    text,
  };
}

const defaultDnsLookup: DnsLookupAllFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family }));
};

function resolveDnsWithinBudget(
  dnsLookup: DnsLookupAllFn,
  hostname: string,
  budgetMs: number,
): Promise<readonly DnsAddressRecord[]> {
  if (budgetMs <= 0) {
    return Promise.reject(new CimdError("fetch_failed", "Timed out resolving CIMD hostname DNS."));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new CimdError("fetch_failed", "Timed out resolving CIMD hostname DNS."));
    }, budgetMs);
    timer.unref();

    dnsLookup(hostname).then(
      (records) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(records);
      },
      () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(new CimdError("ssrf_blocked", "CIMD hostname failed DNS resolution."));
      },
    );
  });
}

/**
 * Resolve and validate an MCP 2026-07-28 Client ID Metadata Document (CIMD)
 * with strict HTTPS, DNS SSRF blocking, pinned-IP TLS connection (no DNS Rebinding TOCTOU),
 * redirect blocking, end-to-end deadline (covering DNS + HTTPS), and size cap.
 */
export async function resolveCimdClient(
  clientId: string,
  options: ResolveCimdClientOptions = {},
): Promise<OAuthClientRecord> {
  const now = options.nowMs ?? Date.now();
  if (!isCimdClientId(clientId)) {
    throw new CimdError(
      "invalid_client_id",
      "CIMD client_id must be an https:// URL with a non-empty path and no userinfo or fragment.",
    );
  }
  const parsed = new URL(clientId);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = net.isIP(hostname);
  if (literalFamily !== 0 && isPrivateOrBlockedIp(hostname)) {
    throw new CimdError("ssrf_blocked", "CIMD host IP address is blocked by SSRF policy.");
  }

  const cached = options.store?.getClient(clientId, now) ?? null;
  if (cached !== null && cached.kind === "cimd") {
    return cached;
  }

  const timeoutMs = Math.max(50, Math.trunc(options.timeoutMs ?? DEFAULT_CIMD_TIMEOUT_MS));
  const maxBodyBytes = Math.max(1024, Math.trunc(options.maxBodyBytes ?? DEFAULT_CIMD_MAX_BYTES));
  const deadlineMs = performance.now() + timeoutMs;

  const pinnedAddresses: PinnedDnsAddress[] = [];
  if (literalFamily === 4 || literalFamily === 6) {
    pinnedAddresses.push({ address: hostname, family: literalFamily });
  } else {
    const dnsLookup = options.dnsLookup ?? defaultDnsLookup;
    const dnsBudgetMs = Math.floor(deadlineMs - performance.now());
    const resolved = await resolveDnsWithinBudget(dnsLookup, hostname, dnsBudgetMs);
    if (resolved.length === 0) {
      throw new CimdError("ssrf_blocked", "CIMD hostname failed DNS resolution.");
    }
    for (const addr of resolved) {
      if (isPrivateOrBlockedIp(addr.address)) {
        throw new CimdError("ssrf_blocked", "CIMD hostname resolved to a private or blocked IP.");
      }
      const fam = net.isIP(addr.address);
      if (fam === 4 || fam === 6) {
        pinnedAddresses.push({ address: addr.address, family: fam });
      }
    }
  }
  if (pinnedAddresses.length === 0) {
    throw new CimdError("ssrf_blocked", "CIMD hostname resolved to no usable public IP addresses.");
  }

  const remainingMs = Math.floor(deadlineMs - performance.now());
  if (remainingMs <= 0) {
    throw new CimdError("fetch_failed", "Timed out resolving CIMD client metadata document.");
  }

  const httpResult =
    options.fetchImpl !== undefined
      ? await fetchCimdWithInjectedFetch(options.fetchImpl, clientId, remainingMs, maxBodyBytes)
      : await fetchCimdPinnedHttps(parsed, pinnedAddresses, remainingMs, maxBodyBytes);

  let jsonBody: unknown;
  try {
    jsonBody = JSON.parse(httpResult.text);
  } catch {
    throw new CimdError("invalid_metadata", "CIMD metadata response is not valid JSON.");
  }

  const validated = CIMD_DOC_SCHEMA.safeParse(jsonBody);
  if (!validated.success) {
    throw new CimdError("invalid_metadata", "CIMD metadata document failed schema validation.");
  }
  const doc = validated.data;
  if (doc.client_id !== clientId) {
    throw new CimdError(
      "invalid_metadata",
      "CIMD metadata client_id does not match requested URL.",
    );
  }
  for (const uri of doc.redirect_uris) {
    if (!isValidOAuthRedirectUri(uri)) {
      throw new CimdError("invalid_metadata", "CIMD metadata contains an invalid redirect_uri.");
    }
  }

  const ttlMs = parseCacheTtlMs(httpResult.cacheControl);
  const clientName = doc.client_name ?? parsed.hostname;
  const tokenEndpointAuthMethod = doc.token_endpoint_auth_method ?? "none";

  if (options.store !== undefined) {
    return options.store.upsertCimdClient({
      clientId,
      clientName,
      redirectUris: doc.redirect_uris,
      tokenEndpointAuthMethod,
      ttlMs,
      nowMs: now,
    });
  }

  return {
    clientId,
    kind: "cimd",
    clientName,
    redirectUris: doc.redirect_uris,
    tokenEndpointAuthMethod,
    createdAt: now,
    lastUsedAt: now,
    expiresAt: now + ttlMs,
  };
}
