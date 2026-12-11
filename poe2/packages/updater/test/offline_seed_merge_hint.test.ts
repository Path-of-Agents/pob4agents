// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { bootstrapEngine } from "@pob4agents/updater";

describe("offline PoE2 seed diagnostics", () => {
  it("names both archives and both required trees when the seed dir is half-extracted", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-offline-seed-hint-"));
    try {
      // Half a seed: the engine archive landed, the zh-pack (Data/bridge) did not.
      const seedDir = path.join(tmpRoot, "seed");
      fs.mkdirSync(path.join(seedDir, "PoE2"), { recursive: true });
      fs.writeFileSync(path.join(seedDir, "PoE2", "Launch.lua"), "-- launch\n", "utf8");

      await assert.rejects(
        () =>
          bootstrapEngine({
            targetDir: path.join(tmpRoot, "engine"),
            runtimeDir: path.join(tmpRoot, "rt"),
            fromDir: seedDir,
            platform: "win32",
            env: {},
          }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.match(msg, /Offline PoE2 seed directory is invalid or incomplete/);
          assert.match(msg, /pob2-engine\.zip/);
          assert.match(msg, /pob2-zh-pack\.zip/);
          assert.match(msg, /PoE2\//);
          assert.match(msg, /Data\/bridge/);
          return true;
        },
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
