// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { RootMapping } from "./normalize.js";

export const APP_PLACEHOLDER = "<APP>";
export const ROOM_PLACEHOLDER = "<ROOM>";

/** `userhome`, not `home`: a golden holding `<ROOM>/home/...` would trip the local-path lint. */
export const ROOM_DIRS = { home: "userhome", runtime: "rt", cwd: "cwd", tmp: "tmp" } as const;

// A bundle is a few files and one asset tree; more than this means the path names something else.
const MAX_BUNDLE_ENTRIES = 5_000;
const MAX_BUNDLE_BYTES = 2 * 1024 * 1024 * 1024;

export const DEFAULT_TIMEOUT_MS = 60_000;

/** One temp directory per run: a private copy of the bundle, and every room. */
export interface Stage {
  readonly dir: string;
  readonly appDir: string;
  readonly exe: string;
  /** The spellings of `dir` the binary may print. */
  readonly dirSpellings: readonly string[];
}

export interface Room {
  readonly name: string;
  readonly dir: string;
  readonly home: string;
  readonly runtime: string;
  readonly cwd: string;
  readonly tmp: string;
}

function measureBundle(dir: string): void {
  let entries = 0;
  let bytes = 0;
  const pending = [dir];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const entry of fs.readdirSync(next, { withFileTypes: true })) {
      entries += 1;
      const full = path.join(next, entry.name);
      if (entry.isDirectory()) {
        pending.push(full);
      } else if (entry.isFile()) {
        bytes += fs.statSync(full).size;
      }
      if (entries > MAX_BUNDLE_ENTRIES || bytes > MAX_BUNDLE_BYTES) {
        throw new Error(
          `'${dir}' is too large to be a pob2 bundle directory; ` +
            "the binary under test must sit in a directory of its own.",
        );
      }
    }
  }
}

/**
 * Copies the directory holding the binary into a new temp directory. Run from inside the
 * checkout, the binary would find the checkout's `assets/` by walking up and hide a broken bundle.
 */
export function stageBundle(binaryPath: string): Stage {
  const realBinary = fs.realpathSync(binaryPath);
  const bundleDir = path.dirname(realBinary);
  measureBundle(bundleDir);
  const created = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-sea-e2e-"));
  const dir = fs.realpathSync.native(created);
  const appDir = path.join(dir, "app");
  fs.cpSync(bundleDir, appDir, { recursive: true });
  fs.mkdirSync(path.join(dir, "rooms"));
  return {
    dir,
    appDir,
    exe: path.join(appDir, path.basename(realBinary)),
    dirSpellings: [...new Set([dir, created, fs.realpathSync(created)])],
  };
}

/**
 * Best effort, and says whether it worked: on Windows a scanner can hold a just-run executable
 * open past the retries, and a leftover temp directory is not a regression in the binary.
 */
