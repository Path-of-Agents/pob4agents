// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  BridgeClient,
  BridgePool,
  type EngineLaunchSpec,
} from "@pob4agents/lua-bridge";

function createDeferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (err: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class StubChild extends EventEmitter implements BridgeChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 5151;
  exitCode: number | null = null;
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    this.emit("exit", 0, null);
    return true;
  }
}

function makeLaunchSpec(): EngineLaunchSpec {
  const tmp = os.tmpdir();
  return {
    exe: "mock-lua",
    args: ["_lua-host"],
    cwd: tmp,
    env: {},
    gameDir: tmp,
    dataRoot: tmp,
    bridgeLua: path.join(tmp, "bridge.lua"),
    runnerLua: path.join(tmp, "headless_runner.lua"),
    backend: "win-lua-host",
  };
}

describe("@pob4agents/lua-bridge BridgePool closeSlot and closeAll synchronization", () => {
  it("serializes closeSlot with active runOnSlot and prevents concurrent same-slot re-entry", async () => {
    const timeline: string[] = [];
    const task1Gate = createDeferred();
    const task1Entered = createDeferred();
    let clientSeq = 0;

    const pool = new BridgePool({
      initialSlots: [],
      clientFactory: (slotName) => {
        clientSeq += 1;
        const id = clientSeq;
        const client = new BridgeClient({
          slotName,
          engineDir: os.tmpdir(),
          runtimeDir: os.tmpdir(),
          launchSpecOverride: makeLaunchSpec(),
          skipVersionProbe: true,
          spawnChild: () => new StubChild(),
        });
        const origClose = client.close.bind(client);
        client.close = async () => {
          timeline.push(`client#${id}:close:start`);
          await origClose();
          timeline.push(`client#${id}:close:end`);
        };
        return client;
      },
    });

    const task1 = pool.runOnSlot("main", async () => {
      timeline.push("task1:entered");
      task1Entered.resolve();
      await task1Gate.promise;
      timeline.push("task1:exiting");
    });

    await task1Entered.promise;
    const closePromise = pool.closeSlot("main");
    const task2 = pool.runOnSlot("main", async () => {
      timeline.push("task2:entered");
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(timeline, ["task1:entered"]);

    task1Gate.resolve();
    await Promise.all([task1, closePromise, task2]);

    assert.deepEqual(timeline, [
      "task1:entered",
      "task1:exiting",
      "client#1:close:start",
      "client#1:close:end",
      "task2:entered",
    ]);
    await pool.closeAll();
  });

  it("blocks closeSlot while runExclusive holds the barrier", async () => {
    const timeline: string[] = [];
    const exclEntered = createDeferred();
    const exclGate = createDeferred();

    const pool = new BridgePool({
      initialSlots: ["main"],
      clientFactory: (slotName) =>
        new BridgeClient({
          slotName,
          engineDir: os.tmpdir(),
          runtimeDir: os.tmpdir(),
          launchSpecOverride: makeLaunchSpec(),
          skipVersionProbe: true,
          spawnChild: () => new StubChild(),
        }),
    });

    const excl = pool.runExclusive(async () => {
      timeline.push("exclusive:entered");
      exclEntered.resolve();
      await exclGate.promise;
      timeline.push("exclusive:exiting");
    });

    await exclEntered.promise;
    const closeP = pool.closeSlot("main").then(() => {
      timeline.push("closeSlot:done");
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(timeline, ["exclusive:entered"]);

    exclGate.resolve();
    await Promise.all([excl, closeP]);
    assert.deepEqual(timeline, ["exclusive:entered", "exclusive:exiting", "closeSlot:done"]);
    await pool.closeAll();
  });

  it("rejects waiters blocked on slot mutexes and runExclusive when closeAll runs", async () => {
    const taskEntered = createDeferred();
    const taskGate = createDeferred();

    const pool = new BridgePool({
      initialSlots: ["main"],
      clientFactory: (slotName) =>
        new BridgeClient({
          slotName,
          engineDir: os.tmpdir(),
          runtimeDir: os.tmpdir(),
          launchSpecOverride: makeLaunchSpec(),
          skipVersionProbe: true,
          spawnChild: () => new StubChild(),
        }),
    });

    const running = pool.runOnSlot("main", async () => {
      taskEntered.resolve();
      await taskGate.promise;
    });
    await taskEntered.promise;

    const queuedSlotRejected = assert.rejects(
      pool.runOnSlot("main", async () => "never"),
      (err: unknown) => err instanceof AppError && err.code === "POE2-BRIDGE-ERROR",
    );
    const queuedExclRejected = assert.rejects(
      pool.runExclusive(async () => "never"),
      (err: unknown) => err instanceof AppError && err.code === "POE2-BRIDGE-ERROR",
    );

    await pool.closeAll();
    await Promise.all([queuedSlotRejected, queuedExclRejected]);

    taskGate.resolve();
    await running;
  });
});
