// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { isRecord } from "@pob4agents/core";
import { toPosixPath } from "../paths.js";
import { type KoffiApi, loadKoffi } from "./koffi_loader.js";
import {
  LUA_GLOBALSINDEX,
  LUA_TTABLE,
  type LuaBindings,
  loadLua51,
  populateLuaGlobals,
  pushTracebackHandler,
  pushUtf8,
  readLuaString,
} from "./lua_host.js";
import { toNum } from "./spawn.js";

const LUA_TFUNCTION = 6;
const LUA_TSTRING = 4;

export interface LuaWorkerInitData {
  readonly runnerLua: string;
  readonly gameDir: string;
  readonly bridgeLua: string;
  readonly dllPath?: string | undefined;
  readonly skipSetDllDir?: boolean | undefined;
  readonly workerEnv: Readonly<Record<string, string>>;
}

export type LuaWorkerIncomingMessage =
  | {
      readonly kind: "rpc";
      readonly reqId: number;
      readonly line: string;
    }
  | {
      readonly kind: "shutdown";
    };

export type LuaWorkerOutgoingMessage =
  | {
      readonly kind: "ready";
      readonly bootEvents: readonly string[];
      readonly stderrTail: readonly string[];
    }
  | {
      readonly kind: "boot_error";
      readonly message: string;
      readonly bootEvents: readonly string[];
      readonly stderrTail: readonly string[];
    }
  | {
      readonly kind: "rpc_result";
      readonly reqId: number;
      readonly rawJson: string;
    }
  | {
      readonly kind: "rpc_error";
      readonly reqId: number;
      readonly message: string;
    }
  | {
      readonly kind: "closed";
    };

function parseWorkerInitData(raw: unknown): LuaWorkerInitData | null {
  if (!isRecord(raw)) {
    return null;
  }
  const runnerLua = typeof raw.runnerLua === "string" ? raw.runnerLua : "";
  const gameDir = typeof raw.gameDir === "string" ? raw.gameDir : "";
  const bridgeLua = typeof raw.bridgeLua === "string" ? raw.bridgeLua : "";
  if (runnerLua.length === 0 || gameDir.length === 0 || bridgeLua.length === 0) {
    return null;
  }
  const dllPath =
    typeof raw.dllPath === "string" && raw.dllPath.length > 0 ? raw.dllPath : undefined;
  const skipSetDllDir = raw.skipSetDllDir === true;
  const workerEnv: Record<string, string> = {};
  if (isRecord(raw.workerEnv)) {
    for (const [k, v] of Object.entries(raw.workerEnv)) {
      if (typeof v === "string") {
        workerEnv[k] = v;
      }
    }
  }
  return {
    runnerLua,
    gameDir,
    bridgeLua,
    ...(dllPath !== undefined ? { dllPath } : {}),
    skipSetDllDir,
    workerEnv,
  };
}

function parseIncomingMessage(raw: unknown): LuaWorkerIncomingMessage | null {
  if (!isRecord(raw) || typeof raw.kind !== "string") {
    return null;
  }
  if (raw.kind === "shutdown") {
    return { kind: "shutdown" };
  }
  if (
    raw.kind === "rpc" &&
    typeof raw.reqId === "number" &&
    Number.isSafeInteger(raw.reqId) &&
    typeof raw.line === "string"
  ) {
    return { kind: "rpc", reqId: raw.reqId, line: raw.line };
  }
  return null;
}

function readGlobalStringArray(
  koffi: KoffiApi,
  lua: LuaBindings,
  state: unknown,
  globalName: string,
): string[] {
  const out: string[] = [];
  lua.lua_getfield(state, LUA_GLOBALSINDEX, globalName);
  if (toNum(lua.lua_type(state, -1)) !== LUA_TTABLE) {
    lua.lua_settop(state, -2);
    return out;
  }
  const len = toNum(lua.lua_objlen(state, -1));
  for (let i = 1; i <= len; i += 1) {
    lua.lua_rawgeti(state, -1, i);
    if (toNum(lua.lua_type(state, -1)) === LUA_TSTRING) {
      out.push(readLuaString(koffi, lua, state, -1));
    }
    lua.lua_settop(state, -2);
  }
  lua.lua_settop(state, -2);
  return out;
}

function populateWorkerEnvGlobal(
  lua: LuaBindings,
  state: unknown,
  envMap: Readonly<Record<string, string>>,
): void {
  const entries = Object.entries(envMap);
  lua.lua_createtable(state, 0, entries.length);
  for (const [k, v] of entries) {
    pushUtf8(lua, state, v);
    lua.lua_setfield(state, -2, k);
  }
  lua.lua_setfield(state, LUA_GLOBALSINDEX, "__POB2_WORKER_ENV");
}

