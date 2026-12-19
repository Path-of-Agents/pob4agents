// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { findUpDir } from "@pob4agents/lua-bridge";
import { loadWaystoneBricks } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const REPO_ROOT = findUpDir("pnpm-workspace.yaml") ?? process.cwd();
const BUNDLED_BRICKS = path.join(REPO_ROOT, "assets", "data", "waystone_bricks.json");

describe("regex waystone with a brick table the caller names", () => {
  let tmpRoot = "";
  const baseEnv = { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" } as const;

  before(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bricks-file-")));
    fs.writeFileSync(path.join(tmpRoot, "not_json.json"), "{not json", "utf8");
    fs.writeFileSync(path.join(tmpRoot, "empty.json"), "", "utf8");
    fs.mkdirSync(path.join(tmpRoot, "a_directory.json"));
    fs.copyFileSync(BUNDLED_BRICKS, path.join(tmpRoot, "good.json"));
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function run(argv: readonly string[], env: Readonly<Record<string, string>> = {}) {
    return captureCli(["regex", "waystone", "--list", ...argv, "--json"], {
      cwd: tmpRoot,
      runtimeDir: path.join(tmpRoot, "runtime"),
      env: { ...baseEnv, ...env },
    });
  }

  it("answers POE2-INVALID-ARGS, not an internal error, when the file is not readable JSON", async () => {
    const cases: readonly (readonly [string, string])[] = [
      ["not_json.json", "Waystone bricks file is not readable JSON: "],
      ["empty.json", "Waystone bricks file is not readable JSON: "],
      ["a_directory.json", "Waystone bricks file is not readable JSON (EISDIR): "],
    ];
    for (const [name, message] of cases) {
      const filePath = path.join(tmpRoot, name);
      const viaFlag = await run(["--bricks-file", filePath]);
      const viaRelativeFlag = await run(["--bricks-file", name]);
      const viaEnv = await run([], { POB2_WAYSTONE_BRICKS_PATH: filePath });
      for (const res of [viaFlag, viaRelativeFlag, viaEnv]) {
        assert.equal(res.code, 1, `${name}: ${res.stdout}`);
        const envelope = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
        assert.equal(envelope.code, "POE2-INVALID-ARGS", name);
        assert.equal(envelope.error, `${message}${filePath}`, name);
      }
    }
  });

  it("answers POE2-INVALID-ARGS, as for a missing --pool, when the file does not exist", async () => {
    const filePath = path.join(tmpRoot, "no_such_bricks.json");
    const viaFlag = await run(["--bricks-file", filePath]);
    const viaRelativeFlag = await run(["--bricks-file", "no_such_bricks.json"]);
    const viaEnv = await run([], { POB2_WAYSTONE_BRICKS_PATH: filePath });
    for (const res of [viaFlag, viaRelativeFlag, viaEnv]) {
      assert.equal(res.code, 1, res.stdout);
      const envelope = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
      assert.equal(envelope.code, "POE2-INVALID-ARGS");
      assert.equal(envelope.error, `Waystone bricks file not found: ${filePath}`);
      assert.match(
        envelope.hint ?? "",
        /Pass --bricks-file <path> or set POB2_WAYSTONE_BRICKS_PATH/,
      );
    }
  });

  it("still reads a well-formed file the caller names", async () => {
    const res = await run(["--bricks-file", path.join(tmpRoot, "good.json")]);
    assert.equal(res.code, 0, res.stdout + res.stderr);
  });

  it("leaves a broken bundled copy an internal error: nobody passed that file", () => {
    // Enough for the locator to accept the directory, with a brick table that is not JSON.
    const assetsDir = path.join(tmpRoot, "custom-assets");
    for (const [rel, text] of [
      [path.join("lua", "headless_runner.lua"), "{}"],
      [path.join("data", "mechanics_facts.json"), "{}"],
      [path.join("data", "modsview_weights.json.gz"), "{}"],
      [path.join("data", "waystone_bricks.json"), "{not json"],
    ] as const) {
      const dest = path.join(assetsDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text, "utf8");
    }
    assert.throws(
      () => loadWaystoneBricks({ assetsDir, env: {} }),
      (err: unknown) => err instanceof SyntaxError && !(err instanceof AppError),
    );
  });
});
