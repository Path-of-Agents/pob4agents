// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AblateCandidate,
  type AblateMeasurement,
  type AnalyzerWorker,
  capCandidates,
  collectCandidates,
  configCandidates,
  coverageOf,
  gemCandidates,
  honestyFlags,
  itemCandidates,
  nodeCandidates,
  pairCombinations,
  pairInteractions,
  rankMeasurements,
  readDpsDelta,
  readEhpDelta,
  runAblate,
} from "@pob4agents/analyzer";
import { AppError, isRecord, ownValue } from "@pob4agents/core";
import type { EngineCaps } from "@pob4agents/lua-bridge";
import type { AblateNodeMeta } from "../src/ablate/candidates.js";
import { ABLATE_EARLY_STOP_STREAK } from "../src/ablate/eval.js";
import { DEFAULT_COW_NODE_MAX_SINGLES } from "../src/ablate/index.js";
import { selectBaselineDps, selectBaselineEhp } from "../src/ablate/rank.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

const TREE_STATE = { allocatedNodes: [100, 200, 200.0, 0, -5, "x"] };

// Matches real PoB2 `list_skills` payload (`bridge.lua` `group_summary` / `gem_summary`).
const SKILLS = {
  mainSocketGroup: 1,
  groups: [
    {
      index: 1,
      label: "",
      displayLabel: "Spark",
      enabled: true,
      slotEnabled: true,
      isMain: true,
      includeInFullDPS: false,
      source: false,
      gems: [
        { index: 1, name: "Spark", nameSpec: "Spark", enabled: true, support: false },
        { index: 2, name: "Unleash", nameSpec: "Unleash", enabled: false, support: true },
        { index: 3, name: "", nameSpec: "", enabled: true, support: false },
      ],
    },
    {
      index: 2,
      label: "Off",
      displayLabel: "Flame Wall",
      enabled: false,
      slotEnabled: true,
      gems: [{ index: 1, name: "Flame Wall", nameSpec: "Flame Wall", enabled: true }],
    },
    {
      index: 3,
      label: "SlotOff",
      displayLabel: "Orb of Storms",
      enabled: true,
      slotEnabled: false,
      gems: [{ index: 1, name: "Orb of Storms", nameSpec: "Orb of Storms", enabled: true }],
    },
    {
      index: 4,
      label: "",
      displayLabel: "Bow Shot",
      enabled: true,
      slotEnabled: true,
      source: true,
      gems: [
        { index: 1, name: "Bow Shot", enabled: true, support: false, fromItem: true },
        { index: 2, name: "Martial Tempo", enabled: true, support: true, fromItem: false },
      ],
    },
    {
      index: 5,
      label: "",
      displayLabel: "Tree Granted",
      enabled: true,
      slotEnabled: true,
      source: "Tree:1234",
      gems: [
        { index: 1, name: "Tree Skill", enabled: true, support: false, fromTree: true },
        { index: 2, name: "Primal Armament", enabled: true, support: true },
      ],
    },
  ],
};

const ITEMS = {
  items: [{ id: 7, name: "Storm Crown" }],
  slots: [
    { name: "Helmet", selItemId: 7 },
    { name: "Gloves", selItemId: 0 },
  ],
};

const CONFIG = {
  sections: [
    {
      items: [
        { var: "usePowerCharges", value: true },
        { var: "enemyLevel", value: 85 },
        { var: "conditionLowLife", value: false },
        { var: "enemyTiers", value: [1, 2] },
      ],
    },
  ],
};

function makeCaps(overrides: Partial<EngineCaps> = {}): EngineCaps {
  return {
    directCalc: false,
    cowSnapshot: true,
    treeTopology: false,
    evalNodePaths: false,
    ...overrides,
  };
}

function makeMockWorker(
  caps: EngineCaps,
  handler: (
    method: string,
    params: Readonly<Record<string, unknown>>,
  ) => Promise<Record<string, unknown>>,
): AnalyzerWorker {
  let reqCount = 0;
  return {
    slotName: "main",
    lastGoodCode: "mock-code",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => reqCount,
    getCaps: () => caps,
    call: async (method, params) => {
      reqCount += 1;
      return handler(method, isRecord(params) ? params : {});
    },
  };
}

