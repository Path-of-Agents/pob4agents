// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  APP_DIR_NAME,
  AppError,
  isRecord,
  isUnknownArray,
  readStringOr,
  xmlToShareCode,
} from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { createBridgeClientWorkerAdapter, rankBuildSupports, whatIfSkill } from "../src/index.js";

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

function makeCiAndFullDpsBuildXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="2"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1" slot="Amulet" source="Item:1:Storm Conduit, Jade Amulet">
        <Gem nameSpec="Lightning Bolt" skillId="LightningBoltPlayer" level="10" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1" slot="Weapon 1" source="Item:2:Ember Pillar, Ashen Staff">
        <Gem nameSpec="Firebolt" skillId="FireboltPlayer" level="10" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" mainActiveSkill="1" label="ManualSpark">
        <Gem nameSpec="Spark" gemId="Metadata/Items/Gems/SkillGemSpark" variantId="Spark" skillId="SparkPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Storm Conduit
Jade Amulet
Implicits: 1
Grants Skill: Level 10 Lightning Bolt
+20 to maximum Energy Shield
    </Item>
    <Item id="2">
Rarity: RARE
Ember Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 10 Firebolt
+20 to Intelligence
    </Item>
    <Item id="3">
Rarity: RARE
Aegis Shell
Vile Robe
Implicits: 0
+250 to maximum Energy Shield
+25% to Fire Resistance
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Amulet" itemId="1"/>
      <Slot name="Weapon 1" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="customMods" string="Maximum Life becomes 1, Immune to Chaos Damage"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;
}

const UPGRADED_ASHEN_STAFF_RAW = `Rarity: RARE
Inferno Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 15 Firebolt
+40 to Intelligence
50% increased Spell Damage`;

const GELID_STAFF_RAW = `Rarity: RARE
Frost Pillar
Gelid Staff
Implicits: 1
Grants Skill: Level 12 Freezing Shards
+40 to Intelligence`;

const LIVE_ENGINE_DIR = resolveLiveEngineDir();
const POB_COLOR_RE = /\^x[0-9a-fA-F]{6}|\^[0-9]/;

