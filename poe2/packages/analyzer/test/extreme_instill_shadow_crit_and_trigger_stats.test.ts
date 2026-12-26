// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type AnalyzerWorker, runExtremePipeline } from "@pob4agents/analyzer";
import { isRecord, readStringOr, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { ExtremeOutputSchema } from "@pob4agents/schema";
import type { ExtremeP1Result } from "../src/extreme/p1_audit.js";
import {
  detectNegativeEnemyEleResists,
  detectSkillSetupAdvisories,
} from "../src/extreme/p1_diagnostics.js";
import { readBaseCooldownSecFromBlock } from "../src/extreme/p1_skill_probe.js";
import { extractComputedTriggerStats } from "../src/extreme/p1_trigger_stats.js";
import {
  collectVerifiedInstillSubzeroDeltas,
  mineInstillCandidatesLive,
} from "../src/extreme/p3_mining_helpers.js";
import type { EquippedItemsResult } from "../src/inspect.js";
import type { SkillGroupsResult } from "../src/inspect_tree_skills.js";
import { inferSkillProfileHints } from "../src/tree/plan_helpers.js";

function makeVersionStamp() {
  return {
    pob2Version: "0.27.0",
    gamePatch: "1.0",
    targetGamePatch: "1.0",
    treeVersion: "1_0",
    patchMismatch: false,
    reviewStatus: "ok" as const,
  };
}

function makeEmptyItems(): EquippedItemsResult {
  return {
    ok: true,
    game: "poe2",
    pob2Version: "0.27.0",
    gamePatch: "1.0",
    activeItemSetId: 1,
    itemSets: [],
    slots: [],
    items: [],
    versionStamp: makeVersionStamp(),
  };
}

describe("integer CooldownRecovery normalization, cooldown block parsing, and per-element negative resist", () => {
  it("normalizes integer CooldownRecovery multipliers (1 -> 0%, 2 -> 100%) and computes Cooldown/BaseCooldown ratio", () => {
    const baseParams = {
      intervalMeta: { durationSec: 6.0, spawnIntervalSec: 0.2, activeLimit: 2, cooldownSec: 4.0 },
      items: makeEmptyItems(),
      treeGraph: null,
      allocatedNodes: [],
      isSpell: true,
      isTriggered: true,
    };

    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { CooldownRecovery: 1 } }).cdrPct,
      0,
    );
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { CooldownRecovery: 2 } }).cdrPct,
      100,
    );
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { CooldownRecovery: 1.4 } }).cdrPct,
      40,
    );
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { CooldownRecovery: 45 } }).cdrPct,
      45,
    );
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { Cooldown: 2.5 } }).cdrPct,
      60,
    );
  });

  it("preserves negative CooldownRecovery and avoids misreading Temporalis flat cooldown overrides as +900% CDR", () => {
    const baseParams = {
      intervalMeta: { durationSec: 6.0, spawnIntervalSec: 0.2, activeLimit: 2, cooldownSec: 1.0 },
      items: makeEmptyItems(),
      treeGraph: null,
      allocatedNodes: [],
      isSpell: true,
      isTriggered: true,
    };

    // Direct engine CooldownRecoveryMod (< 1.0 = reduced CDR) preserves negative sign
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { CooldownRecoveryMod: 0.8 } }).cdrPct,
      -20,
    );
    // Direct CooldownRecovery multiplier (< 1.0) and signed percentage preserve negative sign
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { CooldownRecovery: 0.8 } }).cdrPct,
      -20,
    );
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { CooldownRecovery: -20 } }).cdrPct,
      -20,
    );
    // Effective Cooldown > BaseCooldown without override computes negative CDR (-20%), never 0%
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, statsMap: { Cooldown: 1.25 } }).cdrPct,
      -20,
    );
    // Fallback mod-line parsing preserves net negative reduced CDR
    const reducedItems: EquippedItemsResult = {
      ...makeEmptyItems(),
      slots: [{ name: "Belt", selItemId: 1 }],
      items: [
        {
          id: 1,
          slot: "Belt",
          baseName: "Heavy Belt",
          type: "Belt",
          raw: "Rarity: RARE\nSlow Belt\nHeavy Belt\nImplicits: 0\n20% reduced Cooldown Recovery Rate",
        },
      ],
    };
    assert.equal(
      extractComputedTriggerStats({ ...baseParams, items: reducedItems, statsMap: {} }).cdrPct,
      -20,
    );

    // Temporalis flat cooldown reduction (1.0s -> 0.1s) with engine CooldownRecoveryMod=1 -> 0% CDR (NOT +900%)
    assert.equal(
      extractComputedTriggerStats({
        ...baseParams,
        statsMap: { Cooldown: 0.1, CooldownRecoveryMod: 1, CooldownRecoveryFromTemporalis: -2.0 },
        hasTemporalis: true,
      }).cdrPct,
      0,
    );
    // Even without CooldownRecoveryMod, Temporalis / CooldownOverride must NEVER back-calculate +900% CDR
    assert.equal(
      extractComputedTriggerStats({
        ...baseParams,
        statsMap: { Cooldown: 0.1 },
        hasTemporalis: true,
      }).cdrPct,
      undefined,
    );
    assert.equal(
      extractComputedTriggerStats({
        ...baseParams,
        statsMap: { Cooldown: 0.1, CooldownOverride: 0.1 },
      }).cdrPct,
      undefined,
    );
  });

  it("excludes non-spell scoped CDR mods and inactive weapon-set items from fallback CDR extraction", () => {
    const items: EquippedItemsResult = {
      ...makeEmptyItems(),
      activeItemSetId: 1,
      slots: [
        { name: "Belt", selItemId: 1 },
        { name: "Weapon 1", selItemId: 2 },
        { name: "Weapon 1 Swap", selItemId: 3 },
        { name: "Ring 1", selItemId: 4, active: false },
      ],
      items: [
        {
          id: 1,
          slot: "Belt",
          baseName: "Heavy Belt",
          type: "Belt",
          raw: [
            "Rarity: RARE",
            "Scoped Belt",
            "Heavy Belt",
            "Implicits: 0",
            "14% increased Cooldown Recovery Rate",
            "20% increased Cooldown Recovery Rate for Bow Skills",
            "18% increased Cooldown Recovery Rate for Attack Skills",
            "15% increased Cooldown Recovery Rate for Trap Skills",
            "12% increased Warcry Cooldown Recovery Rate",
          ].join("\n"),
        },
        {
          id: 2,
          slot: "Weapon 1",
          baseName: "Attuned Wand",
          type: "Wand",
          raw: "Rarity: RARE\nWS1 Wand\nAttuned Wand\nImplicits: 0\n25% increased Cooldown Recovery Rate",
        },
        {
          id: 3,
          slot: "Weapon 1 Swap",
          baseName: "Frigid Wand",
          type: "Wand",
          raw: "Rarity: RARE\nWS2 Wand\nFrigid Wand\nImplicits: 0\n10% increased Cooldown Recovery Rate",
        },
        {
          id: 4,
          slot: "Ring 1",
          baseName: "Topaz Ring",
          type: "Ring",
          raw: "Rarity: RARE\nInactive Ring\nTopaz Ring\nImplicits: 0\n30% increased Cooldown Recovery Rate",
        },
      ],
    };

    const ws1Res = extractComputedTriggerStats({
      statsMap: { DurationMod: 1.2 },
      intervalMeta: { durationSec: 5.0 },
      items,
      treeGraph: null,
      allocatedNodes: [],
      isSpell: true,
      isTriggered: true,
      shadowXml: '<Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items>',
    });
    assert.equal(ws1Res.durationSec, 6);
    assert.equal(ws1Res.cdrPct, 39);

    const ws2Res = extractComputedTriggerStats({
      statsMap: { Duration: 8.5 },
      intervalMeta: { durationSec: 5.0 },
      items,
      treeGraph: null,
      allocatedNodes: [],
      isSpell: true,
      isTriggered: true,
      shadowXml: '<Items activeItemSet="1"><ItemSet id="1" weaponSet="2"/></Items>',
    });
    assert.equal(ws2Res.durationSec, 8.5);
    assert.equal(ws2Res.cdrPct, 24);
  });

  it("parses base_skill_cooldown_ms and cooldown fields in readBaseCooldownSecFromBlock", () => {
    assert.equal(
      readBaseCooldownSecFromBlock('constantStats = { { "base_skill_cooldown_ms", 4500 } }'),
      4.5,
    );
    assert.equal(readBaseCooldownSecFromBlock("cooldown = 2.75,"), 2.75);
    assert.equal(readBaseCooldownSecFromBlock("cooldown = 0,"), null);
    assert.equal(readBaseCooldownSecFromBlock("baseFlags = { spell = true }"), null);
  });

  it("extracts per-element negative enemy resistance flags without conflating unaffected elements", () => {
    const fromXml = detectNegativeEnemyEleResists(
      null,
      '<Config><Input number="-25" name="enemyLightningResist"/><Input name="enemyFireResist" number="50"/></Config>',
    );
    assert.deepEqual(fromXml, { fire: false, cold: false, lightning: true });
  });
});

