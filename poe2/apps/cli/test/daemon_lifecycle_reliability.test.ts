// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { loadTreeVizBaseMap } from "@pob4agents/analyzer";
import { AppError, isRecord, TOKEN_HEADER, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
  loadParsedBundledOrEngineTree,
  loadTreeGraphFromTree,
} from "@pob4agents/lua-bridge";
import {
  acquireDaemonStartLock,
  CLI_VERSION,
  callDaemon,
  DaemonManager,
  getDaemonStatus,
  httpPostRpc,
  readDaemonState,
  releaseDaemonStartLock,
  resolveSlotRecoveryPath,
  startDaemonServer,
  stopDaemon,
  writeDaemonState,
} from "@pob4agents/pob2-cli";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import {
  installDaemonProcessLogging,
  resolveDaemonBootErrorPath,
  resolveDaemonLogPath,
} from "../src/daemon/process_logging.js";
import { readDaemonBootError, resolveDaemonStatePath } from "../src/daemon/runtime.js";
import { readSlotRecoveryFile } from "../src/daemon/slot_recovery.js";
import { captureCli } from "./support/cli.js";

const CURRENT_HANDSHAKE = { protocol: DAEMON_PROTOCOL_VERSION, cli_version: CLI_VERSION };

interface MockWorkerHooks {
  readonly startedSlots: string[];
  readonly killedSlots: string[];
  onKill?: ((slotName: string) => void) | undefined;
  onMethod?: ((slotName: string, method: string) => void) | undefined;
}

function buildMinimalXml(level = 85, className = "Witch"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="${level}" targetVersion="0_1" mainSocketGroup="1" className="${className}" ascendClassName="None"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="1001"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1" label="Spark"><Gem nameSpec="Spark" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
}

function createMockBridgeFactory(runtimeDir: string, hooks: MockWorkerHooks): BridgeClientFactory {
  const createSpawner = (slotName: string): BridgeChildSpawner => {
    return () => {
      hooks.startedSlots.push(slotName);
      const emitter = new EventEmitter();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const decoder = new StringDecoder("utf8");
      let buf = "";
      let killed = false;
      let exitCode: number | null = null;
      let currentCode = xmlToShareCode(buildMinimalXml());

      stdin.on("data", (chunk: Buffer | string) => {
        buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          const parsed: unknown = line.length > 0 ? JSON.parse(line) : null;
          if (
            isRecord(parsed) &&
            typeof parsed.id === "number" &&
            typeof parsed.method === "string"
          ) {
            hooks.onMethod?.(slotName, parsed.method);
            const params = isRecord(parsed.params) ? parsed.params : {};
            let result: Record<string, unknown> = { ok: true };
            if (parsed.method === "version") {
              result = { pobVersion: "0.28.1-test", bridge: "2.0.0", caps: {} };
            } else if (parsed.method === "import_code") {
              if (typeof params.code === "string" && params.code.length > 0) {
                currentCode = params.code;
              }
              result = { ok: true };
            } else if (parsed.method === "export_code") {
              result = { code: currentCode };
            } else if (parsed.method === "save_xml") {
              result = { xml: buildMinimalXml() };
            } else if (parsed.method === "get_build_info") {
              result = {
                level: 85,
                classId: 1,
                className: "Witch",
                ascendClassName: "None",
                treeVersion: "1_0",
              };
            } else if (parsed.method === "get_stats") {
              result = { stats: { CombinedDPS: 10_000, TotalEHP: 20_000, Life: 2000 } };
            } else if (parsed.method === "list_skills") {
              result = {
                activeSkillSetId: 1,
                mainSocketGroup: 1,
                groups: [],
                skillWeaponSets: [],
                skillSets: [],
                activeSkillDetails: [],
              };
            } else if (parsed.method === "list_items") {
              result = { activeItemSetId: 1, slots: [], items: [], itemSets: [] };
            } else if (parsed.method === "get_tree_state") {
              result = { allocatedNodes: [1001], classId: 1, ascendClassId: 0, treeVersion: "1_0" };
            } else if (parsed.method === "get_config") {
              result = { inputs: {}, customMods: "" };
            } else if (parsed.method === "deep_audit_probe") {
              result = {
                ok: true,
                redText: [],
                unsimulated: [],
                spirit: { total: 100, reserved: 0, unreserved: 100, reservations: [] },
              };
            }
            stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
          }
          idx = buf.indexOf("\n");
        }
      });

      queueMicrotask(() => {
        stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
        stdout.write(
          `${JSON.stringify({ event: "hello", data: { pobVersion: "0.28.1-test", bridge: "2.0.0" } })}\n`,
        );
      });

      const child: BridgeChildProcess = Object.assign(emitter, {
        stdin,
        stdout,
        stderr,
        pid: 99991,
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
            hooks.killedSlots.push(slotName);
            hooks.onKill?.(slotName);
            emitter.emit("exit", 0, null);
          }
          return true;
        },
      });
      return child;
    };
  };

  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: createSpawner(slotName),
      launchSpecOverride: {
        exe: "mock-luajit",
        args: [],
        cwd: runtimeDir,
        env: {},
        gameDir: runtimeDir,
        dataRoot: runtimeDir,
        bridgeLua: path.join(runtimeDir, "bridge.lua"),
        runnerLua: path.join(runtimeDir, "runner.lua"),
        backend: "custom-cmd",
      },
    });
}

