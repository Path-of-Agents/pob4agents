// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { fetchWeGameShare } from "../src/build_import/wegame/fetch.js";
import { isWeGameTransientErrorPayload } from "../src/build_import/wegame/retry.js";

const SAMPLE_SHARE_URL = "https://www.wegame.com.cn/helper/poe2/#/share/AbCdEfGhIjKlMnOpQrSt1234";

function makeOkWeGamePayloads(): Record<string, Record<string, unknown>> {
  const okResult = { error_code: 0, error_message: "" };
  return {
    GetRoleInfo: {
      result: okResult,
      role: { level: 79, class_name: "Master at Arms" },
    },
    GetEquipments: {
      result: okResult,
      equipments: [],
    },
    GetTalentTree: {
      result: okResult,
      talent_tree: { hashes: [101], specialisations: {}, skill_overrides: {}, quest_stats: [] },
    },
    GetJewels: {
      result: okResult,
      jewel_data: "[]",
    },
    GetSkills: {
      result: okResult,
      skills: [],
    },
  };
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
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe("@pob4agents/build-import WeGame transient error_code=8000014 retry", () => {
  it("retries only endpoints returning numeric or string error_code=8000014 over loopback HTTP with default backoff schedule", async () => {
    const okPayloads = makeOkWeGamePayloads();
    const attemptsByMethod = new Map<string, number>();

    await withLoopbackServer(
      (req, res) => {
        const method = (req.url ?? "").replace(/^\//, "");
        const count = (attemptsByMethod.get(method) ?? 0) + 1;
        attemptsByMethod.set(method, count);

        // GetSkills returns numeric 8000014 on attempts 1..2, succeeds on attempt 3
        if (method === "GetSkills" && count <= 2) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({ result: { error_code: 8000014, error_message: "RequestFail" } }),
          );
          return;
        }
        // GetEquipments returns string "8000014" on attempt 1, succeeds on attempt 2
        if (method === "GetEquipments" && count === 1) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              result: { error_code: "8000014", error_message: "WG_COMM_ERR_SEND" },
            }),
          );
          return;
        }

        const payload = okPayloads[method];
        if (payload === undefined) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      },
      async (baseUrl) => {
        const sleeps: number[] = [];
        const bundle = await fetchWeGameShare(SAMPLE_SHARE_URL, {
          apiBaseUrl: baseUrl,
          allowLoopbackForTest: true,
          retrySleep: async (ms) => {
            sleeps.push(ms);
          },
        });

        assert.equal(bundle.format, "wegame");
        assert.equal(bundle.role.level, 79);
        assert.equal(attemptsByMethod.get("GetSkills"), 3);
        assert.equal(attemptsByMethod.get("GetEquipments"), 2);
        assert.equal(attemptsByMethod.get("GetRoleInfo"), 1);
        assert.equal(attemptsByMethod.get("GetTalentTree"), 1);
        assert.equal(attemptsByMethod.get("GetJewels"), 1);
        // GetEquipments slept [500], GetSkills slept [500, 1000]
        assert.deepEqual(
          [...sleeps].sort((a, b) => a - b),
          [500, 500, 1000],
        );
      },
    );
  });

  it("exhausts up to 3 retries (4 total attempts) on persistent 8000014 and fails cleanly", async () => {
    const okPayloads = makeOkWeGamePayloads();
    const attemptsByMethod = new Map<string, number>();
    const sleeps: number[] = [];

    await assert.rejects(
      fetchWeGameShare(SAMPLE_SHARE_URL, {
        poster: async (method) => {
          attemptsByMethod.set(method, (attemptsByMethod.get(method) ?? 0) + 1);
          if (method === "GetJewels") {
            return { result: { error_code: 8000014, error_message: "WG_COMM_ERR_SEND" } };
          }
          return okPayloads[method];
        },
        retrySleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.message.includes("GetJewels") &&
        err.message.includes("8000014"),
    );

    assert.equal(attemptsByMethod.get("GetJewels"), 4);
    assert.deepEqual(sleeps, [500, 1000, 1500]);
  });

  it("never retries permanent business errors (other error_codes) or HTTP 500", async () => {
    const okPayloads = makeOkWeGamePayloads();
    for (const errCode of [10001, -1, 40001, 8000015]) {
      let equipCalls = 0;
      const sleeps: number[] = [];
      await assert.rejects(
        fetchWeGameShare(SAMPLE_SHARE_URL, {
          poster: async (method) => {
            if (method === "GetEquipments") {
              equipCalls += 1;
              return { result: { error_code: errCode, error_message: "Share expired" } };
            }
            return okPayloads[method];
          },
          retrySleep: async (ms) => {
            sleeps.push(ms);
          },
        }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.message.includes(String(errCode)),
      );
      assert.equal(equipCalls, 1, `Permanent error_code=${errCode} must not retry`);
      assert.deepEqual(sleeps, []);
    }

    // HTTP 500 on GetSkills must never retry
    let skillsHttpCalls = 0;
    await withLoopbackServer(
      (req, res) => {
        const method = (req.url ?? "").replace(/^\//, "");
        if (method === "GetSkills") {
          skillsHttpCalls += 1;
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("Internal Server Error");
          return;
        }
        const payload = okPayloads[method];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload ?? { result: { error_code: 0 } }));
      },
      async (baseUrl) => {
        const sleeps: number[] = [];
        await assert.rejects(
          fetchWeGameShare(SAMPLE_SHARE_URL, {
            apiBaseUrl: baseUrl,
            allowLoopbackForTest: true,
            retrySleep: async (ms) => {
              sleeps.push(ms);
            },
          }),
          (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
        );
        assert.equal(skillsHttpCalls, 1);
        assert.deepEqual(sleeps, []);
      },
    );
  });

  it("respects AbortSignal before request and during backoff sleep, and honors timeoutMs budget", async () => {
    const okPayloads = makeOkWeGamePayloads();

    // 1. Pre-aborted signal -> 0 calls (including non-poster HTTP path before any DNS lookup)
    let preCalls = 0;
    const preCtrl = new AbortController();
    preCtrl.abort("cancelled before start");
    await assert.rejects(
      fetchWeGameShare(SAMPLE_SHARE_URL, {
        signal: preCtrl.signal,
        poster: async (method) => {
          preCalls += 1;
          return okPayloads[method];
        },
      }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.message.includes("WeGame GetShare aborted"),
    );
    assert.equal(preCalls, 0);

    await assert.rejects(
      fetchWeGameShare(SAMPLE_SHARE_URL, {
        signal: preCtrl.signal,
        apiBaseUrl: "https://nonexistent.invalid/api",
      }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.message.includes("WeGame GetShare aborted"),
    );

    // 2. Aborted during backoff sleep -> stops immediately after attempt 1
    let midSkillCalls = 0;
    const midCtrl = new AbortController();
    await assert.rejects(
      fetchWeGameShare(SAMPLE_SHARE_URL, {
        signal: midCtrl.signal,
        retryDelaysMs: [5_000, 5_000],
        poster: async (method) => {
          if (method === "GetSkills") {
            midSkillCalls += 1;
            setTimeout(() => midCtrl.abort("user aborted"), 10);
            return { result: { error_code: 8000014, error_message: "RequestFail" } };
          }
          return okPayloads[method];
        },
      }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.message.includes("aborted"),
    );
    assert.equal(midSkillCalls, 1);

    // 3. Total timeoutMs budget exhausted after attempt 1 (deterministic clock) -> 0 retries and 0 sleeps
    let slowCalls = 0;
    let fakeClockMs = 1_000;
    const slowSleeps: number[] = [];
    await assert.rejects(
      fetchWeGameShare(SAMPLE_SHARE_URL, {
        timeoutMs: 15,
        nowMs: () => fakeClockMs,
        retrySleep: async (ms) => {
          slowSleeps.push(ms);
        },
        poster: async (method) => {
          if (method === "GetTalentTree") {
            slowCalls += 1;
            fakeClockMs += 20;
            return { result: { error_code: 8000014, error_message: "RequestFail" } };
          }
          return okPayloads[method];
        },
      }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.message.includes("8000014"),
    );
    assert.equal(slowCalls, 1);
    assert.deepEqual(slowSleeps, []);
  });

  it("guards transient error_code detection against prototype-chain inheritance", () => {
    const inheritedResult: unknown = Object.create({ error_code: 8000014 });
    assert.equal(isWeGameTransientErrorPayload({ result: inheritedResult }), false);
    assert.equal(isWeGameTransientErrorPayload({ result: { error_code: 8000014 } }), true);
    assert.equal(isWeGameTransientErrorPayload({ result: { error_code: " 8000014 " } }), true);
    assert.equal(isWeGameTransientErrorPayload({ result: { error_code: "8000014x" } }), false);
    assert.equal(isWeGameTransientErrorPayload({ result: { error_code: 0 } }), false);
    assert.equal(isWeGameTransientErrorPayload(null), false);
  });
});
