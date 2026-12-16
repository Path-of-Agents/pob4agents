// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type BinarySkillSyncRunner,
  GLOBAL_SKILL_SYNC_REL_DIRS,
  invokeBinarySkillSync,
  SKILL_MANAGED_MANIFEST_FILENAME,
  SKILL_SYNC_SUBPROCESS_TIMEOUT_MS,
  type SkillSyncFileEntry,
  syncDeployedSkills,
  writeManagedSkillManifest,
} from "@pob4agents/updater";

const BUNDLE_V1: readonly SkillSyncFileEntry[] = [
  { relPath: "SKILL.md", content: "# PoE2 Skill v1\n" },
  { relPath: "references/keep.md", content: "# Keep v1\n" },
  { relPath: "references/obsolete.md", content: "# Obsolete v1\n" },
];

const BUNDLE_V2: readonly SkillSyncFileEntry[] = [
  { relPath: "SKILL.md", content: "# PoE2 Skill v2 (with skills supports)\n" },
  { relPath: "references/keep.md", content: "# Keep v2\n" },
  { relPath: "references/new-guide.md", content: "# New Guide v2\n" },
];

function createSymlinkDir(target: string, linkPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(target, linkPath, linkType);
}

function createSymlinkFile(target: string, linkPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(target, linkPath, "file");
}

