// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createBridgeClientWorkerAdapter,
  ensureSlotRedTextGate,
  inspectBuildConfig,
  inspectSkillGroups,
  probeAndTriageRedText,
  rankBuildSupports,
  runAblate,
  runWhatIf,
} from "@pob4agents/analyzer";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

/**
 * Inspect only the target skill's `statSets[1].baseFlags` block (bounded strictly to that
 * skill's block and first statSet, never slicing arbitrarily into neighboring skills).
 */
function engineSkillStatSet1HasBaseFlag(
  engineDir: string,
  relSkillFile: string,
  skillId: string,
  flagName: string,
): boolean {
  const fullPath = path.join(engineDir, "PoE2", "Data", "Skills", relSkillFile);
  if (!fs.existsSync(fullPath)) {
    return false;
  }
  const src = fs.readFileSync(fullPath, "utf8");
  const marker = `skills["${skillId}"]`;
  const start = src.indexOf(marker);
  if (start < 0) {
    return false;
  }
  const nextSkillIdx = src.indexOf('\nskills["', start + marker.length);
  const skillBlock = nextSkillIdx > start ? src.slice(start, nextSkillIdx) : src.slice(start);
  const statSetsIdx = skillBlock.indexOf("statSets = {");
  if (statSetsIdx < 0) {
    return false;
  }
  const statSet1Idx = skillBlock.indexOf("[1] = {", statSetsIdx);
  if (statSet1Idx < 0) {
    return false;
  }
  const statSet2Idx = skillBlock.indexOf("\t\t[2] = {", statSet1Idx);
  const statSet1Block =
    statSet2Idx > statSet1Idx
      ? skillBlock.slice(statSet1Idx, statSet2Idx)
      : skillBlock.slice(statSet1Idx);
  const bfMatch = /baseFlags\s*=\s*\{([^}]*)\}/.exec(statSet1Block);
  if (bfMatch === null || bfMatch[1] === undefined) {
    return false;
  }
  return new RegExp(`\\b${flagName}\\s*=\\s*true\\b`).test(bfMatch[1]);
}

/**
 * Check whether the installed engine's `Modules/CalcActiveSkill.lua` dynamically derives
 * `skillFlags.<flagName>` from `SkillType` (e.g. PoB2 v0.27.0+ fallback for empty baseFlags).
 */
function engineCalcActiveSkillDerivesFlag(engineDir: string, flagName: string): boolean {
  const calcPath = path.join(engineDir, "PoE2", "Modules", "CalcActiveSkill.lua");
  if (!fs.existsSync(calcPath)) {
    return false;
  }
  const src = fs.readFileSync(calcPath, "utf8");
  const cap = flagName.charAt(0).toUpperCase() + flagName.slice(1);
  return (
    new RegExp(`skillFlags\\.${flagName}\\s*=[^\\n]*SkillType\\.${cap}\\b`).test(src) ||
    new RegExp(`SkillType\\.${cap}\\b[\\s\\S]{0,160}skillFlags\\.${flagName}\\s*=\\s*true`).test(
      src,
    )
  );
}

function hasEnabledGem(
  skillsRes: Awaited<ReturnType<typeof inspectSkillGroups>>,
  gemName: string,
): boolean {
  const firstGroup = skillsRes.groups[0];
  if (!isRecord(firstGroup) || !Array.isArray(firstGroup.gems)) {
    return false;
  }
  return firstGroup.gems.some((g) => isRecord(g) && g.name === gemName && g.enabled === true);
}

async function assertCleanBaseFlagsControl(
  client: BridgeClient,
  worker: ReturnType<typeof createBridgeClientWorkerAdapter>,
  control: { readonly name: string; readonly attrs: string; readonly weapon: string },
): Promise<void> {
  await client.call(
    "import_code",
    {
      code: xmlToShareCode(makeSkillBuildXml(control.name, control.attrs, control.weapon)),
      mode: "replace",
    },
    30_000,
  );
  const ctrlSkills = await inspectSkillGroups(worker);
  assert.ok(
    hasEnabledGem(ctrlSkills, control.name),
    `${control.name} must be loaded and enabled before asserting 0 missing_base_flags`,
  );
  const ctrlRaw = await client.call("red_text_probe", {}, 20_000);
  assert.ok(
    Array.isArray(ctrlRaw.unsimulatedSkills),
    `${control.name} red_text_probe must return an unsimulatedSkills array`,
  );
  assert.equal(
    ctrlRaw.unsimulatedSkills.some((u) => isRecord(u) && u.issue === "missing_base_flags"),
    false,
    `${control.name} must not trigger missing_base_flags: ${JSON.stringify(ctrlRaw.unsimulatedSkills)}`,
  );
}

function makeSkillBuildXml(skillName: string, extraAttrs = "", extraWeapon = ""): string {
  const itemBlock =
    extraWeapon.length > 0
      ? `
    <Item id="1">${extraWeapon}</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>`
      : `<ItemSet id="1"/>`;
  const attrStr = extraAttrs.length > 0 ? ` ${extraAttrs}` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Witch" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="1" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="${skillName}"${attrStr} level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">${itemBlock}</Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
      <Input name="enemyLightningResist" number="50"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;
}

