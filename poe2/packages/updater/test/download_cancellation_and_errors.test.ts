// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isProgrammingError, UpdateAppError } from "@pob4agents/platform";
import { createHttpFetcher, fetchPobToolsLatestInfo, type HttpFetcher } from "@pob4agents/updater";
import { parsePobManifest } from "../src/engine/manifest.js";
import { downloadManifestEntriesToStaging } from "../src/engine/staging_download.js";
import { toNetworkUpdateError } from "../src/errors.js";
import { AdaptiveConcurrencyLimiter, fetchWithRetry } from "../src/net/download_throttle.js";

interface LocalServer {
  readonly url: string;
  close(): Promise<void>;
}

async function startLocalServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<LocalServer> {
  const sockets = new Set<Socket>();
  const server = http.createServer(handler);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Local server did not bind a TCP port.");
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      for (const s of sockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function sha1Hex(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function makeManifest(baseUrl: string, files: Readonly<Record<string, string>>): string {
  const tags = Object.entries(files)
    .map(([name, body]) => `<File name="${name}" part="program" sha1="${sha1Hex(body)}"/>`)
    .join("\n  ");
  return `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="0.24.0" branch="master" platform="win32"/>
  <Source part="program" url="${baseUrl}/src/"/>
  ${tags}
</PoBVersion>`;
}

describe("@pob4agents/updater cancellation, programming-error propagation, and cooldown safety", () => {
  it("propagates ReferenceError and non-network TypeError without retrying while wrapping malformed redirect Locations", async () => {
    const refErr = new ReferenceError("missingSymbol is not defined");
    const typeErr = new TypeError("Cannot read properties of undefined (reading 'headers')");
    assert.equal(isProgrammingError(refErr), true);
    assert.equal(isProgrammingError(typeErr), true);
    assert.equal(isProgrammingError(new TypeError("fetch failed")), false);

    assert.throws(
      () => toNetworkUpdateError(refErr, { label: "test" }),
      (err: unknown) => err === refErr,
    );
    assert.throws(
      () => toNetworkUpdateError(typeErr, { label: "test" }),
      (err: unknown) => err === typeErr,
    );

    let refCalls = 0;
    const refFetcher: HttpFetcher = async () => {
      refCalls += 1;
      throw refErr;
    };
    await assert.rejects(
      () =>
        fetchWithRetry(
          "http://127.0.0.1/a",
          {},
          { fetcher: refFetcher, label: "a", maxAttempts: 5, sleep: async () => {} },
        ),
      (err: unknown) => err === refErr,
    );
    assert.equal(refCalls, 1, "ReferenceError must never be retried");

    let typeCalls = 0;
    const typeFetcher: HttpFetcher = async () => {
      typeCalls += 1;
      throw typeErr;
    };
    await assert.rejects(
      () =>
        fetchWithRetry(
          "http://127.0.0.1/b",
          {},
          { fetcher: typeFetcher, label: "b", maxAttempts: 5, sleep: async () => {} },
        ),
      (err: unknown) => err === typeErr,
    );
    assert.equal(typeCalls, 1, "non-network TypeError must never be retried");

    // Malformed redirect Location header must map cleanly to POE2-UPDATE-ERROR (exit 1).
    const server = await startLocalServer((_req, res) => {
      res.writeHead(302, { Location: "http://[::1" });
      res.end();
    });
    try {
      const fetcher = createHttpFetcher({ env: {} });
      await assert.rejects(
        () => fetcher(`${server.url}/redirect`, { timeoutMs: 2_000 }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.exitCode === 1 &&
          err.details?.reason === "invalid_redirect",
      );

      // Multiline URL is folded via echoUrl without emitting raw line breaks.
      const multilineErr = toNetworkUpdateError(new Error("connect failed"), {
        url: "https://example.test/path\ninjected-line",
      });
      assert.equal(multilineErr.message.includes("\n"), false);
      assert.match(multilineErr.message, /<\d+-char URL>/);

      // Persistent HTTP 429 on metadata maps to POE2-RATE-LIMITED (exit 1).
      const always429: HttpFetcher = async (url) => ({
        status: 429,
        url,
        headers: { "retry-after": "0" },
        body: new Uint8Array(),
      });
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: always429,
            env: {},
            maxAttempts: 2,
            sleep: async () => {},
          }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-RATE-LIMITED" &&
          err.category === "RateLimited" &&
          err.exitCode === 1,
      );
    } finally {
      await server.close();
    }
  });

  it("cancels sibling workers and waits for full settling before rejecting on fatal 404, leaving zero trailing HTTP or staging writes", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cancel-workers-"));
    const files: Record<string, string> = {};
    for (let i = 0; i < 20; i += 1) {
      files[`Modules/Item${i}.lua`] = `-- item ${i}\n`;
    }

    const timers: NodeJS.Timeout[] = [];
    let totalServerRequests = 0;
    let abortedResponses = 0;

    const server = await startLocalServer((req, res) => {
      totalServerRequests += 1;
      const reqUrl = req.url ?? "/";
      if (reqUrl === "/src/Modules/Item0.lua") {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      req.once("close", () => {
        if (!res.writableEnded) {
          abortedResponses += 1;
        }
      });
      const timer = setTimeout(() => {
        if (res.destroyed || res.writableEnded) {
          return;
        }
        const rel = reqUrl.startsWith("/src/") ? reqUrl.slice("/src/".length) : "";
        const body = files[rel];
        res.writeHead(body !== undefined ? 200 : 404);
        res.end(body ?? "");
      }, 200);
      timers.push(timer);
    });

    try {
      const manifest = parsePobManifest(makeManifest(server.url, files), {
        includeWin32Runtime: false,
        slim: true,
      });
      const entries = Object.values(manifest.files);
      const stagingDir = path.join(tmpRoot, ".staging");
      const baseFetcher = createHttpFetcher({ env: {} });
      let batchRejected = false;
      let clientCallsTotal = 0;
      let clientCallsAfterReject = 0;
      let clientAbortedCalls = 0;

      const countingFetcher: HttpFetcher = async (url, init) => {
        clientCallsTotal += 1;
        if (batchRejected) {
          clientCallsAfterReject += 1;
        }
        try {
          return await baseFetcher(url, init);
        } catch (err) {
          if (init?.signal?.aborted) {
            clientAbortedCalls += 1;
          }
          throw err;
        }
      };

      await assert.rejects(
        () =>
          downloadManifestEntriesToStaging(manifest, entries, stagingDir, {
            fetcher: countingFetcher,
            concurrency: 4,
            env: {},
          }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.message.includes("HTTP 404"),
      );
      batchRejected = true;

      const poe2StageDir = path.join(stagingDir, "PoE2", "Modules");
      const filesAtReject = fs.existsSync(poe2StageDir) ? fs.readdirSync(poe2StageDir).sort() : [];

      // Wait longer than the server's 200ms response delay to verify ZERO trailing requests or writes.
      await new Promise((resolve) => setTimeout(resolve, 260));

      assert.equal(
        clientCallsAfterReject,
        0,
        "no new client HTTP requests may start after batch rejects",
      );
      assert.ok(
        clientCallsTotal <= 4,
        `expected <=4 initial client requests out of 20 pending, got ${clientCallsTotal}`,
      );
      assert.ok(
        totalServerRequests <= 4,
        `expected <=4 server requests out of 20 pending (remaining 16 untouched), got ${totalServerRequests}`,
      );
      const filesAfterWait = fs.existsSync(poe2StageDir) ? fs.readdirSync(poe2StageDir).sort() : [];
      assert.deepEqual(
        filesAfterWait,
        filesAtReject,
        "no .staging writes may occur after batch rejects",
      );
      assert.equal(
        filesAfterWait.length,
        0,
        "aborted sibling responses must not write into .staging",
      );
      assert.ok(
        clientAbortedCalls >= 1 || abortedResponses >= 1,
        "in-flight sibling requests should be aborted promptly",
      );
    } finally {
      for (const t of timers) {
        clearTimeout(t);
      }
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("honors non-zero Retry-After cooldown with injected non-blocking sleep spy without spinning or deadlocking", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-retry-after-nospin-"));
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i += 1) {
      files[`Modules/Rate${i}.lua`] = `-- rate ${i}\n`;
    }

    const attempts = new Map<string, number>();
    const server = await startLocalServer((req, res) => {
      const reqUrl = req.url ?? "/";
      const seen = (attempts.get(reqUrl) ?? 0) + 1;
      attempts.set(reqUrl, seen);
      if (seen === 1) {
        res.writeHead(429, { "Retry-After": "2" });
        res.end("slow down");
        return;
      }
      const rel = reqUrl.startsWith("/src/") ? reqUrl.slice("/src/".length) : "";
      const body = files[rel];
      res.writeHead(body !== undefined ? 200 : 404);
      res.end(body ?? "");
    });

    try {
      const manifest = parsePobManifest(makeManifest(server.url, files), {
        includeWin32Runtime: false,
        slim: true,
      });
      const entries = Object.values(manifest.files);
      const sleepDurations: number[] = [];
      const sleepSpy = async (ms: number): Promise<void> => {
        sleepDurations.push(ms);
      };
      // Real Date.now() does not jump 2000ms when sleepSpy resolves immediately;
      // acquire() must still sleep once per pause target without spinning.
      const limiter = new AdaptiveConcurrencyLimiter(6, { sleep: sleepSpy });
      const stagingDir = path.join(tmpRoot, ".staging");
      const staged = await downloadManifestEntriesToStaging(manifest, entries, stagingDir, {
        fetcher: createHttpFetcher({ env: {} }),
        limiter,
        concurrency: 6,
        sleep: sleepSpy,
        env: {},
      });

      assert.equal(staged.size, 6);
      assert.ok(
        sleepDurations.some((ms) => ms >= 2_000),
        `expected at least one >=2000ms Retry-After sleep, got: ${JSON.stringify(sleepDurations)}`,
      );
      assert.ok(
        sleepDurations.length <= 24,
        `sleep spy called ${sleepDurations.length} times (possible cooldown spin)`,
      );
      assert.equal(limiter.limit, 4);
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
