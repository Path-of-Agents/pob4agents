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
 * Inspect the installed PoB2 engine's skill definition to determine whether statSet #1
 * still omits a given `baseFlags` key (so tests stay resilient when upstream PoB2 fixes it).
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
  const start = src.indexOf(`skills["${skillId}"]`);
  if (start < 0) {
    return false;
  }
  const slice = src.slice(start, start + 6000);
  const bfMatch = /baseFlags\s*=\s*\{([^}]*)\}/.exec(slice);
  if (bfMatch === null || bfMatch[1] === undefined) {
    return false;
  }
  return new RegExp(`\\b${flagName}\\s*=\\s*true\\b`).test(bfMatch[1]);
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
Longsword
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
      //    so upstream PoB2 fixes retire cleanly without breaking CI.
      const stormHasSpellFlag = engineSkillStatSet1HasBaseFlag(
        engineDir,
        "other.lua",
        "ByrnabasTornadoColdPlayer",
        "spell",
      );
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
      const stormRaw = await client.call("red_text_probe", {}, 20_000);
      const stormUnsim = Array.isArray(stormRaw.unsimulatedSkills)
        ? stormRaw.unsimulatedSkills
        : [];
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

      // 2. Bloodied Blade: assert dynamically against the installed engine's actual baseFlags.melee.
      const bladeHasMeleeFlag = engineSkillStatSet1HasBaseFlag(
        engineDir,
        "act_str.lua",
        "ChannelledBloodiedBladePlayer",
        "melee",
      );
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
      const bladeRaw = await client.call("red_text_probe", {}, 20_000);
      const bladeUnsim = Array.isArray(bladeRaw.unsimulatedSkills)
        ? bladeRaw.unsimulatedSkills
        : [];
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

      // 3. Non-damage utility statSets with base_deal_no_damage (Elemental Sundering Pulse & Frozen Locus Crystal)
      //    MUST emit 0 missing_base_flags false positives!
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
        await client.call(
          "import_code",
          {
            code: xmlToShareCode(makeSkillBuildXml(control.name, control.attrs, control.weapon)),
            mode: "replace",
          },
          30_000,
        );
        const ctrlRaw = await client.call("red_text_probe", {}, 20_000);
        const ctrlUnsim = Array.isArray(ctrlRaw.unsimulatedSkills) ? ctrlRaw.unsimulatedSkills : [];
        assert.equal(
          ctrlUnsim.some((u) => isRecord(u) && u.issue === "missing_base_flags"),
          false,
          `${control.name} must not trigger missing_base_flags: ${JSON.stringify(ctrlUnsim)}`,
        );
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
