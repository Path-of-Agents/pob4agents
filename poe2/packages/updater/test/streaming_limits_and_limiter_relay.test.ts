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
import { createHttpFetcher, type HttpFetcher, latestReleaseTag } from "@pob4agents/updater";
import { fetchVerifiedGitCodeSums } from "../src/engine/gitcode_fetch.js";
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

function makeCodedTypeError(message: string, code: string): TypeError {
  const err = new TypeError(message);
  Object.defineProperty(err, "code", { value: code, enumerable: true });
  return err;
}

describe("@pob4agents/updater streaming limits, abort decoupling, limiter relay, and error boundaries", () => {
  it("aborts streaming HTTP responses as soon as maxBytes is exceeded without buffering the full body or retrying", async () => {
    const timers: NodeJS.Timeout[] = [];
    let streamedChunksSent = 0;
    let streamClosedEarly = false;
    let chunkedRequests = 0;

    const server = await startLocalServer((req, res) => {
      if (req.url === "/declared-too-big") {
        res.writeHead(200, { "Content-Length": "50000" });
        res.write(Buffer.alloc(1024, 0x41));
        return;
      }
      if (req.url === "/chunked-overflow") {
        chunkedRequests += 1;
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        req.once("close", () => {
          if (!res.writableEnded) {
            streamClosedEarly = true;
          }
        });
        let sent = 0;
        const sendNext = (): void => {
          if (res.destroyed || res.writableEnded || sent >= 20) {
            return;
          }
          sent += 1;
          streamedChunksSent += 1;
          res.write(Buffer.alloc(4096, 0x42));
          if (sent >= 20) {
            res.end();
            return;
          }
          timers.push(setTimeout(sendNext, 15));
        };
        sendNext();
        return;
      }
      if (req.url === "/within-limit") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.alloc(4096, 0x43));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const fetcher = createHttpFetcher({ env: {} });
    try {
      // 1. Declared Content-Length over maxBytes rejects immediately on headers.
      await assert.rejects(
        () => fetcher(`${server.url}/declared-too-big`, { maxBytes: 10_000, timeoutMs: 2_000 }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.details?.reason === "max_bytes_exceeded" &&
          err.details?.maxBytes === 10_000,
      );

      // 2. Chunked stream without Content-Length aborts mid-stream once cumulative bytes exceed maxBytes,
      // and fetchWithRetry does NOT retry max_bytes_exceeded.
      await assert.rejects(
        () =>
          fetchWithRetry(
            `${server.url}/chunked-overflow`,
            { maxBytes: 10_000, idleTimeoutMs: 2_000 },
            { fetcher, label: "huge.zip", maxAttempts: 4, sleep: async () => {} },
          ),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.details?.reason === "max_bytes_exceeded" &&
          Number(err.details?.bytes) > 10_000 &&
          Number(err.details?.bytes) <= 16_384,
      );
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(chunkedRequests, 1, "max_bytes_exceeded must not be retried");
      assert.ok(
        streamedChunksSent < 20,
        `expected stream to abort early before 20 chunks, sent ${streamedChunksSent}`,
      );
      assert.equal(streamClosedEarly, true, "server socket should observe early abort");

      // 3. Response within maxBytes succeeds cleanly.
      const okResp = await fetcher(`${server.url}/within-limit`, {
        maxBytes: 4096,
        timeoutMs: 2_000,
      });
      assert.equal(okResp.status, 200);
      assert.equal(okResp.body.byteLength, 4096);
    } finally {
      for (const t of timers) {
        clearTimeout(t);
      }
      await server.close();
    }
  });

  it("enforces streaming and post-fetch maxFileBytes limits on default GitHub manifest staging downloads", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-staging-maxbytes-"));
    let requests = 0;
    const server = await startLocalServer((req, res) => {
      requests += 1;
      if (req.url === "/master/src/TreeData/0_5/tree.lua") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        for (let i = 0; i < 6; i += 1) {
          res.write(Buffer.alloc(2048, 0x41));
        }
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const manifestXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PoBVersion>",
      '  <Version number="0.23.1" branch="master" platform="win32" />',
      `  <Source part="tree" url="${server.url}/{branch}/src/" />`,
      `  <File name="TreeData/0_5/tree.lua" part="tree" sha1="${"a".repeat(40)}" />`,
      "</PoBVersion>",
    ].join("\n");
    const manifest = parsePobManifest(manifestXml, { slim: true, includeWin32Runtime: false });
    const entries = Object.values(manifest.files);
    const stagingDir = path.join(tmp, ".staging");

    try {
      const realFetcher = createHttpFetcher({ env: {} });
      await assert.rejects(
        () =>
          downloadManifestEntriesToStaging(manifest, entries, stagingDir, {
            fetcher: realFetcher,
            maxFileBytes: 4096,
            maxAttempts: 3,
            sleep: async () => {},
            env: {},
          }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.details?.reason === "max_bytes_exceeded" &&
          err.details?.maxBytes === 4096,
      );
      assert.equal(requests, 1, "staging max_bytes_exceeded must not retry");
      assert.equal(
        fs.existsSync(path.join(stagingDir, "PoE2", "TreeData", "0_5", "tree.lua")),
        false,
        "oversized file must not be written to staging",
      );

      // Post-fetch guard also blocks custom fetchers that ignore init.maxBytes.
      const seenMaxBytes: Array<number | undefined> = [];
      const ignoringFetcher: HttpFetcher = async (url, init) => {
        seenMaxBytes.push(init?.maxBytes);
        return { status: 200, url, headers: {}, body: Buffer.alloc(5000, 0x42) };
      };
      await assert.rejects(
        () =>
          downloadManifestEntriesToStaging(manifest, entries, stagingDir, {
            fetcher: ignoringFetcher,
            maxFileBytes: 4096,
            maxAttempts: 3,
            sleep: async () => {},
            env: {},
          }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.details?.reason === "max_bytes_exceeded" &&
          err.details?.maxBytes === 4096 &&
          err.details?.bytes === 5000,
      );
      assert.deepEqual(seenMaxBytes, [4096]);
      assert.equal(
        fs.existsSync(path.join(stagingDir, "PoE2", "TreeData", "0_5", "tree.lua")),
        false,
      );
    } finally {
      await server.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("decouples caller-initiated AbortSignal cancellation from idle and total timeout errors", async () => {
    const timers: NodeJS.Timeout[] = [];
    const server = await startLocalServer((req, res) => {
      if (req.url === "/stall") {
        res.writeHead(200);
        res.write("partial");
        return;
      }
      if (req.url === "/slow-chunks") {
        res.writeHead(200);
        res.write("a");
        timers.push(
          setTimeout(() => {
            if (!res.destroyed && !res.writableEnded) {
              res.write("b");
            }
          }, 80),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const fetcher = createHttpFetcher({ env: {} });
    try {
      // 1. Caller AbortSignal mid-stream -> aborted=true, timeout=false, message never says timeout.
      const controller = new AbortController();
      timers.push(
        setTimeout(() => {
          controller.abort(new DOMException("User cancelled download", "AbortError"));
        }, 40),
      );
      await assert.rejects(
        () =>
          fetcher(`${server.url}/stall`, {
            signal: controller.signal,
            idleTimeoutMs: 5_000,
          }),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.details?.aborted, true);
          assert.equal(err.details?.timeout, false);
          assert.equal(err.details?.reason, "aborted");
          assert.doesNotMatch(err.message, /timeout/i);
          assert.match(err.message, /cancelled|aborted/i);
          return true;
        },
      );

      // 2. Idle timeout -> timeout=true, aborted=false, reason=idle_timeout.
      await assert.rejects(
        () => fetcher(`${server.url}/stall`, { idleTimeoutMs: 80 }),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.details?.timeout, true);
          assert.equal(err.details?.aborted, false);
          assert.equal(err.details?.reason, "idle_timeout");
          assert.match(err.message, /Idle read timed out/i);
          return true;
        },
      );

      // 3. Total timeout -> timeout=true, aborted=false, reason=timeout.
      await assert.rejects(
        () => fetcher(`${server.url}/slow-chunks`, { timeoutMs: 120 }),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.details?.timeout, true);
          assert.equal(err.details?.aborted, false);
          assert.equal(err.details?.reason, "timeout");
          assert.match(err.message, /Timed out/i);
          return true;
        },
      );
    } finally {
      for (const t of timers) {
        clearTimeout(t);
      }
      await server.close();
    }
  });

  it("relays free concurrency slots to the next live waiter when a woken waiter aborts before taking the slot", async () => {
    const limiter = new AdaptiveConcurrencyLimiter(1, { sleep: async () => {} });
    const holder = await limiter.acquire();
    assert.equal(limiter.active, 1);

    // Queue waiter 1 (abortable) and waiter 2 (live) behind holder.
    const c1 = new AbortController();
    const w1Promise = limiter.acquire(c1.signal);
    const w2Promise = limiter.acquire();

    // Release holder (synchronously wakes w1), then abort w1 BEFORE microtasks run!
    holder.release();
    c1.abort(new DOMException("w1 aborted after wake", "AbortError"));

    await assert.rejects(
      () => w1Promise,
      (err: unknown) => err instanceof Error && err.name === "AbortError",
    );

    // Without waiter relay, w2Promise would deadlock forever.
    const w2Permit = await Promise.race([
      w2Promise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("w2 deadlocked after w1 abort")), 1_000),
      ),
    ]);
    assert.equal(limiter.active, 1);

    // Also verify multiple aborted waiters ahead of a live waiter never starve the live waiter.
    const c3 = new AbortController();
    const c4 = new AbortController();
    const w3 = limiter.acquire(c3.signal);
    const w4 = limiter.acquire(c4.signal);
    const w5 = limiter.acquire();

    w2Permit.release();
    c3.abort(new DOMException("w3 aborted", "AbortError"));
    c4.abort(new DOMException("w4 aborted", "AbortError"));

    await assert.rejects(() => w3, /w3 aborted/);
    await assert.rejects(() => w4, /w4 aborted/);
    const w5Permit = await Promise.race([
      w5,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("w5 deadlocked after chained aborts")), 1_000),
      ),
    ]);
    assert.equal(limiter.active, 1);
    w5Permit.release();
    assert.equal(limiter.active, 0);
  });

  it("treats Node ERR_INVALID_ARG_* and ERR_INVALID_URL TypeErrors as non-retryable programming errors", async () => {
    const programmingErrs: readonly TypeError[] = [
      makeCodedTypeError(
        'The "socket" argument must be an instance of net.Socket',
        "ERR_INVALID_ARG_TYPE",
      ),
      makeCodedTypeError('The argument "tls" is invalid', "ERR_INVALID_ARG_VALUE"),
      makeCodedTypeError("Invalid URL", "ERR_INVALID_URL"),
      makeCodedTypeError("Missing required argument", "ERR_MISSING_ARGS"),
      makeCodedTypeError("Invalid undici arg", "UND_ERR_INVALID_ARG"),
    ];

    for (const err of programmingErrs) {
      assert.equal(
        isProgrammingError(err),
        true,
        `expected programming error for ${String(Reflect.get(err, "code"))}`,
      );
      assert.throws(
        () => toNetworkUpdateError(err, { label: "test" }),
        (thrown) => thrown === err,
      );

      let calls = 0;
      const fetcher: HttpFetcher = async () => {
        calls += 1;
        throw err;
      };
      await assert.rejects(
        () =>
          fetchWithRetry(
            "http://127.0.0.1/arg-err",
            {},
            { fetcher, label: "arg-err", maxAttempts: 4, sleep: async () => {} },
          ),
        (thrown) => thrown === err,
      );
      assert.equal(calls, 1, "programming error must be zero-retry");
    }

    // Genuine network TypeError (fetch failed + ECONNREFUSED) remains retryable network error.
    const netTypeErr = new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
    assert.equal(isProgrammingError(netTypeErr), false);
    const wrapped = toNetworkUpdateError(netTypeErr, { label: "manifest" });
    assert.equal(wrapped.code, "POE2-UPDATE-ERROR");
    assert.equal(wrapped.details?.networkError, true);

    // fetchVerifiedGitCodeSums, which fetches SHA256SUMS.txt and its .sig for every release-bundle
    // install and update, retries a transient 0-byte 200 and propagates a programming error.
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const spki = publicKey.export({ format: "der", type: "spki" });
    const pubB64 = spki.subarray(spki.length - 32).toString("base64");
    const sumsBody = `${"a".repeat(64)}  pob2-engine.zip\n`;
    const sigBody = `${crypto.sign(null, Buffer.from(sumsBody, "utf8"), privateKey).toString("base64")}\n`;

    let sumsCalls = 0;
    const flakySumsFetcher: HttpFetcher = async (url) => {
      if (url.endsWith("SHA256SUMS.txt")) {
        sumsCalls += 1;
        return {
          status: 200,
          url,
          headers: {},
          body: sumsCalls === 1 ? new Uint8Array() : Buffer.from(sumsBody, "utf8"),
        };
      }
      return { status: 200, url, headers: {}, body: Buffer.from(sigBody, "utf8") };
    };
    const sumsOptions = {
      source: "gitcode",
      publicKeys: [pubB64],
      maxAttempts: 3,
      sleep: async () => {},
      env: {},
    } as const;
    const parsedSums = await fetchVerifiedGitCodeSums("poe2-v0.2.0", {
      ...sumsOptions,
      fetcher: flakySumsFetcher,
    });
    assert.equal(sumsCalls, 2);
    assert.equal(parsedSums.sums["pob2-engine.zip"], "a".repeat(64));

    const sumsArgErr = makeCodedTypeError("Invalid URL", "ERR_INVALID_URL");
    let sumsArgCalls = 0;
    await assert.rejects(
      () =>
        fetchVerifiedGitCodeSums("poe2-v0.2.0", {
          ...sumsOptions,
          fetcher: async () => {
            sumsArgCalls += 1;
            throw sumsArgErr;
          },
        }),
      (thrown) => thrown === sumsArgErr,
    );
    assert.ok(sumsArgCalls <= 2, "at most one ask each for SHA256SUMS.txt and its .sig, no retry");

    const argErr = makeCodedTypeError("Invalid URL", "ERR_INVALID_URL");
    await assert.rejects(
      () =>
        latestReleaseTag({
          fetcher: async () => {
            throw argErr;
          },
          env: {},
        }),
      (thrown) => thrown === argErr,
    );
  });
});
