// SPDX-License-Identifier: GPL-3.0-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ROOM_DIRS, type Stage } from "./clean_room.js";

/** What a serving daemon writes into its runtime directory, with its pid. */
export const DAEMON_STATE_FILE = "daemon_poe2.json";

const POLL_MS = 50;
const DEFAULT_GRACE_MS = 5_000;

export interface RecordedDaemon {
  readonly room: string;
  readonly pid: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every daemon a room's runtime directory names, running or not. */
export function recordedDaemons(stage: Stage): RecordedDaemon[] {
  const roomsDir = path.join(stage.dir, "rooms");
  let rooms: string[];
  try {
    rooms = fs.readdirSync(roomsDir).sort();
  } catch {
    return [];
  }
  const found: RecordedDaemon[] = [];
  for (const room of rooms) {
    let parsed: unknown;
    try {
      const file = path.join(roomsDir, room, ROOM_DIRS.runtime, DAEMON_STATE_FILE);
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const pid = isRecord(parsed) ? parsed.pid : undefined;
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
      found.push({ room, pid });
    }
  }
  return found;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists and belongs to someone else.
    return err instanceof Error && "code" in err && err.code === "EPERM";
  }
}

/** The executable a process runs, or `null` when the platform will not say. */
export function processExecutable(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform === "linux") {
    try {
      return fs.readlinkSync(`/proc/${pid}/exe`);
    } catch {
      return null;
    }
  }
  const query =
    platform === "win32"
      ? spawnSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).Path`],
          { encoding: "utf8", windowsHide: true },
        )
      : spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" });
  if (query.status !== 0) {
    return null;
  }
  const text = query.stdout.trim();
  return text.length > 0 ? text : null;
}

function sameFile(a: string, b: string, platform: NodeJS.Platform): boolean {
  const real = (file: string): string => {
    try {
      return fs.realpathSync.native(file);
    } catch {
      return path.resolve(file);
    }
  };
  return platform === "win32"
    ? real(a).toLowerCase() === real(b).toLowerCase()
    : real(a) === real(b);
}

async function waitForExit(pid: number, withinMs: number): Promise<boolean> {
  for (let waited = 0; waited < withinMs; waited += POLL_MS) {
    if (!isAlive(pid)) {
      return true;
    }
    await sleep(POLL_MS);
  }
  return !isAlive(pid);
}

export interface DaemonSweep {
  /** Ran the staged binary and are gone now. */
  readonly stopped: readonly RecordedDaemon[];
  /** Ran the staged binary and survived a kill. */
  readonly stubborn: readonly RecordedDaemon[];
  /** A recorded pid that is alive and not shown to run the staged binary: never signalled. */
  readonly unverified: readonly RecordedDaemon[];
}

/**
 * Stops the daemons the rooms of a stage record. A pid outlives its process and is handed out
 * again, so a process is signalled only while its executable is the staged binary, which no
 * process outside this run can be running.
 */
export async function stopRecordedDaemons(
  stage: Stage,
  options: { readonly graceMs?: number; readonly platform?: NodeJS.Platform } = {},
): Promise<DaemonSweep> {
  const platform = options.platform ?? process.platform;
  const stopped: RecordedDaemon[] = [];
  const stubborn: RecordedDaemon[] = [];
  const unverified: RecordedDaemon[] = [];
  for (const daemon of recordedDaemons(stage)) {
    if (!isAlive(daemon.pid)) {
      continue;
    }
    const exe = processExecutable(daemon.pid, platform);
    if (exe === null || !sameFile(exe, stage.exe, platform)) {
      unverified.push(daemon);
      continue;
    }
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      try {
        process.kill(daemon.pid, signal);
      } catch {
        // It exited between the check and the signal.
      }
      if (await waitForExit(daemon.pid, options.graceMs ?? DEFAULT_GRACE_MS)) {
        break;
      }
    }
    (isAlive(daemon.pid) ? stubborn : stopped).push(daemon);
  }
  return { stopped, stubborn, unverified };
}
