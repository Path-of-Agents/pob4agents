// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, TOKEN_HEADER, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import {
  CLI_VERSION,
  callDaemon,
  httpPostRpc,
  readDaemonState,
  startDaemonServer,
  stopDaemon,
  writeDaemonState,
} from "@pob4agents/pob2-cli";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import {
  installDaemonProcessLogging,
  resolveDaemonLogPath,
} from "../src/daemon/process_logging.js";
import {
  readDaemonBootClaim,
  readDaemonBootError,
  resolveDaemonStatePath,
  writeDaemonBootClaim,
} from "../src/daemon/runtime.js";
import {
  readSlotRecoveryFile,
  removeSlotRecoveryFileIfOwned,
} from "../src/daemon/slot_recovery.js";

const CURRENT_HANDSHAKE = { protocol: DAEMON_PROTOCOL_VERSION, cli_version: CLI_VERSION };

function buildMinimalXml(level: number, className = "Witch"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="${level}" targetVersion="0_1" mainSocketGroup="1" class="${className}" ascendClassName="None"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="1001"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1" label="Spark"><Gem nameSpec="Spark" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
}

function createSlowCloseBridgeFactory(
  runtimeDir: string,
  options: {
    readonly onKillStarted?: () => void;
    readonly releaseExitPromise?: Promise<void>;
  } = {},
): BridgeClientFactory {
  const createSpawner = (): BridgeChildSpawner => () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new StringDecoder("utf8");
    let buf = "";
    let killed = false;
    let exitCode: number | null = null;
    let currentCode = xmlToShareCode(buildMinimalXml(80));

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
          const params = isRecord(parsed.params) ? parsed.params : {};
          let result: Record<string, unknown> = { ok: true };
          if (parsed.method === "version") {
            result = { pobVersion: "0.28.1-test", bridge: "2.0.0", caps: {} };
          } else if (parsed.method === "import_code") {
            if (typeof params.code === "string" && params.code.length > 0) {
              currentCode = params.code;
            }
          } else if (parsed.method === "export_code") {
            result = { code: currentCode };
          } else if (parsed.method === "get_build_info") {
            result = {
              level: 80,
              classId: 1,
              className: "Witch",
              ascendClassName: "None",
              treeVersion: "1_0",
            };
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
      pid: 99992,
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      kill(): boolean {
        if (!killed) {
          killed = true;
          options.onKillStarted?.();
          const finishExit = (): void => {
            exitCode = 0;
            emitter.emit("exit", 0, null);
          };
          if (options.releaseExitPromise !== undefined) {
            void options.releaseExitPromise.then(finishExit);
          } else {
            finishExit();
          }
        }
        return true;
      },
    });
    return child;
  };

  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: createSpawner(),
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