function buildMinimalTreeLua(node1001Name: string, includeNode1002: boolean): string {
  const extraNode = includeNode1002
    ? `
    [1002] = {
      skill = 1002,
      name = "Second Surge",
      isNotable = true,
      group = 1,
      orbit = 1,
      orbitIndex = 2,
      stats = { "+20% increased Spell Damage" },
      connections = { { id = 1001, orbit = 0 } },
    },`
    : "";
  return `return {
  classes = {
    [1] = {
      name = "Witch",
      base_str = 7,
      base_dex = 7,
      base_int = 15,
      ascendancies = {},
    },
  },
  constants = {
    orbitRadii = { 0, 82, 162 },
    skillsPerOrbit = { 1, 12, 24 },
  },
  groups = {
    [1] = { x = 0, y = 0, orbits = { 0, 1 }, nodes = { 1000, 1001${includeNode1002 ? ", 1002" : ""} } },
  },
  jewelSlots = {},
  nodes = {
    [1000] = {
      skill = 1000,
      name = "WITCH",
      classStartIndex = 0,
      group = 1,
      orbit = 0,
      orbitIndex = 0,
      stats = {},
      connections = { { id = 1001, orbit = 0 } },
    },
    [1001] = {
      skill = 1001,
      name = "${node1001Name}",
      isNotable = true,
      group = 1,
      orbit = 1,
      orbitIndex = 1,
      stats = { "+10 to Intelligence" },
      connections = { { id = 1000, orbit = 0 }${includeNode1002 ? ", { id = 1002, orbit = 0 }" : ""} },
    },${extraNode}
  },
}
`;
}

function listenTcpBlocker(): Promise<{ readonly port: number; close(): Promise<void> }> {
  const blocker = net.createServer();
  return new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", () => {
      const addr = blocker.address();
      const port = addr !== null && typeof addr === "object" ? addr.port : 0;
      resolve({
        port,
        close: () => new Promise<void>((done) => blocker.close(() => done())),
      });
    });
  });
}

