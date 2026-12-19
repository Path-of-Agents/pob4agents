// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deployBundledSkills } from "../src/cli/setup.js";
import { AGENT_SKILL_DIRS, SETUP_SKILL_DIRS } from "../src/skill/skill_dirs.js";
import { syncDeployedSkills } from "../src/skill/skill_sync.js";

// Spelled out, not derived: these are the folders and orders `pob2` has always used.
const SETUP_ORDER = [
  [".claude", "skills", "pob2"],
  [".dsh", "skills", "pob2"],
  [".agents", "skills", "pob2"],
];
const REFRESH_ORDER = [
  [".agents", "skills", "pob2"],
  [".claude", "skills", "pob2"],
  [".dsh", "skills", "pob2"],
  [".pi", "agent", "skills", "pob2"],
  [".codex", "skills", "pob2"],
  [".gemini", "antigravity", "skills", "pob2"],
];

function withTmp(prefix: string, body: (tmp: string) => void): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    body(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

describe("agent skill folders", () => {
  it("keeps one list that yields the setup folders and the refresh folders in their order", () => {
    assert.deepEqual(
      SETUP_SKILL_DIRS.map((dir) => dir.relSegments),
      SETUP_ORDER,
    );
    assert.deepEqual(
      AGENT_SKILL_DIRS.map((dir) => dir.relSegments),
      REFRESH_ORDER,
    );
    for (const dir of SETUP_SKILL_DIRS) {
      assert.ok(AGENT_SKILL_DIRS.includes(dir), "a setup folder is one of the agent folders");
    }
  });

  it("deploys with setup --all to the workspace folders, then the home ones, each in setup order", () => {
    withTmp("pob2-skill-dirs-setup-", (tmp) => {
      const sourceDir = path.join(tmp, "source");
      fs.mkdirSync(sourceDir, { recursive: true });
      fs.writeFileSync(path.join(sourceDir, "SKILL.md"), "# skill\n", "utf8");
      const workspaceDir = path.join(tmp, "ws");
      const homeDir = path.join(tmp, "home");

      const payload = deployBundledSkills({
        all: true,
        workspaceDir,
        homeDir,
        sourceDir,
        runtimeDir: path.join(tmp, "runtime"),
      });
      assert.deepEqual(
        payload.targets.map((target) => [target.scope, target.dir]),
        [
          ...SETUP_ORDER.map((rel) => ["workspace", path.join(workspaceDir, ...rel)]),
          ...SETUP_ORDER.map((rel) => ["global", path.join(homeDir, ...rel)]),
        ],
      );
      for (const rel of REFRESH_ORDER.slice(SETUP_ORDER.length)) {
        assert.equal(fs.existsSync(path.join(homeDir, rel[0] ?? "")), false, rel.join("/"));
      }
    });
  });

  it("refreshes every home folder in refresh order, then the workspace folders in setup order", () => {
    withTmp("pob2-skill-dirs-refresh-", (tmp) => {
      const workspaceDir = path.join(tmp, "ws");
      const homeDir = path.join(tmp, "home");
      const expected = [
        ...REFRESH_ORDER.map((rel) => path.join(homeDir, ...rel)),
        ...SETUP_ORDER.map((rel) => path.join(workspaceDir, ...rel)),
      ];
      for (const dir of expected) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const res = syncDeployedSkills([{ relPath: "SKILL.md", content: "# skill\n" }], {
        homeDir,
        workspaceDir,
        runtimeDir: path.join(tmp, "runtime"),
      });
      assert.equal(res.ok, true);
      assert.deepEqual(
        res.refreshed.map((entry) => entry.dir),
        expected,
      );
      assert.deepEqual(
        res.refreshed.map((entry) => entry.scope),
        [...REFRESH_ORDER.map(() => "global"), ...SETUP_ORDER.map(() => "workspace")],
      );
    });
  });
});
