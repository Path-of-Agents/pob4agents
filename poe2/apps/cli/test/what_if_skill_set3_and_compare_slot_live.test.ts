// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, readNumberOr, xmlToShareCode } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { CLI_VERSION, startDaemonServer, writeDaemonState } from "@pob4agents/pob2-cli";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const LIVE_MAIN_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="3" ascendClassId="1" nodes="50986,62386,635,19007,15234"/></Tree>',
  '  <Skills activeSkillSet="1">',
  '    <SkillSet id="1">',
  '      <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" set1="true" set2="true" set3="false">',
  '        <Gem nameSpec="Spark" level="1" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true"/>',
  "      </Skill>",
  '      <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" set1="true" set2="true" set3="false">',
  '        <Gem nameSpec="Arc" level="20" quality="20" enabled="true" enableGlobal1="true" enableGlobal2="true"/>',
  '        <Gem nameSpec="Fireball" level="20" quality="20" enabled="true" enableGlobal1="true" enableGlobal2="true"/>',
  "      </Skill>",
  "    </SkillSet>",
  "  </Skills>",
  '  <Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

const LIVE_REF_XML = LIVE_MAIN_XML.replace('level="90"', 'level="94"').replace(
  'mainSocketGroup="1"',
  'mainSocketGroup="2"',
);

const SET3_WAND_RAW = [
  "Rarity: RARE",
  "Storm Branch",
  "Attuned Wand",
  "Item Level: 80",
  "Implicits: 0",
  "50% increased Spell Damage",
  "+100 to maximum Mana",
].join("\n");

const SET3_SHIELD_RAW = [
  "Rarity: RARE",
  "Aegis Guard",
  "Hardwood Targe",
  "Item Level: 80",
  "Implicits: 0",
  "+80 to maximum Life",
  "+25% to Fire Resistance",
].join("\n");

