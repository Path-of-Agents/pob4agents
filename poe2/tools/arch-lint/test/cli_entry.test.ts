// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_JS = fileURLToPath(new URL("../src/cli.js", import.meta.url));

function assertRunsHelp(entry: string): void {
  const res = spawnSync(process.execPath, [entry, "--help"], { encoding: "utf8" });
  assert.equal(res.status, 0, `${entry}: ${res.stderr}`);
  assert.match(res.stdout, /^Usage: arch-lint /, entry);
}

describe("arch-lint cli entry", () => {
  it("runs when Node is started on its file, with or without the extension", () => {
    assertRunsHelp(CLI_JS);
    assertRunsHelp(CLI_JS.replace(/\.js$/, ""));
  });

  it("runs when Node is started through a symlink to it", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-link-"));
    try {
      const link = path.join(dir, "arch-lint.js");
      try {
        fs.symlinkSync(CLI_JS, link);
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "EPERM") {
          t.skip("this account may not create symlinks (Windows without Developer Mode)");
          return;
        }
        throw err;
      }
      assertRunsHelp(link);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
