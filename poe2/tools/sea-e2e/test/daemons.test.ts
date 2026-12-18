// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { Stage } from "../src/clean_room.js";
import {
  DAEMON_STATE_FILE,
  isAlive,
  processExecutable,
  recordedDaemons,
  stopRecordedDaemons,
} from "../src/daemons.js";

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sea-e2e-daemon-")));
const children: ChildProcess[] = [];
after(() => {
  for (const child of children) {
    child.kill("SIGKILL");
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

function fakeStage(name: string, exe: string): Stage {
  const dir = path.join(scratch, name);
  fs.mkdirSync(path.join(dir, "rooms"), { recursive: true });
  return { dir, appDir: path.join(dir, "app"), exe, dirSpellings: [dir] };
}

function record(stage: Stage, room: string, state: string): void {
  const runtime = path.join(stage.dir, "rooms", room, "rt");
  fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(runtime, DAEMON_STATE_FILE), state, "utf8");
}

/** A process that stays until it is told to go, standing in for a daemon. */
async function startIdleProcess(): Promise<{ child: ChildProcess; pid: number }> {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(child);
  await once(child, "spawn");
  assert.ok(child.pid !== undefined);
  return { child, pid: child.pid };
}

describe("recordedDaemons", () => {
  it("reads the pid each room records and skips what is not a state file", () => {
    const stage = fakeStage("records", process.execPath);
    record(stage, "b-room", JSON.stringify({ pid: 4242, port: 1, token: "t" }));
    record(stage, "a-room", JSON.stringify({ pid: 17 }));
    record(stage, "broken", "{ not json");
    record(stage, "no-pid", JSON.stringify({ port: 1 }));
    record(stage, "bad-pid", JSON.stringify({ pid: "17" }));
    fs.mkdirSync(path.join(stage.dir, "rooms", "empty", "rt"), { recursive: true });
    assert.deepEqual(recordedDaemons(stage), [
      { room: "a-room", pid: 17 },
      { room: "b-room", pid: 4242 },
    ]);
    assert.deepEqual(recordedDaemons(fakeStage("no-rooms", process.execPath)), []);
  });
});

describe("stopRecordedDaemons", () => {
  it("names the executable of a running process", async () => {
    const { pid } = await startIdleProcess();
    const exe = processExecutable(pid);
    assert.ok(exe !== null, "the platform did not name the executable");
    assert.equal(
      fs.realpathSync.native(exe).toLowerCase(),
      fs.realpathSync.native(process.execPath).toLowerCase(),
    );
  });

  it("stops a recorded process that runs the staged executable", async () => {
    const stage = fakeStage("ours", process.execPath);
    const { child, pid } = await startIdleProcess();
    const exited = once(child, "exit");
    record(stage, "leaky", JSON.stringify({ pid }));
    const sweep = await stopRecordedDaemons(stage);
    assert.deepEqual(sweep, { stopped: [{ room: "leaky", pid }], stubborn: [], unverified: [] });
    await exited;
    assert.equal(isAlive(pid), false);
  });

  it("never signals a live process that is not the staged executable, nor a dead pid", async () => {
    const other = path.join(scratch, "not-node");
    fs.writeFileSync(other, "");
    const stage = fakeStage("foreign", other);
    const { pid } = await startIdleProcess();
    const gone = await startIdleProcess();
    const exited = once(gone.child, "exit");
    gone.child.kill("SIGKILL");
    await exited;
    record(stage, "reused-pid", JSON.stringify({ pid }));
    record(stage, "dead", JSON.stringify({ pid: gone.pid }));
    const sweep = await stopRecordedDaemons(stage, { graceMs: 200 });
    assert.deepEqual([sweep.stopped, sweep.stubborn], [[], []]);
    // The dead pid is absent unless the system has handed it out again, to a process that is
    // not the staged executable either.
    assert.deepEqual(
      sweep.unverified.filter((daemon) => daemon.room === "reused-pid"),
      [{ room: "reused-pid", pid }],
    );
    assert.equal(isAlive(pid), true);
  });
});
