// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deployBundledSkills } from "../src/cli/setup.js";
import { createSkillBackupSink, formatBackupStamp } from "../src/skill/skill_backup.js";
import { writeManagedSkillManifest } from "../src/skill/skill_manifest.js";
import { syncDeployedSkills } from "../src/skill/skill_sync.js";
import { SKILL_MANAGED_MANIFEST_FILENAME } from "../src/skill/skill_sync_guards.js";

interface Sandbox {
  readonly tmp: string;
  readonly homeDir: string;
  readonly runtimeDir: string;
  readonly backupRoot: string;
  readonly claude: string;
  readonly agents: string;
  readonly dsh: string;
  writeSource(files: Readonly<Record<string, string>>): string;
}

function withSandbox(prefix: string, body: (box: Sandbox) => void): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const homeDir = path.join(tmp, "home");
  const runtimeDir = path.join(tmp, "runtime");
  let sources = 0;
  const box: Sandbox = {
    tmp,
    homeDir,
    runtimeDir,
    backupRoot: path.join(runtimeDir, "backups", "skills"),
    claude: path.join(homeDir, ".claude", "skills", "pob2"),
    agents: path.join(homeDir, ".agents", "skills", "pob2"),
    dsh: path.join(homeDir, ".dsh", "skills", "pob2"),
    writeSource(files) {
      sources += 1;
      const dir = path.join(tmp, `source-${sources}`);
      writeFiles(dir, files);
      return dir;
    },
  };
  try {
    body(box);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function writeFiles(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const dest = path.join(dir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, "utf8");
  }
}

function read(dir: string, rel: string): string {
  return fs.readFileSync(path.join(dir, ...rel.split("/")), "utf8");
}

function exists(dir: string, rel: string): boolean {
  return fs.existsSync(path.join(dir, ...rel.split("/")));
}

/** Every file under `root`, relative and sorted; symbolic links are listed, never followed. */
function listFiles(root: string): string[] {
  if (!fs.existsSync(root)) {
    return [];
  }
  const out: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relPath = rel.length > 0 ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), relPath);
      } else {
        out.push(relPath);
      }
    }
  };
  walk(root, "");
  return out.sort();
}

/** The backups of one run, relative to its stamp folder. */
function backupsOfOnlyRun(box: Sandbox): Record<string, string> {
  const runs = fs.existsSync(box.backupRoot) ? fs.readdirSync(box.backupRoot) : [];
  assert.equal(runs.length, 1, `expected one backup run, found ${JSON.stringify(runs)}`);
  const runDir = path.join(box.backupRoot, runs[0] ?? "");
  return Object.fromEntries(listFiles(runDir).map((rel) => [rel, read(runDir, rel)]));
}

function trySymlink(target: string, linkPath: string, type: "file" | "dir"): boolean {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.symlinkSync(
      target,
      linkPath,
      type === "dir" && process.platform === "win32" ? "junction" : type,
    );
    return true;
  } catch (err: unknown) {
    const code = typeof err === "object" && err !== null && "code" in err ? err.code : "";
    if (code === "EPERM" || code === "EACCES") {
      return false;
    }
    throw err;
  }
}

