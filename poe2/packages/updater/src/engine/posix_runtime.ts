// SPDX-License-Identifier: GPL-3.0-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  POSIX_LUAJIT_COMMIT,
  POSIX_LUAUTF8_TAG,
  resolveRealExecPath,
} from "@pob4agents/lua-bridge";
import { releasePlatformTag } from "../net/releases.js";

export const POSIX_RUNTIME_FILES = ["bin/luajit", "bin/lua-utf8.so"] as const;
export const POSIX_RUNTIME_STAMP = "bin/runtime.stamp" as const;

export const POSIX_SELF_TEST_LUA =
  'local c = 1; c += 41; assert(c == 42); local s = "poe"; s ..= "2"; assert(s == "poe2"); ' +
  'local u = require("lua-utf8"); assert(u.len("精魂") == 2)';

export interface PosixRuntimeHealth {
  readonly ok: boolean;
  readonly current: boolean;
  readonly healedPermissions: readonly string[];
  readonly missingFiles: readonly string[];
  readonly pin: string;
  readonly selfTestError?: string | undefined;
}

export function runtimePin(): string {
  return `luajit=${POSIX_LUAJIT_COMMIT} lua-utf8=${POSIX_LUAUTF8_TAG}`;
}

export function runtimeAssetName(version: string, platformTag?: string | undefined): string {
  const cleanVer = version.trim().replace(/^(?:poe2-)?v/i, "");
  return `pob4agents2-runtime-${cleanVer}-${platformTag ?? releasePlatformTag()}.tar.gz`;
}

function isRuntimeOverridden(platform: NodeJS.Platform, env: Readonly<NodeJS.ProcessEnv>): boolean {
  return (
    platform === "win32" ||
    (env.POB2_ENGINE_CMD ?? "").trim().length > 0 ||
    (env.POB2_LUAJIT ?? "").trim().length > 0
  );
}

export function resolveBundledPosixRuntimeDir(execPath: string = process.execPath): string | null {
  const execDir = path.dirname(resolveRealExecPath(execPath));
  const candidates = [path.join(execDir, "runtime"), path.resolve(execDir, "..", "runtime")];
  for (const cand of candidates) {
    const allPresent = POSIX_RUNTIME_FILES.every((rel) => {
      const full = path.join(cand, rel);
      return fs.existsSync(full) && fs.statSync(full).isFile();
    });
    if (allPresent) {
      return cand;
    }
  }
  return null;
}

function hasRuntimeFiles(rootDir: string): boolean {
  return POSIX_RUNTIME_FILES.every((rel) => {
    const full = path.join(rootDir, rel);
    return fs.existsSync(full) && fs.statSync(full).isFile();
  });
}

function isRuntimeStampCurrent(rootDir: string): boolean {
  const stampPath = path.join(rootDir, POSIX_RUNTIME_STAMP);
  try {
    return fs.readFileSync(stampPath, "utf8").trim() === runtimePin();
  } catch {
    return false;
  }
}

export function posixRuntimeIsCurrent(
  engineDir: string,
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly execPath?: string | undefined;
  } = {},
): boolean {
  const plat = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (isRuntimeOverridden(plat, env)) {
    return true;
  }
  const eng = path.resolve(engineDir);
  if (hasRuntimeFiles(eng)) {
    return isRuntimeStampCurrent(eng);
  }
  const bundled = resolveBundledPosixRuntimeDir(options.execPath);
  if (bundled !== null) {
    return isRuntimeStampCurrent(bundled);
  }
  return false;
}

/**
 * Self-heal missing POSIX execute bits (`0o755`) on `bin/luajit` and `bin/lua-utf8.so`
 * (e.g. after copying or extracting archives without preserving file modes).
 */
export function ensurePosixPermissions(
  engineDir: string,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  if (platform === "win32") {
    return [];
  }
  const eng = path.resolve(engineDir);
  const healed: string[] = [];
  for (const rel of POSIX_RUNTIME_FILES) {
    const full = path.join(eng, rel);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && (st.mode & 0o111) === 0) {
        fs.chmodSync(full, 0o755);
        healed.push(rel);
      }
    } catch {
      // Missing or inaccessible file is reported by health check.
    }
  }
  return healed;
}

export function selfTestPosixRuntime(
  binDir: string,
  options: {
    readonly timeoutMs?: number | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): string | null {
  const luajitPath = path.join(path.resolve(binDir), "luajit");
  if (!fs.existsSync(luajitPath)) {
    return `Pinned LuaJIT binary not found at ${luajitPath}`;
  }
  const childEnv: NodeJS.ProcessEnv = {
    ...(options.env ?? process.env),
    LUA_CPATH: `${path.resolve(binDir)}/?.so;;`,
  };
  const proc = spawnSync(luajitPath, ["-e", POSIX_SELF_TEST_LUA], {
    env: childEnv,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 15_000,
    windowsHide: true,
  });
  if (proc.error) {
    return proc.error.message;
  }
  if (proc.status !== 0) {
    const detail = (proc.stderr || proc.stdout || `exit ${String(proc.status)}`).trim();
    return detail.slice(-400);
  }
  return null;
}

export function checkPosixRuntimeHealth(
  engineDir: string,
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly execPath?: string | undefined;
    readonly runSelfTest?: boolean | undefined;
  } = {},
): PosixRuntimeHealth {
  const plat = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pin = runtimePin();

  if (isRuntimeOverridden(plat, env)) {
    return {
      ok: true,
      current: true,
      healedPermissions: [],
      missingFiles: [],
      pin,
    };
  }

  const eng = path.resolve(engineDir);
  const bundled = hasRuntimeFiles(eng) ? null : resolveBundledPosixRuntimeDir(options.execPath);
  const activeRoot = bundled ?? eng;
  const missingFiles: string[] = [];
  for (const rel of POSIX_RUNTIME_FILES) {
    const full = path.join(activeRoot, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      missingFiles.push(rel);
    }
  }
  const healedPermissions = ensurePosixPermissions(activeRoot, plat);
  const current = posixRuntimeIsCurrent(eng, {
    platform: plat,
    env,
    execPath: options.execPath,
  });

  if (missingFiles.length > 0) {
    return {
      ok: false,
      current: false,
      healedPermissions,
      missingFiles,
      pin,
    };
  }

  if (options.runSelfTest) {
    const selfErr = selfTestPosixRuntime(path.join(activeRoot, "bin"), { env });
    if (selfErr !== null) {
      return {
        ok: false,
        current,
        healedPermissions,
        missingFiles,
        pin,
        selfTestError: selfErr,
      };
    }
  }

  return {
    ok: true,
    current,
    healedPermissions,
    missingFiles,
    pin,
  };
}
