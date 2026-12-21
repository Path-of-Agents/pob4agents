// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  buildGggCxHourUrl,
  computeClosedHourTs,
  fetchOfficialCxPriceBook,
} from "../src/prices/cx_fetcher.js";
import { resolveCxCanonicalKey } from "../src/prices/cx_tables.js";
import {
  buildCxPriceBook,
  parsePoe2ScoutPayload,
  parsePoeNinjaExchangePayload,
} from "../src/prices/cx_valuation.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withLoopbackServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe("@pob4agents/market Official CDN CX Valuation", () => {
  it("computes GGG CDN CX valuation with MixedCase Metadata, anti-spike gating, thin floors, and 3-tier monotonicity", () => {
    assert.equal(
      resolveCxCanonicalKey("Metadata/Items/Currency/CurrencyRerollRare3"),
      "perfect_chaos_orb",
    );

    const snapshot = {
      markets: [
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyModValues",
            "Metadata/Items/Currency/CurrencyAddModToRare",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyModValues": 1000,
            "Metadata/Items/Currency/CurrencyAddModToRare": 400000,
          },
        },
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyRerollRare",
            "Metadata/Items/Currency/CurrencyAddModToRare",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyRerollRare": 5000,
            "Metadata/Items/Currency/CurrencyAddModToRare": 50000,
          },
        },
        // 1-trade thin spike for Perfect Chaos against Exalted (1 unit @ 1650 Ex -> rejected!)
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyRerollRare3",
            "Metadata/Items/Currency/CurrencyAddModToRare",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyRerollRare3": 1,
            "Metadata/Items/Currency/CurrencyAddModToRare": 1650,
          },
        },
        // Deep Divine book for Perfect Chaos (2536 units for 1268 Div -> 0.5 Div = 200 Ex)
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyRerollRare3",
            "Metadata/Items/Currency/CurrencyModValues",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyRerollRare3": 2536,
            "Metadata/Items/Currency/CurrencyModValues": 1268,
          },
        },
      ],
    };

    const scout = parsePoe2ScoutPayload(
      {
        items: [
          { text: "Omen of Whittling", currentPrice: 12, volume: 0.1 },
          { text: "Fracturing Orb", currentPrice: 8, volume: 0.05 },
        ],
      },
      400,
    );
    const ninja = parsePoeNinjaExchangePayload({
      core: { rates: { exalted: 400 } },
      items: [{ id: "vaal", name: "Vaal Orb" }],
      lines: [{ id: "vaal", primaryValue: 0.002, volumePrimaryValue: 5 }],
    });

    const book = buildCxPriceBook([snapshot], {
      league: "Fate of the Vaal",
      secondaryFeeds: [scout, ninja],
    });

    assert.equal(book.divineRateEx, 400);
    assert.equal(book.chaosRateEx, 10);
    assert.ok(
      Math.abs((book.pricesByKey.perfect_chaos_orb ?? 0) - 200) < 1,
      `Expected Perfect Chaos anchored to ~200 Ex, got ${book.pricesByKey.perfect_chaos_orb}`,
    );
    assert.ok((book.pricesByKey.omen_of_whittling ?? 0) >= 50);
    assert.ok((book.pricesByKey.fracturing_orb ?? 0) >= 50);
    assert.ok(
      (book.pricesByKey.exalted_orb ?? 0) <= (book.pricesByKey.chaos_orb ?? 0) &&
        (book.pricesByKey.chaos_orb ?? 0) <= (book.pricesByKey.divine_orb ?? 0),
    );
    assert.ok((book.pricesByKey.vaal_orb ?? 0) > 0);
  });

  it("aligns GGG CDN CX to sealed hours, rolls back on 404, caches hourly .json.gz, and falls back with [cx-stale]", async () => {
    const nowMs = Date.UTC(2026, 11, 1, 12, 1, 0);
    const closed = computeClosedHourTs(nowMs);
    assert.equal(closed, Date.UTC(2026, 11, 1, 11, 0, 0) / 1000);
    assert.ok(buildGggCxHourUrl(closed).endsWith(`/${closed}`));

    const tmp = makeTempDir("pob2-cx-");
    const requestedPaths: string[] = [];
    try {
      await withLoopbackServer(
        (req, res) => {
          const p = req.url ?? "";
          requestedPaths.push(p);
          if (p.endsWith(`/${closed}`)) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              markets: [
                {
                  league: "Standard",
                  market_pair: [
                    "Metadata/Items/Currency/CurrencyModValues",
                    "Metadata/Items/Currency/CurrencyAddModToRare",
                  ],
                  volume_traded: {
                    "Metadata/Items/Currency/CurrencyModValues": 100,
                    "Metadata/Items/Currency/CurrencyAddModToRare": 30000,
                  },
                },
              ],
            }),
          );
        },
        async (baseUrl) => {
          const book = await fetchOfficialCxPriceBook({
            league: "Standard",
            cacheDir: tmp,
            baseUrl: `${baseUrl}/api/currency-exchange/poe2`,
            windowHours: 2,
            nowMs,
          });
          assert.ok(requestedPaths.every((p) => /\/\d+$/.test(p)));
          assert.equal(book.divineRateEx, 300);
          assert.equal(book.stale, false);
          assert.equal(book.hoursAggregated.length, 2);

          const withinStaleWindowMs = nowMs + 2 * 3600 * 1000;
          const staleBook = await fetchOfficialCxPriceBook({
            league: "Standard",
            cacheDir: tmp,
            baseUrl: `${baseUrl}/api/currency-exchange/poe2`,
            client: createNetHttpClient({ cacheDir: tmp, offline: true }),
            windowHours: 2,
            nowMs: withinStaleWindowMs,
          });
          assert.equal(staleBook.stale, true);
          assert.equal(staleBook.divineRateEx, 300);
          assert.ok(staleBook.warnings.some((w) => w.includes("[cx-stale]")));

          // >3h old cached snapshots MUST be hard-rejected instead of serving stale prices.
          const tooOldMs = nowMs + 10 * 3600 * 1000;
          const rejectedBook = await fetchOfficialCxPriceBook({
            league: "Standard",
            cacheDir: tmp,
            baseUrl: `${baseUrl}/api/currency-exchange/poe2`,
            client: createNetHttpClient({ cacheDir: tmp, offline: true }),
            windowHours: 2,
            nowMs: tooOldMs,
          });
          assert.equal(rejectedBook.sourceSummary, "offline_baseline");
          assert.ok(rejectedBook.warnings.some((w) => w.includes("[cx-stale-rejected]")));
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
