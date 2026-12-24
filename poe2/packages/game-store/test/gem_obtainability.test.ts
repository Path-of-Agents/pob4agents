// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  classifyGemObtainability,
  type FilteredUnobtainableGemSummary,
  type GemObtainabilityInput,
  type GemObtainabilityResult,
  type GemUnobtainableReason,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
  parseGemsLuaText,
  parseSkillQualityStatsLuaText,
  UNOBTAINABLE_1_0_LABEL,
} from "@pob4agents/game-data";
import { GameDataStore, queryGameData } from "@pob4agents/game-store";
import { resolveEngineRoot, resolveGameDir } from "@pob4agents/lua-bridge";

function makeLuaGem(overrides: Partial<ParsedGemLuaEntry> & { name: string }): ParsedGemLuaEntry {
  return {
    gemId: `Metadata/Items/Gems/${overrides.name.replace(/\W+/g, "")}`,
    grantedEffectId: `Effect${overrides.name.replace(/\W+/g, "")}`,
    isSupport: true,
    isLineage: false,
    gemType: "Support",
    naturalMaxLevel: 1,
    ...overrides,
  };
}

function makeLuaSkill(
  overrides: Partial<ParsedSkillQualityEntry> & { name: string },
): ParsedSkillQualityEntry {
  return {
    skillId: `Effect${overrides.name.replace(/\W+/g, "")}`,
    support: true,
    hidden: false,
    qualityStats: [],
    altQualityStats: [],
    ...overrides,
  };
}

function assertUnobtainable(
  res: GemObtainabilityResult,
  expectedReason: GemUnobtainableReason,
  context: string,
): void {
  assert.equal(res.obtainable, false, `${context}: expected obtainable=false`);
  assert.equal(res.label, UNOBTAINABLE_1_0_LABEL, `${context}: expected 1.0 label`);
  assert.ok(
    res.reasons.includes(expectedReason),
    `${context}: expected reason ${expectedReason}, got ${JSON.stringify(res.reasons)}`,
  );
}

