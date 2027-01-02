// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, isRecord } from "@pob4agents/core";
import { type KoffiApi, type KoffiNativeFn, loadKoffi } from "./koffi_loader.js";

export const STARTF_USESHOWWINDOW = 0x00000001;
export const SW_HIDE = 0;
export const CREATE_NEW_PROCESS_GROUP = 0x00000200;
export const CREATE_UNICODE_ENVIRONMENT = 0x00000400;
export const CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
export const CREATE_NO_WINDOW = 0x08000000;
export const ERROR_ACCESS_DENIED = 5;

export const EXPECTED_STARTUPINFOW_SIZE_X64 = 104;

interface Kernel32SpawnBindings {
  koffi: KoffiApi;
  startupInfoSize: number;
  createProcessW: KoffiNativeFn;
  getLastError: KoffiNativeFn;
  closeHandle: KoffiNativeFn;
}

let cachedBindings: Kernel32SpawnBindings | null = null;

/** A koffi integer result (`number` or `bigint`) as a number; 0 for anything else. */
export function toNum(val: unknown): number {
  if (typeof val === "number") {
    return val;
  }
  if (typeof val === "bigint") {
    return Number(val);
  }
  return 0;
}

function getKernel32Bindings(): Kernel32SpawnBindings {
  if (cachedBindings !== null) {
    return cachedBindings;
  }
  const koffi = loadKoffi();
  const startupInfoType = koffi.struct("POB2_STARTUPINFOW", {
    cb: "uint32",
    lpReserved: "void*",
    lpDesktop: "void*",
    lpTitle: "void*",
    dwX: "uint32",
    dwY: "uint32",
    dwXSize: "uint32",
    dwYSize: "uint32",
    dwXCountChars: "uint32",
    dwYCountChars: "uint32",
    dwFillAttribute: "uint32",
    dwFlags: "uint32",
    wShowWindow: "uint16",
    cbReserved2: "uint16",
    lpReserved2: "void*",
    hStdInput: "void*",
    hStdOutput: "void*",
    hStdError: "void*",
  });
  const startupInfoSize = koffi.sizeof(startupInfoType);
  if (process.arch === "x64" && startupInfoSize !== EXPECTED_STARTUPINFOW_SIZE_X64) {
    throw new AppError(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      `Unexpected STARTUPINFOW size on x64: got ${startupInfoSize}, expected ${EXPECTED_STARTUPINFOW_SIZE_X64}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  const processInfoType = koffi.struct("POB2_PROCESS_INFORMATION", {
    hProcess: "void*",
    hThread: "void*",
    dwProcessId: "uint32",
    dwThreadId: "uint32",
  });

  const k32 = koffi.load("kernel32.dll");
  const createProcessW = k32.func("CreateProcessW", "int", [
    "str16",
    "void*",
    "void*",
    "void*",
    "int",
    "uint32",
    "void*",
    "str16",
    koffi.pointer(startupInfoType),
    koffi.out(koffi.pointer(processInfoType)),
  ]);
  const getLastError = k32.func("GetLastError", "uint32", []);
  const closeHandle = k32.func("CloseHandle", "int", ["void*"]);

  cachedBindings = {
    koffi,
    startupInfoSize,
    createProcessW,
    getLastError,
    closeHandle,
  };
  return cachedBindings;
}

export function quoteWinArg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  if (!/[\s"]/.test(arg)) {
    return arg;
  }
  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < arg.length; i += 1) {
    const ch = arg[i];
    if (ch === "\\") {
      backslashes += 1;
    } else if (ch === '"') {
      out += `${"\\".repeat(backslashes * 2 + 1)}"`;
      backslashes = 0;
    } else {
      if (backslashes > 0) {
        out += "\\".repeat(backslashes);
        backslashes = 0;
      }
      if (ch !== undefined) {
        out += ch;
      }
    }
  }
  if (backslashes > 0) {
    out += "\\".repeat(backslashes * 2);
  }
  out += '"';
  return out;
}

