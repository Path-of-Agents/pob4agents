// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveCacheDir, resolveRuntimeDir } from "@pob4agents/platform";

// Every package's `test` script preloads the workspace's test-home.mjs, which moves HOME and the
// per-user data variables into a temp dir and records their previous values in this variable.
const ORIGINAL_ENV_VAR = "POB4AGENTS2_TEST_ORIGINAL_ENV";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The sandboxed variable names, and the values of those that were set. */
function readOriginalEnv(): { readonly names: string[]; readonly env: Record<string, string> } {
  const raw = process.env[ORIGINAL_ENV_VAR];
  assert.ok(raw !== undefined, `${ORIGINAL_ENV_VAR} is unset: test-home.mjs was not preloaded`);
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `${ORIGINAL_ENV_VAR} is not a JSON object`);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === "string") {
      env[name] = value;
    }
  }
  return { names: Object.keys(parsed), env };
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

describe("@pob4agents/platform test home sandbox", () => {
  it("resolves the default runtime and cache dirs inside a temp home, away from the real ones", () => {
    const { names, env: original } = readOriginalEnv();
    const realHome =
      (process.platform === "win32" ? original.USERPROFILE : original.HOME) ??
      os.userInfo().homedir;
    const realRuntime = resolveRuntimeDir(undefined, { env: original, homeDir: realHome });
    const home = os.homedir();

    assert.ok(isInside(home, os.tmpdir()), `home ${home} is not under ${os.tmpdir()}`);
    assert.notEqual(path.resolve(home), path.resolve(realHome));
    assert.ok(!isInside(realRuntime, home), "the recorded real env is itself sandboxed");
    // What resolveRuntimeDir reads besides POB2_*: the sandbox must cover each of them.
    for (const name of ["HOME", "USERPROFILE", "XDG_DATA_HOME", "LOCALAPPDATA"]) {
      assert.ok(names.includes(name), `test-home.mjs does not sandbox ${name}`);
    }
    for (const name of names) {
      const value = process.env[name] ?? "";
      assert.ok(isInside(value, home), `${name}=${value} is outside the temp home ${home}`);
    }

    for (const [label, dir] of [
      ["runtime", resolveRuntimeDir()],
      ["cache", resolveCacheDir()],
    ] as const) {
      assert.ok(isInside(dir, home), `${label} dir ${dir} is outside the temp home ${home}`);
      assert.ok(!isInside(dir, realRuntime), `${label} dir ${dir} is inside ${realRuntime}`);
    }
  });
});