function invokeLuaRpcLine(
  koffi: KoffiApi,
  lua: LuaBindings,
  state: unknown,
  line: string,
):
  | { readonly ok: true; readonly rawJson: string }
  | { readonly ok: false; readonly message: string } {
  lua.lua_settop(state, 0);
  const errIdx = pushTracebackHandler(lua, state);
  lua.lua_getfield(state, LUA_GLOBALSINDEX, "__POB2_HANDLE_RPC_LINE");
  if (toNum(lua.lua_type(state, -1)) !== LUA_TFUNCTION) {
    lua.lua_settop(state, 0);
    return { ok: false, message: "Lua worker missing __POB2_HANDLE_RPC_LINE handler." };
  }
  pushUtf8(lua, state, line);
  const rc = toNum(lua.lua_pcall(state, 1, 1, errIdx));
  if (rc !== 0) {
    const errMsg = readLuaString(koffi, lua, state, -1);
    lua.lua_settop(state, 0);
    return { ok: false, message: errMsg || "Lua RPC handler failed." };
  }
  const rawJson =
    toNum(lua.lua_type(state, -1)) === LUA_TSTRING ? readLuaString(koffi, lua, state, -1) : "";
  lua.lua_settop(state, 0);
  return { ok: true, rawJson };
}

function startWorkerThread(): void {
  const port = parentPort;
  if (port === null) {
    return;
  }
  const init = parseWorkerInitData(workerData);
  if (init === null) {
    const msg: LuaWorkerOutgoingMessage = {
      kind: "boot_error",
      message: "Invalid Lua worker initialization data.",
      bootEvents: [],
      stderrTail: [],
    };
    port.postMessage(msg);
    port.close();
    return;
  }

  let koffi: KoffiApi;
  let lua: LuaBindings;
  let state: unknown = null;
  let closed = false;

  const closeLuaState = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    if (state !== null) {
      const target = state;
      state = null;
      try {
        lua.lua_close(target);
      } catch {
        // Ignore teardown error after close.
      }
    }
  };

  try {
    const runnerResolved = path.resolve(init.runnerLua);
    const gameDirResolved = path.resolve(init.gameDir);
    koffi = loadKoffi();
    lua = loadLua51(koffi, gameDirResolved, init.dllPath, {
      skipSetDllDir: init.skipSetDllDir === true,
    });
    state = lua.luaL_newstate();
    if (!state) {
      throw new Error("luaL_newstate() returned NULL");
    }
    lua.luaL_openlibs(state);
    populateLuaGlobals(lua, state, runnerResolved, [gameDirResolved, init.bridgeLua]);
    populateWorkerEnvGlobal(lua, state, init.workerEnv);
    lua.lua_pushboolean(state, 1);
    lua.lua_setfield(state, LUA_GLOBALSINDEX, "__POB2_INPROCESS_RPC");
    lua.lua_pushboolean(state, 1);
    lua.lua_setfield(state, LUA_GLOBALSINDEX, "__POB2_CWD_LOCKED");

    const rawScript = fs.readFileSync(runnerResolved);
    const chunkName = `@${toPosixPath(runnerResolved)}`;
    const errIdx = pushTracebackHandler(lua, state);
    const loadRc = toNum(lua.luaL_loadbuffer(state, rawScript, rawScript.length, chunkName));
    if (loadRc !== 0) {
      const errMsg = readLuaString(koffi, lua, state, -1);
      throw new Error(`headless_runner load error: ${errMsg}`);
    }
    const callRc = toNum(lua.lua_pcall(state, 0, 0, errIdx));
    const bootEvents = readGlobalStringArray(koffi, lua, state, "__POB2_BOOT_EVENTS");
    const stderrTail = readGlobalStringArray(koffi, lua, state, "__POB2_STDERR_TAIL");
    if (callRc !== 0) {
      const errMsg = readLuaString(koffi, lua, state, -1);
      closeLuaState();
      const errOut: LuaWorkerOutgoingMessage = {
        kind: "boot_error",
        message: errMsg || "headless_runner runtime error",
        bootEvents,
        stderrTail,
      };
      port.postMessage(errOut);
      port.close();
      return;
    }
    lua.lua_settop(state, 0);

    const readyMsg: LuaWorkerOutgoingMessage = {
      kind: "ready",
      bootEvents,
      stderrTail,
    };
    port.postMessage(readyMsg);
  } catch (err) {
    closeLuaState();
    const errOut: LuaWorkerOutgoingMessage = {
      kind: "boot_error",
      message: err instanceof Error ? err.message : String(err),
      bootEvents: [],
      stderrTail: [],
    };
    port.postMessage(errOut);
    port.close();
    return;
  }

  port.on("message", (raw: unknown) => {
    const msg = parseIncomingMessage(raw);
    if (msg === null) {
      return;
    }
    if (msg.kind === "shutdown") {
      closeLuaState();
      const closedMsg: LuaWorkerOutgoingMessage = { kind: "closed" };
      try {
        port.postMessage(closedMsg);
      } catch {
        // Ignore already-closed parentPort.
      }
      port.close();
      return;
    }
    if (closed || state === null) {
      const errOut: LuaWorkerOutgoingMessage = {
        kind: "rpc_error",
        reqId: msg.reqId,
        message: "Lua worker state is already closed.",
      };
      port.postMessage(errOut);
      return;
    }
    const res = invokeLuaRpcLine(koffi, lua, state, msg.line);
    if (res.ok) {
      const okOut: LuaWorkerOutgoingMessage = {
        kind: "rpc_result",
        reqId: msg.reqId,
        rawJson: res.rawJson,
      };
      port.postMessage(okOut);
    } else {
      const errOut: LuaWorkerOutgoingMessage = {
        kind: "rpc_error",
        reqId: msg.reqId,
        message: res.message,
      };
      port.postMessage(errOut);
    }
  });

  port.on("close", () => {
    closeLuaState();
  });
}

if (!isMainThread) {
  startWorkerThread();
}
