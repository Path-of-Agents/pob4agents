// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  applyAnointToAmuletRaw,
  applyRunesToItemRaw,
  auditWeaponSwapSurvival,
  buildOfflineSpiritPackOptions,
  buildTreeGraph,
  CAMPAIGN_SPIRIT_QUESTS,
  computeGoldRespecCost,
  type EquippedSlotAudit,
  extractExistingAnoint,
  filterCompatibleSpiritOptions,
  formatOrderedRecipe,
  inspectAugmentSideEffects,
  isExcludedJewelEmotion,
  lookupInstillByRecipe,
  lookupRune,
  MAX_WEAPON_SET_POINTS,
  normalizeEmotionName,
  POE2_CATALYSTS,
  parseRuneInstillCatalog,
  planWeaponSetAllocation,
  pruneNodes,
  RESISTANCE_POLICY,
  type RuneInstillCatalog,
  rankInstillationsOffline,
  rankRunesOffline,
  rankWheels,
  resolveItemAugmentTypes,
  type SpiritOption,
  type StatSnapshot,
  solveDeficitKnapsack,
  solveFixGaps,
  solveForwardSpiritKnapsack,
  solveSpiritPlan,
  steinerShortestPath,
  type TreeNode,
} from "@pob4agents/solvers";
import {
  detectMissingLogbookSpiritNodes,
  detectMissingTreeSpiritQuestNodes,
  EXPEDITION_LOGBOOK_SPIRIT_NODES,
  MAX_CAMPAIGN_SPIRIT_REWARD_1_0,
  TREE_SPIRIT_QUEST_NODES,
} from "../src/rebalance/spirit.js";

function findRepoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, "assets", "data"))) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error("Could not locate repository root from test directory");
}

