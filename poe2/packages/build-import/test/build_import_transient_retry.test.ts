// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { resolvePoe2BuildSource } from "@pob4agents/build-import";
import { AppError } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";

const SAMPLE_POE2_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" className="Ranger" ascendClassName="Deadeye" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="1,2" /></Tree>',
  "  <Items />",
  "  <Skills />",
  "</PathOfBuilding2>",
].join("\n");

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

describe("@pob4agents/build-import transient network retry on build load/import", () => {
  it("retries once after a real loopback ECONNRESET socket drop and succeeds on attempt 2", async () => {
    const server = await startLoopbackServer((req, res, attempt) => {
      if (attempt === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(SAMPLE_POE2_XML);
    });
    try {
      const sleeps: number[] = [];
      const client = createNetHttpClient({
        retrySleep: async (ms) => {
          sleeps.push(ms);
        },
      });
      const resolved = await resolvePoe2BuildSource(server.url, {
        client,
        allowLoopbackForTest: true,
      });
      assert.equal(server.getAttempts(), 2);
      assert.deepEqual(sleeps, [600]);
      assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
    } finally {
      await server.close();
    }
  });

  it("never retries HTTP 4xx/5xx status responses (404, 400, 401, 403, 429, 500)", async () => {
    for (const status of [404, 400, 401, 403, 429, 500]) {
      const server = await startLoopbackServer((_req, res) => {
        res.writeHead(status, { "Content-Type": "text/plain" });
        res.end(`status ${status}`);
      });
      try {
        const sleeps: number[] = [];
        const client = createNetHttpClient({
          retrySleep: async (ms) => {
            sleeps.push(ms);
          },
        });
        await assert.rejects(
          resolvePoe2BuildSource(server.url, {
            client,
            allowLoopbackForTest: true,
          }),
          (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
        );
        assert.equal(server.getAttempts(), 1, `HTTP ${status} must not be retried`);
        assert.deepEqual(sleeps, []);
      } finally {
        await server.close();
      }
    }
  });

  it("fails cleanly after exactly 2 attempts when consecutive transient socket resets occur", async () => {
    const server = await startLoopbackServer((req) => {
      req.socket.destroy();
    });
    try {
      const sleeps: number[] = [];
      const client = createNetHttpClient({
        retrySleep: async (ms) => {
          sleeps.push(ms);
        },
      });
      await assert.rejects(
        resolvePoe2BuildSource(server.url, {
          client,
          allowLoopbackForTest: true,
        }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
      );
      assert.equal(server.getAttempts(), 2);
      assert.deepEqual(sleeps, [600]);
    } finally {
      await server.close();
    }
  });
});
