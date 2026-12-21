// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";

async function startLoopbackServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, attempt: number) => void,
): Promise<{
  readonly url: string;
  readonly getAttempts: () => number;
  close(): Promise<void>;
}> {
  let attempts = 0;
  const server = http.createServer((req, res) => {
    attempts += 1;
    handler(req, res, attempts);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("loopback server did not bind a TCP port");
  }
  return {
    url: `http://127.0.0.1:${address.port}/build.xml`,
    getAttempts: () => attempts,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

describe("@pob4agents/platform HTTP client transient network retry", () => {
  it("walks nested err.cause chains for ETIMEDOUT / UND_ERR_SOCKET and skips non-transient or cyclic errors", async () => {
    for (const code of ["ETIMEDOUT", "UND_ERR_SOCKET"]) {
      let calls = 0;
      const sleeps: number[] = [];
      const client = createNetHttpClient({
        retrySleep: async (ms) => {
          sleeps.push(ms);
        },
        transport: async () => {
          calls += 1;
          if (calls === 1) {
            const inner = Object.assign(new Error(`inner ${code}`), { code });
            throw new Error("fetch failed", { cause: inner });
          }
          return { status: 200, headers: {}, body: Buffer.from("ok", "utf8") };
        },
      });
      const resp = await client.request({ method: "GET", url: "https://pobb.in/demo/raw" });
      assert.equal(resp.status, 200);
      assert.equal(calls, 2);
      assert.deepEqual(sleeps, [600]);
    }

    // Non-transient DNS/parse errors and cyclic causes must not retry or loop.
    let nonTransientCalls = 0;
    const nonTransientSleeps: number[] = [];
    const client = createNetHttpClient({
      retrySleep: async (ms) => {
        nonTransientSleeps.push(ms);
      },
      transport: async () => {
        nonTransientCalls += 1;
        const cyclic = Object.assign(new Error("dns failure"), { code: "ENOTFOUND" });
        Object.defineProperty(cyclic, "cause", { value: cyclic, configurable: true });
        throw cyclic;
      },
    });
    await assert.rejects(
      client.request({ method: "GET", url: "https://pobb.in/demo/raw" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );
    assert.equal(nonTransientCalls, 1);
    assert.deepEqual(nonTransientSleeps, []);
  });

  it("never retries non-idempotent POST requests even on loopback ECONNRESET socket drop", async () => {
    const server = await startLoopbackServer((req, res, attempt) => {
      if (attempt === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    try {
      const sleeps: number[] = [];
      const client = createNetHttpClient({
        retrySleep: async (ms) => {
          sleeps.push(ms);
        },
      });
      await assert.rejects(
        client.request({
          method: "POST",
          url: server.url,
          body: '{"query":{}}',
          headers: { "Content-Type": "application/json" },
        }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
      );
      assert.equal(server.getAttempts(), 1, "POST must never be retried on socket reset");
      assert.deepEqual(sleeps, []);
    } finally {
      await server.close();
    }
  });

  it("traverses AggregateError.errors[] (Node dual-stack) with cycle bounds and AbortError precedence", async () => {
    for (const code of ["ECONNRESET", "ETIMEDOUT"]) {
      let calls = 0;
      const sleeps: number[] = [];
      const client = createNetHttpClient({
        retrySleep: async (ms) => {
          sleeps.push(ms);
        },
        transport: async () => {
          calls += 1;
          if (calls === 1) {
            const refused = Object.assign(new Error("connect ECONNREFUSED ::1"), {
              code: "ECONNREFUSED",
            });
            const transient = Object.assign(new Error(`connect ${code} 127.0.0.1`), { code });
            throw new AggregateError([refused, transient], "AggregateError");
          }
          return { status: 200, headers: {}, body: Buffer.from("ok", "utf8") };
        },
      });
      const resp = await client.request({ method: "GET", url: "https://pobb.in/demo/raw" });
      assert.equal(resp.status, 200);
      assert.equal(calls, 2);
      assert.deepEqual(sleeps, [600]);
    }

    // AggregateError containing an AbortError branch must NOT retry even if another branch is transient.
    let abortAggCalls = 0;
    const abortAggSleeps: number[] = [];
    const abortAggClient = createNetHttpClient({
      retrySleep: async (ms) => {
        abortAggSleeps.push(ms);
      },
      transport: async () => {
        abortAggCalls += 1;
        const abortErr = Object.assign(new Error("aborted"), {
          name: "AbortError",
          code: "ABORT_ERR",
        });
        const transient = Object.assign(new Error("reset"), { code: "ECONNRESET" });
        throw new AggregateError([abortErr, transient], "mixed abort");
      },
    });
    await assert.rejects(
      abortAggClient.request({ method: "GET", url: "https://pobb.in/demo/raw" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );
    assert.equal(abortAggCalls, 1);
    assert.deepEqual(abortAggSleeps, []);

    // Cyclic AggregateError graph with only non-transient errors terminates without looping or retrying.
    let cyclicAggCalls = 0;
    const cyclicAggSleeps: number[] = [];
    const cyclicAggClient = createNetHttpClient({
      retrySleep: async (ms) => {
        cyclicAggSleeps.push(ms);
      },
      transport: async () => {
        cyclicAggCalls += 1;
        const child = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
        const agg = new AggregateError([child], "cyclic");
        agg.errors.push(agg);
        Object.defineProperty(child, "cause", { value: agg, configurable: true });
        throw agg;
      },
    });
    await assert.rejects(
      cyclicAggClient.request({ method: "GET", url: "https://pobb.in/demo/raw" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );
    assert.equal(cyclicAggCalls, 1);
    assert.deepEqual(cyclicAggSleeps, []);
  });

  it("does not retry when AbortSignal is aborted before request, during backoff, or when timeout budget is spent", async () => {
    // 1. Pre-aborted signal -> 0 calls
    let preAbortCalls = 0;
    const preAbortClient = createNetHttpClient({
      transport: async () => {
        preAbortCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("ok", "utf8") };
      },
    });
    const preController = new AbortController();
    preController.abort("user cancelled");
    await assert.rejects(
      preAbortClient.request({
        method: "GET",
        url: "https://pobb.in/demo/raw",
        signal: preController.signal,
      }),
      /aborted/,
    );
    assert.equal(preAbortCalls, 0);

    // 2. Aborted during backoff sleep -> stops immediately with 1 attempt
    let midAbortCalls = 0;
    const midController = new AbortController();
    const midAbortClient = createNetHttpClient({
      transientRetryDelayMs: 5_000,
      transport: async () => {
        midAbortCalls += 1;
        setTimeout(() => midController.abort("cancelled during backoff"), 10);
        throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
      },
    });
    await assert.rejects(
      midAbortClient.request({
        method: "GET",
        url: "https://pobb.in/demo/raw",
        signal: midController.signal,
      }),
      /aborted/,
    );
    assert.equal(midAbortCalls, 1);

    // 3. Total timeout budget already exhausted on attempt 1 -> 0 retries
    let timedOutCalls = 0;
    const timedOutSleeps: number[] = [];
    const timeoutClient = createNetHttpClient({
      retrySleep: async (ms) => {
        timedOutSleeps.push(ms);
      },
      transport: async () => {
        timedOutCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        throw Object.assign(new Error("tcp timeout"), { code: "ETIMEDOUT" });
      },
    });
    await assert.rejects(
      timeoutClient.request({
        method: "GET",
        url: "https://pobb.in/demo/raw",
        timeoutMs: 10,
      }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );
    assert.equal(timedOutCalls, 1);
    assert.deepEqual(timedOutSleeps, []);

    // 4. Plain Error passed as AbortController.abort(reason) is recognized as AbortError
    const plainReason = new Error("caller stopped");
    const plainCtrl = new AbortController();
    plainCtrl.abort(plainReason);
    let plainAbortCalls = 0;
    const plainAbortClient = createNetHttpClient({
      transport: async () => {
        plainAbortCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("ok", "utf8") };
      },
    });
    await assert.rejects(
      plainAbortClient.request({
        method: "GET",
        url: "https://pobb.in/demo/raw",
        signal: plainCtrl.signal,
      }),
      (err: unknown) =>
        err instanceof AppError &&
        err.cause instanceof Error &&
        err.cause.name === "AbortError" &&
        err.cause.cause === plainReason,
    );
    assert.equal(plainAbortCalls, 0);
  });
});
