// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { BuildSetsSummarySchema, SetSwitchOutputSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const SAMPLE_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Mercenary" ascendClassName="Gemling Legionnaire" />
  <Notes>Multi-set CLI test build</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="1003,1004" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" /></Config>
</PathOfBuilding2>`;

interface MockEngineState {
  xml: string;
  activeItemSetId: number;
  activeSkillSetId: number;
  activeSpec: number;
  activeConfigSetId: number;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function dispatchMockMultiSetRpc(
  state: MockEngineState,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  switch (method) {
    case "version":
      return { pobVersion: "0.23.1", caps: { game: "poe2", cowSnapshot: true } };
    case "import_code": {
      const code = typeof params.code === "string" ? params.code : "";
      state.xml = shareCodeToXml(code);
      const itemMatch = /activeItemSet="(\d+)"/.exec(state.xml);
      if (itemMatch?.[1]) {
        state.activeItemSetId = Number.parseInt(itemMatch[1], 10);
      }
      return { ok: true };
    }
    case "export_code": {
      const synced = state.xml.replace(
        /activeItemSet="\d+"/,
        `activeItemSet="${state.activeItemSetId}"`,
      );
      return { code: xmlToShareCode(synced) };
    }
    case "save_xml":
      return { xml: state.xml };
    case "get_build_info":
      return {
        level: 92,
        classId: 9,
        className: "Mercenary",
        ascendClassName: "Gemling Legionnaire",
        treeVersion: "0_5",
        points: { used: 110, usedMax: 122 },
      };
    case "get_stats": {
      const dps = state.activeItemSetId === 2 ? 180_000 : 120_000;
      const ehp = state.activeItemSetId === 2 ? 22_000 : 25_000;
      return {
        stats: {
          CombinedDPS: dps,
          TotalDPS: dps,
          TotalEHP: ehp,
          Life: 2600,
          EnergyShield: 800,
          Spirit: 160,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 50,
        },
      };
    }
    case "list_items":
      return {
        activeItemSetId: state.activeItemSetId,
        itemSets: [
          { id: 1, title: "Mapping" },
          { id: 2, title: "Pinnacle Boss" },
        ],
        slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
        items: [{ id: 1, name: "Storm Bow", baseName: "Warmonger Bow" }],
      };
    case "set_item_set":
      state.activeItemSetId = Number(params.id);
      return { ok: true };
    case "list_skills":
      return {
        mainSocketGroup: 1,
        activeSkillSetId: state.activeSkillSetId,
        skillSets: [
          { id: 1, title: "Clear" },
          { id: 2, title: "Bossing" },
        ],
        groups: [
          {
            label: "Spark",
            enabled: true,
            gems: [{ name: "Spark", nameSpec: "Spark", level: 20, quality: 20, enabled: true }],
          },
        ],
      };
    case "set_skill_set":
      state.activeSkillSetId = Number(params.id);
      return { ok: true };
    case "list_specs":
      return {
        activeSpec: state.activeSpec,
        specs: [
          {
            index: 1,
            title: "Endgame",
            treeVersion: "0_5",
            points: 110,
            active: state.activeSpec === 1,
          },
          {
            index: 2,
            title: "Boss Tree",
            treeVersion: "0_5",
            points: 112,
            active: state.activeSpec === 2,
          },
        ],
      };
    case "set_active_spec":
      state.activeSpec = Number(params.index);
      return { activeSpec: state.activeSpec };
    case "list_config":
      return {
        activeConfigSetId: state.activeConfigSetId,
        configSets: [
          { id: 1, title: "Mapping" },
          { id: 2, title: "Pinnacle" },
        ],
        inputs: { enemyIsBoss: "Pinnacle" },
        sections: [],
      };
    case "set_config_set":
      state.activeConfigSetId = Number(params.id);
      return { ok: true };
    case "get_tree_state":
      return { allocatedNodes: [1003, 1004], overrides: {} };
    case "get_weapon_set_state":
      return { useSecondWeaponSet: false, allocMode: 0, skillWeaponSets: [] };
    case "get_engine_diagnostics":
      return { ok: true, game: "poe2", engineWarnings: [] };
    case "red_text_probe":
      return {
        game: "poe2",
        activeWeaponSet: 1,
        items: [],
        passives: [],
        customMods: [],
        unsimulatedSkills: [],
        foxIdolUnsimulated: [],
      };
    default:
      return { ok: true };
  }
}

function createMockMultiSetSpawner(state: MockEngineState): BridgeChildSpawner {
  return (): BridgeChildProcess => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new StringDecoder("utf8");
    let buf = "";

    stdin.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const req = parseJsonObj(line);
          const method = typeof req.method === "string" ? req.method : "";
          const params = isRecord(req.params) ? req.params : {};
          const result = dispatchMockMultiSetRpc(state, method, params);
          stdout.write(`${JSON.stringify({ id: req.id, result })}\n`);
        }
        nl = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.23.1", bridge: "2.0.0" } })}\n`,
      );
    });

    let killed = false;
    let exitCode: number | null = null;
    const proc: BridgeChildProcess = Object.assign(emitter, {
      pid: 41001,
      stdin,
      stdout,
      stderr,
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      kill: () => {
        if (!killed) {
          killed = true;
          exitCode = 0;
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });
    return proc;
  };
}

