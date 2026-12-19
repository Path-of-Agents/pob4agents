// SPDX-License-Identifier: GPL-3.0-only
// Every workspace `test` script preloads this file (`node --import ../../test-home.mjs --test ...`),
// and Node runs it in each test process before the tests. It points the home and per-user data
// variables at a fresh temp directory, so a default runtime, cache, config, secrets or agent-skill
// path can never resolve into the developer's real folders. A test once filled the real Trade2
// rate-limiter state, which the real `pob2 trade` commands read, with fake hits.
// It also removes every POB2_* variable the developer's shell exported, except the few in
// PASSED_THROUGH, and the bare session cookies, so an exported runtime or cache dir, offline
// switch, language, session or token never reaches a test. A test of a variable's precedence sets
// or clears the ones it checks.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The sandboxed variables' values from before any sandbox, and the names removed and let through,
// for the guard test in packages/platform. Set once, so a test process started from a sandboxed
// one still records the developer's real ones (and keeps what its parent set for it).
const ORIGINAL_ENV_VAR = "POB4AGENTS2_TEST_ORIGINAL_ENV";

// The only POB2_* variables a test takes from the developer's shell.
const PASSED_THROUGH = [
  // Where the live-engine tests find the engine and its Lua runtime; without one they skip.
  "POB2_ENGINE_DIR",
  "POB2_ROOT",
  "POB2_LUAJIT",
  "POB2_LUA51_DLL",
  "POB2_ENGINE_CMD",
  // Opt-in test knobs: timing slack for a slow machine, and the live d2core samples.
  "POB2_TEST_PERF_SLACK",
  "POB2_LIVE_D2CORE_TESTS",
];

// Session cookies under their bare names, which the engine launcher also strips from its child.
const SESSION_VARS = ["POESESSID", "POE_COOKIE"];

// Each variable's place inside the temp home follows the usual layout, so a path built from HOME
// and one built from the variable agree.
const SANDBOXED = {
  HOME: [],
  USERPROFILE: [],
  XDG_DATA_HOME: [".local", "share"],
  XDG_CONFIG_HOME: [".config"],
  XDG_CACHE_HOME: [".cache"],
  XDG_STATE_HOME: [".local", "state"],
  LOCALAPPDATA: ["AppData", "Local"],
  APPDATA: ["AppData", "Roaming"],
};

if (process.env[ORIGINAL_ENV_VAR] === undefined) {
  const sandboxed = {};
  for (const name of Object.keys(SANDBOXED)) {
    sandboxed[name] = process.env[name] ?? null;
  }
  // Names only: a removed value may be a cookie or a token. Upper-cased, since Windows reads a
  // variable whatever its case.
  const removed = [];
  for (const name of Object.keys(process.env)) {
    const upper = name.toUpperCase();
    const isPob2 = upper.startsWith("POB2_");
    if ((isPob2 && !PASSED_THROUGH.includes(upper)) || SESSION_VARS.includes(upper)) {
      delete process.env[name];
      removed.push(name);
    }
  }
  process.env[ORIGINAL_ENV_VAR] = JSON.stringify({
    sandboxed,
    removed: removed.sort(),
    passedThrough: PASSED_THROUGH,
  });
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-test-home-"));
for (const [name, segments] of Object.entries(SANDBOXED)) {
  process.env[name] = path.join(home, ...segments);
}

function removeHome() {
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch {
    // A child a test left running may still hold a file open (Windows); the OS temp cleanup
    // takes what is left, and a failed cleanup must not fail the run.
  }
}

process.on("exit", removeHome);

// A signal that ends the process skips "exit". Each handler runs once: when nothing else listens
// it removes the home and raises the same signal again, which now meets the default action, so
// the process still dies by that signal. When a test listens too, the test decides what happens,
// and "exit" cleans up if it exits. Windows is left out: there, raising a signal on yourself
// terminates the process instead of emulating the default action.
if (process.platform !== "win32") {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => {
      if (process.listenerCount(signal) > 0) {
        return;
      }
      removeHome();
      process.kill(process.pid, signal);
    });
  }
}