describe("equipped Item:<id> companion support binding and calibrated skill-detail priority", () => {
  it("allows equipped Item:<id> support groups and bare companion groups beside item-source active skills", () => {
    const items: EquippedItemsResult = {
      ...makeEmptyItems(),
      slots: [{ name: "Weapon 1", selItemId: 1 }],
      items: [
        {
          id: 1,
          slot: "Weapon 1",
          baseName: "Attuned Wand",
          type: "Wand",
          raw: "Rarity: RARE\nWand\nAttuned Wand\nImplicits: 0",
        },
      ],
    };
    const skills: SkillGroupsResult = {
      ok: true,
      game: "poe2",
      pob2Version: "0.27.0",
      gamePatch: "1.0",
      mainSocketGroup: 1,
      skillWeaponSets: [],
      activeSkillSetId: 1,
      skillSets: [],
      activeSkillDetails: [],
      versionStamp: makeVersionStamp(),
      groups: [
        {
          enabled: true,
          slot: "Weapon 1",
          source: "Item:1:Attuned Wand",
          label: "Wand Implicit Skill",
          gems: [
            {
              name: "Power Siphon",
              nameSpec: "Power Siphon",
              skillId: "PowerSiphonPlayer",
              enabled: true,
              support: false,
            },
          ],
        },
        {
          enabled: true,
          slot: "Weapon 1",
          label: "Companion Supports",
          gems: [
            {
              name: "Persistence",
              nameSpec: "Persistence",
              skillId: "SupportPersistencePlayer",
              enabled: true,
              support: true,
            },
          ],
        },
        {
          enabled: true,
          slot: "Weapon 1",
          source: "Item:1:Attuned Wand",
          label: "Equipped Item Source Supports",
          gems: [
            {
              name: "Arcane Tempo",
              nameSpec: "Arcane Tempo",
              skillId: "SupportArcaneTempoPlayer",
              enabled: true,
              support: true,
            },
          ],
        },
        {
          enabled: true,
          slot: "Weapon 1 Swap",
          source: "Item:99:Unequipped Wand",
          label: "Detached Unequipped Source Supports",
          gems: [
            {
              name: "Elemental Discharge",
              nameSpec: "Elemental Discharge",
              skillId: "SupportElementalDischargePlayer",
              enabled: true,
              support: true,
            },
          ],
        },
      ],
    };

    const res = detectSkillSetupAdvisories({ skills, items });
    const orphans = res.checks.filter((c) => c.category === "orphan_support_group");
    assert.equal(orphans.length, 1);
    assert.ok(orphans[0]?.reason.includes("Item:99:Unequipped Wand"));
  });

  it("prefers calibrated selectedGroupIndex over an earlier isMainGroup entry in inferSkillProfileHints", () => {
    const skills: SkillGroupsResult = {
      ok: true,
      game: "poe2",
      pob2Version: "0.27.0",
      gamePatch: "1.0",
      mainSocketGroup: 1,
      skillWeaponSets: [],
      activeSkillSetId: 1,
      skillSets: [],
      versionStamp: makeVersionStamp(),
      activeSkillDetails: [
        {
          groupIndex: 1,
          gemIndex: 1,
          name: "Leap Slam",
          isMainGroup: true,
          level: 20,
          gemQuality: 0,
          skillTypes: ["Attack", "Melee"],
          inherentQualityStats: [],
          gemlingAltQualityStats: [],
          qualitySourceNote: "",
        },
        {
          groupIndex: 3,
          gemIndex: 1,
          name: "Storm Caster",
          isMainGroup: false,
          level: 20,
          gemQuality: 0,
          skillTypes: ["Spell", "Projectile", "Lightning"],
          inherentQualityStats: [],
          gemlingAltQualityStats: [],
          qualitySourceNote: "",
        },
      ],
      groups: [
        { enabled: true, label: "Leap Slam", gems: [{ name: "Leap Slam", enabled: true }] },
        { enabled: true, label: "Utility", gems: [{ name: "Archmage", enabled: true }] },
        { enabled: true, label: "Storm Caster", gems: [{ name: "Storm Caster", enabled: true }] },
      ],
    };
    const hints = inferSkillProfileHints(skills, 3);
    assert.ok(hints !== undefined);
    assert.equal(hints.isSpell, true);
    assert.equal(hints.isAttack, false);
    assert.equal(hints.isProjectile, true);
    assert.equal(hints.primaryDamageType, "lightning");
  });
});

