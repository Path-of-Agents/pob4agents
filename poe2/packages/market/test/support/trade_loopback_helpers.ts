// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createNetHttpClient } from "@pob4agents/platform";
import type { Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import { createTrade2AuthProvider } from "../../src/trade/live/auth_guard.js";
import { GGGRateLimiter } from "../../src/trade/live/rate_limiter.js";
import { createTrade2Client, type Trade2Client } from "../../src/trade/live/trade2_client.js";
import { lockSecurableQuery } from "../../src/trade/securable.js";

export const LINE_BREAK_RE = /[\r\n\u2028\u2029]/;

export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function withLoopbackServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

export function makeQuery(): Trade2QueryBody {
  return lockSecurableQuery({ query: { status: { option: "securable" }, stats: [] } });
}

export function makeHeavyWeightQuery(filterCount = 15): Trade2QueryBody {
  return lockSecurableQuery({
    query: {
      status: { option: "securable" },
      stats: [
        {
          type: "weight",
          filters: Array.from({ length: filterCount }, (_, idx) => ({
            id: `explicit.stat_${1000001 + idx}`,
            value: { weight: 20 - idx },
          })),
        },
      ],
    },
    sort: { "statgroup.0": "desc" },
  });
}

export function makeListing(
  id: string,
  accountName: string,
  priceAmount = 15,
): Record<string, unknown> {
  return {
    id,
    listing: {
      account: { name: accountName },
      price: { amount: priceAmount, currency: "exalted" },
    },
    item: { name: `Ring ${id}`, typeLine: "Ruby Ring", ilvl: 82 },
  };
}

export function makeTradeClient(
  tmpDir: string,
  baseUrl: string,
  env: NodeJS.ProcessEnv,
  realm: Trade2Realm = "intl",
): Trade2Client {
  return createTrade2Client({
    authProvider: createTrade2AuthProvider({
      env,
      secretsPath: null,
      ...(realm !== "cn" ? { testLoopbackBaseUrls: { [realm]: baseUrl } } : {}),
    }),
    httpClient: createNetHttpClient({ cacheDir: tmpDir }),
    rateLimiterFactory: (r) =>
      new GGGRateLimiter(r, { cacheDir: tmpDir, disableDiskPersistence: true }),
  });
}

export function hasExpiryWarning(warnings: readonly string[]): boolean {
  return warnings.some(
    (w) =>
      w.includes("POB2_POESESSID") ||
      w.includes("POB2_CN_POESESSID") ||
      w.toLowerCase().includes("expired"),
  );
}

export function hasRealmExpiryWarning(
  warnings: readonly string[],
  envVar: "POB2_POESESSID" | "POB2_CN_POESESSID",
): boolean {
  return warnings.some((w) => w.includes(envVar) && w.toLowerCase().includes("expired"));
}