function listenMockHealthDaemon(token: string): Promise<{
  readonly port: number;
  close(): Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const parsed: unknown = body.length > 0 ? JSON.parse(body) : {};
      const action = isRecord(parsed) && typeof parsed.action === "string" ? parsed.action : "";
      if (req.headers[TOKEN_HEADER.toLowerCase()] !== token) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, game: "poe2", error: "unauthorized" }));
        return;
      }
      const result =
        action === "ping"
          ? { ok: true, game: "poe2", pong: true, pid: process.pid }
          : { ok: true, game: "poe2", alive: true, pid: process.pid };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, game: "poe2", result }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr !== null && typeof addr === "object" ? addr.port : 0;
      resolve({
        port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

function writeFakeDaemonScript(
  scriptPath: string,
  spawnLogPath: string,
  statePath: string,
  token: string,
): void {
  const source = [
    'import fs from "node:fs";',
    'import http from "node:http";',
    `const spawnLogPath = ${JSON.stringify(spawnLogPath)};`,
    `const statePath = ${JSON.stringify(statePath)};`,
    `const token = ${JSON.stringify(token)};`,
    `const protocol = ${JSON.stringify(DAEMON_PROTOCOL_VERSION)};`,
    `const cliVersion = ${JSON.stringify(CLI_VERSION)};`,
    'fs.appendFileSync(spawnLogPath, String(process.pid) + "\\n", "utf8");',
    "const server = http.createServer((req, res) => {",
    '  let body = "";',
    '  req.on("data", (chunk) => { body += chunk.toString("utf8"); });',
    '  req.on("end", () => {',
    "    const parsed = body.length > 0 ? JSON.parse(body) : {};",
    '    const action = typeof parsed.action === "string" ? parsed.action : "";',
    '    if (action === "stop") {',
    '      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });',
    '      res.end(JSON.stringify({ ok: true, game: "poe2", result: { ok: true, game: "poe2", stopped: true, pid: process.pid } }));',
    "      setImmediate(() => { server.close(() => process.exit(0)); server.closeAllConnections?.(); });",
    "      return;",
    "    }",
    '    const result = action === "ping"',
    '      ? { ok: true, game: "poe2", pong: true, pid: process.pid }',
    '      : { ok: true, game: "poe2", alive: true, pid: process.pid };',
    '    res.writeHead(200, { "Content-Type": "application/json" });',
    '    res.end(JSON.stringify({ ok: true, game: "poe2", result }));',
    "  });",
    "});",
    'server.listen(0, "127.0.0.1", () => {',
    "  const addr = server.address();",
    "  const port = addr && typeof addr === 'object' ? addr.port : 0;",
    "  const state = {",
    '    game: "poe2",',
    "    pid: process.pid,",
    '    host: "127.0.0.1",',
    "    port,",
    "    token,",
    "    started_at: new Date().toISOString(),",
    "    pob_dir: process.cwd(),",
    "    protocol,",
    "    cli_version: cliVersion,",
    "  };",
    '  fs.writeFileSync(statePath, JSON.stringify(state), "utf8");',
    "});",
    "setTimeout(() => process.exit(0), 20_000).unref();",
  ].join("\n");
  fs.writeFileSync(scriptPath, source, "utf8");
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr !== null && typeof addr === "object" ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function createDeferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolveFn: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: () => resolveFn() };
}

describe("daemon shutdown ownership, boot-claim contention, and HTTP/fatal edge cases", () => {
  it("preserves a successor daemon's daemon_poe2.json and slots_recovery.json when a slow-teardown predecessor finishes shutdownAll", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-successor-race-"));
    const oldKillRelease = createDeferred();
    const oldKillStarted = createDeferred();

    const daemon1 = await startDaemonServer({
      runtimeDir,
      disableGlobalIdle: true,
      offline: true,
      warmMainWorker: true,
      bridgeClientFactory: createSlowCloseBridgeFactory(runtimeDir, {
        onKillStarted: () => oldKillStarted.resolve(),
        releaseExitPromise: oldKillRelease.promise,
      }),
    });

    let daemon2: Awaited<ReturnType<typeof startDaemonServer>> | null = null;
    try {
      await httpPostRpc(daemon1.host, daemon1.port, daemon1.token, {
        action: "load",
        params: { target: "main", xml: buildMinimalXml(81), sourceLabel: "predecessor.xml" },
      });
      assert.equal(readSlotRecoveryFile(runtimeDir).main?.sourceLabel, "predecessor.xml");

      // Begin shutting down predecessor; its bridgePool.closeAll() blocks on oldKillRelease.
      const daemon1StopPromise = daemon1.stop();
      await oldKillStarted.promise;

      // Successor starts and publishes its own daemon_poe2.json and slots_recovery.json.
      daemon2 = await startDaemonServer({
        runtimeDir,
        disableGlobalIdle: true,
        offline: true,
        bridgeClientFactory: createSlowCloseBridgeFactory(runtimeDir),
      });
      await httpPostRpc(daemon2.host, daemon2.port, daemon2.token, {
        action: "load",
        params: { target: "main", xml: buildMinimalXml(95), sourceLabel: "successor.xml" },
      });

      // Predecessor's slow teardown finishes and runs shutdownAll's finally block.
      oldKillRelease.resolve();
      await daemon1StopPromise;

      // Also verify delayed stopDaemon cleanup with predecessor identity cannot wipe successor.
      removeSlotRecoveryFileIfOwned(runtimeDir, { pid: daemon1.pid, token: daemon1.token });

      const diskState = readDaemonState(runtimeDir);
      assert.notEqual(
        diskState,
        null,
        "successor daemon_poe2.json must survive predecessor teardown",
      );
      assert.equal(diskState?.token, daemon2.token);
      assert.equal(diskState?.port, daemon2.port);
      assert.equal(
        readSlotRecoveryFile(runtimeDir).main?.sourceLabel,
        "successor.xml",
        "successor slots_recovery.json must survive predecessor teardown",
      );

      // Stopping the successor itself removes both files cleanly.
      await daemon2.stop();
      daemon2 = null;
      assert.equal(readDaemonState(runtimeDir), null);
      assert.deepEqual(readSlotRecoveryFile(runtimeDir), {});
    } finally {
      oldKillRelease.resolve();
      await daemon1.stop().catch(() => undefined);
      await daemon2?.stop().catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("waits on an alive booting daemon claim instead of spawning a duplicate, and spawns once if that PID exits", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-bootclaim-"));
    const runtimeDir = path.join(tmp, "rt");
    fs.mkdirSync(runtimeDir, { recursive: true });
    const spawnLogPath = path.join(tmp, "spawns.log");
    const fakeCliPath = path.join(tmp, "fake_daemon_cli.mjs");
    const fakeToken = "f".repeat(64);
    writeFakeDaemonScript(fakeCliPath, spawnLogPath, resolveDaemonStatePath(runtimeDir), fakeToken);

    const bootingChild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const mockSrv = await listenMockHealthDaemon("a".repeat(64));

    try {
      assert.ok(bootingChild.pid !== undefined && bootingChild.pid > 0);
      writeDaemonBootClaim(runtimeDir, { pid: bootingChild.pid, ts: Date.now() });

      // (a) Alive booting PID becomes healthy -> waiter must NOT spawn a duplicate daemon.
      const pingA = callDaemon(
        "ping",
        {},
        {
          runtimeDir,
          cliScriptPath: fakeCliPath,
          startupTimeoutMs: 6_000,
        },
      );

      await new Promise((resolve) => setTimeout(resolve, 180));
      assert.equal(
        fs.existsSync(spawnLogPath),
        false,
        "waiter must not spawn a duplicate daemon while recorded booting PID is still alive",
      );

      writeDaemonState(runtimeDir, {
        game: "poe2",
        pid: bootingChild.pid,
        host: "127.0.0.1",
        port: mockSrv.port,
        token: "a".repeat(64),
        started_at: new Date().toISOString(),
        pob_dir: runtimeDir,
        ...CURRENT_HANDSHAKE,
      });

      const resA = await pingA;
      assert.equal(resA.pong, true);
      assert.equal(
        fs.existsSync(spawnLogPath),
        false,
        "zero duplicate spawns when booting PID succeeds",
      );
      assert.equal(readDaemonBootClaim(runtimeDir), null, "boot claim cleared once healthy");

      // (b) Alive booting PID genuinely exits without becoming healthy -> waiter spawns once.
      fs.rmSync(resolveDaemonStatePath(runtimeDir), { force: true });
      const dyingChild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
        windowsHide: true,
      });
      try {
        assert.ok(dyingChild.pid !== undefined && dyingChild.pid > 0);
        writeDaemonBootClaim(runtimeDir, { pid: dyingChild.pid, ts: Date.now() });

        const pingB = callDaemon(
          "ping",
          {},
          {
            runtimeDir,
            cliScriptPath: fakeCliPath,
            startupTimeoutMs: 8_000,
          },
        );

        await new Promise((resolve) => setTimeout(resolve, 180));
        assert.equal(
          fs.existsSync(spawnLogPath),
          false,
          "waiter must wait until the recorded booting PID actually exits",
        );

        dyingChild.kill();
        const resB = await pingB;
        assert.equal(resB.pong, true);
        assert.equal(fs.existsSync(spawnLogPath), true);
        const spawns = fs
          .readFileSync(spawnLogPath, "utf8")
          .trim()
          .split(/\r?\n/)
          .filter((line) => line.length > 0);
        assert.equal(
          spawns.length,
          1,
          `expected exactly 1 replacement spawn, got ${spawns.length}`,
        );
      } finally {
        dyingChild.kill();
        await stopDaemon({ runtimeDir, timeoutMs: 3_000 }).catch(() => undefined);
      }
    } finally {
      bootingChild.kill();
      await mockSrv.close();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("returns a clean HTTP 413 JSON response without ECONNRESET on oversized RPC bodies", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-oversized-"));
    const running = await startDaemonServer({
      runtimeDir,
      disableGlobalIdle: true,
      offline: true,
      maxRpcBodyBytes: 512,
    });

    try {
      const reply = await httpPostRpc(running.host, running.port, running.token, {
        action: "ping",
        params: { pad: "x".repeat(2048) },
      });
      assert.equal(reply.statusCode, 413);
      assert.equal(reply.body.ok, false);
      assert.equal(reply.body.code, "POE2-INPUT-TOO-LARGE");
      assert.ok(
        typeof reply.body.error === "string" && reply.body.error.includes("exceeded 512 bytes"),
      );
    } finally {
      await running.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("tears down listening HTTP server promptly on startup writeDaemonState failure even with an active connection", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-startup-conn-"));
    fs.mkdirSync(resolveDaemonStatePath(runtimeDir));
    const port = await getFreePort();
    const activeSockets: net.Socket[] = [];
    let stopProbing = false;

    // Continuously attempt a raw half-open connection so a socket connects during the
    // brief window between httpServer.listen and writeDaemonState failing.
    const probeLoop = (async () => {
      while (!stopProbing) {
        await new Promise<void>((resolve) => {
          const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
            activeSockets.push(sock);
            sock.write("POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\n");
            stopProbing = true;
            resolve();
          });
          sock.once("error", () => {
            sock.destroy();
            setTimeout(resolve, 5);
          });
        });
      }
    })();

    try {
      const startedAt = Date.now();
      await assert.rejects(
        startDaemonServer({
          runtimeDir,
          host: "127.0.0.1",
          port,
          disableGlobalIdle: true,
          warmMainWorker: true,
          bridgeClientFactory: createSlowCloseBridgeFactory(runtimeDir),
        }),
      );
      const elapsedMs = Date.now() - startedAt;
      assert.ok(elapsedMs < 3_000, `startup failure cleanup stalled (${elapsedMs}ms)`);
      assert.notEqual(readDaemonBootError(runtimeDir), null);
    } finally {
      stopProbing = true;
      await probeLoop.catch(() => undefined);
      for (const sock of activeSockets) {
        sock.destroy();
      }
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("keeps logging subsequent fatal errors in non-exiting mode while blocking synchronous re-entrant recursion", () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-multifatal-"));
    try {
      const fakeProc = new EventEmitter();
      const recorded: Array<{ readonly source: string; readonly message: string }> = [];

      const handle = installDaemonProcessLogging(runtimeDir, {
        platform: "linux",
        redirectStdio: false,
        exitOnFatal: false,
        targetProcess: fakeProc,
        onFatal: (reason, source) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          recorded.push({ source, message });
          if (message === "second fatal") {
            // Re-entrant synchronous emission must be suppressed to prevent infinite recursion.
            fakeProc.emit("uncaughtException", new Error("re-entrant nested fatal"));
          }
        },
      });

      try {
        fakeProc.emit("uncaughtException", new Error("first fatal"));
        fakeProc.emit("unhandledRejection", new Error("second fatal"));
        fakeProc.emit("uncaughtException", new Error("third fatal"));
      } finally {
        handle.cleanup();
      }

      assert.deepEqual(recorded, [
        { source: "uncaughtException", message: "first fatal" },
        { source: "unhandledRejection", message: "second fatal" },
        { source: "uncaughtException", message: "third fatal" },
      ]);

      const logContent = fs.readFileSync(resolveDaemonLogPath(runtimeDir), "utf8");
      assert.ok(logContent.includes("first fatal"));
      assert.ok(logContent.includes("second fatal"));
      assert.ok(logContent.includes("third fatal"));
      assert.ok(!logContent.includes("re-entrant nested fatal"));
      assert.equal(readDaemonBootError(runtimeDir)?.error, "third fatal");
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
