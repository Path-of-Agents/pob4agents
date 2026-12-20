// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, readStringOr, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      candidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function buildMetaAndSpiritTestXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="80" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="0_5" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Spark" gemId="Metadata/Items/Gems/SkillGemSpark" variantId="Spark" skillId="SparkPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="2">
        <Gem nameSpec="Cast on Critical" gemId="Metadata/Items/Gems/SkillGemCastOnCrit" variantId="CastOnCrit" skillId="MetaCastOnCritPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Comet" gemId="Metadata/Items/Gems/SkillGemComet" variantId="Comet" skillId="CometPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="2">
        <Gem nameSpec="Elemental Invocation" gemId="Metadata/Items/Gems/SkillGemElementalInvocation" variantId="ElementalInvocation" skillId="MetaElementalInvocationPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Comet" gemId="Metadata/Items/Gems/SkillGemComet" variantId="Comet" skillId="CometPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="2">
        <Gem nameSpec="Cast on Dodge" gemId="Metadata/Items/Gems/SkillGemCastOnDodge" variantId="CastOnDodge" skillId="MetaCastOnDodgePlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Comet" gemId="Metadata/Items/Gems/SkillGemComet" variantId="Comet" skillId="CometPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="2">
        <Gem nameSpec="Barrier Invocation" gemId="Metadata/Items/Gems/SkillGemBarrierInvocation" variantId="BarrierInvocation" skillId="MetaBarrierInvocationPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Comet" gemId="Metadata/Items/Gems/SkillGemComet" variantId="Comet" skillId="CometPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="2">
        <Gem nameSpec="Cast on Minion Death" gemId="Metadata/Items/Gems/SkillGemCastOnMinionDeath" variantId="CastOnMinionDeath" skillId="MetaCastOnMinionDeathPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Comet" gemId="Metadata/Items/Gems/SkillGemComet" variantId="Comet" skillId="CometPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Summon Squire" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Holyflame Link" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" set1="true" set2="false" set3="false">
        <Gem nameSpec="Blink" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" set1="true" set2="false" set3="false">
        <Gem nameSpec="Archmage" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Test Wand
Withered Wand
Implicits: 1
Grants Skill: Level 10 Chaos Bolt
+30 to Intelligence
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
}

