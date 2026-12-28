// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { loadKoffi } from "./koffi_loader.js";

const PRELOAD_SIBLING_DLLS: readonly string[] = [
  "vcruntime140.dll",
  "vcruntime140_1.dll",
  "msvcp140.dll",
  "zlib1.dll",
];

function normalizeDirKey(dirPath: string): string {
  const resolved = path.resolve(dirPath).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

let activeGameDirKey: string | null = null;
let activeRefCount = 0;
let savedOriginalCwd: string | null = null;
let preparedDllDirKey: string | null = null;

export interface ProcessGameDirLease {
  readonly gameDir: string;
  readonly dllDirPrepared: boolean;
  release(): void;
}

/**
 * Process-wide once/idempotent coordinator for in-process `worker_threads` LuaJIT replicas.
 * Sets process CWD (`SetCurrentDirectoryW` on Windows / `chdir` on POSIX) and Win32
 * `SetDllDirectoryW` + sibling DLL preloads ONCE on the main thread before spawning worker
 * threads so concurrent `win32_ffi.lua` boots never race process-global Win32 state.
 * Restores the original process CWD once the last in-process replica lease is released.
 */
export function acquireProcessGameDir(
  gameDir: string,
  dllOverride?: string | undefined,
): ProcessGameDirLease {
  const resolvedGameDir = path.resolve(gameDir);
  const gameKey = normalizeDirKey(resolvedGameDir);

  if (activeRefCount > 0 && activeGameDirKey !== gameKey) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      "Cannot concurrently mount two different PoE2 game directories in in-process worker_threads.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  let dllDirPrepared = false;
  if (process.platform === "win32") {
    const targetDll = path.resolve(dllOverride ?? path.join(resolvedGameDir, "lua51.dll"));
    const dllDir = path.dirname(targetDll);
    const dllKey = normalizeDirKey(dllDir);
    if (preparedDllDirKey !== dllKey) {
      const koffi = loadKoffi();
      const k32 = koffi.load("kernel32.dll");
      const setDllDir = k32.func("SetDllDirectoryW", "int", ["str16"]);
      setDllDir(dllDir);
      for (const name of PRELOAD_SIBLING_DLLS) {
        const sibling = path.join(dllDir, name);
        if (fs.existsSync(sibling)) {
          try {
            koffi.load(sibling);
          } catch {
            // Non-fatal: system CRT/zlib may already be loaded.
          }
        }
      }
      preparedDllDirKey = dllKey;
    }
    dllDirPrepared = true;
  }

  if (activeRefCount === 0) {
    const currentCwd = process.cwd();
    savedOriginalCwd = currentCwd;
    if (normalizeDirKey(currentCwd) !== gameKey) {
      process.chdir(resolvedGameDir);
    }
    activeGameDirKey = gameKey;
  }
  activeRefCount += 1;

  let released = false;
  return {
    gameDir: resolvedGameDir,
    dllDirPrepared,
    release: () => {
      if (released) {
        return;
      }
      released = true;
      activeRefCount = Math.max(0, activeRefCount - 1);
      if (activeRefCount === 0) {
        const restoreTarget = savedOriginalCwd;
        activeGameDirKey = null;
        savedOriginalCwd = null;
        if (
          restoreTarget !== null &&
          normalizeDirKey(process.cwd()) !== normalizeDirKey(restoreTarget)
        ) {
          try {
            if (fs.existsSync(restoreTarget)) {
              process.chdir(restoreTarget);
            }
          } catch {
            // Best-effort CWD restore on teardown.
          }
        }
      }
    },
  };
}

/** Diagnostic snapshot for tests verifying refcount and idempotent guard state. */
export function getProcessGameDirGuardState(): {
  readonly activeRefCount: number;
  readonly activeGameDirKey: string | null;
  readonly preparedDllDirKey: string | null;
} {
  return {
    activeRefCount,
    activeGameDirKey,
    preparedDllDirKey,
  };
}
