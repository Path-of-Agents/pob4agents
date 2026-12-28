// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, POB2_ENV_KEYS } from "@pob4agents/core";
import { toPosixPath } from "../paths.js";
import { type KoffiApi, type KoffiLibrary, type KoffiNativeFn, loadKoffi } from "./koffi_loader.js";
import { toNum } from "./spawn.js";

export const LUA_GLOBALSINDEX = -10002;
export const LUA_TTABLE = 5;

const PRELOAD_SIBLING_DLLS: readonly string[] = [
  "vcruntime140.dll",
  "vcruntime140_1.dll",
  "msvcp140.dll",
  "zlib1.dll",
];

export interface LuaBindings {
  luaL_newstate: KoffiNativeFn;
  luaL_openlibs: KoffiNativeFn;
  lua_close: KoffiNativeFn;
  luaL_loadbuffer: KoffiNativeFn;
  lua_pcall: KoffiNativeFn;
  lua_getfield: KoffiNativeFn;
  lua_setfield: KoffiNativeFn;
  lua_createtable: KoffiNativeFn;
  lua_rawseti: KoffiNativeFn;
  lua_rawgeti: KoffiNativeFn;
  lua_objlen: KoffiNativeFn;
  lua_pushlstring: KoffiNativeFn;
  lua_pushboolean: KoffiNativeFn;
  lua_type: KoffiNativeFn;
  lua_tolstring: KoffiNativeFn;
  lua_gettop: KoffiNativeFn;
  lua_settop: KoffiNativeFn;
}

export function bindLuaDll(koffi: KoffiApi, lib: KoffiLibrary): LuaBindings {
  return {
    luaL_newstate: lib.func("luaL_newstate", "void*", []),
    luaL_openlibs: lib.func("luaL_openlibs", "void", ["void*"]),
    lua_close: lib.func("lua_close", "void", ["void*"]),
    luaL_loadbuffer: lib.func("luaL_loadbuffer", "int", ["void*", "uint8*", "size_t", "str"]),
    lua_pcall: lib.func("lua_pcall", "int", ["void*", "int", "int", "int"]),
    lua_getfield: lib.func("lua_getfield", "void", ["void*", "int", "str"]),
    lua_setfield: lib.func("lua_setfield", "void", ["void*", "int", "str"]),
    lua_createtable: lib.func("lua_createtable", "void", ["void*", "int", "int"]),
    lua_rawseti: lib.func("lua_rawseti", "void", ["void*", "int", "int"]),
    lua_rawgeti: lib.func("lua_rawgeti", "void", ["void*", "int", "int"]),
    lua_objlen: lib.func("lua_objlen", "size_t", ["void*", "int"]),
    lua_pushlstring: lib.func("lua_pushlstring", "void", ["void*", "uint8*", "size_t"]),
    lua_pushboolean: lib.func("lua_pushboolean", "void", ["void*", "int"]),
    lua_type: lib.func("lua_type", "int", ["void*", "int"]),
    lua_tolstring: lib.func("lua_tolstring", "void*", [
      "void*",
      "int",
      koffi.out(koffi.pointer("size_t")),
    ]),
    lua_gettop: lib.func("lua_gettop", "int", ["void*"]),
    lua_settop: lib.func("lua_settop", "void", ["void*", "int"]),
  };
}

export function pushUtf8(lua: LuaBindings, state: unknown, text: string): void {
  const buf = Buffer.from(text, "utf8");
  const safeBuf = buf.length > 0 ? buf : Buffer.alloc(1);
  lua.lua_pushlstring(state, safeBuf, buf.length);
}

export function readLuaString(
  koffi: KoffiApi,
  lua: LuaBindings,
  state: unknown,
  idx: number,
): string {
  const lenOut: number[] = [0];
  const ptr = lua.lua_tolstring(state, idx, lenOut);
  const len = Number(lenOut[0] ?? 0);
  if (!ptr || len <= 0) {
    return "";
  }
  const decoded = koffi.decode(ptr, "uint8", len);
  if (decoded instanceof Uint8Array) {
    return Buffer.from(decoded).toString("utf8");
  }
  if (Array.isArray(decoded)) {
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i += 1) {
      bytes[i] = toNum(decoded[i]);
    }
    return Buffer.from(bytes).toString("utf8");
  }
  return "";
}

export function populateLuaGlobals(
  lua: LuaBindings,
  state: unknown,
  runnerLua: string,
  scriptArgs: readonly string[],
): void {
  lua.lua_createtable(state, scriptArgs.length, 1);
  pushUtf8(lua, state, runnerLua);
  lua.lua_rawseti(state, -2, 0);
  for (let i = 0; i < scriptArgs.length; i += 1) {
    const argVal = scriptArgs[i];
    if (argVal !== undefined) {
      pushUtf8(lua, state, argVal);
      lua.lua_rawseti(state, -2, i + 1);
    }
  }
  lua.lua_setfield(state, LUA_GLOBALSINDEX, "arg");

  lua.lua_pushboolean(state, 1);
  lua.lua_setfield(state, LUA_GLOBALSINDEX, "__POB2_WIN_LUA_HOST");
  lua.lua_pushboolean(state, 1);
  lua.lua_setfield(state, LUA_GLOBALSINDEX, "__POB_WIN_LUA_HOST");

  pushUtf8(lua, state, toPosixPath(path.dirname(runnerLua)));
  lua.lua_setfield(state, LUA_GLOBALSINDEX, "__POB_LUA_DIR");
}