describe("self-retiring meta trigger probe, dynamic charm/coin slots, and cross-WS spirit flags", () => {
  const engineDir = resolveLiveEngineDir();

  it("retires modeled Meta triggers, downgrades Cast on Dodge to yellow, keeps unmodeled/Squire/Holyflame red, and emits reservesInAllWeaponSets on live PoB2 engine", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-meta-slots-live-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "meta-slots-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      const code = xmlToShareCode(buildMetaAndSpiritTestXml());
      await client.call("import_code", { code, mode: "replace" }, 30_000);

      const probe = await client.call("red_text_probe", {}, 30_000);
      const unsim = Array.isArray(probe.unsimulatedSkills)
        ? probe.unsimulatedSkills.filter(isRecord)
        : [];
      const byName = new Map<string, Record<string, unknown>>();
      for (const row of unsim) {
        byName.set(readStringOr(row, "skillName").toLowerCase(), row);
      }

      // Modeled Meta triggers must retire immediately (0 red, 0 yellow).
      assert.equal(
        byName.has("cast on critical"),
        false,
        `CoC must retire: ${JSON.stringify(unsim)}`,
      );
      assert.equal(
        byName.has("elemental invocation"),
        false,
        `Elemental Invocation must retire: ${JSON.stringify(unsim)}`,
      );

      // Cast on Dodge is modeled with continuous-roll assumption -> yellow caveat.
      const dodge = byName.get("cast on dodge");
      assert.ok(dodge !== undefined, `expected Cast on Dodge yellow hit: ${JSON.stringify(unsim)}`);
      assert.equal(readStringOr(dodge, "severity"), "yellow");

      // Unmodeled Meta triggers (Self-Cast fallback) stay red.
      const barrier = byName.get("barrier invocation");
      assert.ok(
        barrier !== undefined,
        `expected Barrier Invocation red hit: ${JSON.stringify(unsim)}`,
      );
      assert.equal(readStringOr(barrier, "severity"), "red");
      assert.match(readStringOr(barrier, "infoMessage2"), /Assuming Self-Cast/i);

      const minionDeath = byName.get("cast on minion death");
      assert.ok(
        minionDeath !== undefined,
        `expected Cast on Minion Death red hit: ${JSON.stringify(unsim)}`,
      );
      assert.equal(readStringOr(minionDeath, "severity"), "red");
      assert.match(readStringOr(minionDeath, "infoMessage2"), /Assuming Self-Cast/i);

      // Summon Squire & Holyflame Link red cards.
      assert.equal(readStringOr(byName.get("summon squire") ?? {}, "severity"), "red");
      assert.equal(readStringOr(byName.get("holyflame link") ?? {}, "severity"), "red");

      // Spirit breakdown emits set1..3 and native reservesInAllWeaponSets dynamically.
      const spirit = await client.call("get_spirit_breakdown", {}, 20_000);
      const entries = Array.isArray(spirit.entries) ? spirit.entries.filter(isRecord) : [];
      const blink = entries.find((e) => readStringOr(e, "name").toLowerCase() === "blink");
      const archmage = entries.find((e) => readStringOr(e, "name").toLowerCase() === "archmage");
      assert.ok(blink !== undefined, `expected Blink entry in ${JSON.stringify(entries)}`);
      assert.equal(ownValue(blink, "reservesInAllWeaponSets"), true);
      assert.equal(ownValue(blink, "set1"), true);
      assert.equal(ownValue(blink, "set2"), true);
      assert.equal(ownValue(blink, "set3"), true);

      assert.ok(archmage !== undefined, `expected Archmage entry in ${JSON.stringify(entries)}`);
      assert.equal(ownValue(archmage, "reservesInAllWeaponSets"), false);
      assert.equal(ownValue(archmage, "set1"), true);
      assert.equal(ownValue(archmage, "set2"), false);
      assert.equal(ownValue(archmage, "set3"), false);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("scans dynamic 6-slot Charms and Prospero's Coins across Lua probes and auto-retires future upstream Meta triggers", {
    skip: engineDir.length === 0,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-meta-slots-lua-"));
    try {
      const script = `
local mock_build
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return mock_build end,
  json_obj = function(t) return t end,
  frame = function() end,
}
package.loaded["Modules.Calcs"] = {
  buildOutput = function(_b, _mode)
    return { player = { output = { CombinedDPS = 1000, TotalEHP = 5000, Spirit = 100, SpiritUnreserved = 100 } } }
  end,
}

local function mk_item(id, name, extra_line)
  return {
    id = id, name = name, baseName = name, rarity = "RARE",
    explicitModLines = { { line = extra_line, extra = extra_line } },
  }
end

local items = {}
local slots = {}
local aset = { weaponSet = 1 }
for i = 1, 6 do
  items[i] = mk_item(i, "Charm #" .. i, "Unmodeled Charm " .. i .. " Mod")
  slots["Charm " .. i] = { selItemId = i, active = true }
  aset["Charm " .. i] = { selItemId = i, active = true }
end
items[10] = mk_item(10, "Coin One", "Unmodeled Coin 1 Mod")
items[11] = mk_item(11, "Coin Two", "Unmodeled Coin 2 Mod")
slots["Prospero's Coin 1"] = { selItemId = 10 }
slots["Prospero's Coin 2"] = { selItemId = 11 }
aset["Prospero's Coin 1"] = { selItemId = 10 }
aset["Prospero's Coin 2"] = { selItemId = 11 }

local enable_coins = false
local mod_db = {
  Flag = function(_s, _c, name)
    if name == "EnableProsperosCoins" then return enable_coins end
    return false
  end,
  Sum = function() return 0 end,
  Override = function() return nil end,
}

local meta_group_1 = { enabled = true, gemList = { { enabled = true, nameSpec = "Barrier Invocation" }, { enabled = true, nameSpec = "Comet" } } }
local active_skills = {
  {
    socketGroup = meta_group_1,
    triggeredBy = { grantedEffect = { id = "SupportBarrierInvocationPlayer", name = "Barrier Invocation" } },
    skillData = { energyPerCastTimeMs = 10, triggered = true, triggerRate = 2.5 },
    infoMessage = "Barrier Invocation's Trigger: Enemy Hit",
    infoMessage2 = nil,
  },
}

mock_build = {
  mainSocketGroup = 1,
  itemsTab = { items = items, slots = slots, activeItemSet = aset, sockets = {} },
  skillsTab = { socketGroupList = { meta_group_1 } },
  spec = { allocNodes = {}, curAscendClassName = "None", treeVersion = "1_0" },
  configTab = { input = {}, BuildModList = function() end },
  calcsTab = {
    BuildOutput = function() end,
    mainEnv = {
      player = {
        output = { CharmLimit = 6, Spirit = 100, SpiritUnreserved = 100 },
        modDB = mod_db,
        activeSkillList = active_skills,
      },
    },
  },
}

local rtp = require("red_text_probe")
local r1 = rtp.rpc_handlers.red_text_probe({})
enable_coins = true
local r2 = rtp.rpc_handlers.red_text_probe({})

local df = require("dehydration_and_fixup")
local observed_charm6_disabled = false
package.loaded["Modules.Calcs"].buildOutput = function(_b, _mode)
  if slots["Charm 6"].active == false then observed_charm6_disabled = true end
  return { player = { output = { CombinedDPS = 1000, TotalEHP = 5000, Spirit = 100, SpiritUnreserved = 100 } } }
end
df.rpc_handlers.eval_honest_dehydration({})
local charm6_restored = slots["Charm 6"].active == true

local dap = require("deep_audit_probe")
local audit = dap.rpc_handlers.deep_audit_probe({})

io.stdout:write(dkjson.encode({
  r1_items = #r1.items,
  r2_items = #r2.items,
  r1_unsim = #r1.unsimulatedSkills,
  charm6_disabled = observed_charm6_disabled,
  charm6_restored = charm6_restored,
  audit_charms = #(audit.charmBloat and audit.charmBloat.charms or {}),
}), "\\n")
`;
      const parsed = runLuajitHarness(engineDir, runtimeDir, "meta-slots", script);
      assert.equal(parsed.r1_items, 6, "6 charms scanned when EnableProsperosCoins=false");
      assert.equal(parsed.r2_items, 8, "6 charms + 2 Prospero's Coins scanned when enabled");
      assert.equal(
        parsed.r1_unsim,
        0,
        "Barrier Invocation auto-retires once upstream sets triggered=true",
      );
      assert.equal(parsed.charm6_disabled, true, "dehydration disables Charm 6 dynamically");
      assert.equal(parsed.charm6_restored, true, "dehydration restores Charm 6 after scenarios");
      assert.equal(parsed.audit_charms, 6, "deep_audit_probe lists all 6 active charms");
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("leaves WS1 main skill displayEffect, list_skills, and primary output untouched after probing a WS2 Meta skill", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-meta-ws-isolation-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "meta-ws-isolation",
    });
    const wsIsolationXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="80" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="0_5" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" set1="true" set2="false" set3="false" label="WS1MainSpark">
        <Gem nameSpec="Spark" gemId="Metadata/Items/Gems/SkillGemSpark" variantId="Spark" skillId="SparkPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="2" set1="false" set2="true" set3="false" label="WS2MetaBarrier">
        <Gem nameSpec="Barrier Invocation" gemId="Metadata/Items/Gems/SkillGemBarrierInvocation" variantId="BarrierInvocation" skillId="MetaBarrierInvocationPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Comet" gemId="Metadata/Items/Gems/SkillGemComet" variantId="Comet" skillId="CometPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
WS1 Wand
Withered Wand
Implicits: 1
Grants Skill: Level 10 Chaos Bolt
+30 to Intelligence
    </Item>
    <Item id="2">
Rarity: RARE
WS2 Staff
Ashen Staff
Implicits: 1
Grants Skill: Level 10 Firebolt
+30 to Intelligence
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      await client.call(
        "import_code",
        { code: xmlToShareCode(wsIsolationXml), mode: "replace" },
        30_000,
      );

      const skillsBefore = await client.call("list_skills", {}, 20_000);
      const statsBefore = await client.call("get_stats", {}, 20_000);

      const probe = await client.call("red_text_probe", {}, 30_000);
      const unsim = Array.isArray(probe.unsimulatedSkills)
        ? probe.unsimulatedSkills.filter(isRecord)
        : [];
      assert.equal(
        unsim.some(
          (r) =>
            readStringOr(r, "skillName").toLowerCase() === "barrier invocation" &&
            readStringOr(r, "severity") === "red",
        ),
        true,
        `expected WS2 Barrier Invocation red hit: ${JSON.stringify(unsim)}`,
      );

      const skillsAfter = await client.call("list_skills", {}, 20_000);
      const statsAfter = await client.call("get_stats", {}, 20_000);
      assert.deepEqual(
        skillsAfter,
        skillsBefore,
        "list_skills must not drift after red_text_probe",
      );
      assert.deepEqual(
        statsAfter,
        statsBefore,
        "primary stats must not drift after red_text_probe",
      );

      // Also verify in LuaJIT harness that CALCULATOR mode preserves gemInstance.displayEffect & never calls buildOutput("MAIN").
      const probeCheck = runLuajitHarness(
        engineDir,
        runtimeDir,
        "calc-isolation",
        `
local main_calls, calc_calls = 0, 0
local saved_display_effect = { tag = "ws1-main-display-effect" }
local ws1_gem = { enabled = true, nameSpec = "Spark", displayEffect = saved_display_effect }
local ws1_grp = { enabled = true, gemList = { ws1_gem } }
local ws2_grp = {
  enabled = true,
  mainActiveSkill = 1,
  gemList = { { enabled = true, nameSpec = "Barrier Invocation" }, { enabled = true, nameSpec = "Comet" } },
}
package.loaded["Modules.Calcs"] = {
  buildOutput = function() main_calls = main_calls + 1; error("must not call buildOutput MAIN") end,
  initEnv = function(_b, mode, ov)
    assert(mode == "CALCULATOR", "expected CALCULATOR mode")
    assert(ov.mainSocketGroup == 2 and ov.skipWeaponSetContexts == true and ov.weaponSet == 2)
    calc_calls = calc_calls + 1
    return {
      player = {
        mainSkill = {
          skillData = { triggered = nil },
          infoMessage = "Barrier Invocation is not supported yet",
          infoMessage2 = "DPS reported assuming Self-Cast",
        },
      },
    }
  end,
  perform = function(ev, skip_ehp) assert(type(ev) == "table" and skip_ehp == true) end,
}
local usp = require("unsimulated_skill_probe")
local build = {
  mainSocketGroup = 1,
  skillsTab = {
    socketGroupList = { ws1_grp, ws2_grp },
    GetSocketGroupWeaponSet = function(_s, g) return g == ws2_grp and 2 or 1 end,
  },
}
local env = {
  player = {
    activeSkillList = {
      {
        socketGroup = ws2_grp,
        triggeredBy = { grantedEffect = { id = "SupportBarrierInvocationPlayer", name = "Barrier Invocation" } },
        skillData = { energyPerCastTimeMs = 10 },
      },
      -- Orphan skill with socketGroup not in socketGroupList must NOT misprobe mainSocketGroup.
      {
        socketGroup = { enabled = true, gemList = {} },
        triggeredBy = { grantedEffect = { id = "SupportBarrierInvocationPlayer", name = "Orphan" } },
        skillData = { energyPerCastTimeMs = 10 },
      },
    },
  },
}
local hits = usp.scan_unsimulated_skills(build, env, 1)
io.stdout:write(dkjson.encode({
  main_calls = main_calls,
  calc_calls = calc_calls,
  display_effect_intact = (ws1_gem.displayEffect == saved_display_effect),
  ws2_main_active_restored = (ws2_grp.mainActiveSkill == 1),
  hit_count = #hits,
  first_gi = hits[1] and hits[1].groupIndex or nil,
}), "\\n")
`,
      );
      assert.equal(probeCheck.main_calls, 0);
      assert.equal(probeCheck.calc_calls, 1);
      assert.equal(probeCheck.display_effect_intact, true);
      assert.equal(probeCheck.ws2_main_active_restored, true);
      assert.equal(probeCheck.first_gi, 2);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
