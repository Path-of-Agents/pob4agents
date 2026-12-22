// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AGENT_SKILL_DIRS } from "../src/skill/skill_dirs.js";
import { writeManagedSkillManifest } from "../src/skill/skill_manifest.js";
import { hasGlobalSkillSyncCandidate, syncDeployedSkills } from "../src/skill/skill_sync.js";
import {
  assertSafeSkillDeployTarget,
  findUnparseableSkillFrontmatter,
  formatSkillSyncError,
  SKILL_MANAGED_MANIFEST_FILENAME,
  type SkillSyncFileEntry,
} from "../src/skill/skill_sync_guards.js";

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

function tryCreateSymlinkFile(target: string, linkPath: string): boolean {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.symlinkSync(target, linkPath, "file");
    return true;
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
        ? err.code
        : "";
    if (code === "EPERM" || code === "EACCES") {
      return false;
    }
    throw err;
  }
}

describe("deployed skill auto-sync", () => {
  it("refreshes only existing agent directories, never creates missing ones, and is idempotent", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-existing-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    try {
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      const claudeDir = path.join(homeDir, ".claude", "skills", "pob2");
      const piDir = path.join(homeDir, ".pi", "agent", "skills", "pob2");
      for (const dir of [agentsDir, claudeDir, piDir]) {
        fs.mkdirSync(path.join(dir, "references"), { recursive: true });
        fs.writeFileSync(path.join(dir, "SKILL.md"), "# stale v0\n", "utf8");
        fs.writeFileSync(path.join(dir, "references", "keep.md"), "# stale keep\n", "utf8");
      }

      const first = syncDeployedSkills(BUNDLE_V2, { homeDir, runtimeDir });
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

      for (const absent of [
        path.join(homeDir, ".dsh"),
        path.join(homeDir, ".codex"),
        path.join(homeDir, ".gemini"),
      ]) {
        assert.equal(fs.existsSync(absent), false, `must not create absent agent dir: ${absent}`);
      }

      assert.equal(AGENT_SKILL_DIRS.length >= 6, true);

      const beforeMtime = fs.statSync(path.join(agentsDir, "SKILL.md")).mtimeMs;
      const second = syncDeployedSkills(BUNDLE_V2, { homeDir, runtimeDir });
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

  it("cleans up removed managed files while preserving custom user files and case-variant matches on win32/darwin", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-managed-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    try {
      const targetDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(path.join(targetDir, "references"), { recursive: true });
      for (const file of BUNDLE_V1) {
        const dest = path.join(targetDir, ...file.relPath.split("/"));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, file.content, "utf8");
      }
      writeManagedSkillManifest(targetDir, BUNDLE_V1);
      const customRef = path.join(targetDir, "references", "my-personal-notes.md");
      const customExtra = path.join(targetDir, "custom", "extra.txt");
      fs.mkdirSync(path.dirname(customExtra), { recursive: true });
      fs.writeFileSync(customRef, "# user custom note\n", "utf8");
      fs.writeFileSync(customExtra, "keep me\n", "utf8");

      const res = syncDeployedSkills(BUNDLE_V2, { homeDir, runtimeDir });
      assert.equal(res.ok, true);
      assert.equal(res.refreshed.length, 1);
      assert.deepEqual(res.refreshed[0]?.removedFiles, ["references/obsolete.md"]);
      // Unchanged since pob2 wrote it (the manifest's hash says so): deleted, not kept.
      assert.equal(res.refreshed[0]?.backedUpFiles, undefined);
      assert.equal(fs.existsSync(path.join(runtimeDir, "backups")), false);
      assert.equal(fs.existsSync(path.join(targetDir, "references", "obsolete.md")), false);
      assert.equal(fs.readFileSync(customRef, "utf8"), "# user custom note\n");
      assert.equal(fs.readFileSync(customExtra, "utf8"), "keep me\n");

      // Case-insensitive FS (win32/darwin): case-variant legacy manifest entries must NOT unlink fresh files.
      for (const plat of ["win32", "darwin"] as const) {
        const ciHome = path.join(tmp, `home-${plat}`);
        const ciDir = path.join(ciHome, ".agents", "skills", "pob2");
        fs.mkdirSync(path.join(ciDir, "references"), { recursive: true });
        fs.writeFileSync(path.join(ciDir, "SKILL.md"), "# stale\n", "utf8");
        fs.writeFileSync(path.join(ciDir, "references", "keep.md"), "# stale\n", "utf8");
        fs.writeFileSync(path.join(ciDir, "references", "obsolete.md"), "# old\n", "utf8");
        fs.writeFileSync(
          path.join(ciDir, SKILL_MANAGED_MANIFEST_FILENAME),
          JSON.stringify({
            schemaVersion: 1,
            files: ["skill.md", "references/KEEP.md", "references/obsolete.md"],
          }),
          "utf8",
        );
        const ciRes = syncDeployedSkills(BUNDLE_V2, {
          homeDir: ciHome,
          runtimeDir,
          platform: plat,
        });
        assert.equal(ciRes.ok, true);
        assert.deepEqual(ciRes.refreshed[0]?.removedFiles, ["references/obsolete.md"]);
        // A manifest without hashes cannot vouch for any file: the two it replaces and the one
        // it removes are copied first.
        const copies = ciRes.refreshed[0]?.backedUpFiles ?? [];
        assert.deepEqual(copies.map((copy) => fs.readFileSync(copy, "utf8")).sort(), [
          "# old\n",
          "# stale\n",
          "# stale\n",
        ]);
        assert.equal(fs.existsSync(path.join(ciDir, "SKILL.md")), true);
        assert.equal(fs.existsSync(path.join(ciDir, "references", "keep.md")), true);
        assert.equal(fs.existsSync(path.join(ciDir, "references", "obsolete.md")), false);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strictly skips target symlinks, ancestor symlinks, and git source-repo skill trees", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-symlinks-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    try {
      const sourceRepoSkill = path.join(tmp, "repo", "poe2", "skill");
      fs.mkdirSync(path.join(tmp, "repo", ".git"), { recursive: true });
      fs.mkdirSync(sourceRepoSkill, { recursive: true });
      const sourceCanary = "# SOURCE_REPO_CANARY_DO_NOT_MODIFY\n";
      fs.writeFileSync(path.join(sourceRepoSkill, "SKILL.md"), sourceCanary, "utf8");
      const claudeLink = path.join(homeDir, ".claude", "skills", "pob2");
      createSymlinkDir(sourceRepoSkill, claudeLink);

      const externalSkillsRoot = path.join(tmp, "external-skills");
      fs.mkdirSync(path.join(externalSkillsRoot, "pob2"), { recursive: true });
      const ancestorCanary = "# ANCESTOR_SYMLINK_CANARY\n";
      fs.writeFileSync(path.join(externalSkillsRoot, "pob2", "SKILL.md"), ancestorCanary, "utf8");
      createSymlinkDir(externalSkillsRoot, path.join(homeDir, ".dsh", "skills"));

      const codexGitDir = path.join(homeDir, ".codex", "skills", "pob2");
      fs.mkdirSync(path.join(codexGitDir, ".git"), { recursive: true });
      const gitCanary = "# GIT_CLONE_CANARY\n";
      fs.writeFileSync(path.join(codexGitDir, "SKILL.md"), gitCanary, "utf8");

      const res = syncDeployedSkills(BUNDLE_V2, {
        homeDir,
        runtimeDir,
        sourceDir: sourceRepoSkill,
      });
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

  it("refuses internal subdir symlinks, non-regular file collisions, and (when OS permits) single-file symlinks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-collisions-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    try {
      // Case 1 (always runs on Win32/POSIX): references/ subdir is a directory symlink/Junction.
      const outsideRefsDir = path.join(tmp, "outside-refs");
      fs.mkdirSync(outsideRefsDir, { recursive: true });
      const outsideRefCanary = "# OUTSIDE_REFS_CANARY\n";
      fs.writeFileSync(path.join(outsideRefsDir, "keep.md"), outsideRefCanary, "utf8");
      const geminiDir = path.join(homeDir, ".gemini", "antigravity", "skills", "pob2");
      fs.mkdirSync(geminiDir, { recursive: true });
      fs.writeFileSync(path.join(geminiDir, "SKILL.md"), "# outdated\n", "utf8");
      createSymlinkDir(outsideRefsDir, path.join(geminiDir, "references"));

      // Case 2 (always runs on Win32/POSIX): SKILL.md replaced by a directory.
      const piDir = path.join(homeDir, ".pi", "agent", "skills", "pob2");
      fs.mkdirSync(path.join(piDir, "SKILL.md"), { recursive: true });

      // Case 3 (always runs on Win32/POSIX): manifest path replaced by a directory.
      const dshDir = path.join(homeDir, ".dsh", "skills", "pob2");
      fs.mkdirSync(path.join(dshDir, SKILL_MANAGED_MANIFEST_FILENAME), { recursive: true });

      // Case 4 (runs on POSIX and Windows Developer Mode; tolerates Win32 non-admin EPERM/EACCES):
      // single file symlink inside a real skill directory + symlinked manifest.
      const outsideSecret = path.join(tmp, "outside-secret.md");
      const outsideCanary = "# OUTSIDE_SECRET_MUST_NOT_CHANGE\n";
      fs.writeFileSync(outsideSecret, outsideCanary, "utf8");
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(path.join(agentsDir, "references"), { recursive: true });
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# outdated\n", "utf8");
      const linkedFile = path.join(agentsDir, "references", "keep.md");
      const fileSymlinkCreated = tryCreateSymlinkFile(outsideSecret, linkedFile);

      let manifestSymlinkCreated = false;
      const codexDir = path.join(homeDir, ".codex", "skills", "pob2");
      if (fileSymlinkCreated) {
        fs.mkdirSync(codexDir, { recursive: true });
        manifestSymlinkCreated = tryCreateSymlinkFile(
          outsideSecret,
          path.join(codexDir, SKILL_MANAGED_MANIFEST_FILENAME),
        );
      } else {
        // Without file symlink capability, remove empty agentsDir so expectations stay deterministic.
        fs.rmSync(agentsDir, { recursive: true, force: true });
      }

      const expectedErrorCount =
        3 + (fileSymlinkCreated ? 1 : 0) + (manifestSymlinkCreated ? 1 : 0);
      const res = syncDeployedSkills(BUNDLE_V2, { homeDir, runtimeDir });
      assert.equal(res.ok, false);
      assert.equal(res.refreshed.length, 0);
      assert.equal(res.errors.length, expectedErrorCount);

      assert.equal(fs.readFileSync(path.join(outsideRefsDir, "keep.md"), "utf8"), outsideRefCanary);
      assert.equal(fs.readFileSync(path.join(geminiDir, "SKILL.md"), "utf8"), "# outdated\n");
      assert.equal(fs.lstatSync(path.join(piDir, "SKILL.md")).isDirectory(), true);
      assert.equal(
        fs.lstatSync(path.join(dshDir, SKILL_MANAGED_MANIFEST_FILENAME)).isDirectory(),
        true,
      );
      if (fileSymlinkCreated) {
        assert.equal(fs.lstatSync(linkedFile).isSymbolicLink(), true);
        assert.equal(fs.readFileSync(outsideSecret, "utf8"), outsideCanary);
        assert.equal(fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8"), "# outdated\n");
      }

      // assertSafeSkillDeployTarget also rejects symlinked target dirs and internal subdir symlinks.
      assert.throws(
        () =>
          assertSafeSkillDeployTarget(
            homeDir,
            [".gemini", "antigravity", "skills", "pob2"],
            BUNDLE_V2,
          ),
        /symbolic link/i,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("formats long >120-char multiline errors cleanly without collapsing them to a placeholder", () => {
    const longNormalErr = new Error(
      "EACCES: permission denied while renaming temporary skill file into /var/data/example-workspace/path-of-exile-2/custom-agent-directory/.agents/skills/pob2/SKILL.md\nsecond line detail",
    );
    const formatted = formatSkillSyncError(longNormalErr);
    assert.equal(formatted.includes("<"), false, `should not collapse normal error: ${formatted}`);
    assert.equal(formatted.includes("\n"), false, "must fold newlines to spaces");
    assert.ok(formatted.includes("EACCES: permission denied"));
    assert.ok(formatted.includes("second line detail"));

    const hugeErr = new Error(`Prefix error: ${"word ".repeat(80)}`);
    const truncated = formatSkillSyncError(hugeErr);
    assert.ok(truncated.endsWith("..."));
    assert.ok(truncated.length <= 260);
  });

  it("probes whether any global skill candidate exists without scanning workspace directories", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-probe-"));
    const homeDir = path.join(tmp, "home");
    try {
      assert.equal(hasGlobalSkillSyncCandidate({ homeDir }), false);

      // Unrelated workspace directory under homeDir does not trigger the global candidate probe.
      fs.mkdirSync(path.join(homeDir, "project", ".agents", "skills", "pob2"), { recursive: true });
      assert.equal(hasGlobalSkillSyncCandidate({ homeDir }), false);

      fs.mkdirSync(path.join(homeDir, ".codex", "skills", "pob2"), { recursive: true });
      assert.equal(hasGlobalSkillSyncCandidate({ homeDir }), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects unparseable SKILL.md YAML frontmatter scalars and leaves target directories untouched during sync", () => {
    const withFm = (fm: string): readonly SkillSyncFileEntry[] => [
      { relPath: "SKILL.md", content: `---\r\n${fm}\r\n---\r\n# PoE2 Skill\r\n` },
      { relPath: "references/guide.md", content: "# Guide\n" },
    ];

    // Unquoted plain scalars with ': ' or trailing ':', and unbalanced quotes are rejected.
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm("name: pob-poe2\r\ndescription: PoE2 (pob2): diagnose, what-if."),
      ) ?? "",
      /unquoted scalar/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(withFm("name: pob-poe2\r\ndescription: trailing:")) ?? "",
      /unquoted scalar/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm("name: pob-poe2\r\ndescription: before comment:   # note"),
      ) ?? "",
      /unquoted scalar/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm('name: pob-poe2\r\ndescription: "unclosed double quote'),
      ) ?? "",
      /unbalanced " quote/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm('name: pob-poe2\r\ndescription: "escaped trailing \\"'),
      ) ?? "",
      /unbalanced " quote/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm("name: pob-poe2\r\ndescription: 'unclosed single quote"),
      ) ?? "",
      /unbalanced ' quote/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm("name: pob-poe2\r\ndescription: 'escaped trailing ''"),
      ) ?? "",
      /unbalanced ' quote/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(withFm('name: pob-poe2\r\ndescription: "ok" extra')) ?? "",
      /unbalanced " quote/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm('name: pob-poe2\r\ndescription: "multiline unclosed:\r\n  still open \\"'),
      ) ?? "",
      /unbalanced " quote/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter(
        withFm("name: pob-poe2\r\ndescription: 'multiline unclosed:\r\n  still open ''"),
      ) ?? "",
      /unbalanced ' quote/i,
    );
    assert.match(
      findUnparseableSkillFrontmatter([
        {
          relPath: "SKILL.md",
          content: "\uFEFF---\r\nname: pob-poe2\r\ndescription: missing closing delimiter\r\n",
        },
      ]) ?? "",
      /missing a closing '---' delimiter/i,
    );

    // Valid single- and multi-line quoted scalars (including escapes & trailing comments),
    // block scalars, flow collections, anchors/aliases/tags, empty values, comments, and
    // non-frontmatter files pass.
    assert.equal(
      findUnparseableSkillFrontmatter(
        withFm('name: pob-poe2\r\ndescription: "PoE2 (\\"pob2\\"): diagnose" # comment'),
      ),
      null,
    );
    assert.equal(
      findUnparseableSkillFrontmatter(
        withFm("name: pob-poe2\r\ndescription: 'PoE2 ''pob2'': diagnose' # comment"),
      ),
      null,
    );
    assert.equal(
      findUnparseableSkillFrontmatter(
        withFm(
          'name: pob-poe2\r\ndescription: "PoE2 1.0 (\\"pob2\\"):\r\n  diagnose and audit" # comment',
        ),
      ),
      null,
    );
    assert.equal(
      findUnparseableSkillFrontmatter(
        withFm("name: pob-poe2\r\ndescription: 'PoE2 ''1.0'':\r\n  diagnose and audit' # comment"),
      ),
      null,
    );
    assert.equal(
      findUnparseableSkillFrontmatter(
        withFm(
          [
            "# header comment",
            "name: pob-poe2 # inline: ok",
            "description: |",
            "  PoE2 1.0: indented block line",
            "folded: >",
            "  another: line",
            "tags: [a, b]",
            "meta: {k: v}",
            "anchor: &ref val",
            "alias: *ref",
            "typed: !str val",
            "empty:",
          ].join("\r\n"),
        ),
      ),
      null,
    );
    assert.equal(findUnparseableSkillFrontmatter(BUNDLE_V2), null);

    // syncDeployedSkills refuses to write to target directories when SKILL.md frontmatter is unparseable.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skill-sync-frontmatter-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    try {
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(agentsDir, { recursive: true });
      const originalSkill = '---\nname: pob-poe2\ndescription: "existing"\n---\n# Existing\n';
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), originalSkill, "utf8");

      let mutated = false;
      const badBundle = withFm("name: pob-poe2\ndescription: PoE2 (pob2): diagnose.");
      const res = syncDeployedSkills(badBundle, {
        homeDir,
        runtimeDir,
        onBeforeMutate: () => {
          mutated = true;
        },
      });

      assert.equal(res.ok, false);
      assert.equal(res.refreshed.length, 0);
      assert.equal(res.upToDate.length, 0);
      assert.equal(res.errors.length, 1);
      assert.match(res.errors[0]?.reason ?? "", /unquoted scalar/i);
      assert.equal(mutated, false, "must not fire onBeforeMutate when frontmatter is unparseable");
      assert.equal(fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8"), originalSkill);
      assert.equal(fs.existsSync(path.join(agentsDir, "references", "guide.md")), false);
      assert.equal(fs.existsSync(path.join(agentsDir, SKILL_MANAGED_MANIFEST_FILENAME)), false);

      // Missing closing '---' delimiter is also refused before touching the target directory.
      const unclosedRes = syncDeployedSkills(
        [{ relPath: "SKILL.md", content: "---\nname: pob-poe2\ndescription: unclosed\n" }],
        {
          homeDir,
          runtimeDir,
          onBeforeMutate: () => {
            mutated = true;
          },
        },
      );
      assert.equal(unclosedRes.ok, false);
      assert.equal(unclosedRes.refreshed.length, 0);
      assert.equal(unclosedRes.errors.length, 1);
      assert.match(unclosedRes.errors[0]?.reason ?? "", /missing a closing '---' delimiter/i);
      assert.equal(mutated, false);
      assert.equal(fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8"), originalSkill);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
