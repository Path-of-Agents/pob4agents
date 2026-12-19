// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const RUN_PARITY_JS = fileURLToPath(new URL("../src/run_parity.js", import.meta.url));

/** A gate that runs nothing must not pass: an unknown suite is refused with exit 1. */
function assertRefusesUnknownSuite(entry: string): void {
  const res = spawnSync(process.execPath, [entry, "--suite", "no-such-suite"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 1, `${entry}: ${res.stdout}${res.stderr}`);
  assert.match(res.stderr, /golden-parity argument error: Invalid --suite value 'no-such-suite'/);
}

describe("golden-parity cli entry", () => {
  it("runs when Node is started on its file, with or without the extension", () => {
    assertRefusesUnknownSuite(RUN_PARITY_JS);
    assertRefusesUnknownSuite(RUN_PARITY_JS.replace(/\.js$/, ""));
  });

  it("runs when Node is started through a symlink to it", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-parity-link-"));
    try {
      const link = path.join(dir, "run_parity.js");
      try {
        fs.symlinkSync(RUN_PARITY_JS, link);
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "EPERM") {
          t.skip("this account may not create symlinks (Windows without Developer Mode)");
          return;
        }
        throw err;
      }
      assertRefusesUnknownSuite(link);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
