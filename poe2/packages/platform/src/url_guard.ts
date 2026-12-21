// SPDX-License-Identifier: GPL-3.0-only
import type dnsTypes from "node:dns";
import net from "node:net";
import { AppError, EXIT_CODES, MAX_SHARE_XML_BYTES, redactSecrets } from "@pob4agents/core";
import type { HttpResponsePayload, NetHttpClient } from "./net_http.js";

export const MAX_URL_REDIRECTS = 5;

const BLOCKED_HOSTS: ReadonlySet<string> = new Set([
  "api.github.com",
  "localhost",
  "localhost.localdomain",
]);
const NUMERIC_IPV4_OBFUSCATION_RE = /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/i;

export interface PinnedDnsAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface UrlGuardOptions {
  readonly allowLoopbackForTest?: boolean | undefined;
  readonly resolveHost?: ((host: string) => Promise<readonly string[]>) | undefined;
}

function parseIpv4Octets(addr: string): readonly [number, number, number, number] | null {
  const parts = addr.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) {
      return null;
    }
    const n = Number.parseInt(p, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  const [a, b, c, d] = nums;
  return a !== undefined && b !== undefined && c !== undefined && d !== undefined
    ? [a, b, c, d]
    : null;
}

function isPublicIpv4(addr: string): boolean {
  const oct = parseIpv4Octets(addr);
  if (oct === null) {
    return false;
  }
  const [a, b, c] = oct;
  if (a === 0 || a === 10 || a === 127) {
    return false; // Unspecified, RFC1918 10/8, Loopback 127/8
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return false; // CGNAT 100.64.0.0/10
  }
  if (a === 169 && b === 254) {
    return false; // Link-local & cloud metadata 169.254.0.0/16
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return false; // RFC1918 172.16.0.0/12
  }
  if (a === 192 && b === 0 && c === 0) {
    return false; // IETF protocol assignments 192.0.0.0/24
  }
  if (a === 192 && b === 168) {
    return false; // RFC1918 192.168.0.0/16
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return false; // Benchmark range 198.18.0.0/15
  }
  if (a >= 224) {
    return false; // Multicast & reserved 224.0.0.0/4+
  }
  return true;
}

function expandIpv6ToWords(rawAddr: string): readonly number[] | null {
  const zoneIdx = rawAddr.indexOf("%");
  const clean = (zoneIdx >= 0 ? rawAddr.slice(0, zoneIdx) : rawAddr).toLowerCase();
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

function isPublicIpv6(rawAddr: string): boolean {
  const words = expandIpv6ToWords(rawAddr);
  if (words === null || words.length !== 8) {
    return false;
  }
  const w0 = words[0] ?? 0;
  const w1 = words[1] ?? 0;
  const w2 = words[2] ?? 0;
  const w3 = words[3] ?? 0;
  const w4 = words[4] ?? 0;
  const w5 = words[5] ?? 0;
  const w6 = words[6] ?? 0;
  const w7 = words[7] ?? 0;

  // ::/96 (unspecified ::, loopback ::1, deprecated IPv4-compatible ::a.b.c.d / ::7f00:1)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return false;
  }
  // ::ffff:0:0/96 (IPv4-mapped) & ::ffff:0:0:0/96 (SIIT IPv4-translated)
  const isV4Mapped = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff;
  const isV4Translated = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0;
  if (isV4Mapped || isV4Translated) {
    const ipv4 = `${(w6 >> 8) & 0xff}.${w6 & 0xff}.${(w7 >> 8) & 0xff}.${w7 & 0xff}`;
    return isPublicIpv4(ipv4);
  }
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (w0 === 0x0064 && w1 === 0xff9b && (w2 === 0 || w2 === 1)) {
    return false;
  }
  // Discard-only 100::/64
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) {
    return false;
  }
  // Teredo 2001:0000::/32 & Documentation 2001:db8::/32
  if (w0 === 0x2001 && (w1 === 0x0000 || w1 === 0x0db8)) {
    return false;
  }
  // 6to4 2002::/16 (embeds arbitrary IPv4 in w1:w2)
  if (w0 === 0x2002) {
    return false;
  }
  // ULA fc00::/7
  if ((w0 & 0xfe00) === 0xfc00) {
    return false;
  }
  // Link-local fe80::/10
  if ((w0 & 0xffc0) === 0xfe80) {
    return false;
  }
  // Multicast ff00::/8
  if ((w0 & 0xff00) === 0xff00) {
    return false;
  }
  return true;
}

/**
 * Authoritative single-source-of-truth public IP check used by both build URL SSRF guards
 * and OAuth 2.1 CIMD discovery.
 */
export function isPublicIpAddress(addr: string): boolean {
  const bare =
    addr
      .trim()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? "";
  const kind = net.isIP(bare);
  if (kind === 4) {
    return isPublicIpv4(bare);
  }
  if (kind === 6) {
    return isPublicIpv6(bare);
  }
  return false;
}

export function isPrivateOrBlockedIp(addr: string): boolean {
  return !isPublicIpAddress(addr);
}

/**
 * Build a Node `net.LookupFunction` pinned to pre-validated IP addresses so `https.request`
 * never performs a second DNS lookup (eliminates DNS Rebinding TOCTOU while keeping Host + TLS SNI).
 */