describe("deployed skill auto-sync (@pob4agents/updater)", () => {
  it("refreshes only existing agent directories, never creates missing ones, and is idempotent", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-existing-"));
    const homeDir = path.join(tmp, "home");
    try {
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      const claudeDir = path.join(homeDir, ".claude", "skills", "pob2");
      const piDir = path.join(homeDir, ".pi", "agent", "skills", "pob2");
      for (const dir of [agentsDir, claudeDir, piDir]) {
        fs.mkdirSync(path.join(dir, "references"), { recursive: true });
        fs.writeFileSync(path.join(dir, "SKILL.md"), "# stale v0\n", "utf8");
        fs.writeFileSync(path.join(dir, "references", "keep.md"), "# stale keep\n", "utf8");
      }

      const first = syncDeployedSkills(BUNDLE_V2, { homeDir });
      assert.equal(first.ok, true);
      assert.equal(first.errors.length, 0);
      assert.equal(first.skippedSymlinks.length, 0);
      assert.equal(first.upToDate.length, 0);
      assert.deepEqual(
        first.refreshed.map((r) => r.dir).sort(),
        [agentsDir, claudeDir, piDir].sort(),
      );

      for (const dir of [agentsDir, claudeDir, piDir]) {
        assert.equal(
          fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"),
          "# PoE2 Skill v2 (with skills supports)\n",
        );
        assert.equal(
          fs.readFileSync(path.join(dir, "references", "keep.md"), "utf8"),
          "# Keep v2\n",
        );
        assert.equal(
          fs.readFileSync(path.join(dir, "references", "new-guide.md"), "utf8"),
          "# New Guide v2\n",
        );
        assert.equal(fs.existsSync(path.join(dir, SKILL_MANAGED_MANIFEST_FILENAME)), true);
      }

      // Absent agent roots must NEVER be created.
      for (const absent of [
        path.join(homeDir, ".dsh"),
        path.join(homeDir, ".codex"),
        path.join(homeDir, ".gemini"),
      ]) {
        assert.equal(fs.existsSync(absent), false, `must not create absent agent dir: ${absent}`);
      }

      // Verify SSOT covers all 6 documented global locations.
      assert.equal(GLOBAL_SKILL_SYNC_REL_DIRS.length >= 6, true);

      // Second pass is strictly idempotent with zero rewrites.
      const beforeMtime = fs.statSync(path.join(agentsDir, "SKILL.md")).mtimeMs;
      const second = syncDeployedSkills(BUNDLE_V2, { homeDir });
      assert.equal(second.ok, true);
      assert.equal(second.refreshed.length, 0);
      assert.deepEqual(
        second.upToDate.map((u) => u.dir).sort(),
        [agentsDir, claudeDir, piDir].sort(),
      );
      assert.equal(fs.statSync(path.join(agentsDir, "SKILL.md")).mtimeMs, beforeMtime);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("cleans up removed managed files while preserving custom user files", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-managed-"));
    const homeDir = path.join(tmp, "home");
    try {
      const targetDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(path.join(targetDir, "references"), { recursive: true });
      for (const file of BUNDLE_V1) {
        const dest = path.join(targetDir, ...file.relPath.split("/"));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, file.content, "utf8");
      }
      writeManagedSkillManifest(
        targetDir,
        BUNDLE_V1.map((f) => f.relPath),
      );
      // User custom files (unmanaged) must never be deleted.
      const customRef = path.join(targetDir, "references", "my-personal-notes.md");
      const customExtra = path.join(targetDir, "custom", "extra.txt");
      fs.mkdirSync(path.dirname(customExtra), { recursive: true });
      fs.writeFileSync(customRef, "# user custom note\n", "utf8");
      fs.writeFileSync(customExtra, "keep me\n", "utf8");

      const res = syncDeployedSkills(BUNDLE_V2, { homeDir });
      assert.equal(res.ok, true);
      assert.equal(res.refreshed.length, 1);
      assert.deepEqual(res.refreshed[0]?.removedFiles, ["references/obsolete.md"]);
      assert.equal(fs.existsSync(path.join(targetDir, "references", "obsolete.md")), false);
      assert.equal(fs.readFileSync(customRef, "utf8"), "# user custom note\n");
      assert.equal(fs.readFileSync(customExtra, "utf8"), "keep me\n");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strictly skips target symlinks, ancestor symlinks, and git source-repo skill trees", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-symlinks-"));
    const homeDir = path.join(tmp, "home");
    try {
      // 1. Target symlink -> simulated source repo
      const sourceRepoSkill = path.join(tmp, "repo", "poe2", "skill");
      fs.mkdirSync(path.join(tmp, "repo", ".git"), { recursive: true });
      fs.mkdirSync(sourceRepoSkill, { recursive: true });
      const sourceCanary = "# SOURCE_REPO_CANARY_DO_NOT_MODIFY\n";
      fs.writeFileSync(path.join(sourceRepoSkill, "SKILL.md"), sourceCanary, "utf8");
      const claudeLink = path.join(homeDir, ".claude", "skills", "pob2");
      createSymlinkDir(sourceRepoSkill, claudeLink);

      // 2. Ancestor symlink (.dsh/skills -> external dir)
      const externalSkillsRoot = path.join(tmp, "external-skills");
      fs.mkdirSync(path.join(externalSkillsRoot, "pob2"), { recursive: true });
      const ancestorCanary = "# ANCESTOR_SYMLINK_CANARY\n";
      fs.writeFileSync(path.join(externalSkillsRoot, "pob2", "SKILL.md"), ancestorCanary, "utf8");
      createSymlinkDir(externalSkillsRoot, path.join(homeDir, ".dsh", "skills"));

      // 3. Direct git clone inside ~/.codex/skills/pob2 (.git present)
      const codexGitDir = path.join(homeDir, ".codex", "skills", "pob2");
      fs.mkdirSync(path.join(codexGitDir, ".git"), { recursive: true });
      const gitCanary = "# GIT_CLONE_CANARY\n";
      fs.writeFileSync(path.join(codexGitDir, "SKILL.md"), gitCanary, "utf8");

      const res = syncDeployedSkills(BUNDLE_V2, { homeDir, sourceDir: sourceRepoSkill });
      assert.equal(res.ok, true);
      assert.equal(res.refreshed.length, 0);
      assert.equal(res.errors.length, 0);
      assert.equal(res.skippedSymlinks.length, 3);

      const reasonsByDir = new Map(res.skippedSymlinks.map((s) => [s.dir, s.reason]));
      assert.equal(reasonsByDir.get(claudeLink), "target_symlink");
      assert.equal(
        reasonsByDir.get(path.join(homeDir, ".dsh", "skills", "pob2")),
        "ancestor_symlink",
      );
      assert.equal(reasonsByDir.get(codexGitDir), "source_repo");

      // All canary files remain byte-for-byte untouched.
      assert.equal(fs.readFileSync(path.join(sourceRepoSkill, "SKILL.md"), "utf8"), sourceCanary);
      assert.equal(
        fs.readFileSync(path.join(externalSkillsRoot, "pob2", "SKILL.md"), "utf8"),
        ancestorCanary,
      );
      assert.equal(fs.readFileSync(path.join(codexGitDir, "SKILL.md"), "utf8"), gitCanary);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses to follow or overwrite single-file or subdirectory symlinks inside a skill directory", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-file-link-"));
    const homeDir = path.join(tmp, "home");
    try {
      const outsideSecret = path.join(tmp, "outside-secret.md");
      const outsideCanary = "# OUTSIDE_SECRET_MUST_NOT_CHANGE\n";
      fs.writeFileSync(outsideSecret, outsideCanary, "utf8");

      // Case A: single file inside real ~/.agents/skills/pob2 is a symlink
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(path.join(agentsDir, "references"), { recursive: true });
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# outdated\n", "utf8");
      const linkedFile = path.join(agentsDir, "references", "keep.md");
      createSymlinkFile(outsideSecret, linkedFile);

      // Case B: references subdir inside real ~/.gemini/antigravity/skills/pob2 is a symlink
      const outsideRefsDir = path.join(tmp, "outside-refs");
      fs.mkdirSync(outsideRefsDir, { recursive: true });
      const outsideRefCanary = "# OUTSIDE_REFS_CANARY\n";
      fs.writeFileSync(path.join(outsideRefsDir, "keep.md"), outsideRefCanary, "utf8");
      const geminiDir = path.join(homeDir, ".gemini", "antigravity", "skills", "pob2");
      fs.mkdirSync(geminiDir, { recursive: true });
      fs.writeFileSync(path.join(geminiDir, "SKILL.md"), "# outdated\n", "utf8");
      createSymlinkDir(outsideRefsDir, path.join(geminiDir, "references"));

      const res = syncDeployedSkills(BUNDLE_V2, { homeDir });
      assert.equal(res.ok, false);
      assert.equal(res.refreshed.length, 0);
      assert.equal(res.errors.length, 2);

      // Both symlink targets and the symlinks themselves stay completely intact.
      assert.equal(fs.lstatSync(linkedFile).isSymbolicLink(), true);
      assert.equal(fs.readFileSync(outsideSecret, "utf8"), outsideCanary);
      assert.equal(fs.readFileSync(path.join(outsideRefsDir, "keep.md"), "utf8"), outsideRefCanary);
      assert.equal(fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8"), "# outdated\n");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("invokes an external binary with windowsHide, scrubbed env, timeout, and non-fatal error handling", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-subproc-"));
    const homeDir = path.join(tmp, "home");
    try {
      const seenCalls: Array<{
        readonly binaryPath: string;
        readonly args: readonly string[];
        readonly env: Readonly<NodeJS.ProcessEnv>;
        readonly timeoutMs: number;
        readonly windowsHide: boolean;
      }> = [];

      const okRunner: BinarySkillSyncRunner = (binaryPath, args, options) => {
        seenCalls.push({ binaryPath, args, ...options });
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
                dir: path.join(homeDir, ".agents", "skills", "pob2"),
                updatedFiles: ["SKILL.md"],
                removedFiles: [],
              },
            ],
            upToDate: [],
            skippedSymlinks: [
              {
                scope: "global",
                dir: path.join(homeDir, ".claude", "skills", "pob2"),
                reason: "target_symlink",
              },
            ],
            errors: [],
          }),
          stderr: "",
        };
      };

      const res = invokeBinarySkillSync("/opt/new/pob2", {
        homeDir,
        env: {
          PATH: "/usr/bin",
          POB2_POESESSID: "secret-intl-cookie",
          POB2_CN_POESESSID: "secret-cn-cookie",
        },
        runner: okRunner,
      });
      assert.equal(res.ok, true);
      assert.equal(res.refreshed.length, 1);
      assert.equal(res.skippedSymlinks.length, 1);
      assert.equal(seenCalls.length, 1);
      assert.equal(seenCalls[0]?.binaryPath, "/opt/new/pob2");
      assert.deepEqual(seenCalls[0]?.args, ["setup", "--refresh-existing", "--json"]);
      assert.equal(seenCalls[0]?.windowsHide, true);
      assert.equal(seenCalls[0]?.timeoutMs, SKILL_SYNC_SUBPROCESS_TIMEOUT_MS);
      assert.equal(seenCalls[0]?.env.POB2_POESESSID, undefined);
      assert.equal(seenCalls[0]?.env.POB2_CN_POESESSID, undefined);
      assert.equal(seenCalls[0]?.env.POB2_NO_CHANGELOG_NOTICE, "1");
      assert.equal(seenCalls[0]?.env.HOME, homeDir);

      // Non-zero exit and malformed JSON degrade to non-fatal errors without throwing.
      const failRes = invokeBinarySkillSync("/opt/new/pob2", {
        homeDir,
        runner: () => ({ status: 2, stdout: "", stderr: "permission denied\nline2" }),
      });
      assert.equal(failRes.ok, false);
      assert.equal(failRes.errors.length, 1);
      assert.match(failRes.errors[0]?.reason ?? "", /status 2/);

      const badJsonRes = invokeBinarySkillSync("/opt/new/pob2", {
        homeDir,
        runner: () => ({ status: 0, stdout: "not-json", stderr: "" }),
      });
      assert.equal(badJsonRes.ok, false);
      assert.equal(badJsonRes.errors.length, 1);
      assert.match(badJsonRes.errors[0]?.reason ?? "", /non-JSON/);

      const spawnErrRes = invokeBinarySkillSync("/opt/missing/pob2", {
        homeDir,
        runner: () => ({ status: null, stdout: "", stderr: "", errorCode: "ENOENT" }),
      });
      assert.equal(spawnErrRes.ok, false);
      assert.match(spawnErrRes.errors[0]?.reason ?? "", /ENOENT/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
