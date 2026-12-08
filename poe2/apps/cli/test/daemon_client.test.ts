// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  CLI_VERSION,
  callDaemon,
  getDaemonStatus,
  hasRunningDaemon,
  readDaemonState,
  stopDaemon,
  writeDaemonState,
} from "@pob4agents/pob2-cli";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

/** A daemon stand-in that records each RPC action and its params; its process exits on `stop`. */
function listenRecordingDaemon(): Promise<{
  readonly port: number;
  readonly pid: number;
  readonly actions: string[];
  readonly params: unknown[];
  close(): Promise<void>;
}> {
  const actions: string[] = [];
  const params: unknown[] = [];
  const proc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const parsed: unknown = JSON.parse(body);
      const action =
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "action") : undefined;
      actions.push(String(action));
      params.push(
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "params") : undefined,
      );
      if (action === "stop") {
        proc.kill();
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ ok: true, game: "poe2", result: { ok: true, game: "poe2", action } }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr !== null && typeof addr === "object" ? addr.port : 0;
      resolve({
        port,
        pid: proc.pid ?? 0,
        actions,
        params,
        close: () =>
          new Promise<void>((done) => {
            proc.kill();
            server.close(() => done());
          }),
      });
    });
  });
}

function writeState(
  runtimeDir: string,
  port: number,
  handshake: { readonly protocol?: number; readonly cli_version?: string },
  pid: number = process.pid,
): void {
  writeDaemonState(runtimeDir, {
    game: "poe2",
    pid,
    host: "127.0.0.1",
    port,
    token: "t".repeat(64),
    started_at: new Date().toISOString(),
    pob_dir: runtimeDir,
    ...handshake,
  });
}

const CURRENT = { protocol: DAEMON_PROTOCOL_VERSION, cli_version: CLI_VERSION };

function listenDroppingServer(): Promise<{ readonly port: number; close(): Promise<void> }> {
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      socket.destroy();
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
          }),
      });
    });
  });
}

