// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { findUpDir } from "@pob4agents/lua-bridge";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import type { BinarySkillSyncRunner } from "@pob4agents/updater";
import { captureCli } from "./support/cli.js";

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function createDirSymlink(target: string, linkPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(target, linkPath, linkType);
}

describe("pob2 setup --refresh-existing and post-update skill sync CLI", () => {
  it("refreshes only existing agent skill copies in JSON and text modes, skips symlinks, and rejects conflicting flags", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-skill-sync-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      // 1. Empty home reports cleanly without creating any directory.
      const emptyRes = await captureCli(["setup", "--refresh-existing"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(emptyRes.code, 0, emptyRes.stdout + emptyRes.stderr);
      assert.match(emptyRes.stdout, /No existing pob2 skill deployments found/);
      assert.equal(fs.existsSync(path.join(homeDir, ".agents")), false);

      // 2. Seed two real agent skill dirs + one symlink to a simulated source repo.
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      const piDir = path.join(homeDir, ".pi", "agent", "skills", "pob2");
      const sourceSkillDir = path.join(tmp, "repo", "poe2", "skill");
      fs.mkdirSync(path.join(tmp, "repo", ".git"), { recursive: true });
      fs.mkdirSync(sourceSkillDir, { recursive: true });
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.mkdirSync(piDir, { recursive: true });

      const sourceCanary = "# SOURCE_CANARY_CLI\n";
      fs.writeFileSync(path.join(sourceSkillDir, "SKILL.md"), sourceCanary, "utf8");
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale v0.2.14\n", "utf8");
      fs.writeFileSync(path.join(piDir, "SKILL.md"), "# stale pi v0.2.14\n", "utf8");
      const claudeLink = path.join(homeDir, ".claude", "skills", "pob2");
      createDirSymlink(sourceSkillDir, claudeLink);

      const syncJsonRes = await captureCli(["setup", "--refresh-existing", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(syncJsonRes.code, 0, syncJsonRes.stdout + syncJsonRes.stderr);
      const payload = parseJsonRecord(syncJsonRes.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.mode, "refresh-existing");
      assert.ok(Array.isArray(payload.refreshed));
      assert.equal(payload.refreshed.length, 2);
      assert.ok(Array.isArray(payload.skippedSymlinks));
      assert.equal(payload.skippedSymlinks.length, 1);

      // Bundled skills were written and include current 1.0 commands (`skills [supports]`).
      const updatedAgentsSkill = fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8");
      assert.ok(updatedAgentsSkill.includes("skills [supports]"));
      assert.equal(fs.readFileSync(path.join(piDir, "SKILL.md"), "utf8"), updatedAgentsSkill);
      assert.equal(fs.readFileSync(path.join(sourceSkillDir, "SKILL.md"), "utf8"), sourceCanary);
      assert.equal(fs.existsSync(path.join(homeDir, ".dsh")), false);
      assert.equal(fs.existsSync(path.join(homeDir, ".codex")), false);
      assert.equal(fs.existsSync(path.join(homeDir, ".gemini")), false);

      // 3. Re-running in text mode reports Up to date and Skipped symlink.
      const syncTextRes = await captureCli(["setup", "--refresh-existing"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(syncTextRes.code, 0, syncTextRes.stdout + syncTextRes.stderr);
      assert.match(syncTextRes.stdout, /Up to date:.*\.agents/);
      assert.match(syncTextRes.stdout, /Up to date:.*\.pi/);
      assert.match(syncTextRes.stdout, /Skipped \(target_symlink\):.*\.claude/);

      // 4. Conflicting flags fail fast with POE2-INVALID-ARGS.
      const conflictRes = await captureCli(["setup", "--refresh-existing", "--global", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(conflictRes.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(conflictRes.stdout)).code,
        "POE2-INVALID-ARGS",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("triggers idempotent skill sync on pob2 update while keeping update --check read-only", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-update-sync-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale before update\n", "utf8");

      // `--check` is read-only and must not modify deployed skills.
      const checkRes = await captureCli(["update", "--check", "--offline", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(checkRes.code, 0, checkRes.stdout + checkRes.stderr);
      const checkJson = parseJsonRecord(checkRes.stdout);
      assert.equal(checkJson.skillSync, undefined);
      assert.equal(
        fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8"),
        "# stale before update\n",
      );

      // Non-check `pob2 update` refreshes stale deployed skills automatically.
      const updRes = await captureCli(["update", "--offline", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(updRes.code, 0, updRes.stdout + updRes.stderr);
      const updJson = parseJsonRecord(updRes.stdout);
      assert.ok(isRecord(updJson.skillSync));
      assert.equal(updJson.skillSync.ok, true);
      assert.ok(Array.isArray(updJson.skillSync.refreshed));
      assert.equal(updJson.skillSync.refreshed.length, 1);
      assert.ok(
        fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8").includes("skills [supports]"),
      );

      // Text output prints refreshed skill paths when stale files were updated.
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale again\n", "utf8");
      const updTextRes = await captureCli(["update", "--offline"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(updTextRes.code, 0, updTextRes.stdout + updTextRes.stderr);
      assert.match(updTextRes.stdout, /Skill refreshed:.*\.agents/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("invokes the newly replaced binary path instead of writing old-process skills and stays non-fatal on sync failure", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-newbin-sync-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    const oldSkillsDir = path.join(tmp, "old-process-skills");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      fs.mkdirSync(oldSkillsDir, { recursive: true });
      fs.writeFileSync(
        path.join(oldSkillsDir, "SKILL.md"),
        "# OLD_PROCESS_SKILL_MUST_NOT_BE_WRITTEN\n",
        "utf8",
      );
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale v0.2.14\n", "utf8");

      const newBinaryPath = path.join(tmp, "bin", "pob2-new.exe");
      const invokedBinaries: string[] = [];
      const newBinaryRunner: BinarySkillSyncRunner = (binaryPath, args, options) => {
        invokedBinaries.push(binaryPath);
        assert.deepEqual(args, ["setup", "--refresh-existing", "--json"]);
        assert.equal(options.windowsHide, true);
        fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# NEW_BINARY_SKILL_v0.2.16\n", "utf8");
        return {
          status: 0,
          stdout: JSON.stringify({
            ok: true,
            game: "poe2",
            mode: "refresh-existing",
            homeDir,
            workspaceDir: null,
            refreshed: [
              {
                scope: "global",
                dir: agentsDir,
                updatedFiles: ["SKILL.md"],
                removedFiles: [],
              },
            ],
            upToDate: [],
            skippedSymlinks: [],
            errors: [],
          }),
          stderr: "",
        };
      };

      const updRes = await captureCli(["update", "--offline", "--json"], {
        homeDir,
        runtimeDir,
        skillsSourceDir: oldSkillsDir,
        postUpdateSkillSyncBinary: newBinaryPath,
        skillSyncRunner: newBinaryRunner,
        env,
      });
      assert.equal(updRes.code, 0, updRes.stdout + updRes.stderr);
      assert.deepEqual(invokedBinaries, [newBinaryPath]);
      assert.equal(
        fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8"),
        "# NEW_BINARY_SKILL_v0.2.16\n",
      );

      // When external binary sync fails, pob2 update still succeeds and emits a warning.
      const failingRunner: BinarySkillSyncRunner = () => ({
        status: 1,
        stdout: "",
        stderr: "simulated refresh failure",
      });
      const warnRes = await captureCli(["update", "--offline"], {
        homeDir,
        runtimeDir,
        skillsSourceDir: oldSkillsDir,
        postUpdateSkillSyncBinary: newBinaryPath,
        skillSyncRunner: failingRunner,
        env,
      });
      assert.equal(warnRes.code, 0, warnRes.stdout + warnRes.stderr);
      assert.match(warnRes.stdout, /Skill sync warning/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("wires install-poe2.ps1 and install-poe2.sh to invoke setup --refresh-existing on the newly installed binary", () => {
    const baseRoot = findUpDir("install-poe2.ps1");
    assert.ok(baseRoot !== undefined, "expected repo root containing install-poe2.ps1");
    const ps1Text = fs.readFileSync(path.join(baseRoot, "install-poe2.ps1"), "utf8");
    const shText = fs.readFileSync(path.join(baseRoot, "install-poe2.sh"), "utf8");
    assert.match(ps1Text, /Sync-PostInstallSkills -ExePath \$InstalledExe/);
    assert.match(ps1Text, /@\(\s*"setup",\s*"--refresh-existing"\s*\)/);
    assert.match(shText, /sync_post_install_skills "\$installed_bin"/);
    assert.match(shText, /setup --refresh-existing/);
  });
});
