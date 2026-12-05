// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AblateCandidate,
  type AblateMeasurement,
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
} from "@pob4agents/analyzer";

const TREE_STATE = { allocatedNodes: [100, 200, 200.0, "x"] };
const SKILLS = {
  groups: [
    {
      index: 1,
      label: "Main",
      enabled: true,
      gemList: [
        { index: 1, name: "Spark", enabled: true },
        { index: 2, name: "Unleash", enabled: false },
      ],
    },
    { index: 2, label: "Off", enabled: false, gemList: [{ index: 1, name: "Flame Wall" }] },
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

describe("ablate candidate enumeration", () => {
  it("reads allocated nodes and ignores non-numeric entries", () => {
    const nodes = nodeCandidates(TREE_STATE);
    assert.deepEqual(
      nodes.map((n) => n.id),
      ["node:100", "node:200", "node:200"],
    );
    assert.deepEqual(nodes[0]?.spec, { treeNode: 100, treeAction: "remove" });
  });

  it("only lists gems of enabled groups and only enabled gems", () => {
    const gems = gemCandidates(SKILLS);
    assert.deepEqual(
      gems.map((g) => g.id),
      ["gem:1:1"],
    );
    assert.deepEqual(gems[0]?.spec, { gemGroup: 1, gemIndex: 1, gemEnabled: false });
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
    assert.equal(collectCandidates("node", state).length, 3);
    assert.equal(collectCandidates("all", state).length, 3 + 1 + 1 + 2);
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

describe("ablate ranking and honesty", () => {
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

  it("reports zero measurement as incomplete rather than complete", () => {
    const flags = honestyFlags(candidates, new Map(), [{ id: "a" }], 0);
    assert.equal(flags.complete, false);
    assert.equal(flags.qualityComplete, false);
    assert.equal(honestyFlags(candidates, measurements(), [], 0).complete, true);
    assert.equal(honestyFlags(candidates, measurements(), [{ id: "c" }], 1).qualityComplete, false);
  });

  it("computes pair interaction and the coverage table", () => {
    const pool = candidates.slice(0, 2);
    const pairs = pairInteractions(pool, measurements(), new Map([["a+b", 150]]), "dps", 5);
    assert.equal(pairs.length, 1);
    // loss(both) - loss(a) - loss(b) = 150 - 100 - 5 = 45
    assert.equal(pairs[0]?.interaction, 45);
    assert.equal(pairCombinations(pool, 10).length, 1);

    const coverage = coverageOf(candidates, measurements(), [{ id: "c" }]);
    assert.equal(coverage.total, 3);
    assert.equal(coverage.evaluated, 3);
    assert.equal(coverage.byKind.node?.total, 2);
  });

  it("reads DPS and EHP deltas from the what-if delta table", () => {
    assert.equal(readDpsDelta({ CombinedDPS: -7 }), -7);
    assert.equal(readDpsDelta({ TotalEHP: -7 }), null);
    assert.equal(readEhpDelta({ TotalEHP: -9 }), -9);
  });

  it("keeps a null percentage when the other metric was not measured", () => {
    const onlyDps = new Map([["a", { dpsDelta: -100, ehpDelta: null, verified: true }]]);
    const { rows } = rankMeasurements(candidates.slice(0, 1), onlyDps, {
      metric: "dps",
      beforeDps: 1000,
      beforeEhp: 500,
    });
    assert.equal(rows[0]?.ehp, null);
    assert.equal(rows[0]?.ehpPct, null);
    assert.equal(rows[0]?.dpsPct, 10);
  });

  it("ranks real losses above a gain from removing something", () => {
    const ranked = rankMeasurements(
      candidates.slice(0, 2),
      new Map([
        // Removing A costs 10; removing B *gains* 900 (a drawback lifted).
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

  it("calls a capped run incomplete even when every attempted candidate measured", () => {
    const capped = candidates.slice(0, 2);
    const measured = new Map<string, AblateMeasurement>([
      ["a", { dpsDelta: -1, ehpDelta: null, verified: true }],
    ]);
    // The attempt set is complete, so no failure threshold triggers...
    assert.equal(honestyFlags(capped, measured, [], 0).complete, false);
    // ...and against every candidate the run is explicitly partial.
    const all = honestyFlags(candidates, measured, [{ id: "b" }, { id: "c" }], 0);
    assert.equal(all.complete, false);
    assert.equal(all.qualityComplete, false);
  });
});