export function removeStage(stage: Stage): boolean {
  try {
    fs.rmSync(stage.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

export function createRoom(stage: Stage, name: string): Room {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`Room name '${name}' must be lower-case letters, digits and dashes.`);
  }
  const dir = path.join(stage.dir, "rooms", name);
  const room: Room = {
    name,
    dir,
    home: path.join(dir, ROOM_DIRS.home),
    runtime: path.join(dir, ROOM_DIRS.runtime),
    cwd: path.join(dir, ROOM_DIRS.cwd),
    tmp: path.join(dir, ROOM_DIRS.tmp),
  };
  for (const sub of [room.home, room.runtime, room.cwd, room.tmp]) {
    fs.mkdirSync(sub, { recursive: true });
  }
  return room;
}

/** The directories whose absolute paths goldens must not hold, under every spelling. */
export function rootMappings(stage: Stage, room: Room): RootMapping[] {
  const roomTail = path.relative(stage.dir, room.dir);
  const appTail = path.relative(stage.dir, stage.appDir);
  return [
    {
      placeholder: ROOM_PLACEHOLDER,
      paths: stage.dirSpellings.map((spelling) => path.join(spelling, roomTail)),
    },
    {
      placeholder: APP_PLACEHOLDER,
      paths: stage.dirSpellings.map((spelling) => path.join(spelling, appTail)),
    },
  ];
}

function readEnvIgnoringCase(env: Readonly<NodeJS.ProcessEnv>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted && value !== undefined && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

// What Windows needs to start a process and open a socket; nothing here is user state.
const WINDOWS_SYSTEM_ENV = ["SystemRoot", "windir", "SystemDrive", "ComSpec", "PATHEXT"] as const;

/**
 * The whole environment of a command, built from nothing: no inherited `POB2_*`, proxy, cookie
 * or locale variable can reach the binary, and every place it may store user state by default
 * points into the room.
 */
export function buildRoomEnv(
  room: Room,
  options: {
    readonly parentEnv?: Readonly<NodeJS.ProcessEnv>;
    readonly platform?: NodeJS.Platform;
    /** Added last; `undefined` removes a variable. */
    readonly overlay?: Readonly<Record<string, string | undefined>>;
  } = {},
): Record<string, string> {
  const parentEnv = options.parentEnv ?? process.env;
  const platform = options.platform ?? process.platform;
  const env: Record<string, string> = {
    HOME: room.home,
    USERPROFILE: room.home,
    TMPDIR: room.tmp,
    TEMP: room.tmp,
    TMP: room.tmp,
    POB2_RUNTIME_DIR: room.runtime,
    POB2_OFFLINE: "1",
    // No case starts the daemon. One started by a regression must not outlive the run by its
    // default half hour; it checks this limit every 15 seconds.
    POB2_DAEMON_IDLE_SEC: "1",
    LC_ALL: "en_US.UTF-8",
    TZ: "UTC",
  };
  if (platform === "win32") {
    for (const name of WINDOWS_SYSTEM_ENV) {
      const value = readEnvIgnoringCase(parentEnv, name);
      if (value !== undefined) {
        env[name] = value;
      }
    }
    const systemRoot = env.SystemRoot;
    if (systemRoot !== undefined) {
      env.PATH = `${path.win32.join(systemRoot, "System32")};${systemRoot}`;
    }
    env.APPDATA = path.win32.join(room.home, "AppData", "Roaming");
    env.LOCALAPPDATA = path.win32.join(room.home, "AppData", "Local");
  } else {
    env.PATH = "/usr/bin:/bin";
  }
  for (const [key, value] of Object.entries(options.overlay ?? {})) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

export interface RunResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
}

export function runInRoom(
  exe: string,
  argv: readonly string[],
  room: Room,
  options: {
    readonly stdin?: string | undefined;
    readonly env?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
  } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(exe, [...argv], {
      cwd: room.cwd,
      env: options.env ?? buildRoomEnv(room),
      stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not run ${exe}: ${err.message}`));
    });
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        timedOut,
        durationMs: performance.now() - started,
      });
    });
    if (options.stdin !== undefined && child.stdin !== null) {
      // The command may exit without reading its input; that is its answer, not a runner error.
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin);
    }
  });
}

/** Room-relative POSIX path of every entry, mapped to what identifies its content. */
export type TreeSnapshot = ReadonlyMap<string, string>;

/**
 * `content: "hash"` notices any change to a file; `"stat"` (size and mtime) is for the copied
 * bundle, which is too large to hash after every run.
 */
export function snapshotTree(root: string, content: "hash" | "stat" = "hash"): TreeSnapshot {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relPath = rel.length > 0 ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        out.set(relPath, `link:${fs.readlinkSync(full)}`);
      } else if (entry.isDirectory()) {
        out.set(`${relPath}/`, "dir");
        walk(full, relPath);
      } else if (content === "hash") {
        out.set(
          relPath,
          `file:${createHash("sha256").update(fs.readFileSync(full)).digest("hex")}`,
        );
      } else {
        const stat = fs.statSync(full);
        out.set(relPath, `file:${stat.size}:${stat.mtimeMs}`);
      }
    }
  };
  walk(root, "");
  return out;
}

export interface TreeDiff {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
}

export function diffTrees(before: TreeSnapshot, after: TreeSnapshot): TreeDiff {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [rel, signature] of after) {
    const previous = before.get(rel);
    if (previous === undefined) {
      added.push(rel);
    } else if (previous !== signature) {
      changed.push(rel);
    }
  }
  for (const rel of before.keys()) {
    if (!after.has(rel)) {
      removed.push(rel);
    }
  }
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() };
}

export function seedRoom(room: Room, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const dest = path.join(room.dir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, "utf8");
  }
}
