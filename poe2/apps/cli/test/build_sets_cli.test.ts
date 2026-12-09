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
import { callDaemon, startDaemonServer } from "@pob4agents/pob2-cli";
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
  overrideListSkills?: Readonly<Record<string, unknown>> | undefined;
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
      if (state.overrideListSkills !== undefined) {
        return { ...state.overrideListSkills };
      }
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
      SetSwitchOutputSchema.parse(trialJson);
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
      SetSwitchOutputSchema.parse(commitJson);
      assert.equal(commitJson.committed, true);
      assert.equal(commitJson.restored, false);
      assert.equal(state.activeItemSetId, 2);
      assert.notEqual(commitJson.rev, revBefore);

      // 5. Undo reverts the committed set switch
      const undoRes = await captureCli(["undo", "--json"], { env });
      assert.equal(undoRes.code, 0, undoRes.stdout + undoRes.stderr);
      assert.equal(state.activeItemSetId, 1);

      // 6. Empty what-if set fails fast with POE2-NO-OP; malformed set/spec IDs fail with POE2-INVALID-ARGS
      const emptySet = await captureCli(["what-if", "set", "--json"], { env });
      assert.equal(emptySet.code, 1);
      assert.equal(parseJsonObj(emptySet.stdout).code, "POE2-NO-OP");

      for (const badArgs of [
        ["what-if", "set", "--item-set", "1.5", "--json"],
        ["what-if", "set", "--item-set", "9007199254740993", "--json"],
        ["what-if", "set", "--item-set", "   ", "--json"],
      ] as const) {
        const badRes = await captureCli([...badArgs], { env });
        assert.equal(badRes.code, 1, `Expected failure for ${badArgs.join(" ")}`);
        assert.equal(parseJsonObj(badRes.stdout).code, "POE2-INVALID-ARGS");
      }

      await assert.rejects(
        () =>
          callDaemon(
            "switch_set",
            { target: "main", spec_id: 1.5 },
            { runtimeDir: tmpDir, autoStart: false, env },
          ),
        /POE2-INVALID-ARGS|Invalid/i,
      );
      await assert.rejects(
        () =>
          callDaemon(
            "switch_set",
            { target: "main", item_set_id: "   " },
            { runtimeDir: tmpDir, autoStart: false, env },
          ),
        /POE2-INVALID-ARGS|Invalid/i,
      );
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("respects POB2_LANG for activeSkillDetails names and emits a truncation notice when more than 6 active skills exist", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skills-md-cli-"));
    const skillCount = 7;
    const skillsDir = path.join(tmpDir, "PoE2", "Data", "Skills");
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "PoE2", "Data", "Gems.lua"),
      `return {\n${Array.from(
        { length: skillCount },
        (_, i) =>
          `  ["Metadata/Items/Gems/SkillGemTest${i + 1}"] = { name = "Arcane Skill ${i + 1}", grantedEffectId = "ArcaneSkill${i + 1}Player", gemType = "Spell", tags = { grants_active_skill = true } },`,
      ).join("\n")}\n}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(skillsDir, "act_int.lua"),
      `local skills = ...\n${Array.from(
        { length: skillCount },
        (_, i) =>
          `skills["ArcaneSkill${i + 1}Player"] = { name = "Arcane Skill ${i + 1}", qualityStats = { { "spell_damage_+%", 1, { 0 } } } }`,
      ).join("\n")}\n`,
      "utf8",
    );

    const skillsGroups = Array.from({ length: skillCount }, (_, i) => ({
      label: `Arcane Skill ${i + 1}`,
      enabled: true,
      gems: [
        {
          name: `Arcane Skill ${i + 1}`,
          nameSpec: `Arcane Skill ${i + 1}`,
          nameZh: `奥术技能${i + 1}`,
          skillId: `ArcaneSkill${i + 1}Player`,
          level: 20,
          quality: 20,
          enabled: true,
        },
      ],
    }));
    const state: MockEngineState = {
      xml: SAMPLE_BUILD_XML,
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      overrideListSkills: {
        mainSocketGroup: 1,
        activeSkillSetId: 1,
        skillSets: [{ id: 1, title: "Default" }],
        groups: skillsGroups,
      },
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

    try {
      const code = xmlToShareCode(SAMPLE_BUILD_XML);
      const baseEnv = {
        POB2_RUNTIME_DIR: tmpDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const loadRes = await captureCli(["load", code, "--json"], { env: baseEnv });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      const enMd = await captureCli(["skills"], { env: { ...baseEnv, POB2_LANG: "en" } });
      assert.equal(enMd.code, 0, enMd.stderr);
      assert.ok(enMd.stdout.includes("Arcane Skill 1"));
      assert.ok(!enMd.stdout.includes("奥术技能1"));
      assert.match(enMd.stdout, /1 more active skill detail\(s\) omitted; use `--json`/);

      const zhMd = await captureCli(["skills"], { env: { ...baseEnv, POB2_LANG: "zh-CN" } });
      assert.equal(zhMd.code, 0, zhMd.stderr);
      assert.ok(zhMd.stdout.includes("奥术技能1"));
      assert.match(zhMd.stdout, /其余 1 条主动技能详情已省略，请用 `--json`/);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders inherent Q separately from Gemling alt Q in `pob2 skills` and `pob2 data gem` Markdown", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gemling-cli-md-"));
    const skillsDir = path.join(tmpDir, "PoE2", "Data", "Skills");
    const treeDir = path.join(tmpDir, "PoE2", "TreeData", "0_5");
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.mkdirSync(treeDir, { recursive: true });
    fs.writeFileSync(
      path.join(treeDir, "tree.lua"),
      `return {
        nodes = {
          [14429] = {
            name = "Advanced Thaumaturgy",
            ascendancyName = "Gemling Legionnaire",
            isNotable = true,
            stats = { "Gem Quality grants Socketed Skills an additional effect" },
          },
          [20686] = {
            name = "Paragon",
            isNotable = true,
            stats = { "+5% to Quality of all Skills" },
          },
        },
      }`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmpDir, "PoE2", "Data", "Gems.lua"),
      `return {
        ["Metadata/Items/Gems/SkillGemIceShards"] = {
          name = "Ice Shards",
          grantedEffectId = "IceShardsAmmoPlayer",
          additionalGrantedEffectId1 = "IceShardsPlayer",
          gemType = "Crossbow",
          tags = { grants_active_skill = true },
        },
      }`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(skillsDir, "act_str.lua"),
      `local skills = ...
      skills["IceShardsAmmoPlayer"] = { name = "Load Ice Shards", qualityStats = {}, altQualityStats = {} }
      skills["IceShardsPlayer"] = {
        name = "Ice Shards",
        hidden = true,
        qualityStats = { { "active_skill_chill_as_though_damage_+%_final", 5, { 1 } } },
        altQualityStats = { { "active_skill_hit_damage_freeze_multiplier_+%_final", 10, { 1 } } },
      }`,
      "utf8",
    );

    const state: MockEngineState = {
      xml: SAMPLE_BUILD_XML,
      activeItemSetId: 1,
      activeSkillSetId: 1,
      activeSpec: 1,
      activeConfigSetId: 1,
      overrideListSkills: {
        mainSocketGroup: 1,
        activeSkillSetId: 1,
        useAltGemQualityStats: false,
        skillSets: [{ id: 1, title: "Default" }],
        groups: [
          {
            label: "Ice Shards",
            enabled: true,
            gems: [
              {
                name: "Load Ice Shards",
                nameSpec: "Ice Shards",
                skillId: "IceShardsAmmoPlayer",
                level: 20,
                quality: 20,
                effectiveQuality: 25,
                enabled: true,
              },
            ],
          },
        ],
      },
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

    try {
      const code = xmlToShareCode(SAMPLE_BUILD_XML);
      const baseEnv = {
        POB2_RUNTIME_DIR: tmpDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_LANG: "en",
      };
      const loadRes = await captureCli(["load", code, "--json"], { env: baseEnv });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      // Inactive Gemling alt quality: MUST show inherent Q, MUST NOT show gemling alt Q line.
      const offMd = await captureCli(["skills"], { env: baseEnv });
      assert.equal(offMd.code, 0, offMd.stderr);
      assert.ok(offMd.stdout.includes("Q20 (eff Q25)"));
      assert.ok(offMd.stdout.includes("inherent Q: +5 chill as though damage +% final per 1% Q"));
      assert.ok(!offMd.stdout.includes("gemling alt Q"));

      // Active Gemling alt quality: shows BOTH inherent Q and gemling alt Q separately.
      if (state.overrideListSkills !== undefined) {
        state.overrideListSkills = { ...state.overrideListSkills, useAltGemQualityStats: true };
      }
      const onMd = await captureCli(["skills"], { env: baseEnv });
      assert.equal(onMd.code, 0, onMd.stderr);
      assert.ok(onMd.stdout.includes("inherent Q: +5 chill as though damage +% final per 1% Q"));
      assert.ok(
        onMd.stdout.includes(
          "gemling alt Q (Advanced Thaumaturgy): +10 hit damage freeze multiplier +% final per 1% Q",
        ),
      );

      // `pob2 data gem` separates inherent vs Gemling alt quality.
      const dataMd = await captureCli(["data", "gem", "Ice Shards", "--engine-dir", tmpDir], {
        env: baseEnv,
      });
      assert.equal(dataMd.code, 0, dataMd.stderr);
      assert.ok(
        dataMd.stdout.includes("Quality (inherent): +5 chill as though damage +% final per 1% Q"),
      );
      assert.ok(
        dataMd.stdout.includes(
          "Gemling Alt Quality (requires Advanced Thaumaturgy): +10 hit damage freeze multiplier +% final per 1% Q",
        ),
      );
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