export function buildWinCommandLine(exePath: string, args: readonly string[]): string {
  return [exePath, ...args].map(quoteWinArg).join(" ");
}

function buildUnicodeEnvBlock(env: NodeJS.ProcessEnv): Buffer {
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && k.length > 0) {
      pairs.push([k, v]);
    }
  }
  pairs.sort((a, b) => a[0].toUpperCase().localeCompare(b[0].toUpperCase()));
  const joined = `${pairs.map(([k, v]) => `${k}=${v}`).join("\0")}\0\0`;
  return Buffer.from(joined, "utf16le");
}

export interface HiddenSpawnOptions {
  readonly cwd?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

/**
 * Spawn a hidden background Windows process via `CreateProcessW` with
 * `CREATE_NO_WINDOW | SW_HIDE` and `bInheritHandles = 0` (`hStdOutput/Error = null`)
 * so no console window flashes and no parent handles leak. Background `_daemon`
 * processes redirect their own logs directly to `daemon_poe2.log` at startup.
 */
export function spawnHiddenWinProcess(
  exePath: string,
  args: readonly string[],
  options: HiddenSpawnOptions = {},
): number {
  if (process.platform !== "win32") {
    throw new AppError(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      "spawnHiddenWinProcess is Windows-only",
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      },
    );
  }
  const bindings = getKernel32Bindings();
  const cmdLine = buildWinCommandLine(exePath, args);
  const envBuf = options.env ? buildUnicodeEnvBlock(options.env) : null;
  const envFlag = envBuf ? CREATE_UNICODE_ENVIRONMENT : 0;

  const baseFlags = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | envFlag;
  const attemptFlags: readonly number[] = [baseFlags | CREATE_BREAKAWAY_FROM_JOB, baseFlags];

  let lastErr = 0;
  for (let i = 0; i < attemptFlags.length; i += 1) {
    const flags = attemptFlags[i] ?? baseFlags;
    const cmdBuf = Buffer.from(`${cmdLine}\0`, "utf16le");
    const si = {
      cb: bindings.startupInfoSize,
      lpReserved: null,
      lpDesktop: null,
      lpTitle: null,
      dwX: 0,
      dwY: 0,
      dwXSize: 0,
      dwYSize: 0,
      dwXCountChars: 0,
      dwYCountChars: 0,
      dwFillAttribute: 0,
      dwFlags: STARTF_USESHOWWINDOW,
      wShowWindow: SW_HIDE,
      cbReserved2: 0,
      lpReserved2: null,
      hStdInput: null,
      hStdOutput: null,
      hStdError: null,
    };
    const pi: Record<string, unknown> = {
      hProcess: null,
      hThread: null,
      dwProcessId: 0,
      dwThreadId: 0,
    };

    const ok = toNum(
      bindings.createProcessW(
        exePath,
        cmdBuf,
        null,
        null,
        0,
        flags,
        envBuf,
        options.cwd ?? null,
        si,
        pi,
      ),
    );
    if (ok !== 0) {
      if (pi.hThread) {
        bindings.closeHandle(pi.hThread);
      }
      if (pi.hProcess) {
        bindings.closeHandle(pi.hProcess);
      }
      const pid = isRecord(pi) ? toNum(pi.dwProcessId) : 0;
      if (pid <= 0) {
        throw new AppError(
          "POE2-DAEMON-ERROR",
          "DaemonError",
          "CreateProcessW succeeded but returned invalid dwProcessId",
          { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
        );
      }
      return pid;
    }

    lastErr = toNum(bindings.getLastError());
    if (i === 0 && lastErr === ERROR_ACCESS_DENIED) {
      continue;
    }
    break;
  }

  throw new AppError(
    "POE2-DAEMON-ERROR",
    "DaemonError",
    `CreateProcessW failed for '${exePath}' (Win32 error ${lastErr})`,
    { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
  );
}
