// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AllocatedTreeResult,
  buildVersionStamp,
  createTransportWorkerAdapter,
} from "@pob4agents/analyzer";
import { type BridgeTransport, isRecord, ok } from "@pob4agents/core";
import { buildTreeGraph, planWeaponSetAllocation } from "@pob4agents/solvers";
import {
  escapeMarkdownCell,
  formatTreeJewelRadarMarkdown,
  formatTreeWeaponSetMarkdown,
} from "../src/cli/commands/builds/tree_radar_ws_format.js";
import { formatParetoMarkdown } from "../src/cli/commands/craft/rune_instill_helpers.js";
import {
  handleLiveWeaponSetMode,
  resolveBuildWeaponSetBudget,
} from "../src/daemon/handlers/tree_weapon_set_live.js";
import { captureCli } from "./support/cli.js";

describe("tree jewel-radar, tree weapon-set 3-set adaptation, and rune/instill Markdown rendering", () => {
  it("escapes backslashes before pipes in Markdown table cells", () => {
    assert.equal(escapeMarkdownCell("A\\B|C\nD"), "A\\\\B\\|C D");
  });

  it("renders full tree jewel-radar candidate table with overflow cap and preserves escaping", () => {
    const candidates = Array.from({ length: 16 }, (_, idx) => ({
      rank: idx + 1,
      jewelFamily: idx === 0 ? "Time-Lost" : "From Nothing",
      socketNodeId: idx === 0 ? 26725 : null,
      allocated: idx === 0,
      pathCost: idx === 0 ? 0 : 4,
      anchorName: idx === 0 ? undefined : `Keystone\\Name|${idx}`,
      radiusTier: "large",
      prefilterScore: 24.5 - idx,
      affectedNodeCount: 18,
      allocatedInRadiusCount: 7,
      unallocatedNotablesInRadius: [
        "Heart of Thunder",
        "Lightning\\Quick|Node",
        "Pure Power",
        "Extra",
      ],
      evaluatedInStage2: idx < 4,
      deltaDpsPct: 6.25,
      deltaEhpPct: 1.5,
    }));
    const lines = formatTreeJewelRadarMarkdown({
      discoveredSocketCount: 21,
      topologySource: "bridge_runtime",
      stage2EvaluatedCount: 4,
      overlapHotspots: [
        { overlapCount: 2, socketNodeIds: [26725, 31000], allocatedNotableCount: 3 },
      ],
      r01Disclosure: "R-01 enforced.",
      candidates,
      warnings: ["sample radar note"],
    });
    const md = lines.join("\n");
    assert.ok(
      md.includes(
        "| # | Family | Socket / Anchor | Status / Pts | Radius Hits (Notables) | DPS / EHP / Score |",
      ),
    );
    assert.ok(md.includes("#26725"));
    assert.ok(md.includes("allocated (0 pts)"));
    assert.ok(md.includes("Keystone\\\\Name\\|1"), "must escape backslash before pipe");
    assert.ok(md.includes("Lightning\\\\Quick\\|Node"));
    assert.ok(md.includes("DPS +6.25% / EHP +1.5%"));
    assert.ok(
      md.includes("and 4 more candidate(s) (showing Top 12 of 16"),
      "must cap default rows and report total",
    );
    assert.ok(md.includes("> sample radar note"));
  });

  it("detects 3-set 30/30/30 vs 2-set 24/24 budgets and assigns notables deterministically without index parity", async () => {
    const treeState3Set: Pick<
      AllocatedTreeResult,
      "points" | "weaponSetState" | "ascendClassName"
    > = {
      ascendClassName: "Master at Arms",
      points: {
        used: 95,
        usedMax: 122,
        weaponSets: [
          { used: 10, max: 30 },
          { used: 8, max: 30 },
          { used: 6, max: 30 },
        ],
      },
      weaponSetState: { activeWeaponSet: 1, weaponSetCount: 3 },
    };
    const budget3 = resolveBuildWeaponSetBudget(treeState3Set);
    assert.equal(budget3.weaponSetCount, 3);
    assert.equal(budget3.maxWeaponSetPoints, 30);

    const budget2 = resolveBuildWeaponSetBudget({
      ascendClassName: "Deadeye",
      points: {
        weaponSets: [
          { used: 4, max: 24 },
          { used: 4, max: 24 },
        ],
      },
      weaponSetState: { activeWeaponSet: 1 },
    });
    assert.equal(budget2.weaponSetCount, 2);
    assert.equal(budget2.maxWeaponSetPoints, 24);
  });

  it("assigns notables deterministically across 3 sets without index parity and renders full weapon-set Markdown", async () => {
    const treeState3Set: Pick<
      AllocatedTreeResult,
      "points" | "weaponSetState" | "ascendClassName"
    > = {
      ascendClassName: "Master at Arms",
      points: {
        used: 95,
        usedMax: 122,
        weaponSets: [
          { used: 10, max: 30 },
          { used: 8, max: 30 },
          { used: 6, max: 30 },
        ],
      },
      weaponSetState: { activeWeaponSet: 1, weaponSetCount: 3 },
    };

    // Deterministic non-parity live assignment: DPS-dominant -> WS1, EHP-dominant -> WS2, Hybrid -> WS3
    const nodes = [
      {
        id: 1,
        name: "Start",
        kind: "start" as const,
        isAscendancy: false,
        isClassStart: true,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 0,
        stats: [],
        neighbors: [2, 3, 4],
      },
      {
        id: 2,
        name: "Pure Offense",
        kind: "notable" as const,
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: ["30% increased Attack Damage"],
        neighbors: [1],
      },
      {
        id: 3,
        name: "Pure Defense",
        kind: "notable" as const,
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 2,
        stats: ["12% increased maximum Life"],
        neighbors: [1],
      },
      {
        id: 4,
        name: "Hybrid Power",
        kind: "notable" as const,
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 3,
        stats: ["15% increased Damage", "8% increased maximum Life"],
        neighbors: [1],
      },
    ];
    const graph = buildTreeGraph(nodes);
    const transport: BridgeTransport = {
      start: async () => ok(undefined),
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => undefined,
      request: async (req) => {
        if (req.method === "eval_unallocated_notables") {
          return ok({
            id: req.id,
            durationMs: 1,
            result: {
              useFullDPS: false,
              dpsKey: "CombinedDPS",
              baseDps: 100_000,
              baseEhp: 20_000,
              nodes: [
                {
                  id: 2,
                  name: "Pure Offense",
                  kind: "notable",
                  anointable: true,
                  dps: 108_000,
                  dpsDelta: 8000,
                  dpsPct: 8.0,
                  ehp: 20_000,
                  ehpDelta: 0,
                  ehpPct: 0,
                },
                {
                  id: 3,
                  name: "Pure Defense",
                  kind: "notable",
                  anointable: true,
                  dps: 100_000,
                  dpsDelta: 0,
                  dpsPct: 0,
                  ehp: 22_000,
                  ehpDelta: 2000,
                  ehpPct: 10.0,
                },
                {
                  id: 4,
                  name: "Hybrid Power",
                  kind: "notable",
                  anointable: true,
                  dps: 105_000,
                  dpsDelta: 5000,
                  dpsPct: 5.0,
                  ehp: 21_000,
                  ehpDelta: 1000,
                  ehpPct: 5.0,
                },
              ],
              evaluatedCount: 3,
              skippedLockedCount: 0,
              errorCount: 0,
              elapsedMs: 2,
            },
          });
        }
        return ok({ id: req.id, result: {}, durationMs: 1 });
      },
    };
    const worker = createTransportWorkerAdapter(transport, {
      caps: { evalUnallocatedNotables: true },
    });

    const stamp = buildVersionStamp({ pob2Version: "0.26.0", treeVersion: "1_0" });
    const fullTreeState: AllocatedTreeResult = {
      ok: true,
      game: "poe2",
      classId: 3,
      className: "Duelist",
      ascendClassName: "Master at Arms",
      points: treeState3Set.points,
      allocatedCount: 1,
      allocatedNodes: [1],
      ascendancyNotables: [],
      keystones: [],
      overrides: {},
      weaponSetState: treeState3Set.weaponSetState,
      activeSpecId: 1,
      specs: [],
      pob2Version: stamp.pob2Version,
      gamePatch: stamp.gamePatch,
      versionStamp: stamp,
    };

    const res = await handleLiveWeaponSetMode({
      worker,
      treeState: fullTreeState,
      graph,
      graphNodes: nodes,
      allocatedIds: [1],
      allocSet: new Set([1]),
      lockedNodeIds: new Set(),
      unlockContext: { allocatedNodeIds: new Set([1]) },
      gainMap: new Map(),
      metric: "balanced",
      charLevel: 90,
      topologySource: "injected",
    });

    assert.equal(res.weaponSetCount, 3);
    assert.equal(res.maxWeaponSetPoints, 30);
    assert.equal(res.activeWeaponSet, 1);
    assert.deepEqual(res.ws1NodeIds, [2]);
    assert.deepEqual(res.ws2NodeIds, [3]);
    assert.deepEqual(res.ws3NodeIds, [4]);

    const md = formatTreeWeaponSetMarkdown(res);
    assert.ok(md.includes("### PoE2 WS1/WS2/WS3 30-pt Plan"), md);
    assert.ok(!md.includes("24-pt"), "must not hardcode 24-pt on 30-pt 3-set build");
    assert.ok(md.includes("| WS1 | Pure Offense | #2 |"));
    assert.ok(md.includes("| WS2 | Pure Defense | #3 |"));
    assert.ok(md.includes("| WS3 | Hybrid Power | #4 |"));
  });

  it("honors explicit weaponSetCount=2 against preferredSet=3 candidates and renders empty weapon-set note", () => {
    const graph = buildTreeGraph([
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
        neighbors: [4],
      },
      {
        id: 4,
        name: "Hybrid Power",
        kind: "notable",
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 3,
        stats: [],
        neighbors: [1],
      },
    ]);
    const explicitTwoSet = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1],
      candidates: [{ nodeId: 4, preferredSet: 3, metricGain: 5, metricName: "balanced" }],
      characterLevel: 90,
      maxWeaponSetPoints: 24,
      weaponSetCount: 2,
    });
    assert.equal(explicitTwoSet.weaponSetCount, 2);
    assert.equal(explicitTwoSet.ws3NodeIds, undefined);

    const emptyPlan = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1],
      candidates: [],
      characterLevel: 90,
      maxWeaponSetPoints: 30,
      weaponSetCount: 3,
    });
    const emptyMd = formatTreeWeaponSetMarkdown({ ...emptyPlan });
    assert.ok(emptyMd.includes("no eligible weapon-set passive candidates"));
  });
});

