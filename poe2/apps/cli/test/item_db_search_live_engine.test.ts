// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

const WITCH_STAFF_TEST_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="85" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447"/></Tree>',
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">Rarity: NORMAL',
  "Withered Wand",
  "Implicits: 1",
  "Grants Skill: Level 1 Chaos Bolt",
  "</Item>",
  '    <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>',
  "  </Items>",
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("item db --search live engine UniqueDB & engine catalog lookup", () => {
  it("loads engine Data/Uniques/*.lua in catalog mode without falsely flagging Screamcatcher as missing", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-item-db-unit-"));
    try {
      const fakeEngine = path.join(tmpDir, "engine");
      const uniquesDir = path.join(fakeEngine, "PoE2", "Data", "Uniques");
      fs.mkdirSync(uniquesDir, { recursive: true });
      fs.writeFileSync(
        path.join(uniquesDir, "staff.lua"),
        [
          "return {",
          "[[",
          "Screamcatcher",
          "Roaring Staff",
          "League: Conquerors of Wraeclast",
          "Implicits: 2",
          "Grants Skill: Level (1-20) Unleash",
          "Grants Skill: Level (1-20) Eternal Screams",
          "(83-97)% more Spell Damage",
          "+30 to Intelligence",
          "{tags:physical}Enemies Pinned by you are Pacified",
          "]],",
          "}",
        ].join("\n"),
        "utf8",
      );

      const assets = locatePoe2Assets();
      const res = await captureCli(
        ["item", "db", "--search", "Screamcatcher", "--offline-catalog", "--json"],
        {
          runtimeDir: tmpDir,
          cwd: tmpDir,
          env: {
            ...process.env,
            POB2_RUNTIME_DIR: tmpDir,
            POB2_ENGINE_DIR: fakeEngine,
            POB2_ASSETS_DIR: assets.assetsRoot,
            POB2_NO_CHANGELOG_NOTICE: "1",
          },
        },
      );
      assert.equal(res.code, 0, res.stderr || res.stdout);
      const parsed: unknown = JSON.parse(res.stdout);
      assert.ok(isRecord(parsed) && isUnknownArray(parsed.results));
      assert.ok(parsed.results.length >= 1, res.stdout);
      const hit = parsed.results.find((r) => isRecord(r) && r.name === "Screamcatcher");
      assert.ok(isRecord(hit), `Expected Screamcatcher in ${res.stdout}`);
      assert.equal(hit.baseType, "Roaring Staff");
      assert.notEqual(hit.modsMissingInEngine, true);

      // Mod-body keyword parity (not in title or baseType) in offline catalog mode
      const modBodyRes = await captureCli(
        [
          "item",
          "db",
          "--search",
          "Enemies Pinned by you are Pacified",
          "--offline-catalog",
          "--json",
        ],
        {
          runtimeDir: tmpDir,
          cwd: tmpDir,
          env: {
            ...process.env,
            POB2_RUNTIME_DIR: tmpDir,
            POB2_ENGINE_DIR: fakeEngine,
            POB2_ASSETS_DIR: assets.assetsRoot,
            POB2_NO_CHANGELOG_NOTICE: "1",
          },
        },
      );
      assert.equal(modBodyRes.code, 0, modBodyRes.stderr || modBodyRes.stdout);
      const modBodyParsed: unknown = JSON.parse(modBodyRes.stdout);
      assert.ok(isRecord(modBodyParsed) && isUnknownArray(modBodyParsed.results));
      assert.ok(
        modBodyParsed.results.some((r) => isRecord(r) && r.name === "Screamcatcher"),
        `Expected Screamcatcher via mod-body search in offline catalog: ${modBodyRes.stdout}`,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("falls back cleanly to offline_catalog on 'item db --slot ... --search ...' when no engine is bootstrapped and no daemon is running", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-item-db-unbootstrapped-"));
    try {
      const assets = locatePoe2Assets();
      const missingEngine = path.join(tmpDir, "no-such-engine");
      const res = await captureCli(
        ["item", "db", "--slot", "Weapon 1", "--search", "Tablet", "--limit", "3", "--json"],
        {
          runtimeDir: tmpDir,
          cwd: tmpDir,
          env: {
            ...process.env,
            POB2_RUNTIME_DIR: tmpDir,
            POB2_ENGINE_DIR: missingEngine,
            POB2_ASSETS_DIR: assets.assetsRoot,
            POB2_NO_CHANGELOG_NOTICE: "1",
          },
        },
      );
      assert.equal(res.code, 0, res.stderr || res.stdout);
      const parsed: unknown = JSON.parse(res.stdout);
      assert.ok(isRecord(parsed) && isUnknownArray(parsed.results), res.stdout);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.mode, "offline_catalog");
      assert.ok(parsed.results.length >= 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("evaluates 'item db --slot Weapon 1 --search' (title + mod-body keyword + POE2-NO-BUILD fallback) against live engine UniqueDB", {
    skip: liveEngineDir.length === 0 ? "POB2_ENGINE_DIR not configured" : false,
  }, async () => {
    const assets = locatePoe2Assets();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-item-db-live-"));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      POB2_RUNTIME_DIR: tmpDir,
      POB2_ENGINE_DIR: liveEngineDir,
      POB2_ASSETS_DIR: assets.assetsRoot,
      POB2_LANG: "en",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    const daemon = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: liveEngineDir,
      env,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      // 1. Valid engine + running daemon with NO loaded build (POE2-NO-BUILD) -> clean fallback to catalog
      const noBuildRes = await captureCli(
        ["item", "db", "--slot", "Weapon 1", "--search", "Screamcatcher", "--json"],
        { runtimeDir: tmpDir, cwd: tmpDir, env },
      );
      assert.equal(noBuildRes.code, 0, noBuildRes.stderr || noBuildRes.stdout);
      const noBuildPayload: unknown = JSON.parse(noBuildRes.stdout);
      assert.ok(isRecord(noBuildPayload) && isUnknownArray(noBuildPayload.results));
      assert.equal(noBuildPayload.mode, "offline_catalog");
      const noBuildHit = noBuildPayload.results.find(
        (r) => isRecord(r) && r.name === "Screamcatcher",
      );
      assert.ok(isRecord(noBuildHit), `Expected Screamcatcher on POE2-NO-BUILD fallback`);
      assert.notEqual(noBuildHit.modsMissingInEngine, true);

      // 2. Load build -> live engine UniqueDB search by title AND by distinct mod-body keyword
      const loadRes = await captureCli(["load", xmlToShareCode(WITCH_STAFF_TEST_XML), "--json"], {
        runtimeDir: tmpDir,
        cwd: tmpDir,
        env,
      });
      assert.equal(loadRes.code, 0, loadRes.stderr || loadRes.stdout);

      for (const query of ["Screamcatcher", "Enemies Pinned by you are Pacified"]) {
        const searchRes = await captureCli(
          ["item", "db", "--slot", "Weapon 1", "--search", query, "--json"],
          { runtimeDir: tmpDir, cwd: tmpDir, env },
        );
        assert.equal(searchRes.code, 0, searchRes.stderr || searchRes.stdout);
        const payload: unknown = JSON.parse(searchRes.stdout);
        assert.ok(isRecord(payload) && isUnknownArray(payload.results), searchRes.stdout);
        assert.notEqual(payload.mode, "offline_catalog");
        assert.equal(payload.slot, "Weapon 1");
        assert.equal(payload.search, query);
        const hit = payload.results.find((r) => isRecord(r) && r.name === "Screamcatcher");
        assert.ok(
          isRecord(hit),
          `Expected Screamcatcher in live results for '${query}': ${searchRes.stdout}`,
        );
        assert.equal(hit.baseName, "Roaring Staff");
        assert.notEqual(hit.modsMissingInEngine, true);
        assert.equal(typeof hit.dps, "number");
      }
    } finally {
      await daemon.stop().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
