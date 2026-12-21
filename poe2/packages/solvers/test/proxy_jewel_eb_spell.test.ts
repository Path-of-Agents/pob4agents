// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPoe2ProxyJewelTemplate,
  inferPoe2BuildProfile,
  type Poe2BuildProfile,
} from "../src/tree/proxy_jewel.js";

describe("proxy_jewel pure Spell / Eldritch Battery / Mind over Matter profile inference", () => {
  it("selects Sapphire proxy with Mana Regen + Spell mods for EB+MoM Spell builds with ES=0 and broken baseFlags (Storm Caster)", () => {
    const profile = inferPoe2BuildProfile({
      baseStats: {
        Life: 1800,
        EnergyShield: 0,
        Mana: 4500,
        Evasion: 900,
        Armour: 200,
        EffectiveBlockChance: 0,
        CritChance: 42,
        Speed: 3.1,
        AverageDamage: 24000,
      },
      allocatedKeystones: ["Eldritch Battery", "Mind over Matter"],
      skillHints: {
        skillTypes: ["Spell", "Area", "Damage", "Cold"],
        isSpell: true,
        isAttack: false,
        primaryDamageType: "cold",
      },
    });

    assert.equal(profile.isSpell, true);
    assert.equal(profile.isAttack, false);
    assert.equal(profile.hasEldritchBattery, true);
    assert.equal(profile.hasMindOverMatter, true);
    assert.equal(profile.isManaPrimary, true);
    assert.equal(profile.isEsPrimary, false);
    assert.equal(profile.isEvasionPrimary, false);

    const template = buildPoe2ProxyJewelTemplate(profile);
    assert.equal(template.jewelBase, "Sapphire");
    assert.ok(template.modLines.includes("10% increased Mana Regeneration Rate"));
    assert.ok(template.modLines.some((m) => /Spell Damage/i.test(m)));
    assert.equal(
      template.modLines.some((m) => /Attack Damage|Attack Speed/i.test(m)),
      false,
    );
  });

  it("infers Spell Sapphire proxy from skillTypes alone even when ES=0, Evasion>400, and keystone list is absent", () => {
    const profile = inferPoe2BuildProfile({
      baseStats: {
        Life: 1600,
        EnergyShield: 0,
        Mana: 2800,
        Evasion: 1200,
        Armour: 150,
        CritChance: 12,
        Speed: 2.5,
      },
      skillHints: {
        skillTypes: ["Spell", "Area", "Hit"],
      },
    });

    assert.equal(profile.isSpell, true);
    assert.equal(profile.isAttack, false);
    assert.equal(profile.isManaPrimary, true);

    const template = buildPoe2ProxyJewelTemplate(profile);
    assert.equal(template.jewelBase, "Sapphire");
    assert.ok(template.modLines.some((m) => /Spell Damage/i.test(m)));
    assert.ok(template.modLines.some((m) => /Cast Speed/i.test(m)));
    assert.equal(
      template.modLines.some((m) => /Attack Damage/i.test(m)),
      false,
    );
  });

  it("preserves Attack Emerald proxy for true Attack + Evasion builds", () => {
    const profile = inferPoe2BuildProfile({
      baseStats: {
        Life: 2400,
        EnergyShield: 0,
        Mana: 450,
        Evasion: 14000,
        Armour: 300,
        CritChance: 35,
        Speed: 4.5,
      },
      skillHints: {
        skillTypes: ["Attack", "Projectile", "Lightning"],
        isAttack: true,
        isSpell: false,
        primaryDamageType: "lightning",
      },
    });

    assert.equal(profile.isAttack, true);
    assert.equal(profile.isSpell, false);
    assert.equal(profile.isEvasionPrimary, true);

    const template = buildPoe2ProxyJewelTemplate(profile);
    assert.equal(template.jewelBase, "Emerald");
    assert.ok(template.modLines.some((m) => /Attack Damage/i.test(m)));
    assert.ok(template.modLines.some((m) => /Evasion Rating/i.test(m)));
  });

  it("keeps Minion builds using Minion Damage + Sapphire when ES-primary or Mana-primary", () => {
    const profile: Poe2BuildProfile = {
      isCi: false,
      isMinion: true,
      isAttack: false,
      isSpell: true,
      isCrit: false,
      isDot: false,
      primaryDamageType: "physical",
      isEsPrimary: true,
      isManaPrimary: false,
      isEvasionPrimary: false,
      isArmourPrimary: false,
      isBlockBuild: false,
      hasEldritchBattery: false,
      hasMindOverMatter: false,
    };
    const template = buildPoe2ProxyJewelTemplate(profile);
    assert.equal(template.jewelBase, "Sapphire");
    assert.ok(template.modLines.some((m) => /Minions deal 12% increased Damage/i.test(m)));
  });
});
