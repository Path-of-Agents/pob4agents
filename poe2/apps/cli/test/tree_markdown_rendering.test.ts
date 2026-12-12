// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { solveFixGaps } from "@pob4agents/solvers";
import {
  formatTreeInspectMarkdown,
  formatTreeRankWheelsMarkdown,
} from "../src/cli/commands/builds/tree_format.js";
import { captureCli } from "./support/cli.js";

describe("pob2 tree rank-wheels and tree inspect default Markdown rendering", () => {
  it("renders ranked wheel rows with notable names, gain, points, and gain-per-point", () => {
    const md = formatTreeRankWheelsMarkdown(
      {
        metric: "CombinedDPS",
        wheels: [
          {
            wheelId: "wheel_42",
            groupId: 42,
            notableIds: [101, 102],
            notableNames: ["Heart of Thunder", "Lightning Quick"],
            pathNodeIds: [100, 101, 102, 103],
            pointsNeeded: 4,
            metricName: "CombinedDPS",
            totalMetricGain: 1420.5,
            gainPerPoint: 355.125,
          },
          {
            wheelId: "wheel_7",
            groupId: 7,
            notableIds: [201],
            notableNames: ["Pure Power"],
            pathNodeIds: [201],
            pointsNeeded: 1,
            metricName: "CombinedDPS",
            totalMetricGain: 48.25,
            gainPerPoint: 48.25,
          },
        ],
        warnings: ["sample warning"],
      },
      "CombinedDPS",
    );

    const lines = md.split("\n");
    assert.equal(lines[0], "### PoE2 Tree Wheel Ranking (CombinedDPS, 2 wheel(s))");
    assert.equal(
      lines[1],
      "- #1 Heart of Thunder + Lightning Quick (wheel_42): +1420.5 CombinedDPS | 4 pts | 355.1/pt",
    );
    assert.equal(lines[2], "- #2 Pure Power (wheel_7): +48.25 CombinedDPS | 1 pt | 48.25/pt");
    assert.equal(lines[3], "- [warning] sample warning");
  });

  it("renders an explicit empty-wheel note when no reachable wheels fit the point budget", () => {
    const md = formatTreeRankWheelsMarkdown({ metric: "TotalEHP", wheels: [] }, "CombinedDPS");
    assert.deepEqual(md.split("\n"), [
      "### PoE2 Tree Wheel Ranking (TotalEHP, 0 wheel(s))",
      "- (no reachable unallocated wheels within point budget)",
    ]);
  });

  it("renders real CLI pob2 tree rank-wheels --graph-file Markdown body while preserving --json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-rank-md-"));
    try {
      const graphFile = path.join(tmpDir, "graph.json");
      fs.writeFileSync(
        graphFile,
        JSON.stringify({
          nodes: [
            { id: 1, name: "Start", kind: "start", groupId: 1, stats: [], neighbors: [2] },
            { id: 2, name: "Travel", kind: "small", groupId: 1, stats: [], neighbors: [1, 3] },
            {
              id: 3,
              name: "Arcane Intensity",
              kind: "notable",
              groupId: 10,
              stats: ["+30% increased Spell Damage"],
              neighbors: [2],
              metricGain: 800,
            },
          ],
          allocatedIds: [1],
        }),
        "utf8",
      );

      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const mdRes = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--metric", "CombinedDPS"],
        { env },
      );
      assert.equal(mdRes.code, 0, mdRes.stdout + mdRes.stderr);
      assert.ok(mdRes.stdout.includes("### PoE2 Tree Wheel Ranking (CombinedDPS, 1 wheel(s))"));
      assert.ok(mdRes.stdout.includes("Arcane Intensity"));
      assert.ok(mdRes.stdout.includes("+800.0 CombinedDPS"));
      assert.ok(mdRes.stdout.includes("2 pts"));
      assert.ok(mdRes.stdout.includes("400.0/pt"));

      const jsonRes = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--metric", "CombinedDPS", "--json"],
        { env },
      );
      assert.equal(jsonRes.code, 0, jsonRes.stdout + jsonRes.stderr);
      const parsed: unknown = JSON.parse(jsonRes.stdout);
      assert.ok(isRecord(parsed) && parsed.ok === true && Array.isArray(parsed.wheels));
      assert.equal(parsed.wheels.length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders tree inspect points breakdown only from real returned fields without fabricating missing ones", () => {
    // 1. Full bridge.lua points payload
    const fullMd = formatTreeInspectMarkdown({
      className: "Mercenary",
      ascendClassName: "Gemling Legionnaire",
      allocatedCount: 112,
      points: {
        used: 104,
        usedMax: 122,
        ascUsed: 8,
        ascMax: 8,
        sockets: 3,
        weaponSets: [
          { used: 12, max: 24 },
          { used: 10, max: 24 },
        ],
      },
    });
    assert.deepEqual(fullMd.split("\n"), [
      "### PoE2 Passive Tree — Mercenary / Gemling Legionnaire",
      "- Allocated nodes: 112",
      "- Points: Passives 104/122 (18 unallocated) | WS1 12/24 / WS2 10/24 | Ascendancy 8/8 | Jewel sockets 3",
    ]);

    // 2. Over-allocated + flat weaponSet1Used/weaponSet2Used shape
    const overMd = formatTreeInspectMarkdown({
      className: "Witch",
      ascendClassName: "Infernalist",
      allocatedCount: 125,
      points: {
        used: 124,
        total: 122,
        weaponSet1Used: 6,
        weaponSet2Used: 4,
        ascendancyUsed: 6,
        ascendancyTotal: 8,
      },
    });
    assert.equal(
      overMd.split("\n").at(-1),
      "- Points: Passives 124/122 (2 over) | WS1 6 / WS2 4 | Ascendancy 6/8",
    );

    // 3. Partial payload: never fabricate missing WS / Ascendancy / unallocated fields
    const partialMd = formatTreeInspectMarkdown({
      className: "Ranger",
      ascendClassName: "",
      allocatedCount: 40,
      points: { used: 38 },
    });
    assert.deepEqual(partialMd.split("\n"), [
      "### PoE2 Passive Tree — Ranger / None",
      "- Allocated nodes: 40",
      "- Points: Passives 38",
    ]);

    // 4. Empty points object: omits Points line completely
    const emptyMd = formatTreeInspectMarkdown({
      className: "Monk",
      ascendClassName: "Invoker",
      allocatedCount: 15,
      points: {},
    });
    assert.deepEqual(emptyMd.split("\n"), [
      "### PoE2 Passive Tree — Monk / Invoker",
      "- Allocated nodes: 15",
    ]);
  });

  it("renders WS3 points across array, record, and flat payloads when non-zero while preserving 2-set snapshots", () => {
    const arrayWs3Md = formatTreeInspectMarkdown({
      className: "Mercenary",
      ascendClassName: "Tactician",
      allocatedCount: 110,
      points: {
        used: 100,
        usedMax: 122,
        weaponSets: [
          { used: 12, max: 24 },
          { used: 10, max: 24 },
          { used: 6, max: 24 },
        ],
      },
    });
    assert.ok(arrayWs3Md.includes("WS1 12/24 / WS2 10/24 / WS3 6/24"));

    const arrayWs3ZeroMd = formatTreeInspectMarkdown({
      className: "Mercenary",
      ascendClassName: "Tactician",
      allocatedCount: 110,
      points: {
        used: 100,
        usedMax: 122,
        weaponSets: [
          { used: 12, max: 24 },
          { used: 10, max: 24 },
          { used: 0, max: 24 },
        ],
      },
    });
    assert.ok(arrayWs3ZeroMd.includes("WS1 12/24 / WS2 10/24"));
    assert.ok(!arrayWs3ZeroMd.includes("WS3"));

    const recordWs3Md = formatTreeInspectMarkdown({
      className: "Witch",
      ascendClassName: "Lich",
      allocatedCount: 95,
      points: {
        used: 95,
        total: 122,
        weaponSets: { set1: 8, set2: 4, set3: 3 },
      },
    });
    assert.ok(recordWs3Md.includes("WS1 8 / WS2 4 / WS3 3"));

    const flatWs3Md = formatTreeInspectMarkdown({
      className: "Witch",
      ascendClassName: "Lich",
      allocatedCount: 95,
      points: {
        used: 95,
        total: 122,
        weaponSet1Used: 6,
        weaponSet2Used: 4,
        weaponSet3Used: 5,
      },
    });
    assert.ok(flatWs3Md.includes("WS1 6 / WS2 4 / WS3 5"));

    const flatWs3ZeroMd = formatTreeInspectMarkdown({
      className: "Witch",
      ascendClassName: "Lich",
      allocatedCount: 95,
      points: {
        used: 95,
        total: 122,
        weaponSet1Used: 6,
        weaponSet2Used: 4,
        weaponSet3Used: 0,
      },
    });
    assert.ok(flatWs3ZeroMd.includes("WS1 6 / WS2 4"));
    assert.ok(!flatWs3ZeroMd.includes("WS3"));
  });

  it("documents WS3 allocMode 3 in what-if help and protects WS3 attribute nodes in rebalance solver", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ws3-help-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const groupHelp = await captureCli(["what-if", "--help"], { env });
      assert.equal(groupHelp.code, 0, groupHelp.stderr);
      assert.ok(groupHelp.stdout.includes("WS1/WS2/WS3"));
      const treeHelp = await captureCli(["help", "what-if", "tree"], { env });
      assert.equal(treeHelp.code, 0, treeHelp.stderr);
      assert.ok(treeHelp.stdout.includes("--alloc-mode 0|1|2|3"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const snap = {
      level: 90,
      ascendancy: "Tactician",
      strVal: 120,
      reqStr: 80,
      dexVal: 70,
      reqDex: 80,
      intVal: 100,
      reqInt: 80,
      fireTotal: 95,
      fireMax: 75,
      coldTotal: 95,
      coldMax: 75,
      lightningTotal: 95,
      lightningMax: 75,
      chaosTotal: 40,
      chaosMax: 75,
      spiritTotal: 100,
      spiritReserved: 60,
      spiritUnreserved: 40,
      combinedDps: 50_000,
      totalEhp: 30_000,
      giantsBlood: false,
      ws2ReqStr: 0,
      ws2ReqDex: 0,
      ws2ReqInt: 0,
      ws2StrVal: null,
      ws2DexVal: null,
      ws2IntVal: null,
    };
    const report = solveFixGaps({
      current: snap,
      bareNet: snap,
      slots: [],
      attrNodes: [
        { nodeId: 101, currentAttr: "str", allocMode: 3, inRadiusJewel: false },
        { nodeId: 102, currentAttr: "str", allocMode: 0, inRadiusJewel: false },
      ],
      catalog: {
        version: "test",
        runes: [],
        runesByKey: new Map(),
        socketBoundNames: new Set(),
        emotions: [],
        emotionsByKey: new Map(),
        excludedJewelEmotions: new Set(),
        instills: [],
        instillsByKey: new Map(),
        instillsByNodeId: new Map(),
        instillsByRecipe: new Map(),
        goldRespecPrices: [],
        spiritSupports: [],
        spiritSupportsByKey: new Map(),
      },
    });
    assert.equal(report.stage1.skippedWsOnlyCount, 1);
    assert.deepEqual(
      report.stage1.swaps.map((s) => s.nodeId),
      [102],
    );
  });
});
