// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildSummary,
  buildTreeScene,
  inspectAllocatedTree,
  loadOfflineRoutingTree,
  loadTreeVizBaseMap,
  preparePruneBranchInventory,
  renderTreeSceneHtml,
  renderTreeSceneSvg,
  resolveOfflineGraphForClass,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok } from "@pob4agents/core";
import {
  ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS,
  ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL,
  ENTWINED_REALITIES_NODE_ID,
  ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
  ENTWINED_REALITIES_VIZ_LABEL,
} from "@pob4agents/game-data";
import { solveTreeRoute, steinerShortestPath, validateTreeRoute } from "@pob4agents/solvers";
import { ensureAnalyzerWorker } from "../src/worker_adapter.js";

// Real PoE2 1.0 tree paths around Mind Over Matter (#45918) for Druid / Oracle:
const DRUID_START = 61525;
const ORACLE_START = 42761;
const DRUID_TO_MOM_PATH = [
  61525, 13855, 64370, 53396, 10156, 59795, 3041, 19240, 46358, 30979, 44733, 1433, 31238, 45918,
] as const;
const ORACLE_ENTWINED_PATH = [42761, 11335, 5571, 47190, ENTWINED_REALITIES_NODE_ID] as const;
const MOM_KEYSTONE_ID = 45918;
// d = 1243.41 in (966, 1260] -> reachable under 1.0.1 Very Large (1260), missed by 1.0.0 Medium (966)
const NODE_IN_VERY_LARGE_REGEN = 34248;
// d = 1108.32 in (966, 1260] -> notable inside 1.0.1 Very Large (1260), missed by 1.0.0 Medium (966)
const NODE_IN_VERY_LARGE_EDGE = 31925;
// d = 1306.27 in (1260, 1380] -> pre-1.0 Medium (1380) would hit, 1.0.1 Very Large (1260) MUST reject
const NODE_OUTSIDE_VERY_LARGE_PRE_1_0 = 38596;

const MEDIUM_ER_STAT =
  "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree";
const VERY_LARGE_ER_STAT =
  "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree";

function withVizEntwinedStat(
  baseMap: ReturnType<typeof loadTreeVizBaseMap>,
  statLine: string,
  treeVersionOverride?: string,
): ReturnType<typeof loadTreeVizBaseMap> {
  const erNode = baseMap.nodes.get(ENTWINED_REALITIES_NODE_ID);
  assert.ok(erNode !== undefined, "1_0 baseMap must contain #32905");
  const nextNodes = new Map(baseMap.nodes);
  nextNodes.set(ENTWINED_REALITIES_NODE_ID, { ...erNode, stats: [statLine] });
  return {
    ...baseMap,
    ...(treeVersionOverride !== undefined ? { treeVersion: treeVersionOverride } : {}),
    nodes: nextNodes,
  };
}