describe("@pob4agents/pob2-cli — multi-set inspection and what-if set trial/commit passthrough", () => {
  it("lists all 4 set collections across items/skills/tree/config and what-if set --list, and runs trial vs commit set switches", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-sets-cli-"));
    const state: MockEngineState = {
      xml: SAMPLE_BUILD_XML,
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
    };
    const spawner = createMockMultiSetSpawner(state);
    const clientFactory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        slotName,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
        skipVersionProbe: true,
      });

    const server = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      bridgeClientFactory: clientFactory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    const env = {
      POB2_RUNTIME_DIR: tmpDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    try {
      const code = xmlToShareCode(SAMPLE_BUILD_XML);
      const loadRes = await captureCli(["load", code, "--json"], { env });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      // 1. items / skills / tree / config expose their respective set lists
      const itemsJson = parseJsonObj((await captureCli(["items", "--json"], { env })).stdout);
      assert.equal(itemsJson.activeItemSetId, 1);
      assert.ok(isUnknownArray(itemsJson.itemSets) && itemsJson.itemSets.length === 2);

      const itemsMd = await captureCli(["items"], { env });
      assert.match(itemsMd.stdout, /Item Sets \(2\): \*#1 Mapping \| #2 Pinnacle Boss/);

      const skillsJson = parseJsonObj((await captureCli(["skills", "--json"], { env })).stdout);
      assert.equal(skillsJson.activeSkillSetId, 1);
      assert.ok(isUnknownArray(skillsJson.skillSets) && skillsJson.skillSets.length === 2);

      const treeJson = parseJsonObj((await captureCli(["tree", "--json"], { env })).stdout);
      assert.equal(treeJson.activeSpecId, 1);
      assert.ok(isUnknownArray(treeJson.specs) && treeJson.specs.length === 2);

      const treeMd = await captureCli(["tree"], { env });
      assert.match(treeMd.stdout, /Tree Specs \(2\): \*#1 Endgame \| #2 Boss Tree/);

      const configMd = await captureCli(["config"], { env });
      assert.match(configMd.stdout, /Config Sets \(2\): \*#1 Mapping \| #2 Pinnacle/);

      // 2. what-if set --list lists all 4 collections cleanly
      const listRes = await captureCli(["what-if", "set", "--list", "--json"], { env });
      assert.equal(listRes.code, 0, listRes.stdout + listRes.stderr);
      const listJson = parseJsonObj(listRes.stdout);
      BuildSetsSummarySchema.parse({
        activeItemSetId: listJson.activeItemSetId,
        itemSets: listJson.itemSets,
        activeSkillSetId: listJson.activeSkillSetId,
        skillSets: listJson.skillSets,
        activeSpecId: listJson.activeSpecId,
        specs: listJson.specs,
        activeConfigSetId: listJson.activeConfigSetId,
        configSets: listJson.configSets,
      });

      // 3. Trial switch (default commit=false) compares delta and restores original set without bumping rev
      const revBefore = parseJsonObj((await captureCli(["summary", "--json"], { env })).stdout).rev;
      const trialRes = await captureCli(["what-if", "set", "--item-set", "2", "--json"], { env });
      assert.equal(trialRes.code, 0, trialRes.stdout + trialRes.stderr);
      const trialJson = parseJsonObj(trialRes.stdout);
      SetSwitchOutputSchema.parse({
        ok: trialJson.ok,
        game: trialJson.game,
        target: trialJson.target,
        committed: trialJson.committed,
        restored: trialJson.restored,
        switches: trialJson.switches,
        delta: trialJson.delta,
      });
      assert.equal(trialJson.committed, false);
      assert.equal(trialJson.restored, true);
      assert.equal(trialJson.rev, revBefore);
      assert.equal(state.activeItemSetId, 1);

      // 4. Commit switch (--apply) persists active set and bumps rev
      const commitRes = await captureCli(
        ["what-if", "set", "--item-set", "2", "--apply", "--json"],
        { env },
      );
      assert.equal(commitRes.code, 0, commitRes.stdout + commitRes.stderr);
      const commitJson = parseJsonObj(commitRes.stdout);
      assert.equal(commitJson.committed, true);
      assert.equal(commitJson.restored, false);
      assert.equal(state.activeItemSetId, 2);
      assert.notEqual(commitJson.rev, revBefore);

      // 5. Undo reverts the committed set switch
      const undoRes = await captureCli(["undo", "--json"], { env });
      assert.equal(undoRes.code, 0, undoRes.stdout + undoRes.stderr);
      assert.equal(state.activeItemSetId, 1);

      // 6. Empty what-if set fails fast with POE2-NO-OP
      const emptySet = await captureCli(["what-if", "set", "--json"], { env });
      assert.equal(emptySet.code, 1);
      assert.equal(parseJsonObj(emptySet.stdout).code, "POE2-NO-OP");
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
