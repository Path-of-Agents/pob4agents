// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createBridgeClientWorkerAdapter,
  inspectSkillGroups,
  runDeepAudit,
} from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { EnemyEleResistsContextSchema } from "@pob4agents/schema";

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

function makeOilBarrageRakiataXml(options: {
  readonly enemyIsBoss: "Pinnacle" | "Boss" | "None";
  readonly statSetIndex?: 1 | 3;
  readonly includeCurse?: boolean;
}): string {
  const gemNode =
    options.statSetIndex !== undefined
      ? `<Gem nameSpec="Oil Barrage" level="20" quality="20" enabled="true"><StatSetIndex grantedEffect="OilBarragePlayer" index="${options.statSetIndex}"/></Gem>`
      : `<Gem nameSpec="Oil Barrage" level="20" quality="20" enabled="true"/>`;
  const curseGroup = options.includeCurse
    ? `
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Elemental Weakness" level="20" quality="0" enabled="true"/>
      </Skill>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="10" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        ${gemNode}
        <Gem nameSpec="Rakiata's Flow" level="20" quality="0" enabled="true"/>
      </Skill>${curseGroup}
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Storm Fang
Voltfang Talisman
Quality: 20
Implicits: 0
Adds 60 to 120 Lightning Damage
Adds 40 to 80 Fire Damage
</Item>
    <Item id="2">Rarity: RARE
Pen Amulet
Solar Amulet
Implicits: 1
Allocates Forces of Nature
+20 to Spirit
Hits have 100% chance to treat Enemy Monster Elemental Resistance values as inverted
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Amulet" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="${options.enemyIsBoss}"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;
}

const SPELL_FORCES_OF_NATURE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" targetVersion="0_1" className="Witch" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="1" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Spark" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Rakiata's Flow" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Pen Amulet
Solar Amulet
Implicits: 1
Allocates Forces of Nature
+20 to Spirit
Hits have 100% chance to treat Enemy Monster Elemental Resistance values as inverted
</Item>
    <ItemSet id="1">
      <Slot name="Amulet" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

describe("@pob4agents/analyzer — live PoB2 engine enemy resist, inversion & statSet verification", () => {
  const engineDir = resolveLiveEngineDir();

  it("probes real Oil Barrage + Rakiata's Flow + Forces of Nature across Pinnacle/Boss/None, Elemental Weakness curse, StatSets, and Spell pen control", {
    skip:
      engineDir.length === 0
        ? "Set POB2_ENGINE_DIR to a valid local PoB2 engine checkout to run live engine verification"
        : false,
    timeout: 120_000,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-rakiata-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      luaDir: assets.luaDir,
      slotName: "live_rakiata_audit",
      startupTimeoutMs: 45_000,
    });
    const started = await client.start();
    assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
    const worker = createBridgeClientWorkerAdapter(client, { engineDir });

    try {
      // 1. Pinnacle: Oil Barrage (Q20, default StatSet #1 Base) + Rakiata's Flow + Forces of Nature (15% Attack Pen).
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(makeOilBarrageRakiataXml({ enemyIsBoss: "Pinnacle" })),
          mode: "replace",
        },
        30_000,
      );
      const pinnacleAudit = await runDeepAudit(worker, { engineDir });
      assert.ok(pinnacleAudit.enemyEleResists !== undefined);
      const pinRes = EnemyEleResistsContextSchema.parse(pinnacleAudit.enemyEleResists);
      assert.equal(pinRes.enemyIsBoss, "Pinnacle");
      assert.equal(pinRes.exposureEffectOnSelf, 0.5);
      assert.equal(pinRes.hitsInvertEleResChance, 1);
      assert.equal(pinRes.hasInversion, true);
      assert.equal(pinRes.elementalPenetration, 15);
      assert.equal(pinRes.penetration.Lightning, 15);
      assert.equal(pinRes.hasHitDamage, true);
      assert.equal(pinRes.hasElementalDamage, true);
      assert.equal(pinRes.elements.Lightning.baseResist, 50);
      // PoE2 0.5.5 Oil Barrage base exposure = 20% (+5% Q20 = 25 -> floor(25*0.5)=12);
      // PoE2 1.0 Oil Barrage base exposure = 30% (+5% Q20 = 35 -> floor(35*0.5)=17).
      const rawOilExp = pinRes.elements.Lightning.rawExposureMagnitude;
      assert.ok(
        rawOilExp === 25 || rawOilExp === 35,
        `unexpected Oil Barrage raw exposure: ${rawOilExp}`,
      );
      const bossOilExp = Math.floor(rawOilExp * 0.5);
      assert.equal(pinRes.elements.Lightning.exposureMagnitude, bossOilExp);
      assert.equal(pinRes.elements.Lightning.preInversionResist, 50 - bossOilExp);
      assert.equal(pinRes.elements.Lightning.effectiveResist, -(50 - bossOilExp));
      assert.equal(pinRes.activeExposureSources.includes("Oil Barrage"), true);

      // Verify all 4 audit findings + suppressed Oil Barrage Q20->Q30 breakpoint!
      const pinCats = new Set(pinnacleAudit.findings.map((f) => f.category));
      assert.equal(pinCats.has("rakiata_exposure_anti_synergy"), true);
      assert.equal(pinCats.has("rakiata_wasted_penetration"), true);
      assert.equal(pinCats.has("panel_inversion_warning"), true);
      assert.equal(pinCats.has("rakiata_negative_quality_synergy"), true);
      assert.equal(
        pinnacleAudit.qualityBreakpoints.breakpoints.some((b) => b.gemName === "Oil Barrage"),
        false,
        "Oil Barrage positive Q20->Q30 upgrade must be suppressed under Rakiata",
      );
      assert.equal(
        pinnacleAudit.qualityBreakpoints.negativeSynergies?.some(
          (n) => n.gemName === "Oil Barrage",
        ),
        true,
      );

      // Verify StatSet #1 Base visibility on default Oil Barrage.
      const skillsBase = await inspectSkillGroups(worker, { engineDir });
      const oilBase = skillsBase.activeSkillDetails.find((d) => d.name === "Oil Barrage");
      assert.ok(oilBase !== undefined);
      assert.equal(oilBase.statSetIndex, 1);
      assert.equal(oilBase.statSetLabel, "Base");
      assert.equal(oilBase.statSetCount, 3);
      assert.equal(oilBase.availableStatSets?.length, 3);
      assert.equal(oilBase.availableStatSets?.[2]?.label, "Empowered");

      // 2. Map Boss (30% base res, -12% Expo -> 18% pre -> -18% eff) + StatSet #3 Empowered + Elemental Weakness curse.
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeOilBarrageRakiataXml({
              enemyIsBoss: "Boss",
              statSetIndex: 3,
              includeCurse: true,
            }),
          ),
          mode: "replace",
        },
        30_000,
      );
      const bossAudit = await runDeepAudit(worker, { engineDir });
      const bossRes = EnemyEleResistsContextSchema.parse(bossAudit.enemyEleResists);
      assert.equal(bossRes.enemyIsBoss, "Boss");
      assert.equal(bossRes.exposureEffectOnSelf, 0.5);
      assert.equal(bossRes.elements.Lightning.baseResist, 30);
      assert.equal(bossRes.elements.Lightning.exposureMagnitude, bossOilExp);
      assert.ok(bossRes.elements.Lightning.curseReduction > 0);
      assert.equal(bossRes.activeCurseSources.includes("Elemental Weakness"), true);
      assert.equal(
        bossRes.elements.Lightning.preInversionResist,
        30 - bossOilExp - bossRes.elements.Lightning.curseReduction,
      );

      const skillsEmpowered = await inspectSkillGroups(worker, { engineDir });
      const oilEmp = skillsEmpowered.activeSkillDetails.find((d) => d.name === "Oil Barrage");
      assert.ok(oilEmp !== undefined);
      assert.equal(oilEmp.statSetIndex, 3);
      assert.equal(oilEmp.statSetLabel, "Empowered");
      // Single-statSet skill Elemental Weakness omits redundant statSetIndex/statSetCount metadata.
      const curseDetail = skillsEmpowered.activeSkillDetails.find(
        (d) => d.name === "Elemental Weakness",
      );
      assert.ok(curseDetail !== undefined);
      assert.equal(curseDetail.statSetIndex, undefined);
      assert.equal(curseDetail.statSetCount, undefined);

      // 3. Mapping (enemyIsBoss = None): 0% base res, ExposureEffectOnSelf = 1.0, full -25% Exposure -> -25% pre -> +25% eff!
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(makeOilBarrageRakiataXml({ enemyIsBoss: "None" })),
          mode: "replace",
        },
        30_000,
      );
      const noneAudit = await runDeepAudit(worker, { engineDir });
      const noneRes = EnemyEleResistsContextSchema.parse(noneAudit.enemyEleResists);
      assert.equal(noneRes.enemyIsBoss, "None");
      assert.equal(noneRes.exposureEffectOnSelf, 1);
      assert.equal(noneRes.elements.Lightning.baseResist, 0);
      assert.equal(noneRes.elements.Lightning.exposureMagnitude, rawOilExp);
      assert.equal(noneRes.elements.Lightning.preInversionResist, -rawOilExp);
      // -(-rawOilExp) = +rawOilExp -> calcPen(rawOilExp) with 15% Forces of Nature pen = rawOilExp - 15 effective enemy resist!
      assert.equal(noneRes.elements.Lightning.effectiveResist, rawOilExp - 15);
      const noneExpFinding = noneAudit.findings.find(
        (f) => f.category === "rakiata_exposure_anti_synergy",
      );
      assert.ok(noneExpFinding !== undefined);
      assert.equal(noneExpFinding.severity, "critical");

      // 4. Spell control: Forces of Nature (Attack Pen) MUST report 0% penetration on Spark (Spell).
      await client.call(
        "import_code",
        { code: xmlToShareCode(SPELL_FORCES_OF_NATURE_XML), mode: "replace" },
        30_000,
      );
      const spellAudit = await runDeepAudit(worker, { engineDir });
      const spellRes = EnemyEleResistsContextSchema.parse(spellAudit.enemyEleResists);
      assert.equal(spellRes.hitsInvertEleResChance, 1);
      assert.equal(spellRes.elementalPenetration, 0);
      assert.equal(spellRes.penetration.Lightning, 0);
      assert.equal(
        spellAudit.findings.some((f) => f.category === "rakiata_wasted_penetration"),
        false,
        "Attack-only Forces of Nature penetration must NOT falsely fire on Spell skill Spark",
      );
      // Multi-statSet Spell skill Spark (Base vs Cold-Infused) reports its active statSet cleanly.
      const sparkSkills = await inspectSkillGroups(worker, { engineDir });
      const sparkDetail = sparkSkills.activeSkillDetails.find((d) => d.name === "Spark");
      assert.ok(sparkDetail !== undefined);
      assert.equal(sparkDetail.statSetIndex, 1);
      assert.equal(sparkDetail.statSetLabel, "Base");
      assert.equal(sparkDetail.statSetCount, 2);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