function resolveLiveEngineDir(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const candidates = [
    process.env.POB2_ENGINE_DIR,
    process.env.POB2_ROOT,
    localAppData ? path.join(localAppData, "pob4agents2", "engine") : undefined,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function listenRecordingDaemon(): Promise<{
  readonly port: number;
  readonly pid: number;
  readonly actions: string[];
  readonly params: unknown[];
  close(): Promise<void>;
}> {
  const actions: string[] = [];
  const params: unknown[] = [];
  const proc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const parsed: unknown = JSON.parse(body);
      const action =
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "action") : undefined;
      actions.push(String(action));
      params.push(
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "params") : undefined,
      );
      if (action === "stop") {
        proc.kill();
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ ok: true, game: "poe2", result: { ok: true, game: "poe2", action } }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr !== null && typeof addr === "object" ? addr.port : 0;
      resolve({
        port,
        pid: proc.pid ?? 0,
        actions,
        params,
        close: () =>
          new Promise<void>((done) => {
            proc.kill();
            server.close(() => done());
          }),
      });
    });
  });
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw}`);
  return parsed;
}

describe("CLI compare slot resolution, what-if skill/set3 routing, and live PoB2 v0.26.0 engine", () => {
  it("routes single/dual positional compare slots vs sources and what-if skill/apply Set 3 flags", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-a5-route-"));
    const daemon = await listenRecordingDaemon();
    const xmlFile = path.join(runtimeDir, "ref_build.xml");
    fs.writeFileSync(xmlFile, LIVE_REF_XML, "utf8");
    const refCode = xmlToShareCode(LIVE_REF_XML);
    try {
      writeDaemonState(runtimeDir, {
        game: "poe2",
        pid: daemon.pid,
        host: "127.0.0.1",
        port: daemon.port,
        token: "t".repeat(64),
        started_at: new Date().toISOString(),
        pob_dir: runtimeDir,
        protocol: DAEMON_PROTOCOL_VERSION,
        cli_version: CLI_VERSION,
      });
      const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      // Single positional named slot `compare ref` -> ref_target="ref" (NOT ref_source!)
      const cmpRef = await captureCli(["compare", "ref", "--json"], { env });
      assert.equal(cmpRef.code, 0, cmpRef.stdout + cmpRef.stderr);
      assert.deepEqual(daemon.params.at(-1), { target: "main", ref_target: "ref" });

      // Dual positional named slots `compare main ref` -> target="main", ref_target="ref"
      const cmpDual = await captureCli(["compare", "main", "ref", "--json"], { env });
      assert.equal(cmpDual.code, 0, cmpDual.stdout + cmpDual.stderr);
      assert.deepEqual(daemon.params.at(-1), { target: "main", ref_target: "ref" });

      // Combining dual positionals with --target, --slot, or --ref-target fails fast
      for (const conflictArgs of [
        ["compare", "main", "ref", "--target", "alt", "--json"],
        ["compare", "main", "ref", "--slot", "alt", "--json"],
        ["compare", "main", "ref", "--ref-target", "other", "--json"],
      ]) {
        const cmpConflict = await captureCli(conflictArgs, { env });
        assert.equal(cmpConflict.code, 1, conflictArgs.join(" "));
        assert.equal(parseJsonRecord(cmpConflict.stdout).code, "POE2-INVALID-ARGS");
      }

      // Self-compare `compare main` fails fast with POE2-INVALID-ARGS
      const cmpSelf = await captureCli(["compare", "main", "--json"], { env });
      assert.equal(cmpSelf.code, 1);
      assert.equal(parseJsonRecord(cmpSelf.stdout).code, "POE2-INVALID-ARGS");

      // Real share code, URL, and local XML file stay on ref_source
      const cmpCode = await captureCli(["compare", refCode, "--json"], { env });
      assert.equal(cmpCode.code, 0, cmpCode.stdout + cmpCode.stderr);
      assert.deepEqual(daemon.params.at(-1), { target: "main", ref_source: refCode });

      const cmpUrl = await captureCli(["compare", "https://pobb.in/sample123", "--json"], { env });
      assert.equal(cmpUrl.code, 0, cmpUrl.stdout + cmpUrl.stderr);
      assert.deepEqual(daemon.params.at(-1), {
        target: "main",
        ref_source: "https://pobb.in/sample123",
      });

      const cmpFile = await captureCli(["compare", xmlFile, "--json"], { env });
      assert.equal(cmpFile.code, 0, cmpFile.stdout + cmpFile.stderr);
      assert.deepEqual(daemon.params.at(-1), { target: "main", ref_source: LIVE_REF_XML });

      // what-if skill --main-socket-group / --main-active-skill without --gem-group
      const wiMain = await captureCli(
        ["what-if", "skill", "--main-socket-group", "4", "--main-active-skill", "2", "--json"],
        { env },
      );
      assert.equal(wiMain.code, 0, wiMain.stdout + wiMain.stderr);
      assert.deepEqual(daemon.params.at(-1), {
        target: "main",
        apply: false,
        main_socket_group: 4,
        main_active_skill: 2,
      });

      // what-if skill --gem-group 4 --set3 true --apply
      const wiSet3 = await captureCli(
        ["what-if", "skill", "--gem-group", "4", "--set3", "true", "--apply", "--json"],
        { env },
      );
      assert.equal(wiSet3.code, 0, wiSet3.stdout + wiSet3.stderr);
      assert.deepEqual(daemon.params.at(-1), {
        target: "main",
        apply: true,
        gem_group: 4,
        set3: true,
      });

      // what-if apply --ops
      const wiOps = await captureCli(
        [
          "what-if",
          "apply",
          "--ops",
          '[{"mainSocketGroup":4},{"gemGroup":4,"set3":true}]',
          "--apply",
          "--json",
        ],
        { env },
      );
      assert.equal(wiOps.code, 0, wiOps.stdout + wiOps.stderr);
      assert.deepEqual(daemon.params.at(-1), {
        target: "main",
        apply: true,
        ops: [{ mainSocketGroup: 4 }, { gemGroup: 4, set3: true }],
      });

      // what-if equip Set 3 alias normalization
      const wiEquipSet3 = await captureCli(
        ["what-if", "equip", "--slot", "主手3", "--unequip", "--json"],
        { env },
      );
      assert.equal(wiEquipSet3.code, 0, wiEquipSet3.stdout + wiEquipSet3.stderr);
      assert.deepEqual(daemon.params.at(-1), {
        target: "main",
        apply: false,
        unequip_slot: "Weapon 1 Set 3",
      });
    } finally {
      await daemon.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  const engineDir = resolveLiveEngineDir();
  it("verifies mainSocketGroup/mainActiveSkill apply, --set3, Set 3 slots, and `compare ref` against live PoB2 v0.26.0", {
    skip:
      engineDir.length === 0
        ? "Set POB2_ENGINE_DIR to a valid local PoB2 engine checkout to run live engine verification"
        : false,
    timeout: 180_000,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-a5-live-"));
    const assets = locatePoe2Assets();
    const env = {
      ...process.env,
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: engineDir,
      POB2_ASSETS_DIR: assets.assetsRoot,
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    const daemon = await startDaemonServer({
      runtimeDir,
      engineDir,
      env,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });

    try {
      const mainFile = path.join(runtimeDir, "main.xml");
      const refFile = path.join(runtimeDir, "ref.xml");
      fs.writeFileSync(mainFile, LIVE_MAIN_XML, "utf8");
      fs.writeFileSync(refFile, LIVE_REF_XML, "utf8");

      const loadMain = await captureCli(["load", mainFile, "--target", "main", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(loadMain.code, 0, loadMain.stdout + loadMain.stderr);

      const loadRef = await captureCli(["load", refFile, "--target", "ref", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(loadRef.code, 0, loadRef.stdout + loadRef.stderr);

      // 1. Live `pob2 compare ref` walks slot comparison (NOT Base64 share-code decode)
      const cmpRes = await captureCli(["compare", "ref", "--json"], { runtimeDir, env });
      assert.equal(cmpRes.code, 0, cmpRes.stdout + cmpRes.stderr);
      const cmpObj = parseJsonRecord(cmpRes.stdout);
      assert.equal(cmpObj.ok, true);
      assert.ok(Array.isArray(cmpObj.dimensions) && cmpObj.dimensions.length === 5);

      // 2. Trial switch mainSocketGroup=2: calculates group #2 DPS and rolls back cleanly
      const trialSwitch = await captureCli(
        ["what-if", "skill", "--main-socket-group", "2", "--json"],
        { runtimeDir, env },
      );
      assert.equal(trialSwitch.code, 0, trialSwitch.stdout + trialSwitch.stderr);
      const trialObj = parseJsonRecord(trialSwitch.stdout);
      assert.equal(trialObj.applied, false);
      assert.equal(trialObj.verified, true);
      const beforeObj = isRecord(trialObj.before) ? trialObj.before : {};
      const afterObj = isRecord(trialObj.after) ? trialObj.after : {};
      const dpsBefore = readNumberOr(beforeObj, "primaryDps", 0);
      const dpsGroup2Arc = readNumberOr(afterObj, "primaryDps", 0);
      assert.ok(
        dpsGroup2Arc > dpsBefore,
        `Expected Lv20 Arc DPS (${dpsGroup2Arc}) > Lv1 Spark DPS (${dpsBefore})`,
      );

      const skillsAfterTrial = parseJsonRecord(
        (await captureCli(["skills", "--json"], { runtimeDir, env })).stdout,
      );
      assert.equal(skillsAfterTrial.mainSocketGroup, 1, "Trial must restore mainSocketGroup=1");

      // 3. Apply mainSocketGroup=2 + mainActiveSkill=2 (Fireball) and verify persistence in skills, summary & XML
      const applySwitch = await captureCli(
        [
          "what-if",
          "skill",
          "--main-socket-group",
          "2",
          "--main-active-skill",
          "2",
          "--apply",
          "--json",
        ],
        { runtimeDir, env },
      );
      assert.equal(applySwitch.code, 0, applySwitch.stdout + applySwitch.stderr);
      const applyObj = parseJsonRecord(applySwitch.stdout);
      assert.equal(applyObj.applied, true);
      const applyAfterDps = readNumberOr(
        isRecord(applyObj.after) ? applyObj.after : {},
        "primaryDps",
        0,
      );
      assert.ok(applyAfterDps > 0, `Expected Fireball DPS > 0, got ${applyAfterDps}`);

      const skillsAfterApply = parseJsonRecord(
        (await captureCli(["skills", "--json"], { runtimeDir, env })).stdout,
      );
      assert.equal(skillsAfterApply.mainSocketGroup, 2);

      const summaryAfterApply = parseJsonRecord(
        (await captureCli(["summary", "--json"], { runtimeDir, env })).stdout,
      );
      assert.ok(
        Math.abs(readNumberOr(summaryAfterApply, "primaryDps", 0) - applyAfterDps) < 1e-2,
        "Summary DPS must match committed mainSocketGroup=2 / mainActiveSkill=2",
      );

      const exported = parseJsonRecord(
        (await captureCli(["export", "--xml", "--json"], { runtimeDir, env })).stdout,
      );
      assert.equal(typeof exported.xml, "string");
      assert.ok(String(exported.xml).includes('mainSocketGroup="2"'));
      assert.ok(String(exported.xml).includes('mainActiveSkill="2"'));

      // 4. --set3 true / false in real PoB2 v0.26.0 engine
      const set3On = await captureCli(
        ["what-if", "skill", "--gem-group", "2", "--set3", "true", "--apply", "--json"],
        { runtimeDir, env },
      );
      assert.equal(set3On.code, 0, set3On.stdout + set3On.stderr);
      assert.equal(parseJsonRecord(set3On.stdout).applied, true);

      const set3NoOp = await captureCli(
        ["what-if", "skill", "--gem-group", "2", "--set3", "true", "--json"],
        { runtimeDir, env },
      );
      assert.equal(set3NoOp.code, 1);
      assert.equal(parseJsonRecord(set3NoOp.stdout).code, "POE2-NO-OP");

      const set3Off = await captureCli(
        ["what-if", "skill", "--gem-group", "2", "--set3", "false", "--apply", "--json"],
        { runtimeDir, env },
      );
      assert.equal(set3Off.code, 0, set3Off.stdout + set3Off.stderr);
      assert.equal(parseJsonRecord(set3Off.stdout).applied, true);

      // 5. Weapon 1 Set 3 and Weapon 2 Set 3 equipment slots on live PoB2 v0.26.0 engine
      const equipWs3Main = await captureCli(
        [
          "what-if",
          "equip",
          "--slot",
          "Weapon 1 Set 3",
          "--item-text",
          SET3_WAND_RAW,
          "--apply",
          "--json",
        ],
        { runtimeDir, env },
      );
      assert.equal(equipWs3Main.code, 0, equipWs3Main.stdout + equipWs3Main.stderr);
      assert.equal(parseJsonRecord(equipWs3Main.stdout).applied, true);

      const equipWs3Off = await captureCli(
        [
          "what-if",
          "equip",
          "--slot",
          "Weapon 2 Set 3",
          "--item-text",
          SET3_SHIELD_RAW,
          "--apply",
          "--json",
        ],
        { runtimeDir, env },
      );
      assert.equal(equipWs3Off.code, 0, equipWs3Off.stdout + equipWs3Off.stderr);
      assert.equal(parseJsonRecord(equipWs3Off.stdout).applied, true);
    } finally {
      await daemon.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