describe("daemon client transport failures", () => {
  it("keeps the state of a live daemon whose connection drops mid-request", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
    const server = await listenDroppingServer();
    try {
      writeState(runtimeDir, server.port, CURRENT);

      await assert.rejects(
        callDaemon("load", { source: "x" }, { runtimeDir, autoStart: false, timeoutMs: 5_000 }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-DAEMON-ERROR" &&
          err.message.includes("Lost the connection"),
      );
      assert.notEqual(readDaemonState(runtimeDir), null, "state of a live daemon must survive");
    } finally {
      await server.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("replaces a daemon from another CLI version only when about to start one", async () => {
    for (const handshake of [
      {},
      { ...CURRENT, cli_version: "0.0.1" },
      { ...CURRENT, protocol: 2 },
      { ...CURRENT, protocol: 99 },
    ]) {
      const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
      const daemon = await listenRecordingDaemon();
      try {
        writeState(runtimeDir, daemon.port, handshake, daemon.pid);
        // A caller that would not start a daemon leaves it alone.
        await assert.rejects(
          callDaemon("load", { source: "x" }, { runtimeDir, autoStart: false, timeoutMs: 5_000 }),
          (err: unknown) => err instanceof AppError && err.message.includes("not running"),
        );
        const status = await getDaemonStatus({ runtimeDir, autoStart: false });
        assert.equal(status.compatible, false);
        assert.equal(status.cliVersion, Reflect.get(handshake, "cli_version"));
        assert.deepEqual(daemon.actions, [], JSON.stringify(handshake));
        // One that would start its own stops the old one first.
        assert.equal(await hasRunningDaemon({ runtimeDir }), false);
        assert.deepEqual(daemon.actions, ["stop"], JSON.stringify(handshake));
        assert.equal(readDaemonState(runtimeDir), null);
      } finally {
        await daemon.close();
        fs.rmSync(runtimeDir, { recursive: true, force: true });
      }
    }
  });

  it("sends the request to a daemon of this CLI version", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
    const daemon = await listenRecordingDaemon();
    try {
      writeState(runtimeDir, daemon.port, CURRENT, daemon.pid);
      const result = await callDaemon("load", {}, { runtimeDir, autoStart: false });
      assert.equal(result.action, "load");
      assert.deepEqual(daemon.actions, ["load"]);
    } finally {
      await daemon.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("refuses an RPC body the daemon would drop, before sending it", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
    const daemon = await listenRecordingDaemon();
    try {
      writeState(runtimeDir, daemon.port, CURRENT, daemon.pid);
      await assert.rejects(
        callDaemon(
          "load",
          { source: "x".repeat(17 * 1024 * 1024) },
          { runtimeDir, autoStart: false },
        ),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INPUT-TOO-LARGE",
      );
      assert.deepEqual(daemon.actions, []);
    } finally {
      await daemon.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("stop keeps the record of a live daemon it cannot reach, and drops a refused one", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
    const dropping = await listenDroppingServer();
    try {
      writeState(runtimeDir, dropping.port, CURRENT);
      await assert.rejects(
        stopDaemon({ runtimeDir, timeoutMs: 5_000 }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-DAEMON-ERROR",
      );
      assert.notEqual(readDaemonState(runtimeDir), null);

      const refusedPort = dropping.port;
      await dropping.close();
      writeState(runtimeDir, refusedPort, CURRENT);
      const result = await stopDaemon({ runtimeDir, timeoutMs: 5_000 });
      assert.equal(result.staleCleaned, true);
      assert.equal(readDaemonState(runtimeDir), null);
    } finally {
      await dropping.close().catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("stop forgets a daemon whose port another server now answers", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
    const foreign = http.createServer((_req, res) => {
      res.writeHead(405, { "content-type": "text/html" });
      res.end("<html>Method Not Allowed</html>");
    });
    await new Promise<void>((resolve) => foreign.listen(0, "127.0.0.1", resolve));
    const addr = foreign.address();
    const port = addr !== null && typeof addr === "object" ? addr.port : 0;
    try {
      writeState(runtimeDir, port, CURRENT);
      const result = await stopDaemon({ runtimeDir, timeoutMs: 5_000 });
      assert.equal(result.staleCleaned, true);
      assert.equal(readDaemonState(runtimeDir), null);
    } finally {
      await new Promise<void>((resolve) => foreign.close(() => resolve()));
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("never reports a daemon that does not answer as gone", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
    const dropping = await listenDroppingServer();
    try {
      writeState(runtimeDir, dropping.port, CURRENT);
      await assert.rejects(
        hasRunningDaemon({ runtimeDir }),
        (err: unknown) => err instanceof AppError && err.message.includes("not answering"),
      );
      assert.notEqual(readDaemonState(runtimeDir), null);
      const refusedPort = dropping.port;
      await dropping.close();
      writeState(runtimeDir, refusedPort, CURRENT);
      assert.equal(await hasRunningDaemon({ runtimeDir }), false);

      // Another runtime dir's daemon on the recorded port turns the token down.
      const other = http.createServer((_req, res) => {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, game: "poe2", error: "unauthorized" }));
      });
      await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
      const addr = other.address();
      writeState(runtimeDir, addr !== null && typeof addr === "object" ? addr.port : 0, CURRENT);
      try {
        assert.equal(await hasRunningDaemon({ runtimeDir }), false);
      } finally {
        await new Promise<void>((resolve) => other.close(() => resolve()));
      }
    } finally {
      await dropping.close().catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("what-if apply: a spec's apply adds to --apply and never overrides it", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-client-"));
    const daemon = await listenRecordingDaemon();
    try {
      writeState(runtimeDir, daemon.port, CURRENT, daemon.pid);
      const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      for (const [argv, apply] of [
        [["--apply", "--spec", '{"apply":false,"level":95}'], true],
        [["--spec", '{"apply":true,"level":95}'], true],
        [["--spec", '{"level":95}'], false],
      ] as const) {
        const res = await captureCli(["what-if", "apply", ...argv, "--json"], { env });
        assert.equal(res.code, 0, res.stdout + res.stderr);
        assert.deepEqual(
          daemon.params.at(-1),
          { target: "main", apply, level: 95 },
          argv.join(" "),
        );
      }
    } finally {
      await daemon.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
