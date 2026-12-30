// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  computeShortestPathHops,
  createInMemorySlotHistory,
  createTransportWorkerAdapter,
  optimizeCraftForSlot,
  orchestrateBuyVsCraft,
  orchestrateCraftV2,
  parseTreeTopologyFromLua,
  runWhatIf,
  runWhatIfVariants,
  type SecurableMarketPricer,
  scanSpecialJewelRadar,
  whatIfApply,
  whatIfConfig,
  whatIfEquip,
  whatIfSkill,
  whatIfTree,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, xmlToShareCode } from "@pob4agents/core";
import { CraftDataStore, ModPoolEngine, parseCraftingDataCatalog } from "@pob4agents/craft";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { buildQueryFromSpecialJewelDescriptor } from "@pob4agents/market";
import { TRADE2_LOCKED_STATUS, WhatIfOutputSchema } from "@pob4agents/schema";
import { createStatefulMockBridge, GOLDEN_MAIN_XML } from "./mock_bridge.js";

function parseJsonUnknown(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function loadRealCraftEngine(): ModPoolEngine {
  const assets = locatePoe2Assets();
  const modsView = parseJsonUnknown(
    zlib
      .gunzipSync(fs.readFileSync(path.join(assets.dataDir, "modsview_weights.json.gz")))
      .toString("utf8"),
  );
  const enBases = parseJsonUnknown(
    zlib
      .gunzipSync(fs.readFileSync(path.join(assets.dataDir, "poe2_en_bases.json.gz")))
      .toString("utf8"),
  );
  const overrides = parseJsonUnknown(
    fs.readFileSync(path.join(assets.dataDir, "weights_overrides.json"), "utf8"),
  );
  const parsed = parseCraftingDataCatalog({ modsView, enBases, overrides });
  return new ModPoolEngine(new CraftDataStore(parsed));
}

function assertNoOpError(err: unknown): boolean {
  assert.ok(err instanceof AppError);
  assert.equal(err.code, "POE2-NO-OP");
  assert.equal(err.exitCode, EXIT_CODES.INVALID_ARGS);
  assert.equal(err.exitCode, 1);
  return true;
}

describe("@pob4agents/analyzer — CoW what-if, #TG-TS3 POE2-NO-OP, #34-B4, #14 radar & #23/#18 craft", () => {
  it("enforces #TG-TS3 POE2-NO-OP (exit 1) on empty ops, empty variants, 0-match modEdits & no-op set_skill_weapon_set", async () => {
    const { transport } = createStatefulMockBridge();
    const history = createInMemorySlotHistory("main", xmlToShareCode(GOLDEN_MAIN_XML));
    const worker = createTransportWorkerAdapter(transport, {
      lastGoodCode: xmlToShareCode(GOLDEN_MAIN_XML),
      slotHistory: history,
    });

    await assert.rejects(() => runWhatIf(worker, {}), assertNoOpError);
    await assert.rejects(() => runWhatIf(worker, { ops: [] }), assertNoOpError);
    await assert.rejects(() => runWhatIf(worker, { variants: [] }), assertNoOpError);
    await assert.rejects(() => runWhatIfVariants(worker, []), assertNoOpError);

    // 0-matching modEdit on equipped item & customMods.
    await assert.rejects(
      () =>
        whatIfEquip(worker, {
          modEdits: [{ slot: "Weapon 1", match: "Nonexistent Modifier XYZ", replace: "Ignored" }],
        }),
      assertNoOpError,
    );
    await assert.rejects(
      () =>
        whatIfConfig(worker, {
          modEdits: [{ target: "custom_mods", match: "Nonexistent Line", remove: true }],
        }),
      assertNoOpError,
    );

    // No-op set_skill_weapon_set: group #1 is already set1=true, set2=true.
    await assert.rejects(
      () => whatIfSkill(worker, { gemGroup: 1, set1: true, set2: true }),
      assertNoOpError,
    );
    // No-op set_skill_weapon_set: 0 matching skill groups (index 99).
    await assert.rejects(() => whatIfSkill(worker, { gemGroup: 99, set1: false }), assertNoOpError);
    // No-op level (already level 92) & unreachable tree node (9999).
    await assert.rejects(() => whatIfConfig(worker, { level: 92 }), assertNoOpError);
    await assert.rejects(() => whatIfTree(worker, { treeNode: 9999 }), assertNoOpError);

    // P1-2: Duplicate equip of already-equipped item (including clipboard headers / Unique ID / CRLF) -> POE2-NO-OP!
    const dupBowClipboard = [
      "Item Class: Bow",
      "Rarity: Rare",
      "Doom Bow",
      "Warmonger Bow",
      "Unique ID: deadbeef0123456789",
      "Item ID: 99",
      "--------",
      "Sockets: S S",
      "Implicits: 1",
      "--------",
      "+25% to Critical Hit Chance",
      "150% increased Physical Damage",
      "+90 to Maximum Life",
      "+35% to Fire Resistance",
    ].join("\r\n");
    await assert.rejects(
      () => whatIfEquip(worker, { slot: "Weapon 1", itemText: dupBowClipboard }),
      assertNoOpError,
    );
    // Unequip already-empty slot & same weaponSwap -> POE2-NO-OP!
    await assert.rejects(() => whatIfEquip(worker, { unequipSlot: "Ring 1" }), assertNoOpError);
    await assert.rejects(() => whatIfEquip(worker, { weaponSwap: false }), assertNoOpError);

    // Already-allocated tree node MUST reject with POE2-NO-OP and NEVER silently deallocate,
    // including when paired with --alloc-mode on a main-tree node or matching weapon-set mode!
    await assert.rejects(() => whatIfTree(worker, { treeNode: 10 }), assertNoOpError);
    await assert.rejects(() => whatIfTree(worker, { treeNode: 10, allocMode: 1 }), assertNoOpError);
    await assert.rejects(() => whatIfTree(worker, { treeNode: 20, allocMode: 1 }), assertNoOpError);
    await assert.rejects(
      () => whatIfTree(worker, { treeNode: 9999, allocMode: 1 }),
      assertNoOpError,
    );
    await assert.rejects(() => whatIfTree(worker, { addNodes: [10, 40] }), assertNoOpError);
    await assert.rejects(
      () => whatIfTree(worker, { addNodes: [10, 40], allocMode: 1 }),
      assertNoOpError,
    );
    await assert.rejects(() => whatIfTree(worker, { removeNodes: [998, 999] }), assertNoOpError);
    await assert.rejects(() => whatIfTree(worker, { allocMode: 0 }), assertNoOpError);

    // Genuine allocMode transitions: unallocated -> WS1 and WS1 (node 20) -> WS2 succeed in CoW.
    const allocWs1 = await whatIfTree(worker, { treeNode: 55, allocMode: 1 });
    assert.equal(allocWs1.applied, false);
    assert.equal(
      allocWs1.ops.some((o) => o.op === "tree_click" && o.noOp === false),
      true,
    );
    const switchWs1ToWs2 = await whatIfTree(worker, { treeNode: 20, allocMode: 2 });
    assert.equal(switchWs1ToWs2.applied, false);
    assert.equal(
      switchWs1ToWs2.ops.some((o) => o.op === "tree_click" && o.noOp === false),
      true,
    );

    // Failed WS switch in batch `--add-nodes` + `--alloc-mode` (e.g. +5 Attribute node blocked on
    // second click) MUST reject with POE2-NO-OP and roll back without silently deleting the node!
    const blockedWsMock = createStatefulMockBridge({
      allocatedNodes: [1, 10, 20, 25, 30, 40],
      nodeModes: { "1": 0, "10": 0, "20": 1, "25": 1, "30": 2, "40": 0 },
      reallocateBlockedNodeIds: [25],
    });
    const blockedWsWorker = createTransportWorkerAdapter(blockedWsMock.transport, {
      caps: { cowSnapshot: true },
      lastGoodCode: xmlToShareCode(GOLDEN_MAIN_XML),
    });
    await assert.rejects(
      () => whatIfTree(blockedWsWorker, { addNodes: [25], allocMode: 2 }),
      assertNoOpError,
    );
    assert.equal(blockedWsMock.getState().allocatedNodes.includes(25), true);
    assert.equal(blockedWsMock.getState().nodeModes["25"], 1);

    // Compound `--apply` combining a valid mutation with a no-op `--alloc-mode` tree op MUST
    // restore `spec.allocMode` to its pre-call value instead of leaving the brush mode mutated!
    const compoundMock = createStatefulMockBridge();
    const compoundWorker = createTransportWorkerAdapter(compoundMock.transport, {
      caps: { cowSnapshot: true },
      lastGoodCode: xmlToShareCode(GOLDEN_MAIN_XML),
    });
    const compoundRes = await whatIfApply(compoundWorker, {
      config: { level: 93 },
      tree: { tree_node: 10, alloc_mode: 1 },
    });
    assert.equal(compoundRes.applied, true);
    assert.equal(compoundMock.getState().level, 93);
    assert.equal(compoundMock.getState().allocMode, 0);

    // Explicit removal of an allocated node succeeds cleanly in CoW and restores afterwards.
    const explicitRemove = await whatIfTree(worker, { treeNode: 40, treeAction: "remove" });
    assert.equal(explicitRemove.applied, false);
    assert.equal(explicitRemove.ops[0]?.noOp, false);
    const signedRemove = await runWhatIf(worker, { tree: { tree_node: -40 } });
    assert.equal(signedRemove.ops[0]?.noOp, false);

    // P1-2: Same-state skill gem / config / customMods / apply -> POE2-NO-OP!
    await assert.rejects(
      () =>
        whatIfSkill(worker, {
          gemGroup: 1,
          gemIndex: 1,
          gemLevel: 20,
          gemQuality: 16,
          gemEnabled: true,
        }),
      assertNoOpError,
    );
    await assert.rejects(
      () => whatIfConfig(worker, { configKey: "enemyIsBoss", configValue: "Pinnacle" }),
      assertNoOpError,
    );
    await assert.rejects(() => whatIfConfig(worker, { customMods: "" }), assertNoOpError);
    await assert.rejects(
      () => whatIfApply(worker, { config: { level: 92 }, tree: { tree_node: 10 } }),
      assertNoOpError,
    );

    // Undo/redo history must remain 100% untouched after rejected no-ops!
    assert.equal(history.getDepths().undoDepth, 0);
    assert.equal(history.getRevision(), 0);
  });

  it("executes CoW what-if domains, isolates #34-B4 Tribute drift, surfaces restoreFallback & protects undo/redo on apply", async () => {
    // 1. #34-B4 clearable Tribute drift -> zero drift after flush, NO fallback needed.
    const clearable = createStatefulMockBridge({ simulateClearableTributeDrift: true });
    const wClear = createTransportWorkerAdapter(clearable.transport, {
      caps: { cowSnapshot: true, clearDerivedCache: true },
      lastGoodCode: xmlToShareCode(GOLDEN_MAIN_XML),
    });
    const resConfig = await whatIfConfig(wClear, { level: 95 });
    const validated = WhatIfOutputSchema.parse(resConfig);
    assert.equal(validated.applied, false);
    assert.equal(resConfig.verified, true);
    assert.equal(resConfig.restoreFallback, undefined);
    assert.equal(clearable.getState().stats.Tribute, 100);
    assert.equal(clearable.getState().level, 92);

    // 2. #34-B4 persistent drift -> falls back to re-import and surfaces restoreFallback transparently!
    const persistent = createStatefulMockBridge({ simulatePersistentTributeDrift: true });
    const wPersist = createTransportWorkerAdapter(persistent.transport, {
      caps: { cowSnapshot: true },
      lastGoodCode: xmlToShareCode(GOLDEN_MAIN_XML),
    });
    const resFallback = await whatIfConfig(wPersist, { level: 95 });
    assert.equal(resFallback.verified, true);
    assert.ok(
      typeof resFallback.restoreFallback === "string" &&
        resFallback.restoreFallback.includes("Tribute"),
    );

    // 3. Nested `what-if apply` commits cleanly & updates undo/redo history.
    const applyMock = createStatefulMockBridge();
    const initialCode = xmlToShareCode(GOLDEN_MAIN_XML);
    const history = createInMemorySlotHistory("main", initialCode);
    const wApply = createTransportWorkerAdapter(applyMock.transport, {
      lastGoodCode: initialCode,
      slotHistory: history,
    });
    const applied = await whatIfApply(wApply, {
      config: { level: 95, usePowerCharges: true },
      skill: { group: 2, set2: true },
      tree: { node: 50 },
    });
    assert.equal(applied.applied, true);
    assert.equal(applied.ops.length, 4);
    assert.equal(applied.undoDepth, 1);
    assert.equal(applied.redoDepth, 0);
    assert.equal(applyMock.getState().level, 95);
    assert.equal(applyMock.getState().skillWeaponSets[1]?.set2, true);
    const undone = history.undo(wApply.lastGoodCode ?? "");
    assert.equal(undone, initialCode);
    assert.equal(history.getDepths().redoDepth, 1);
  });

  it("runs #14 anti-1.0 dynamic special jewel radar (0 hardcoded sockets, Megalomaniac explicit domain, R-01 no seed LUT)", async () => {
    // Synthetic PoE2 1.0 tree.lua with brand-new dynamic jewel sockets & keystone!
    const syntheticTree10Lua = `return {
      jewelSlots = { [1] = 77001, [2] = 77002 },
      groups = {
        [1] = { x = 0, y = 0 },
        [2] = { x = 400, y = 0 },
        [3] = { x = 3500, y = 0 },
      },
      nodes = {
        [100] = { name = "Shadow Start", classStartIndex = 6, x = 0, y = 0, connections = { [1] = { id = 101, orbit = 7 } } },
        [101] = { name = "Small Node A", x = 200, y = 0, connections = { [1] = { id = 100, orbit = 7 }, [2] = { id = 102, orbit = 2 }, [3] = { id = 77001, orbit = -4 } } },
        [102] = { name = "Deadly Precision", isNotable = true, x = 350, y = 100, connections = { [1] = { id = 101, orbit = 7 }, [2] = { id = 103, orbit = 2 } } },
        [103] = { name = "Vicious Aim", isNotable = true, x = 450, y = -120, connections = { [1] = { id = 102, orbit = 7 }, [2] = { id = 77002, orbit = 2 } } },
        [77001] = { name = "Jewel Socket", isJewelSocket = true, x = 300, y = 0, connections = { [1] = { id = 101, orbit = 7 } } },
        [77002] = { name = "Jewel Socket", isJewelSocket = true, x = 3400, y = 0, connections = { [1] = { id = 103, orbit = 7 } } },
        [88001] = { name = "Giant's Blood", isKeystone = true, x = 400, y = 50, connections = { [1] = { id = 102, orbit = 7 } } },
      },
    }`;
    const topo = parseTreeTopologyFromLua(syntheticTree10Lua, "1_0");
    assert.deepEqual(
      topo.jewelSockets.map((s) => s.nodeId),
      [77001, 77002],
    );
    // Array indexes and orbit values in `connections` are not node ids.
    assert.deepEqual(topo.nodes.get(101)?.neighbors, [100, 102, 77001]);
    assert.equal(computeShortestPathHops(topo, [100], 77002), 4);

    const { transport } = createStatefulMockBridge({
      treeVersion: "1_0",
      allocatedNodes: [100, 101, 102],
    });
    const radar = await scanSpecialJewelRadar(transport, {
      topologyOverride: topo,
      includeTimelessQuery: true,
      mainSkillName: "Galvanic Shards",
    });

    assert.equal(radar.hardcodedSocketsUsed, false);
    assert.equal(radar.timelessSeedLutFabricated, false);
    assert.equal(radar.discoveredSocketCount, 2);
    assert.deepEqual(radar.discoveredSocketIds, [77001, 77002]);
    assert.ok(radar.r01Disclosure.includes("R-01"));
    assert.ok(radar.r01Disclosure.includes("Zero-LUT TinyMT32"));
    assert.ok(radar.r01Disclosure.includes("NOT fabricated"));
    assert.ok(radar.warnings.some((w) => w.includes("R-01")));

    // Verify Megalomaniac uses STRICT `explicit` domain (`explicit.stat_2954116742|*`), NEVER `enchant`.
    const megalo = radar.candidates.find((c) => c.jewelFamily === "Megalomaniac");
    assert.ok(megalo !== undefined);
    assert.equal(megalo.tradeQuery.statDomain, "explicit");
    assert.equal(megalo.tradeQuery.status.option, TRADE2_LOCKED_STATUS);
    assert.ok(
      megalo.tradeQuery.statFilters.every(
        (f) => f.id.startsWith("explicit.stat_2954116742|") && !f.id.startsWith("enchant."),
      ),
    );

    // Verify From Nothing, Time-Lost, Prism of Belief, Heart of the Well, Flesh Crucible, Split Personality, Voices.
    const familiesFound = new Set(radar.candidates.map((c) => c.jewelFamily));
    for (const fam of [
      "From Nothing",
      "Time-Lost",
      "Prism of Belief",
      "Heart of the Well",
      "Flesh Crucible",
      "Split Personality",
      "Voices",
      "Megalomaniac",
    ] as const) {
      assert.ok(familiesFound.has(fam), `Expected jewel family '${fam}' in radar results`);
    }
    assert.ok(radar.candidates.every((c) => c.tradeQuery.status.option === "securable"));
    assert.equal(radar.tradeDescriptors.length, radar.candidates.length);
    for (const desc of radar.tradeDescriptors) {
      assert.equal(desc.status.option, "securable");
      const built = buildQueryFromSpecialJewelDescriptor(desc, {
        realm: "intl",
        league: "Forbidden Rites",
      });
      assert.equal(built.queryPayload.query.status.option, "securable");
      assert.ok(built.tradeUrl.startsWith("https://www.pathofexile.com/trade2/search/poe2/"));
    }
  });

  it("orchestrates #23 Buy-vs-Craft & #18 craft for-slot with securable-locked injected pricer", async () => {
    const engine = loadRealCraftEngine();
    const seenStatuses: string[] = [];

    const pricer: SecurableMarketPricer = {
      async quoteFinishedItem(req) {
        seenStatuses.push(req.statusOption);
        return {
          statusOption: TRADE2_LOCKED_STATUS,
          authTier: "guest",
          medianEx: 45,
          sampleCount: 12,
          tradeUrl: "https://www.pathofexile.com/trade2/search/poe2/Standard",
        };
      },
      async quoteFracturedBase(req) {
        seenStatuses.push(req.statusOption);
        return {
          statusOption: TRADE2_LOCKED_STATUS,
          authTier: "guest",
          medianEx: 120,
          sampleCount: 5,
        };
      },
      async quoteNormalBase(req) {
        seenStatuses.push(req.statusOption);
        return {
          statusOption: TRADE2_LOCKED_STATUS,
          authTier: "guest",
          medianEx: 3,
          sampleCount: 20,
        };
      },
    };

    const bvc = await orchestrateBuyVsCraft({
      engine,
      baseName: "Warmonger Bow",
      ilvl: 82,
      targets: ["increased Physical Damage", "Adds Physical Damage"],
      pricer,
      nSims: 120,
    });
    assert.equal(bvc.securableLocked, true);
    assert.equal(bvc.authTier, "guest");
    assert.ok(bvc.comparison !== null);
    assert.equal(bvc.comparison.recommendation, "buy_finished");
    assert.ok(seenStatuses.length >= 2 && seenStatuses.every((s) => s === "securable"));

    const { transport } = createStatefulMockBridge();
    const forSlot = await optimizeCraftForSlot({
      slot: "Weapon 1",
      budgetEx: 200,
      engine,
      worker: transport,
      pricer,
      candidates: [
        {
          label: "Budget Phys Bow",
          baseName: "Warmonger Bow",
          ilvl: 82,
          targets: ["increased Physical Damage"],
        },
        {
          label: "Double Phys Bow",
          baseName: "Warmonger Bow",
          ilvl: 82,
          targets: ["increased Physical Damage", "Adds Physical Damage"],
        },
      ],
      nSims: 100,
    });
    assert.equal(forSlot.securableLocked, true);
    assert.equal(forSlot.gradientUsed, true);
    assert.equal(forSlot.candidates.length, 2);
    assert.ok(forSlot.withinBudgetCount >= 1);
    assert.ok(forSlot.candidates[0]?.optimalIlvl !== null);
  });

  it("propagates deterministic finite Why-A-beats-B rejectedAlternatives through orchestrateCraftV2", async () => {
    const engine = loadRealCraftEngine();
    const res = await orchestrateCraftV2({
      engine,
      baseName: "Attuned Wand",
      ilvl: 82,
      goalSet: { mustHave: ["T2 Gain Extra Lightning Damage", "T2 Cast Speed"] },
      nSims: 60,
      seed: 42,
    });
    assert.equal(res.ok, true);
    assert.equal(res.securableLocked, true);
    assert.equal(res.plan.feasible, true);
    assert.ok(
      res.plan.rejectedAlternatives.length >= 1 && res.plan.rejectedAlternatives.length <= 2,
    );
    for (const alt of res.plan.rejectedAlternatives) {
      assert.ok(Number.isFinite(alt.recommended.expectedTotalCostEx));
      assert.ok(Number.isFinite(alt.rejected.expectedTotalCostEx));
      assert.ok(alt.summary.length > 0);
    }
  });
});
