// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type BridgeTransport, ok, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  inferPoe2BuildProfile,
  statSnapshotFromPobStats,
} from "@pob4agents/solvers";
import { diagnoseBuild } from "../src/audit/deep_audit.js";
import type { ExtremeP1Result } from "../src/extreme/p1_audit.js";
import { runLiveCowStackingLoop } from "../src/extreme/p5_cow_stacker.js";
import { inspectEquippedItems } from "../src/inspect.js";
import { inspectAllocatedTree, inspectSkillGroups } from "../src/inspect_tree_skills.js";
import { type AnalyzerWorker, ensureAnalyzerWorker } from "../src/worker_adapter.js";

const BASE_CHEST_RAW = [
  "Rarity: RARE",
  "Mind Bastion",
  "Enlightened Robe",
  "Item Level: 82",
  "Sockets: S S",
  "Implicits: 0",
  "+100 to maximum Mana",
  "+20% to Cold Resistance",
].join("\n");

function makeMomTestXml(chestRaw: string, ring1Raw: string, ring2Raw: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    '  <Build level="93" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>',
    '  <Tree activeSpec="1">',
    '    <Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="100,200"/>',
    "  </Tree>",
    '  <Items activeItemSet="1">',
    `    <Item id="1">\n${chestRaw}\n    </Item>`,
    `    <Item id="2">\n${ring1Raw}\n    </Item>`,
    `    <Item id="3">\n${ring2Raw}\n    </Item>`,
    '    <ItemSet id="1">',
    '      <Slot name="Body Armour" itemId="1"/>',
    '      <Slot name="Ring 1" itemId="2"/>',
    '      <Slot name="Ring 2" itemId="3"/>',
    "    </ItemSet>",
    "  </Items>",
    '  <Skills activeSkillSet="1">',
    '    <SkillSet id="1">',
    '      <Skill enabled="true" label="Main">',
    '        <Gem nameSpec="Spark" skillId="SparkPlayer" enabled="true" level="20" quality="20"/>',
    "      </Skill>",
    "    </SkillSet>",
    "  </Skills>",
    "</PathOfBuilding2>",
  ].join("\n");
}

function extractItemRaw(xml: string, itemId: string): string {
  const open = `<Item id="${itemId}">`;
  const start = xml.indexOf(open);
  if (start < 0) {
    return "";
  }
  const end = xml.indexOf("</Item>", start + open.length);
  return end > start ? xml.slice(start + open.length, end).trim() : "";
}

function replaceItemRaw(xml: string, itemId: string, newRaw: string): string {
  const open = `<Item id="${itemId}">`;
  const start = xml.indexOf(open);
  if (start < 0) {
    return xml;
  }
  const end = xml.indexOf("</Item>", start + open.length);
  if (end < 0) {
    return xml;
  }
  return `${xml.slice(0, start + open.length)}\n${newRaw}\n    ${xml.slice(end)}`;
}

interface MomMockStateOpts {
  readonly initialXml: string;
  readonly baseFireRes: number;
  readonly remediationDropsManaUnres?: boolean;
  readonly remediationFlipsRegenNeg?: boolean;
}

