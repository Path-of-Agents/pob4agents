// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { findUpDir } from "@pob4agents/lua-bridge";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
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
      const emptyRes = await captureCli(["setup", "--refresh-existing"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(emptyRes.code, 0, emptyRes.stdout + emptyRes.stderr);
      assert.match(emptyRes.stdout, /No existing pob2 skill deployments found/);
      assert.equal(fs.existsSync(path.join(homeDir, ".agents")), false);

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

      const updatedAgentsSkill = fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8");
      assert.ok(updatedAgentsSkill.includes("skills [supports]"));
      assert.equal(fs.readFileSync(path.join(piDir, "SKILL.md"), "utf8"), updatedAgentsSkill);
      assert.equal(fs.readFileSync(path.join(sourceSkillDir, "SKILL.md"), "utf8"), sourceCanary);
      assert.equal(fs.existsSync(path.join(homeDir, ".dsh")), false);
      assert.equal(fs.existsSync(path.join(homeDir, ".codex")), false);
      assert.equal(fs.existsSync(path.join(homeDir, ".gemini")), false);

      const syncTextRes = await captureCli(["setup", "--refresh-existing"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(syncTextRes.code, 0, syncTextRes.stdout + syncTextRes.stderr);
      assert.match(syncTextRes.stdout, /Up to date:.*\.agents/);
      assert.match(syncTextRes.stdout, /Up to date:.*\.pi/);
      assert.match(syncTextRes.stdout, /Skipped \(target_symlink\):.*\.claude/);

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

  it("reports ok=false on --refresh-existing internal collisions and supports --workspace <dir>", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-skill-ws-err-"));
    const homeDir = path.join(tmp, "home");
    const wsDir = path.join(tmp, "workspace");
    const runtimeDir = path.join(tmp, "runtime");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      // Seed a real workspace copy + a real global copy, leaving other workspace/global dirs absent.
      const wsAgentsDir = path.join(wsDir, ".agents", "skills", "pob2");
      const globalClaudeDir = path.join(homeDir, ".claude", "skills", "pob2");
      fs.mkdirSync(wsAgentsDir, { recursive: true });
      fs.mkdirSync(globalClaudeDir, { recursive: true });
      fs.writeFileSync(path.join(wsAgentsDir, "SKILL.md"), "# stale ws\n", "utf8");
      fs.writeFileSync(path.join(globalClaudeDir, "SKILL.md"), "# stale global\n", "utf8");

      const wsRefresh = await captureCli(
        ["setup", "--refresh-existing", "--workspace", wsDir, "--json"],
        { homeDir, runtimeDir, env },
      );
      assert.equal(wsRefresh.code, 0, wsRefresh.stdout + wsRefresh.stderr);
      const wsPayload = parseJsonRecord(wsRefresh.stdout);
      assert.equal(wsPayload.ok, true);
      assert.equal(wsPayload.workspaceDir, wsDir);
      assert.ok(Array.isArray(wsPayload.refreshed));
      assert.equal(wsPayload.refreshed.length, 2);
      assert.ok(
        fs.readFileSync(path.join(wsAgentsDir, "SKILL.md"), "utf8").includes("skills [supports]"),
      );
      assert.equal(fs.existsSync(path.join(wsDir, ".claude")), false);
      assert.equal(fs.existsSync(path.join(wsDir, ".dsh")), false);

      // Deduplicate when --workspace matches homeDir.
      const dedupRes = await captureCli(
        ["setup", "--refresh-existing", "--workspace", homeDir, "--json"],
        { homeDir, runtimeDir, env },
      );
      assert.equal(dedupRes.code, 0, dedupRes.stdout + dedupRes.stderr);
      const dedupPayload = parseJsonRecord(dedupRes.stdout);
      assert.ok(Array.isArray(dedupPayload.upToDate));
      assert.equal(dedupPayload.upToDate.length, 1);

      // Introduce an internal collision (SKILL.md as directory) -> JSON envelope reports ok: false.
      const brokenDir = path.join(homeDir, ".dsh", "skills", "pob2");
      fs.mkdirSync(path.join(brokenDir, "SKILL.md"), { recursive: true });
      const errRes = await captureCli(["setup", "--refresh-existing", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(errRes.code, 0, errRes.stdout + errRes.stderr);
      const errPayload = parseJsonRecord(errRes.stdout);
      assert.equal(errPayload.ok, false);
      assert.ok(Array.isArray(errPayload.errors));
      assert.equal(errPayload.errors.length, 1);

      // Explicit `pob2 setup --workspace` also refuses to deploy through a symlinked target dir.
      const symlinkWs = path.join(tmp, "ws-symlink");
      const outsideTarget = path.join(tmp, "outside-target");
      fs.mkdirSync(outsideTarget, { recursive: true });
      fs.writeFileSync(path.join(outsideTarget, "SKILL.md"), "# DO_NOT_CLOBBER\n", "utf8");
      createDirSymlink(outsideTarget, path.join(symlinkWs, ".agents", "skills", "pob2"));
      const deployBlocked = await captureCli(["setup", "--workspace", symlinkWs, "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(deployBlocked.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(deployBlocked.stdout)).code,
        "POE2-INVALID-ARGS",
      );
      assert.equal(
        fs.readFileSync(path.join(outsideTarget, "SKILL.md"), "utf8"),
        "# DO_NOT_CLOBBER\n",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("triggers idempotent skill sync on pob2 update, keeps update --check read-only, and stays non-fatal on sync warnings", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-update-sync-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale before update\n", "utf8");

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

      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale again\n", "utf8");
      const updTextRes = await captureCli(["update", "--offline"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(updTextRes.code, 0, updTextRes.stdout + updTextRes.stderr);
      assert.match(updTextRes.stdout, /Skill refreshed:.*\.agents/);

      // Non-fatal warning when a skill directory has a real collision or skillsSourceDir is missing.
      const brokenDir = path.join(homeDir, ".dsh", "skills", "pob2");
      fs.mkdirSync(path.join(brokenDir, "SKILL.md"), { recursive: true });
      const warnJsonRes = await captureCli(["update", "--offline", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(warnJsonRes.code, 0, warnJsonRes.stdout + warnJsonRes.stderr);
      const warnJson = parseJsonRecord(warnJsonRes.stdout);
      assert.ok(isRecord(warnJson.skillSync));
      assert.equal(warnJson.skillSync.ok, false);
      assert.ok(Array.isArray(warnJson.skillSync.errors));
      assert.equal(warnJson.skillSync.errors.length, 1);

      const missingSourceRes = await captureCli(["update", "--offline"], {
        homeDir,
        runtimeDir,
        skillsSourceDir: path.join(tmp, "missing-skills-source"),
        env,
      });
      assert.equal(missingSourceRes.code, 0, missingSourceRes.stdout + missingSourceRes.stderr);
      assert.match(missingSourceRes.stdout, /Skill sync warning/);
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