describe("ablate candidate enumeration", () => {
  it("deduplicates positive allocated node IDs and ignores invalid entries", () => {
    const nodes = nodeCandidates(TREE_STATE);
    assert.deepEqual(
      nodes.map((n) => n.id),
      ["node:100", "node:200"],
    );
    assert.deepEqual(nodes[0]?.spec, { treeNode: 100, treeAction: "remove" });
  });

  it("omits start roots and prioritizes high-value nodes when topology metadata is supplied", () => {
    const meta = new Map<number, AblateNodeMeta>([
      [
        1,
        {
          name: "Ranger Start",
          isKeystone: false,
          isNotable: false,
          isJewelSocket: false,
          isSmall: false,
          isClassStart: true,
          isAscendancyStart: false,
          isAscendancy: false,
        },
      ],
      [
        2,
        {
          name: "Deadeye Start",
          isKeystone: false,
          isNotable: false,
          isJewelSocket: false,
          isSmall: false,
          isClassStart: false,
          isAscendancyStart: true,
          isAscendancy: true,
        },
      ],
      [
        10,
        {
          name: "Small Dex",
          isKeystone: false,
          isNotable: false,
          isJewelSocket: false,
          isSmall: true,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: false,
        },
      ],
      [
        20,
        {
          name: "Jewel Socket",
          isKeystone: false,
          isNotable: false,
          isJewelSocket: true,
          isSmall: false,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: false,
        },
      ],
      [
        30,
        {
          name: "Big Notable",
          isKeystone: false,
          isNotable: true,
          isJewelSocket: false,
          isSmall: false,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: false,
        },
      ],
      [
        40,
        {
          name: "Ascendancy Notable",
          isKeystone: false,
          isNotable: true,
          isJewelSocket: false,
          isSmall: false,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: true,
        },
      ],
      [
        50,
        {
          name: "Chaos Inoculation",
          isKeystone: true,
          isNotable: false,
          isJewelSocket: false,
          isSmall: false,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: false,
        },
      ],
    ]);
    const nodes = nodeCandidates({ allocatedNodes: [1, 2, 10, 20, 30, 40, 50] }, meta);
    assert.deepEqual(
      nodes.map((n) => n.id),
      ["node:50", "node:40", "node:30", "node:20", "node:10"],
    );
    assert.equal(nodes[0]?.label, "Chaos Inoculation");
    assert.equal(nodes[0]?.detail, "keystone #50");
  });

  it("reads group.gems from list_skills, skipping disabled/slot-disabled groups, empty slots, and source skills while keeping supports", () => {
    const gems = gemCandidates(SKILLS);
    assert.deepEqual(
      gems.map((g) => g.id),
      ["gem:1:1", "gem:4:2", "gem:5:2"],
    );
    assert.equal(gems[0]?.label, "Spark / Spark");
    assert.equal(gems[1]?.label, "Bow Shot / Martial Tempo");
    assert.equal(gems[2]?.label, "Tree Granted / Primal Armament");
    assert.deepEqual(gems[0]?.spec, { gemGroup: 1, gemIndex: 1, gemEnabled: false });
    assert.deepEqual(gems[1]?.spec, { gemGroup: 4, gemIndex: 2, gemEnabled: false });
    assert.deepEqual(gems[2]?.spec, { gemGroup: 5, gemIndex: 2, gemEnabled: false });
  });

  it("prioritizes main and FullDPS skill groups ahead of secondary groups", () => {
    const ordered = gemCandidates({
      mainSocketGroup: 3,
      groups: [
        {
          index: 1,
          displayLabel: "Utility",
          enabled: true,
          gems: [{ index: 1, name: "Blink", enabled: true }],
        },
        {
          index: 2,
          displayLabel: "Secondary",
          enabled: true,
          includeInFullDPS: true,
          gems: [{ index: 1, name: "Herald of Thunder", enabled: true }],
        },
        {
          index: 3,
          displayLabel: "Main",
          enabled: true,
          isMain: true,
          gems: [{ index: 1, name: "Lightning Arrow", enabled: true }],
        },
      ],
    });
    assert.deepEqual(
      ordered.map((g) => g.id),
      ["gem:3:1", "gem:2:1", "gem:1:1"],
    );
  });

  it("only lists slots that hold an item", () => {
    const items = itemCandidates(ITEMS);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.label, "Helmet: Storm Crown");
    assert.deepEqual(items[0]?.spec, { unequipSlot: "Helmet" });
  });

  it("only lists config switches that are on, skipping lists and false values", () => {
    const configs = configCandidates(CONFIG);
    assert.deepEqual(
      configs.map((c) => c.id),
      ["config:usePowerCharges", "config:enemyLevel"],
    );
    assert.deepEqual(configs[0]?.spec, { configKey: "usePowerCharges", configValue: false });
    assert.deepEqual(configs[1]?.spec, { configKey: "enemyLevel", configValue: 0 });
  });

  it("collects by kind and across kinds", () => {
    const state = { treeState: TREE_STATE, skills: SKILLS, items: ITEMS, config: CONFIG };
    assert.equal(collectCandidates("node", state).length, 2);
    assert.equal(collectCandidates("all", state).length, 2 + 3 + 1 + 2);
    assert.equal(collectCandidates("gem", { treeState: TREE_STATE }).length, 0);
  });

  it("caps singles without starving a kind", () => {
    const candidates: AblateCandidate[] = [
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `node:${i}`,
        kind: "node" as const,
        label: `n${i}`,
        spec: {},
      })),
      { id: "gem:1:1", kind: "gem", label: "g", spec: {} },
    ];
    const capped = capCandidates(candidates, 3);
    assert.equal(capped.length, 3);
    assert.ok(capped.some((c) => c.kind === "gem"));
    assert.equal(capCandidates(candidates, 100).length, 6);
  });
});

