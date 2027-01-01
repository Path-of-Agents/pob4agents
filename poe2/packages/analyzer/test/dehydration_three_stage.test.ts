// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, readOptionalNumber, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import type { DiagnoseFinding } from "@pob4agents/schema";
import { appendCoreProbeFindings } from "../src/audit/deep_audit_findings.js";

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

function makeBuildXml(configInputs: string, extraBowMod = ""): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 40 to 80 Lightning Damage${extraBowMod.length > 0 ? `\n${extraBowMod}` : ""}
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      ${configInputs}
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;
}

describe("Three-stage dehydration slicing (Condition Dependency vs Scenario Delta)", () => {
  it("reports neutral condition-dependency and scenario-delta decomposition without judgmental wording", () => {
    const findings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {},
      {
        dpsInflationRatio: 2.0,
        ehpInflationRatio: 1.2,
        conditionDependencyDpsRatio: 1.25,
        conditionDependencyEhpRatio: 1.2,
        scenarioDeltaDpsRatio: 1.6,
        scenarioDeltaEhpRatio: 1.0,
        scenarios: {
          asLoaded: { dps: 200_000, totalEhp: 24_000 },
          SameEnemySustained: { dps: 160_000, totalEhp: 20_000 },
          PinnacleSustained: { dps: 100_000, totalEhp: 20_000 },
        },
      },
      findings,
      200_000,
    );

    const panel = findings.find((f) => f.category === "panel_inflation");
    assert.ok(panel !== undefined);
    assert.ok(panel.message.includes("条件依赖/Condition: 1.25x DPS"));
    assert.ok(panel.message.includes("场景差/Scenario: 1.6x DPS"));
    assert.equal(panel.message.includes("造假率"), false);
    assert.equal(panel.message.includes("水分率"), false);
    assert.equal(panel.message.includes("inflated"), false);

    const details = isRecord(panel.details) ? panel.details : {};
    assert.equal(details.conditionDependencyDpsRatio, 1.25);
    assert.equal(details.scenarioDeltaDpsRatio, 1.6);
    assert.equal(details.sameEnemySustainedDps, 160_000);
  });

  it("separates condition dependency from Pinnacle scenario switch on live PoB2 engine with zero config mutation leak", {
    skip: resolveLiveEngineDir().length === 0,
  }, async () => {
    const engineDir = resolveLiveEngineDir();
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dehyd-3stage-"));
    const client = new BridgeClient({ engineDir, runtimeDir, slotName: "dehyd-3stage" });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      // 1. Clean Mapping build (enemyIsBoss="None", no conditional bloat):
      //    Stage 1 == Stage 2 (conditionDependency ~= 1.0), Stage 2 > Stage 3 (scenarioDelta > 1.0 because Pinnacle has 50% ele res).
      const mappingXml = makeBuildXml('<Input name="enemyIsBoss" string="None"/>');
      await client.call(
        "import_code",
        { code: xmlToShareCode(mappingXml), mode: "replace" },
        30_000,
      );
      const beforeMap = await client.call("get_stats", {}, 15_000);
      const mapRes = await client.call("eval_honest_dehydration", {}, 45_000);
      const afterMap = await client.call("get_stats", {}, 15_000);

      const mapSc = isRecord(mapRes.scenarios) ? mapRes.scenarios : {};
      const mapS1 = isRecord(mapSc.asLoaded) ? mapSc.asLoaded : {};
      const mapS2 = isRecord(mapSc.SameEnemySustained) ? mapSc.SameEnemySustained : {};
      const mapS3 = isRecord(mapSc.PinnacleSustained) ? mapSc.PinnacleSustained : {};
      assert.ok((readOptionalNumber(mapS1, "dps") ?? 0) > 0);
      assert.ok((readOptionalNumber(mapS2, "dps") ?? 0) > 0);
      assert.ok((readOptionalNumber(mapS3, "dps") ?? 0) > 0);
      assert.equal(readOptionalNumber(mapRes, "conditionDependencyDpsRatio"), 1);
      assert.ok(
        (readOptionalNumber(mapRes, "scenarioDeltaDpsRatio") ?? 0) > 1.2,
        `expected Mapping->Pinnacle scenario delta > 1.2, got ${String(mapRes.scenarioDeltaDpsRatio)}`,
      );
      assert.equal(
        afterMap.CombinedDPS,
        beforeMap.CombinedDPS,
        "zero config leak after dehydration",
      );

      // 2. Pinnacle build with real PoE2 on-kill conditional mod + conditionKilledRecently=true:
      //    Stage 1 > Stage 2 (conditionDependency > 1.2), Stage 2 == Stage 3 (scenarioDelta == 1.0).
      const pinBuffedXml = makeBuildXml(
        [
          '<Input name="enemyIsBoss" string="Pinnacle"/>',
          '<Input name="conditionKilledRecently" boolean="true"/>',
        ].join("\n"),
        "80% increased Damage if you've Killed Recently",
      );
      await client.call(
        "import_code",
        { code: xmlToShareCode(pinBuffedXml), mode: "replace" },
        30_000,
      );
      const beforePin = await client.call("get_stats", {}, 15_000);
      const pinRes = await client.call("eval_honest_dehydration", {}, 45_000);
      const afterPin = await client.call("get_stats", {}, 15_000);

      assert.ok(
        (readOptionalNumber(pinRes, "conditionDependencyDpsRatio") ?? 0) > 1.2,
        `expected Pinnacle buffed condition dependency > 1.2, got ${String(pinRes.conditionDependencyDpsRatio)}`,
      );
      assert.equal(readOptionalNumber(pinRes, "scenarioDeltaDpsRatio"), 1);
      assert.equal(
        afterPin.CombinedDPS,
        beforePin.CombinedDPS,
        "zero config leak on Pinnacle build",
      );
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