describe("skill backups stay out of live skill folders (#359)", () => {
  it("keeps a hand-edited home file under the runtime dir and none that pob2 wrote", () => {
    withSandbox("pob2-skill-backup-edited-", (box) => {
      const v1 = box.writeSource({ "SKILL.md": "# v1\n", "references/a.md": "# a1\n" });
      deployBundledSkills({
        globalOnly: true,
        homeDir: box.homeDir,
        runtimeDir: box.runtimeDir,
        sourceDir: v1,
      });
      assert.equal(fs.existsSync(path.join(box.runtimeDir, "backups")), false);

      fs.writeFileSync(path.join(box.claude, "SKILL.md"), "# mine\n", "utf8");
      const v2 = box.writeSource({ "SKILL.md": "# v2\n", "references/a.md": "# a2\n" });
      const payload = deployBundledSkills({
        globalOnly: true,
        homeDir: box.homeDir,
        runtimeDir: box.runtimeDir,
        sourceDir: v2,
      });

      assert.deepEqual(backupsOfOnlyRun(box), { "global-claude/SKILL.md": "# mine\n" });
      assert.equal(payload.backedUpFiles.length, 1);
      assert.ok(payload.backedUpFiles[0]?.startsWith(box.backupRoot + path.sep));
      assert.deepEqual(
        payload.targets.map((t) => t.backedUpFiles.length),
        [1, 0, 0],
      );
      for (const dir of [box.claude, box.dsh, box.agents]) {
        assert.equal(read(dir, "SKILL.md"), "# v2\n");
        assert.equal(read(dir, "references/a.md"), "# a2\n");
        assert.deepEqual(listFiles(dir), [
          SKILL_MANAGED_MANIFEST_FILENAME,
          "SKILL.md",
          "references/a.md",
        ]);
      }
      assert.equal(payload.targets[0]?.removedFiles, undefined);
    });
  });

  it("keeps a differing file it cannot vouch for: no manifest, or one without hashes", () => {
    withSandbox("pob2-skill-backup-legacy-", (box) => {
      writeFiles(box.claude, { "SKILL.md": "# old pob2\n" });
      writeFiles(box.agents, {
        "SKILL.md": "# old pob2\n",
        [SKILL_MANAGED_MANIFEST_FILENAME]: JSON.stringify({
          schemaVersion: 1,
          files: ["SKILL.md"],
        }),
      });
      const source = box.writeSource({ "SKILL.md": "# v2\n" });
      deployBundledSkills({
        globalOnly: true,
        homeDir: box.homeDir,
        runtimeDir: box.runtimeDir,
        sourceDir: source,
      });
      assert.deepEqual(backupsOfOnlyRun(box), {
        "global-agents/SKILL.md": "# old pob2\n",
        "global-claude/SKILL.md": "# old pob2\n",
      });
    });
  });

  it("keeps a copy of a workspace file by the same rule", () => {
    withSandbox("pob2-skill-backup-workspace-", (box) => {
      const workspaceDir = path.join(box.tmp, "ws");
      writeFiles(path.join(workspaceDir, ".claude", "skills", "pob2"), { "SKILL.md": "# mine\n" });
      const source = box.writeSource({ "SKILL.md": "# v2\n" });
      const payload = deployBundledSkills({
        workspaceDir,
        runtimeDir: box.runtimeDir,
        sourceDir: source,
      });
      assert.equal(payload.backedUpFiles.length, 1);
      assert.deepEqual(backupsOfOnlyRun(box), { "workspace-claude/SKILL.md": "# mine\n" });
    });
  });

  it("takes out retired files and leftover .bak copies only where pob2 wrote them", () => {
    withSandbox("pob2-skill-cleanup-", (box) => {
      writeManagedSkillManifest(box.claude, [
        { relPath: "SKILL.md", content: "# v1\n" },
        { relPath: "references/old.md", content: "# old v1\n" },
        { relPath: "references/edited.md", content: "# edited v1\n" },
        { relPath: "extras/linked.md", content: "# linked v1\n" },
      ]);
      const foreign = {
        "notes.md": "# my notes\n",
        "notes.md.bak": "# my notes backup\n",
        "custom/extra.txt": "keep me\n",
        "references/mine.md": "# my reference\n",
      };
      writeFiles(box.claude, {
        "SKILL.md": "# v1\n",
        "references/old.md": "# old v1\n",
        "references/edited.md": "# my edit\n",
        "SKILL.md.bak": "# edits an old pob2 kept\n",
        "references/old.md.bak": "# old backup\n",
        ...foreign,
      });
      // A folder without a pob2 manifest keeps its .bak.
      writeFiles(box.dsh, { "SKILL.md": "# v0\n", "SKILL.md.bak": "# not ours to judge\n" });

      // Links out of the skill folder: a .bak link, and a managed folder that is now a link.
      const outside = path.join(box.tmp, "outside");
      writeFiles(outside, {
        "secret.md": "# outside\n",
        "linked.md": "# outside linked\n",
        "linked.md.bak": "# outside bak\n",
      });
      const fileLinked = trySymlink(
        path.join(outside, "secret.md"),
        path.join(box.claude, "references", "edited.md.bak"),
        "file",
      );
      assert.ok(trySymlink(outside, path.join(box.claude, "extras"), "dir"));

      const source = box.writeSource({ "SKILL.md": "# v2\n", "references/new.md": "# new\n" });
      const payload = deployBundledSkills({
        globalOnly: true,
        homeDir: box.homeDir,
        runtimeDir: box.runtimeDir,
        sourceDir: source,
      });

      const claudeReport = payload.targets.find((t) => t.dir === box.claude);
      assert.deepEqual([...(claudeReport?.removedFiles ?? [])].sort(), [
        "SKILL.md.bak",
        "references/edited.md",
        "references/old.md",
        "references/old.md.bak",
      ]);
      // `old.md` still held what pob2 wrote, so it is gone without a copy.
      assert.deepEqual(backupsOfOnlyRun(box), {
        "global-claude/SKILL.md.bak": "# edits an old pob2 kept\n",
        "global-claude/references/edited.md": "# my edit\n",
        "global-claude/references/old.md.bak": "# old backup\n",
        "global-dsh/SKILL.md": "# v0\n",
      });
      for (const [rel, content] of Object.entries(foreign)) {
        assert.equal(read(box.claude, rel), content, rel);
      }
      assert.equal(read(box.dsh, "SKILL.md.bak"), "# not ours to judge\n");
      assert.deepEqual(listFiles(outside), ["linked.md", "linked.md.bak", "secret.md"]);
      assert.equal(read(outside, "linked.md"), "# outside linked\n");
      assert.equal(read(outside, "secret.md"), "# outside\n");
      if (fileLinked) {
        assert.ok(
          fs.lstatSync(path.join(box.claude, "references", "edited.md.bak")).isSymbolicLink(),
        );
      }
      assert.ok(fs.lstatSync(path.join(box.claude, "extras")).isSymbolicLink());
      assert.equal(exists(box.claude, "references/new.md"), true);
    });
  });

  it("cleans the same way on a refresh, and reports what it kept", () => {
    withSandbox("pob2-skill-refresh-cleanup-", (box) => {
      const files = [{ relPath: "SKILL.md", content: "# v2\n" }];
      writeManagedSkillManifest(box.agents, [
        ...files,
        { relPath: "references/gone.md", content: "# gone v1\n" },
      ]);
      writeFiles(box.agents, {
        "SKILL.md": "# v2\n",
        "SKILL.md.bak": "# leftover\n",
        "references/gone.md": "# gone v1\n",
      });

      const res = syncDeployedSkills(files, { homeDir: box.homeDir, runtimeDir: box.runtimeDir });
      assert.equal(res.ok, true);
      assert.deepEqual(res.upToDate, []);
      const entry = res.refreshed[0];
      assert.deepEqual(entry?.updatedFiles, []);
      assert.deepEqual(entry?.removedFiles, ["references/gone.md", "SKILL.md.bak"]);
      assert.equal(entry?.backedUpFiles?.length, 1);
      assert.deepEqual(backupsOfOnlyRun(box), { "global-agents/SKILL.md.bak": "# leftover\n" });
      assert.deepEqual(listFiles(box.agents), [SKILL_MANAGED_MANIFEST_FILENAME, "SKILL.md"]);

      const again = syncDeployedSkills(files, { homeDir: box.homeDir, runtimeDir: box.runtimeDir });
      assert.deepEqual(again.refreshed, []);
      assert.equal(again.upToDate.length, 1);
    });
  });

  it("never touches the file a backup could not be written for", () => {
    withSandbox("pob2-skill-backup-fails-", (box) => {
      writeFiles(box.claude, { "SKILL.md": "# mine\n" });
      // A file where the runtime dir belongs: the backup folder cannot be made.
      fs.mkdirSync(path.dirname(box.runtimeDir), { recursive: true });
      fs.writeFileSync(box.runtimeDir, "not a directory\n", "utf8");
      const source = box.writeSource({ "SKILL.md": "# v2\n" });
      assert.throws(() =>
        deployBundledSkills({
          globalOnly: true,
          homeDir: box.homeDir,
          runtimeDir: box.runtimeDir,
          sourceDir: source,
        }),
      );
      assert.equal(read(box.claude, "SKILL.md"), "# mine\n");
    });
  });

  it("names each run's folder by UTC time, and never reuses one", () => {
    withSandbox("pob2-skill-backup-stamp-", (box) => {
      const at = new Date("2026-12-19T14:05:02.123Z");
      assert.equal(formatBackupStamp(at), "20261219T140502123Z");
      const first = createSkillBackupSink(box.runtimeDir, () => at);
      const second = createSkillBackupSink(box.runtimeDir, () => at);
      const bytes = new TextEncoder().encode("x");
      assert.equal(
        first.save("global-claude", "SKILL.md", bytes),
        path.join(box.backupRoot, "20261219T140502123Z", "global-claude", "SKILL.md"),
      );
      assert.equal(
        second.save("global-claude", "SKILL.md", bytes),
        path.join(box.backupRoot, "20261219T140502123Z-2", "global-claude", "SKILL.md"),
      );
      assert.equal(
        first.save("global-dsh", "references/a.md", bytes),
        path.join(box.backupRoot, "20261219T140502123Z", "global-dsh", "references", "a.md"),
      );
    });
  });
});