describe("ablate baseline selection, delta extraction, ranking and honesty", () => {
  it("skips FullDPS=0 in baseline selection and falls back to the first positive DPS stat", () => {
    assert.deepEqual(selectBaselineDps({ FullDPS: 0, CombinedDPS: 154320, TotalDPS: 140000 }), {
      key: "CombinedDPS",
      value: 154320,
    });
    assert.deepEqual(selectBaselineDps({ FullDPS: 250000, CombinedDPS: 154320 }), {
      key: "FullDPS",
      value: 250000,
    });
    assert.deepEqual(selectBaselineDps({ FullDPS: 0, CombinedDPS: 0, AverageDamage: 12000 }), {
      key: "AverageDamage",
      value: 12000,
    });
    assert.deepEqual(selectBaselineDps({ FullDPS: 0, CombinedDPS: 0 }), {
      key: "FullDPS",
      value: 0,
    });
    assert.deepEqual(selectBaselineDps({ TotalEHP: 9500 }), {
      key: null,
      value: null,
    });
    assert.deepEqual(selectBaselineEhp({ TotalEHP: 9500 }), {
      key: "TotalEHP",
      value: 9500,
    });
  });

  it("unpacks structured what-if WhatIfMetricDelta objects and honors pinned preferred keys", () => {
    const realDelta = {
      FullDPS: { before: 0, after: 0, delta: 0, deltaPct: null },
      CombinedDPS: { before: 100000, after: 85000, delta: -15000, deltaPct: -15 },
      TotalEHP: { before: 12000, after: 11400, delta: -600, deltaPct: -5 },
    };
    assert.equal(readDpsDelta(realDelta), -15000);
    assert.equal(readDpsDelta(realDelta, "CombinedDPS"), -15000);
    // Pinned key must not cross-read a different DPS key.
    assert.equal(
      readDpsDelta(
        { FullDPS: { before: 500, after: 400, delta: -100, deltaPct: -20 } },
        "CombinedDPS",
      ),
      null,
    );
    assert.equal(readDpsDelta({ TotalEHP: realDelta.TotalEHP }), null);
    assert.equal(readEhpDelta(realDelta, "TotalEHP"), -600);
    // Numeric deltas (e.g. eval_node_paths) remain supported directly.
    assert.equal(readDpsDelta({ CombinedDPS: -42.5 }, "CombinedDPS"), -42.5);
  });

  const candidates: AblateCandidate[] = [
    { id: "a", kind: "node", label: "A", spec: {} },
    { id: "b", kind: "node", label: "B", spec: {} },
    { id: "c", kind: "gem", label: "C", spec: {} },
  ];

  function measurements(): Map<string, AblateMeasurement> {
    return new Map([
      ["a", { dpsDelta: -100, ehpDelta: -10, verified: true }],
      ["b", { dpsDelta: -5, ehpDelta: -50, verified: true }],
      ["c", { dpsDelta: null, ehpDelta: null, verified: false, skippedReason: "engine refused" }],
    ]);
  }

  it("ranks by loss on the chosen metric and skips what it cannot measure", () => {
    const { rows, skipped } = rankMeasurements(candidates, measurements(), {
      metric: "dps",
      beforeDps: 1000,
      beforeEhp: 500,
    });
    assert.deepEqual(
      rows.map((r) => r.id),
      ["a", "b"],
    );
    assert.equal(rows[0]?.rank, 1);
    assert.equal(rows[0]?.loss, 100);
    assert.equal(rows[0]?.lossPct, 10);
    assert.deepEqual(skipped, [{ id: "c", reason: "engine refused" }]);

    const ehpRanked = rankMeasurements(candidates, measurements(), { metric: "ehp" });
    assert.deepEqual(
      ehpRanked.rows.map((r) => r.id),
      ["b", "a"],
    );
  });

  it("reports zero measurement as incomplete and preserves negative losses at the tail", () => {
    const flags = honestyFlags(candidates, new Map(), [{ id: "a" }], 0);
    assert.equal(flags.complete, false);
    assert.equal(flags.qualityComplete, false);
    assert.equal(honestyFlags(candidates, measurements(), [], 0).complete, true);
    assert.equal(honestyFlags(candidates, measurements(), [{ id: "c" }], 1).qualityComplete, false);

    const ranked = rankMeasurements(
      candidates.slice(0, 2),
      new Map([
        ["a", { dpsDelta: -10, ehpDelta: null, verified: true }],
        ["b", { dpsDelta: 900, ehpDelta: null, verified: true }],
      ]),
      { metric: "dps", beforeDps: 1000 },
    );
    assert.deepEqual(
      ranked.rows.map((row) => row.id),
      ["a", "b"],
    );
    assert.ok((ranked.rows[1]?.loss ?? 0) < 0);
  });

  it("computes pair interaction and coverage tables accurately", () => {
    const pool = candidates.slice(0, 2);
    const pairs = pairInteractions(pool, measurements(), new Map([["a+b", 150]]), "dps", 5);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0]?.interaction, 45);
    assert.equal(pairCombinations(pool, 10).length, 1);

    const coverage = coverageOf(candidates, measurements(), [{ id: "c" }]);
    assert.equal(coverage.total, 3);
    assert.equal(coverage.evaluated, 3);
    assert.equal(coverage.byKind.node?.total, 2);
  });
});