function createCocSecondaryCdMockWorker(initialXml: string): AnalyzerWorker {
  let currentXml = initialXml;
  return {
    slotName: "main",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 1,
    getCaps: () => ({}),
    lastGoodCode: xmlToShareCode(initialXml),
    async call(method, rawParams) {
      const m = String(method);
      const p: Readonly<Record<string, unknown>> = isRecord(rawParams) ? rawParams : {};
      if (m === "export_code") return { code: xmlToShareCode(currentXml), xml: currentXml };
      if (m === "save_xml") return { xml: currentXml };
      if (m === "import_code") {
        const code = readStringOr(p, "code");
        if (code.length > 0) currentXml = shareCodeToXml(code);
        return { ok: true };
      }
      if (m === "get_build_info") {
        return {
          level: 92,
          classId: 1,
          className: "Witch",
          ascendClassName: "Infernalist",
          treeVersion: "1_0",
          pob2Version: "0.27.0",
          points: { used: 90, total: 115 },
        };
      }
      if (m === "get_stats") {
        return {
          stats: {
            CombinedDPS: 100_000,
            TotalDPS: 100_000,
            AverageDamage: 20_000,
            Speed: 2,
            CritChance: 12,
            CritMultiplier: 2.0,
            TotalEHP: 50_000,
            Life: 2000,
            EnergyShield: 2500,
            Mana: 800,
            Spirit: 120,
            SpiritReserved: 90,
            SpiritUnreserved: 30,
            FireResist: 75,
            FireResistOverCap: 20,
            ColdResist: 75,
            ColdResistOverCap: 20,
            LightningResist: 75,
            LightningResistOverCap: 20,
            ChaosResist: 75,
            Str: 150,
            ReqStr: 100,
            Dex: 150,
            ReqDex: 100,
            Int: 260,
            ReqInt: 200,
          },
        };
      }
      if (m === "deep_audit_probe") {
        return {
          pob2Version: "0.27.0",
          treeVersion: "1_0",
          resists: {
            Fire: { total: 95, max: 75, overcap: 20 },
            Cold: { total: 95, max: 75, overcap: 20 },
            Lightning: { total: 95, max: 75, overcap: 20 },
            Chaos: { total: 75, max: 75, overcap: 0 },
          },
        };
      }
      if (m === "list_items") {
        return {
          slots: [{ name: "Body Armour", selItemId: 1, shown: true }],
          items: [
            {
              id: 1,
              slot: "Body Armour",
              baseName: "Vile Robe",
              type: "Body Armour",
              raw: "Rarity: RARE\nTest Robe\nVile Robe\nImplicits: 0\n+120 to maximum Energy Shield",
            },
          ],
          itemSets: [],
          activeItemSetId: 1,
        };
      }
      if (m === "list_skills") {
        return {
          mainSocketGroup: 1,
          skillWeaponSets: [],
          skillSets: [],
          activeSkillSetId: 1,
          groups: [
            {
              enabled: true,
              label: "Cast on Critical",
              gems: [
                {
                  name: "Cast on Critical",
                  nameSpec: "Cast on Critical",
                  skillId: "MetaCastOnCritPlayer",
                  enabled: true,
                  support: false,
                },
              ],
            },
            {
              enabled: true,
              label: "Side Clear",
              gems: [
                {
                  name: "Frostflame",
                  nameSpec: "Frostflame",
                  skillId: "FrostflamePlayer",
                  enabled: true,
                  support: false,
                },
                {
                  name: "Controlled Destruction",
                  nameSpec: "Controlled Destruction",
                  skillId: "SupportControlledDestructionPlayer",
                  enabled: true,
                  support: true,
                },
              ],
            },
          ],
        };
      }
      if (m === "get_tree_state") {
        return {
          classId: 1,
          className: "Witch",
          ascendClassName: "Infernalist",
          allocatedNodes: [100, 200],
          ascendancyNotables: [],
          keystones: [],
          overrides: {},
          weaponSetState: {},
          specs: [],
        };
      }
      return {};
    },
  };
}