describe("live PoB2 Lua precision kernels (CI chaosImmune, FullDPS scope, trade carry, color strip, set_gem guard)", () => {
  it("preserves CI chaosImmune semantics, multi-FullDPS scope, trade granted-skill carry/drop, clean node_power, and item-granted set_gem guard", {
    skip: LIVE_ENGINE_DIR.length === 0,
    timeout: 120_000,
  }, async () => {
    const assets = locatePoe2Assets();
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lua-precision-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      luaDir: assets.luaDir,
      runtimeDir: tmpRuntime,
      slotName: "live_lua_precision",
      startupTimeoutMs: 45_000,
    });
    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true, startRes.ok ? undefined : startRes.error.message);

      const code = xmlToShareCode(makeCiAndFullDpsBuildXml());
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });

      // 1. CI chaosMaxHit = nil + chaosImmune = true across deep_audit_probe, dehydration, envelope
      const probe = await worker.call("deep_audit_probe", {}, 30_000);
      const esCi = isRecord(probe.esChaosCi) ? probe.esChaosCi : {};
      const defl = isRecord(probe.deflection) ? probe.deflection : {};
      assert.equal(esCi.isCI, true, "expected Chaos Inoculation detected in deep_audit_probe");
      assert.equal(esCi.chaosImmune, true, "expected esChaosCi.chaosImmune=true");
      assert.equal(defl.chaosImmune, true, "expected deflection.chaosImmune=true");
      assert.equal(defl.rawChaosMaxHit, undefined, "CI must omit numeric rawChaosMaxHit (not 0)");

      const dehy = await worker.call("eval_honest_dehydration", {}, 30_000);
      const dehySc = isRecord(dehy.scenarios) ? dehy.scenarios : {};
      const pinSc = isRecord(dehySc.PinnacleSustained) ? dehySc.PinnacleSustained : {};
      assert.equal(pinSc.chaosImmune, true, "expected PinnacleSustained.chaosImmune=true");
      assert.equal(pinSc.chaosMaxHit, undefined, "CI scenario must omit chaosMaxHit (not 0)");

      const envReq = await client.request({
        id: "ci_envelope_check",
        method: "eval_scenario_envelope",
        params: {},
        timeoutMs: 30_000,
      });
      assert.equal(envReq.ok, true);
      const envRes = envReq.ok && isRecord(envReq.value.result) ? envReq.value.result : {};
      const envSc = isRecord(envRes.scenarios) ? envRes.scenarios : {};
      const envPin = isRecord(envSc.PinnacleSustained) ? envSc.PinnacleSustained : {};
      assert.equal(
        envPin.chaosImmune,
        true,
        "expected envelope PinnacleSustained.chaosImmune=true",
      );
      assert.equal(envPin.chaosMaxHit, undefined, "CI envelope must omit chaosMaxHit (not 0)");

      // 2. Multi-FullDPS scope reporting & warning in rankBuildSupports
      const supRes = await rankBuildSupports(worker, { group: 2, top: 5, maxCandidates: 12 });
      assert.equal(
        supRes.verified,
        true,
        `expected zero restore drift: ${supRes.drift.join("; ")}`,
      );
      assert.ok(
        (supRes.fullDpsGroupCount ?? 0) >= 2,
        `expected >=2 FullDPS groups, got ${String(supRes.fullDpsGroupCount)}`,
      );
      assert.equal(supRes.fullDpsScope, "global_multi_group");
      assert.ok(
        supRes.warnings.some((w) => w.includes("Global FullDPS scope")),
        `expected Global FullDPS scope warning, got: ${supRes.warnings.join(" | ")}`,
      );

      // 3. trade_eval_items granted skill carry (same skill upgrade) + drop (skill loss)
      const tradeRes = await worker.call(
        "trade_eval_items",
        {
          slotName: "Weapon 1",
          items: [
            { id: "upgrade_firebolt", itemText: UPGRADED_ASHEN_STAFF_RAW },
            { id: "swap_to_gelid", itemText: GELID_STAFF_RAW },
          ],
        },
        30_000,
      );
      const rows = isUnknownArray(tradeRes.results)
        ? tradeRes.results.filter((r): r is Record<string, unknown> => isRecord(r))
        : [];
      assert.equal(rows.length, 2);
      const upRow = rows.find((r) => r.id === "upgrade_firebolt");
      const dropRow = rows.find((r) => r.id === "swap_to_gelid");
      assert.ok(upRow !== undefined && upRow.valid === true);
      assert.ok(dropRow !== undefined && dropRow.valid === true);
      assert.ok(
        isUnknownArray(upRow.carriedGrantedSkills) && upRow.carriedGrantedSkills.length >= 1,
        `expected carriedGrantedSkills on upgraded staff: ${JSON.stringify(upRow)}`,
      );
      assert.ok(
        isUnknownArray(dropRow.droppedGrantedSkills) && dropRow.droppedGrantedSkills.length >= 1,
        `expected droppedGrantedSkills when replacing Firebolt staff with Gelid staff: ${JSON.stringify(dropRow)}`,
      );

      // 4. node_power strips PoB2 ^xRRGGBB / ^7 escape codes
      const npRes = await worker.call("node_power", { maxDepth: 2 }, 30_000);
      const npRows = isUnknownArray(npRes.report)
        ? npRes.report.filter((r): r is Record<string, unknown> => isRecord(r))
        : [];
      assert.ok(npRows.length > 0, "expected live node_power rows");
      for (const row of npRows.slice(0, 20)) {
        for (const k of ["name", "powerStr", "pathPowerStr"] as const) {
          const val = readStringOr(row, k);
          assert.equal(POB_COLOR_RE.test(val), false, `unexpected PoB color code in ${k}: ${val}`);
        }
      }

      // 5. set_gem rejects level/quality mutations on item-granted skill, while enabled toggle succeeds
      await assert.rejects(
        () =>
          whatIfSkill(worker, {
            gemGroup: 2,
            gemIndex: 1,
            gemLevel: 20,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.message.includes("item-granted skill"),
      );
      const toggleRes = await whatIfSkill(worker, {
        gemGroup: 2,
        gemIndex: 1,
        gemEnabled: false,
      });
      assert.equal(toggleRes.verified, true);
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(tmpRuntime, { recursive: true, force: true });
    }
  });
});
