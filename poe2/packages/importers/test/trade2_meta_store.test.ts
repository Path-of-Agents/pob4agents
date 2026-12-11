// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  createNetHttpClient,
  type HttpRequestSpec,
  type HttpResponsePayload,
} from "../src/http/net_http.js";
import {
  loadTrade2MetaBundle,
  pickCurrentSoftcoreLeague,
  readTrade2RealmDocs,
  resolveTrade2MetaFixtureDir,
  TRADE2_META_TTL_MS,
} from "../src/trade/meta_store.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function jsonResp(status: number, body: unknown): HttpResponsePayload {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: Buffer.from(JSON.stringify(body), "utf8"),
  };
}

function makeLeaguesDoc(leagueName: string): Record<string, unknown> {
  return {
    result: [
      { id: leagueName, realm: "poe2", text: leagueName },
      { id: `HC ${leagueName}`, realm: "poe2", text: `HC ${leagueName}` },
      { id: "Standard", realm: "poe2", text: "Standard" },
    ],
  };
}

function makeItemsDoc(baseName: string): Record<string, unknown> {
  return {
    result: [{ id: "armour", label: "Armour", entries: [{ type: baseName }] }],
  };
}

function makeStatsDoc(statId: string, statText: string): Record<string, unknown> {
  return {
    result: [{ id: "explicit", label: "Explicit", entries: [{ id: statId, text: statText }] }],
  };
}

function writeHttpCacheEnvelope(
  cacheDir: string,
  cacheKey: string,
  payload: unknown,
  cachedAtMs: number,
): string {
  const httpDir = path.join(cacheDir, "http");
  fs.mkdirSync(httpDir, { recursive: true });
  const filePath = path.join(httpDir, `${cacheKey}.json`);
  fs.writeFileSync(filePath, JSON.stringify({ cachedAtMs, payload }), "utf8");
  return filePath;
}

