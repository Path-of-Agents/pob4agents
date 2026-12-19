// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CHANGELOG_BEGIN_MARKER } from "@pob4agents/core";
import { readSeenVersion, writeSeenVersion } from "@pob4agents/pob2-cli";
import { type CliCapture, captureCli } from "./support/cli.js";

// 0.1.2 is announced, so an upgrade from 0.1.0 to it has a notice to give.
const CHANGELOG = `# PoE2 Changelog

## poe2-v0.1.2
<!-- announce -->

### English
Major update 0.1.2.

## poe2-v0.1.0
<!-- announce -->

### English
Initial release 0.1.0.
`;

const STALE_SKILL = "# stale skill\n";
// zh-CN, the default display language.
const UPGRADE_NOTICE =
  "[pob2] 已从 0.1.0 更新到 0.1.2；运行 `pob2 changelog --since 0.1.0` 查看更新说明。";

interface Sandbox {
  readonly homeDir: string;
  readonly runtimeDir: string;
  readonly skillDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  run(argv: readonly string[], extraEnv?: Readonly<NodeJS.ProcessEnv>): Promise<CliCapture>;
  runtimeFiles(): string[];
}

function withSandbox(prefix: string, body: (box: Sandbox) => Promise<void>): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const homeDir = path.join(tmp, "home");
  const runtimeDir = path.join(tmp, "runtime");
  const assetsDir = path.join(tmp, "assets");
  const skillDir = path.join(homeDir, ".agents", "skills", "pob2");
  for (const [rel, content] of Object.entries({
    "lua/headless_runner.lua": "-- stub\n",
    "data/mechanics_facts.json": "{}\n",
    "data/modsview_weights.json.gz": "stub",
    "data/CHANGELOG.md": CHANGELOG,
  })) {
    const dest = path.join(assetsDir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, "utf8");
  }
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), STALE_SKILL, "utf8");
  writeSeenVersion(runtimeDir, "0.1.0");
  const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_ASSETS_DIR: assetsDir };
  const box: Sandbox = {
    homeDir,
    runtimeDir,
    skillDir,
    env,
    run: (argv, extraEnv = {}) =>
      captureCli(argv, {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.1.2",
        env: { ...env, ...extraEnv },
      }),
    runtimeFiles: () => fs.readdirSync(runtimeDir).sort(),
  };
  return body(box).finally(() => {
    fs.chmodSync(skillDir, 0o755);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
}

function canLockDirectories(): boolean {
  return process.platform !== "win32" && typeof process.getuid === "function"
    ? process.getuid() !== 0
    : false;
}

describe("startup notices and the startup skill scan", () => {
  it("skip both on an offline run: no notice, no skill folder read or written, no watermark", async () => {
    await withSandbox("pob2-startup-offline-", async (box) => {
      const before = box.runtimeFiles();
      for (const [argv, extraEnv] of [
        [["about", "--offline"], {}],
        [["about"], { POB2_OFFLINE: "1" }],
        [["about"], { POB2_OFFLINE: "true" }],
      ] as const) {
        const res = await box.run(argv, extraEnv);
        const label = `${argv.join(" ")} ${JSON.stringify(extraEnv)}`;
        assert.equal(res.code, 0, `${label}: ${res.stdout}${res.stderr}`);
        assert.equal(res.stderr, "", label);
        assert.equal(res.stdout.includes(CHANGELOG_BEGIN_MARKER), false, label);
        assert.equal(fs.readFileSync(path.join(box.skillDir, "SKILL.md"), "utf8"), STALE_SKILL);
        assert.deepEqual(box.runtimeFiles(), before, label);
        assert.equal(readSeenVersion(box.runtimeDir), "0.1.0", label);
      }

      // A folder the scan cannot read makes an online run warn; an offline run never looks.
      if (canLockDirectories()) {
        fs.chmodSync(box.skillDir, 0o000);
        const offline = await box.run(["about", "--offline"]);
        assert.equal(offline.stderr, "");
        const online = await box.run(["about"], { POB2_NO_CHANGELOG_NOTICE: "1" });
        assert.match(online.stderr, /pob2 setup --global/);
        fs.chmodSync(box.skillDir, 0o755);
      }

      // Online, the same command announces the upgrade and refreshes the skill.
      const online = await box.run(["about"]);
      assert.equal(online.code, 0, online.stdout + online.stderr);
      const lines = online.stderr.trimEnd().split("\n");
      assert.equal(lines[0], UPGRADE_NOTICE);
      assert.match(lines[1] ?? "", /^\[pob2\] Auto-refreshed global agent skill: /);
      assert.equal(lines.length, 2);
      assert.notEqual(fs.readFileSync(path.join(box.skillDir, "SKILL.md"), "utf8"), STALE_SKILL);
      assert.equal(readSeenVersion(box.runtimeDir), "0.1.2");
      assert.equal(online.stdout.includes(CHANGELOG_BEGIN_MARKER), false);
    });
  });

  it("says nothing about an upgrade whose watermark cannot be saved, on any run", async () => {
    await withSandbox("pob2-startup-readonly-", async (box) => {
      const watermark = path.join(box.runtimeDir, "changelog_seen.txt");
      fs.chmodSync(watermark, 0o444);
      const quietSkill = { POB2_NO_SKILL_SYNC: "1" };
      try {
        let writable = true;
        try {
          fs.writeFileSync(watermark, "0.1.0\n", "utf8");
        } catch {
          writable = false;
        }
        // Root writes through a read-only file; the case needs a runtime dir it cannot change.
        if (!writable) {
          for (let run = 0; run < 2; run += 1) {
            const res = await box.run(["about"], quietSkill);
            assert.equal(res.code, 0, res.stdout + res.stderr);
            assert.equal(res.stderr, "", `run ${run + 1}`);
            assert.equal(res.stdout.includes(CHANGELOG_BEGIN_MARKER), false);
            assert.equal(readSeenVersion(box.runtimeDir), "0.1.0");
          }
        }
      } finally {
        fs.chmodSync(watermark, 0o644);
      }

      // Once it can be saved, the notice comes once.
      const first = await box.run(["about"], quietSkill);
      assert.equal(first.stderr, `${UPGRADE_NOTICE}\n`);
      const second = await box.run(["about"], quietSkill);
      assert.equal(second.stderr, "");
    });
  });

  it("gives the line in the display language: zh-CN by default, English when chosen", async () => {
    const english =
      "[pob2] Updated from 0.1.0 to 0.1.2; run `pob2 changelog --since 0.1.0` to read the release notes.";
    for (const [chosen, line] of [
      [{}, UPGRADE_NOTICE],
      [{ POB2_LANG: "en" }, english],
    ] as const) {
      await withSandbox("pob2-startup-lang-", async (box) => {
        const res = await box.run(["about"], { POB2_NO_SKILL_SYNC: "1", ...chosen });
        assert.equal(res.code, 0, res.stdout + res.stderr);
        assert.equal(res.stderr, `${line}\n`, JSON.stringify(chosen));
      });
    }
  });
});
