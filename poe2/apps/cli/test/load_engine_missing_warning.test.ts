// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME } from "@pob4agents/core";
import { formatLoadMarkdown } from "../src/cli/commands/builds/build_io_format.js";
import { DaemonManager } from "../src/index.js";

const SAMPLE_XML =
  '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="90" targetVersion="0_1" className="Witch" ascendClassName="Blood Mage"/><Tree activeSpec="1"><Spec title="Default" treeVersion="1_0" classId="1" ascendClassId="1" nodes="54447"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"><ItemSet id="1"/></Items><Config activeConfigSet="1"><ConfigSet id="1"/></Config></PathOfBuilding2>';

describe("pob2 load explicit [engine-missing] warning when no engine exists", () => {
  it("emits [engine-missing] warning with POB2_ENGINE_DIR and bootstrap guidance in JSON and Markdown", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-load-no-eng-"));
    try {
      const rt = path.join(tmp, "rt");
      const emptyHome = path.join(tmp, "empty-home");
      fs.mkdirSync(rt, { recursive: true });
      fs.mkdirSync(emptyHome, { recursive: true });

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: rt,
        HOME: emptyHome,
        USERPROFILE: emptyHome,
        LOCALAPPDATA: path.join(emptyHome, "AppData", "Local"),
        XDG_DATA_HOME: path.join(emptyHome, ".local", "share"),
      };
      const manager = new DaemonManager({
        runtimeDir: rt,
        token: "test-token",
        env,
        offline: true,
      });

      const res = await manager.dispatch("load", { source: SAMPLE_XML, target: "main" });
      assert.equal(res.ok, true);
      assert.equal(res.loaded, true);
      const warnings = Array.isArray(res.warnings)
        ? res.warnings.filter((w): w is string => typeof w === "string")
        : [];
      const engineWarn = warnings.find((w) => w.includes("[engine-missing]"));
      assert.ok(
        engineWarn !== undefined,
        `Expected [engine-missing] warning, got: ${JSON.stringify(warnings)}`,
      );
      assert.match(engineWarn, /POB2_ENGINE_DIR/);
      assert.match(engineWarn, /pob2 bootstrap/);

      const md = formatLoadMarkdown(res, "main", "en");
      assert.match(md, /\[engine-missing\]/);
      assert.match(md, /POB2_ENGINE_DIR/);
      assert.match(md, /pob2 bootstrap/);

      await assert.rejects(
        () => manager.dispatch("load", { source: SAMPLE_XML, target: "main", intake: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /\[engine-missing\]/);
          assert.match(err.message, /POB2_ENGINE_DIR/);
          assert.match(err.message, /pob2 bootstrap/);
          return true;
        },
      );

      await manager.shutdownAll();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps daemon update engineDir isolated to POB2_RUNTIME_DIR even when read discovery falls back", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-upd-iso-"));
    try {
      const rt = path.join(tmp, "isolated-rt");
      const fakeLocalAppData = path.join(tmp, "LocalAppData");
      const defaultEngine = path.join(fakeLocalAppData, APP_DIR_NAME, "engine");
      fs.mkdirSync(rt, { recursive: true });
      fs.mkdirSync(path.join(defaultEngine, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(defaultEngine, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(defaultEngine, "PoE2", "Launch.lua"), "-- stub\n", "utf8");
      fs.writeFileSync(path.join(defaultEngine, "PoE2", "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(defaultEngine, "PoE2", "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(
        path.join(defaultEngine, "Data", "bridge", "bridge.lua"),
        "-- stub\n",
        "utf8",
      );

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: rt,
        LOCALAPPDATA: fakeLocalAppData,
      };
      const manager = new DaemonManager({
        runtimeDir: rt,
        token: "test-token",
        env,
        platform: "win32",
        offline: true,
      });
      try {
        assert.equal(path.resolve(manager.engineDir), path.resolve(defaultEngine));
        assert.equal(
          path.resolve(manager.getUpdateEngineDir()),
          path.resolve(path.join(rt, "engine")),
        );
        const upd = await manager.dispatch("update", { offline: true, check_only: true });
        assert.equal(upd.state, "bootstrap_missing");
        assert.equal(path.resolve(String(upd.engineDir)), path.resolve(path.join(rt, "engine")));
      } finally {
        await manager.shutdownAll();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
