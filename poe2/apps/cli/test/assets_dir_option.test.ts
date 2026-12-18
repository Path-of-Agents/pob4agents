// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { findUpDir } from "@pob4agents/lua-bridge";
import { captureCli } from "./support/cli.js";

const REPO_ROOT = findUpDir("pnpm-workspace.yaml") ?? process.cwd();
const MARKED_LEAGUE = "Marked Assets Dir League";
const MARKED_BRICKS_VERSION = "marked-assets-dir";

describe("runCli assetsDir option reaches every command that reads assets", () => {
  let tmpRoot = "";
  let assetsDir = "";

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-assets-dir-option-"));
    assetsDir = path.join(tmpRoot, "custom-assets");
    // A full copy of the checkout's assets with two marked files: a command that still reads the
    // checkout answers with the real league and brick table, and the assertions below fail.
    fs.cpSync(path.join(REPO_ROOT, "assets"), assetsDir, { recursive: true });

    const leaguesPath = path.join(assetsDir, "data", "trade2_meta", "intl_leagues.json");
    assert.ok(!fs.readFileSync(leaguesPath, "utf8").includes(MARKED_LEAGUE));
    fs.writeFileSync(
      leaguesPath,
      `${JSON.stringify({ result: [{ id: MARKED_LEAGUE, realm: "poe2", text: MARKED_LEAGUE }] })}\n`,
      "utf8",
    );

    const bricksPath = path.join(assetsDir, "data", "waystone_bricks.json");
    const bricks: unknown = JSON.parse(fs.readFileSync(bricksPath, "utf8"));
    assert.ok(isRecord(bricks) && bricks.version !== MARKED_BRICKS_VERSION);
    fs.writeFileSync(
      bricksPath,
      `${JSON.stringify({ ...bricks, version: MARKED_BRICKS_VERSION })}\n`,
      "utf8",
    );
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // The option alone names the directory: no env var or flag points at the marked files.
  async function runJson(argv: readonly string[]): Promise<Record<string, unknown>> {
    const res = await captureCli([...argv, "--json"], {
      assetsDir,
      cwd: tmpRoot,
      runtimeDir: path.join(tmpRoot, "runtime"),
      env: { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" },
    });
    assert.equal(res.code, 0, res.stderr || res.stdout);
    const parsed: unknown = JSON.parse(res.stdout);
    assert.ok(isRecord(parsed), res.stdout);
    return parsed;
  }

  it("tablet plan reads the Trade2 snapshot in the custom directory", async () => {
    const plan = await runJson(["tablet", "plan", "--strategy", "breach", "--slots", "3"]);
    assert.equal(plan.league, MARKED_LEAGUE);
  });

  it("regex waystone reads the brick table in the custom directory", async () => {
    const listed = await runJson(["regex", "waystone", "--list"]);
    assert.equal(listed.version, MARKED_BRICKS_VERSION);
  });

  it("trade link and relic plan take their default league from the custom directory", async () => {
    const link = await runJson(["trade", "link", "--type", "Breach Tablet"]);
    assert.equal(link.league, MARKED_LEAGUE);

    const relic = await runJson(["relic", "plan"]);
    assert.equal(relic.league, MARKED_LEAGUE);
  });
});