export function pushTracebackHandler(lua: LuaBindings, state: unknown): number {
  lua.lua_getfield(state, LUA_GLOBALSINDEX, "debug");
  if (toNum(lua.lua_type(state, -1)) !== LUA_TTABLE) {
    lua.lua_settop(state, -2);
    return 0;
  }
  lua.lua_getfield(state, -1, "traceback");
  lua.lua_setfield(state, LUA_GLOBALSINDEX, "__POB_HOST_TB_TMP");
  lua.lua_settop(state, -2);
  lua.lua_getfield(state, LUA_GLOBALSINDEX, "__POB_HOST_TB_TMP");
  return toNum(lua.lua_gettop(state));
}

export interface LoadLua51Options {
  readonly skipSetDllDir?: boolean | undefined;
}

export function loadLua51(
  koffi: KoffiApi,
  gameDir: string,
  dllOverride?: string | undefined,
  options?: LoadLua51Options | undefined,
): LuaBindings {
  const resolvedDir = path.resolve(gameDir);
  const targetDll = path.resolve(dllOverride ?? path.join(resolvedDir, "lua51.dll"));
  if (!fs.existsSync(targetDll)) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `lua51.dll not found at ${targetDll}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const dllDir = path.dirname(targetDll);

  if (process.platform === "win32" && options?.skipSetDllDir !== true) {
    const k32 = koffi.load("kernel32.dll");
    const setDllDir = k32.func("SetDllDirectoryW", "int", ["str16"]);
    setDllDir(dllDir);
  }

  if (options?.skipSetDllDir !== true) {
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
  }

  const lib = koffi.load(targetDll);
  return bindLuaDll(koffi, lib);
}

export function runLuaScript(
  gameDir: string,
  runnerLua: string,
  scriptArgs: readonly string[],
  dllPath?: string | undefined,
): number {
  const runnerResolved = path.resolve(runnerLua);
  if (!fs.existsSync(runnerResolved)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Lua runner script not found at ${runnerResolved}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const gameDirResolved = path.resolve(gameDir);
  const normArgs = [...scriptArgs];
  if (normArgs.length > 0 && normArgs[0] !== undefined) {
    if (path.resolve(normArgs[0]) === gameDirResolved) {
      normArgs[0] = gameDirResolved;
    }
  }

  const koffi = loadKoffi();
  const lua = loadLua51(koffi, gameDirResolved, dllPath);
  const state = lua.luaL_newstate();
  if (!state) {
    throw new AppError("POE2-LUA-LOAD-ERROR", "LuaError", "luaL_newstate() returned NULL", {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
    });
  }

  try {
    lua.luaL_openlibs(state);
    populateLuaGlobals(lua, state, runnerResolved, normArgs);

    const rawScript = fs.readFileSync(runnerResolved);
    const chunkName = `@${toPosixPath(runnerResolved)}`;
    const errIdx = pushTracebackHandler(lua, state);

    const loadRc = toNum(lua.luaL_loadbuffer(state, rawScript, rawScript.length, chunkName));
    if (loadRc !== 0) {
      const errMsg = readLuaString(koffi, lua, state, -1);
      process.stderr.write(`win_lua_host load error: ${errMsg}\n`);
      return 1;
    }

    const callRc = toNum(lua.lua_pcall(state, 0, 0, errIdx));
    if (callRc !== 0) {
      const errMsg = readLuaString(koffi, lua, state, -1);
      process.stderr.write(`win_lua_host runtime error: ${errMsg}\n`);
      return 1;
    }
    return 0;
  } finally {
    lua.lua_close(state);
  }
}

export function runLuaHostCli(
  argv: readonly string[],
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): number {
  let idx = 0;
  let dllOverride: string | undefined;
  if (argv.length >= 2 && argv[0] === "--dll") {
    dllOverride = argv[1];
    idx = 2;
  }
  const positional = argv.slice(idx);
  const runnerLua = positional[0];
  const gameDir = positional[1];
  if (!runnerLua || !gameDir) {
    process.stderr.write(
      "Usage: pob2 _lua-host [--dll <lua51.dll>] <runner_lua> <game_dir> [bridge_lua ...]\n",
    );
    return EXIT_CODES.USAGE;
  }
  const scriptArgs = positional.slice(1);
  if (!dllOverride) {
    const envDll = env[POB2_ENV_KEYS.LUA51_DLL]?.trim();
    if (envDll) {
      dllOverride = envDll;
    }
  }
  try {
    return runLuaScript(gameDir, runnerLua, scriptArgs, dllOverride);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${msg}\n`);
    return err instanceof AppError ? err.exitCode : EXIT_CODES.INVALID_ARGS;
  }
}