describe("secondary-group Controlled Destruction isolation and live instill SHADOW_SUBZERO_RES pass", () => {
  it("still vetoes Controlled Destruction on a Cast on Critical main group when an unrelated secondary group uses Controlled Destruction", async () => {
    const assets = locatePoe2Assets({});
    const initialXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100,200"/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE\nTest Robe\nVile Robe\nImplicits: 0\n+120 to maximum Energy Shield</Item>
    <ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Cast on Critical">
        <Gem nameSpec="Cast on Critical" skillId="MetaCastOnCritPlayer" enabled="true" level="20" quality="0"/>
      </Skill>
      <Skill enabled="true" label="Side Clear">
        <Gem nameSpec="Frostflame" skillId="FrostflamePlayer" enabled="true" level="20" quality="0"/>
        <Gem nameSpec="Controlled Destruction" skillId="SupportControlledDestructionPlayer" enabled="true" level="1" quality="0"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
    const worker = createCocSecondaryCdMockWorker(initialXml);

    const output = await runExtremePipeline(worker, {
      targetSlot: "main",
      profile: "budget",
      overcap: 15,
      chaosFloor: 75,
      maxRounds: 1,
      maxSeconds: 60,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
      extraCandidates: [
        {
          id: "support:controlled_destruction",
          label: "Support: Controlled Destruction",
          kind: "support",
          tierHint: "budget",
          slot: "SkillGroup#1",
          gemName: "Controlled Destruction",
          disablesCrit: true,
          deltaDpsPct: 22,
          deltaEhpPct: 0,
          mutation: {
            kind: "support_add",
            groupIndex: 1,
            gemName: "Controlled Destruction",
            level: 20,
            quality: 0,
          },
        },
      ],
    });
    const parsed = ExtremeOutputSchema.parse(output);
    assert.ok(
      parsed.vetoLedger.some(
        (v) => v.candidateId === "support:controlled_destruction" && v.gateId === "G2_TAG_LOCK",
      ),
      "Main-group Cast on Critical must still veto Controlled Destruction even if a secondary group runs it",
    );
  });

  it("evaluates mined amulet instills against SHADOW_SUBZERO_RES and attaches shadowSubzeroDpsPct", async () => {
    const assets = locatePoe2Assets({});
    const amuletRaw = [
      "Rarity: RARE",
      "Test Amulet",
      "Solar Amulet",
      "Implicits: 1",
      "+15 to Spirit",
      "+60 to maximum Mana",
    ].join("\n");
    const baseXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100,200"/></Tree>
  <Items activeItemSet="1">
    <Item id="1">${amuletRaw}</Item>
    <ItemSet id="1"><Slot name="Amulet" itemId="1"/></ItemSet>
  </Items>
</PathOfBuilding2>`;
    let enemyFireRes = 50;
    const worker: AnalyzerWorker = {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({}),
      lastGoodCode: xmlToShareCode(baseXml),
      async call(method, rawParams) {
        const m = String(method);
        const p: Readonly<Record<string, unknown>> = isRecord(rawParams) ? rawParams : {};
        if (m === "export_code") return { code: xmlToShareCode(baseXml), xml: baseXml };
        if (m === "import_code") {
          enemyFireRes = 50;
          return { ok: true };
        }
        if (m === "set_config") {
          if (readStringOr(p, "var") === "enemyFireResist" && typeof p.value === "number") {
            enemyFireRes = p.value;
          }
          return { ok: true };
        }
        if (m === "get_build_info") {
          return {
            level: 92,
            classId: 1,
            className: "Witch",
            ascendClassName: "Infernalist",
            treeVersion: "1_0",
            pob2Version: "0.27.0",
          };
        }
        if (m === "list_items") {
          return {
            slots: [{ name: "Amulet", selItemId: 1, shown: true }],
            items: [
              { id: 1, slot: "Amulet", baseName: "Solar Amulet", type: "Amulet", raw: amuletRaw },
            ],
            itemSets: [],
            activeItemSetId: 1,
          };
        }
        if (m === "get_stats") {
          return {
            stats: {
              CombinedDPS: enemyFireRes < 0 ? 120_000 : 100_000,
              TotalEHP: 40_000,
              Life: 2000,
              EnergyShield: 2000,
              Mana: 800,
            },
          };
        }
        if (m === "item_tooltip") {
          const raw = readStringOr(p, "raw");
          const isSubzero = enemyFireRes < 0;
          const dpsDelta = isSubzero ? -6000 : raw.includes("Allocates ") ? 15_000 : 0;
          return {
            ok: true,
            lines: [
              "Equipping this item will give you:",
              `${dpsDelta >= 0 ? "+" : ""}${dpsDelta} Total DPS (${dpsDelta >= 0 ? "+" : ""}${(dpsDelta / 1000).toFixed(1)}%)`,
            ],
          };
        }
        return { ok: true };
      },
    };

    const itemsRes: EquippedItemsResult = {
      ...makeEmptyItems(),
      slots: [{ name: "Amulet", selItemId: 1 }],
      items: [{ id: 1, slot: "Amulet", baseName: "Solar Amulet", type: "Amulet", raw: amuletRaw }],
    };
    const fakeP1: Pick<ExtremeP1Result, "items"> = { items: itemsRes };
    const appliedShadowNames = new Set<string>();
    const warnings: string[] = [];
    const cands = await mineInstillCandidatesLive(
      worker,
      fakeP1,
      [
        {
          name: "SHADOW_SUBZERO_RES",
          label: "Sub-Zero Enemy Resist",
          configOverrides: {
            enemyFireResist: -20,
            enemyColdResist: -20,
            enemyLightningResist: -20,
          },
          reason: "test",
          applied: true,
        },
      ],
      {
        assetsDir: assets.assetsRoot,
        maxSeconds: 60,
        elapsedSecondsFn: () => 0,
      },
      appliedShadowNames,
      warnings,
    );

    assert.ok(
      cands.length > 0,
      `Expected mined instill candidates, warnings=${warnings.join(";")}`,
    );
    assert.ok(appliedShadowNames.has("SHADOW_SUBZERO_RES"));
    for (const c of cands) {
      assert.equal(c.shadowSubzeroDpsPct, -5);
    }
  });

  it("gates instill SHADOW_SUBZERO_RES registration on shadowVerified === true and non-null result", () => {
    const okApplied = new Set<string>();
    const okWarnings: string[] = [];
    const okMap = collectVerifiedInstillSubzeroDeltas(
      { result: { baseDps: 100_000, deltas: [-5000, 0] }, shadowVerified: true },
      okApplied,
      okWarnings,
    );
    assert.equal(okApplied.has("SHADOW_SUBZERO_RES"), true);
    assert.equal(okMap.get(0), -5);
    assert.equal(okMap.get(1), 0);
    assert.equal(okWarnings.length, 0);

    const falseApplied = new Set<string>();
    const falseWarnings: string[] = [];
    const falseMap = collectVerifiedInstillSubzeroDeltas(
      {
        result: { baseDps: 100_000, deltas: [-5000] },
        shadowVerified: false,
        shadowRestoreFallback: "import_code_fallback",
      },
      falseApplied,
      falseWarnings,
    );
    assert.equal(falseApplied.has("SHADOW_SUBZERO_RES"), false);
    assert.equal(falseMap.size, 0);
    assert.ok(falseWarnings.some((w) => w.includes("restore verification failed")));

    const undefApplied = new Set<string>();
    const undefWarnings: string[] = [];
    const undefMap = collectVerifiedInstillSubzeroDeltas(
      { result: { baseDps: 100_000, deltas: [-5000] }, shadowVerified: undefined },
      undefApplied,
      undefWarnings,
    );
    assert.equal(undefApplied.has("SHADOW_SUBZERO_RES"), false);
    assert.equal(undefMap.size, 0);
    assert.ok(undefWarnings.some((w) => w.includes("restore verification failed")));

    const emptyApplied = new Set<string>();
    const emptyWarnings: string[] = [];
    const emptyMap = collectVerifiedInstillSubzeroDeltas(
      { result: null, shadowVerified: true },
      emptyApplied,
      emptyWarnings,
    );
    assert.equal(emptyApplied.has("SHADOW_SUBZERO_RES"), false);
    assert.equal(emptyMap.size, 0);
    assert.equal(emptyWarnings.length, 0);
  });
});
