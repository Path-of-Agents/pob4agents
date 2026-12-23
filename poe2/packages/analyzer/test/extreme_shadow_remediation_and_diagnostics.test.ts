// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  formatExtremeMarkdownReport,
  runExtremePipeline,
} from "@pob4agents/analyzer";
import { isRecord, readStringOr, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { type EnemyEleResistsContext, ExtremeOutputSchema } from "@pob4agents/schema";
import {
  type RuneEntry,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
} from "@pob4agents/solvers";
import {
  detectSkillSetupAdvisories,
  hasActiveConditionCritRecentlyInput,
  hasAnyEnabledControlledDestruction,
} from "../src/extreme/p1_diagnostics.js";
import { extractComputedTriggerStats } from "../src/extreme/p1_trigger_stats.js";
import {
  detectRemediationUnmetEhpDrop,
  isProtectedExistingSocketable,
  rankSlotRemediationRunes,
} from "../src/extreme/p5_rune_select.js";
import { loadRuneInstillCatalogFromDir } from "../src/ssot_loaders.js";

function makeBaseXml(opts: {
  readonly chestRaw: string;
  readonly skillsXml: string;
  readonly treeNodes?: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="${opts.treeNodes ?? "100,200"}"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
${opts.chestRaw}
    </Item>
    <ItemSet id="1">
      <Slot name="Body Armour" itemId="1"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
${opts.skillsXml}
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
}

function createDiagnosticMockWorker(params: {
  readonly initialXml: string;
  readonly chestRawInit: string;
  readonly statsBuilder: (xml: string) => Record<string, number>;
  readonly skillsGroups: readonly Readonly<Record<string, unknown>>[];
  readonly activeSkillDetails?: readonly Readonly<Record<string, unknown>>[];
  readonly enemyEleResists?: EnemyEleResistsContext;
}): AnalyzerWorker {
  let currentXml = params.initialXml;
  let currentChestRaw = params.chestRawInit;
  let calls = 0;

  return {
    slotName: "main",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => calls,
    getCaps: () => ({}),
    lastGoodCode: xmlToShareCode(params.initialXml),
    async call(method, rawParams) {
      calls += 1;
      const m = String(method);
      const p: Readonly<Record<string, unknown>> = isRecord(rawParams) ? rawParams : {};
      if (m === "export_code") return { code: xmlToShareCode(currentXml), xml: currentXml };
      if (m === "save_xml") return { xml: currentXml };
      if (m === "import_code") {
        const code = readStringOr(p, "code");
        if (code.length > 0) {
          currentXml = shareCodeToXml(code);
          const sIdx = currentXml.indexOf('<Item id="1">');
          const eIdx = currentXml.indexOf("</Item>", sIdx);
          if (sIdx >= 0 && eIdx > sIdx) {
            currentChestRaw = currentXml.slice(sIdx + '<Item id="1">'.length, eIdx).trim();
          }
        }
        return { ok: true };
      }
      if (m === "add_item") {
        const raw = readStringOr(p, "raw");
        if (raw.length > 0) {
          currentChestRaw = raw;
          const sIdx = currentXml.indexOf('<Item id="1">');
          const eIdx = currentXml.indexOf("</Item>", sIdx);
          if (sIdx >= 0 && eIdx > sIdx) {
            currentXml = `${currentXml.slice(0, sIdx + '<Item id="1">'.length)}\n${raw}\n    ${currentXml.slice(eIdx)}`;
          }
        }
        return { id: 1, ok: true };
      }
      if (m === "item_tooltip") {
        throw new Error("tooltip unavailable in mock");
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
        return { stats: params.statsBuilder(currentXml) };
      }
      if (m === "deep_audit_probe") {
        const s = params.statsBuilder(currentXml);
        return {
          pob2Version: "0.27.0",
          treeVersion: "1_0",
          resists: {
            Fire: {
              total: (s.FireResist ?? 0) + (s.FireResistOverCap ?? 0),
              max: 75,
              overcap: s.FireResistOverCap ?? 0,
            },
            Cold: {
              total: (s.ColdResist ?? 0) + (s.ColdResistOverCap ?? 0),
              max: 75,
              overcap: s.ColdResistOverCap ?? 0,
            },
            Lightning: {
              total: (s.LightningResist ?? 0) + (s.LightningResistOverCap ?? 0),
              max: 75,
              overcap: s.LightningResistOverCap ?? 0,
            },
            Chaos: { total: s.ChaosResist ?? 0, max: 75, overcap: 0 },
          },
          ...(params.enemyEleResists !== undefined
            ? { enemyEleResists: params.enemyEleResists }
            : {}),
        };
      }
      if (m === "eval_honest_dehydration") {
        return { dpsInflationRatio: 1.0, scenarios: {} };
      }
      if (m === "list_items") {
        return {
          slots: [{ name: "Body Armour", selItemId: 1, shown: true }],
          items: [
            {
              id: 1,
              slot: "Body Armour",
              name: "Test Robe",
              baseName: "Vile Robe",
              type: "Body Armour",
              rarity: "RARE",
              raw: currentChestRaw,
            },
          ],
          itemSets: [],
          activeItemSetId: 1,
        };
      }
      if (m === "list_skills") {
        return {
          mainSocketGroup: 1,
          groups: params.skillsGroups,
          skillWeaponSets: [],
          skillSets: [],
          activeSkillSetId: 1,
          ...(params.activeSkillDetails !== undefined
            ? { activeSkillDetails: params.activeSkillDetails }
            : {}),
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
          activeSpecId: 1,
          points: { used: 90, total: 115 },
        };
      }
      if (m === "list_config") return { inputs: {}, sections: [] };
      if (m === "get_notes") return { notes: "" };
      if (m === "red_text_probe") return { items: [], passives: [], unsimulatedSkills: [] };
      return { ok: true };
    },
  };
}

function makeNegativeEnemyEleResistsFixture(): EnemyEleResistsContext {
  const mkElem = (res: number, expo: number, curse: number, expoSrc: string[]) => ({
    baseResist: 50,
    exposureMagnitude: expo,
    curseReduction: curse,
    preInversionResist: res,
    effectiveResist: res,
    penetration: 0,
    penetrationMin: 0,
    ignoresResistance: false,
    exposureSources: expoSrc,
    curseSources: ["Elemental Weakness"],
  });
  return {
    enemyIsBoss: "Pinnacle",
    hitsInvertEleResChance: 0,
    hasInversion: false,
    exposureEffectOnSelf: 0.5,
    hasHitDamage: true,
    hasElementalDamage: true,
    elementalDamageSharePct: 100,
    elementalPenetration: 0,
    penetration: { Fire: 0, Cold: 0, Lightning: 0, elemental: 0 },
    activeExposureSources: ["Conductivity"],
    activeCurseSources: ["Elemental Weakness"],
    elements: {
      Fire: mkElem(-10, 20, 40, []),
      Cold: mkElem(-10, 20, 40, []),
      Lightning: mkElem(-20, 25, 45, ["Conductivity"]),
    },
  };
}

describe("tri-elemental subzero shadow, negative-resist vetoes, real crit tagging, and computed trigger stats", () => {
  it("applies Fire+Cold+Lightning subzero shadow, vetoes negative-res/attack anoints, avoids false Crit tag, and populates real trigger CDR/duration", async () => {
    const assets = locatePoe2Assets({});
    const chestRaw = [
      "Rarity: RARE",
      "Test Robe",
      "Vile Robe",
      "Sockets: S S",
      "Implicits: 0",
      "+120 to maximum Energy Shield",
      "40% increased Cooldown Recovery Rate",
    ].join("\n");
    const skillsXml = `      <Skill enabled="true" label="Storm Caster">
        <Gem nameSpec="Storm Caster" skillId="StormCasterPlayer" enabled="true" level="20" quality="20"/>
        <Gem nameSpec="Controlled Destruction" skillId="SupportControlledDestructionPlayer" enabled="true" level="20" quality="0"/>
      </Skill>`;
    const worker = createDiagnosticMockWorker({
      initialXml: makeBaseXml({ chestRaw, skillsXml }),
      chestRawInit: chestRaw,
      statsBuilder: () => ({
        CombinedDPS: 120_000,
        TotalDPS: 120_000,
        AverageDamage: 24_000,
        Speed: 2.5,
        Duration: 9.6,
        CritChance: 10,
        CritMultiplier: 2.0,
        TotalEHP: 60_000,
        Life: 1800,
        EnergyShield: 3200,
        Mana: 900,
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
      }),
      skillsGroups: [
        {
          enabled: true,
          label: "Storm Caster",
          gems: [
            {
              name: "Storm Caster",
              nameSpec: "Storm Caster",
              skillId: "StormCasterPlayer",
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
      enemyEleResists: makeNegativeEnemyEleResistsFixture(),
    });

    const output = await runExtremePipeline(worker, {
      targetSlot: "main",
      profile: "balanced",
      overcap: 15,
      chaosFloor: 75,
      maxRounds: 1,
      maxSeconds: 60,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
      extraCandidates: [
        {
          id: "instill:pen_trap",
          label: "Instill Amulet: Lightning Penetration Anoint",
          kind: "instill",
          tierHint: "budget",
          slot: "Amulet",
          deltaDpsPct: 12,
          deltaEhpPct: 0,
          modLines: ["Damage Penetrates 18% Lightning Resistance"],
          mutation: { kind: "equip_item", slot: "Amulet", rawItemText: chestRaw },
        },
        {
          id: "instill:attack_rider",
          label: "Instill Amulet: Attack Rider",
          kind: "instill",
          tierHint: "budget",
          slot: "Amulet",
          deltaDpsPct: 6,
          deltaEhpPct: 0,
          modLines: ["15% increased Attack Damage"],
          mutation: { kind: "equip_item", slot: "Amulet", rawItemText: chestRaw },
        },
        {
          id: "support:conc_swap",
          label: "Support: Concentrated Effect (replaces Projectile Acceleration)",
          kind: "support",
          tierHint: "budget",
          slot: "SkillGroup#1",
          gemName: "Concentrated Effect",
          replaceSupportName: "Projectile Acceleration",
          deltaDpsPct: 22,
          deltaEhpPct: 0,
          modLines: ["Concentrated Effect", "Supported Skills have 30% less Area of Effect"],
          mutation: {
            kind: "support_add",
            groupIndex: 1,
            gemName: "Concentrated Effect",
            level: 20,
            quality: 20,
          },
        },
      ],
    });

    const parsed = ExtremeOutputSchema.parse(output);

    // Tri-elemental SHADOW_SUBZERO_RES
    const subzero = parsed.shadowConfigs.find((s) => s.name === "SHADOW_SUBZERO_RES");
    assert.ok(subzero !== undefined);
    assert.equal(subzero.configOverrides.enemyFireResist, -20);
    assert.equal(subzero.configOverrides.enemyColdResist, -20);
    assert.equal(subzero.configOverrides.enemyLightningResist, -20);

    // No false Crit tag on 10% base crit / Controlled Destruction build
    assert.equal(parsed.baseline.buildProfileTags.includes("Crit"), false);

    // Negative-res penetration and attack-only rider vetoed in vetoLedger
    assert.ok(
      parsed.vetoLedger.some(
        (e) => e.candidateId === "instill:pen_trap" && e.gateId === "G1_ILLUSION",
      ),
    );
    assert.ok(
      parsed.vetoLedger.some(
        (e) => e.candidateId === "instill:attack_rider" && e.gateId === "G2_TAG_LOCK",
      ),
    );

    // Computed triggerModel cdrPct=40 and durationSec=9.6 (not hardcoded 0 / 6)
    assert.equal(parsed.triggerModel.kind, "interval_duration_cap");
    assert.equal(parsed.triggerModel.durationSec, 9.6);
    assert.equal(parsed.triggerModel.cdrPct, 40);

    // Structured feel tradeoff advisory present and rendered in Markdown report
    const concCand = parsed.tiers[0]?.selectedCandidates.find((c) => c.id === "support:conc_swap");
    assert.ok(concCand?.feelTradeoff !== undefined);
    assert.equal(concCand.feelTradeoff.dimension, "aoe_and_projectile_speed");
    const md = formatExtremeMarkdownReport(parsed);
    assert.match(md, /Feel Tradeoff/i);
    assert.match(md, /duration=`9\.6s`/);
    assert.match(md, /cdr=`40%`/);
  });

  it("derives computed CDR from equipped items and DurationMod when engine omits direct CDR stat", () => {
    const res = extractComputedTriggerStats({
      statsMap: { DurationMod: 1.5 },
      intervalMeta: { durationSec: 6.0, spawnIntervalSec: 0.2, activeLimit: 2 },
      items: {
        ok: true,
        game: "poe2",
        pob2Version: "0.27.0",
        gamePatch: "1.0",
        activeItemSetId: 1,
        itemSets: [],
        slots: [{ name: "Belt", selItemId: 1 }],
        items: [
          {
            id: 1,
            slot: "Belt",
            baseName: "Heavy Belt",
            type: "Belt",
            raw: [
              "Rarity: RARE",
              "Chrono Sash",
              "Heavy Belt",
              "Implicits: 0",
              "18% increased Cooldown Recovery Rate",
              "12% increased Warcry Cooldown Recovery Rate",
            ].join("\n"),
          },
        ],
        versionStamp: {
          pob2Version: "0.27.0",
          gamePatch: "1.0",
          targetGamePatch: "1.0",
          treeVersion: "1_0",
          patchMismatch: false,
          reviewStatus: "ok",
        },
      },
      treeGraph: null,
      allocatedNodes: [],
      isSpell: true,
      isTriggered: true,
    });
    assert.equal(res.durationSec, 9);
    assert.equal(res.cdrPct, 18);
  });
});

describe("remediation rune tier selection, limitId/functional core protection, and unmet EHP drop guard", () => {
  it("picks min-tier resist rune closing gap in 1 socket, or res desc / price asc when multi-socket closure is needed", () => {
    const assets = locatePoe2Assets({});
    const catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
    const chestRaw = [
      "Rarity: RARE",
      "Test Plate",
      "Steel Plate",
      "Sockets: S S",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");
    const parity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: chestRaw,
      baseName: "Steel Plate",
      socketBoundNames: catalog.socketBoundNames,
    });

    // 17% Fire gap -> Greater Desert Rune (+18%) closes in 1 socket instead of cheapest Lesser (+10%)
    const gap17 = rankSlotRemediationRunes({
      candidates: catalog.runes,
      catalog,
      parity,
      blockedSockets: undefined,
      equippedRunesElsewhere: [],
      element: "fire",
      neededGap: 17,
      charLevel: 90,
      isShaman: false,
    });
    assert.equal(gap17[0]?.rune.name, "Greater Desert Rune");
    assert.equal(gap17[0]?.closesGap, true);

    // 28% Fire gap -> no single rune closes it; picks Perfect Desert Rune (+22%, res desc) first
    const gap28 = rankSlotRemediationRunes({
      candidates: catalog.runes,
      catalog,
      parity,
      blockedSockets: undefined,
      equippedRunesElsewhere: [],
      element: "fire",
      neededGap: 28,
      charLevel: 90,
      isShaman: false,
    });
    assert.equal(gap28[0]?.rune.name, "Perfect Desert Rune");
    assert.equal(gap28[0]?.closesGap, false);
  });

  it("protects ModRunes limit=1, shared limitId, and functional cores while allowing generic Iron Rune replacement", () => {
    const assets = locatePoe2Assets({});
    const baseCatalog = loadRuneInstillCatalogFromDir(assets.dataDir);
    const customLimitIdRune: RuneEntry = {
      name: "Custom Shared Limit Core",
      zhCn: "Custom Shared Limit Core",
      zhTw: "Custom Shared Limit Core",
      kind: "Rune",
      isSocketBound: false,
      reqLevel: 1,
      limit: 2,
      limitId: "SharedSpecialGroup",
      slots: {
        armour: {
          slotKey: "armour",
          kind: "Rune",
          reqLevel: 1,
          isSocketBound: false,
          stats: ["+10% to Fire Resistance"],
          bonded: [],
        },
      },
    };
    const augmentedRunesByKey = new Map(baseCatalog.runesByKey);
    augmentedRunesByKey.set("custom shared limit core", customLimitIdRune);
    const catalog: RuneInstillCatalog = {
      ...baseCatalog,
      runes: [...baseCatalog.runes, customLimitIdRune],
      runesByKey: augmentedRunesByKey,
    };
    const parity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: "Rarity: RARE\nTest\nSteel Plate\nSockets: S S\nImplicits: 0\n+80 to maximum Life",
      baseName: "Steel Plate",
      socketBoundNames: catalog.socketBoundNames,
    });

    // limit=1 Soul Core protected
    assert.equal(
      isProtectedExistingSocketable(catalog, "Atziri's Soul Core of Vitality", parity, 90, false),
      true,
    );
    // shared limitId protected even when limit=2
    assert.equal(
      isProtectedExistingSocketable(catalog, "Custom Shared Limit Core", parity, 90, false),
      true,
    );
    // Non-limit functional Idol (CDR) protected
    assert.equal(isProtectedExistingSocketable(catalog, "Owl Idol", parity, 90, false), true);
    // Generic Iron Rune remains replaceable when needed
    assert.equal(isProtectedExistingSocketable(catalog, "Iron Rune", parity, 90, false), false);
  });

  it("rejects remediation swaps that drop net EHP while hard floors remain unmet", async () => {
    assert.equal(detectRemediationUnmetEhpDrop(70_000, 68_500, false) !== null, true);
    assert.equal(detectRemediationUnmetEhpDrop(70_000, 68_500, true), null);
    assert.equal(detectRemediationUnmetEhpDrop(70_000, 72_000, false), null);

    const assets = locatePoe2Assets({});
    const chestRaw = [
      "Rarity: RARE",
      "Test Robe",
      "Vile Robe",
      "Sockets: S",
      "Rune: Iron Rune",
      "Implicits: 1",
      "{enchant}{rune}20% increased Armour, Evasion and Energy Shield",
      "+120 to maximum Energy Shield",
    ].join("\n");
    const skillsXml = `      <Skill enabled="true" label="Arc">
        <Gem nameSpec="Arc" skillId="ArcPlayer" enabled="true" level="20" quality="20"/>
      </Skill>`;
    // Chaos res stays 0% (hard floors remain unmet); replacing Iron Rune with a Fire rune drops EHP
    // from 70,000 -> 66,000 (-5.7%, above -15% cliff), so unmet-floor EHP drop guard MUST revert it.
    const worker = createDiagnosticMockWorker({
      initialXml: makeBaseXml({ chestRaw, skillsXml }),
      chestRawInit: chestRaw,
      statsBuilder: (xml) => {
        const hasIron = xml.toLowerCase().includes("rune: iron rune");
        const hasDesert = xml.toLowerCase().includes("desert rune");
        const fire = hasDesert ? 78 : 60;
        return {
          CombinedDPS: 100_000,
          TotalDPS: 100_000,
          AverageDamage: 20_000,
          Speed: 2.0,
          TotalEHP: hasIron ? 70_000 : 66_000,
          Life: 2000,
          EnergyShield: hasIron ? 3500 : 3000,
          Mana: 500,
          Spirit: 100,
          SpiritReserved: 80,
          SpiritUnreserved: 20,
          FireResist: Math.min(75, fire),
          FireResistOverCap: Math.max(0, fire - 75),
          ColdResist: 75,
          ColdResistOverCap: 20,
          LightningResist: 75,
          LightningResistOverCap: 20,
          ChaosResist: 0,
          Str: 150,
          ReqStr: 100,
          Dex: 150,
          ReqDex: 100,
          Int: 200,
          ReqInt: 150,
        };
      },
      skillsGroups: [
        {
          enabled: true,
          label: "Arc",
          gems: [
            { name: "Arc", nameSpec: "Arc", skillId: "ArcPlayer", enabled: true, support: false },
          ],
        },
      ],
    });

    const output = await runExtremePipeline(worker, {
      targetSlot: "main",
      profile: "budget",
      overcap: 0,
      chaosFloor: 75,
      maxRounds: 2,
      maxSeconds: 60,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
    });
    const parsed = ExtremeOutputSchema.parse(output);
    const tier = parsed.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.hardFloorsMet, false);
    assert.equal(tier.selectedCandidates.length, 0);
    assert.ok(
      tier.cliffRemediationNotes.some((n) => n.includes("net EHP dropped")),
      "Expected rollback note explaining unmet hard-floor net EHP drop rejection",
    );
  });
});

describe("skill variant mismatch and orphan support group advisories", () => {
  it("emits structured advisories for gem variant mismatch, cross-group variant conflict, and orphan support groups while ignoring bound companion groups", () => {
    const res = detectSkillSetupAdvisories({
      items: {
        ok: true,
        game: "poe2",
        pob2Version: "0.27.0",
        gamePatch: "1.0",
        activeItemSetId: 1,
        itemSets: [],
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
        versionStamp: {
          pob2Version: "0.27.0",
          gamePatch: "1.0",
          targetGamePatch: "1.0",
          treeVersion: "1_0",
          patchMismatch: false,
          reviewStatus: "ok",
        },
      },
      skills: {
        ok: true,
        game: "poe2",
        pob2Version: "0.27.0",
        gamePatch: "1.0",
        mainSocketGroup: 1,
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [],
        versionStamp: {
          pob2Version: "0.27.0",
          gamePatch: "1.0",
          targetGamePatch: "1.0",
          treeVersion: "1_0",
          patchMismatch: false,
          reviewStatus: "ok",
        },
        groups: [
          {
            enabled: true,
            label: "Variant Group",
            gems: [
              {
                name: "Spark of Nova",
                nameSpec: "Spark",
                skillId: "SparkAltPlayer",
                variantId: "SparkAltPlayer",
                enabled: true,
                support: false,
              },
            ],
          },
          {
            enabled: true,
            label: "Orphan Supports",
            gems: [
              {
                name: "Concentrated Effect",
                nameSpec: "Concentrated Effect",
                skillId: "SupportConcentratedEffectPlayer",
                enabled: true,
                support: true,
              },
            ],
          },
          {
            enabled: true,
            slot: "Weapon 1",
            label: "Item Companion (Supports)",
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
            slot: "Weapon 1 Swap",
            source: "Item:3:Frigid Wand",
            label: "Detached Swap Support",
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
      },
    });

    assert.ok(res.checks.some((c) => c.category === "skill_variant_mismatch"));
    assert.ok(res.checks.some((c) => c.category === "orphan_support_group"));
    const orphanChecks = res.checks.filter((c) => c.category === "orphan_support_group");
    assert.equal(
      orphanChecks.length,
      2,
      "Unbound and detached item-source support groups must be flagged while bare Weapon 1 companion binding is preserved",
    );
    assert.ok(orphanChecks.some((c) => c.reason.includes("detached from source")));
    assert.ok(res.warnings.some((w) => w.includes("[skill-variant-mismatch]")));
    assert.ok(res.warnings.some((w) => w.includes("[orphan-support-group]")));
  });

  it("checks conditionCritRecently boolean=true regardless of attribute order and detects Controlled Destruction across enabled groups", () => {
    assert.equal(
      hasActiveConditionCritRecentlyInput('<Input boolean="false" name="conditionCritRecently"/>'),
      false,
    );
    assert.equal(
      hasActiveConditionCritRecentlyInput('<Input boolean="true" name="conditionCritRecently"/>'),
      true,
    );
    assert.equal(
      hasActiveConditionCritRecentlyInput('<Input name="conditionCritRecently" boolean="true"/>'),
      true,
    );
    assert.equal(
      hasAnyEnabledControlledDestruction({
        ok: true,
        game: "poe2",
        pob2Version: "0.27.0",
        gamePatch: "1.0",
        mainSocketGroup: 1,
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [],
        versionStamp: {
          pob2Version: "0.27.0",
          gamePatch: "1.0",
          targetGamePatch: "1.0",
          treeVersion: "1_0",
          patchMismatch: false,
          reviewStatus: "ok",
        },
        groups: [
          {
            enabled: true,
            label: "Primary",
            gems: [{ name: "Storm Caster", nameSpec: "Storm Caster", enabled: true }],
          },
          {
            enabled: true,
            label: "Secondary",
            gems: [
              {
                name: "Controlled Destruction",
                nameSpec: "Controlled Destruction",
                enabled: true,
                support: true,
              },
            ],
          },
        ],
      }),
      true,
    );
  });
});