export function createPinnedLookup(addresses: readonly PinnedDnsAddress[]): net.LookupFunction {
  const list: dnsTypes.LookupAddress[] = addresses.map((entry) => ({
    address: entry.address,
    family: entry.family,
  }));
  return (_hostname, options, callback) => {
    const first = list[0];
    if (first === undefined) {
      const err: NodeJS.ErrnoException = new Error("No pinned IP addresses available.");
      err.code = "ENOTFOUND";
      callback(err, "");
      return;
    }
    if (options.all === true) {
      callback(null, list);
      return;
    }
    callback(null, first.address, first.family);
  };
}

function toPinnedAddress(addr: string): PinnedDnsAddress | null {
  const bare =
    addr
      .trim()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? "";
  const family = net.isIP(bare);
  if (family === 4 || family === 6) {
    return { address: bare, family };
  }
  return null;
}

async function defaultResolveHost(host: string): Promise<readonly string[]> {
  try {
    const dns = await import("node:dns/promises");
    const records = await dns.lookup(host, { all: true });
    return records.map((r) => r.address);
  } catch {
    return [];
  }
}

/**
 * Outbound anti-SSRF guard: public `https://` only (rejects loopback, RFC1918, link-local,
 * IPv6 tunneling/mapping/compatible bypasses, obfuscated numeric IPs, and embedded credentials)
 * unless `allowLoopbackForTest: true`. Returns the validated pinned IP addresses for connection binding.
 */
export async function checkPublicHttpsUrl(
  rawUrl: string,
  options: UrlGuardOptions = {},
): Promise<readonly PinnedDnsAddress[]> {
  const safe = redactSecrets(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': invalid URL.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const scheme = parsed.protocol.toLowerCase();
  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, "");

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': embedded URL credentials are not allowed.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (
    options.allowLoopbackForTest === true &&
    (scheme === "http:" || scheme === "https:") &&
    (bareHost === "127.0.0.1" || bareHost === "::1")
  ) {
    const pinned = toPinnedAddress(bareHost);
    return pinned !== null ? [pinned] : [];
  }

  if (scheme !== "https:" || bareHost.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': only public https:// share links are supported.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (
    BLOCKED_HOSTS.has(bareHost) ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local")
  ) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': host '${bareHost}' is not allowed.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const ipKind = net.isIP(bareHost);
  if (ipKind !== 0) {
    if (!isPublicIpAddress(bareHost)) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Refusing to fetch '${safe}': literal non-public IP '${bareHost}' is blocked (SSRF guard).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const pinned = toPinnedAddress(bareHost);
    return pinned !== null ? [pinned] : [];
  }

  if (NUMERIC_IPV4_OBFUSCATION_RE.test(bareHost)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': obfuscated numeric IP host '${bareHost}' is not allowed.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const resolver = options.resolveHost ?? defaultResolveHost;
  const resolved = await resolver(bareHost);
  if (resolved.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': host '${bareHost}' failed DNS resolution.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const pinned: PinnedDnsAddress[] = [];
  for (const addr of resolved) {
    if (!isPublicIpAddress(addr)) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Refusing to fetch '${safe}': host '${bareHost}' resolves to a private, loopback, link-local, or reserved address.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const entry = toPinnedAddress(addr);
    if (entry !== null) {
      pinned.push(entry);
    }
  }
  if (pinned.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to fetch '${safe}': host '${bareHost}' resolved to no valid IP addresses.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return pinned;
}

export function isBlockedFetchResponse(resp: HttpResponsePayload): boolean {
  const cfMitigated = resp.headers["cf-mitigated"];
  return (
    resp.status === 403 ||
    resp.status === 429 ||
    resp.status === 503 ||
    (cfMitigated !== undefined && cfMitigated.trim().length > 0)
  );
}

export async function fetchPublicHttps(
  client: NetHttpClient,
  url: string,
  options: UrlGuardOptions & {
    readonly timeoutMs?: number | undefined;
    readonly maxBytes?: number | undefined;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly validateRedirectUrl?: ((nextUrl: URL, fromUrl: URL) => void) | undefined;
  } = {},
): Promise<HttpResponsePayload> {
  const maxBytes = options.maxBytes ?? MAX_SHARE_XML_BYTES;
  let current = url;
  for (let hop = 0; hop <= MAX_URL_REDIRECTS; hop += 1) {
    const pinnedAddrs = await checkPublicHttpsUrl(current, options);
    const resp = await client.request({
      method: "GET",
      url: current,
      headers: options.headers,
      timeoutMs: options.timeoutMs,
      maxBytes,
      ...(pinnedAddrs.length > 0 ? { lookup: createPinnedLookup(pinnedAddrs) } : {}),
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = (resp.headers.location ?? "").trim();
      if (loc.length > 0) {
        const fromParsed = new URL(current);
        let nextParsed: URL;
        try {
          nextParsed = new URL(loc, fromParsed);
        } catch (cause) {
          throw new AppError(
            "POE2-IMPORT-ERROR",
            "ImportError",
            `Refusing to follow invalid redirect from '${redactSecrets(current)}'.`,
            { exitCode: EXIT_CODES.INVALID_ARGS, cause },
          );
        }
        options.validateRedirectUrl?.(nextParsed, fromParsed);
        current = nextParsed.toString();
        continue;
      }
    }
    return resp;
  }
  throw new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `Refusing to fetch '${redactSecrets(url)}': exceeded ${MAX_URL_REDIRECTS} redirects.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}
