// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { AppError } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";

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

describe("@pob4agents/platform HTTP client", () => {
  it("enforces POB2_OFFLINE, redacts POB2_PROXY secrets, and falls back to stale cache on HTTP 503", async () => {
    const tmp = makeTempDir("pob2-http-");
    try {
      // Malformed proxy port must reject and never leak password
      assert.throws(
        () =>
          createNetHttpClient({
            cacheDir: tmp,
            proxy: "http://alice:TOPSECRET999@127.0.0.1:notaport",
          }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          return !msg.includes("TOPSECRET999");
        },
      );

      // POB2_OFFLINE blocks external requests
      const offlineClient = createNetHttpClient({ cacheDir: tmp, offline: true });
      await assert.rejects(
        () => offlineClient.request({ method: "GET", url: "https://web.poecdn.com/test" }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-OFFLINE-BLOCKED",
      );

      // Real loopback server: 200 populates disk cache; subsequent 503 after TTL returns stale cache!
      let mode: "ok" | "503" = "ok";
      await withLoopbackServer(
        (_req, res) => {
          if (mode === "ok") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ value: 42 }));
          } else {
            res.writeHead(503, { "Content-Type": "text/plain" });
            res.end("Service Unavailable");
          }
        },
        async (baseUrl) => {
          const client = createNetHttpClient({ cacheDir: tmp, offline: false });
          const fresh = await client.getCachedJson({
            url: `${baseUrl}/data.json`,
            cacheKey: "unit_stale_test",
            ttlMs: 1_000,
            nowMs: 10_000,
          });
          assert.equal(fresh.fromCache, false);
          assert.equal(fresh.stale, false);
          assert.deepEqual(fresh.data, { value: 42 });

          mode = "503";
          const stale = await client.getCachedJson({
            url: `${baseUrl}/data.json`,
            cacheKey: "unit_stale_test",
            ttlMs: 1_000,
            nowMs: 20_000,
          });
          assert.equal(stale.fromCache, true);
          assert.equal(stale.stale, true);
          assert.equal(stale.staleReason, "http_503");
          assert.deepEqual(stale.data, { value: 42 });
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("builds an offline client whatever proxy is configured", () => {
    for (const env of [
      { POB2_OFFLINE: "1", POB2_PROXY: "socks5://127.0.0.1:1080" },
      { POB2_OFFLINE: "1", ALL_PROXY: "socks5://127.0.0.1:1080" },
    ]) {
      const client = createNetHttpClient({ env, cacheDir: makeTempDir("pob2-offline-proxy-") });
      assert.equal(client.offline, true);
      assert.equal(client.proxy, null);
    }
    const online = createNetHttpClient({
      env: { ALL_PROXY: "socks5://127.0.0.1:1080" },
      cacheDir: makeTempDir("pob2-socks-skip-"),
    });
    assert.equal(online.proxy, null);
    assert.throws(
      () =>
        createNetHttpClient({
          env: { POB2_PROXY: "socks5://127.0.0.1:1080" },
          cacheDir: makeTempDir("pob2-socks-own-"),
        }),
      AppError,
    );
  });

  it("refetches in getCachedJson when cachedAtMs > nowMs (clock rollback)", async () => {
    const tmp = makeTempDir("pob2-http-clock-rollback-");
    let fetchCount = 0;
    try {
      const client = createNetHttpClient({
        cacheDir: tmp,
        offline: false,
        transport: async () => {
          fetchCount += 1;
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(JSON.stringify({ rev: fetchCount }), "utf8"),
          };
        },
      });
      const first = await client.getCachedJson({
        url: "https://example.test/clock",
        cacheKey: "clock_rollback",
        ttlMs: 60_000,
        nowMs: 20_000,
      });
      assert.equal(first.fromCache, false);
      assert.equal(fetchCount, 1);

      const rolledBack = await client.getCachedJson({
        url: "https://example.test/clock",
        cacheKey: "clock_rollback",
        ttlMs: 60_000,
        nowMs: 10_000,
      });
      assert.equal(rolledBack.fromCache, false);
      assert.equal(fetchCount, 2);
      assert.deepEqual(rolledBack.data, { rev: 2 });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("caps gzip zip-bomb decompression by maxBytes", async () => {
    // Gzip zip-bomb decompression is capped by maxBytes (prevents OOM).
    const bombPayload = zlib.gzipSync(Buffer.alloc(256 * 1024, 0x41));
    assert.ok(bombPayload.byteLength < 4096);
    await withLoopbackServer(
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/plain", "Content-Encoding": "gzip" });
        res.end(bombPayload);
      },
      async (baseUrl) => {
        const client = createNetHttpClient({});
        await assert.rejects(
          () => client.request({ method: "GET", url: `${baseUrl}/bomb`, maxBytes: 16 * 1024 }),
          (err: unknown) => err instanceof AppError,
        );
      },
    );
  });

  it("throws on non-transient 401/403/404 and malformed 200 JSON even when stale cache exists", async () => {
    const tmp = makeTempDir("pob2-http-no-swallow-");
    try {
      let nextStatus = 200;
      let nextBody = JSON.stringify({ value: 1 });
      const client = createNetHttpClient({
        cacheDir: tmp,
        offline: false,
        transport: async () => ({
          status: nextStatus,
          headers: { "content-type": "application/json" },
          body: Buffer.from(nextBody, "utf8"),
        }),
      });

      const seeded = await client.getCachedJson({
        url: "https://example.test/auth",
        cacheKey: "auth_cache",
        ttlMs: 1_000,
        nowMs: 10_000,
      });
      assert.equal(seeded.fromCache, false);
      assert.deepEqual(seeded.data, { value: 1 });

      for (const status of [401, 403, 404]) {
        nextStatus = status;
        nextBody = JSON.stringify({ error: `status_${status}` });
        await assert.rejects(
          () =>
            client.getCachedJson({
              url: "https://example.test/auth",
              cacheKey: "auth_cache",
              ttlMs: 1_000,
              nowMs: 20_000,
            }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-IMPORT-ERROR" &&
            err.details?.status === status,
        );
      }

      nextStatus = 200;
      for (const badBody of ["<html><body>Sign in</body></html>", "{truncated"]) {
        nextBody = badBody;
        await assert.rejects(
          () =>
            client.getCachedJson({
              url: "https://example.test/auth",
              cacheKey: "auth_cache",
              ttlMs: 1_000,
              nowMs: 30_000,
            }),
          SyntaxError,
        );
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back to stale cache on 429, 503, and transient transport failure", async () => {
    const tmp = makeTempDir("pob2-http-transient-stale-");
    try {
      let mode: "ok" | "429" | "503" | "net_err" = "ok";
      const client = createNetHttpClient({
        cacheDir: tmp,
        offline: false,
        transientRetryDelayMs: 0,
        retrySleep: async () => undefined,
        transport: async () => {
          if (mode === "ok") {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: Buffer.from(JSON.stringify({ value: 7 }), "utf8"),
            };
          }
          if (mode === "429" || mode === "503") {
            return {
              status: Number(mode),
              headers: { "content-type": "text/plain" },
              body: Buffer.from("retry later", "utf8"),
            };
          }
          const err = new Error("socket reset by peer");
          Object.defineProperty(err, "code", { value: "ECONNRESET", configurable: true });
          throw err;
        },
      });

      const seeded = await client.getCachedJson({
        url: "https://example.test/feed",
        cacheKey: "transient_cache",
        ttlMs: 1_000,
        nowMs: 10_000,
      });
      assert.deepEqual(seeded.data, { value: 7 });

      mode = "429";
      const stale429 = await client.getCachedJson({
        url: "https://example.test/feed",
        cacheKey: "transient_cache",
        ttlMs: 1_000,
        nowMs: 20_000,
      });
      assert.equal(stale429.fromCache, true);
      assert.equal(stale429.stale, true);
      assert.equal(stale429.staleReason, "http_429");
      assert.deepEqual(stale429.data, { value: 7 });

      mode = "503";
      const stale503 = await client.getCachedJson({
        url: "https://example.test/feed",
        cacheKey: "transient_cache",
        ttlMs: 1_000,
        nowMs: 30_000,
      });
      assert.equal(stale503.fromCache, true);
      assert.equal(stale503.stale, true);
      assert.equal(stale503.staleReason, "http_503");
      assert.deepEqual(stale503.data, { value: 7 });

      mode = "net_err";
      const staleNet = await client.getCachedJson({
        url: "https://example.test/feed",
        cacheKey: "transient_cache",
        ttlMs: 1_000,
        nowMs: 40_000,
      });
      assert.equal(staleNet.fromCache, true);
      assert.equal(staleNet.stale, true);
      assert.match(staleNet.staleReason ?? "", /socket reset by peer/);
      assert.deepEqual(staleNet.data, { value: 7 });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects bad gzip, maxBytes overflow, invalid URL, and custom AppError even with stale cache, while timing out falls back", async () => {
    const tmp = makeTempDir("pob2-http-strict-stale-");
    try {
      let mode: "ok" | "bad_gzip" | "oversize" | "stall" = "ok";
      const stalledResponses: http.ServerResponse[] = [];
      await withLoopbackServer(
        (_req, res) => {
          if (mode === "ok") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ value: 99 }));
          } else if (mode === "bad_gzip") {
            res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
            res.end(Buffer.from("not-valid-gzip-bytes", "utf8"));
          } else if (mode === "oversize") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ pad: "x".repeat(256) }));
          } else {
            stalledResponses.push(res);
          }
        },
        async (baseUrl) => {
          const client = createNetHttpClient({ cacheDir: tmp, offline: false });
          const seeded = await client.getCachedJson({
            url: `${baseUrl}/strict.json`,
            cacheKey: "strict_stale_cache",
            ttlMs: 1_000,
            nowMs: 10_000,
          });
          assert.deepEqual(seeded.data, { value: 99 });

          mode = "bad_gzip";
          await assert.rejects(
            () =>
              client.getCachedJson({
                url: `${baseUrl}/strict.json`,
                cacheKey: "strict_stale_cache",
                ttlMs: 1_000,
                nowMs: 20_000,
              }),
            (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
          );

          mode = "oversize";
          await assert.rejects(
            () =>
              client.getCachedJson({
                url: `${baseUrl}/strict.json`,
                cacheKey: "strict_stale_cache",
                ttlMs: 1_000,
                maxBytes: 32,
                nowMs: 30_000,
              }),
            (err: unknown) => err instanceof AppError && /exceeded max size/i.test(err.message),
          );

          await assert.rejects(
            () =>
              client.getCachedJson({
                url: "not-a-valid-url",
                cacheKey: "strict_stale_cache",
                ttlMs: 1_000,
                nowMs: 40_000,
              }),
            (err: unknown) => err instanceof AppError && /Invalid HTTP URL/i.test(err.message),
          );

          const customErrClient = createNetHttpClient({
            cacheDir: tmp,
            offline: false,
            transport: async () => {
              throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Session expired", {
                cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
              });
            },
          });
          await assert.rejects(
            () =>
              customErrClient.getCachedJson({
                url: `${baseUrl}/strict.json`,
                cacheKey: "strict_stale_cache",
                ttlMs: 1_000,
                nowMs: 50_000,
              }),
            (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
          );

          mode = "stall";
          const timedOut = await client.getCachedJson({
            url: `${baseUrl}/strict.json`,
            cacheKey: "strict_stale_cache",
            ttlMs: 1_000,
            timeoutMs: 40,
            nowMs: 60_000,
          });
          assert.equal(timedOut.fromCache, true);
          assert.equal(timedOut.stale, true);
          assert.match(timedOut.staleReason ?? "", /timed out/i);
          assert.deepEqual(timedOut.data, { value: 99 });

          for (const res of stalledResponses) {
            res.destroy();
          }
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
