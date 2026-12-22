// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { isRecord, readOptionalString, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  BridgeClient,
  type BridgeClientFactory,
  type EngineLaunchSpec,
} from "@pob4agents/lua-bridge";
import { DEFAULT_MAX_IDLE_WORKER_RSS_BYTES } from "@pob4agents/platform";
import { DaemonManager } from "../src/daemon/manager.js";

const SAMPLE_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" targetVersion="0_1" mainSocketGroup="1" className="Ranger" ascendClassName="Deadeye"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
  <Notes>Idle RSS recycle test build</Notes>
</PathOfBuilding2>`;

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

interface MockWorkerHooks {
  readonly onSpawn: (slotName: string, pid: number) => void;
  readonly onKill: (slotName: string, pid: number) => void;
  readonly onRpc?: (
    slotName: string,
    method: string,
    reply: (result: Record<string, unknown>) => void,
  ) => boolean;
}

function createRssTestBridgeFactory(
  runtimeDir: string,
  hooks: MockWorkerHooks,
): BridgeClientFactory {
  let nextPid = 60_000;
  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      launchSpecOverride: makeFakeLaunchSpec(),
      skipVersionProbe: true,
      spawnChild: () => {
        const pid = nextPid++;
        hooks.onSpawn(slotName, pid);

        const emitter = new EventEmitter();
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        let killed = false;
        let exitCode: number | null = null;
        let buf = "";
        let loadedCode = "";
        let loadedXml = "";

        const send = (obj: Record<string, unknown>): void => {
          if (!killed) {
            stdout.write(`${JSON.stringify(obj)}\n`);
          }
        };

        stdin.on("data", (chunk: Buffer | string) => {
          buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line.length > 0) {
              const parsed: unknown = JSON.parse(line);
              if (isRecord(parsed) && typeof parsed.id === "number") {
                const id = parsed.id;
                const method = readOptionalString(parsed, "method") ?? "";
                const params = isRecord(parsed.params) ? parsed.params : {};
                const handled = hooks.onRpc?.(slotName, method, (result) => send({ id, result }));
                if (handled !== true) {
                  if (method === "import_code") {
                    loadedCode = readOptionalString(params, "code") ?? "";
                    loadedXml = loadedCode.length > 0 ? shareCodeToXml(loadedCode) : "";
                    send({ id, result: { ok: true } });
                  } else if (method === "get_build_info") {
                    send({
                      id,
                      result: { level: 92, className: "Ranger", ascendClassName: "Deadeye" },
                    });
                  } else if (method === "save_xml") {
                    send({ id, result: { xml: loadedXml } });
                  } else if (method === "export_code") {
                    send({ id, result: { code: loadedCode } });
                  } else if (method === "get_notes") {
                    send({ id, result: { text: "Idle RSS recycle test build" } });
                  } else if (method === "red_text_probe") {
                    send({ id, result: { items: [], customMods: [] } });
                  } else {
                    send({ id, result: { ok: true } });
                  }
                }
              }
            }
            nl = buf.indexOf("\n");
          }
        });

        queueMicrotask(() => {
          send({ event: "gate_result", data: { ok: true } });
          send({ event: "hello", data: { pobVersion: "0.26.0" } });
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
              hooks.onKill(slotName, pid);
              emitter.emit("exit", 0, null);
            }
            return true;
          },
        });
        return child;
      },
    });
}

describe("CLI Daemon idle 650 MiB worker RSS recycling", () => {
  it("uses 650 MiB default ceiling, recycles idle workers above threshold without killing busy or exclusive-locked workers, and transparently rehydrates on next RPC", async () => {
    assert.equal(DEFAULT_MAX_IDLE_WORKER_RSS_BYTES, 650 * 1024 * 1024);

    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-daemon-rss-"));
    const spawnedPids: number[] = [];
    const killedPids: number[] = [];
    let reportedRss: number | null = 600 * 1024 * 1024;
    let shouldThrowRss = false;
    let holdRssRead: ReturnType<typeof createDeferred<number | null>> | null = null;
    let rssReadStarted: ReturnType<typeof createDeferred<void>> | null = null;
    let rssReadSettled: ReturnType<typeof createDeferred<void>> | null = null;
    let waitKillPid: number | null = null;
    let waitKillDeferred: ReturnType<typeof createDeferred<void>> | null = null;
    const pingReplyBox: { fn: (() => void) | null } = { fn: null };
    let pingEntered: ReturnType<typeof createDeferred<void>> | null = null;

    const manager = new DaemonManager({
      runtimeDir: rtDir,
      token: "rss-test-token",
      disableGlobalIdle: true,
      readWorkerRssBytes: async () => {
        const settledLatch = rssReadSettled;
        try {
          if (shouldThrowRss) {
            throw new Error("simulated /proc read error");
          }
          if (holdRssRead !== null) {
            rssReadStarted?.resolve();
            return await holdRssRead.promise;
          }
          return reportedRss;
        } finally {
          settledLatch?.resolve();
        }
      },
      bridgeClientFactory: createRssTestBridgeFactory(rtDir, {
        onSpawn: (_slot, pid) => {
          spawnedPids.push(pid);
        },
        onKill: (_slot, pid) => {
          killedPids.push(pid);
          if (waitKillPid === pid) {
            waitKillDeferred?.resolve();
          }
        },
        onRpc: (_slot, method, reply) => {
          if (method === "slow_probe" && pingEntered !== null) {
            pingEntered.resolve();
            pingReplyBox.fn = () => reply({ ok: true, slow: true });
            return true;
          }
          return false;
        },
      }),
    });

    try {
      const code = xmlToShareCode(SAMPLE_BUILD_XML);

      // 1. Load build with RSS below 650 MiB ceiling -> worker stays alive and is reused.
      rssReadSettled = createDeferred<void>();
      const loadRes = await manager.dispatch("load", {
        target: "main",
        source: code,
        offline: true,
      });
      assert.equal(loadRes.ok, true);
      await rssReadSettled.promise;
      rssReadSettled = null;
      assert.equal(spawnedPids.length, 1);
      const firstPid = spawnedPids[0] ?? -1;
      assert.deepEqual(killedPids, []);

      // 2. RSS read error must be swallowed without killing the worker.
      shouldThrowRss = true;
      rssReadSettled = createDeferred<void>();
      await manager.dispatch("notes", { target: "main" });
      await rssReadSettled.promise;
      rssReadSettled = null;
      shouldThrowRss = false;
      assert.deepEqual(killedPids, []);

      // 3. While slot becomes BUSY mid-RSS-check, a >650 MiB reading MUST NOT kill the busy worker.
      holdRssRead = createDeferred<number | null>();
      rssReadStarted = createDeferred<void>();
      rssReadSettled = createDeferred<void>();
      await manager.dispatch("notes", { target: "main" });
      await rssReadStarted.promise;

      pingEntered = createDeferred<void>();
      const busyRpc = manager.dispatch("bridge_rpc", {
        target: "main",
        method: "slow_probe",
        params: {},
      });
      await pingEntered.promise;
      pingEntered = null;

      // Resolve pending RSS check above 650 MiB while slow_probe holds the slot mutex.
      holdRssRead.resolve(800 * 1024 * 1024);
      holdRssRead = null;
      rssReadStarted = null;
      await rssReadSettled.promise;
      rssReadSettled = null;
      assert.deepEqual(killedPids, [], "must never kill a worker while slot mutex is held");

      // 4. Once busyRpc finishes and slot becomes idle at 720 MiB (> 650 MiB) -> recycled cleanly.
      reportedRss = 720 * 1024 * 1024;
      waitKillPid = firstPid;
      waitKillDeferred = createDeferred<void>();
      assert.ok(pingReplyBox.fn !== null);
      pingReplyBox.fn();
      pingReplyBox.fn = null;
      const busyRes = await busyRpc;
      assert.equal(busyRes.ok, true);
      await waitKillDeferred.promise;
      waitKillDeferred = null;
      assert.deepEqual(killedPids, [firstPid]);

      // 5. Next RPC on 'main' transparently respawns a fresh worker and rehydrates the build.
      reportedRss = 400 * 1024 * 1024;
      rssReadSettled = createDeferred<void>();
      const notesAfterRecycle = await manager.dispatch("notes", { target: "main" });
      assert.equal(notesAfterRecycle.ok, true);
      assert.equal(notesAfterRecycle.text, "Idle RSS recycle test build");
      await rssReadSettled.promise;
      rssReadSettled = null;
      assert.equal(spawnedPids.length, 2);
      const secondPid = spawnedPids[1] ?? -1;
      assert.notEqual(secondPid, firstPid);

      // 6. Pool-wide exclusive lock (runExclusive) MUST block RSS recycling until released,
      //    then deferred rescan recycles the oversized idle worker cleanly.
      const pool = manager.getBridgePool();
      assert.ok(pool !== null);
      holdRssRead = createDeferred<number | null>();
      rssReadStarted = createDeferred<void>();
      rssReadSettled = createDeferred<void>();
      await manager.dispatch("notes", { target: "main" });
      await rssReadStarted.promise;

      const exclusiveEntered = createDeferred<void>();
      const releaseExclusive = createDeferred<void>();
      const exclusiveTask = pool.runExclusive(async () => {
        exclusiveEntered.resolve();
        await releaseExclusive.promise;
      });
      await exclusiveEntered.promise;

      // Resolve pending RSS read at 780 MiB while exclusive barrier is held -> must NOT kill.
      holdRssRead.resolve(780 * 1024 * 1024);
      holdRssRead = null;
      rssReadStarted = null;
      await rssReadSettled.promise;
      rssReadSettled = null;
      assert.deepEqual(
        killedPids,
        [firstPid],
        "must never kill worker while pool runExclusive lock is active",
      );

      // Releasing exclusive lock triggers deferred rescan -> recycles secondPid cleanly.
      reportedRss = 780 * 1024 * 1024;
      waitKillPid = secondPid;
      waitKillDeferred = createDeferred<void>();
      releaseExclusive.resolve();
      await exclusiveTask;
      await waitKillDeferred.promise;
      assert.deepEqual(killedPids, [firstPid, secondPid]);
    } finally {
      await manager.shutdownAll();
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });
});