function computeMomStats(xml: string, opts: MomMockStateOpts): Record<string, number> {
  const chestRaw = extractItemRaw(xml, "1");
  const ring1Raw = extractItemRaw(xml, "2");
  const ring2Raw = extractItemRaw(xml, "3");
  const hasBigDrop = ring1Raw.includes("DROP_RECOUP_12");
  const hasStepA = ring1Raw.includes("DROP_RECOUP_4A");
  const hasStepB = ring2Raw.includes("DROP_RECOUP_4B");
  const hasStep1Boost = ring1Raw.includes("BOOST_MOM_POOL");
  const hasStep2Cliff = ring2Raw.includes("CLIFF_FROM_BOOST");
  const hasDesertRune = chestRaw.toLowerCase().includes("desert rune");

  const dps =
    80_000 +
    (hasBigDrop ? 8_000 : 0) +
    (hasStepA ? 5_000 : 0) +
    (hasStepB ? 4_000 : 0) +
    (hasStep1Boost ? 6_000 : 0) +
    (hasStep2Cliff ? 5_000 : 0);
  const manaRecoup =
    24 -
    (hasBigDrop ? 12 : 0) -
    (hasStepA ? 4 : 0) -
    (hasStepB ? 4 : 0) +
    (hasStep1Boost ? 10 : 0) -
    (hasStep2Cliff ? 10 : 0);
  const manaUnreserved =
    hasDesertRune && opts.remediationDropsManaUnres === true
      ? 4_200
      : 4_800 + (hasStep1Boost ? 1_200 : 0) - (hasStep2Cliff ? 840 : 0);
  const manaRegen =
    hasDesertRune && opts.remediationFlipsRegenNeg === true
      ? -5
      : 300 + (hasStep1Boost ? 80 : 0) - (hasStep2Cliff ? 55 : 0);
  const fireRes = opts.baseFireRes + (hasDesertRune ? 18 : 0);

  return {
    CombinedDPS: dps,
    TotalDPS: dps,
    AverageDamage: dps / 2,
    Speed: 2,
    TotalEHP: 12_500,
    Life: 1_660,
    LifeUnreserved: 240,
    EnergyShield: 140,
    Mana: manaUnreserved,
    ManaUnreserved: manaUnreserved,
    ManaRegenRecovery: manaRegen,
    ManaRecoup: manaRecoup,
    sharedMindOverMatter: 100,
    Spirit: 180,
    SpiritReserved: 179,
    SpiritUnreserved: 1,
    FireResist: Math.min(75, fireRes),
    FireResistOverCap: Math.max(0, fireRes - 75),
    ColdResist: 75,
    ColdResistOverCap: 20,
    LightningResist: 75,
    LightningResistOverCap: 20,
    ChaosResist: 75,
    Str: 40,
    ReqStr: 25,
    Dex: 160,
    ReqDex: 150,
    Int: 160,
    ReqInt: 140,
  };
}

