// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canGrantedEffectSupportActiveSkill,
  doesTypeExpressionMatch,
  extractExpressionSkillTypes,
  findSupportUnlockers,
  formatSkillTypeExpression,
  resolveActivePartWithSupports,
  type SupportMatcherActivePartInput,
  type SupportMatcherSupportInput,
} from "../src/mechanics/support_matcher.js";

describe("support_matcher RPN evaluation (PoB2 CalcTools.lua parity)", () => {
  it("returns false for empty checkTypes matching CalcTools.lua while canGrantedEffectSupportActiveSkill preserves unconstrained supports", () => {
    assert.equal(doesTypeExpressionMatch([], new Set()), false);
    assert.equal(doesTypeExpressionMatch([], new Set(["Warcry"])), false);
  });

  it("evaluates OR, AND, NOT, and implicit multi-root OR postfix expressions", () => {
    const types = new Set(["Fire", "Projectile", "Area"]);

    // (Cold OR Fire) AND Projectile -> true
    assert.equal(doesTypeExpressionMatch(["Cold", "Fire", "OR", "Projectile", "AND"], types), true);
    // (Cold OR Lightning) AND Projectile -> false
    assert.equal(
      doesTypeExpressionMatch(["Cold", "Lightning", "OR", "Projectile", "AND"], types),
      false,
    );
    // Multi-root implicit OR: [Strike, Projectile] -> true because Projectile is present
    assert.equal(doesTypeExpressionMatch(["Strike", "Projectile"], types), true);
    assert.equal(doesTypeExpressionMatch(["Strike", "Melee"], types), false);
    // NOT operator: Projectile AND NOT Melee -> true
    assert.equal(doesTypeExpressionMatch(["Projectile", "Melee", "NOT", "AND"], types), true);
    // NOT operator: Projectile AND NOT Fire -> false
    assert.equal(doesTypeExpressionMatch(["Projectile", "Fire", "NOT", "AND"], types), false);
    // Empty stack safety on malformed operators
    assert.equal(doesTypeExpressionMatch(["OR"], types), false);
    assert.equal(doesTypeExpressionMatch(["AND"], types), false);
    assert.equal(doesTypeExpressionMatch(["NOT"], types), true);
  });

  it("evaluates minionTypes on requireSkillTypes unless ignoreMinionTypes is set, while excludeSkillTypes uses skillTypes only", () => {
    const summonPart: SupportMatcherActivePartInput = {
      skillId: "DeadRingerPlayer",
      name: "Dead Ringer",
      skillTypes: ["Minion", "CreatesMinion", "Persistent"],
      minionSkillTypes: ["Spell", "Attack"],
    };

    const spellSupport: SupportMatcherSupportInput = {
      skillId: "SupportSpellEcho",
      name: "Spell Echo",
      requireSkillTypes: ["Spell"],
      excludeSkillTypes: ["Attack"],
      addSkillTypes: [],
    };
    // Per CalcTools.lua:126, excludeSkillTypes checks effectiveSkillTypes (not minionSkillTypes),
    // while requireSkillTypes checks effectiveSkillTypes + effectiveMinionTypes.
    const matched = canGrantedEffectSupportActiveSkill(spellSupport, summonPart);
    assert.equal(matched.supported, true);

    const ignoreMinionSupport: SupportMatcherSupportInput = {
      ...spellSupport,
      ignoreMinionTypes: true,
    };
    const rejected = canGrantedEffectSupportActiveSkill(ignoreMinionSupport, summonPart);
    assert.equal(rejected.supported, false);
    assert.equal(rejected.reason, "missingRequiredSkillType");
  });

  it("matches Echoing Cry excludeSkillTypes RPN on Ancestral Cry (HasUsageCondition) vs Seismic Cry", () => {
    const echoingCry: SupportMatcherSupportInput = {
      skillId: "SupportEchoingCryPlayer",
      name: "Echoing Cry",
      requireSkillTypes: ["Warcry"],
      addSkillTypes: ["HasUsageCondition", "SupportedByEchoingCry"],
      excludeSkillTypes: [
        "HasUsageCondition",
        "SupportedByEchoingCry",
        "NOT",
        "AND",
        "CannotHaveUsageCondition",
      ],
    };

    const ancestralCry: SupportMatcherActivePartInput = {
      skillId: "AncestralCryPlayer",
      name: "Ancestral Cry",
      skillTypes: ["Buff", "Area", "Duration", "Warcry", "HasUsageCondition", "CanGainGlory"],
    };
    const resAncestral = canGrantedEffectSupportActiveSkill(echoingCry, ancestralCry);
    assert.equal(resAncestral.supported, false);
    assert.equal(resAncestral.reason, "excludedBySkillType");
    assert.deepEqual(resAncestral.matchedExcludeTypes, ["HasUsageCondition"]);

    const seismicCry: SupportMatcherActivePartInput = {
      skillId: "SeismicCryPlayer",
      name: "Seismic Cry",
      skillTypes: ["Warcry", "Area", "Duration"],
    };
    assert.equal(canGrantedEffectSupportActiveSkill(echoingCry, seismicCry).supported, true);

    // Self-consistency after Echoing Cry adds both HasUsageCondition & SupportedByEchoingCry
    const seismicAfter: SupportMatcherActivePartInput = {
      ...seismicCry,
      skillTypes: ["Warcry", "Area", "Duration", "HasUsageCondition", "SupportedByEchoingCry"],
    };
    assert.equal(canGrantedEffectSupportActiveSkill(echoingCry, seismicAfter).supported, true);
  });

  it("retains Dialla's Desire (empty requireSkillTypes & excludeSkillTypes) and enforces cannotBeSupported/supportGemsOnly/fromItem", () => {
    const dialla: SupportMatcherSupportInput = {
      skillId: "SupportDiallasDesirePlayer",
      name: "Dialla's Desire",
      requireSkillTypes: [],
      excludeSkillTypes: [],
      addSkillTypes: [],
    };
    const normalPart: SupportMatcherActivePartInput = {
      skillId: "AncestralCryPlayer",
      name: "Ancestral Cry",
      skillTypes: ["Warcry"],
    };
    assert.equal(canGrantedEffectSupportActiveSkill(dialla, normalPart).supported, true);

    const lockedPart: SupportMatcherActivePartInput = {
      ...normalPart,
      cannotBeSupported: true,
    };
    const lockedRes = canGrantedEffectSupportActiveSkill(dialla, lockedPart);
    assert.equal(lockedRes.supported, false);
    assert.equal(lockedRes.reason, "cannotBeSupported");

    const gemsOnlySupport: SupportMatcherSupportInput = {
      ...dialla,
      supportGemsOnly: true,
    };
    const itemPart: SupportMatcherActivePartInput = {
      ...normalPart,
      isGem: false,
      fromItem: true,
    };
    const gemsOnlyRes = canGrantedEffectSupportActiveSkill(gemsOnlySupport, itemPart);
    assert.equal(gemsOnlyRes.supported, false);
    assert.equal(gemsOnlyRes.reason, "supportGemsOnly");

    const itemSupport: SupportMatcherSupportInput = {
      ...dialla,
      fromItem: true,
    };
    const itemConflictRes = canGrantedEffectSupportActiveSkill(itemSupport, itemPart);
    assert.equal(itemConflictRes.supported, false);
    assert.equal(itemConflictRes.reason, "fromItemConflict");
  });

  it("resolves two-pass addSkillTypes fixed point regardless of --with-supports order", () => {
    const baseStrike: SupportMatcherActivePartInput = {
      skillId: "MaceStrikePlayer",
      name: "Mace Strike",
      skillTypes: ["Attack", "Melee", "Strike", "Hit"],
    };

    const addsDuration: SupportMatcherSupportInput = {
      skillId: "SupportAddsDuration",
      name: "Duration Granter",
      requireSkillTypes: ["Hit"],
      excludeSkillTypes: [],
      addSkillTypes: ["Duration"],
    };
    const needsDurationAddsCooldown: SupportMatcherSupportInput = {
      skillId: "SupportNeedsDuration",
      name: "Cooldown Granter",
      requireSkillTypes: ["Duration"],
      excludeSkillTypes: [],
      addSkillTypes: ["Cooldown"],
    };
    const needsCooldownCandidate: SupportMatcherSupportInput = {
      skillId: "SupportCooldownCandidate",
      name: "Cooldown Mastery",
      requireSkillTypes: ["Cooldown"],
      excludeSkillTypes: [],
      addSkillTypes: [],
    };

    // Pass reversed order: second support requires what first support adds
    const state = resolveActivePartWithSupports(baseStrike, [
      needsDurationAddsCooldown,
      addsDuration,
    ]);
    assert.equal(state.appliedSupports.length, 2);
    assert.equal(state.rejectedWithSupports.length, 0);
    assert.deepEqual(state.addedSkillTypes, ["Duration", "Cooldown"]);
    assert.equal(state.effectiveSkillTypes.has("Duration"), true);
    assert.equal(state.effectiveSkillTypes.has("Cooldown"), true);

    const secondApplied = state.appliedSupports.find(
      (entry) => entry.skillId === "SupportNeedsDuration",
    );
    assert.deepEqual(secondApplied?.unlockedBy, ["Duration Granter"]);

    assert.equal(
      canGrantedEffectSupportActiveSkill(needsCooldownCandidate, baseStrike).supported,
      false,
    );
    assert.equal(
      canGrantedEffectSupportActiveSkill(needsCooldownCandidate, {
        ...baseStrike,
        skillTypes: state.effectiveSkillTypes,
      }).supported,
      true,
    );
    assert.deepEqual(findSupportUnlockers(needsCooldownCandidate, state), ["Cooldown Granter"]);
  });

  it("evicts initially compatible supports in Pass 2 when a sibling support injects an excluded SkillType", () => {
    const baseStrike: SupportMatcherActivePartInput = {
      skillId: "MaceStrikePlayer",
      name: "Mace Strike",
      skillTypes: ["Attack", "Melee", "Strike", "Hit"],
    };
    const excludesDuration: SupportMatcherSupportInput = {
      skillId: "SupportNoDuration",
      name: "Instant Focus",
      requireSkillTypes: ["Hit"],
      excludeSkillTypes: ["Duration"],
      addSkillTypes: [],
    };
    const injectsDuration: SupportMatcherSupportInput = {
      skillId: "SupportAddsDuration",
      name: "Duration Granter",
      requireSkillTypes: ["Hit"],
      excludeSkillTypes: [],
      addSkillTypes: ["Duration"],
    };

    // Pass 1 accepts Instant Focus before Duration Granter adds Duration;
    // Pass 2 re-validates against final effectiveSkillTypes and evicts Instant Focus.
    const state = resolveActivePartWithSupports(baseStrike, [excludesDuration, injectsDuration]);
    assert.equal(state.effectiveSkillTypes.has("Duration"), true);
    assert.deepEqual(
      state.appliedSupports.map((s) => s.name),
      ["Duration Granter"],
    );
    assert.equal(state.rejectedWithSupports.length, 1);
    assert.equal(state.rejectedWithSupports[0]?.name, "Instant Focus");
    assert.equal(state.rejectedWithSupports[0]?.match.reason, "excludedBySkillType");
    assert.deepEqual(state.rejectedWithSupports[0]?.match.matchedExcludeTypes, ["Duration"]);
  });

  it("extracts and formats non-operator SkillType tokens cleanly", () => {
    assert.deepEqual(
      extractExpressionSkillTypes([
        "HasUsageCondition",
        "SupportedByEchoingCry",
        "NOT",
        "AND",
        "HasUsageCondition",
      ]),
      ["HasUsageCondition", "SupportedByEchoingCry"],
    );
    assert.equal(formatSkillTypeExpression([]), "(any)");
    assert.equal(formatSkillTypeExpression(["Warcry", "Area", "OR"]), "Warcry Area OR");
  });
});