describe("daemon lifecycle reliability hardening", () => {
  it("redirects daemon stdio logs to daemon_poe2.log with secret redaction and captures fatal uncaught errors into daemon_boot_error.json", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-log-"));
    try {
      const fakeProc = new EventEmitter();
      const outStream = new PassThrough();
      const errStream = new PassThrough();
      const origOutWrite = outStream.write;
      const origErrWrite = errStream.write;
      const fatalEvents: Array<{ readonly source: string; readonly reason: unknown }> = [];

      const handle = installDaemonProcessLogging(runtimeDir, {
        platform: "win32",
        redirectStdio: true,
        exitOnFatal: false,
        targetProcess: fakeProc,
        stdoutStream: outStream,
        stderrStream: errStream,
        onFatal: (reason, source) => {
          fatalEvents.push({ source, reason });
        },
      });

      outStream.write("daemon stdout diagnostic\n");
      errStream.write("stderr leak POESESSID=0123456789abcdef0123456789abcdef\n");
      fakeProc.emit(
        "uncaughtException",
        new Error("boot crash POESESSID=deadbeefdeadbeefdeadbeefdeadbeef"),
      );

      const logContent = fs.readFileSync(resolveDaemonLogPath(runtimeDir), "utf8");
      assert.ok(logContent.includes("daemon process initialized"));
      assert.ok(logContent.includes("daemon stdout diagnostic"));
      assert.ok(!logContent.includes("0123456789abcdef0123456789abcdef"));
      assert.ok(!logContent.includes("deadbeefdeadbeefdeadbeefdeadbeef"));
      assert.ok(logContent.includes("FATAL (uncaughtException"));

      const bootErr = readDaemonBootError(runtimeDir);
      assert.notEqual(bootErr, null);
      assert.equal(bootErr?.source, "uncaughtException");
      assert.equal(bootErr?.pid, process.pid);
      assert.ok(typeof bootErr?.error === "string" && !bootErr.error.includes("deadbeef"));
      assert.equal(fatalEvents.length, 1);

      handle.cleanup();
      assert.equal(outStream.write, origOutWrite);
      assert.equal(errStream.write, origErrWrite);

      // Verify unhandledRejection capture on a fresh install.
      const handle2 = installDaemonProcessLogging(runtimeDir, {
        platform: "linux",
        redirectStdio: false,
        exitOnFatal: false,
        targetProcess: fakeProc,
        onFatal: (reason, source) => {
          fatalEvents.push({ source, reason });
        },
      });
      fakeProc.emit("unhandledRejection", new Error("async boot failure"));
      const bootErr2 = readDaemonBootError(runtimeDir);
      assert.equal(bootErr2?.source, "unhandledRejection");
      assert.ok(
        typeof bootErr2?.error === "string" && bootErr2.error.includes("async boot failure"),
      );
      assert.equal(fatalEvents.length, 2);
      handle2.cleanup();

      // End-to-end background _daemon spawn must populate daemon_poe2.log on Windows and POSIX.
      const spawnRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-winlog-"));
      const env = { POB2_RUNTIME_DIR: spawnRt, POB2_NO_CHANGELOG_NOTICE: "1" };
      try {
        const statusRes = await captureCli(["status", "--json"], { runtimeDir: spawnRt, env });
        assert.equal(statusRes.code, 0, statusRes.stdout + statusRes.stderr);
        const logPath = resolveDaemonLogPath(spawnRt);
        assert.equal(
          fs.existsSync(logPath),
          true,
          "background _daemon must create daemon_poe2.log",
        );
        const spawnedLog = fs.readFileSync(logPath, "utf8");
        assert.ok(spawnedLog.includes("daemon process initialized"));
        assert.ok(spawnedLog.includes("pob2 daemon listening on"));
      } finally {
        await stopDaemon({ runtimeDir: spawnRt, env }).catch(() => undefined);
        fs.rmSync(spawnRt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("writes daemon_boot_error.json, closes warmed workers, preserves recovery on listen/writeState failures, and fails ensureDaemonStarted fast", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-bootfail-"));
    const blocker = await listenTcpBlocker();
    try {
      // Seed an existing slot recovery file to ensure failed boot does not wipe it.
      fs.writeFileSync(
        resolveSlotRecoveryPath(runtimeDir),
        JSON.stringify({
          version: 1,
          slots: {
            main: {
              committedCode: xmlToShareCode(buildMinimalXml()),
              sourceLabel: "seed.xml",
              rev: 2,
              updatedAt: new Date().toISOString(),
            },
          },
        }),
        "utf8",
      );

      // (a) httpServer.listen failure (EADDRINUSE) with warmed main worker.
      const listenHooks: MockWorkerHooks = { startedSlots: [], killedSlots: [] };
      await assert.rejects(
        startDaemonServer({
          runtimeDir,
          host: "127.0.0.1",
          port: blocker.port,
          warmMainWorker: true,
          disableGlobalIdle: true,
          bridgeClientFactory: createMockBridgeFactory(runtimeDir, listenHooks),
        }),
      );
      assert.deepEqual(listenHooks.startedSlots, ["main"]);
      assert.deepEqual(
        listenHooks.killedSlots,
        ["main"],
        "warmed worker must be released on listen failure",
      );
      const listenErr = readDaemonBootError(runtimeDir);
      assert.notEqual(listenErr, null, "daemon_boot_error.json must be written on listen failure");
      assert.ok(typeof listenErr?.error === "string" && listenErr.error.length > 0);
      assert.ok(
        readSlotRecoveryFile(runtimeDir).main !== undefined,
        "failed boot must preserve slots_recovery.json",
      );

      // (b) writeDaemonState failure (state file path occupied by a directory).
      const stateDirRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-statefail-"));
      try {
        fs.mkdirSync(resolveDaemonStatePath(stateDirRt));
        const stateHooks: MockWorkerHooks = { startedSlots: [], killedSlots: [] };
        await assert.rejects(
          startDaemonServer({
            runtimeDir: stateDirRt,
            host: "127.0.0.1",
            port: 0,
            warmMainWorker: true,
            disableGlobalIdle: true,
            bridgeClientFactory: createMockBridgeFactory(stateDirRt, stateHooks),
          }),
        );
        assert.deepEqual(stateHooks.startedSlots, ["main"]);
        assert.deepEqual(
          stateHooks.killedSlots,
          ["main"],
          "warmed worker must be released on writeDaemonState failure",
        );
        assert.notEqual(
          readDaemonBootError(stateDirRt),
          null,
          "daemon_boot_error.json must be written on writeDaemonState failure",
        );
      } finally {
        fs.rmSync(stateDirRt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }

      // (c) End-to-end ensureDaemonStarted fast-fail when spawned _daemon hits EADDRINUSE.
      const fastFailRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-fastfail-"));
      try {
        const startedAt = Date.now();
        await assert.rejects(
          getDaemonStatus({
            runtimeDir: fastFailRt,
            startupTimeoutMs: 12_000,
            env: {
              ...process.env,
              POB2_RUNTIME_DIR: fastFailRt,
              POB2_DAEMON_PORT: String(blocker.port),
              POB2_NO_CHANGELOG_NOTICE: "1",
            },
          }),
          (err: unknown) => err instanceof AppError && !err.message.includes("Timed out after"),
        );
        assert.equal(fs.existsSync(resolveDaemonBootErrorPath(fastFailRt)), true);
        assert.ok(
          Date.now() - startedAt < 10_000,
          "ensureDaemonStarted must fail fast via daemon_boot_error.json",
        );
      } finally {
        fs.rmSync(fastFailRt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    } finally {
      await blocker.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("propagates non-EEXIST start-lock errors and retries lock acquisition when a lock holder releases without starting a daemon", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-lock-"));
    try {
      for (const code of ["EACCES", "EROFS", "ENOSPC"] as const) {
        assert.throws(
          () =>
            acquireDaemonStartLock(runtimeDir, {
              tryAcquire: () => {
                throw Object.assign(new Error(`simulated ${code}`), { code });
              },
            }),
          (err: unknown) => isRecord(err) && err.code === code,
        );
      }
      assert.equal(
        acquireDaemonStartLock(runtimeDir, {
          tryAcquire: () => {
            throw Object.assign(new Error("exists"), { code: "EEXIST" });
          },
        }),
        null,
      );

      // Hold the real start lock, kick off a waiting caller, then release without starting a daemon.
      const holderToken = acquireDaemonStartLock(runtimeDir);
      assert.notEqual(holderToken, null);
      assert.equal(acquireDaemonStartLock(runtimeDir), null);

      const env = { ...process.env, POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const releaseTimer = setTimeout(() => {
        if (holderToken !== null) {
          releaseDaemonStartLock(runtimeDir, holderToken);
        }
      }, 120);

      try {
        const pingRes = await callDaemon("ping", {}, { runtimeDir, env, startupTimeoutMs: 12_000 });
        assert.equal(pingRes.pong, true);
      } finally {
        clearTimeout(releaseTimer);
        await stopDaemon({ runtimeDir, env }).catch(() => undefined);
      }
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("preserves slots_recovery.json on failed stopDaemon and removes it after confirmed stop or stale cleanup", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-stoprec-"));
    const writeSeedRecovery = (): void => {
      fs.writeFileSync(
        resolveSlotRecoveryPath(runtimeDir),
        JSON.stringify({
          version: 1,
          slots: {
            main: {
              committedCode: xmlToShareCode(buildMinimalXml()),
              sourceLabel: "important.xml",
              rev: 3,
              updatedAt: new Date().toISOString(),
            },
          },
        }),
        "utf8",
      );
    };

    const droppingServer = net.createServer((socket) => {
      socket.once("data", () => socket.destroy());
    });
    await new Promise<void>((resolve) => droppingServer.listen(0, "127.0.0.1", resolve));
    const dropAddr = droppingServer.address();
    const dropPort = dropAddr !== null && typeof dropAddr === "object" ? dropAddr.port : 0;

    const busyServer = http.createServer((_req, res) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, game: "poe2", error: "busy shutting down" }));
    });
    await new Promise<void>((resolve) => busyServer.listen(0, "127.0.0.1", resolve));
    const busyAddr = busyServer.address();
    const busyPort = busyAddr !== null && typeof busyAddr === "object" ? busyAddr.port : 0;

    try {
      // (a) Transport drop during stop must preserve slots_recovery.json.
      writeSeedRecovery();
      writeDaemonState(runtimeDir, {
        game: "poe2",
        pid: process.pid,
        host: "127.0.0.1",
        port: dropPort,
        token: "t".repeat(64),
        started_at: new Date().toISOString(),
        pob_dir: runtimeDir,
        ...CURRENT_HANDSHAKE,
      });
      await assert.rejects(
        stopDaemon({ runtimeDir, timeoutMs: 3_000 }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-DAEMON-ERROR",
      );
      assert.equal(readSlotRecoveryFile(runtimeDir).main?.sourceLabel, "important.xml");

      // (b) Daemon HTTP 500 rejection of stop must preserve slots_recovery.json.
      writeDaemonState(runtimeDir, {
        game: "poe2",
        pid: process.pid,
        host: "127.0.0.1",
        port: busyPort,
        token: "t".repeat(64),
        started_at: new Date().toISOString(),
        pob_dir: runtimeDir,
        ...CURRENT_HANDSHAKE,
      });
      await assert.rejects(
        stopDaemon({ runtimeDir, timeoutMs: 3_000 }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-DAEMON-ERROR",
      );
      assert.equal(readSlotRecoveryFile(runtimeDir).main?.sourceLabel, "important.xml");

      // (c) Confirmed stop against a live daemon server clears slots_recovery.json.
      const running = await startDaemonServer({
        runtimeDir,
        disableGlobalIdle: true,
        offline: true,
      });
      try {
        await httpPostRpc(running.host, running.port, running.token, {
          action: "load",
          params: { target: "main", xml: buildMinimalXml(), sourceLabel: "live.xml" },
        });
        assert.equal(readSlotRecoveryFile(runtimeDir).main?.sourceLabel, "live.xml");

        const stopRes = await stopDaemon({ runtimeDir, timeoutMs: 5_000 });
        assert.equal(stopRes.stopped, true);
        await running.stop();
        assert.equal(fs.existsSync(resolveSlotRecoveryPath(runtimeDir)), false);
      } finally {
        await running.stop();
      }
    } finally {
      await new Promise<void>((resolve) => droppingServer.close(() => resolve()));
      await new Promise<void>((resolve) => busyServer.close(() => resolve()));
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("closes HTTP server and idle keep-alive sockets and bridge pool before removing daemon_poe2.json", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-shutdown-order-"));
    const orderObservations: {
      httpListeningDuringPoolClose: boolean | null;
      stateFilePresentDuringPoolClose: boolean | null;
    } = {
      httpListeningDuringPoolClose: null,
      stateFilePresentDuringPoolClose: null,
    };

    let runningRef: { readonly httpServer: http.Server } | null = null;
    const hooks: MockWorkerHooks = {
      startedSlots: [],
      killedSlots: [],
      onKill: () => {
        orderObservations.httpListeningDuringPoolClose =
          runningRef !== null ? runningRef.httpServer.listening : null;
        orderObservations.stateFilePresentDuringPoolClose = fs.existsSync(
          resolveDaemonStatePath(runtimeDir),
        );
      },
    };

    const running = await startDaemonServer({
      runtimeDir,
      disableGlobalIdle: true,
      offline: true,
      warmMainWorker: true,
      bridgeClientFactory: createMockBridgeFactory(runtimeDir, hooks),
    });
    runningRef = running;

    const keepAliveAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 30_000 });
    try {
      // Establish an idle HTTP/1.1 keep-alive connection against the daemon.
      await new Promise<void>((resolve, reject) => {
        const body = Buffer.from(JSON.stringify({ action: "ping", params: {} }), "utf8");
        const req = http.request(
          {
            hostname: running.host,
            port: running.port,
            path: "/rpc",
            method: "POST",
            agent: keepAliveAgent,
            headers: {
              "Content-Type": "application/json",
              "Content-Length": String(body.length),
              [TOKEN_HEADER]: running.token,
            },
          },
          (res) => {
            res.resume();
            res.on("end", () => {
              assert.equal(res.statusCode, 200);
              resolve();
            });
          },
        );
        req.on("error", reject);
        req.write(body);
        req.end();
      });

      const stopStarted = Date.now();
      await running.stop();
      const elapsedMs = Date.now() - stopStarted;

      assert.ok(elapsedMs < 3_000, `shutdown with idle keep-alive socket stalled (${elapsedMs}ms)`);
      assert.equal(
        orderObservations.httpListeningDuringPoolClose,
        false,
        "HTTP server must close before bridgePool.closeAll()",
      );
      assert.equal(
        orderObservations.stateFilePresentDuringPoolClose,
        true,
        "daemon_poe2.json must still exist until after HTTP server and bridgePool finish closing",
      );
      assert.equal(
        readDaemonState(runtimeDir),
        null,
        "daemon_poe2.json must be removed once shutdown completes",
      );
    } finally {
      keepAliveAgent.destroy();
      await running.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("enforces consistent HTTP headersTimeout and bounded RPC body read timeout on stalled partial requests", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-http-timeouts-"));
    try {
      // (a) Default timeout invariants on standard daemon server.
      const defaultSrv = await startDaemonServer({
        runtimeDir,
        disableGlobalIdle: true,
        offline: true,
      });
      try {
        assert.equal(defaultSrv.httpServer.headersTimeout, 10_000);
        assert.ok(defaultSrv.httpServer.keepAliveTimeout < defaultSrv.httpServer.headersTimeout);
        assert.ok(defaultSrv.httpServer.requestTimeout >= defaultSrv.httpServer.headersTimeout);
      } finally {
        await defaultSrv.stop();
      }

      // (b) Stalled partial headers rejected cleanly by headersTimeout.
      const shortSrv = await startDaemonServer({
        runtimeDir,
        disableGlobalIdle: true,
        offline: true,
        headersTimeoutMs: 200,
        bodyReadTimeoutMs: 250,
      });
      try {
        const headerRes = await new Promise<string>((resolve, reject) => {
          const sock = net.createConnection({ host: shortSrv.host, port: shortSrv.port }, () => {
            sock.write("POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\n");
          });
          let data = "";
          sock.setEncoding("utf8");
          sock.on("data", (chunk: string) => {
            data += chunk;
          });
          sock.on("close", () => resolve(data));
          sock.on("error", () => resolve(data));
          const guard = setTimeout(() => {
            sock.destroy();
            reject(new Error("stalled partial headers were not closed by headersTimeout"));
          }, 4_000);
          sock.once("close", () => clearTimeout(guard));
        });
        assert.ok(
          headerRes.length === 0 || headerRes.includes("408"),
          `expected clean close or 408 on stalled headers, got: ${headerRes}`,
        );

        // (c) Valid headers followed by stalled partial body rejected cleanly with HTTP 408.
        const bodyRes = await new Promise<string>((resolve, reject) => {
          const sock = net.createConnection({ host: shortSrv.host, port: shortSrv.port }, () => {
            sock.write(
              [
                "POST /rpc HTTP/1.1",
                "Host: 127.0.0.1",
                "Content-Type: application/json",
                `Content-Length: 500`,
                `${TOKEN_HEADER}: ${shortSrv.token}`,
                "",
                '{"action":',
              ].join("\r\n"),
            );
          });
          let data = "";
          sock.setEncoding("utf8");
          sock.on("data", (chunk: string) => {
            data += chunk;
          });
          sock.on("close", () => resolve(data));
          sock.on("error", () => resolve(data));
          const guard = setTimeout(() => {
            sock.destroy();
            reject(new Error("stalled partial body was not rejected by bodyReadTimeout"));
          }, 4_000);
          sock.once("close", () => clearTimeout(guard));
        });
        assert.ok(bodyRes.includes("408"), `expected HTTP 408 on stalled body, got: ${bodyRes}`);
        assert.ok(bodyRes.includes("timed out"));
      } finally {
        await shortSrv.stop();
      }
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("never persists ephemeral slots into slots_recovery.json even mid-run or across simulated crashes", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-ephemeral-rec-"));
    const hooks: MockWorkerHooks = { startedSlots: [], killedSlots: [] };
    let recoverySlotsSeenMidExtreme: string[] | null = null;
    hooks.onMethod = (slotName, method) => {
      if (slotName.startsWith("extreme-tmp-") && method === "get_stats") {
        recoverySlotsSeenMidExtreme = Object.keys(readSlotRecoveryFile(runtimeDir)).sort();
      }
    };

    const manager = new DaemonManager({
      runtimeDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
      bridgeClientFactory: createMockBridgeFactory(runtimeDir, hooks),
    });

    try {
      await manager.dispatch("load", {
        target: "main",
        xml: buildMinimalXml(80, "Witch"),
        sourceLabel: "main.xml",
      });
      assert.deepEqual(Object.keys(readSlotRecoveryFile(runtimeDir)), ["main"]);

      // Explicit ephemeral slot flag + extreme-tmp-* prefix must both be excluded from disk recovery.
      manager.getSlotRecord("custom-scratch").ephemeral = true;
      await manager.dispatch("load", {
        target: "custom-scratch",
        xml: buildMinimalXml(90, "Ranger"),
        sourceLabel: "scratch.xml",
      });
      await manager.dispatch("load", {
        target: "extreme-tmp-deadbeef",
        xml: buildMinimalXml(91, "Ranger"),
        sourceLabel: "temp.xml",
      });
      manager.persistSlotsRecovery();

      const onDiskAfterLoads = readSlotRecoveryFile(runtimeDir);
      assert.deepEqual(Object.keys(onDiskAfterLoads), ["main"]);

      // Live extreme RPC with direct source must not leak extreme-tmp-* mid-run either.
      await manager.dispatch("extreme", {
        source: xmlToShareCode(buildMinimalXml(92, "Witch")),
        profile: "budget",
        autonomous: true,
        offline: true,
        max_rounds: 1,
        max_seconds: 10,
      });
      assert.deepEqual(recoverySlotsSeenMidExtreme, ["main"]);
      assert.deepEqual(Object.keys(readSlotRecoveryFile(runtimeDir)), ["main"]);

      // Simulate ungraceful crash restart (do NOT call shutdownAll before constructing a new manager).
      const restarted = new DaemonManager({
        runtimeDir,
        token: "t".repeat(64),
        offline: true,
        disableGlobalIdle: true,
        env: { POB2_RUNTIME_DIR: runtimeDir },
        bridgeClientFactory: createMockBridgeFactory(runtimeDir, {
          startedSlots: [],
          killedSlots: [],
        }),
      });
      try {
        const status = restarted.buildStatusPayload();
        assert.ok(isRecord(status.slots));
        assert.deepEqual(Object.keys(status.slots).sort(), ["compare", "main"]);
      } finally {
        await restarted.shutdownAll();
      }
    } finally {
      await manager.shutdownAll();
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("clears in-process passive tree caches (treeGraphCache, parsedTreeMemoryCache, BASE_MAP_CACHE) during daemon update", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-update-cache-"));
    const runtimeDir = path.join(tmp, "rt");
    const engineDir = path.join(tmp, "engine");
    const treeDir = path.join(engineDir, "PoE2", "TreeData", "1_0");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(treeDir, { recursive: true });

    const treeLuaPath = path.join(treeDir, "tree.lua");
    const fixedTime = new Date(Math.floor(Date.now() / 1000) * 1000);
    fs.writeFileSync(treeLuaPath, buildMinimalTreeLua("Old Arcana", false), "utf8");
    fs.utimesSync(treeLuaPath, fixedTime, fixedTime);

    const hooks: MockWorkerHooks = { startedSlots: [], killedSlots: [] };
    const manager = new DaemonManager({
      runtimeDir,
      engineDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
      bridgeClientFactory: createMockBridgeFactory(runtimeDir, hooks),
    });

    try {
      // 1. Populate all three in-process tree caches from the initial tree.lua.
      const graphBefore = loadTreeGraphFromTree(engineDir, "1_0");
      assert.notEqual(graphBefore, null);
      assert.equal(graphBefore?.validNodeIds.has(1002), false);

      const parsedBefore = loadParsedBundledOrEngineTree({
        engineDir,
        preferBundled: false,
        runtimeDir,
      });
      assert.notEqual(parsedBefore, null);
      assert.equal(parsedBefore?.bundle.source, "engine_tree_lua");
      const parsedBeforeHit = loadParsedBundledOrEngineTree({
        engineDir,
        preferBundled: false,
        runtimeDir,
      });
      assert.equal(parsedBeforeHit?.cacheStatus, "memory");

      const baseMapBefore = loadTreeVizBaseMap({
        engineDir,
        preferBundled: false,
        className: "Witch",
      });
      assert.equal(baseMapBefore.source, "engine_tree_lua");
      assert.equal(baseMapBefore.nodes.get(1001)?.name, "Old Arcana");
      assert.equal(baseMapBefore.nodes.has(1002), false);

      // 2. Replace tree.lua on disk while preserving the exact original mtime.
      fs.writeFileSync(treeLuaPath, buildMinimalTreeLua("Reforged Arcana", true), "utf8");
      fs.utimesSync(treeLuaPath, fixedTime, fixedTime);

      // Confirm stale caches still return the old tree before daemon update runs.
      assert.equal(loadTreeGraphFromTree(engineDir, "1_0")?.validNodeIds.has(1002), false);
      assert.equal(
        loadTreeVizBaseMap({ engineDir, preferBundled: false, className: "Witch" }).nodes.get(1001)
          ?.name,
        "Old Arcana",
      );

      // 3. Dispatch daemon `update` (offline=true still executes withEnginesStopped + cache clear).
      await manager.dispatch("update", { offline: true });

      // 4. Verify all three in-process tree caches were invalidated and now read the updated tree.lua.
      const graphAfter = loadTreeGraphFromTree(engineDir, "1_0");
      assert.equal(graphAfter?.validNodeIds.has(1002), true);

      const parsedAfter = loadParsedBundledOrEngineTree({
        engineDir,
        preferBundled: false,
        runtimeDir,
      });
      assert.notEqual(parsedAfter?.cacheStatus, "memory");
      assert.equal(parsedAfter?.bundle.graph.validNodeIds.has(1002), true);

      const baseMapAfter = loadTreeVizBaseMap({
        engineDir,
        preferBundled: false,
        className: "Witch",
      });
      assert.equal(baseMapAfter.nodes.get(1001)?.name, "Reforged Arcana");
      assert.equal(baseMapAfter.nodes.has(1002), true);
    } finally {
      await manager.shutdownAll();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
