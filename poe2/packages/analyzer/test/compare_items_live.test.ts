// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  ablateItemAffixes,
  compareBuilds,
  computeTreeDiff,
  createTransportWorkerAdapter,
  diffBuilds,
  diffBuildXmls,
  evaluateInstillsLive,
  evaluateRunesLive,
  generateItemAblationVariants,
  parseTooltipMetricDelta,
  rankUniquesForBuild,
} from "@pob4agents/analyzer";
import { CrossGameError, xmlToShareCode } from "@pob4agents/core";
import { locatePoe2Assets, type TreeNodeMeta } from "@pob4agents/lua-bridge";
import { parseRuneInstillCatalog } from "@pob4agents/solvers";
import { createStatefulMockBridge, GOLDEN_MAIN_XML, GOLDEN_REF_XML } from "./mock_bridge.js";

function loadRealRuneInstillCatalog() {
  const assets = locatePoe2Assets();
  const gzPath = path.join(assets.dataDir, "rune_instill_catalog.json.gz");
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8"));
  const parsed = parseRuneInstillCatalog(raw);
  if (!parsed.ok) {
    assert.fail(parsed.error.message);
  }
  return parsed.value;
}

describe("@pob4agents/analyzer — compare, diff, item db, #37 ablate & live rune/instill eval", () => {
  it("runs 5-dimension compareBuilds and treeDiff with WS1/WS2 allocMode changes and 1x/5x gold respec cost", async () => {
    const { transport } = createStatefulMockBridge();
    const worker = createTransportWorkerAdapter(transport, { pobVersion: "0.23.1" });

    const catalog = new Map<number, TreeNodeMeta>([
      [
        1,
        {
          nodeId: 1,
          name: "Mercenary Start",
          ascendancyName: "",
          isAscendancy: false,
          isClassStart: true,
          isAscendancyStart: false,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: false,
          isMastery: false,
        },
      ],
      [
        30,
        {
          nodeId: 30,
          name: "Gemling Node",
          ascendancyName: "Gemling Legionnaire",
          isAscendancy: true,
          isClassStart: false,
          isAscendancyStart: false,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: true,
          isMastery: false,
        },
      ],
      [
        40,
        {
          nodeId: 40,
          name: "Attack Speed Small",
          ascendancyName: "",
          isAscendancy: false,
          isClassStart: false,
          isAscendancyStart: false,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: false,
          isMastery: false,
        },
      ],
    ]);
    const goldPrices = new Map<number, number>([[92, 5000]]);

    const report = await compareBuilds(worker, {
      refXml: GOLDEN_REF_XML,
      catalog,
      goldPrices,
    });

    assert.equal(report.ok, true);
    assert.equal(report.dimensions.length, 5);
    assert.equal(report.topBottleneck, "items");
    assert.equal(report.dimensions[0]?.rank, 1);
    assert.equal(report.treeDiff.removedCount, 2);
    assert.equal(report.treeDiff.addedCount, 2);
    assert.equal(report.treeDiff.respecCost.available, true);
    assert.equal(report.treeDiff.respecCost.normalNodesRemoved, 1);
    assert.equal(report.treeDiff.respecCost.ascendancyNodesRemoved, 1);
    assert.equal(report.treeDiff.respecCost.normalGold, 5000);
    assert.equal(report.treeDiff.respecCost.ascendancyGold, 25000);
    assert.equal(report.treeDiff.respecCost.totalGold, 30000);
  });

  it("supports pure XML diffBuildXmls, live diffBuilds, allocMode transitions, and blocks PoE1 XML", async () => {
    const xmlA = `<PathOfBuilding2><Build level="80"/><Tree activeSpec="1"><Spec treeVersion="0_5" nodes="10,20"><WeaponSet1 nodes="10"/><WeaponSet2 nodes=""/></Spec></Tree></PathOfBuilding2>`;
    const xmlB = `<PathOfBuilding2><Build level="80"/><Tree activeSpec="1"><Spec treeVersion="0_5" nodes="10,20,30"><WeaponSet1 nodes=""/><WeaponSet2 nodes="10"/></Spec></Tree></PathOfBuilding2>`;

    const pureDiff = diffBuildXmls(xmlA, xmlB);
    assert.equal(pureDiff.mode, "pure_xml");
    assert.equal(pureDiff.treeDiff.addedCount, 1);
    assert.equal(pureDiff.treeDiff.weaponSets.allocModeChanges.length, 1);
    assert.equal(pureDiff.treeDiff.weaponSets.allocModeChanges[0]?.beforeMode, 1);
    assert.equal(pureDiff.treeDiff.weaponSets.allocModeChanges[0]?.afterMode, 2);

    const poe1Xml = `<PathOfBuilding><Build level="90" className="Marauder"/><Tree><Spec treeVersion="3_25" nodes="1"/></Tree></PathOfBuilding>`;
    assert.throws(() => diffBuildXmls(xmlA, poe1Xml), CrossGameError);

    const { transport } = createStatefulMockBridge();
    const liveDiff = await diffBuilds(transport, { source: xmlToShareCode(GOLDEN_REF_XML) });
    assert.equal(liveDiff.ok, true);
    assert.equal(liveDiff.targetSourceKind, "pob_code");
    assert.ok(liveDiff.diff.deltas.some((d) => d.stat === "CombinedDPS"));

    // Verify computeTreeDiff standalone.
    const td = computeTreeDiff(GOLDEN_MAIN_XML, GOLDEN_REF_XML);
    assert.equal(td.beforeNodeCount, 5);
    assert.equal(td.afterNodeCount, 5);
  });

  it("tracks Weapon Set 3 (allocMode=3) additions, removals, and cross-set mode switches in computeTreeDiff", () => {
    // Before: 10(shared), 20(WS1), 30(WS2), 40(WS3), 50(WS3 removed)
    // After:  10(WS3: 0->3), 20(WS3: 1->3), 30(WS2 unchanged), 40(shared: 3->0), 60(WS3 added), 70(shared added)
    const xmlBefore = [
      "<PathOfBuilding2>",
      '  <Build level="90" className="Duelist" ascendClassName="Master at Arms"/>',
      '  <Tree activeSpec="1">',
      '    <Spec treeVersion="1_0" nodes="10,20,30,40,50">',
      '      <WeaponSet1 nodes="20"/>',
      '      <WeaponSet2 nodes="30"/>',
      '      <WeaponSet3 nodes="40,50"/>',
      "    </Spec>",
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");
    const xmlAfter = [
      "<PathOfBuilding2>",
      '  <Build level="90" className="Duelist" ascendClassName="Master at Arms"/>',
      '  <Tree activeSpec="1">',
      '    <Spec treeVersion="1_0" nodes="10,20,30,40,60,70">',
      '      <WeaponSet1 nodes=""/>',
      '      <WeaponSet2 nodes="30"/>',
      '      <WeaponSet3 nodes="10,20,60"/>',
      "    </Spec>",
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");

    const diff = computeTreeDiff(xmlBefore, xmlAfter);
    assert.equal(diff.beforeNodeCount, 5);
    assert.equal(diff.afterNodeCount, 6);

    // Removed node #50 must keep allocMode=3 (never misclassified as shared mode 0).
    assert.deepEqual(
      diff.removedNodes.map((n) => [n.id, n.allocMode]),
      [[50, 3]],
    );
    // Added nodes: #60 in WS3 (allocMode=3), #70 in shared (allocMode=0).
    assert.deepEqual(
      diff.addedNodes.map((n) => [n.id, n.allocMode]),
      [
        [60, 3],
        [70, 0],
      ],
    );

    // WeaponSet3 section counts and diff entries.
    assert.equal(diff.weaponSets.set3.beforeCount, 2);
    assert.equal(diff.weaponSets.set3.afterCount, 3);
    assert.deepEqual(
      diff.weaponSets.set3.removed.map((n) => [n.id, n.allocMode]),
      [
        [40, 3],
        [50, 3],
      ],
    );
    assert.deepEqual(
      diff.weaponSets.set3.added.map((n) => [n.id, n.allocMode]),
      [
        [10, 3],
        [20, 3],
        [60, 3],
      ],
    );
    assert.equal(diff.weaponSets.set1.beforeCount, 1);
    assert.equal(diff.weaponSets.set1.afterCount, 0);
    assert.equal(diff.weaponSets.set2.beforeCount, 1);
    assert.equal(diff.weaponSets.set2.afterCount, 1);

    // Cross-set allocMode switches involving WS3: 10 (0->3), 20 (1->3), 40 (3->0).
    assert.deepEqual(
      diff.weaponSets.allocModeChanges.map((c) => [c.id, c.beforeMode, c.afterMode]),
      [
        [10, 0, 3],
        [20, 1, 3],
        [40, 3, 0],
      ],
    );

    // Also verify WS2 -> WS3 transition and WS3 nodes omitted from <Spec nodes> still union into total nodes.
    const xmlWs2ToWs3Before = `<PathOfBuilding2><Build level="85"/><Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100,200"><WeaponSet1 nodes=""/><WeaponSet2 nodes="200"/></Spec></Tree></PathOfBuilding2>`;
    const xmlWs2ToWs3After = `<PathOfBuilding2><Build level="85"/><Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100"><WeaponSet1 nodes=""/><WeaponSet2 nodes=""/><WeaponSet3 nodes="200"/></Spec></Tree></PathOfBuilding2>`;
    const ws2ToWs3 = computeTreeDiff(xmlWs2ToWs3Before, xmlWs2ToWs3After);
    assert.equal(ws2ToWs3.removedCount, 0);
    assert.equal(ws2ToWs3.addedCount, 0);
    assert.deepEqual(
      ws2ToWs3.weaponSets.allocModeChanges.map((c) => [c.id, c.beforeMode, c.afterMode]),
      [[200, 2, 3]],
    );
    assert.equal(ws2ToWs3.weaponSets.set3.beforeCount, 0);
    assert.equal(ws2ToWs3.weaponSets.set3.afterCount, 1);
  });

  it("ranks slot uniques via unique_rank_kernel and ablates single item affixes (#37) in batch & CoW fallback", async () => {
    const { transport } = createStatefulMockBridge();
    const uniques = await rankUniquesForBuild(transport, {
      slot: "belt",
      top: 10,
      evalSanctified: true,
    });
    assert.equal(uniques.slot, "Belt");
    assert.equal(uniques.scannedCount, 42);
    assert.equal(uniques.results.length, 1);
    assert.equal(uniques.results[0]?.name, "Ingenuity");

    // Verify variant generator decrements Implicits: N properly.
    const raw = [
      "Rarity: RARE",
      "Doom Bow",
      "Warmonger Bow",
      "Implicits: 1",
      "+25% to Critical Hit Chance",
      "150% increased Physical Damage",
      "+90 to Maximum Life",
    ].join("\n");
    const variants = generateItemAblationVariants(raw, true);
    assert.equal(variants.length, 3);
    assert.equal(variants[0]?.section, "implicit");
    assert.ok(variants[0]?.ablatedRaw.includes("Implicits: 0"));
    assert.equal(variants[1]?.section, "explicit");
    assert.ok(variants[1]?.ablatedRaw.includes("Implicits: 1"));

    // Runic Ward and Ward defence headers must be skipped by ablation variant generation.
    const runicHelmRaw = [
      "Rarity: RARE",
      "Lost Coronet",
      "Runeforged Cryptic Crown",
      "Armour: 86",
      "Energy Shield: 24",
      "Runic Ward: 254",
      "Ward: 254",
      "Implicits: 0",
      "+146 to maximum Life",
      "+25 to Intelligence",
    ].join("\n");
    const runicVariants = generateItemAblationVariants(runicHelmRaw, true);
    assert.equal(runicVariants.length, 2);
    assert.equal(
      runicVariants.some((v) => v.lineText.includes("Ward")),
      false,
    );

    // Fast single-batch trade_eval_items path.
    const ablatedFast = await ablateItemAffixes(transport, { slot: "Weapon 1" });
    assert.equal(ablatedFast.evaluationMode, "trade_eval_batch");
    assert.equal(ablatedFast.affixCount, 4);
    assert.equal(ablatedFast.ablations[0]?.affixLine, "150% increased Physical Damage");
    assert.ok((ablatedFast.ablations[0]?.marginalDpsPct ?? 0) > 25);
    assert.equal(ablatedFast.ablations[0]?.isLoadBearing, true);

    // CoW single-batch fallback path when trade_eval_items is unavailable.
    const cowMock = createStatefulMockBridge({ tradeEvalBatchSupported: false });
    const ablatedCow = await ablateItemAffixes(cowMock.transport, { slot: "Weapon 1" });
    assert.equal(ablatedCow.evaluationMode, "cow_single_batch");
    assert.equal(ablatedCow.affixCount, 4);
    assert.equal(ablatedCow.ablations[0]?.affixLine, "150% increased Physical Damage");
    assert.ok((ablatedCow.ablations[0]?.marginalDps ?? 0) > 30000);
  });

  it("evaluates runes and amulet instillations live (tooltip fast path + CoW fallback)", async () => {
    const catalog = loadRealRuneInstillCatalog();
    const { transport } = createStatefulMockBridge();

    const parsedTt = parseTooltipMetricDelta(
      {
        lines: [
          { raw: "Equipping this item will give you:" },
          { raw: "^x33FF77+4,250.5 Combined DPS (+3.4%)" },
        ],
      },
      "CombinedDPS",
    );
    assert.equal(parsedTt.supported, true);
    assert.equal(parsedTt.delta, 4250.5);

    const runeReport = await evaluateRunesLive(transport, {
      catalog,
      slot: "Weapon 1",
      itemType: "Bow",
      metric: "CombinedDPS",
      topLiveEval: 6,
      limit: 5,
    });
    assert.equal(runeReport.evalMode, "live_cow");
    assert.equal(runeReport.kind, "rune");
    assert.ok(runeReport.evaluatedCount > 0);
    assert.ok(runeReport.bisAnchor !== null);

    const instillReport = await evaluateInstillsLive(transport, {
      catalog,
      metric: "CombinedDPS",
      topLiveEval: 6,
      limit: 5,
    });
    assert.equal(instillReport.evalMode, "live_cow");
    assert.equal(instillReport.kind, "instill");
    assert.ok(instillReport.evaluatedCount > 0);
    assert.ok(instillReport.bisAnchor !== null);

    // CoW fallback when item_tooltip fails.
    const cowMock = createStatefulMockBridge({ tooltipSupported: false });
    const runeCow = await evaluateRunesLive(cowMock.transport, {
      catalog,
      slot: "Weapon 1",
      itemType: "Bow",
      metric: "CombinedDPS",
      topLiveEval: 4,
      limit: 4,
    });
    assert.equal(runeCow.evalMode, "live_cow");
    assert.ok(runeCow.warnings.some((w) => w.includes("fell back to BuildTransaction CoW")));
  });
});
