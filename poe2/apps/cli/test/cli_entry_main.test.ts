// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";
import { EXIT_CODES } from "@pob4agents/core";
import { checkSupportedNodeVersion } from "../src/cli/index.js";
import { CLI_VERSION } from "../src/version.js";

// This file runs from dist/test/, next to the built entry in dist/src/cli/.
const DIST_DIR = path.resolve(import.meta.dirname, "..");

/** `pob2 --version --json` started by node from `entry`: its exit code and stdout. */
function runVersion(entry: string, runtimeDir: string): { status: number | null; stdout: string } {
  const result = spawnSync(process.execPath, [entry, "--version", "--json"], {
    encoding: "utf8",
    env: { ...process.env, POB2_OFFLINE: "1", POB2_RUNTIME_DIR: runtimeDir },
  });
  return { status: result.status, stdout: result.stdout };
}

function assertVersionPrinted(entry: string, runtimeDir: string): void {
  const { status, stdout } = runVersion(entry, runtimeDir);
  assert.equal(status, 0);
  const parsed: unknown = JSON.parse(stdout);
  assert.ok(typeof parsed === "object" && parsed !== null && "version" in parsed, stdout);
  assert.equal(parsed.version, CLI_VERSION);
}

describe("the built CLI runs however node is pointed at its entry", () => {
  let tempDir = "";
  let runtimeDir = "";

  before(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-entry-"));
    runtimeDir = path.join(tempDir, "runtime");
  });

  after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("runs from the real path", () => {
    assertVersionPrinted(path.join(DIST_DIR, "src", "cli", "index.js"), runtimeDir);
  });

  it("runs without the .js extension", () => {
    assertVersionPrinted(path.join(DIST_DIR, "src", "cli", "index"), runtimeDir);
  });

  it("runs through a symlinked directory", (t: TestContext) => {
    const linked = path.join(tempDir, "linked-dist");
    try {
      // A junction on Windows, which needs no privilege; the type is ignored elsewhere.
      fs.symlinkSync(DIST_DIR, linked, "junction");
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "EPERM") {
        t.skip("this system does not allow creating a symlink");
        return;
      }
      throw err;
    }
    assertVersionPrinted(path.join(linked, "src", "cli", "index.js"), runtimeDir);
  });

  it("enforces Node >= 26 in non-SEA mode while allowing SEA binaries and Node 26+", () => {
    const oldErr = checkSupportedNodeVersion("22.14.0", false);
    assert.ok(oldErr !== null);
    assert.equal(oldErr.exitCode, EXIT_CODES.INVALID_ARGS);
    assert.ok(oldErr.message.includes(">= 26"));
    assert.ok(oldErr.message.includes("22.14.0"));

    assert.equal(checkSupportedNodeVersion("26.0.0", false), null);
    assert.equal(checkSupportedNodeVersion("26.14.0", false), null);
    assert.equal(checkSupportedNodeVersion("20.11.0", true), null);
  });
});
