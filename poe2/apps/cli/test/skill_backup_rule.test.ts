// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deployBundledSkills } from "../src/cli/setup.js";
import { consumeStartupSkillSyncNotice } from "../src/cli/skill_startup.js";
import { readSkillManifest } from "../src/skill/skill_manifest.js";
import { syncDeployedSkills } from "../src/skill/skill_sync.js";
import { SKILL_MANAGED_MANIFEST_FILENAME } from "../src/skill/skill_sync_guards.js";
import { SKILL_SYNCED_VERSION_FILENAME } from "../src/skill/skill_sync_stamp.js";
import { captureCli } from "./support/cli.js";

const V1 = { "SKILL.md": "# v1\n", "references/a.md": "# a1\n" };
const V2 = { "SKILL.md": "# v2\n", "references/a.md": "# a2\n" };

interface Sandbox {
  readonly tmp: string;
  readonly homeDir: string;
  readonly runtimeDir: string;
  readonly backupRoot: string;
  readonly claude: string;
  readonly v1: string;
  readonly v2: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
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

/** Every backup copy under `root`, keyed `<folder id>/<path>` past the run's stamp folder. */
function backups(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(root)) {
    return out;
  }
  for (const run of fs.readdirSync(root)) {
    const walk = (dir: string, rel: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const relPath = rel.length > 0 ? `${rel}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, relPath);
        } else {
          out[relPath] = fs.readFileSync(full, "utf8");
        }
      }
    };
    walk(path.join(root, run), "");
  }
  return out;
}

function canLockDirectories(): boolean {
  return process.platform !== "win32" && typeof process.getuid === "function"
    ? process.getuid() !== 0
    : false;
}

async function withSandbox(prefix: string, body: (box: Sandbox) => Promise<void>): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const runtimeDir = path.join(tmp, "runtime");
  const homeDir = path.join(tmp, "home");
  const v1 = path.join(tmp, "source-v1");
  const v2 = path.join(tmp, "source-v2");
  writeFiles(v1, V1);
  writeFiles(v2, V2);
  fs.mkdirSync(runtimeDir, { recursive: true });
  const box: Sandbox = {
    tmp,
    homeDir,
    runtimeDir,
    backupRoot: path.join(runtimeDir, "backups", "skills"),
    claude: path.join(homeDir, ".claude", "skills", "pob2"),
    v1,
    v2,
    env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
  };
  try {
    await body(box);
  } finally {
    for (const dir of [runtimeDir, box.backupRoot]) {
      if (fs.existsSync(dir)) {
        fs.chmodSync(dir, 0o755);
      }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function deployV1(box: Sandbox): void {
  deployBundledSkills({
    globalOnly: true,
    homeDir: box.homeDir,
    runtimeDir: box.runtimeDir,
    sourceDir: box.v1,
  });
}

describe("one backup rule for every skill write (#359)", () => {
  it("read-only commands never touch hand-edited skills, while explicit refresh keeps a copy before replacing it", async () => {
    await withSandbox("pob2-rule-startup-", async (box) => {
      deployV1(box);
      fs.writeFileSync(path.join(box.claude, "SKILL.md"), "# mine\n", "utf8");
      const roRes = await captureCli(["about"], {
        homeDir: box.homeDir,
        cwd: box.tmp,
        runtimeDir: box.runtimeDir,
        skillsSourceDir: box.v2,
        env: box.env,
      });
      assert.equal(roRes.code, 0, roRes.stdout + roRes.stderr);
      assert.equal(roRes.stderr, "");
      assert.equal(read(box.claude, "SKILL.md"), "# mine\n");

      const notice = consumeStartupSkillSyncNotice({
        homeDir: box.homeDir,
        cwd: box.tmp,
        runtimeDir: box.runtimeDir,
        version: "0.3.0",
        sourceDir: box.v2,
        env: box.env,
      });
      assert.equal(notice, "[pob2] Auto-refreshed 3 global agent skills.");
      assert.equal(read(box.claude, "SKILL.md"), "# v2\n");
      // Only the edit: the other two folders held what pob2 wrote.
      assert.deepEqual(backups(box.backupRoot), { "global-claude/SKILL.md": "# mine\n" });
    });
  });

  it("plain setup run from the home directory keeps a copy too", async () => {
    await withSandbox("pob2-rule-setup-home-", async (box) => {
      deployV1(box);
      fs.writeFileSync(path.join(box.claude, "SKILL.md"), "# mine\n", "utf8");
      const res = await captureCli(["setup", "--json"], {
        homeDir: box.homeDir,
        cwd: box.homeDir,
        runtimeDir: box.runtimeDir,
        skillsSourceDir: box.v2,
        env: { ...box.env, POB2_NO_SKILL_SYNC: "1" },
      });
      assert.equal(res.code, 0, res.stdout + res.stderr);
      const payload: unknown = JSON.parse(res.stdout);
      assert.ok(typeof payload === "object" && payload !== null && "backedUpFiles" in payload);
      assert.equal(Array.isArray(payload.backedUpFiles) && payload.backedUpFiles.length, 1);
      assert.deepEqual(backups(box.backupRoot), { "workspace-claude/SKILL.md": "# mine\n" });
      assert.equal(read(box.claude, "SKILL.md"), "# v2\n");
    });
  });

  it("records hashes in an up-to-date folder whose manifest has none, and changes nothing else", async () => {
    await withSandbox("pob2-rule-hashes-", async (box) => {
      writeFiles(box.claude, {
        ...V2,
        [SKILL_MANAGED_MANIFEST_FILENAME]: JSON.stringify({
          schemaVersion: 1,
          files: ["SKILL.md", "references/a.md"],
        }),
      });
      const skillPath = path.join(box.claude, "SKILL.md");
      const before = fs.statSync(skillPath).mtimeMs;
      const files = Object.entries(V2).map(([relPath, content]) => ({ relPath, content }));
      const res = syncDeployedSkills(files, { homeDir: box.homeDir, runtimeDir: box.runtimeDir });
      assert.deepEqual(res.refreshed, []);
      assert.equal(res.upToDate.length, 1);
      assert.equal(readSkillManifest(box.claude, process.platform)?.sha256.size, 2);
      assert.equal(fs.statSync(skillPath).mtimeMs, before);
      assert.equal(fs.existsSync(path.join(box.runtimeDir, "backups")), false);
    });
  });

  it("an unwritable runtime dir leaves the files a copy is needed for, refreshes the rest, and stops setup first", async (t) => {
    if (!canLockDirectories()) {
      t.skip("needs a non-root POSIX user to lock a directory");
      return;
    }
    await withSandbox("pob2-rule-locked-", async (box) => {
      deployV1(box);
      fs.writeFileSync(path.join(box.claude, "SKILL.md"), "# mine\n", "utf8");
      fs.writeFileSync(path.join(box.claude, "SKILL.md.bak"), "# leftover\n", "utf8");
      fs.chmodSync(box.runtimeDir, 0o000);

      const setup = await captureCli(["setup", "--global-only", "--json"], {
        homeDir: box.homeDir,
        cwd: box.tmp,
        runtimeDir: box.runtimeDir,
        skillsSourceDir: box.v2,
        env: { ...box.env, POB2_NO_SKILL_SYNC: "1" },
      });
      assert.notEqual(setup.code, 0);
      assert.match(setup.stdout + setup.stderr, /POE2-RUNTIME-DIR-PERMISSION/);
      assert.ok((setup.stdout + setup.stderr).includes(box.backupRoot));
      assert.doesNotMatch(setup.stdout + setup.stderr, /POE2-INTERNAL-ERROR/);
      assert.equal(read(box.claude, "references/a.md"), "# a1\n", "setup wrote nothing");

      const files = Object.entries(V2).map(([relPath, content]) => ({ relPath, content }));
      const res = syncDeployedSkills(files, { homeDir: box.homeDir, runtimeDir: box.runtimeDir });
      assert.equal(res.ok, true);
      assert.deepEqual(res.backupFailure?.dir, box.backupRoot);
      assert.match(
        res.backupFailure?.reason ?? "",
        /^Cannot create or write PoE2 runtime directory /,
      );
      const claude = res.refreshed.find((entry) => entry.dir === box.claude);
      assert.deepEqual(claude?.updatedFiles, ["references/a.md"]);
      assert.deepEqual(claude?.keptFiles, ["SKILL.md", "SKILL.md.bak"]);
      assert.equal(read(box.claude, "SKILL.md"), "# mine\n");
      assert.equal(read(box.claude, "SKILL.md.bak"), "# leftover\n");
      assert.equal(read(box.claude, "references/a.md"), "# a2\n");
      assert.equal(res.refreshed.length, 3);

      // Setup that has nothing to keep a copy of still works.
      const fresh = deployBundledSkills({
        workspaceDir: path.join(box.tmp, "fresh"),
        runtimeDir: box.runtimeDir,
        sourceDir: box.v2,
      });
      assert.deepEqual(fresh.backedUpFiles, []);
    });
  });

  it("warns once in the startup notice, naming the backups folder it could not write", async (t) => {
    if (!canLockDirectories()) {
      t.skip("needs a non-root POSIX user to lock a directory");
      return;
    }
    await withSandbox("pob2-rule-locked-startup-", async (box) => {
      deployV1(box);
      fs.writeFileSync(path.join(box.claude, "SKILL.md"), "# mine\n", "utf8");
      fs.mkdirSync(box.backupRoot, { recursive: true });
      fs.chmodSync(box.backupRoot, 0o000);
      const notice = consumeStartupSkillSyncNotice({
        homeDir: box.homeDir,
        cwd: box.tmp,
        runtimeDir: box.runtimeDir,
        version: "0.3.0",
        sourceDir: box.v2,
        env: box.env,
      });
      const lines = (notice ?? "").trimEnd().split("\n");
      assert.equal(lines[0], "[pob2] Auto-refreshed 3 global agent skills.");
      assert.equal(
        lines[1],
        `[pob2] Left 1 agent skill file(s) as they were, since they may hold your edits and no backup could be written to ${box.backupRoot}.`,
      );
      assert.equal(lines.length, 2);
      assert.equal(read(box.claude, "SKILL.md"), "# mine\n");

      // Nothing else failed, so the check is recorded and the next call says nothing.
      assert.ok(fs.existsSync(path.join(box.runtimeDir, SKILL_SYNCED_VERSION_FILENAME)));
      const next = consumeStartupSkillSyncNotice({
        homeDir: box.homeDir,
        cwd: box.tmp,
        runtimeDir: box.runtimeDir,
        version: "0.3.0",
        sourceDir: box.v2,
        env: box.env,
      });
      assert.equal(next, null);
    });
  });

  it("drops the check's record before setup's first write, so a setup that stops part way still forces a check", async (t) => {
    if (!canLockDirectories()) {
      t.skip("needs a non-root POSIX user to lock a directory");
      return;
    }
    await withSandbox("pob2-rule-partial-setup-", async (box) => {
      deployV1(box);
      const record = path.join(box.runtimeDir, SKILL_SYNCED_VERSION_FILENAME);
      fs.writeFileSync(record, "0.0.0\n", "utf8");
      // Setup writes .claude, then fails on .dsh.
      const dsh = path.join(box.homeDir, ".dsh", "skills", "pob2");
      fs.chmodSync(dsh, 0o555);
      try {
        assert.throws(() =>
          deployBundledSkills({
            globalOnly: true,
            homeDir: box.homeDir,
            runtimeDir: box.runtimeDir,
            sourceDir: box.v2,
          }),
        );
      } finally {
        fs.chmodSync(dsh, 0o755);
      }
      assert.equal(read(box.claude, "SKILL.md"), "# v2\n");
      assert.equal(read(dsh, "SKILL.md"), "# v1\n");
      assert.equal(fs.existsSync(record), false);
    });
  });

  it("says nothing of kept files when the whole runtime dir is read-only, on any run", async (t) => {
    if (!canLockDirectories()) {
      t.skip("needs a non-root POSIX user to lock a directory");
      return;
    }
    await withSandbox("pob2-rule-readonly-runtime-", async (box) => {
      deployV1(box);
      fs.writeFileSync(path.join(box.claude, "SKILL.md"), "# mine\n", "utf8");
      // Neither a backup nor the check's record can be saved: like the changelog notice, the
      // warning would otherwise come back on every run.
      fs.chmodSync(box.runtimeDir, 0o555);
      const outputs: (string | null)[] = [];
      for (let run = 0; run < 2; run += 1) {
        outputs.push(
          consumeStartupSkillSyncNotice({
            homeDir: box.homeDir,
            cwd: box.tmp,
            runtimeDir: box.runtimeDir,
            version: "0.3.0",
            sourceDir: box.v2,
            env: box.env,
          }),
        );
      }
      assert.deepEqual(outputs, ["[pob2] Auto-refreshed 3 global agent skills.", null]);
      assert.equal(read(box.claude, "SKILL.md"), "# mine\n");
      assert.equal(read(box.claude, "references/a.md"), "# a2\n");
      assert.equal(fs.existsSync(path.join(box.runtimeDir, SKILL_SYNCED_VERSION_FILENAME)), false);
    });
  });
});
