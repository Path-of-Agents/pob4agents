// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { AppError, type BridgeRequest, type BridgeTransport, ok, ownValue } from "@pob4agents/core";
import { type EngineCaps, locatePoe2Assets, readTreeLuaNodes } from "@pob4agents/lua-bridge";
import { parseRuneInstillCatalog } from "@pob4agents/solvers";
import {
  type AnalyzerWorker,
  buildTreePlan,
  createTransportWorkerAdapter,
  diagnoseBuild,
  evaluateInstillsLive,
  parseTreeTopologyFromLua,
  type RuntimeTreeTopology,
  rankTreeWheelsLive,
  scanSpecialJewelRadar,
  whatIfApply,
  whatIfTree,
} from "../src/index.js";

type RpcHandler = (params: Readonly<Record<string, unknown>>) => Record<string, unknown>;

function createTestWorker(
  handlers: Readonly<Record<string, RpcHandler>>,
  caps: Partial<EngineCaps> = {},
): AnalyzerWorker {
  const transport: BridgeTransport = {
    async start() {
      return ok(undefined);
    },
    async request(req: BridgeRequest) {
      const fn = ownValue(handlers, req.method);
      const params = req.params ?? {};
      const result = fn !== undefined ? fn(params) : {};
      return ok({ id: req.id, ok: true, result, durationMs: 1 });
    },
    async health() {
      return ok({ ready: true, backend: "mock" });
    },
    async close() {},
  };
  return createTransportWorkerAdapter(transport, {
    slotName: "main",
    caps: {
      cowSnapshot: caps.cowSnapshot === true,
      clearDerivedCache: false,
      directCalc: false,
      treeTopology: caps.treeTopology === true,
      evalNodePaths: caps.evalNodePaths === true,
      deepAuditProbe: true,
      localeSwitch: false,
      tree10Overlay: false,
    },
  });
}

function loadBundledTree10(): {
  readonly rawLuaText: string;
  readonly topology: RuntimeTreeTopology;
} {
  const assets = locatePoe2Assets();
  const gzPath = path.join(assets.dataDir, "tree_1_0.lua.gz");
  const rawLuaText = zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
  return { rawLuaText, topology: parseTreeTopologyFromLua(rawLuaText, "1_0") };
}

// PoE2 1.0 jewel radii (`outer * 1.2` PassiveTreeJewelDistanceMultiplier).
const TREE_1_0_RUNTIME_RADII = [
  { index: 1, label: "Small", inner: 0, outer: 700, effectiveInner: 0, effectiveOuter: 840 },
  { index: 2, label: "Medium", inner: 0, outer: 805, effectiveInner: 0, effectiveOuter: 966 },
  { index: 3, label: "Large", inner: 0, outer: 910, effectiveInner: 0, effectiveOuter: 1092 },
  { index: 4, label: "Very Large", inner: 0, outer: 1050, effectiveInner: 0, effectiveOuter: 1260 },
  {
    index: 10,
    label: "Variable",
    inner: 980,
    outer: 1190,
    effectiveInner: 1176,
    effectiveOuter: 1428,
  },
] as const;

function topologyToRpcPayload(topology: RuntimeTreeTopology): Record<string, unknown> {
  const nodes: Record<string, unknown>[] = [];
  for (const nd of topology.nodes.values()) {
    nodes.push({
      id: nd.nodeId,
      name: nd.name,
      type: nd.isKeystone
        ? "Keystone"
        : nd.isNotable
          ? "Notable"
          : nd.isJewelSocket
            ? "Socket"
            : nd.isClassStart
              ? "ClassStart"
              : nd.isAscendancyStart
                ? "AscendClassStart"
                : "Normal",
      x: nd.x,
      y: nd.y,
      isJewelSocket: nd.isJewelSocket,
      isKeystone: nd.isKeystone,
      isNotable: nd.isNotable,
      isClassStart: nd.isClassStart,
      isAscendancyStart: nd.isAscendancyStart,
      isAscendancy: nd.isAscendancy,
      ...(nd.ascendancyName !== undefined ? { ascendancyName: nd.ascendancyName } : {}),
      ...(nd.unlockConstraint !== undefined ? { unlockConstraint: nd.unlockConstraint } : {}),
      group: nd.groupId,
      stats: nd.stats,
      neighbors: nd.neighbors,
    });
  }
  return {
    game: "poe2",
    treeVersion: topology.treeVersion,
    nodeCount: nodes.length,
    nodes,
    jewelRadii: TREE_1_0_RUNTIME_RADII,
    maxJewelRadius: 1764,
  };
}

