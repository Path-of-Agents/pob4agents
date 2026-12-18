// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  buildRoomEnv,
  createRoom,
  diffTrees,
  type Room,
  removeStage,
  rootMappings,
  runInRoom,
  type Stage,
  seedRoom,
  snapshotTree,
  stageBundle,
} from "../src/clean_room.js";

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sea-e2e-room-")));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** A stage whose "binary" is the running Node.js, so the runner is tested without a SEA. */
function fakeStage(name: string): Stage {
  const dir = path.join(scratch, name);
  fs.mkdirSync(path.join(dir, "rooms"), { recursive: true });
  return { dir, appDir: path.join(dir, "app"), exe: process.execPath, dirSpellings: [dir] };
}

const FAKE_ROOM: Room = {
  name: "r",
  dir: "/stage/rooms/r",
  home: "/stage/rooms/r/userhome",
  runtime: "/stage/rooms/r/rt",
  cwd: "/stage/rooms/r/cwd",
  tmp: "/stage/rooms/r/tmp",
};

describe("buildRoomEnv", () => {
  const hostile = {
    PATH: "/opt/dev/bin",
    HOME: "/real/home",
    POB2_ASSETS_DIR: "/checkout/assets",
    POB2_ENGINE_DIR: "/real/engine",
    POB2_META_FIXTURE_DIR: "/checkout/meta",
    POB2_LANG: "en",
    POB2_POESESSID: "secret",
    POB2_PROXY: "http://proxy:1",
    HTTPS_PROXY: "http://proxy:1",
    https_proxy: "http://proxy:1",
    NODE_OPTIONS: "--inspect",
    XDG_DATA_HOME: "/real/share",
  };

  it("builds the POSIX environment from nothing", () => {
    assert.deepEqual(buildRoomEnv(FAKE_ROOM, { parentEnv: hostile, platform: "linux" }), {
      HOME: FAKE_ROOM.home,
      USERPROFILE: FAKE_ROOM.home,
      TMPDIR: FAKE_ROOM.tmp,
      TEMP: FAKE_ROOM.tmp,
      TMP: FAKE_ROOM.tmp,
      POB2_RUNTIME_DIR: FAKE_ROOM.runtime,
      POB2_OFFLINE: "1",
      POB2_DAEMON_IDLE_SEC: "1",
      LC_ALL: "en_US.UTF-8",
      TZ: "UTC",
      PATH: "/usr/bin:/bin",
    });
  });

  it("keeps only what Windows needs to start a process, and points app data into the room", () => {
    const systemRoot = ["C:", "Windows"].join("\\");
    const env = buildRoomEnv(FAKE_ROOM, {
      parentEnv: { ...hostile, SYSTEMROOT: systemRoot, Path: "X", LOCALAPPDATA: "/real/local" },
      platform: "win32",
    });
    assert.equal(env.SystemRoot, systemRoot);
    assert.equal(env.PATH, `${systemRoot}\\System32;${systemRoot}`);
    assert.equal(env.LOCALAPPDATA, path.win32.join(FAKE_ROOM.home, "AppData", "Local"));
    assert.equal(env.APPDATA, path.win32.join(FAKE_ROOM.home, "AppData", "Roaming"));
    const leaked = Object.keys(env).filter((key) =>
      /proxy|POESESSID|NODE_OPTIONS|_DIR$|LANG$/i.test(key),
    );
    assert.deepEqual(leaked, ["POB2_RUNTIME_DIR"]);
  });

  it("lets an overlay add a variable and remove one", () => {
    const env = buildRoomEnv(FAKE_ROOM, {
      parentEnv: {},
      platform: "linux",
      overlay: { POB2_PROXY: "http://127.0.0.1:9", POB2_OFFLINE: undefined },
    });
    assert.equal(env.POB2_PROXY, "http://127.0.0.1:9");
    assert.equal("POB2_OFFLINE" in env, false);
  });
});