const SWORD_ITEM = `Rarity: RARE
Test Blade
Broadsword
Quality: 20
Implicits: 0
Adds 40 to 80 Physical Damage
`;

const SPEAR_ITEM = `Rarity: RARE
Test Spear
Winged Spear
Quality: 20
Implicits: 0
Adds 40 to 80 Physical Damage
`;

const QUARTERSTAFF_ITEM = `Rarity: RARE
Test Quarterstaff
Gothic Quarterstaff
Quality: 20
Implicits: 0
Adds 40 to 80 Cold Damage
`;

describe("@pob4agents/analyzer — live PoB2 baseFlags probe & zero-residue shadow config", () => {
  const engineDir = resolveLiveEngineDir();

  it("matches upstream baseFlags status on Storm Caster / Bloodied Blade and stays silent on base_deal_no_damage (Elemental Sundering, Frozen Locus) & Spark", {
    skip:
      engineDir.length === 0
        ? "Set POB2_ENGINE_DIR to a valid local PoB2 engine checkout to run live engine verification"
        : false,
    timeout: 120_000,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-baseflags-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      luaDir: assets.luaDir,
      slotName: "live_baseflags",
      startupTimeoutMs: 45_000,
    });
    const started = await client.start();
    assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
    const worker = createBridgeClientWorkerAdapter(client, { engineDir });

    try {
      // 1. Storm Caster: assert dynamically against the installed engine's actual baseFlags.spell
      //    and CalcActiveSkill dynamic derivation so upstream PoB2 fixes retire cleanly.
      const stormHasSpellFlag =
        engineSkillStatSet1HasBaseFlag(
          engineDir,
          "other.lua",
          "ByrnabasTornadoColdPlayer",
          "spell",
        ) || engineCalcActiveSkillDerivesFlag(engineDir, "spell");
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeSkillBuildXml(
              "Storm Caster",
              'gemId="Metadata/Items/Gems/SkillGemByrnabasTornadoCold" variantId="ByrnabasTornadoCold" skillId="ByrnabasTornadoColdPlayer"',
            ),
          ),
          mode: "replace",
        },
        30_000,
      );
      const stormSkills = await inspectSkillGroups(worker);
      assert.ok(
        hasEnabledGem(stormSkills, "Storm Caster"),
        "Storm Caster must be loaded and enabled",
      );
      const stormRaw = await client.call("red_text_probe", {}, 20_000);
      assert.ok(Array.isArray(stormRaw.unsimulatedSkills));
      const stormUnsim = stormRaw.unsimulatedSkills;
      const stormMissing = stormUnsim.find((u) => isRecord(u) && u.issue === "missing_base_flags");
      if (!stormHasSpellFlag) {
        assert.ok(
          isRecord(stormMissing),
          `Expected missing_base_flags for Storm Caster, got: ${JSON.stringify(stormUnsim)}`,
        );
        assert.equal(stormMissing.severity, "core");
        assert.ok(
          Array.isArray(stormMissing.missingBaseFlags) &&
            stormMissing.missingBaseFlags.includes("spell"),
        );
        const stormTriage = await probeAndTriageRedText(worker);
        const stormGate = await ensureSlotRedTextGate({ rev: 1 }, worker);
        assert.equal(stormGate.required, true);
        assert.ok(
          stormTriage.audit.coreSuspects.some(
            (s) => s.line.includes("baseFlags") && s.line.includes("spell"),
          ),
        );
      } else {
        assert.equal(
          isRecord(stormMissing) &&
            Array.isArray(stormMissing.missingBaseFlags) &&
            stormMissing.missingBaseFlags.includes("spell"),
          false,
        );
      }

      // 2. Bloodied Blade (with real PoE2 Broadsword base): assert dynamically against the
      //    installed engine's statSets[1].baseFlags.melee and CalcActiveSkill dynamic derivation.
      const bladeHasMeleeFlag =
        engineSkillStatSet1HasBaseFlag(
          engineDir,
          "act_str.lua",
          "ChannelledBloodiedBladePlayer",
          "melee",
        ) || engineCalcActiveSkillDerivesFlag(engineDir, "melee");
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeSkillBuildXml(
              "Bloodied Blade",
              'gemId="Metadata/Items/Gems/SkillGemBloodiedBlade" variantId="BloodiedBlade" skillId="ChannelledBloodiedBladePlayer"',
              SWORD_ITEM,
            ),
          ),
          mode: "replace",
        },
        30_000,
      );
      const bladeSkills = await inspectSkillGroups(worker);
      assert.ok(
        hasEnabledGem(bladeSkills, "Bloodied Blade"),
        "Bloodied Blade must be loaded and enabled",
      );
      const bladeRaw = await client.call("red_text_probe", {}, 20_000);
      assert.ok(Array.isArray(bladeRaw.unsimulatedSkills));
      const bladeUnsim = bladeRaw.unsimulatedSkills;
      const bladeMissing = bladeUnsim.find((u) => isRecord(u) && u.issue === "missing_base_flags");
      if (!bladeHasMeleeFlag) {
        assert.ok(
          isRecord(bladeMissing),
          `Expected missing_base_flags for Bloodied Blade, got: ${JSON.stringify(bladeUnsim)}`,
        );
        assert.equal(bladeMissing.severity, "core");
        assert.ok(
          Array.isArray(bladeMissing.missingBaseFlags) &&
            bladeMissing.missingBaseFlags.includes("melee"),
        );
      } else {
        assert.equal(
          isRecord(bladeMissing) &&
            Array.isArray(bladeMissing.missingBaseFlags) &&
            bladeMissing.missingBaseFlags.includes("melee"),
          false,
        );
      }

      // 3. Non-damage utility statSets with base_deal_no_damage (Elemental Sundering Pulse &
      //    Frozen Locus Crystal) and healthy Spark MUST load cleanly and emit 0 missing_base_flags.
      for (const control of [
        {
          name: "Elemental Sundering",
          attrs:
            'gemId="Metadata/Items/Gems/SkillGemElementalSundering" variantId="ElementalSundering" skillId="ElementalSunderingPlayer"',
          weapon: SPEAR_ITEM,
        },
        {
          name: "Frozen Locus",
          attrs:
            'gemId="Metadata/Items/Gems/SkillGemFrozenLocus" variantId="FrozenLocus" skillId="FrozenLocusPlayer"',
          weapon: QUARTERSTAFF_ITEM,
        },
        {
          name: "Spark",
          attrs: "",
          weapon: "",
        },
      ] as const) {
        await assertCleanBaseFlagsControl(client, worker, control);
      }
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("applies shadow --config overrides in skills supports / ablate and what-if --set with zero slot residue", {
    skip:
      engineDir.length === 0
        ? "Set POB2_ENGINE_DIR to a valid local PoB2 engine checkout to run live engine verification"
        : false,
    timeout: 120_000,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-shadow-cfg-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      luaDir: assets.luaDir,
      slotName: "live_shadow_cfg",
      startupTimeoutMs: 45_000,
    });
    const started = await client.start();
    assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
    const worker = createBridgeClientWorkerAdapter(client, { engineDir });

    try {
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeSkillBuildXml("Spark")), mode: "replace" },
        30_000,
      );
      const cfgBefore = await inspectBuildConfig(worker);
      assert.equal(cfgBefore.vars.enemyLightningResist, 50);

      // 1. what-if config with configVars (--set) changes DPS on zero lightning resist and enriches before/after.
      const whatIfRes = await runWhatIf(worker, {
        configVars: { enemyLightningResist: 0, enemyDistance: 1 },
      });
      assert.equal(whatIfRes.ok, true);
      assert.ok(whatIfRes.after.primaryDps > whatIfRes.before.primaryDps);
      assert.equal(typeof whatIfRes.before.mana, "number");
      assert.equal(typeof whatIfRes.after.mana, "number");
      assert.equal(typeof whatIfRes.before.spiritUnreserved, "number");
      assert.ok(whatIfRes.before.offence !== undefined);
      assert.equal(typeof whatIfRes.before.offence.averageDamage, "number");
      assert.equal(typeof whatIfRes.before.offence.speed, "number");

      // Source slot remains completely untouched!
      const cfgAfterWhatIf = await inspectBuildConfig(worker);
      assert.equal(cfgAfterWhatIf.vars.enemyLightningResist, 50);

      // 2. skills supports with shadow configOverrides raises baseline DPS cleanly and restores to 50 resist.
      const baseSup = await rankBuildSupports(worker, { top: 3, maxCandidates: 5 });
      const shadowSup = await rankBuildSupports(worker, {
        top: 3,
        maxCandidates: 5,
        configOverrides: { enemyLightningResist: 0 },
      });
      assert.equal(shadowSup.verified, true);
      assert.deepEqual(shadowSup.shadowConfig, { enemyLightningResist: 0 });
      assert.ok(shadowSup.baseline.dps > baseSup.baseline.dps);

      const cfgAfterSup = await inspectBuildConfig(worker);
      assert.equal(cfgAfterSup.vars.enemyLightningResist, 50);

      // 3. ablate --kind config with shadow configOverrides skips enums cleanly and restores source slot.
      const ablateRes = await runAblate(worker, {
        kind: "config",
        top: 5,
        configOverrides: { enemyLightningResist: 0 },
      });
      assert.equal(ablateRes.ok, true);
      assert.deepEqual(ablateRes.shadowConfig, { enemyLightningResist: 0 });
      assert.equal(ablateRes.skipped, 0);

      const cfgAfterAblate = await inspectBuildConfig(worker);
      assert.equal(cfgAfterAblate.vars.enemyLightningResist, 50);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