function createStatefulMomWorker(opts: MomMockStateOpts): AnalyzerWorker {
  let currentXml = opts.initialXml;

  const slotToItemId = (slot: string): string => {
    const low = slot.toLowerCase();
    if (low === "ring 1") return "2";
    if (low === "ring 2") return "3";
    return "1";
  };

  const handleCall = (
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> => {
    const p = params ?? {};
    if (method === "export_code") {
      return { code: xmlToShareCode(currentXml), xml: currentXml };
    }
    if (method === "save_xml") {
      return { xml: currentXml };
    }
    if (method === "import_code") {
      const code = typeof p.code === "string" ? p.code : "";
      if (code.length > 0) {
        currentXml = shareCodeToXml(code);
      }
      return { ok: true };
    }
    if (method === "get_stats") {
      return { stats: computeMomStats(currentXml, opts) };
    }
    if (method === "list_items" || method === "get_items" || method === "inspect_items") {
      return {
        slots: [
          { name: "Body Armour", selItemId: 1 },
          { name: "Ring 1", selItemId: 2 },
          { name: "Ring 2", selItemId: 3 },
        ],
        items: [
          {
            id: 1,
            slot: "Body Armour",
            name: "Mind Bastion",
            baseName: "Enlightened Robe",
            type: "Body Armour",
            rarity: "RARE",
            raw: extractItemRaw(currentXml, "1"),
            rawText: extractItemRaw(currentXml, "1"),
          },
          {
            id: 2,
            slot: "Ring 1",
            name: "Arcane Loop",
            baseName: "Sapphire Ring",
            type: "Ring",
            rarity: "RARE",
            raw: extractItemRaw(currentXml, "2"),
            rawText: extractItemRaw(currentXml, "2"),
          },
          {
            id: 3,
            slot: "Ring 2",
            name: "Focus Band",
            baseName: "Sapphire Ring",
            type: "Ring",
            rarity: "RARE",
            raw: extractItemRaw(currentXml, "3"),
            rawText: extractItemRaw(currentXml, "3"),
          },
        ],
      };
    }
    if (method === "add_item") {
      const slot =
        typeof p.slotName === "string"
          ? p.slotName
          : typeof p.slot === "string"
            ? p.slot
            : "Body Armour";
      const text = typeof p.raw === "string" ? p.raw : typeof p.text === "string" ? p.text : "";
      const id = slotToItemId(slot);
      if (text.length > 0) {
        currentXml = replaceItemRaw(currentXml, id, text);
      }
      return { ok: true, id: Number.parseInt(id, 10) };
    }
    if (method === "equip_item") {
      return { ok: true };
    }
    if (method === "get_build_info") {
      return {
        level: 93,
        classId: 1,
        className: "Witch",
        ascendClassName: "Infernalist",
        treeVersion: "1_0",
        pob2Version: "0.27.0",
        mainSocketGroup: 1,
        points: { used: 95, total: 115 },
      };
    }
    if (method === "get_tree" || method === "inspect_tree") {
      return { activeSpec: 1, treeVersion: "1_0", nodes: [100, 200] };
    }
    if (method === "get_skills" || method === "inspect_skills") {
      return {
        activeSkillSet: 1,
        mainSocketGroup: 1,
        groups: [
          {
            index: 1,
            label: "Main",
            enabled: true,
            gems: [{ nameSpec: "Spark", skillId: "SparkPlayer", enabled: true, level: 20 }],
          },
        ],
      };
    }
    if (method === "red_text_probe") {
      return {
        game: "poe2",
        activeWeaponSet: 1,
        items: [],
        passives: [],
        customMods: [],
        unsimulatedSkills: [],
      };
    }
    if (method === "deep_audit_probe") {
      return {
        dehydration: {},
        conversion: {},
        tabulateAttribution: [],
        armour: {},
        deflection: {},
        block: {},
        esChaosCi: {
          life: 1_660,
          lifeUnreserved: 240,
          energyShield: 140,
          mana: 4_800,
          manaUnreserved: 4_800,
          sharedMindOverMatter: 100,
          isCI: false,
        },
        pinnacleBuildup: {},
        spirit: { spirit: 180, spiritReserved: 179, spiritUnreserved: 1 },
        charmBloat: {},
        bondedRunes: {},
        weaponSetSwapAudit: {},
      };
    }
    return {};
  };

  const transport: BridgeTransport = {
    async start() {
      return ok(undefined);
    },
    async health() {
      return ok({ ready: true, backend: "mock", pid: 1 });
    },
    async close() {},
    async request(req) {
      return ok({ id: req.id, result: handleCall(req.method, req.params), durationMs: 0 });
    },
  };
  return ensureAnalyzerWorker(transport, { pobVersion: "0.27.0" });
}

async function buildMomP1(
  worker: AnalyzerWorker,
  shadowXml: string,
  baseStats: Record<string, number>,
  hardFloorsMet: boolean,
): Promise<ExtremeP1Result> {
  const [diagnose, items, skills, tree] = await Promise.all([
    diagnoseBuild(worker),
    inspectEquippedItems(worker),
    inspectSkillGroups(worker),
    inspectAllocatedTree(worker),
  ]);
  const snap = statSnapshotFromPobStats(baseStats, { level: 93, ascendancy: "Infernalist" });
  const buildProfile = inferPoe2BuildProfile({
    baseStats,
    allocatedKeystones: ["Mind Over Matter", "Eldritch Battery"],
  });
  return {
    diagnose,
    items,
    skills,
    tree,
    statSnapshot: snap,
    buildProfile,
    baseline: {
      dps: 80_000,
      ehp: 12_500,
      life: 1_660,
      lifeUnreserved: 240,
      energyShield: 140,
      mana: 4_800,
      manaUnreserved: 4_800,
      manaRegenRecovery: 300,
      manaRecoup: 24,
      mindOverMatterPct: 100,
      spiritUnreserved: 1,
      hardFloorsMet,
      className: "Witch",
      ascendClassName: "Infernalist",
      level: 93,
      maxWeaponSets: 2,
      lockedBridgeNodeIds: [],
      buildProfileTags: ["Mana", "MindOverMatter"],
      verisiumAnvilAlerts: [],
    },
    triggerModel: {
      kind: "standard",
      skillName: "Spark",
      avgHit: 40_000,
      rawPanelDps: 80_000,
      modeledRealDps: 80_000,
      cappedByMinUseTime: false,
      notes: [],
    },
    engineMissingGems: [],
    nonLinearOverlays: [],
    inGameChecks: [],
    enemyEleResists: null,
    affinityAudit: null,
    hasRakiataInversion: false,
    hasNegativeEnemyResist: false,
    negativeEnemyEleResists: { fire: false, cold: false, lightning: false },
    hasLuckyAlready: false,
    isCritBuild: false,
    hasCritTriggerOrDependency: false,
    hasExistingControlledDestruction: false,
    selectedMainSocketGroup: 1,
    originalMainSocketGroup: 1,
    mainSocketGroupCalibrated: false,
    originalMainSkillName: "Spark",
    selectedMainSkillName: "Spark",
    effectiveShadowXml: shadowXml,
    currentWeaponHandedness: undefined,
    socketOccupancy: null,
    treeGraph: null,
    pruneInventory: null,
    allocatedSet: new Set([100, 200]),
    warnings: [],
  };
}

function makeMomBaseContext(): Omit<ExtremeVetoContext, "targetTier"> {
  return {
    ascendancyName: "Infernalist",
    triggerModel: {
      kind: "standard",
      skillName: "Spark",
      avgHit: 40_000,
      rawPanelDps: 80_000,
      modeledRealDps: 80_000,
      cappedByMinUseTime: false,
      notes: [],
    },
    overcapTarget: 15,
    chaosFloor: 70,
    hasRakiataInversion: false,
    hasLuckyAlready: false,
    hasRunicWard: false,
    hasKalandrasTouch: false,
    isMomBuild: true,
    baselineMindOverMatterPct: 100,
    baselineManaUnreserved: 4_800,
    baselineManaRegenRecovery: 300,
    baselineManaRecoup: 24,
  };
}

describe("Live CoW stacking and remediation MoM survival cliffs", () => {
  const baseRing1 = "Rarity: RARE\nArcane Loop\nSapphire Ring\nImplicits: 0\n+12% Mana Recoup";
  const baseRing2 = "Rarity: RARE\nFocus Band\nSapphire Ring\nImplicits: 0\n+12% Mana Recoup";

  it("reverts single-step un-prefilled candidate dropping ManaRecoup from 24% to 12%", async () => {
    const initialXml = makeMomTestXml(BASE_CHEST_RAW, baseRing1, baseRing2);
    const opts: MomMockStateOpts = { initialXml, baseFireRes: 95 };
    const worker = createStatefulMomWorker(opts);
    const p1 = await buildMomP1(worker, initialXml, computeMomStats(initialXml, opts), true);

    // Real P3 mined candidate shape: no afterStatSnapshot and no prefilled deltaManaRecoup.
    const cand: ExtremeCandidateInput = {
      id: "ring1_big_recoup_drop",
      label: "Swap Ring 1 for DPS (-12% ManaRecoup)",
      kind: "item",
      tierHint: "balanced",
      slot: "Ring 1",
      deltaDpsPct: 10,
      deltaEhpPct: 0,
      mutation: {
        kind: "equip_item",
        slot: "Ring 1",
        rawItemText: `${baseRing1}\nDROP_RECOUP_12`,
      },
    };

    const res = await runLiveCowStackingLoop({
      worker,
      shadowXml: initialXml,
      p1,
      profile: "balanced",
      candidates: [cand],
      baseContext: makeMomBaseContext(),
      maxRounds: 2,
      maxSeconds: 30,
      elapsedSecondsFn: () => 0,
    });

    const tier = res.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.selectedCandidates.length, 0);
    assert.ok(tier.cliffRemediationNotes.some((n) => n.includes("MoM ManaRecoup")));
    const finalXml = res.tierXmlByTier.get("balanced") ?? "";
    assert.equal(finalXml.includes("DROP_RECOUP_12"), false);
  });

  it("defeats cumulative ManaRecoup bleed across two -4 pts un-prefilled candidates (24% -> 20% -> 16%)", async () => {
    const initialXml = makeMomTestXml(BASE_CHEST_RAW, baseRing1, baseRing2);
    const opts: MomMockStateOpts = { initialXml, baseFireRes: 95 };
    const worker = createStatefulMomWorker(opts);
    const p1 = await buildMomP1(worker, initialXml, computeMomStats(initialXml, opts), true);

    const cands: readonly ExtremeCandidateInput[] = [
      {
        id: "ring1_bleed_4a",
        label: "Swap Ring 1 (-4 pts ManaRecoup)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 1",
        deltaDpsPct: 6.25,
        deltaEhpPct: 0,
        mutation: {
          kind: "equip_item",
          slot: "Ring 1",
          rawItemText: `${baseRing1}\nDROP_RECOUP_4A`,
        },
      },
      {
        id: "ring2_bleed_4b",
        label: "Swap Ring 2 (-4 pts ManaRecoup)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 2",
        deltaDpsPct: 5.0,
        deltaEhpPct: 0,
        mutation: {
          kind: "equip_item",
          slot: "Ring 2",
          rawItemText: `${baseRing2}\nDROP_RECOUP_4B`,
        },
      },
    ];

    const res = await runLiveCowStackingLoop({
      worker,
      shadowXml: initialXml,
      p1,
      profile: "balanced",
      candidates: cands,
      baseContext: makeMomBaseContext(),
      maxRounds: 2,
      maxSeconds: 30,
      elapsedSecondsFn: () => 0,
    });

    const tier = res.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.selectedCandidates.length, 1);
    assert.equal(tier.selectedCandidates[0]?.id, "ring1_bleed_4a");
    assert.ok(tier.cliffRemediationNotes.some((n) => n.includes("MoM ManaRecoup")));
    const finalXml = res.tierXmlByTier.get("balanced") ?? "";
    assert.equal(finalXml.includes("DROP_RECOUP_4A"), true);
    assert.equal(finalXml.includes("DROP_RECOUP_4B"), false);
  });

  it("rejects and rolls back remediation rune when it drops MoM ManaUnreserved > 10%", async () => {
    const initialXml = makeMomTestXml(BASE_CHEST_RAW, baseRing1, baseRing2);
    const opts: MomMockStateOpts = {
      initialXml,
      baseFireRes: 78,
      remediationDropsManaUnres: true,
    };
    const worker = createStatefulMomWorker(opts);
    const p1 = await buildMomP1(worker, initialXml, computeMomStats(initialXml, opts), false);
    const assets = locatePoe2Assets();

    const res = await runLiveCowStackingLoop({
      worker,
      shadowXml: initialXml,
      p1,
      profile: "balanced",
      candidates: [],
      baseContext: makeMomBaseContext(),
      maxRounds: 2,
      maxSeconds: 30,
      elapsedSecondsFn: () => 0,
      assetsDir: assets.assetsRoot,
    });

    const tier = res.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.selectedCandidates.length, 0);
    assert.ok(
      tier.cliffRemediationNotes.some(
        (n) => n.includes("reverted remediation") && n.includes("MoM ManaUnreserved"),
      ),
    );
    const finalXml = res.tierXmlByTier.get("balanced") ?? "";
    assert.equal(finalXml.toLowerCase().includes("desert rune"), false);
  });

  it("rejects and rolls back remediation rune when it flips MoM ManaRegenRecovery negative", async () => {
    const initialXml = makeMomTestXml(BASE_CHEST_RAW, baseRing1, baseRing2);
    const opts: MomMockStateOpts = {
      initialXml,
      baseFireRes: 78,
      remediationFlipsRegenNeg: true,
    };
    const worker = createStatefulMomWorker(opts);
    const p1 = await buildMomP1(worker, initialXml, computeMomStats(initialXml, opts), false);
    const assets = locatePoe2Assets();

    const res = await runLiveCowStackingLoop({
      worker,
      shadowXml: initialXml,
      p1,
      profile: "balanced",
      candidates: [],
      baseContext: makeMomBaseContext(),
      maxRounds: 2,
      maxSeconds: 30,
      elapsedSecondsFn: () => 0,
      assetsDir: assets.assetsRoot,
    });

    const tier = res.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.selectedCandidates.length, 0);
    assert.ok(
      tier.cliffRemediationNotes.some(
        (n) => n.includes("reverted remediation") && n.includes("MoM ManaRegen"),
      ),
    );
    const finalXml = res.tierXmlByTier.get("balanced") ?? "";
    assert.equal(finalXml.toLowerCase().includes("desert rune"), false);
  });

  it("reverts step-2 single-step MoM cliff relative to prevSnap even when values remain above initial baseline", async () => {
    const initialXml = makeMomTestXml(BASE_CHEST_RAW, baseRing1, baseRing2);
    const opts: MomMockStateOpts = { initialXml, baseFireRes: 95 };
    const worker = createStatefulMomWorker(opts);
    const p1 = await buildMomP1(worker, initialXml, computeMomStats(initialXml, opts), true);

    // Step 1 raises ManaUnres 4800 -> 6000, ManaRegen 300 -> 380, ManaRecoup 24 -> 34.
    // Step 2 drops ManaUnres 6000 -> 5160 (-14% vs prevSnap, still +7.5% vs initial 4800),
    // ManaRegen 380 -> 325 (-14.5% vs prevSnap), ManaRecoup 34 -> 24 (-10 pts vs prevSnap).
    const cands: readonly ExtremeCandidateInput[] = [
      {
        id: "ring1_boost_mom",
        label: "Upgrade Ring 1 (+1200 Mana, +80 ManaRegen, +10% ManaRecoup)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 1",
        deltaDpsPct: 7.5,
        deltaEhpPct: 5,
        mutation: {
          kind: "equip_item",
          slot: "Ring 1",
          rawItemText: `${baseRing1}\nBOOST_MOM_POOL`,
        },
      },
      {
        id: "ring2_cliff_from_boost",
        label: "Swap Ring 2 (single-step -14% Mana / -10% ManaRecoup vs prevSnap)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 2",
        deltaDpsPct: 6.25,
        deltaEhpPct: 0,
        mutation: {
          kind: "equip_item",
          slot: "Ring 2",
          rawItemText: `${baseRing2}\nCLIFF_FROM_BOOST`,
        },
      },
    ];

    const res = await runLiveCowStackingLoop({
      worker,
      shadowXml: initialXml,
      p1,
      profile: "balanced",
      candidates: cands,
      baseContext: makeMomBaseContext(),
      maxRounds: 2,
      maxSeconds: 30,
      elapsedSecondsFn: () => 0,
    });

    const tier = res.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.selectedCandidates.length, 1);
    assert.equal(tier.selectedCandidates[0]?.id, "ring1_boost_mom");
    assert.ok(tier.cliffRemediationNotes.some((n) => n.includes("MoM ManaUnreserved")));
    const finalXml = res.tierXmlByTier.get("balanced") ?? "";
    assert.equal(finalXml.includes("BOOST_MOM_POOL"), true);
    assert.equal(finalXml.includes("CLIFF_FROM_BOOST"), false);
  });
});