describe("rooms", () => {
  it("creates the four directories and rejects a name that is not a plain slug", () => {
    const stage = fakeStage("layout");
    const room = createRoom(stage, "case-1");
    assert.deepEqual(fs.readdirSync(room.dir).sort(), ["cwd", "rt", "tmp", "userhome"]);
    assert.throws(() => createRoom(stage, "../escape"), /lower-case letters/);
  });

  it("maps the room and the bundle under every spelling of the stage directory", () => {
    const stage: Stage = { ...fakeStage("spellings"), dirSpellings: ["/private/tmp/s", "/tmp/s"] };
    const room = createRoom(stage, "a");
    assert.deepEqual(rootMappings({ ...stage, dir: stage.dir }, room), [
      {
        placeholder: "<ROOM>",
        paths: [path.join("/private/tmp/s", "rooms", "a"), path.join("/tmp/s", "rooms", "a")],
      },
      {
        placeholder: "<APP>",
        paths: [path.join("/private/tmp/s", "app"), path.join("/tmp/s", "app")],
      },
    ]);
  });

  it("copies a bundle directory, removes its copy, and refuses one that is not a bundle", () => {
    const bundle = path.join(scratch, "bundle");
    fs.mkdirSync(path.join(bundle, "assets"), { recursive: true });
    fs.writeFileSync(path.join(bundle, "pob2"), "binary");
    fs.writeFileSync(path.join(bundle, "assets", "a.json"), "{}");
    const stage = stageBundle(path.join(bundle, "pob2"));
    try {
      assert.equal(fs.readFileSync(stage.exe, "utf8"), "binary");
      assert.equal(fs.existsSync(path.join(stage.appDir, "assets", "a.json")), true);
      assert.notEqual(path.dirname(stage.exe), bundle);
    } finally {
      assert.equal(removeStage(stage), true);
    }
    assert.equal(fs.existsSync(stage.dir), false);

    const crowded = path.join(scratch, "crowded");
    fs.mkdirSync(crowded);
    for (let i = 0; i <= 5_000; i += 1) {
      fs.writeFileSync(path.join(crowded, `f${i}`), "");
    }
    assert.throws(() => stageBundle(path.join(crowded, "f0")), /too large to be a pob2 bundle/);
  });
});

describe("snapshotTree and diffTrees", () => {
  it("reports files and directories that were added, changed or removed", () => {
    const stage = fakeStage("diff");
    const room = createRoom(stage, "a");
    seedRoom(room, { "cwd/keep.txt": "same", "cwd/edit.txt": "old", "cwd/gone.txt": "x" });
    const before = snapshotTree(room.dir);
    fs.writeFileSync(path.join(room.cwd, "edit.txt"), "new");
    fs.rmSync(path.join(room.cwd, "gone.txt"));
    seedRoom(room, { "rt/memory/memory.json": "{}" });
    fs.mkdirSync(path.join(room.runtime, "engine"));
    assert.deepEqual(diffTrees(before, snapshotTree(room.dir)), {
      added: ["rt/engine/", "rt/memory/", "rt/memory/memory.json"],
      changed: ["cwd/edit.txt"],
      removed: ["cwd/gone.txt"],
    });
  });

  it("sees a rewrite of equal size by content, and by mtime in stat mode", () => {
    const stage = fakeStage("stat");
    const room = createRoom(stage, "a");
    const file = path.join(room.cwd, "f.txt");
    fs.writeFileSync(file, "aaaa");
    const hashed = snapshotTree(room.dir);
    const stat = snapshotTree(room.dir, "stat");
    fs.writeFileSync(file, "bbbb");
    fs.utimesSync(file, new Date(1_000_000), new Date(1_000_000));
    assert.deepEqual(diffTrees(hashed, snapshotTree(room.dir)).changed, ["cwd/f.txt"]);
    assert.deepEqual(diffTrees(stat, snapshotTree(room.dir, "stat")).changed, ["cwd/f.txt"]);
  });
});

describe("runInRoom", () => {
  const stage = fakeStage("run");

  it("captures both streams and the exit code, in the room's cwd and environment", async () => {
    const room = createRoom(stage, "streams");
    const script =
      "process.stdout.write(JSON.stringify({cwd: process.cwd(), rt: process.env.POB2_RUNTIME_DIR, " +
      "offline: process.env.POB2_OFFLINE, leaked: process.env.SEA_E2E_PARENT_ONLY ?? null}));" +
      "process.stderr.write('warn\\n'); process.exitCode = 5;";
    process.env.SEA_E2E_PARENT_ONLY = "1";
    try {
      const result = await runInRoom(stage.exe, ["-e", script], room);
      assert.equal(result.exitCode, 5);
      assert.equal(result.timedOut, false);
      assert.equal(result.stderr, "warn\n");
      assert.deepEqual(JSON.parse(result.stdout), {
        cwd: room.cwd,
        rt: room.runtime,
        offline: "1",
        leaked: null,
      });
    } finally {
      delete process.env.SEA_E2E_PARENT_ONLY;
    }
  });

  it("feeds stdin when a case has one and closes it otherwise", async () => {
    const room = createRoom(stage, "stdin");
    const echo = "process.stdin.on('data', (d) => process.stdout.write(d));";
    assert.equal(
      (await runInRoom(stage.exe, ["-e", echo], room, { stdin: "piped\n" })).stdout,
      "piped\n",
    );
    assert.equal((await runInRoom(stage.exe, ["-e", echo], room)).stdout, "");
  });

  it("kills a command that outlives its timeout and says so", async () => {
    const room = createRoom(stage, "timeout");
    const result = await runInRoom(stage.exe, ["-e", "setInterval(() => {}, 1000)"], room, {
      timeoutMs: 300,
    });
    assert.equal(result.timedOut, true);
    assert.notEqual(result.exitCode, 0);
  });

  it("rejects when the binary cannot be started", async () => {
    const room = createRoom(stage, "missing");
    await assert.rejects(
      runInRoom(path.join(stage.dir, "no-such-binary"), [], room),
      /Could not run .*no-such-binary/,
    );
  });
});
