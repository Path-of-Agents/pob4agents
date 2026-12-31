// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import { getGameDataStore } from "@pob4agents/game-store";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { DaemonManager } from "@pob4agents/pob2-cli";

function buildXml(level: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="${level}" targetVersion="0_1" mainSocketGroup="1" className="Mercenary" ascendClassName="Gemling Legionnaire"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="50859"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config><ConfigSet id="1"><Input name="customMods" string=""/></ConfigSet></Config>
</PathOfBuilding2>`;
}

interface EngineSwitches {
  failImports: boolean;
  readonly children: BridgeChildProcess[];
  readonly methods?: string[];
  importGate?: Promise<void>;
}

function mockResult(method: string): Record<string, unknown> {
  switch (method) {
    case "version":
      return { pobVersion: "0.15.0-test", bridge: "2.0.0", caps: {} };
    case "get_build_info":
      return { level: 90, classId: 9, className: "Mercenary", treeVersion: "0_5" };
    case "list_skills":
      return { mainSocketGroup: 1, groups: [] };
    case "list_items":
      return { slots: [], items: [] };
    case "get_stats":
      return { stats: {} };
    default:
      return { ok: true };
  }
}

function createSpawner(switches: EngineSwitches): BridgeChildSpawner {
  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new StringDecoder("utf8");
    let buf = "";
    let killed = false;
    let exitCode: number | null = null;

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
          switches.methods?.push(parsed.method);
          const reply =
            parsed.method === "import_code" && switches.failImports
              ? { id: parsed.id, ok: false, error: "mock import failure" }
              : { id: parsed.id, ok: true, result: mockResult(parsed.method) };
          const gate = parsed.method === "import_code" ? switches.importGate : undefined;
          if (gate !== undefined) {
            void gate.then(() => stdout.write(`${JSON.stringify(reply)}\n`));
          } else {
            stdout.write(`${JSON.stringify(reply)}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.15.0-test", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99998,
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
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });
    switches.children.push(child);
    return child;
  };
}

function createFactory(runtimeDir: string, switches: EngineSwitches): BridgeClientFactory {
  const spawner = createSpawner(switches);
  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: spawner,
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

function readNumberField(value: unknown, key: string): number | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "number" ? field : undefined;
}

