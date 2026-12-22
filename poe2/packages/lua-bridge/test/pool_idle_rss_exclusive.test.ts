// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  BridgeClient,
  BridgePool,
  type EngineLaunchSpec,
} from "@pob4agents/lua-bridge";
import { DEFAULT_MAX_IDLE_WORKER_RSS_BYTES } from "@pob4agents/platform";

function createDeferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeFakeLaunchSpec(): EngineLaunchSpec {
  return {
    exe: process.execPath,
    args: ["-e", ""],
    cwd: os.tmpdir(),
    env: {},
    gameDir: os.tmpdir(),
    dataRoot: os.tmpdir(),
    bridgeLua: path.join(os.tmpdir(), "bridge.lua"),
    runnerLua: path.join(os.tmpdir(), "headless_runner.lua"),
    backend: "custom-cmd",
  };
}

describe("BridgePool pooled-worker idle RSS recycling across runExclusive drain", () => {
  it("defers RSS check when a pooled worker releases during runExclusive drain, keeps it alive inside exclusive, and recycles it on exclusive exit without any follow-up request", async () => {
    let nextPid = 71_000;
    const killedPids: number[] = [];
    let rssReads = 0;
    const workerRecycled = createDeferred<void>();

    const pool = new BridgePool({
      maxWorkers: 1,
      initialSlots: [],
      maxIdleWorkerRssBytes: DEFAULT_MAX_IDLE_WORKER_RSS_BYTES,
      readWorkerRssBytes: async () => {
        rssReads += 1;
        return 750 * 1024 * 1024;
      },
      clientFactory: (slotName) =>
        new BridgeClient({
          slotName,
          engineDir: os.tmpdir(),
          runtimeDir: os.tmpdir(),
          launchSpecOverride: makeFakeLaunchSpec(),
          skipVersionProbe: true,
          spawnChild: () => {
            const pid = nextPid++;
            const emitter = new EventEmitter();
            const stdin = new PassThrough();
            const stdout = new PassThrough();
            const stderr = new PassThrough();
            let killed = false;
            let exitCode: number | null = null;
            let buf = "";

            stdin.on("data", (chunk: Buffer | string) => {
              buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
              let nl = buf.indexOf("\n");
              while (nl >= 0) {
                const line = buf.slice(0, nl).trim();
                buf = buf.slice(nl + 1);
                if (line.length > 0) {
                  const parsed: unknown = JSON.parse(line);
                  if (isRecord(parsed) && typeof parsed.id === "number") {
                    stdout.write(`${JSON.stringify({ id: parsed.id, result: { ok: true } })}\n`);
                  }
                }
                nl = buf.indexOf("\n");
              }
            });

            queueMicrotask(() => {
              stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
              stdout.write(
                `${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0" } })}\n`,
              );
            });

            const child: BridgeChildProcess = Object.assign(emitter, {
              stdin,
              stdout,
              stderr,
              pid,
              get exitCode() {
                return exitCode;
              },
              get killed() {
                return killed;
              },
              kill(): boolean {
                if (!killed) {
                  killed = true;
                  exitCode = 0;
                  killedPids.push(pid);
                  workerRecycled.resolve();
                  emitter.emit("exit", 0, null);
                }
                return true;
              },
            });
            return child;
          },
        }),
    });

    try {
      // 1. Acquire pooled worker and start its child process.
      const lease = await pool.acquireWorker();
      const res = await lease.client.callRaw("ping", {});
      assert.equal(res.ok, true);
      const workerPid = lease.client.getWorkerPid();
      assert.ok(workerPid !== null);

      // 2. Start runExclusive() while the pooled worker is leased; runExclusive waits for drain.
      const exclusiveEntered = createDeferred<void>();
      const releaseExclusive = createDeferred<void>();
      let aliveInsideExclusive = false;
      const exclusivePromise = pool.runExclusive(async () => {
        aliveInsideExclusive = lease.client.isAlive();
        exclusiveEntered.resolve();
        await releaseExclusive.promise;
      });

      // Let runExclusive enter its pool-drain wait before releasing the lease.
      await new Promise((resolve) => setImmediate(resolve));

      // 3. Release worker during runExclusive drain -> must defer RSS check and NOT kill inside exclusive.
      lease.release();
      await exclusiveEntered.promise;
      assert.equal(
        aliveInsideExclusive,
        true,
        "pooled worker must stay alive while runExclusive holds barrier",
      );
      assert.equal(rssReads, 0, "RSS check must stay deferred while exclusiveActive is true");
      assert.deepEqual(killedPids, []);

      // 4. End runExclusive with NO follow-up worker requests -> rescanDeferred must recycle the oversized worker.
      releaseExclusive.resolve();
      await exclusivePromise;
      await workerRecycled.promise;

      assert.equal(rssReads, 1);
      assert.deepEqual(killedPids, [workerPid]);
      assert.equal(lease.client.isAlive(), false);
    } finally {
      await pool.closeAll();
    }
  });
});