describe("runAblate orchestration contracts", () => {
  it("batches passive node singles and pairs through eval_node_paths when supported", async () => {
    const calls: string[] = [];
    const worker = makeMockWorker(makeCaps({ evalNodePaths: true }), async (method, params) => {
      calls.push(method);
      if (method === "get_build_info") {
        return { level: 90, treeVersion: "1_0" };
      }
      if (method === "get_tree_state") {
        return { allocatedNodes: [101, 102, 103] };
      }
      if (method === "get_stats") {
        return { stats: { FullDPS: 0, CombinedDPS: 100000, TotalEHP: 10000 } };
      }
      if (method === "eval_node_paths") {
        assert.equal(ownValue(params, "useFullDPS"), false);
        const rawCands = Array.isArray(params.candidates) ? params.candidates : [];
        const results = rawCands.map((entry) => {
          const rec = isRecord(entry) ? entry : {};
          const key = typeof rec.key === "string" ? rec.key : "";
          const ids = Array.isArray(rec.nodeIds)
            ? rec.nodeIds.filter((v): v is number => typeof v === "number")
            : [];
          const loss = ids.reduce(
            (acc, id) => acc + (id === 101 ? 15000 : id === 102 ? 8000 : 0),
            0,
          );
          const pairPenalty = ids.length === 2 ? 2500 : 0;
          const dpsDelta = -(loss + pairPenalty);
          return {
            key,
            mode: "remove",
            nodeCount: ids.length,
            outputStats: { FullDPS: 0, CombinedDPS: 100000 + dpsDelta, TotalEHP: 10000 },
            deltas: { FullDPS: 0, CombinedDPS: dpsDelta, TotalEHP: 0 },
          };
        });
        return {
          useFullDPS: false,
          baseStats: { FullDPS: 0, CombinedDPS: 100000, TotalEHP: 10000 },
          results,
          evaluatedCount: results.length,
          elapsedMs: 12,
        };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    });

    const report = await runAblate(worker, { kind: "node", metric: "dps", pairs: 1 });
    assert.equal(report.baseline.dps, 100000);
    assert.equal(report.baseline.dpsKey, "CombinedDPS");
    assert.equal(report.evaluated, 3);
    assert.equal(report.skipped, 0);
    assert.equal(report.complete, true);
    assert.equal(report.qualityComplete, true);
    assert.deepEqual(
      report.ranked.map((r) => [r.id, r.loss]),
      [
        ["node:101", 15000],
        ["node:102", 8000],
        ["node:103", 0],
      ],
    );
    assert.equal(report.pairs.length, 1);
    assert.equal(report.pairs[0]?.interaction, 2500);
    assert.equal(
      calls.filter((m) => m === "eval_node_paths").length,
      2,
      "expected 1 batch call for singles + 1 batch call for pairs",
    );
    assert.equal(calls.includes("tree_click"), false);
  });

  it("measures gem ablation via real CoW what-if structured deltas and ranks unchanged utility gems as zero loss", async () => {
    const baseStats = {
      FullDPS: 0,
      CombinedDPS: 120000,
      TotalDPS: 115000,
      TotalDotDPS: 5000,
      TotalEHP: 11000,
      Life: 2500,
      Spirit: 100,
      SpiritUnreserved: 40,
    };
    const groups = [
      {
        index: 1,
        label: "",
        displayLabel: "Galvanic Shards",
        enabled: true,
        slotEnabled: true,
        isMain: true,
        gems: [
          {
            index: 1,
            name: "Galvanic Shards",
            nameSpec: "Galvanic Shards",
            level: 20,
            quality: 20,
            enabled: true,
          },
          {
            index: 2,
            name: "Martial Tempo",
            nameSpec: "Martial Tempo",
            level: 20,
            quality: 20,
            enabled: true,
          },
        ],
      },
      {
        index: 2,
        label: "Utility",
        displayLabel: "Blink",
        enabled: true,
        slotEnabled: true,
        gems: [
          {
            index: 1,
            name: "Blink",
            nameSpec: "Blink",
            level: 20,
            quality: 0,
            enabled: true,
          },
        ],
      },
    ];
    let currentStats = { ...baseStats };
    const snapshots = new Map<string, typeof baseStats>();
    let snapSeq = 0;

    const worker = makeMockWorker(makeCaps({ evalNodePaths: false }), async (method, params) => {
      if (method === "get_build_info") {
        return { level: 92, treeVersion: "1_0" };
      }
      if (method === "get_build_header") {
        return {};
      }
      if (method === "get_sidebar") {
        return { warnings: [] };
      }
      if (method === "get_stats") {
        return { stats: { ...currentStats } };
      }
      if (method === "list_skills") {
        return { mainSocketGroup: 1, groups };
      }
      if (method === "export_code") {
        return { code: "mock-gem-build" };
      }
      if (method === "cow_snapshot") {
        snapSeq += 1;
        const snapId = `snap-${snapSeq}`;
        snapshots.set(snapId, { ...currentStats });
        return { snapId };
      }
      if (method === "cow_restore") {
        const snapId = typeof params.snapId === "string" ? params.snapId : "";
        const saved = snapshots.get(snapId);
        if (saved !== undefined) {
          currentStats = { ...saved };
        }
        return { ok: true };
      }
      if (method === "cow_drop") {
        const snapId = typeof params.snapId === "string" ? params.snapId : "";
        snapshots.delete(snapId);
        return { ok: true };
      }
      if (method === "import_code") {
        currentStats = { ...baseStats };
        return { ok: true };
      }
      if (method === "set_gem") {
        const group = typeof params.group === "number" ? params.group : 0;
        const index = typeof params.index === "number" ? params.index : 0;
        const enabled = params.enabled;
        if (enabled === false) {
          if (group === 1 && index === 1) {
            currentStats = { ...currentStats, CombinedDPS: 0, TotalDPS: 0 };
          } else if (group === 1 && index === 2) {
            currentStats = { ...currentStats, CombinedDPS: 96000, TotalDPS: 92000 };
          }
          // Group 2 gem 1 (Blink) intentionally leaves CombinedDPS unchanged so
          // diffDigest omits CombinedDPS and ablate must record delta=0 rather than skipping.
        }
        return { ok: true, changed: true };
      }
      return {};
    });

    const report = await runAblate(worker, { kind: "gem", metric: "dps" });
    assert.equal(report.baseline.dps, 120000);
    assert.equal(report.baseline.dpsKey, "CombinedDPS");
    assert.equal(report.candidateCount, 3);
    assert.equal(report.evaluated, 3);
    assert.equal(report.skipped, 0);
    assert.equal(report.complete, true);
    assert.equal(report.qualityComplete, true);
    assert.deepEqual(
      report.ranked.map((r) => [r.id, r.loss]),
      [
        ["gem:1:1", 120000],
        ["gem:1:2", 24000],
        ["gem:2:1", 0],
      ],
    );
  });

  it("stops early in serial CoW after consecutive initial failures instead of running every candidate", async () => {
    let setGemCalls = 0;
    const worker = makeMockWorker(makeCaps({ evalNodePaths: false }), async (method) => {
      if (method === "get_build_info") {
        return { level: 90, treeVersion: "1_0" };
      }
      if (method === "list_skills") {
        return {
          mainSocketGroup: 1,
          groups: [
            {
              index: 1,
              displayLabel: "Main",
              enabled: true,
              gems: Array.from({ length: 25 }, (_, i) => ({
                index: i + 1,
                name: `Gem ${i + 1}`,
                enabled: true,
              })),
            },
          ],
        };
      }
      if (method === "get_stats") {
        return { stats: { FullDPS: 0, CombinedDPS: 50000, TotalEHP: 8000 } };
      }
      if (method === "get_sidebar") {
        return { warnings: [] };
      }
      if (method === "get_build_header") {
        return {};
      }
      if (method === "export_code") {
        return { code: "snap-code" };
      }
      if (method === "snapshot_create") {
        return { token: "tok-1" };
      }
      if (method === "snapshot_restore" || method === "snapshot_drop" || method === "import_code") {
        return { ok: true };
      }
      if (method === "set_gem") {
        setGemCalls += 1;
        throw new Error("simulated bridge failure");
      }
      return {};
    });

    await assert.rejects(
      () => runAblate(worker, { kind: "gem", metric: "dps" }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, "POE2-ABLATE-INCOMPLETE");
        assert.equal(err.exitCode, 5);
        assert.match(err.message, /stopped early after 5 consecutive/);
        assert.match(err.message, /simulated bridge failure/);
        assert.equal(isRecord(err.details) ? err.details.earlyStopped : false, true);
        return true;
      },
    );
    assert.equal(setGemCalls, ABLATE_EARLY_STOP_STREAK);
  });

  it("caps serial CoW node fallback to DEFAULT_COW_NODE_MAX_SINGLES when eval_node_paths is unavailable", async () => {
    const totalNodes = DEFAULT_COW_NODE_MAX_SINGLES + 15;
    const allocatedNodes = Array.from({ length: totalNodes }, (_, i) => i + 1000);
    const { transport } = createStatefulMockBridge({
      allocatedNodes,
      stats: {
        FullDPS: 0,
        CombinedDPS: 80000,
        TotalEHP: 9000,
        Life: 2000,
        Spirit: 100,
      },
    });

    const report = await runAblate(transport, { kind: "node", metric: "dps" });
    assert.equal(report.candidateCount, totalNodes);
    assert.equal(report.evaluated, DEFAULT_COW_NODE_MAX_SINGLES);
    assert.equal(report.complete, false);
    assert.equal(report.limits.maxSingles, DEFAULT_COW_NODE_MAX_SINGLES);
    assert.equal(report.skipped, 15);
    assert.ok(
      report.limitations.some((line) => line.includes(`top ${DEFAULT_COW_NODE_MAX_SINGLES}`)),
    );
  });

  it("preserves successful batch node results in kind=all when CoW gem candidates fail consecutively", async () => {
    const nodeIds = Array.from({ length: 10 }, (_, i) => 2000 + i);
    const worker = makeMockWorker(makeCaps({ evalNodePaths: true }), async (method, params) => {
      if (method === "get_build_info") {
        return { level: 90, treeVersion: "1_0" };
      }
      if (method === "get_tree_state") {
        return { allocatedNodes: nodeIds };
      }
      if (method === "list_skills") {
        return {
          mainSocketGroup: 1,
          groups: [
            {
              index: 1,
              displayLabel: "Main",
              enabled: true,
              gems: Array.from({ length: 6 }, (_, i) => ({
                index: i + 1,
                name: `Failing Gem ${i + 1}`,
                enabled: true,
              })),
            },
          ],
        };
      }
      if (method === "list_items") {
        return { items: [], slots: [] };
      }
      if (method === "list_config") {
        return { sections: [] };
      }
      if (method === "get_stats") {
        return { stats: { FullDPS: 0, CombinedDPS: 100000, TotalEHP: 10000 } };
      }
      if (method === "get_sidebar") {
        return { warnings: [] };
      }
      if (method === "get_build_header") {
        return {};
      }
      if (method === "export_code") {
        return { code: "snap-code" };
      }
      if (method === "cow_snapshot") {
        return { snapId: "snap-1" };
      }
      if (method === "cow_restore" || method === "cow_drop") {
        return { ok: true };
      }
      if (method === "eval_node_paths") {
        const rawCands = Array.isArray(params.candidates) ? params.candidates : [];
        const results = rawCands.map((entry, idx) => {
          const rec = isRecord(entry) ? entry : {};
          const key = typeof rec.key === "string" ? rec.key : "";
          const delta = -(idx + 1) * 500;
          return {
            key,
            mode: "remove",
            nodeCount: 1,
            outputStats: { FullDPS: 0, CombinedDPS: 100000 + delta, TotalEHP: 10000 },
            deltas: { FullDPS: 0, CombinedDPS: delta, TotalEHP: 0 },
          };
        });
        return {
          useFullDPS: false,
          baseStats: { FullDPS: 0, CombinedDPS: 100000, TotalEHP: 10000 },
          results,
          evaluatedCount: results.length,
          elapsedMs: 5,
        };
      }
      if (method === "set_gem") {
        throw new Error("simulated gem failure");
      }
      return {};
    });

    const report = await runAblate(worker, { kind: "all", metric: "dps" });
    assert.equal(report.candidateCount, 16);
    assert.equal(report.evaluated, 16);
    assert.equal(report.skipped, 6);
    assert.equal(report.ranked.length, 10);
    assert.equal(report.ranked[0]?.kind, "node");
    assert.equal(report.ranked[0]?.loss, 5000);
  });
});
