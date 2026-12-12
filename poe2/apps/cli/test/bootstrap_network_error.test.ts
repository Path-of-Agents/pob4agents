// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import {
  createHttpFetcher,
  type HttpFetcher,
  POB2_CHANNEL_JSON_URL,
  POB2_MANIFEST_URL,
} from "@pob4agents/updater";
import { captureCli } from "./support/cli.js";

describe("@pob4agents/pob2-cli bootstrap network error classification", () => {
  it("classifies stalled timeouts, bad redirects, and ReferenceError on both default GitHub release bundles and raw manifest fallback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-boot-net-"));
    const sockets = new Set<Socket>();
    const server = http.createServer((req, res) => {
      if (req.method === "HEAD") {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.url === "/bad-redirect") {
        res.writeHead(302, { Location: "http://[::1" });
        res.end();
        return;
      }
      // Accept GET and stall so the fetcher's timeout aborts the request.
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.write('{"version":');
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr !== "string");
    const serverUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const realFetcher = createHttpFetcher({ env: {} });
      const cases: ReadonlyArray<{
        readonly label: string;
        readonly expectedUrl: string;
        readonly env: Readonly<Record<string, string>>;
      }> = [
        {
          label: "default-release-bundles",
          expectedUrl: POB2_CHANNEL_JSON_URL,
          env: { POB2_NO_CHANGELOG_NOTICE: "1" },
        },
        {
          label: "raw-manifest-fallback",
          expectedUrl: POB2_MANIFEST_URL,
          env: { POB2_NO_CHANGELOG_NOTICE: "1", POB2_USE_RELEASE_BUNDLES: "0" },
        },
      ];

      for (const tc of cases) {
        const seenHeadUrls: string[] = [];
        const stalledFetcher: HttpFetcher = (url, init) => {
          if (url === tc.expectedUrl && init?.method === "HEAD") {
            seenHeadUrls.push(url);
            return realFetcher(`${serverUrl}/probe`, { method: "HEAD", timeoutMs: 2_000 });
          }
          // Short idleTimeoutMs simulates a stalled download stream cleanly without waiting 25s.
          return realFetcher(`${serverUrl}/stalled`, { method: "GET", idleTimeoutMs: 120 });
        };

        const res = await captureCli(["bootstrap", "--json"], {
          runtimeDir: path.join(tmpDir, `rt-${tc.label}`),
          env: tc.env,
          fetcher: stalledFetcher,
        });

        assert.equal(res.code, 1, `${tc.label}: expected exit 1, got ${res.code}: ${res.stdout}`);
        assert.equal(res.stderr, "");
        assert.deepEqual(seenHeadUrls, [tc.expectedUrl]);
        const envelope = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
        assert.equal(envelope.ok, false);
        assert.equal(envelope.code, "POE2-UPDATE-ERROR");
        assert.notEqual(envelope.code, "POE2-INTERNAL-ERROR");

        // Malformed redirect Location maps to POE2-UPDATE-ERROR (exit 1).
        const badRedirectFetcher: HttpFetcher = (url, init) => {
          if (url === tc.expectedUrl && init?.method === "HEAD") {
            return realFetcher(`${serverUrl}/probe`, { method: "HEAD", timeoutMs: 2_000 });
          }
          return realFetcher(`${serverUrl}/bad-redirect`, { method: "GET", timeoutMs: 2_000 });
        };
        const redirectRes = await captureCli(["bootstrap", "--json"], {
          runtimeDir: path.join(tmpDir, `rt-redirect-${tc.label}`),
          env: tc.env,
          fetcher: badRedirectFetcher,
        });
        assert.equal(redirectRes.code, 1, redirectRes.stdout + redirectRes.stderr);
        const redirectEnv = CliErrorEnvelopeSchema.parse(JSON.parse(redirectRes.stdout));
        assert.equal(redirectEnv.code, "POE2-UPDATE-ERROR");

        // Genuine programming bug (ReferenceError) propagates un-retried as POE2-INTERNAL-ERROR (exit 5).
        let bugCalls = 0;
        const bugFetcher: HttpFetcher = async (url, init) => {
          if (url === tc.expectedUrl && init?.method === "HEAD") {
            return realFetcher(`${serverUrl}/probe`, { method: "HEAD", timeoutMs: 2_000 });
          }
          if (url === tc.expectedUrl) {
            bugCalls += 1;
            throw new ReferenceError("unexpected programming bug");
          }
          return new Promise((_resolve, reject) => {
            const onAbort = (): void =>
              reject(init?.signal?.reason ?? new DOMException("Aborted", "AbortError"));
            if (init?.signal?.aborted) {
              onAbort();
              return;
            }
            init?.signal?.addEventListener("abort", onAbort, { once: true });
          });
        };
        const bugRes = await captureCli(["bootstrap", "--json"], {
          runtimeDir: path.join(tmpDir, `rt-bug-${tc.label}`),
          env: tc.env,
          fetcher: bugFetcher,
        });
        assert.equal(bugRes.code, 5, bugRes.stdout + bugRes.stderr);
        assert.equal(bugCalls, 1, `${tc.label}: programming error must not be retried`);
        const bugEnv = CliErrorEnvelopeSchema.parse(JSON.parse(bugRes.stdout));
        assert.equal(bugEnv.code, "POE2-INTERNAL-ERROR");
      }
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