describe("PoE2 1.0 unlockConstraint full-chain governance (real tree_1_0.lua.gz)", () => {
  const { rawLuaText, topology } = loadBundledTree10();
  const topoPayload = topologyToRpcPayload(topology);

  const oracleHiddenNotables = [...topology.nodes.values()].filter(
    (n) => n.isNotable && n.unlockConstraint?.ascendancy === "Oracle",
  );
  const oracleHiddenNotableNames = new Set(oracleHiddenNotables.map((n) => n.name));
  const oracleHiddenNotableIds = new Set(oracleHiddenNotables.map((n) => n.nodeId));

  it("parses all 229 raw unlockConstraint/variantRequirement nodes (197 Oracle / 42 notables + 32 conditional) from tree_1_0.lua.gz", () => {
    const rawUc = readTreeLuaNodes(rawLuaText).filter((n) => n.unlockConstraint !== undefined);
    const rawOracle = rawUc.filter((n) => n.unlockConstraint?.ascendancy === "Oracle");
    const rawNonOracle = rawUc.filter((n) => n.unlockConstraint?.ascendancy !== "Oracle");
    assert.equal(rawUc.length, 229);
    assert.equal(rawOracle.length, 197);
    assert.equal(rawNonOracle.length, 32);

    // Playable topology skips 21 Oracle isOnlyImage wheel-art nodes -> 176 Oracle (all 42 notables) + 32 non-Oracle = 208.
    const playableUc = [...topology.nodes.values()].filter((n) => n.unlockConstraint !== undefined);
    assert.equal(playableUc.length, 208);
    assert.equal(oracleHiddenNotables.length, 42);
    assert.deepEqual(topology.nodes.get(45422)?.unlockConstraint, {
      ascendancy: "Oracle",
      nodes: [5571],
    });
    assert.deepEqual(topology.nodes.get(60267)?.unlockConstraint, {
      nodes: [19195, 4914, 56156],
    });
  });

  it("jewel-radar excludes 45422 (Anger Management), all 42 Oracle notables, and locked 60267 for Duelist1/Master at Arms", async () => {
    const probedNodeIds: number[] = [];
    const worker = createTestWorker(
      {
        get_build_info: () => ({
          classId: 3,
          className: "Duelist",
          ascendClassId: 1,
          ascendClassName: "Master at Arms",
          ascendClassInternalId: "Duelist1",
          level: 88,
          treeVersion: "1_0",
        }),
        get_tree_state: () => ({ allocatedNodes: [50986, 7120] }),
        get_tree_topology: () => topoPayload,
        eval_isolated_node: (p) => {
          const id = Number(ownValue(p, "id"));
          probedNodeIds.push(id);
          return {
            nodeId: id,
            delta: { primaryDps: 1000, primaryDpsPct: 3.5, totalEhp: 200, totalEhpPct: 0.5 },
          };
        },
      },
      { treeTopology: true },
    );

    const radar = await scanSpecialJewelRadar(worker, {
      families: [
        "From Nothing",
        "Controlled Metamorphosis",
        "Time-Lost",
        "Against the Darkness",
        "Megalomaniac",
      ],
      topStage2: 24,
    });

    const scar = radar.candidates.find(
      (c) => c.jewelFamily === "From Nothing" && c.anchorName === "Scarred Faith",
    );
    if (scar !== undefined) {
      assert.equal(scar.unallocatedNotablesInRadius.includes("Anger Management"), false);
    }
    const oasis = radar.candidates.find(
      (c) => c.jewelFamily === "From Nothing" && c.anchorName === "Oasis",
    );
    if (oasis !== undefined) {
      assert.equal(oasis.unallocatedNotablesInRadius.includes("The Cup Runneth Over"), false);
    }

    for (const cand of radar.candidates) {
      for (const notableName of cand.unallocatedNotablesInRadius) {
        assert.equal(
          oracleHiddenNotableNames.has(notableName),
          false,
          `Oracle hidden notable '${notableName}' leaked into ${cand.jewelFamily} (${cand.anchorName ?? cand.socketNodeId})`,
        );
        assert.notEqual(
          notableName,
          "The Cup Runneth Over",
          `Locked 60267 leaked into ${cand.jewelFamily} (${cand.anchorName ?? cand.socketNodeId})`,
        );
      }
    }
    for (const pid of probedNodeIds) {
      assert.equal(
        oracleHiddenNotableIds.has(pid),
        false,
        `Oracle hidden node ${pid} probed in Stage 2`,
      );
      assert.notEqual(pid, 60267, "Locked 60267 probed in Stage 2");
    }
  });

  it("jewel-radar unlocks 45422 ONLY for Oracle with 5571 (and unlocks 60267 when all 3 chalices are allocated)", async () => {
    const runRadar = async (ascendClassName: string, allocatedNodes: number[]) => {
      const worker = createTestWorker(
        {
          get_build_info: () => ({
            className: ascendClassName === "Oracle" ? "Druid" : "Duelist",
            ascendClassName,
            level: 90,
            treeVersion: "1_0",
          }),
          get_tree_state: () => ({ allocatedNodes }),
          get_tree_topology: () => topoPayload,
          eval_isolated_node: (p) => ({
            nodeId: Number(ownValue(p, "id")),
            delta: { primaryDps: 500, primaryDpsPct: 2.0, totalEhp: 100, totalEhpPct: 0.4 },
          }),
        },
        { treeTopology: true },
      );
      return scanSpecialJewelRadar(worker, { families: ["From Nothing"], topStage2: 60 });
    };

    const oracleNo5571 = await runRadar("Oracle", [61525, 42761]);
    const scarNo5571 = oracleNo5571.candidates.find((c) => c.anchorName === "Scarred Faith");
    if (scarNo5571 !== undefined) {
      assert.equal(scarNo5571.unallocatedNotablesInRadius.includes("Anger Management"), false);
    }

    const oracleWith5571 = await runRadar("Oracle", [61525, 42761, 11335, 5571]);
    const scarWith5571 = oracleWith5571.candidates.find((c) => c.anchorName === "Scarred Faith");
    assert.ok(scarWith5571 !== undefined);
    assert.equal(scarWith5571.unallocatedNotablesInRadius.includes("Anger Management"), true);

    const withChalices = await runRadar("Master at Arms", [50986, 19195, 4914, 56156]);
    const oasisUnlocked = withChalices.candidates.find((c) => c.anchorName === "Oasis");
    assert.ok(oasisUnlocked !== undefined);
    assert.equal(oasisUnlocked.unallocatedNotablesInRadius.includes("The Cup Runneth Over"), true);
  });

  it("tree plan, rank-wheels, and diagnose --node-power exclude locked Oracle & 60267 nodes", async () => {
    const startNeighbor = topology.nodes.get(50986)?.neighbors[0] ?? 7120;
    const allocatedNodes = [50986, startNeighbor];
    const fakePowerReport = [
      {
        id: 45422,
        name: "Anger Management",
        type: "Notable",
        allocated: false,
        power: 95,
        pathPower: 45,
        pathDist: 2,
      },
      {
        id: 60267,
        name: "The Cup Runneth Over",
        type: "Notable",
        allocated: false,
        power: 90,
        pathPower: 40,
        pathDist: 2,
      },
      ...oracleHiddenNotables.slice(0, 10).map((n) => ({
        id: n.nodeId,
        name: n.name,
        type: "Notable",
        allocated: false,
        power: 80,
        pathPower: 35,
        pathDist: 2,
      })),
    ];
    const worker = createTestWorker(
      {
        get_build_info: () => ({
          classId: 3,
          className: "Duelist",
          ascendClassId: 1,
          ascendClassName: "Master at Arms",
          level: 88,
          treeVersion: "1_0",
          points: { used: 2, usedMax: 110, ascUsed: 0, ascMax: 8 },
        }),
        get_tree_state: () => ({ allocatedNodes, overrides: {} }),
        get_tree_topology: () => topoPayload,
        node_power: () => ({
          game: "poe2",
          stat: "CombinedDPS",
          classId: 3,
          className: "Duelist",
          report: fakePowerReport,
        }),
        eval_node_paths: (p) => {
          const rawCands = ownValue(p, "candidates");
          const cands = Array.isArray(rawCands) ? rawCands : [];
          return {
            useFullDPS: false,
            baseStats: { CombinedDPS: 100000, TotalEHP: 20000 },
            evaluatedCount: cands.length,
            elapsedMs: 1,
            results: cands.map((c) => ({
              key: typeof c === "object" && c !== null ? String(ownValue(c, "key") ?? "") : "",
              mode: "add",
              nodeCount: 1,
              outputStats: { CombinedDPS: 105000, TotalEHP: 20500 },
              deltas: { CombinedDPS: 5000, TotalEHP: 500 },
            })),
          };
        },
        list_items: () => ({ slots: [], items: [] }),
        list_skills: () => ({ mainSocketGroup: 1, groups: [] }),
        list_specs: () => ({ activeSpec: 1, specs: [] }),
      },
      { treeTopology: true, evalNodePaths: true },
    );

    const plan = await buildTreePlan(worker, { limit: 15, maxPoints: 12 });
    const allGlobalIds = [
      ...plan.globalPassives.near,
      ...plan.globalPassives.mid,
      ...plan.globalPassives.far,
    ].map((x) => x.nodeId);
    for (const id of allGlobalIds) {
      assert.equal(oracleHiddenNotableIds.has(id), false);
      assert.notEqual(id, 60267);
    }
    for (const w of plan.wheels.wheels) {
      for (const nid of [...w.notableIds, ...w.pathNodeIds]) {
        assert.equal(oracleHiddenNotableIds.has(nid), false);
        assert.notEqual(nid, 60267);
      }
    }

    const wheelsLive = await rankTreeWheelsLive(worker, { limit: 20, maxPoints: 12 });
    for (const w of wheelsLive.wheels) {
      for (const nid of [...w.notableIds, ...w.pathNodeIds]) {
        assert.equal(oracleHiddenNotableIds.has(nid), false);
        assert.notEqual(nid, 60267);
      }
    }

    const diag = await diagnoseBuild(worker, { includeNodePower: true });
    const topNodes = Array.isArray(diag.nodePower?.topNodes) ? diag.nodePower.topNodes : [];
    for (const row of topNodes) {
      const id = typeof row === "object" && row !== null ? Number(ownValue(row, "id")) : 0;
      assert.equal(oracleHiddenNotableIds.has(id), false);
      assert.notEqual(id, 60267);
    }
  });

  it("evaluateInstillsLive filters locked Oracle & 60267 candidates and never falls back to locked nodes", async () => {
    const parsedCatalog = parseRuneInstillCatalog({
      version: "1.0",
      runes: [],
      emotions: [
        {
          short: "Greed",
          legacy_name: "Distilled Greed",
          live_name: "Liquid Greed",
          metadata_id: "Metadata/Items/Currency/DistilledEmotionGreed",
          tier_level: 1,
          zh_cn: "贪婪",
          zh_tw: "貪婪",
        },
      ],
      excluded_jewel_emotions: [],
      instills: [
        {
          name: "Anger Management",
          zh_cn: "怒气掌控",
          node_id: 45422,
          recipe: ["Greed", "Greed", "Greed"],
          stats: ["+15 to Maximum Rage", "40% increased Attack Damage"],
        },
        {
          name: "The Cup Runneth Over",
          zh_cn: "满溢之杯",
          node_id: 60267,
          recipe: ["Greed", "Greed", "Greed"],
          stats: ["30% increased Attack Damage"],
        },
      ],
      spirit_supports: [],
      gold_respec_prices: [],
    });
    assert.equal(parsedCatalog.ok, true);
    if (!parsedCatalog.ok) return;
    const catalog = parsedCatalog.value;

    const amuletRaw = "Rarity: RARE\nTest Amulet\nAmber Amulet\nImplicits: 0\n+20 to Strength";
    const duelistWorker = createTestWorker(
      {
        get_build_info: () => ({
          className: "Duelist",
          ascendClassName: "Master at Arms",
          treeVersion: "1_0",
        }),
        get_tree_state: () => ({ allocatedNodes: [50986] }),
        get_tree_topology: () => topoPayload,
        list_items: () => ({
          slots: [{ name: "Amulet", selItemId: 1 }],
          items: [{ id: 1, name: "Test Amulet", raw: amuletRaw }],
        }),
        item_raw: () => ({ raw: amuletRaw }),
      },
      { treeTopology: true },
    );

    const duelistReport = await evaluateInstillsLive(duelistWorker, {
      catalog,
      metric: "CombinedDPS",
    });
    assert.equal(duelistReport.topCandidates.length, 0);

    const oracleWorker = createTestWorker(
      {
        get_build_info: () => ({
          className: "Druid",
          ascendClassName: "Oracle",
          treeVersion: "1_0",
        }),
        get_tree_state: () => ({ allocatedNodes: [61525, 42761, 11335, 5571] }),
        get_tree_topology: () => topoPayload,
        list_items: () => ({
          slots: [{ name: "Amulet", selItemId: 1 }],
          items: [{ id: 1, name: "Test Amulet", raw: amuletRaw }],
        }),
        item_raw: () => ({ raw: amuletRaw }),
      },
      { treeTopology: true },
    );

    const oracleReport = await evaluateInstillsLive(oracleWorker, {
      catalog,
      metric: "CombinedDPS",
    });
    assert.deepEqual(
      oracleReport.topCandidates.map((c) => c.name),
      ["Anger Management"],
    );
  });

  it("what-if tree / apply blocks locked nodes with zero residue, and allows & orders prerequisite+target batches", async () => {
    const makeStatefulWorker = (ascendClassName: string, initialAlloc: number[]) => {
      let alloc = new Set<number>(initialAlloc);
      const clickLog: number[] = [];
      const toggleLog: number[] = [];
      const snapshots = new Map<string, Set<number>>();
      let snapSeq = 0;

      const worker = createTestWorker(
        {
          get_build_info: () => ({
            className: ascendClassName === "Oracle" ? "Druid" : "Duelist",
            ascendClassName,
            level: 88,
            treeVersion: "1_0",
          }),
          get_tree_state: () => ({ allocatedNodes: [...alloc], overrides: {} }),
          get_tree_topology: () => topoPayload,
          cow_snapshot: () => {
            snapSeq += 1;
            const snapId = `snap_${snapSeq}`;
            snapshots.set(snapId, new Set(alloc));
            return { ok: true, snapId };
          },
          cow_restore: (p) => {
            const snapId = String(ownValue(p, "snapId") ?? "");
            const saved = snapshots.get(snapId);
            if (saved !== undefined) alloc = new Set(saved);
            return { ok: true };
          },
          cow_drop: (p) => {
            snapshots.delete(String(ownValue(p, "snapId") ?? ""));
            return { ok: true };
          },
          tree_click: (p) => {
            const id = Number(ownValue(p, "id"));
            clickLog.push(id);
            if (alloc.has(id)) alloc.delete(id);
            else alloc.add(id);
            return { ok: true, changed: true, allocatedNodes: [...alloc] };
          },
          toggle_isolated_node: (p) => {
            const id = Number(ownValue(p, "id"));
            toggleLog.push(id);
            if (alloc.has(id)) alloc.delete(id);
            else alloc.add(id);
            return { ok: true, changed: true, op: "add" };
          },
          eval_isolated_node: (p) => ({ nodeId: Number(ownValue(p, "id")), name: "Node" }),
          get_stats: () => ({
            stats: { CombinedDPS: 100000 + alloc.size * 1000, TotalEHP: 20000 },
          }),
        },
        { treeTopology: true, cowSnapshot: true },
      );
      return { worker, clickLog, toggleLog, getAlloc: () => [...alloc] };
    };

    const duelist = makeStatefulWorker("Master at Arms", [50986]);
    await assert.rejects(
      () => whatIfTree(duelist.worker, { treeNode: 45422 }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        /unlockConstraint/i.test(err.message) &&
        /Oracle/i.test(err.message) &&
        /5571/.test(err.message),
    );
    await assert.rejects(
      () => whatIfTree(duelist.worker, { treeNode: 45422, anointPreview: true }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        /unlockConstraint/i.test(err.message),
    );
    assert.deepEqual(duelist.clickLog, []);
    assert.deepEqual(duelist.toggleLog, []);
    assert.deepEqual(duelist.getAlloc(), [50986]);

    const oracleNo5571 = makeStatefulWorker("Oracle", [61525, 42761]);
    await assert.rejects(
      () => whatIfTree(oracleNo5571.worker, { treeNode: 45422 }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        /unlockConstraint/i.test(err.message) &&
        /5571/.test(err.message),
    );
    const oracleWith5571 = makeStatefulWorker("Oracle", [61525, 42761, 11335, 5571]);
    const okOracle = await whatIfTree(oracleWith5571.worker, { treeNode: 45422 });
    assert.equal(okOracle.ok, true);
    assert.deepEqual(oracleWith5571.clickLog, [45422]);

    const duelistBatch = makeStatefulWorker("Master at Arms", [50986]);
    await assert.rejects(
      () => whatIfTree(duelistBatch.worker, { addNodes: [19195, 60267] }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        /unlockConstraint/i.test(err.message) &&
        /4914/.test(err.message) &&
        /56156/.test(err.message),
    );
    assert.deepEqual(duelistBatch.clickLog, []);

    const okBatch = await whatIfApply(
      duelistBatch.worker,
      { addNodes: [60267, 56156, 4914, 19195] },
      { apply: false },
    );
    assert.equal(okBatch.ok, true);
    const batchClicks: readonly number[] = duelistBatch.clickLog;
    assert.equal(batchClicks.indexOf(60267), 3);
    assert.deepEqual(duelistBatch.getAlloc(), [50986]);

    const brotherhood = makeStatefulWorker("Master at Arms", [50986]);
    const okBro = await whatIfTree(brotherhood.worker, { addNodes: [49819, 10451, 20677] });
    assert.equal(okBro.ok, true);
    assert.deepEqual(brotherhood.clickLog, [20677, 10451, 49819]);
  });

  it("parses native 1_0 variantRequirement from tree.lua and guards what-if tree (satisfied vs unsatisfied)", async () => {
    const miniVariantLua = `return {
      groups = { [1] = { x = 0, y = 0, orbits = { 1 } } },
      constants = { orbitRadii = { [1] = 0, [2] = 82 }, skillsPerOrbit = { [1] = 1, [2] = 6 } },
      nodes = {
        [635] = { name = "Warband", ascendancyName = "Master at Arms", isNotable = true, group = 1, orbit = 0, orbitIndex = 0, connections = { [1] = { id = 15234 } } },
        [15234] = {
          name = "Molten Offering",
          ascendancyName = "Master at Arms",
          isNotable = true,
          group = 1,
          orbit = 1,
          orbitIndex = 0,
          variantRequirement = { effectId = 19007, nodeId = 635 },
          connections = { [1] = { id = 635 } },
        },
        [2350] = {
          name = "Unrevealed Warband Passive",
          ascendancyName = "Master at Arms",
          isNotable = true,
          group = 1,
          orbit = 1,
          orbitIndex = 1,
          variantRequirement = { nodeId = 635 },
          connections = { [1] = { id = 635 } },
        },
      },
    }`;
    const variantTopo = parseTreeTopologyFromLua(miniVariantLua, "1_0");
    assert.deepEqual(variantTopo.nodes.get(15234)?.unlockConstraint, {
      nodes: [],
      variantRequirement: { nodeId: 635, effectId: 19007 },
    });
    assert.deepEqual(variantTopo.nodes.get(2350)?.unlockConstraint, {
      nodes: [],
      variantRequirement: { nodeId: 635 },
    });
    const variantPayload = topologyToRpcPayload(variantTopo);

    const makeVariantWorker = (
      initialAlloc: readonly number[],
      variantOverrides?: Record<string, number>,
    ) => {
      let alloc = new Set<number>(initialAlloc);
      const snapshots = new Map<string, Set<number>>();
      let snapSeq = 0;
      const clickLog: number[] = [];
      const worker = createTestWorker(
        {
          get_build_info: () => ({
            className: "Duelist",
            ascendClassName: "Master at Arms",
            ascendClassInternalId: "Duelist1",
            treeVersion: "1_0",
          }),
          get_tree_state: () => ({
            allocatedNodes: [...alloc],
            ...(variantOverrides !== undefined ? { variantOverrides } : {}),
          }),
          get_tree_topology: () => variantPayload,
          cow_snapshot: () => {
            snapSeq += 1;
            const snapId = `vsnap_${snapSeq}`;
            snapshots.set(snapId, new Set(alloc));
            return { ok: true, snapId };
          },
          cow_restore: (p) => {
            const snapId = String(ownValue(p, "snapId") ?? "");
            const saved = snapshots.get(snapId);
            if (saved !== undefined) alloc = new Set(saved);
            return { ok: true };
          },
          cow_drop: (p) => {
            snapshots.delete(String(ownValue(p, "snapId") ?? ""));
            return { ok: true };
          },
          tree_click: (p) => {
            const id = Number(ownValue(p, "id"));
            clickLog.push(id);
            alloc.add(id);
            return { ok: true, changed: true, allocatedNodes: [...alloc] };
          },
          eval_isolated_node: (p) => ({
            nodeId: Number(ownValue(p, "id")),
            name: "Molten Offering",
          }),
          get_stats: () => ({
            stats: { CombinedDPS: 100000 + alloc.size * 1000, TotalEHP: 20000 },
          }),
        },
        { treeTopology: true, cowSnapshot: true },
      );
      return { worker, clickLog, getAlloc: () => [...alloc] };
    };

    // Unsatisfied: 635 allocated, no variant selected -> explicit variantRequirement error, 0 clicks.
    const locked = makeVariantWorker([635]);
    await assert.rejects(
      () => whatIfTree(locked.worker, { treeNode: 15234 }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        /variantRequirement/i.test(err.message) &&
        /635/.test(err.message) &&
        /19007/.test(err.message),
    );
    assert.deepEqual(locked.clickLog, []);

    // Satisfied: 635 allocated with variantOverrides[635] = 19007 -> allowed cleanly!
    const unlocked = makeVariantWorker([635], { "635": 19007 });
    const res = await whatIfTree(unlocked.worker, { treeNode: 15234 });
    assert.equal(res.ok, true);
    assert.deepEqual(unlocked.clickLog, [15234]);

    // Blank placeholder node (no effectId) remains blocked even when 19007 is selected.
    await assert.rejects(
      () => whatIfTree(unlocked.worker, { treeNode: 2350 }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        /placeholder/i.test(err.message),
    );
  });
});
