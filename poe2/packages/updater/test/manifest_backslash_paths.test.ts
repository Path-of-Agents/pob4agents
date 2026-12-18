// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  diffPobManifest,
  hasIncompleteLocalSlimFiles,
  parsePobManifest,
} from "../src/engine/manifest.js";

describe("@pob4agents/updater manifest path normalization", () => {
  it("normalizes backslash manifest paths for diffPobManifest and hasIncompleteLocalSlimFiles", () => {
    const sha1 = (s: string) => crypto.createHash("sha1").update(s, "utf8").digest("hex");
    const buildXml = (entries: ReadonlyArray<readonly [string, string, string]>) =>
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<PoBVersion>",
        '  <Version number="0.23.1" branch="master" platform="win32" />',
        '  <Source part="program" url="https://example.invalid/{branch}/src/" />',
        '  <Source part="tree" url="https://example.invalid/{branch}/src/" />',
        ...entries.map(
          ([name, part, body]) => `  <File name="${name}" part="${part}" sha1="${sha1(body)}" />`,
        ),
        "</PoBVersion>",
      ].join("\n");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-backslash-manifest-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_1"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "Modules"), { recursive: true });
      const treeBody = "return { v = '0_1' }\n";
      const modBody = "-- mod\n";
      const oldBody = "-- removed\n";
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), treeBody, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "Modules", "Active.lua"), modBody, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "Modules", "Old.lua"), oldBody, "utf8");

      const localXml = buildXml([
        ["TreeData\\0_1\\tree.lua", "tree", treeBody],
        ["Modules\\Active.lua", "program", modBody],
        ["Modules\\Old.lua", "program", oldBody],
      ]);
      const remoteXml = buildXml([
        ["TreeData\\0_1\\tree.lua", "tree", treeBody],
        ["Modules\\Active.lua", "program", modBody],
      ]);
      fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), localXml, "utf8");

      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: false }), false);
      const remoteManifest = parsePobManifest(remoteXml, {
        includeWin32Runtime: false,
        slim: true,
      });
      const diff = diffPobManifest(poe2Dir, remoteManifest, {
        verifyLocalSha1: true,
        slim: true,
        includeWin32Runtime: false,
      });
      assert.deepEqual(diff.toDownload, []);
      assert.deepEqual(diff.toDelete, ["PoE2/Modules/Old.lua"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
