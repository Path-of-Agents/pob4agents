// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { bootstrapEngine } from "@pob4agents/updater";

/** Runs the offline seed against `seedDir` and returns the rejection message it produced. */
async function rejectionMessage(
  tmpRoot: string,
  seedDir: string,
  platform: NodeJS.Platform,
): Promise<string> {
  let message = "";
  await assert.rejects(
    () =>
      bootstrapEngine({
        targetDir: path.join(tmpRoot, "engine"),
        runtimeDir: path.join(tmpRoot, "rt"),
        fromDir: seedDir,
        platform,
        env: {},
      }),
    (err: unknown) => {
      message = err instanceof Error ? err.message : String(err);
      return true;
    },
  );
  return message;
}

function assertSeedHint(message: string): void {
  assert.match(message, /Offline PoE2 seed directory is invalid or incomplete/);
  assert.match(message, /pob2-engine\.zip/);
  assert.match(message, /pob2-zh-pack\.zip/);
  assert.match(message, /SAME directory/);
  assert.match(message, /PoE2\//);
  assert.match(message, /Data\/bridge/);
  assert.match(message, /POSIX seeds also need bin\/luajit/);
}

describe("offline PoE2 seed diagnostics", () => {
  it("names both archives and both required trees when only the engine archive is extracted", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-offline-seed-hint-"));
    try {
      // Half a seed: pob2-engine.zip landed, the zh-pack (Data/bridge) did not.
      const seedDir = path.join(tmpRoot, "seed");
      fs.mkdirSync(path.join(seedDir, "PoE2"), { recursive: true });
      fs.writeFileSync(path.join(seedDir, "PoE2", "Launch.lua"), "-- launch\n", "utf8");

      assertSeedHint(await rejectionMessage(tmpRoot, seedDir, "win32"));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("names both archives and both required trees when only the zh-pack is extracted", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-offline-seed-hint-"));
    try {
      // The other half: Data/bridge exists but the engine archive (PoE2/) never landed.
      const seedDir = path.join(tmpRoot, "seed");
      fs.mkdirSync(path.join(seedDir, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(seedDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      assertSeedHint(await rejectionMessage(tmpRoot, seedDir, "win32"));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("states the extra POSIX requirement (bin/luajit) in the same one-line hint", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-offline-seed-hint-"));
    try {
      const seedDir = path.join(tmpRoot, "seed");
      fs.mkdirSync(path.join(seedDir, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(seedDir, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(seedDir, "PoE2", "Launch.lua"), "-- launch\n", "utf8");
      fs.writeFileSync(path.join(seedDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      // Both trees present, but a POSIX seed without bin/luajit is still invalid.
      const message = await rejectionMessage(tmpRoot, seedDir, "linux");
      assertSeedHint(message);
      assert.match(message, /invalid or incomplete/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