describe("@pob4agents/game-store PoE2 1.0 gem obtainability classification and filtering", () => {
  it("parses Tier from Data/Gems.lua and isLineage/hidden from Data/Skills/*.lua", () => {
    const gems = parseGemsLuaText(`return {
      ["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {
        name = "Elemental Penetration",
        gameId = "Metadata/Items/Gems/SupportGemElementalPenetration",
        grantedEffectId = "SupportElementalPenetrationPlayer",
        gemType = "Support",
        tags = { support = true, fire = true, cold = true, lightning = true },
        Tier = 2,
        naturalMaxLevel = 1,
      },
      ["Metadata/Items/Gems/SkillGemEmpoweredCullSupport"] = {
        name = "Murderous Intent",
        gameId = "Metadata/Items/Gems/SupportGemEmpoweredCull",
        grantedEffectId = "SupportMurderousIntentPlayer",
        gemType = "Support",
        tags = { support = true },
        Tier = 0,
        naturalMaxLevel = 1,
      },
      ["Metadata/Items/Gems/SkillGemDiallasDesireSupport"] = {
        name = "Dialla's Desire",
        grantedEffectId = "SupportDiallasDesirePlayer",
        gemType = "Support",
        tags = { support = true, lineage = true },
        Tier = 0,
        naturalMaxLevel = 1,
      },
    }`);
    assert.equal(gems.length, 3);
    assert.equal(gems.find((g) => g.name === "Elemental Penetration")?.tier, 2);
    assert.equal(gems.find((g) => g.name === "Murderous Intent")?.tier, 0);
    const dialla = gems.find((g) => g.name === "Dialla's Desire");
    assert.equal(dialla?.tier, 0);
    assert.equal(dialla?.isLineage, true);

    const skills = parseSkillQualityStatsLuaText(`local skills = ...
      skills["SupportLundarasGalePlayer"] = {
        name = "Lundara's Gale",
        support = true,
        isLineage = true,
      }
      skills["HiddenLegacySupportPlayer"] = {
        name = "Hidden Legacy",
        support = true,
        hidden = true,
      }
    `);
    assert.equal(skills.find((s) => s.skillId === "SupportLundarasGalePlayer")?.isLineage, true);
    assert.equal(skills.find((s) => s.skillId === "HiddenLegacySupportPlayer")?.hidden, true);
  });

  it("blocks all 6 PoB2 v0.26.0 gap gems, tier-0 non-lineage legacy supports, hidden skills, and unobtainable text", () => {
    const gapCases: readonly {
      readonly input: GemObtainabilityInput;
      readonly reason: GemUnobtainableReason;
    }[] = [
      {
        input: {
          name: "Brutus' Brain",
          isSupport: true,
          hasLoadedEngineGems: true,
          luaGem: makeLuaGem({ name: "Brutus' Brain", isLineage: true, tier: 0 }),
        },
        reason: "patch_1_0_removed",
      },
      {
        input: {
          name: "Catha's Brilliance",
          isSupport: true,
          hasLoadedEngineGems: true,
          luaGem: makeLuaGem({ name: "Catha's Brilliance", isLineage: true, tier: 0 }),
        },
        reason: "patch_1_0_removed",
      },
      {
        input: {
          name: "Alignment I",
          isSupport: true,
          hasLoadedEngineGems: true,
          luaGem: makeLuaGem({ name: "Alignment I", tier: 3 }),
        },
        reason: "patch_1_0_removed",
      },
      {
        input: {
          name: "Alignment II",
          isSupport: true,
          hasLoadedEngineGems: true,
          luaGem: makeLuaGem({ name: "Alignment II", tier: 4 }),
        },
        reason: "patch_1_0_removed",
      },
      {
        input: {
          name: "Refutation",
          isSupport: false,
          hasLoadedEngineGems: true,
          luaGem: makeLuaGem({
            name: "Refutation",
            isSupport: false,
            gemType: "Buff",
            tier: 0,
            naturalMaxLevel: 20,
          }),
        },
        reason: "patch_1_0_removed",
      },
      {
        input: {
          name: "Catharsis",
          isSupport: true,
          hasLoadedEngineGems: true,
          luaGem: undefined,
        },
        reason: "absent_from_engine_gems",
      },
    ];
    for (const c of gapCases) {
      const res = classifyGemObtainability(c.input);
      assertUnobtainable(res, c.reason, c.input.name);
      assert.ok(
        res.reasons.includes("patch_1_0_removed"),
        `${c.input.name} must also match 1.0 PN`,
      );
      assert.ok(
        res.note !== undefined && res.note.length > 0,
        `${c.input.name} must include PN note`,
      );
    }

    const legacyTierZeroSupports = [
      "Murderous Intent",
      "Unerring Power",
      "Bleed I",
      "Bleed II",
      "Bleed III",
      "Bleed IV",
      "Poison I",
      "Poison II",
      "Poison III",
      "Armour Break",
      "Armour Break II",
      "Armour Break III",
      "Fire Penetration II",
      "Overreach",
      "Pin II",
      "Pin III",
      "Volatility",
      "Daze",
      "Ruthless",
      "Bloodlust",
      "Ballistics",
    ];
    for (const name of legacyTierZeroSupports) {
      const res = classifyGemObtainability({
        name,
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name, tier: 0, isLineage: false }),
      });
      assertUnobtainable(res, "tier_zero_non_lineage", name);
    }

    assertUnobtainable(
      classifyGemObtainability({
        name: "Hidden Test Support",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Hidden Test Support", tier: 2 }),
        luaSkill: makeLuaSkill({ name: "Hidden Test Support", hidden: true }),
      }),
      "hidden",
      "hidden skill",
    );

    assertUnobtainable(
      classifyGemObtainability({
        name: "Legacy Text Support",
        isSupport: true,
        hasLoadedEngineGems: false,
        description: "This support gem can no longer be obtained in PoE2 1.0.",
      }),
      "no_longer_obtainable_text",
      "description text",
    );

    assertUnobtainable(
      classifyGemObtainability({
        name: "Legacy Stat Support",
        isSupport: true,
        hasLoadedEngineGems: false,
        statLines: ["Can no longer be obtained."],
      }),
      "no_longer_obtainable_text",
      "statLines text",
    );
  });

  it("preserves live tier-0 active skills, live lineage supports, live standard supports, and defends prototype keys", () => {
    const liveCases: readonly GemObtainabilityInput[] = [
      {
        name: "Spark",
        isSupport: false,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Spark", isSupport: false, gemType: "Spell", tier: 0 }),
      },
      {
        name: "Discipline",
        isSupport: false,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Discipline", isSupport: false, gemType: "Spell", tier: 0 }),
      },
      {
        name: "Eternal Screams",
        isSupport: false,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({
          name: "Eternal Screams",
          isSupport: false,
          gemType: "Spell",
          tier: 0,
        }),
        description: "Targets take Physical Hit damage until they are no longer Pinned.",
      },
      {
        name: "Dialla's Desire",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Dialla's Desire", isLineage: true, tier: 0 }),
      },
      {
        name: "Rakiata's Flow",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Rakiata's Flow", isLineage: true, tier: 0 }),
      },
      {
        name: "Lundara's Gale",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Lundara's Gale", isLineage: false, tier: 0 }),
        luaSkill: makeLuaSkill({ name: "Lundara's Gale", isLineage: true }),
      },
      {
        name: "Elemental Penetration",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Elemental Penetration", tier: 2 }),
      },
      {
        name: "Decay",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Decay", tier: 3 }),
      },
      {
        name: "Bounty",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Bounty", tier: 2 }),
      },
      {
        name: "Pin",
        isSupport: true,
        hasLoadedEngineGems: true,
        luaGem: makeLuaGem({ name: "Pin", tier: 1 }),
      },
    ];
    for (const input of liveCases) {
      const res = classifyGemObtainability(input);
      assert.equal(
        res.obtainable,
        true,
        `${input.name} must remain obtainable, got reasons=${JSON.stringify(res.reasons)}`,
      );
      assert.deepEqual(res.reasons, []);
    }

    // Pure offline mode blocks 1.0 PN gems without false-filtering live supports
    for (const removedOffline of [
      "Brutus' Brain",
      "Catha's Brilliance",
      "Alignment I",
      "Alignment II",
      "Refutation",
      "Catharsis",
      "Cold Penetration",
      "Fire Penetration",
      "Lightning Penetration",
      "Branching Fissures",
      "Inexorable Critical I",
      "Inexorable Critical II",
      "Projectile Acceleration III",
      "Rapid Attacks III",
    ]) {
      assertUnobtainable(
        classifyGemObtainability({
          name: removedOffline,
          isSupport: removedOffline !== "Refutation",
          hasLoadedEngineGems: false,
        }),
        "patch_1_0_removed",
        `offline ${removedOffline}`,
      );
    }

    // Prototype chain keys must never collide with Object.prototype
    for (const protoKey of ["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty"]) {
      const res = classifyGemObtainability({
        name: protoKey,
        isSupport: true,
        hasLoadedEngineGems: false,
      });
      assert.equal(res.obtainable, true, `prototype key ${protoKey} must be safe`);
      assert.deepEqual(res.reasons, []);
    }
  });

  it("filters unobtainable gems in queryGameData('gem'), preserves limit & duplicate-key tier resolution, and exposes details under includeUnobtainable", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gem-obt-"));
    try {
      const skillsDir = path.join(tmp, "PoE2", "Data", "Skills");
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "PoE2", "Data", "Gems.lua"),
        `return {
          ["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {
            name = "Elemental Penetration",
            gameId = "Metadata/Items/Gems/SupportGemFirePenetration",
            grantedEffectId = "SupportElementalPenetrationPlayer",
            gemType = "Support",
            tags = { support = true },
            Tier = 0,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {
            name = "Elemental Penetration",
            gameId = "Metadata/Items/Gems/SupportGemElementalPenetration",
            grantedEffectId = "SupportElementalPenetrationPlayer",
            gemType = "Support",
            tags = { support = true, fire = true, cold = true, lightning = true },
            Tier = 2,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemEmpoweredCullSupport"] = {
            name = "Murderous Intent",
            gameId = "Metadata/Items/Gems/SupportGemEmpoweredCull",
            grantedEffectId = "SupportMurderousIntentPlayer",
            gemType = "Support",
            tags = { support = true },
            Tier = 0,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemBrutusBrainSupport"] = {
            name = "Brutus' Brain",
            gameId = "Metadata/Items/Gems/SupportGemBrutusBrain",
            grantedEffectId = "SupportBrutusBrainPlayer",
            gemType = "Support",
            tags = { support = true, lineage = true },
            Tier = 0,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemAlignmentSupport"] = {
            name = "Alignment I",
            gameId = "Metadata/Items/Gem/SupportGemAlignment",
            grantedEffectId = "SupportAlignmentPlayer",
            gemType = "Support",
            tags = { support = true },
            Tier = 3,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemDiallasDesireSupport"] = {
            name = "Dialla's Desire",
            gameId = "Metadata/Items/Gem/SupportGemDiallasDesire",
            grantedEffectId = "SupportDiallasDesirePlayer",
            gemType = "Support",
            tags = { support = true, lineage = true },
            Tier = 0,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemLundarasGaleSupport"] = {
            name = "Lundara's Gale",
            gameId = "Metadata/Items/Gem/SupportGemLundarasGale",
            grantedEffectId = "SupportLundarasGalePlayer",
            gemType = "Support",
            tags = { support = true },
            Tier = 0,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemSpark"] = {
            name = "Spark",
            gameId = "Metadata/Items/Gems/SkillGemSpark",
            grantedEffectId = "SparkPlayer",
            gemType = "Spell",
            tags = { grants_active_skill = true, spell = true },
            Tier = 1,
            naturalMaxLevel = 20,
          },
        }`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(skillsDir, "sup_int.lua"),
        `local skills = ...
        skills["SupportLundarasGalePlayer"] = {
          name = "Lundara's Gale",
          support = true,
          isLineage = true,
          description = "Supports Storm Skills.",
        }`,
        "utf8",
      );

      const store = new GameDataStore({ engineDir: tmp });

      // Duplicate key in Gems.lua resolves Elemental Penetration to Tier=2 (obtainable)
      const elePen = queryGameData("gem", "Elemental Penetration", { store });
      assert.equal(elePen.count, 1);
      assert.equal(elePen.items[0]?.name, "Elemental Penetration");
      assert.equal(elePen.items[0]?.tier, 2);
      assert.equal(elePen.filteredUnobtainableCount, undefined);

      // Live Lineage support without lineage tag in Gems.lua stays obtainable via Skills/*.lua isLineage
      const lundara = queryGameData("gem", "Lundara's Gale", { store });
      assert.equal(lundara.count, 1);
      assert.equal(lundara.items[0]?.name, "Lundara's Gale");

      // Direct query on removed gem returns 0 items + filtered summary + warning
      const brutusDefault = queryGameData("gem", "Brutus' Brain", { store });
      assert.equal(brutusDefault.count, 0);
      assert.equal(brutusDefault.filteredUnobtainableCount, 1);
      const summary: FilteredUnobtainableGemSummary | undefined =
        brutusDefault.filteredUnobtainable?.[0];
      assert.equal(summary?.name, "Brutus' Brain");
      assert.equal(summary?.label, UNOBTAINABLE_1_0_LABEL);
      assert.ok(summary?.reasons.includes("patch_1_0_removed"));
      assert.ok(
        brutusDefault.warnings.some(
          (w) => w.includes(UNOBTAINABLE_1_0_LABEL) && w.includes("--include-unobtainable"),
        ),
      );

      // includeUnobtainable: true returns item with explicit obtainability fields
      const brutusAll = queryGameData("gem", "Brutus' Brain", {
        store,
        includeUnobtainable: true,
      });
      assert.equal(brutusAll.count, 1);
      assert.equal(brutusAll.items[0]?.obtainable, false);
      assert.equal(brutusAll.items[0]?.obtainabilityLabel, UNOBTAINABLE_1_0_LABEL);
      assert.equal(brutusAll.filteredUnobtainableCount, undefined);

      // Pure offline store (no engineDir) still filters 1.0 PN removed gems and keeps live gems
      const offlineStore = new GameDataStore();
      const offlineAlignment = queryGameData("gem", "Alignment I", { store: offlineStore });
      assert.equal(
        offlineAlignment.items.some((it) => it.name === "Alignment I"),
        false,
      );
      assert.ok((offlineAlignment.filteredUnobtainableCount ?? 0) >= 1);
      const offlineBounty = queryGameData("gem", "Bounty", { store: offlineStore });
      assert.equal(
        offlineBounty.items.some((it) => it.name === "Bounty"),
        true,
      );
      assert.equal(
        offlineBounty.items.some((it) => it.name === "Bounty II"),
        false,
      );

      // Non-gem queries keep exact existing envelope shape
      const baseRes = queryGameData("base", "Ritual Tablet", { store: offlineStore });
      assert.equal("filteredUnobtainableCount" in baseRes, false);
      assert.equal("filteredUnobtainable" in baseRes, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("verifies obtainability filtering against the real installed PoB2 engine when present", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gem-obt-real-"));
    try {
      const realEngineDir = resolveEngineRoot(path.join(tmp, "rt"));
      const realGemsLua = path.join(resolveGameDir(realEngineDir), "Data", "Gems.lua");
      if (!fs.existsSync(realGemsLua)) {
        return;
      }
      const realStore = new GameDataStore({ engineDir: realEngineDir });
      for (const blocked of [
        "Murderous Intent",
        "Unerring Power",
        "Brutus' Brain",
        "Catha's Brilliance",
        "Alignment I",
        "Alignment II",
        "Refutation",
        "Catharsis",
        "Bleed I",
        "Poison I",
        "Fire Penetration II",
      ]) {
        const res = queryGameData("gem", blocked, { store: realStore });
        assert.equal(
          res.items.some((it) => it.name === blocked),
          false,
          `real engine must filter ${blocked}`,
        );
        assert.ok(
          (res.filteredUnobtainableCount ?? 0) >= 1,
          `real engine must report filteredUnobtainableCount for ${blocked}`,
        );
      }
      for (const alive of [
        "Elemental Penetration",
        "Decay",
        "Bounty",
        "Dialla's Desire",
        "Rakiata's Flow",
        "Bhatair's Vengeance",
        "Lundara's Gale",
        "Queen's Procession",
        "Zarokh's Revolt",
        "Spark",
      ]) {
        const res = queryGameData("gem", alive, { store: realStore });
        assert.equal(
          res.items.some((it) => it.name === alive),
          true,
          `real engine must keep live gem ${alive}`,
        );
      }
      assert.equal(
        realStore.getRenamedBases()["Runemastered Torment Jacket"],
        "Runemastered Reckoner Jacket",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