describe("instill [hypothetical] and rune armour default CLI formatting", () => {
  it("renders [hypothetical] on instill rank and armour default metric on offline CLI rune rank", async () => {
    const hypMd = formatParetoMarkdown({
      kind: "instill",
      evalMode: "live_cow",
      metric: "CombinedDPS",
      evaluatedCount: 420,
      hypothetical: true,
      topCandidates: [
        {
          name: "Pure Power",
          zhCn: "纯粹力量",
          costEx: 5,
          gain: 4200,
          gainPct: 4.2,
          pctOfBis: 100,
        },
      ],
      warnings: ["[hypothetical] Current equipped Amulet is corrupted"],
    });
    assert.ok(hypMd.includes("### PoE2 Pareto Ranking [hypothetical]"));
    const hypBodyLines = hypMd.split("\n").filter((ln) => ln.includes("[hypothetical]"));
    assert.equal(
      hypBodyLines.length,
      2,
      "must show [hypothetical] once in heading and once in body",
    );
    assert.equal(hypMd.includes("- [warning] [hypothetical]"), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-b1-b4-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      // Offline rune rank on Body Armour without --metric defaults to TotalEHP
      const bodyRes = await captureCli(
        ["rune", "rank", "--type", "Body Armour", "--offline-heuristic", "--json"],
        { env },
      );
      assert.equal(bodyRes.code, 0, bodyRes.stdout + bodyRes.stderr);
      const bodyJson: unknown = JSON.parse(bodyRes.stdout);
      assert.ok(
        isRecord(bodyJson) &&
          bodyJson.metric === "TotalEHP" &&
          bodyJson.metricAutoSelected === true,
      );

      // Explicit --metric dps overrides armour default
      const bodyDpsRes = await captureCli(
        [
          "rune",
          "rank",
          "--type",
          "Body Armour",
          "--metric",
          "dps",
          "--offline-heuristic",
          "--json",
        ],
        { env },
      );
      assert.equal(bodyDpsRes.code, 0, bodyDpsRes.stdout + bodyDpsRes.stderr);
      const bodyDpsJson: unknown = JSON.parse(bodyDpsRes.stdout);
      assert.ok(isRecord(bodyDpsJson) && bodyDpsJson.metric === "dps");

      // Offline 3-set 30/30/30 tree weapon-set CLI renders full Markdown table
      const wsGraphPath = path.join(tmpDir, "ws3.json");
      fs.writeFileSync(
        wsGraphPath,
        JSON.stringify({
          weaponSetCount: 3,
          maxWeaponSetPoints: 30,
          allocatedIds: [1],
          nodes: [
            { id: 1, name: "Start", kind: "start", groupId: 0, stats: [], neighbors: [2, 3, 4] },
            {
              id: 2,
              name: "Blade Mastery",
              kind: "notable",
              groupId: 1,
              stats: [],
              neighbors: [1],
            },
            { id: 3, name: "Iron Wall", kind: "notable", groupId: 2, stats: [], neighbors: [1] },
            { id: 4, name: "Storm Reflex", kind: "notable", groupId: 3, stats: [], neighbors: [1] },
          ],
          candidates: [
            { nodeId: 2, preferredSet: 1, metricGain: 6.5, reason: "DPS-dominant" },
            { nodeId: 3, preferredSet: 2, metricGain: 7.2, reason: "Defense-dominant" },
            { nodeId: 4, preferredSet: 3, metricGain: 5.1, reason: "Hybrid utility" },
          ],
        }),
        "utf8",
      );
      const wsMdRes = await captureCli(["tree", "weapon-set", "--graph-file", wsGraphPath], {
        env,
      });
      assert.equal(wsMdRes.code, 0, wsMdRes.stdout + wsMdRes.stderr);
      assert.ok(wsMdRes.stdout.includes("### PoE2 WS1/WS2/WS3 30-pt Plan"));
      assert.ok(wsMdRes.stdout.includes("| WS1 | Blade Mastery | #2 |"));
      assert.ok(wsMdRes.stdout.includes("| WS2 | Iron Wall | #3 |"));
      assert.ok(wsMdRes.stdout.includes("| WS3 | Storm Reflex | #4 |"));

      // Offline instill rank with --ignore-corrupted must warn that the flag is live-only
      const offInstillRes = await captureCli(
        ["instill", "rank", "--offline-heuristic", "--ignore-corrupted", "--json"],
        { env },
      );
      assert.equal(offInstillRes.code, 0, offInstillRes.stdout + offInstillRes.stderr);
      const offInstillJson: unknown = JSON.parse(offInstillRes.stdout);
      assert.ok(
        isRecord(offInstillJson) &&
          Array.isArray(offInstillJson.warnings) &&
          offInstillJson.warnings.some(
            (w) => typeof w === "string" && w.includes("--ignore-corrupted only applies in live"),
          ),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits [tree-plan-degraded] warning and falls back when eval_unallocated_notables fails in weapon-set mode, and escapes role in Markdown", async () => {
    const escapedRoleMd = formatTreeWeaponSetMarkdown({
      weaponSetCount: 2,
      maxWeaponSetPoints: 24,
      weaponSets: [
        { set: 1, used: 4, max: 24, totalGain: 5.5, role: "Primary\\DPS|Boss" },
        { set: 2, used: 2, max: 24, totalGain: 3.1, role: "Defense|Swap" },
      ],
      assignments: [],
    });
    assert.ok(
      escapedRoleMd.includes("[Primary\\\\DPS\\|Boss]"),
      "budget role must escape backslash before pipe",
    );
    assert.ok(escapedRoleMd.includes("[Defense\\|Swap]"));

    const nodes = [
      {
        id: 1,
        name: "Start",
        kind: "start" as const,
        isAscendancy: false,
        isClassStart: true,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 0,
        stats: [],
        neighbors: [2],
      },
      {
        id: 2,
        name: "Fallback Power",
        kind: "notable" as const,
        isAscendancy: false,
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: ["25% increased Attack Damage"],
        neighbors: [1],
      },
    ];
    const graph = buildTreeGraph(nodes);
    const failingWorker = createTransportWorkerAdapter(
      {
        start: async () => ok(undefined),
        health: async () => ok({ ready: true, backend: "mock" }),
        close: async () => undefined,
        request: async () => {
          throw new Error("simulated lua timeout");
        },
      },
      { caps: { evalUnallocatedNotables: true } },
    );
    const stamp = buildVersionStamp({ pob2Version: "0.26.0", treeVersion: "1_0" });
    const treeState: AllocatedTreeResult = {
      ok: true,
      game: "poe2",
      classId: 2,
      className: "Ranger",
      ascendClassName: "Deadeye",
      allocatedCount: 1,
      allocatedNodes: [1],
      ascendancyNotables: [],
      keystones: [],
      points: {
        weaponSets: [
          { used: 0, max: 24 },
          { used: 0, max: 24 },
        ],
      },
      weaponSetState: { activeWeaponSet: 1, weaponSetCount: 2 },
      overrides: {},
      activeSpecId: 1,
      specs: [],
      pob2Version: stamp.pob2Version,
      gamePatch: stamp.gamePatch,
      versionStamp: stamp,
    };

    const recovered = await handleLiveWeaponSetMode({
      worker: failingWorker,
      treeState,
      graph,
      graphNodes: nodes,
      allocatedIds: [1],
      allocSet: new Set([1]),
      lockedNodeIds: new Set(),
      unlockContext: { ascendancyName: "Deadeye", allocatedNodeIds: new Set([1]) },
      gainMap: new Map(),
      fetchFallbackGainMap: async () => new Map([[2, 7.5]]),
      metric: "CombinedDPS",
      charLevel: 90,
      topologySource: "bridge_runtime",
    });
    assert.ok(
      Array.isArray(recovered.warnings) &&
        recovered.warnings.some((w) => typeof w === "string" && w.includes("[tree-plan-degraded]")),
      "must record [tree-plan-degraded] warning on batch failure",
    );
    assert.ok(
      Array.isArray(recovered.assignments) && recovered.assignments.length === 1,
      "must populate candidates via fallback gain map instead of returning empty",
    );

    const bothFailed = await handleLiveWeaponSetMode({
      worker: failingWorker,
      treeState,
      graph,
      graphNodes: nodes,
      allocatedIds: [1],
      allocSet: new Set([1]),
      lockedNodeIds: new Set(),
      unlockContext: { ascendancyName: "Deadeye", allocatedNodeIds: new Set([1]) },
      gainMap: new Map(),
      fetchFallbackGainMap: async () => {
        throw new Error("fallback node_power failed");
      },
      metric: "CombinedDPS",
      charLevel: 90,
      topologySource: "bridge_runtime",
    });
    assert.ok(
      Array.isArray(bothFailed.warnings) &&
        bothFailed.warnings.some((w) => typeof w === "string" && w.includes("fallback node_power")),
      "must retain explicit warning when fallback also fails",
    );
  });
});
