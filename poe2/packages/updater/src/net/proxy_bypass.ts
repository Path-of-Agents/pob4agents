// SPDX-License-Identifier: GPL-3.0-only
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/** Plain-HTTP loopback targets (local mirrors and test servers) never use a proxy. */
export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Whether `rawUrl` skips the proxy: loopback, or a `NO_PROXY` / `no_proxy` entry. */
export function shouldBypassProxy(
  rawUrl: string,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): boolean {
  if (isLoopbackUrl(rawUrl)) {
    return true;
  }
  // An empty NO_PROXY still lets no_proxy apply, as in curl.
  const noProxyRaw = (env.NO_PROXY?.trim() || env.no_proxy?.trim()) ?? "";
  if (noProxyRaw.length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  const hostPort = `${host}:${port}`;
  for (const rawEntry of noProxyRaw.split(",")) {
    const entry = rawEntry.trim().toLowerCase();
    if (entry.length === 0) {
      continue;
    }
    if (entry === "*" || entry === host || entry === hostPort) {
      return true;
    }
    const bare = entry.startsWith(".") ? entry.slice(1) : entry;
    if (bare.length > 0 && (host === bare || host.endsWith(`.${bare}`))) {
      return true;
    }
  }
  return false;
}