function makeMockWorker(opts: {
  readonly allocatedNodes: readonly number[];
  readonly upstreamRadiusIndex: number | null;
  readonly allocatedInBuild: boolean;
  readonly treeVersion?: string | undefined;
  readonly lang?: string | undefined;
  readonly includeEngineWarning?: boolean | undefined;
}): AnalyzerWorker {
  const is10 = (opts.treeVersion ?? "1_0") === "1_0";
  const retired = is10 && opts.upstreamRadiusIndex !== null && opts.upstreamRadiusIndex >= 4;
  const reason = !is10
    ? "non_1_0_tree_version"
    : opts.upstreamRadiusIndex === null
      ? "upstream_radius_unreadable"
      : opts.upstreamRadiusIndex < 4
        ? "upstream_below_very_large"
        : "upstream_very_large";
  const warningMsg =
    reason === "upstream_below_very_large"
      ? `Loaded PoB2 engine reports Entwined Realities (#32905) radiusIndex=${String(opts.upstreamRadiusIndex)} (<4, Very Large 1260) on treeVersion=1_0; PoB2 <0.28.0 drops jump-allocated nodes outside Medium radius. Run \`pob2 update\` to upgrade to PoB2 >= 0.28.0.`
      : reason === "upstream_radius_unreadable"
        ? "Unable to verify Entwined Realities (#32905) radiusIndex on treeVersion=1_0; PoB2 <0.28.0 may drop jump-allocated nodes outside Medium radius. Run `pob2 update` to upgrade to PoB2 >= 0.28.0."
        : undefined;
  const erDiag = {
    installed: true,
    overrideActive: false,
    entwined_realities_override_active: false,
    retired,
    upstreamRadiusIndex: opts.upstreamRadiusIndex,
    effectiveRadiusIndex: opts.upstreamRadiusIndex,
    allocatedInBuild: opts.allocatedInBuild,
    reason,
    ...(warningMsg !== undefined ? { warning: warningMsg } : {}),
  };
  const engineWarnings =
    warningMsg !== undefined && opts.includeEngineWarning !== false
      ? [
          {
            issue: "#32905",
            code:
              reason === "upstream_below_very_large"
                ? "entwined_realities_radius_below_very_large"
                : "entwined_realities_radius_unreadable",
            severity: "warning" as const,
            message: warningMsg,
          },
        ]
      : [];
  const transport: BridgeTransport = {
    async start() {
      return ok(undefined);
    },
    async health() {
      return ok({ ready: true, backend: "mock" });
    },
    request: async (req) => {
      const wrap = (result: Record<string, unknown>) => ok({ id: req.id, result, durationMs: 0 });
      const method = req.method;
      if (method === "get_build_info") {
        return wrap({
          level: 90,
          classId: 11,
          className: "Druid",
          ascendClassName: "Oracle",
          treeVersion: opts.treeVersion ?? "1_0",
          points: { used: opts.allocatedNodes.length, total: 113, ascUsed: 4, ascMax: 8 },
        });
      }
      if (method === "get_stats") {
        return wrap({
          stats: { CombinedDPS: 50_000, TotalEHP: 20_000, Life: 2500, Spirit: 100 },
        });
      }
      if (method === "get_weapon_set_state") {
        return wrap({ activeWeaponSet: 1, useSecondWeaponSet: false });
      }
      if (method === "get_tree_state") {
        return wrap({
          allocatedNodes: [...opts.allocatedNodes],
          overrides: {},
          ...(engineWarnings.length > 0 ? { engineWarnings } : {}),
        });
      }
      if (method === "list_specs") {
        return wrap({ activeSpec: 1, specs: [{ id: 1, title: "Default", active: true }] });
      }
      if (method === "get_engine_diagnostics") {
        return wrap({
          ok: true,
          game: "poe2",
          entwinedRealitiesShield: erDiag,
          engineWarnings,
        });
      }
      return wrap({});
    },
    close: async () => {},
  };
  return {
    ...ensureAnalyzerWorker(transport, { pobVersion: retired ? "0.28.1" : "0.27.0" }),
    getLocale: () => opts.lang ?? "zh",
    getEngineDiagnostics: async () => ({
      ok: true,
      game: "poe2",
      entwinedRealitiesShield: erDiag,
      engineWarnings,
    }),
  };
}