describe("@pob4agents/importers Trade2 meta_store leagues no-disk-cache behavior", () => {
  it("fetches leagues live on every online load without reading or writing leagues disk cache while keeping 24h items/stats cache", async () => {
    const tmp = makeTempDir("pob2-meta-leagues-live-");
    const baseMs = 1_760_000_000_000;
    try {
      const counts = new Map<string, number>();
      let liveLeague = "Live League Alpha";
      const transport = async (req: HttpRequestSpec): Promise<HttpResponsePayload> => {
        const endpoint = new URL(req.url).pathname;
        counts.set(endpoint, (counts.get(endpoint) ?? 0) + 1);
        if (endpoint.endsWith("/leagues")) {
          return jsonResp(200, makeLeaguesDoc(liveLeague));
        }
        if (endpoint.endsWith("/items")) {
          return jsonResp(200, makeItemsDoc("Live Base Helmet"));
        }
        if (endpoint.endsWith("/stats")) {
          return jsonResp(200, makeStatsDoc("explicit.stat_live_life", "+# to maximum Life"));
        }
        return jsonResp(404, { error: "unexpected endpoint" });
      };

      const client = createNetHttpClient({ transport, cacheDir: tmp, offline: false });

      // Call 1 (cold cache): all 3 fetched live -> source="live", items/stats written, leagues NOT written.
      const first = await loadTrade2MetaBundle("intl", { client, cacheDir: tmp, nowMs: baseMs });
      assert.equal(first.source, "live");
      assert.equal(first.league, "Live League Alpha");
      assert.equal(first.statTextById.get("explicit.stat_live_life"), "+# to maximum Life");
      assert.equal(counts.get("/api/trade2/data/leagues"), 1);
      assert.equal(counts.get("/api/trade2/data/items"), 1);
      assert.equal(counts.get("/api/trade2/data/stats"), 1);

      const leaguesCacheFile = path.join(tmp, "http", "trade2_meta_intl_leagues.json");
      const itemsCacheFile = path.join(tmp, "http", "trade2_meta_intl_items.json");
      const statsCacheFile = path.join(tmp, "http", "trade2_meta_intl_stats.json");
      assert.equal(fs.existsSync(leaguesCacheFile), false);
      assert.equal(fs.existsSync(itemsCacheFile), true);
      assert.equal(fs.existsSync(statsCacheFile), true);

      // Call 2 (warm cache within 24h): leagues refetched live, items/stats hit cache -> source="cache".
      liveLeague = "Live League Beta";
      const second = await loadTrade2MetaBundle("intl", {
        client,
        cacheDir: tmp,
        nowMs: baseMs + 60_000,
      });
      assert.equal(second.source, "cache");
      assert.equal(second.league, "Live League Beta");
      assert.equal(counts.get("/api/trade2/data/leagues"), 2);
      assert.equal(counts.get("/api/trade2/data/items"), 1);
      assert.equal(counts.get("/api/trade2/data/stats"), 1);
      assert.equal(fs.existsSync(leaguesCacheFile), false);

      // Pre-seeded stale/legacy leagues cache file on disk must be completely ignored and left untouched.
      const legacyPayload = makeLeaguesDoc("Stale Disk League");
      writeHttpCacheEnvelope(tmp, "trade2_meta_intl_leagues", legacyPayload, baseMs + 120_000);
      const beforeLegacyRaw = fs.readFileSync(leaguesCacheFile, "utf8");

      liveLeague = "Live League Gamma";
      const third = await loadTrade2MetaBundle("intl", {
        client,
        cacheDir: tmp,
        nowMs: baseMs + 120_000,
      });
      assert.equal(third.source, "cache");
      assert.equal(third.league, "Live League Gamma");
      assert.equal(counts.get("/api/trade2/data/leagues"), 3);
      assert.equal(fs.readFileSync(leaguesCacheFile, "utf8"), beforeLegacyRaw);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports accurate source semantics for mixed fresh cache and stale_cache while keeping leagues live", async () => {
    const tmp = makeTempDir("pob2-meta-source-semantics-");
    const baseMs = 1_760_000_000_000;
    try {
      // Seed ONLY items cache (fresh); stats will be fetched live -> source="live".
      writeHttpCacheEnvelope(tmp, "trade2_meta_intl_items", makeItemsDoc("Cached Base"), baseMs);
      let itemsStatus = 200;
      const counts = new Map<string, number>();
      const transport = async (req: HttpRequestSpec): Promise<HttpResponsePayload> => {
        const endpoint = new URL(req.url).pathname;
        counts.set(endpoint, (counts.get(endpoint) ?? 0) + 1);
        if (endpoint.endsWith("/leagues")) {
          return jsonResp(200, makeLeaguesDoc("Fresh Live League"));
        }
        if (endpoint.endsWith("/items")) {
          return itemsStatus === 200
            ? jsonResp(200, makeItemsDoc("Refreshed Base"))
            : jsonResp(itemsStatus, { error: "upstream unavailable" });
        }
        if (endpoint.endsWith("/stats")) {
          return jsonResp(200, makeStatsDoc("explicit.stat_a", "+# to Dexterity"));
        }
        return jsonResp(404, {});
      };

      const client = createNetHttpClient({ transport, cacheDir: tmp, offline: false });

      const mixed = await loadTrade2MetaBundle("intl", { client, cacheDir: tmp, nowMs: baseMs });
      assert.equal(mixed.source, "live");
      assert.equal(mixed.league, "Fresh Live League");
      assert.equal(counts.get("/api/trade2/data/items"), undefined);
      assert.equal(counts.get("/api/trade2/data/stats"), 1);

      // Advance past 24h TTL and return HTTP 503 for items -> items uses stale cache -> source="stale_cache".
      itemsStatus = 503;
      const stale = await loadTrade2MetaBundle("intl", {
        client,
        cacheDir: tmp,
        nowMs: baseMs + TRADE2_META_TTL_MS + 1,
      });
      assert.equal(stale.source, "stale_cache");
      assert.equal(stale.league, "Fresh Live League");
      assert.equal(counts.get("/api/trade2/data/leagues"), 2);
      assert.equal(counts.get("/api/trade2/data/items"), 1);
      assert.equal(counts.get("/api/trade2/data/stats"), 2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back directly to bundled fixture in offline mode with zero network requests and ignores disk leagues cache", async () => {
    const tmp = makeTempDir("pob2-meta-offline-");
    const fixtureDir = resolveTrade2MetaFixtureDir();
    assert.ok(fixtureDir !== null, "Expected bundled trade2_meta fixture dir");
    const fixtureDocs = readTrade2RealmDocs(fixtureDir, "intl");
    assert.ok(fixtureDocs !== null);
    const expectedFixtureLeague = pickCurrentSoftcoreLeague(fixtureDocs.leagues);

    try {
      writeHttpCacheEnvelope(
        tmp,
        "trade2_meta_intl_leagues",
        makeLeaguesDoc("Legacy Cached League"),
        Date.now(),
      );

      let transportCalls = 0;
      const transport = async (): Promise<HttpResponsePayload> => {
        transportCalls += 1;
        throw new Error("Offline mode must never hit network transport");
      };

      const offlineClient = createNetHttpClient({ transport, cacheDir: tmp, offline: true });
      const byClient = await loadTrade2MetaBundle("intl", {
        client: offlineClient,
        cacheDir: tmp,
      });
      assert.equal(byClient.source, "fixture");
      assert.equal(byClient.league, expectedFixtureLeague);
      assert.equal(transportCalls, 0);

      const onlineClient = createNetHttpClient({ transport, cacheDir: tmp, offline: false });
      const byFlag = await loadTrade2MetaBundle("intl", {
        client: onlineClient,
        cacheDir: tmp,
        offline: true,
      });
      assert.equal(byFlag.source, "fixture");
      assert.equal(byFlag.league, expectedFixtureLeague);
      assert.equal(transportCalls, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back cleanly to bundled fixture when live leagues fetch fails (and preserves fulfilled docs)", async () => {
    const tmp = makeTempDir("pob2-meta-partial-fallback-");
    const baseMs = 1_760_000_000_000;
    const fixtureDir = resolveTrade2MetaFixtureDir();
    assert.ok(fixtureDir !== null, "Expected bundled trade2_meta fixture dir");
    const fixtureDocs = readTrade2RealmDocs(fixtureDir, "intl");
    assert.ok(fixtureDocs !== null);
    const expectedFixtureLeague = pickCurrentSoftcoreLeague(fixtureDocs.leagues);

    try {
      // Even with a pre-seeded leagues cache file on disk, live failure must fall back to bundled fixture, NOT disk cache.
      writeHttpCacheEnvelope(
        tmp,
        "trade2_meta_intl_leagues",
        makeLeaguesDoc("Should Never Be Read"),
        baseMs,
      );
      // Warm items/stats cache so they succeed while /leagues fails.
      writeHttpCacheEnvelope(
        tmp,
        "trade2_meta_intl_items",
        makeItemsDoc("Cached Live Base"),
        baseMs,
      );
      writeHttpCacheEnvelope(
        tmp,
        "trade2_meta_intl_stats",
        makeStatsDoc("explicit.stat_cached_live", "+# to Intelligence"),
        baseMs,
      );

      let failMode: "leagues_500" | "items_500" = "leagues_500";
      const transport = async (req: HttpRequestSpec): Promise<HttpResponsePayload> => {
        const endpoint = new URL(req.url).pathname;
        if (endpoint.endsWith("/leagues")) {
          if (failMode === "leagues_500") {
            return jsonResp(500, { error: "leagues down" });
          }
          return jsonResp(200, makeLeaguesDoc("Live Partial League"));
        }
        if (endpoint.endsWith("/items")) {
          if (failMode === "items_500") {
            return jsonResp(500, { error: "items down" });
          }
          return jsonResp(200, makeItemsDoc("Fresh Item Base"));
        }
        if (endpoint.endsWith("/stats")) {
          return jsonResp(200, makeStatsDoc("explicit.stat_fresh", "+# to Strength"));
        }
        return jsonResp(404, {});
      };

      const client = createNetHttpClient({ transport, cacheDir: tmp, offline: false });

      // Partial fallback #1: leagues fails -> bundled fixture leagues, cached items/stats preserved, source="fixture".
      const leaguesFallback = await loadTrade2MetaBundle("intl", {
        client,
        cacheDir: tmp,
        nowMs: baseMs,
      });
      assert.equal(leaguesFallback.source, "fixture");
      assert.equal(leaguesFallback.league, expectedFixtureLeague);
      assert.equal(
        leaguesFallback.statTextById.get("explicit.stat_cached_live"),
        "+# to Intelligence",
      );

      // Partial fallback #2: items fails (no cache) while leagues+stats succeed -> live leagues preserved, source="fixture".
      const tmpCold = makeTempDir("pob2-meta-partial-items-");
      try {
        failMode = "items_500";
        const coldClient = createNetHttpClient({ transport, cacheDir: tmpCold, offline: false });
        const itemsFallback = await loadTrade2MetaBundle("intl", {
          client: coldClient,
          cacheDir: tmpCold,
          nowMs: baseMs,
        });
        assert.equal(itemsFallback.source, "fixture");
        assert.equal(itemsFallback.league, "Live Partial League");
        assert.equal(itemsFallback.statTextById.get("explicit.stat_fresh"), "+# to Strength");

        // When no bundled fixture dir exists, failure must surface AppError("POE2-IMPORT-ERROR").
        failMode = "leagues_500";
        await assert.rejects(
          () =>
            loadTrade2MetaBundle("intl", {
              client: coldClient,
              cacheDir: tmpCold,
              nowMs: baseMs,
              env: { POB2_META_FIXTURE_DIR: path.join(tmpCold, "nonexistent") },
            }),
          (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
        );
      } finally {
        fs.rmSync(tmpCold, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
