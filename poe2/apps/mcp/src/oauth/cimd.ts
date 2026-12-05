// SPDX-License-Identifier: GPL-3.0-only
import dns from "node:dns/promises";
import net from "node:net";
import { z } from "zod";
import type { OAuthClientRecord, OAuthStore } from "./store.js";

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

function parseIpv4Octets(ip: string): readonly [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  const [a, b, c, d] = nums;
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return null;
  }
  return [a, b, c, d];
}

function isBlockedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (octets === null) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true; // CGNAT 100.64.0.0/10
  }
  if (a === 169 && b === 254) {
    return true; // Link-local & cloud metadata 169.254.0.0/16
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true; // Private 172.16.0.0/12
  }
  if (a === 192 && b === 168) {
    return true; // Private 192.168.0.0/16
  }
  if (a === 192 && b === 0 && octets[2] === 0) {
    return true; // IETF protocol assignments 192.0.0.0/24
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return true; // Benchmarking 198.18.0.0/15
  }
  if (a >= 224) {
    return true; // Multicast & reserved 224.0.0.0/4+
  }
  return false;
}

function expandIpv6ToWords(rawIp: string): readonly number[] | null {
  const zoneIdx = rawIp.indexOf("%");
  const clean = (zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp).toLowerCase();
  if (clean.includes(".")) {
    const lastColon = clean.lastIndexOf(":");
    if (lastColon < 0) {
      return null;
    }
    const ipv4 = parseIpv4Octets(clean.slice(lastColon + 1));
    if (ipv4 === null) {
      return null;
    }
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    return expandIpv6ToWords(`${clean.slice(0, lastColon)}:${hi}:${lo}`);
  }
  const halves = clean.split("::");
  if (halves.length > 2) {
    return null;
  }
  const parseSide = (side: string): number[] | null => {
    if (side.length === 0) {
      return [];
    }
    const parts = side.split(":");
    const words: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return null;
      }
      words.push(Number.parseInt(part, 16));
    }
    return words;
  };
  const left = parseSide(halves[0] ?? "");
  const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];
  if (left === null || right === null) {
    return null;
  }
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(ip: string): boolean {
  const words = expandIpv6ToWords(ip);
  if (words === null || words.length !== 8) {
    return true;
  }
  const w0 = words[0] ?? 0;
  const w5 = words[5] ?? 0;
  const w6 = words[6] ?? 0;
  const w7 = words[7] ?? 0;
  const firstSixZero =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0;

  if (firstSixZero && w6 === 0 && (w7 === 0 || w7 === 1)) {
    return true; // :: (unspecified) and ::1 (loopback)
  }
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    w5 === 0xffff
  ) {
    // IPv4-mapped IPv6 ::ffff:a.b.c.d
    const ipv4 = `${(w6 >> 8) & 0xff}.${w6 & 0xff}.${(w7 >> 8) & 0xff}.${w7 & 0xff}`;
    return isBlockedIpv4(ipv4);
  }
  if ((w0 & 0xfe00) === 0xfc00) {
    return true; // ULA fc00::/7
  }
  if ((w0 & 0xffc0) === 0xfe80) {
    return true; // Link-local fe80::/10
  }
  if ((w0 & 0xff00) === 0xff00) {
    return true; // Multicast ff00::/8
  }
  if (w0 === 0x0064 && words[1] === 0xff9b && words[2] === 0 && words[3] === 0) {
    return true; // NAT64 well-known prefix 64:ff9b::/96
  }
  return false;
}

/**
 * Returns `true` if `ip` is loopback, private, link-local/cloud metadata, CGNAT,
 * multicast, unspecified, or unparseable.
 */
export function isPrivateOrBlockedIp(ip: string): boolean {
  const trimmed = ip.trim().replace(/^\[|\]$/g, "");
  const kind = net.isIP(trimmed);
  if (kind === 4) {
    return isBlockedIpv4(trimmed);
  }
  if (kind === 6) {
    return isBlockedIpv6(trimmed);
  }
  return true;
}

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

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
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
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

const defaultDnsLookup: DnsLookupAllFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family }));
};

/**
 * Resolve and validate an MCP 2026-07-28 Client ID Metadata Document (CIMD)
 * with strict HTTPS, DNS SSRF blocking, redirect blocking, timeout, and size cap.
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
  if (net.isIP(hostname) !== 0 && isPrivateOrBlockedIp(hostname)) {
    throw new CimdError("ssrf_blocked", "CIMD host IP address is blocked by SSRF policy.");
  }

  const cached = options.store?.getClient(clientId, now) ?? null;
  if (cached !== null && cached.kind === "cimd") {
    return cached;
  }

  const dnsLookup = options.dnsLookup ?? defaultDnsLookup;
  const emptyRecords: readonly DnsAddressRecord[] = [];
  const resolved = await dnsLookup(hostname).catch(() => emptyRecords);
  if (resolved.length === 0) {
    throw new CimdError("ssrf_blocked", "CIMD hostname failed DNS resolution.");
  }
  for (const addr of resolved) {
    if (isPrivateOrBlockedIp(addr.address)) {
      throw new CimdError("ssrf_blocked", "CIMD hostname resolved to a private or blocked IP.");
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(500, Math.trunc(options.timeoutMs ?? DEFAULT_CIMD_TIMEOUT_MS));
  const maxBodyBytes = Math.max(1024, Math.trunc(options.maxBodyBytes ?? DEFAULT_CIMD_MAX_BYTES));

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
    throw new CimdError("redirect_blocked", "CIMD metadata endpoint must not redirect.");
  }
  if (response.status !== 200) {
    throw new CimdError("fetch_failed", `CIMD metadata endpoint returned HTTP ${response.status}.`);
  }

  const rawText = await readBoundedText(response, maxBodyBytes);
  let jsonBody: unknown;
  try {
    jsonBody = JSON.parse(rawText);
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

  const ttlMs = parseCacheTtlMs(response.headers.get("cache-control"));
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