function loadRealCatalog(): RuneInstillCatalog {
  const gzPath = path.join(findRepoRoot(), "assets", "data", "rune_instill_catalog.json.gz");
  const rawJson = zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
  const parsed = parseRuneInstillCatalog(JSON.parse(rawJson));
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

function makeBaseSnapshot(overrides: Partial<StatSnapshot> = {}): StatSnapshot {
  return {
    level: 90,
    ascendancy: "Witchhunter",
    strVal: 120,
    reqStr: 110,
    dexVal: 100,
    reqDex: 110,
    intVal: 140,
    reqInt: 100,
    fireTotal: 130,
    fireMax: 75,
    coldTotal: 95,
    coldMax: 75,
    lightningTotal: 55,
    lightningMax: 75,
    chaosTotal: 35,
    chaosMax: 75,
    spiritTotal: 160,
    spiritReserved: 160,
    spiritUnreserved: 0,
    combinedDps: 150000,
    totalEhp: 18000,
    giantsBlood: false,
    ws2ReqStr: 0,
    ws2ReqDex: 0,
    ws2ReqInt: 0,
    ws2StrVal: null,
    ws2DexVal: null,
    ws2IntVal: null,
    ...overrides,
  };
}

describe("Rebalance (fix-gaps & spirit), Rune/Instill, and Local Tree Solvers (#29/#30)", () => {
  const catalog = loadRealCatalog();

  it("fix-gaps enforces cap_plus_overcap_buffer_no_equalization and rejects max-res-reducing runes", () => {
    const snap = makeBaseSnapshot();
    const armourRaw = [
      "Rarity: RARE",
      "Aegis Coat",
      "Expert Hexer's Robe",
      "Sockets: S S",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");
    const ringRaw = [
      "Rarity: RARE",
      "Storm Band",
      "Topaz Ring",
      "Implicits: 0",
      "+30% to Lightning Resistance",
      "{unscalable}+15% to Fire Resistance",
    ].join("\n");

    const armourParity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: armourRaw,
      socketBoundNames: catalog.socketBoundNames,
    });
    const ringParity = resolveItemAugmentTypes({
      itemType: "Ring",
      rawText: ringRaw,
      socketBoundNames: catalog.socketBoundNames,
    });

    const slots: EquippedSlotAudit[] = [
      {
        slotName: "Body Armour",
        itemId: 1,
        name: "Aegis Coat",
        baseName: "Hexer's Robe",
        rarity: "RARE",
        itemType: "Body Armour",
        rawText: armourRaw,
        parity: armourParity,
        editableSocketCount: 2,
        preservedBoundRunes: [],
        catalystEligible: false,
        isWeaponSlot: false,
      },
      {
        slotName: "Ring 1",
        itemId: 2,
        name: "Storm Band",
        baseName: "Topaz Ring",
        rarity: "RARE",
        itemType: "Ring",
        rawText: ringRaw,
        parity: ringParity,
        editableSocketCount: 0,
        preservedBoundRunes: [],
        catalystEligible: true,
        isWeaponSlot: false,
      },
    ];

    const report = solveFixGaps({
      current: snap,
      bareNet: snap,
      slots,
      attrNodes: [
        { nodeId: 1001, currentAttr: "int", allocMode: 0, inRadiusJewel: false },
        { nodeId: 1002, currentAttr: "int", allocMode: 0, inRadiusJewel: false },
        { nodeId: 1003, currentAttr: "int", allocMode: 1, inRadiusJewel: false },
        { nodeId: 1004, currentAttr: "int", allocMode: 0, inRadiusJewel: true },
      ],
      catalog,
      overcapTarget: 20,
      chaosTarget: 0,
    });

    assert.equal(report.policy, RESISTANCE_POLICY);
    assert.equal(report.resistanceAuditAfter.policy, "cap_plus_overcap_buffer_no_equalization");
    assert.equal(report.stage1.swaps.length, 2);
    assert.equal(report.stage1.skippedWsOnlyCount, 1);
    assert.equal(report.stage1.skippedRadiusSensitiveCount, 1);
    assert.equal(report.afterEstimated.dexVal, 110);
    assert.deepEqual(report.afterVerified, report.afterEstimated);
    // Fire was already 130% (far above 75+20); solver NEVER tries to equalize or penalize it!
    assert.ok(report.afterEstimated.fireTotal >= 130);
    assert.ok(report.afterEstimated.lightningTotal >= 75);
    assert.equal(report.allHardFloorsMet, true);
    assert.equal(report.stage5.needed, false);
    assert.equal(POE2_CATALYSTS.length, 13);

    // Explicitly verify max-res penalty detector rejects self-harming runes in Stage 2 solver
    const badFx = inspectAugmentSideEffects([
      "+25% to Lightning Resistance",
      "-2% to all Maximum Elemental Resistances",
    ]);
    assert.equal(badFx.reducesMaxRes, true);
    const badCatParsed = parseRuneInstillCatalog({
      version: "0.5.5",
      runes: [
        {
          name: "Cursed Lightning Rune",
          zh_cn: "诅咒闪电符文",
          zh_tw: "詛咒閃電符文",
          kind: "Rune",
          is_socket_bound: false,
          req_level: 1,
          slots: {
            armour: {
              kind: "Rune",
              req_level: 1,
              is_socket_bound: false,
              stats: ["+40% to Lightning Resistance", "-2% to all Maximum Elemental Resistances"],
              bonded: [],
            },
          },
        },
        {
          name: "Clean Lightning Rune",
          zh_cn: "纯净闪电符文",
          zh_tw: "純淨閃電符文",
          kind: "Rune",
          is_socket_bound: false,
          req_level: 1,
          slots: {
            armour: {
              kind: "Rune",
              req_level: 1,
              is_socket_bound: false,
              stats: ["+20% to Lightning Resistance"],
              bonded: [],
            },
          },
        },
      ],
      emotions: [],
      instills: [],
      gold_respec_prices: [100],
      spirit_supports: [],
    });
    assert.equal(badCatParsed.ok, true);
    if (badCatParsed.ok) {
      const guarded = solveFixGaps({
        current: snap,
        bareNet: snap,
        slots,
        attrNodes: [],
        catalog: badCatParsed.value,
        overcapTarget: 20,
      });
      assert.equal(
        guarded.stage2.assignments.some((a) => a.runeName === "Cursed Lightning Rune"),
        false,
      );
      assert.ok(guarded.stage2.warnings.some((w) => w.includes("[rune-reduces-max-res]")));
    }
  });

  it("spirit knapsack DP solves both deficit rescue and forward packing with choice-group exclusivity", () => {
    const rescueOpts: SpiritOption[] = [
      {
        optionId: "down_vit",
        choiceGroup: "g2_gem1",
        kind: "support_downgrade",
        label: "Vitality II -> I (-10 Spirit)",
        spiritDelta: 10,
        deltaDps: 0,
        deltaEhp: -200,
        lossScore: 0.4,
        valueScore: 0,
      },
      {
        optionId: "dis_vit",
        choiceGroup: "g2_gem1",
        kind: "support_disable",
        label: "Disable Vitality II (-20 Spirit)",
        spiritDelta: 20,
        deltaDps: 0,
        deltaEhp: -900,
        lossScore: 2.0,
        valueScore: 0,
      },
      {
        optionId: "dis_clar",
        choiceGroup: "g2_gem2",
        kind: "support_disable",
        label: "Disable Clarity (-10 Spirit)",
        spiritDelta: 10,
        deltaDps: -100,
        deltaEhp: 0,
        lossScore: 0.3,
        valueScore: 0,
      },
    ];
    const rescue = solveDeficitKnapsack(rescueOpts, 20);
    assert.equal(rescue.freedSpirit, 20);
    assert.deepEqual(rescue.selected.map((o) => o.optionId).sort(), ["dis_clar", "down_vit"]);

    const packOpts = buildOfflineSpiritPackOptions(catalog.spiritSupports, "CombinedDPS");
    const packed = solveForwardSpiritKnapsack(packOpts, 100);
    assert.ok(packed.usedSpirit <= 100 && packed.usedSpirit > 0);
    const seenGroups = new Set<string>();
    for (const o of packed.selected) {
      assert.equal(seenGroups.has(o.choiceGroup), false, "Must pick <=1 option per choiceGroup");
      seenGroups.add(o.choiceGroup);
    }

    const plan = solveSpiritPlan({
      mode: "rescue",
      targetSpirit: 20,
      options: rescueOpts,
      configFlags: { "questAct 1FreythornKing In The Mists": false },
    });
    assert.equal(plan.remainingDeficit, 0);
    assert.equal(plan.missingCampaignSpirit.length, 1);
    assert.ok(plan.azcapaHint !== null);
    assert.ok(plan.azcapaHint.includes("Alpha's Howl"));
    assert.ok(plan.azcapaHint.includes("Nightguard"));

    // Preserve 0.5.5 +100 campaign Spirit compatibility (Acts 1/3 + Interlude 3) AND 1.0 +100 campaign tree Spirit,
    // while keeping Expedition Logbook #7753 Uhtred's Boon (+10) in optionalLogbookSpirit.
    assert.equal(CAMPAIGN_SPIRIT_QUESTS.length, 3);
    assert.equal(
      CAMPAIGN_SPIRIT_QUESTS.reduce((acc, [, , gain]) => acc + gain, 0),
      100,
    );
    assert.equal(TREE_SPIRIT_QUEST_NODES.length, 3);
    assert.equal(
      TREE_SPIRIT_QUEST_NODES.reduce((acc, [, , , gain]) => acc + gain, 0),
      MAX_CAMPAIGN_SPIRIT_REWARD_1_0,
    );
    assert.equal(MAX_CAMPAIGN_SPIRIT_REWARD_1_0, 100);
    assert.equal(EXPEDITION_LOGBOOK_SPIRIT_NODES.length, 1);
    assert.deepEqual(detectMissingTreeSpiritQuestNodes([46213, 14354, 55625]), []);
    const missingLogbookSpirit = detectMissingLogbookSpiritNodes([46213, 14354, 55625]);
    assert.equal(missingLogbookSpirit.length, 1);
    assert.equal(missingLogbookSpirit[0]?.spiritGain, 10);
    assert.ok(missingLogbookSpirit[0]?.quest.includes("7753"));

    // Explicit questAbi="tree_nodes" separates campaign Spirit from optional Expedition Logbook boons
    const treePlan = solveSpiritPlan({
      mode: "deficit",
      targetSpirit: 10,
      options: rescueOpts,
      questAbi: "tree_nodes",
      configFlags: { enemyIsBoss: true },
      allocatedNodeIds: [46213, 14354, 55625],
    });
    assert.deepEqual(treePlan.missingCampaignSpirit, []);
    assert.equal(treePlan.optionalLogbookSpirit?.length, 1);
    assert.equal(treePlan.optionalLogbookSpirit?.[0]?.spiritGain, 10);

    // Explicit legacy questAbi (or omitted) with empty configFlags must NOT misreport tree node #7753
    const legacyEmptyPlan = solveSpiritPlan({
      mode: "deficit",
      targetSpirit: 10,
      options: rescueOpts,
      configFlags: {},
      allocatedNodeIds: [],
    });
    assert.deepEqual(legacyEmptyPlan.missingCampaignSpirit, []);

    // Patch 1.0.0 Embrace the Night keystone removes Spirit entirely (Nightguard branch).
    const nightguardFiltered = filterCompatibleSpiritOptions(packOpts, {
      hasEmbraceTheNight: true,
    });
    assert.equal(nightguardFiltered.compatible.length, 0);
    assert.ok(
      nightguardFiltered.excluded.length > 0 &&
        nightguardFiltered.excluded.every(
          (e) => e.reason === "incompatible_embrace_the_night_zero_spirit",
        ),
    );
  });

  it("rune & instill helpers honor 21-slot Item.lua parity, Ancient exclusion, and Pareto ranking", () => {
    assert.ok(catalog.runes.length >= 200);
    assert.equal(catalog.emotions.length, 13);
    assert.ok(catalog.instills.length >= 800);

    const wandParity = resolveItemAugmentTypes({ itemType: "Wand" });
    assert.equal(wandParity.baseType, "caster");
    assert.equal(wandParity.acceptedKeys.includes("weapon"), false);

    const qsParity = resolveItemAugmentTypes({ itemType: "Quarterstaff" });
    assert.equal(qsParity.baseType, "weapon");
    assert.equal(qsParity.acceptedKeys.includes("caster"), false);

    const bucklerParity = resolveItemAugmentTypes({ itemType: "Shield", baseName: "Iron Buckler" });
    assert.equal(bucklerParity.specificType, "buckler");
    assert.equal(bucklerParity.acceptedKeys.includes("shield"), false);

    const beltRaw = [
      "Rarity: UNIQUE",
      "Darkness Enthroned",
      "Fine Belt",
      "Sockets: S S",
      "This item gains bonuses from socketed items as though it was a Helmet",
      "50% increased effect of Socketed Items",
    ].join("\n");
    const beltParity = resolveItemAugmentTypes({ itemType: "Belt", rawText: beltRaw });
    assert.equal(beltParity.overrideType, "helmet");
    assert.equal(beltParity.effectItemPct, 50);

    assert.equal(isExcludedJewelEmotion("Ancient Liquid Greed", catalog), true);
    const badEmotion = normalizeEmotionName("Ancient Liquid Greed", catalog);
    assert.equal(badEmotion.ok, false);

    const goodEmotion = normalizeEmotionName("Distilled Suffering", catalog);
    assert.equal(goodEmotion.ok, true);

    const firstInstill = catalog.instills[0];
    assert.notEqual(firstInstill, undefined);
    if (firstInstill !== undefined) {
      const [s1, s2, s3] = firstInstill.recipe;
      const found = lookupInstillByRecipe(catalog, s1, s2, s3);
      assert.equal(found?.nodeId, firstInstill.nodeId);
      const formatted = formatOrderedRecipe(firstInstill.recipe, catalog, "en");
      assert.equal(formatted.ok, true);
    }

    const amuletOut = applyAnointToAmuletRaw(
      "Rarity: RARE\nSolar Amulet\nImplicits: 0",
      "Spaghettification",
    );
    assert.equal(amuletOut.ok, true);
    if (amuletOut.ok) {
      assert.equal(extractExistingAnoint(amuletOut.value), "Spaghettification");
    }

    const mirroredErr = applyRunesToItemRaw(
      "Rarity: RARE\nMirrored\nSockets: S",
      ["Iron Rune"],
      catalog,
      {
        itemType: "Body Armour",
      },
    );
    assert.equal(mirroredErr.ok, false);

    const runeReport = rankRunesOffline({
      catalog,
      itemType: "Body Armour",
      metric: "TotalEHP",
      limit: 10,
    });
    assert.ok(runeReport.evaluatedCount > 10);
    assert.notEqual(runeReport.bisAnchor, null);
    assert.ok(runeReport.paretoFrontier.length >= 1);

    const instillReport = rankInstillationsOffline({
      catalog,
      metric: "CombinedDPS",
      maxBudgetEx: 60,
      limit: 10,
    });
    assert.ok(instillReport.evaluatedCount > 50);
    assert.notEqual(instillReport.bisAnchor, null);

    // Bidirectional 1.0 rename alias: Rune of Acrobatics <-> Rune of Liberation
    const libLookup = lookupRune(catalog, "Rune of Liberation");
    assert.notEqual(libLookup, null);
    assert.equal(libLookup?.name, "Rune of Liberation");
    const acroLookup = lookupRune(catalog, "Rune of Acrobatics");
    assert.notEqual(acroLookup, null);
    assert.equal(acroLookup?.name, "Rune of Liberation");
    const appliedLib = applyRunesToItemRaw(
      "Rarity: RARE\nTest Boots\nSockets: S\nImplicits: 0",
      ["Rune of Liberation"],
      catalog,
      { itemType: "Boots" },
    );
    assert.equal(appliedLib.ok, true);

    const synthetic10 = parseRuneInstillCatalog({
      version: "1.0.0",
      runes: [
        {
          name: "Rune of Liberation",
          zh_cn: "解放符文",
          zh_tw: "解放符文",
          kind: "Rune",
          is_socket_bound: false,
          req_level: 15,
          slots: {
            weapon: {
              kind: "Rune",
              req_level: 15,
              is_socket_bound: false,
              stats: ["+1 Charm Slot"],
              bonded: [],
            },
          },
        },
      ],
      emotions: [],
      instills: [],
      gold_respec_prices: [100],
      spirit_supports: [],
    });
    assert.equal(synthetic10.ok, true);
    if (synthetic10.ok) {
      assert.equal(lookupRune(synthetic10.value, "Rune of Acrobatics")?.name, "Rune of Liberation");
    }
  });

  it("#29 pure tree optimizers: 1x/5x respec gold, rankWheels, pruneNodes, and exact Steiner shared-trunk", () => {
    const nodes: TreeNode[] = [
      {
        id: 1,
        name: "Start",
        kind: "start",
        isAscendancy: false,
        isClassStart: true,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 0,
        stats: [],
        neighbors: [2, 10],
      },
      {
        id: 2,
        name: "Trunk 1",
        kind: "small",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: [],
        neighbors: [1, 3],
      },
      {
        id: 3,
        name: "Trunk 2",
        kind: "small",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: [],
        neighbors: [2, 4, 5],
      },
      {
        id: 4,
        name: "Notable A",
        kind: "notable",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 2,
        stats: [],
        neighbors: [3],
      },
      {
        id: 5,
        name: "Notable B",
        kind: "notable",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 3,
        stats: [],
        neighbors: [3],
      },
      {
        id: 10,
        name: "Leaf Bridge",
        kind: "small",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 4,
        stats: [],
        neighbors: [1, 11],
      },
      {
        id: 11,
        name: "Weak Leaf",
        kind: "small",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 4,
        stats: [],
        neighbors: [10],
      },
      {
        id: 20,
        name: "Asc Start",
        kind: "ascendancyStart",
        isAscendancy: true,
        isClassStart: false,
        isAscendancyStart: true,
        isJewelSocket: false,
        groupId: 9,
        stats: [],
        neighbors: [21],
      },
      {
        id: 21,
        name: "Asc Notable",
        kind: "ascendancy",
        isAscendancy: true,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 9,
        stats: [],
        neighbors: [20],
      },
      {
        id: 99,
        name: "Isolated Island",
        kind: "notable",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 99,
        stats: [],
        neighbors: [],
      },
    ];
    const goldPrices = Array.from({ length: 100 }, (_, idx) => (idx + 1) * 100);
    const graph = buildTreeGraph(nodes, goldPrices);

    // 1x normal + 5x ascendancy, skipping class/ascendancy start nodes
    const respec = computeGoldRespecCost([1, 20, 10, 21], graph, 10);
    assert.equal(respec.skippedStartCount, 2);
    assert.equal(respec.normalCount, 1);
    assert.equal(respec.ascendancyCount, 1);
    assert.equal(respec.unitGold, 1000);
    assert.equal(respec.totalGold, 6000);

    // Exact Steiner shares Trunk 1 + Trunk 2: {2,3,4,5} = 4 pts (NOT 3+3=6!)
    const steiner = steinerShortestPath(graph, [1], [4, 5, 99]);
    assert.equal(steiner.algorithm, "exact_dreyfus_wagner");
    assert.deepEqual(steiner.addedNodeIds, [2, 3, 4, 5]);
    assert.equal(steiner.totalPoints, 4);
    assert.deepEqual(steiner.connectedTargets, [4, 5]);
    assert.deepEqual(steiner.unreachableTargets, [99]);

    const wheels = rankWheels({
      graph,
      allocatedIds: [1],
      metricName: "CombinedDPS",
      nodeMetricGain: new Map<number, number>([
        [4, 9000],
        [5, 3000],
      ]),
    });
    assert.equal(wheels[0]?.groupId, 2);
    assert.equal(wheels[0]?.pointsNeeded, 3);
    assert.equal(wheels[0]?.gainPerPoint, 3000);

    const pruned = pruneNodes({
      graph,
      allocatedIds: [1, 10, 11, 20, 21],
      characterLevel: 10,
      metricName: "CombinedDPS",
      nodeMetricLoss: new Map<number, number>([
        [10, 200],
        [11, 100],
        [21, 5000],
      ]),
    });
    assert.equal(pruned[0]?.nodeId, 11);
    assert.equal(pruned[0]?.pointsFreed, 1);
    const bridgePrune = pruned.find((p) => p.nodeId === 10);
    assert.deepEqual(bridgePrune?.removedClusterIds, [10, 11]);
    assert.equal(bridgePrune?.goldRespecCost, 2000);
  });

  it("#29 Steiner fallback uses deterministic metric_closure_mst for >10 terminals", () => {
    const goldPrices = Array.from({ length: 100 }, (_, idx) => (idx + 1) * 100);
    const chainNodes: TreeNode[] = Array.from({ length: 16 }, (_, idx) => {
      const id = idx + 1;
      const neighbors: number[] = [];
      if (id > 1) {
        neighbors.push(id - 1);
      }
      if (id < 16) {
        neighbors.push(id + 1);
      }
      return {
        id,
        name: `N${id}`,
        kind: id === 1 ? "start" : "small",
        isAscendancy: false,
        isClassStart: id === 1,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: [],
        neighbors,
      };
    });
    const chainGraph = buildTreeGraph(chainNodes, goldPrices);
    const largeSteiner = steinerShortestPath(
      chainGraph,
      [1],
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
    );
    assert.equal(largeSteiner.algorithm, "metric_closure_mst");
    assert.equal(largeSteiner.totalPoints, 13);
  });

  it("#30 WS1/WS2 24-point allocMode planner and weapon-swap survival/reservation audit", () => {
    const nodes: TreeNode[] = [
      {
        id: 1,
        name: "Start",
        kind: "start",
        isAscendancy: false,
        isClassStart: true,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 0,
        stats: [],
        neighbors: [2, 10, 20, 30],
      },
      {
        id: 2,
        name: "Shared",
        kind: "small",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: [],
        neighbors: [1, 10, 20],
      },
      {
        id: 10,
        name: "WS1 Clear 1",
        kind: "small",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 2,
        stats: [],
        neighbors: [1, 2, 11],
      },
      {
        id: 11,
        name: "WS1 Clear Notable",
        kind: "notable",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 2,
        stats: [],
        neighbors: [10],
      },
      {
        id: 20,
        name: "WS2 Boss 1",
        kind: "small",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 3,
        stats: [],
        neighbors: [1, 2, 21],
      },
      {
        id: 21,
        name: "WS2 Armour Break",
        kind: "notable",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 3,
        stats: [],
        neighbors: [20],
      },
      {
        id: 30,
        name: "Blocked Keystone",
        kind: "keystone",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 4,
        stats: [],
        neighbors: [1],
      },
    ];
    const graph = buildTreeGraph(
      nodes,
      Array.from({ length: 100 }, () => 500),
    );

    const wsPlan = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1, 2],
      candidates: [
        {
          nodeId: 11,
          preferredSet: 1,
          metricGain: 12000,
          metricName: "ClearDPS",
          roleTag: "clear",
        },
        { nodeId: 21, preferredSet: 2, metricGain: 18000, metricName: "BossDPS", roleTag: "boss" },
        { nodeId: 30, preferredSet: 2, metricGain: 50000, metricName: "BossDPS" },
      ],
      characterLevel: 90,
    });
    assert.equal(wsPlan.maxWeaponSetPoints, MAX_WEAPON_SET_POINTS);
    assert.deepEqual(wsPlan.ws1NodeIds, [10, 11]);
    assert.deepEqual(wsPlan.ws2NodeIds, [20, 21]);
    assert.equal(wsPlan.allocModes[1], 0);
    assert.equal(wsPlan.allocModes[11], 1);
    assert.equal(wsPlan.allocModes[21], 2);
    assert.equal(wsPlan.ws1Connected, true);
    assert.equal(wsPlan.ws2Connected, true);
    assert.ok(wsPlan.rejectedNodeIds.includes(30));

    const ws1Snap = makeBaseSnapshot({
      fireTotal: 95,
      coldTotal: 95,
      lightningTotal: 95,
      chaosTotal: 60,
      spiritUnreserved: 20,
      totalEhp: 20000,
    });
    const ws2Risky = makeBaseSnapshot({
      fireTotal: 70,
      coldTotal: 95,
      lightningTotal: 80,
      chaosTotal: -10,
      strVal: 95,
      reqStr: 110,
      spiritReserved: 180,
      spiritUnreserved: -20,
      totalEhp: 13000,
    });
    const swapAudit = auditWeaponSwapSurvival({
      ws1: ws1Snap,
      ws2: ws2Risky,
      overcapTargetPct: 15,
      chaosFloorPct: 0,
    });
    assert.equal(swapAudit.policy, RESISTANCE_POLICY);
    assert.equal(swapAudit.swapSafe, false);
    const codes = swapAudit.findings.map((f) => f.code);
    assert.ok(codes.includes("SWAP_RESISTANCE_CAP_DROP"));
    assert.ok(codes.includes("SWAP_RESISTANCE_OVERCAP_DROP"));
    assert.ok(codes.includes("SWAP_CHAOS_RES_DROP"));
    assert.ok(codes.includes("SWAP_ATTRIBUTE_SHORTFALL"));
    assert.ok(codes.includes("SWAP_SPIRIT_OVER_RESERVED"));
    assert.ok(codes.includes("SWAP_EHP_DROP"));

    // Verify 24-point budget cap is strictly enforced on long WS branches
    const longNodes: TreeNode[] = Array.from({ length: 30 }, (_, idx) => {
      const id = idx + 1;
      const neighbors: number[] = [];
      if (id > 1) {
        neighbors.push(id - 1);
      }
      if (id < 30) {
        neighbors.push(id + 1);
      }
      return {
        id,
        name: `L${id}`,
        kind: id === 1 ? "start" : "small",
        isAscendancy: false,
        isClassStart: id === 1,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: [],
        neighbors,
      };
    });
    const longGraph = buildTreeGraph(
      longNodes,
      Array.from({ length: 100 }, () => 500),
    );
    const capped = planWeaponSetAllocation({
      graph: longGraph,
      sharedNodeIds: [1],
      candidates: Array.from({ length: 28 }, (_, i) => ({
        nodeId: i + 2,
        preferredSet: 1 as const,
        metricGain: 1000 - i,
        metricName: "ClearDPS",
      })),
      characterLevel: 90,
    });
    assert.equal(capped.ws1PointsUsed, 24);
    assert.equal(capped.ws1Connected, true);
  });
});