describe("daemon slot history", () => {
  it("keeps undo/redo stacks intact when the engine rejects the restored build", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slot-history-"));
    const switches: EngineSwitches = { failImports: false, children: [] };
    const manager = new DaemonManager({
      runtimeDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
      bridgeClientFactory: createFactory(runtimeDir, switches),
    });
    try {
      const fileA = path.join(runtimeDir, "a.xml");
      const fileB = path.join(runtimeDir, "b.xml");
      fs.writeFileSync(fileA, buildXml(90), "utf8");
      fs.writeFileSync(fileB, buildXml(94), "utf8");

      await manager.dispatch("load", { source: fileA });
      const loadB = await manager.dispatch("load", { source: fileB });
      assert.equal(readNumberField(loadB, "undoDepth"), 1);
      const revBefore = readNumberField(loadB, "rev");

      switches.failImports = true;
      await assert.rejects(manager.dispatch("undo", {}));

      const slot = manager.getSlotRecord("main");
      assert.equal(slot.undoStack.length, 1, "failed undo must not drop the undo entry");
      assert.equal(slot.redoStack.length, 0, "failed undo must not push a redo entry");
      assert.equal(slot.rev, revBefore);
      assert.equal(slot.sourceLabel, "b.xml");

      switches.failImports = false;
      const undo = await manager.dispatch("undo", {});
      assert.equal(readNumberField(undo, "undoDepth"), 0);
      assert.equal(readNumberField(undo, "redoDepth"), 1);
    } finally {
      await manager.dispatch("stop", {}).catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("asks a restarted engine to accept the restored build when the engine had died", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slot-history-dead-"));
    const switches: EngineSwitches = { failImports: false, children: [] };
    const manager = new DaemonManager({
      runtimeDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
      bridgeClientFactory: createFactory(runtimeDir, switches),
    });
    try {
      const fileA = path.join(runtimeDir, "a.xml");
      const fileB = path.join(runtimeDir, "b.xml");
      fs.writeFileSync(fileA, buildXml(90), "utf8");
      fs.writeFileSync(fileB, buildXml(94), "utf8");
      await manager.dispatch("load", { source: fileA });
      await manager.dispatch("load", { source: fileB });

      for (const child of switches.children) child.kill();
      switches.failImports = true;
      await assert.rejects(manager.dispatch("undo", {}));

      const slot = manager.getSlotRecord("main");
      assert.equal(slot.undoStack.length, 1, "undo on a dead engine must not skip the engine");
      assert.equal(slot.redoStack.length, 0);
      assert.equal(slot.sourceLabel, "b.xml");
    } finally {
      await manager.dispatch("stop", {}).catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("stops the engines for an update, then restarts them with the build and fresh game data", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slot-update-"));
    const methods: string[] = [];
    const switches: EngineSwitches = { failImports: false, children: [], methods };
    const manager = new DaemonManager({
      runtimeDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
      bridgeClientFactory: createFactory(runtimeDir, switches),
    });
    try {
      const fileA = path.join(runtimeDir, "a.xml");
      fs.writeFileSync(fileA, buildXml(90), "utf8");
      await manager.dispatch("load", { source: fileA });
      const storeBefore = getGameDataStore({ engineDir: runtimeDir });
      const enginesBefore = switches.children.length;

      await manager.dispatch("update", { offline: true });
      assert.equal(
        manager.getBridgePool()?.getSlot("main").isAlive(),
        false,
        "every engine must stop before the files are swapped",
      );
      assert.notEqual(getGameDataStore({ engineDir: runtimeDir }), storeBefore);

      methods.length = 0;
      await manager.dispatch("bridge_rpc", { method: "get_build_info" });
      assert.equal(switches.children.length, enginesBefore + 1, "the engine restarts on demand");
      assert.equal(methods.includes("import_code"), true, "the restarted engine reloads the build");
    } finally {
      await manager.dispatch("stop", {}).catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("never rolls a queued load's revision back after a trial what-if", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slot-rev-"));
    const methods: string[] = [];
    const switches: EngineSwitches = { failImports: false, children: [], methods };
    const manager = new DaemonManager({
      runtimeDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
      bridgeClientFactory: createFactory(runtimeDir, switches),
    });
    try {
      const fileA = path.join(runtimeDir, "a.xml");
      const fileB = path.join(runtimeDir, "b.xml");
      fs.writeFileSync(fileA, buildXml(90), "utf8");
      fs.writeFileSync(fileB, buildXml(94), "utf8");
      await manager.dispatch("load", { source: fileA });

      let open = (): void => undefined;
      switches.importGate = new Promise<void>((resolve) => {
        open = resolve;
      });
      methods.length = 0;
      const load = manager.dispatch("load", { source: fileB });
      while (!methods.includes("import_code")) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      // The load holds the slot; the trial what-if queues behind it.
      const trial = manager.dispatch("what_if", { level: 95 }).catch(() => null);
      open();
      const loaded = await load;
      await trial;
      assert.equal(manager.getSlotRecord("main").rev, readNumberField(loaded, "rev"));
    } finally {
      await manager.dispatch("stop", {}).catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("checks each RPC action's params against the action table before its handler runs", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rpc-table-"));
    const manager = new DaemonManager({
      runtimeDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
    });
    const invalid = (pattern: RegExp) => (err: unknown) =>
      err instanceof AppError && err.code === "POE2-INVALID-ARGS" && pattern.test(err.message);
    try {
      await assert.rejects(
        manager.dispatch("summary", { target: 5 }),
        invalid(/^Invalid params for daemon RPC action 'summary': target: /),
      );
      await assert.rejects(manager.dispatch("bridge_rpc", {}), invalid(/'bridge_rpc': method: /));
      await assert.rejects(
        manager.dispatch(`x${"y".repeat(100)}`, {}),
        invalid(/^Unknown daemon RPC action: '<101-char argument>'\.$/),
      );
      // Ordinary actions reject unknown keys strictly; empty params still succeed.
      await assert.rejects(
        manager.dispatch("ping", { extra: 1 }),
        invalid(/^Invalid params for daemon RPC action 'ping': /),
      );
      const pong = await manager.dispatch("ping", {});
      assert.equal(pong.pong, true);
    } finally {
      await manager.dispatch("stop", {}).catch(() => undefined);
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