describe("offline Entwined Realities (1.0.1 Very Large) routing, pruning, viz, and notice", () => {
  it("aligns validateTreeRoute, solveTreeRoute, steinerShortestPath, and prune inventory on real PoE2 1.0 tree", () => {
    const routingTree = loadOfflineRoutingTree({ preferBundled: true });
    const graph = resolveOfflineGraphForClass(routingTree, {
      className: "Druid",
      ascendClassName: "Oracle",
    });

    const baseShared = [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH];

    // 1. Validate bilateral boundary: (966, 1260] valid, (1260, 1380] disconnected
    const okVal = validateTreeRoute({
      graph,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      shared: [...baseShared, NODE_IN_VERY_LARGE_REGEN, NODE_IN_VERY_LARGE_EDGE],
      wsCap: 24,
    });
    assert.equal(okVal.valid, true);
    assert.deepEqual(okVal.disconnectedShared, []);

    const outsideVal = validateTreeRoute({
      graph,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      shared: [...baseShared, NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
      wsCap: 24,
    });
    assert.equal(outsideVal.valid, false);
    assert.deepEqual(outsideVal.disconnectedShared, [NODE_OUTSIDE_VERY_LARGE_PRE_1_0]);

    // 2. Without Entwined Realities (#32905) OR without allocated Keystone (#45918): rejected
    const noErVal = validateTreeRoute({
      graph,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      shared: [...DRUID_TO_MOM_PATH, 42761, 11335, 5571, 47190, NODE_IN_VERY_LARGE_REGEN],
      wsCap: 24,
    });
    assert.equal(noErVal.valid, false);
    assert.deepEqual(noErVal.disconnectedShared, [NODE_IN_VERY_LARGE_REGEN]);

    const noKsVal = validateTreeRoute({
      graph,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      shared: [DRUID_START, ...ORACLE_ENTWINED_PATH, NODE_IN_VERY_LARGE_REGEN],
      wsCap: 24,
    });
    assert.equal(noKsVal.valid, false);
    assert.deepEqual(noKsVal.disconnectedShared, [NODE_IN_VERY_LARGE_REGEN]);

    // 3. Steiner & route allocate a Very Large jump target in 1 point (zero travel path)
    const steiner = steinerShortestPath(graph, baseShared, [NODE_IN_VERY_LARGE_REGEN]);
    assert.deepEqual(steiner.addedNodeIds, [NODE_IN_VERY_LARGE_REGEN]);
    assert.equal(steiner.totalPoints, 1);

    const routed = solveTreeRoute({
      graph,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      sharedTargets: [ENTWINED_REALITIES_NODE_ID, MOM_KEYSTONE_ID, NODE_IN_VERY_LARGE_REGEN],
      wsCap: 24,
    });
    assert.equal(routed.ok, true);
    assert.equal(routed.shared.includes(NODE_IN_VERY_LARGE_REGEN), true);
    // Point count must equal Druid->MoM (13 paid) + 1 jump node (14 shared paid) + 4 ascendancy paid
    assert.equal(routed.points.sharedPoints, DRUID_TO_MOM_PATH.length - 1 + 1);
    assert.equal(routed.points.ascendancyPoints, 4);

    // 4. Prune inventory recognizes jump-allocated node as an independent 1pt prunable branch
    const inv = preparePruneBranchInventory({
      graph,
      treeState: { allocatedNodes: [...baseShared, NODE_IN_VERY_LARGE_REGEN] },
      characterLevel: 90,
      socketOcc: {
        occupiedSocketIds: new Set(),
        occupiedUniqueSocketIds: new Set(),
        splitPersonalitySocketIds: new Set(),
        occupiedSocketNames: new Map(),
        emptySocketIds: new Set(),
        allocatedTotal: 0,
        allocatedOccupied: 0,
        allocatedEmptyIds: [],
      },
      maxClusterSize: 14,
    });
    assert.equal(
      inv.prunableAll.some((b) => b.key === `rm:${NODE_IN_VERY_LARGE_REGEN}`),
      true,
      "jump-allocated node inside Very Large radius must appear as a 1pt prunable branch",
    );
  });

  it("renders Entwined Realities (Very Large) 1260 ring in tree_viz ONLY when #32905 is allocated", () => {
    const baseMap = loadTreeVizBaseMap({
      preferBundled: true,
      className: "Druid",
      ascendClassName: "Oracle",
    });

    // With #32905 + allocated Keystone #45918 -> native Very Large (1260) ring + retired label
    const sceneWithEr = buildTreeScene(baseMap, {
      title: "Oracle Entwined Test",
      className: "Druid",
      ascendClassName: "Oracle",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH, NODE_IN_VERY_LARGE_REGEN],
    });
    const erOverlays = sceneWithEr.jewels.filter((j) => j.kind === "entwined_realities");
    assert.equal(erOverlays.length, 1);
    const ring = erOverlays[0];
    assert.ok(ring !== undefined && ring.kind === "entwined_realities");
    assert.equal(ring.keystoneNodeId, MOM_KEYSTONE_ID);
    assert.equal(ring.tier, "very_large");
    assert.equal(ring.radius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    assert.ok(ring.label.includes(ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL));
    assert.equal(ring.label.includes("1.0.1"), false);
    assert.equal(ring.hitNodeIds.includes(NODE_IN_VERY_LARGE_REGEN), true);
    assert.equal(ring.hitNodeIds.includes(NODE_IN_VERY_LARGE_EDGE), true);
    assert.equal(ring.hitNodeIds.includes(NODE_OUTSIDE_VERY_LARGE_PRE_1_0), false);

    const svgRes = renderTreeSceneSvg(baseMap, sceneWithEr);
    assert.ok(svgRes.svg.includes(ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL));
    const htmlRes = renderTreeSceneHtml(baseMap, sceneWithEr);
    assert.ok(htmlRes.html.includes("entwined_realities"));
    assert.ok(htmlRes.html.includes(ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL));

    // Legacy pre-1.0.1 Medium 1_0 baseMap still renders 1.0.1 preview label
    const legacyMedMap = withVizEntwinedStat(baseMap, MEDIUM_ER_STAT);
    const scenePreview = buildTreeScene(legacyMedMap, {
      title: "Oracle 1.0.1 Preview Test",
      className: "Druid",
      ascendClassName: "Oracle",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
    });
    const prevRing = scenePreview.jewels.find((j) => j.kind === "entwined_realities");
    assert.ok(prevRing !== undefined && prevRing.kind === "entwined_realities");
    assert.ok(prevRing.label.includes(ENTWINED_REALITIES_VIZ_LABEL));

    // Explicit legacy medium tier input upgrades cleanly to Very Large (1260)
    const sceneUpgraded = buildTreeScene(baseMap, {
      title: "Upgrade Medium Ring",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      jewels: [{ kind: "entwined_realities", keystoneNodeId: MOM_KEYSTONE_ID, tier: "medium" }],
    });
    const upg = sceneUpgraded.jewels.filter((j) => j.kind === "entwined_realities");
    assert.equal(upg.length, 1);
    assert.equal(upg[0]?.kind === "entwined_realities" ? upg[0].radius : 0, 1260);

    // Without #32905 allocated -> ZERO Entwined Realities rings, ZERO legend text
    const sceneNoEr = buildTreeScene(baseMap, {
      title: "Non-Entwined Build",
      className: "Druid",
      ascendClassName: "Oracle",
      allocated: [...DRUID_TO_MOM_PATH],
    });
    assert.equal(sceneNoEr.jewels.length, 0);
    const svgNoEr = renderTreeSceneSvg(baseMap, sceneNoEr);
    assert.equal(svgNoEr.svg.includes("Entwined Realities"), false);
    const htmlNoEr = renderTreeSceneHtml(baseMap, sceneNoEr);
    assert.equal(htmlNoEr.html.includes("Entwined Realities"), false);
  });

  it("surfaces #32905 <0.28.0 engine diagnostics on summary/tree while omitting healthy v0.28.1 diagnostics", async () => {
    // Legacy <0.28.0 engine reporting Medium (radiusIndex=2) on 1_0 -> non-silent diagnostics & warning
    const legacyMedWorker = makeMockWorker({
      allocatedNodes: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      upstreamRadiusIndex: 2,
      allocatedInBuild: true,
      lang: "zh",
    });
    const legacySummary = await buildSummary(legacyMedWorker, { full: false });
    assert.ok(legacySummary.engineDiagnostics !== undefined);
    assert.equal(legacySummary.engineDiagnostics.entwinedRealitiesShield?.retired, false);
    assert.equal(
      legacySummary.engineDiagnostics.entwinedRealitiesShield?.reason,
      "upstream_below_very_large",
    );
    assert.equal(legacySummary.engineDiagnostics.engineWarnings?.length, 1);
    const legacyTree = await inspectAllocatedTree(legacyMedWorker, { includeHealthHints: false });
    assert.equal(legacyTree.engineWarnings?.length, 1);

    // Unreadable radius (nil) on 1_0 even without engineWarnings -> still retained by hasEngineDiagnosticIssues
    const unreadableWorker = makeMockWorker({
      allocatedNodes: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      upstreamRadiusIndex: null,
      allocatedInBuild: true,
      includeEngineWarning: false,
    });
    const unreadableSummary = await buildSummary(unreadableWorker, { full: false });
    assert.ok(unreadableSummary.engineDiagnostics !== undefined);
    assert.equal(unreadableSummary.engineDiagnostics.entwinedRealitiesShield?.retired, false);
    assert.equal(
      unreadableSummary.engineDiagnostics.entwinedRealitiesShield?.reason,
      "upstream_radius_unreadable",
    );

    // Healthy v0.28.1 (radiusIndex=4, retired=true): slim summary omits healthy engineDiagnostics, zero warnings
    const healthyWorker = makeMockWorker({
      allocatedNodes: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      upstreamRadiusIndex: 4,
      allocatedInBuild: true,
      lang: "en",
    });
    const healthySummary = await buildSummary(healthyWorker, { full: false });
    assert.equal(healthySummary.engineDiagnostics, undefined);
    const healthyTree = await inspectAllocatedTree(healthyWorker, { includeHealthHints: false });
    assert.equal(healthyTree.engineWarnings, undefined);

    // Historical tree version (0_5, Medium=2): healthy, zero spurious warnings
    const legacy05Worker = makeMockWorker({
      allocatedNodes: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      upstreamRadiusIndex: 2,
      allocatedInBuild: true,
      treeVersion: "0_5",
      lang: "zh",
    });
    const legacy05Summary = await buildSummary(legacy05Worker, { full: false });
    assert.equal(legacy05Summary.engineDiagnostics, undefined);
    const legacy05Tree = await inspectAllocatedTree(legacy05Worker, { includeHealthHints: false });
    assert.equal(legacy05Tree.engineWarnings, undefined);
  });

  it("gates tree_viz Entwined Realities overlay by treeVersion (0_5 stays Medium 966) and protects legend against 14-row cap", () => {
    const baseMap10 = loadTreeVizBaseMap({
      preferBundled: true,
      className: "Druid",
      ascendClassName: "Oracle",
    });

    // Simulate 0_5 baseMap (native Medium): must stay Medium (966) and NOT advertise "1.0.1 Very Large"
    const baseMap05 = withVizEntwinedStat(baseMap10, MEDIUM_ER_STAT, "0_5");
    const scene05 = buildTreeScene(baseMap05, {
      title: "Oracle 0_5 Legacy",
      className: "Druid",
      ascendClassName: "Oracle",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
    });
    const er05 = scene05.jewels.filter((j) => j.kind === "entwined_realities");
    assert.equal(er05.length, 1);
    assert.equal(er05[0]?.kind === "entwined_realities" ? er05[0].tier : "", "medium");
    assert.equal(
      er05[0]?.kind === "entwined_realities" ? er05[0].radius : 0,
      ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS,
    );
    assert.equal(er05[0]?.label.includes("1.0.1"), false);
    assert.equal(
      er05[0]?.kind === "entwined_realities"
        ? er05[0].hitNodeIds.includes(NODE_IN_VERY_LARGE_REGEN)
        : true,
      false,
      "0_5 Medium (966) overlay must NOT include 1243.41 node",
    );

    // Env-disabled pre-1.0.1 Medium 1_0 baseMap stays Medium (966), whereas native Very Large stays 1260
    const sceneDisabledMed = buildTreeScene(withVizEntwinedStat(baseMap10, MEDIUM_ER_STAT), {
      title: "Oracle 1_0 Legacy Medium Disabled",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      env: { POB2_DISABLE_ENTWINED_REALITIES_SHIELD: "1" },
    });
    const erDisMed = sceneDisabledMed.jewels.filter((j) => j.kind === "entwined_realities");
    assert.equal(erDisMed.length, 1);
    assert.equal(
      erDisMed[0]?.kind === "entwined_realities" ? erDisMed[0].radius : 0,
      ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS,
    );
    const sceneDisabledNativeVl = buildTreeScene(baseMap10, {
      title: "Oracle 1_0 Native Very Large Disabled",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      env: { POB2_DISABLE_ENTWINED_REALITIES_SHIELD: "1" },
    });
    const erDisVl = sceneDisabledNativeVl.jewels.filter((j) => j.kind === "entwined_realities");
    assert.equal(erDisVl.length, 1);
    assert.equal(
      erDisVl[0]?.kind === "entwined_realities" ? erDisVl[0].radius : 0,
      ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
    );

    // Legend 14-row cap protection: diff + WS1/2/3 + 10 regular jewels + 2 paths + 2 ER keystones (> 16 rows)
    const socketIds = baseMap10.jewelSocketIds.slice(0, 10);
    const secondKeystone = baseMap10.keystoneIds.find((id) => id !== MOM_KEYSTONE_ID);
    assert.ok(socketIds.length >= 10, "1_0 tree must have >= 10 jewel sockets for legend test");
    assert.ok(secondKeystone !== undefined, "1_0 tree must have a second keystone");
    const crowdedScene = buildTreeScene(baseMap10, {
      title: "Crowded Legend Test",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH, secondKeystone],
      diff: { added: [NODE_IN_VERY_LARGE_REGEN], removed: [NODE_IN_VERY_LARGE_EDGE] },
      weaponSets: {
        ws1: [DRUID_TO_MOM_PATH[1]],
        ws2: [DRUID_TO_MOM_PATH[2]],
        ws3: [DRUID_TO_MOM_PATH[3]],
      },
      jewels: socketIds.map((sid, idx) => ({
        kind: "time_lost" as const,
        socketNodeId: sid,
        tier: "large",
        label: `Crowded Jewel #${idx + 1}`,
      })),
      paths: [
        { id: "p1", label: "Path 1", nodeIds: [DRUID_TO_MOM_PATH[0], DRUID_TO_MOM_PATH[1]] },
        { id: "p2", label: "Path 2", nodeIds: [DRUID_TO_MOM_PATH[1], DRUID_TO_MOM_PATH[2]] },
      ],
    });
    const svgCrowded = renderTreeSceneSvg(baseMap10, crowdedScene);
    const legendIdx = svgCrowded.svg.indexOf('<g id="legend">');
    assert.ok(legendIdx >= 0, "SVG must render legend group");
    const legendSlice = svgCrowded.svg.slice(legendIdx);
    assert.ok(
      legendSlice.includes(`${ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL} ×2`),
      "crowded legend (>14 rows) must retain collapsed Entwined Realities ring entry",
    );
  });

  it("handles 4-quadrant matrix (Native Medium/Very Large x env enabled/disabled) consistently across validator, route, viz, and notice", async () => {
    const NODE_971 = 27674;

    const loaded = loadOfflineRoutingTree();
    const erTopoNode = loaded.topology.nodes.get(ENTWINED_REALITIES_NODE_ID);
    assert.ok(erTopoNode !== undefined, "1_0 topology must contain #32905");
    const nativeVlTopoNodes = new Map(loaded.topology.nodes);
    nativeVlTopoNodes.set(ENTWINED_REALITIES_NODE_ID, {
      ...erTopoNode,
      stats: [VERY_LARGE_ER_STAT],
    });
    const nativeVlTopology = { ...loaded.topology, nodes: nativeVlTopoNodes };
    const nativeMedTopoNodes = new Map(loaded.topology.nodes);
    nativeMedTopoNodes.set(ENTWINED_REALITIES_NODE_ID, {
      ...erTopoNode,
      stats: [MEDIUM_ER_STAT],
    });
    const nativeMedTopology = { ...loaded.topology, nodes: nativeMedTopoNodes };

    const baseMap10 = loadTreeVizBaseMap({
      preferBundled: true,
      className: "Druid",
      ascendClassName: "Oracle",
    });
    const nativeVlBaseMap = withVizEntwinedStat(baseMap10, VERY_LARGE_ER_STAT);

    const envEnabled: Readonly<NodeJS.ProcessEnv> = {};
    const envDisabled: Readonly<NodeJS.ProcessEnv> = {
      POB2_DISABLE_ENTWINED_REALITIES_SHIELD: "1",
    };

    // Quadrant 1: Native Very Large + env DISABLED -> MUST keep 1260, native Very Large label (no 1.0.1), no notice
    const gVlDisabled = topologyToTreeGraph(nativeVlTopology, [], undefined, envDisabled).graph;
    assert.equal(
      gVlDisabled.entwinedRealitiesRadius,
      ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
    );
    const valVlDis = validateTreeRoute({
      graph: gVlDisabled,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      shared: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH, NODE_971, NODE_IN_VERY_LARGE_REGEN],
      wsCap: 24,
    });
    assert.equal(valVlDis.valid, true, "disabled + native Very Large must accept d=971 and d=1243");
    const routeVlDis = solveTreeRoute({
      graph: gVlDisabled,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      sharedTargets: [MOM_KEYSTONE_ID, ENTWINED_REALITIES_NODE_ID, NODE_971],
      wsCap: 24,
    });
    assert.equal(routeVlDis.ok, true);
    assert.equal(routeVlDis.shared.includes(NODE_971), true);

    const sceneVlDis = buildTreeScene(nativeVlBaseMap, {
      title: "Native Very Large Disabled",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      env: envDisabled,
    });
    const erVlDis = sceneVlDis.jewels.find((j) => j.kind === "entwined_realities");
    assert.ok(erVlDis !== undefined && erVlDis.kind === "entwined_realities");
    assert.equal(erVlDis.tier, "very_large");
    assert.equal(erVlDis.radius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    assert.ok(erVlDis.label.includes(ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL));
    assert.equal(erVlDis.label.includes("1.0.1"), false);
    assert.equal(erVlDis.hitNodeIds.includes(NODE_971), true);
    assert.equal(erVlDis.hitNodeIds.includes(NODE_IN_VERY_LARGE_REGEN), true);
    assert.equal(erVlDis.hitNodeIds.includes(NODE_OUTSIDE_VERY_LARGE_PRE_1_0), false);

    // Quadrant 2: Native Very Large + env ENABLED -> retired, native 1260, native Very Large label (no 1.0.1), no notice
    const gVlEnabled = topologyToTreeGraph(nativeVlTopology, [], undefined, envEnabled).graph;
    assert.equal(
      gVlEnabled.entwinedRealitiesRadius,
      ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
    );
    const sceneVlOn = buildTreeScene(nativeVlBaseMap, {
      title: "Native Very Large Enabled",
      allocated: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH],
      env: envEnabled,
    });
    const erVlOn = sceneVlOn.jewels.find((j) => j.kind === "entwined_realities");
    assert.ok(erVlOn !== undefined && erVlOn.kind === "entwined_realities");
    assert.equal(erVlOn.radius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    assert.ok(erVlOn.label.includes(ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL));
    assert.equal(erVlOn.label.includes("1.0.1"), false);

    const retiredNativeVlWorker = makeMockWorker({
      allocatedNodes: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH, NODE_971],
      upstreamRadiusIndex: 4,
      allocatedInBuild: true,
      lang: "zh",
    });
    const sumNativeVl = await buildSummary(retiredNativeVlWorker, { full: false });
    assert.equal(sumNativeVl.engineDiagnostics, undefined);

    // Quadrant 3 & 4: Native Medium (v0.27.0) x env DISABLED (966, rejects d=971) vs ENABLED (1260, accepts d=971)
    const gMedDis = topologyToTreeGraph(nativeMedTopology, [], undefined, envDisabled).graph;
    assert.equal(gMedDis.entwinedRealitiesRadius, ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS);
    const valMedDis = validateTreeRoute({
      graph: gMedDis,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      shared: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH, NODE_971],
      wsCap: 24,
    });
    assert.equal(valMedDis.valid, false, "disabled + native Medium must reject d=971");
    assert.deepEqual(valMedDis.disconnectedShared, [NODE_971]);

    const gMedOn = topologyToTreeGraph(nativeMedTopology, [], undefined, envEnabled).graph;
    assert.equal(gMedOn.entwinedRealitiesRadius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    const valMedOn = validateTreeRoute({
      graph: gMedOn,
      rootIds: [DRUID_START],
      ascendancyName: "Oracle",
      ascendancyRootIds: [ORACLE_START],
      shared: [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH, NODE_971],
      wsCap: 24,
    });
    assert.equal(valMedOn.valid, true, "enabled + native Medium must accept d=971 under 1.0.1");
  });
});
