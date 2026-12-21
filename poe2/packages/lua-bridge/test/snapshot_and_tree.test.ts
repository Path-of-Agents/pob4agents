// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { luaTopLevelFields } from "@pob4agents/game-data";
import {
  cleanPointsRecord,
  discoverLatestTreeVersion,
  type EngineCaps,
  enumerateJewelSocketsFromLua,
  estimateRespecCost,
  findDisconnectedPassiveNodes,
  loadClassSpecsFromTree,
  loadGoldRespecPrices,
  loadJewelSlotsFromTree,
  loadJewelSocketsFromTree,
  loadQuestKeysFromLua,
  loadTreeGrantedSkillsFromTree,
  loadTreeNodeCatalog,
  parseGoldRespecPricesFromLua,
  parseTreeGraphFromLua,
  parseTreeNodesFromLua,
  readTreeLuaNodes,
  type SnapshotWorker,
  statDrift,
  withCowSnapshot,
} from "@pob4agents/lua-bridge";
import {
  loadQuestRewardsDualAbi,
  parseQuestRewardKeysFromLua,
  parseTreeGrantedSkillsFromLua,
} from "../src/tree/runtime.js";

interface MockBuildState {
  level: number;
  life: number;
  spirit: number;
  dps: number;
  tribute: number;
  pointsUsed: number;
}

class MockCowLevelWorker implements SnapshotWorker {
  readonly slotName = "main";
  lastGoodCode: string | null = "CODE_LV92";
  hasLoadedBuild = true;

  private reqCount = 0;
  private readonly caps: EngineCaps;
  private readonly snaps = new Map<string, MockBuildState>();
  private readonly codes = new Map<string, MockBuildState>();

  state: MockBuildState = {
    level: 92,
    life: 2409,
    spirit: 160,
    dps: 123729.47,
    tribute: 18,
    pointsUsed: 112,
  };

  /**
   * Modes to exercise #34-B4:
   * - "tribute_cleared_on_flush": cow_restore leaks Tribute (+3) when level changed,
   *   but clear_derived_cache / pump restores Tribute to exact baseline -> 0 drift, no fallback!
   * - "tribute_persistent_drift": Tribute remains drifted even after pump -> triggers clean
   *   import_code fallback with honest GT-33 restoreFallback string!
   * - "level_and_tribute_drift": cow_restore fails to reset level (leaving Life/CombinedDPS
   *   and Tribute drifted), while clear_derived_cache only restores Tribute and reports
   *   matchesBaseline=true -> flush must NOT early-return and must still restore level + pump.
   */
  driftMode:
    | "clean"
    | "tribute_cleared_on_flush"
    | "tribute_persistent_drift"
    | "level_and_tribute_drift" = "clean";
  clearMatchesBaseline: boolean | undefined = undefined;
  readonly calls: string[] = [];
  readonly setLevelValues: number[] = [];
  /** Makes export_code fail, as the engine does for a build it cannot serialise. */
  failExport = false;

  constructor(caps: EngineCaps = { cowSnapshot: true, clearDerivedCache: true }) {
    this.caps = caps;
    this.codes.set("CODE_LV92", { ...this.state });
  }

  isAlive(): boolean {
    return true;
  }

  getGeneration(): number {
    return 1;
  }

  getRequestCount(): number {
    return this.reqCount;
  }

  getCaps(): EngineCaps {
    return this.caps;
  }

  async call(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
  ): Promise<Record<string, unknown>> {
    this.reqCount += 1;
    this.calls.push(method);

    if (method === "cow_snapshot") {
      const id = `cow_${this.snaps.size + 1}`;
      this.snaps.set(id, { ...this.state });
      return { snapId: id };
    }
    if (method === "cow_restore") {
      const id = typeof params.snapId === "string" ? params.snapId : "";
      const snap = this.snaps.get(id);
      if (!snap) {
        throw new Error(`Unknown snapshot ${id}`);
      }
      const hadLevelChange = this.state.level !== snap.level;
      if (hadLevelChange && this.driftMode === "level_and_tribute_drift") {
        // Leave level (and derived Life/CombinedDPS) un-restored alongside leaked Tribute.
        this.state.tribute = snap.tribute + 3;
      } else {
        this.state = { ...snap };
        if (hadLevelChange && this.driftMode !== "clean") {
          // Simulate PoB2 #34-B4 cached Tribute residue after level change.
          this.state.tribute = snap.tribute + 3;
        }
      }
      if (params.drop === true) {
        this.snaps.delete(id);
      }
      return { ok: true };
    }
    if (method === "clear_derived_cache") {
      if (
        this.driftMode === "tribute_cleared_on_flush" ||
        this.driftMode === "level_and_tribute_drift"
      ) {
        const baseline = params.baseline;
        if (
          typeof baseline === "object" &&
          baseline !== null &&
          "Tribute" in baseline &&
          typeof baseline.Tribute === "number"
        ) {
          this.state.tribute = baseline.Tribute;
        }
      }
      return this.clearMatchesBaseline !== undefined
        ? { ok: true, matchesBaseline: this.clearMatchesBaseline }
        : { ok: true };
    }
    if (method === "cow_drop" || method === "pump") {
      return { ok: true };
    }
    if (
      method === "set_build_field" &&
      params.field === "level" &&
      typeof params.value === "number"
    ) {
      this.setLevelValues.push(params.value);
      const deltaLv = params.value - this.state.level;
      this.state.level = params.value;
      this.state.life += deltaLv * 12;
      this.state.dps += deltaLv * 1000;
      if (deltaLv > 0) {
        this.state.tribute += 3;
      }
      return { ok: true, level: this.state.level };
    }
    if (method === "export_code") {
      if (this.failExport) {
        throw new Error("RPC 'export_code' failed");
      }
      const code = `CODE_LV${this.state.level}_T${this.state.tribute}`;
      this.codes.set(code, { ...this.state });
      return { code };
    }
    if (method === "import_code") {
      const code = typeof params.code === "string" ? params.code : "";
      const saved = this.codes.get(code);
      if (saved) {
        this.state = { ...saved };
      }
      return { ok: true };
    }
    if (method === "get_stats") {
      return {
        stats: {
          Life: this.state.life,
          Spirit: this.state.spirit,
          CombinedDPS: this.state.dps,
          TotalEHP: 10702.3,
          Tribute: this.state.tribute,
        },
      };
    }
    if (method === "get_sidebar") {
      return { warnings: [] };
    }
    if (method === "get_build_info") {
      return {
        level: this.state.level,
        classId: 9,
        className: "Mercenary",
        points: { used: this.state.pointsUsed, usedMax: 123 },
      };
    }
    if (method === "get_build_header") {
      return { level: this.state.level };
    }
    return { ok: true };
  }
}

describe("@pob4agents/lua-bridge CoW Snapshot Transactions (#34-B4)", () => {
  it("isolates and clears derived Tribute cache on what-if config --level 95 with zero drift", async () => {
    const worker = new MockCowLevelWorker({ cowSnapshot: true, clearDerivedCache: true });
    worker.driftMode = "tribute_cleared_on_flush";

    const res = await withCowSnapshot(
      worker,
      async (w) => {
        await w.call("set_build_field", { field: "level", value: 95 });
        return { op: "level", value: 95 };
      },
      { apply: false },
    );

    assert.equal(res.game, "poe2");
    assert.equal(res.applied, false);
    assert.equal(res.verified, true);
    assert.equal(res.restoreFallback, undefined);
    assert.equal(worker.state.level, 92);
    assert.equal(worker.state.life, 2409);
    assert.equal(worker.state.tribute, 18);
    assert.equal(worker.calls.includes("clear_derived_cache"), true);
    assert.equal(worker.calls.includes("import_code"), false);
    assert.equal(worker.calls.includes("pump"), true);

    // When clear_derived_cache confirms matchesBaseline=true, flush exits early without redundant pump.
    const fastWorker = new MockCowLevelWorker({ cowSnapshot: true, clearDerivedCache: true });
    fastWorker.driftMode = "tribute_cleared_on_flush";
    fastWorker.clearMatchesBaseline = true;
    const fastRes = await withCowSnapshot(
      fastWorker,
      async (w) => {
        await w.call("set_build_field", { field: "level", value: 95 });
        return { op: "level", value: 95 };
      },
      { apply: false },
    );
    assert.equal(fastRes.verified, true);
    assert.equal(fastRes.restoreFallback, undefined);
    assert.equal(fastWorker.calls.includes("clear_derived_cache"), true);
    assert.equal(fastWorker.calls.includes("pump"), false);
    assert.equal(fastWorker.calls.filter((c) => c === "set_build_field").length, 1);

    // When non-derived stats drift alongside Tribute (e.g. level stayed at 95), flush must NOT
    // early-return even if clear_derived_cache reports matchesBaseline=true; it must restore level + pump.
    const levelDriftWorker = new MockCowLevelWorker({ cowSnapshot: true, clearDerivedCache: true });
    levelDriftWorker.driftMode = "level_and_tribute_drift";
    levelDriftWorker.clearMatchesBaseline = true;
    const levelDriftRes = await withCowSnapshot(
      levelDriftWorker,
      async (w) => {
        await w.call("set_build_field", { field: "level", value: 95 });
        return { op: "level", value: 95 };
      },
      { apply: false },
    );
    assert.equal(levelDriftRes.verified, true);
    assert.equal(levelDriftRes.restoreFallback, undefined);
    assert.equal(levelDriftWorker.state.level, 92);
    assert.equal(levelDriftWorker.state.life, 2409);
    assert.equal(levelDriftWorker.state.tribute, 18);
    assert.equal(levelDriftWorker.calls.includes("clear_derived_cache"), true);
    assert.equal(levelDriftWorker.calls.includes("pump"), true);
    assert.equal(levelDriftWorker.calls.includes("import_code"), false);
    assert.deepEqual(levelDriftWorker.setLevelValues, [95, 92]);
  });

  it("re-imports cleanly and surfaces honest GT-33 restoreFallback when Tribute drift persists", async () => {
    const worker = new MockCowLevelWorker({ cowSnapshot: true, clearDerivedCache: true });
    worker.driftMode = "tribute_persistent_drift";

    const res = await withCowSnapshot(
      worker,
      async (w) => {
        await w.call("set_build_field", { field: "level", value: 95 });
        return { op: "level", value: 95 };
      },
      { apply: false },
    );

    assert.equal(res.verified, true);
    assert.equal(worker.state.level, 92);
    assert.equal(worker.state.tribute, 18);
    assert.equal(worker.calls.includes("import_code"), true);
    assert.ok(res.restoreFallback !== undefined);
    assert.match(
      res.restoreFallback,
      /CoW restore drifted \(1 stat\(s\) differ after CoW restore \(e\.g\. Tribute\)\); restored by re-importing/,
    );
  });

  it("commits when apply=true and rolls back cleanly when mutation throws", async () => {
    const worker = new MockCowLevelWorker();
    const committed = await withCowSnapshot(
      worker,
      async (w) => {
        await w.call("set_build_field", { field: "level", value: 95 });
        return { op: "level", value: 95 };
      },
      { apply: true },
    );
    assert.equal(committed.applied, true);
    assert.equal(worker.state.level, 95);

    await assert.rejects(
      () =>
        withCowSnapshot(
          worker,
          async (w) => {
            await w.call("set_build_field", { field: "level", value: 100 });
            throw new Error("boom during mutation");
          },
          { apply: false },
        ),
      /boom during mutation/,
    );
    assert.equal(worker.state.level, 95);

    // A commit whose export fails undoes the edit, so the engine keeps the recorded build.
    const recorded = worker.lastGoodCode;
    worker.failExport = true;
    await assert.rejects(
      () =>
        withCowSnapshot(
          worker,
          async (w) => {
            await w.call("set_build_field", { field: "level", value: 99 });
            return { op: "level", value: 99 };
          },
          { apply: true },
        ),
      /export_code' failed/,
    );
    assert.equal(worker.state.level, 95);
    assert.equal(worker.lastGoodCode, recorded);
    worker.failExport = false;
    assert.deepEqual(statDrift({ Life: 1000, Tribute: 18 }, { Life: 1000, Tribute: 21 }), [
      "Tribute",
    ]);
  });
});

describe("@pob4agents/lua-bridge 1.0 Anti-Rot tree/runtime.ts", () => {
  it("parses top-level tree.lua nodes (ignoring groups[N].nodes), skips class/asc starts, enumerates 32+ jewel sockets, and prices respec 1x/5x", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-10-"));
    try {
      const td10 = path.join(tmpRoot, "PoE2", "TreeData", "1_0");
      const dataDir = path.join(tmpRoot, "PoE2", "Data");
      fs.mkdirSync(td10, { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });

      const jewelLines = Array.from(
        { length: 32 },
        (_, i) => `        [${i + 1}] = ${20001 + i}`,
      ).join(",\n");
      // Place ["groups"] with nested ["nodes"] BEFORE top-level ["nodes"] to mirror PoB2 alphabetical order!
      const treeLua = `return {
    ["classes"] = {
        [1] = {
            ["name"] = "Monk",
            ["integerId"] = 10,
            ["ascendancies"] = {
                [1] = { ["id"] = "Monk1", ["name"] = "Invoker", ["internalId"] = "Monk1" },
            },
        },
        [2] = {
            ["name"] = "Shadow",
            ["integerId"] = 4,
            ["ascendancies"] = {
                [1] = { ["id"] = "Shadow1", ["name"] = "Assassin", ["internalId"] = "Shadow1" },
            },
        },
    },
    ["groups"] = {
        [2] = {
            ["nodes"] = {
                [1] = 49380,
                [2] = 49381,
            },
        },
    },
    ["jewelSlots"] = {
${jewelLines}
    },
    ["nodes"] = {
        [100] = { ["name"] = "Monk Start", ["classesStart"] = { [1] = 10 } },
        [101] = { ["name"] = "Flow Like Water", ["isNotable"] = true },
        [102] = { ["name"] = "Old Travel Node" },
        [200] = { ["name"] = "Invoker Start", ["ascendancyName"] = "Invoker", ["isAscendancyStart"] = true },
        [201] = { ["name"] = "Lead Me Through Grace", ["ascendancyName"] = "Invoker" },
        [401] = { ["name"] = "WS2 Staff Node" },
        [20032] = { ["name"] = "Jewel Socket", ["isJewelSocket"] = true },
        [20099] = { ["name"] = "Outer Ring Socket", ["isJewelSocket"] = true },
    },
}
`;
      fs.writeFileSync(path.join(td10, "tree.lua"), treeLua, "utf8");
      fs.writeFileSync(
        path.join(dataDir, "Misc.lua"),
        `data.goldRespecPrices = {\n    [80] = 5000,\n    [90] = 8411,\n}\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(dataDir, "QuestRewards.lua"),
        `return {\n  { ["Act"] = 1, ["Type"] = "Normal", ["Area"] = "Clearfell", ["useConfig"] = true },\n  { ["Act"] = 5, ["Type"] = "Cruel", ["Area"] = "Chamber", ["useConfig"] = true, ["Options"] = { "A", "B" } },\n}\n`,
        "utf8",
      );

      assert.equal(discoverLatestTreeVersion(tmpRoot), "1_0");
      const catalog = loadTreeNodeCatalog(tmpRoot, "1_0");
      assert.ok(catalog !== null);
      assert.equal(catalog.has(49380), false); // groups[2].nodes must NOT pollute top-level nodes!
      assert.equal(catalog.get(100)?.isClassStart, true);
      assert.equal(catalog.get(200)?.isAscendancyStart, true);
      assert.equal(catalog.get(201)?.isAscendancy, true);
      assert.equal(catalog.get(20099)?.isJewelSocket, true);

      // 32 jewelSlots + extra isJewelSocket node 20099 = 33 sockets dynamically enumerated
      const slots = loadJewelSlotsFromTree(tmpRoot, "1_0");
      assert.ok(slots !== null);
      assert.equal(slots.size, 32);
      assert.equal(slots.get(31), 20032);
      const sockets = loadJewelSocketsFromTree(tmpRoot, "1_0");
      assert.ok(sockets !== null);
      assert.equal(sockets.length, 33);
      assert.equal(sockets.includes(20099), true);
      assert.equal(enumerateJewelSocketsFromLua(treeLua).length, 33);

      const classes = loadClassSpecsFromTree(tmpRoot, "1_0");
      assert.ok(classes !== null);
      assert.equal(
        classes.some(
          (c) => c.className === "Shadow" && c.classId === 4 && c.ascendancyName === "Assassin",
        ),
        true,
      );

      // Respec cost: skips classesStart(100) and isAscendancyStart(200); 2 normal(102,401) x1 + 1 asc(201) x5 = 7 * 8411
      const prices = loadGoldRespecPrices(tmpRoot);
      assert.ok(prices !== null);
      const est = estimateRespecCost([100, 102, 200, 201, 401], {
        catalog,
        goldPrices: prices,
        level: 90,
      });
      assert.equal(est.available, true);
      assert.equal(est.skippedStartNodes, 2);
      assert.equal(est.normalNodesRemoved, 2);
      assert.equal(est.ascendancyNodesRemoved, 1);
      assert.equal(est.normalGold, 2 * 8411);
      assert.equal(est.ascendancyGold, 5 * 8411);
      assert.equal(est.totalGold, 7 * 8411);

      // Positional goldRespecPrices array support
      const posPrices = parseGoldRespecPricesFromLua(
        "data.goldRespecPrices = { 15, 19, 24, 30, 40 }",
      );
      const posEst = estimateRespecCost([100, 102, 200, 201, 401], {
        catalog: parseTreeNodesFromLua(treeLua),
        goldPrices: posPrices,
        level: 5,
      });
      assert.equal(posEst.totalGold, 7 * 40);

      // QuestRewards.lua dynamic keys
      const qKeys = loadQuestKeysFromLua(tmpRoot);
      assert.ok(qKeys !== null);
      assert.deepEqual(qKeys.booleanKeys, ["questAct1NormalClearfell"]);
      assert.deepEqual(qKeys.optionKeys, ["questAct5CruelChamber"]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("links tree nodes as the engine does: never to image-only, missing or the same node", () => {
    const treeLua = [
      "return {",
      "  nodes={",
      '    [1]={ classesStart={ [1]="Witch" }, connections={ [1]={ id=2 }, [2]={ id=9 }, [3]={ id=1 } } },',
      '    [2]={ name="Brace } in -- a string", connections={ [1]={ id=3 } } }, -- }',
      "    [3]={ isOnlyImage=true, connections={ [1]={ id=4 } } },",
      "    [4]={ connections={} },",
      "  },",
      "}",
    ].join("\n");
    const graph = parseTreeGraphFromLua(treeLua);
    assert.deepEqual([...graph.validNodeIds].sort(), [1, 2, 3, 4]);
    assert.deepEqual(
      [...graph.adjacency.entries()].sort((a, b) => a[0] - b[0]),
      [
        [1, [2]],
        [2, [1]],
      ],
    );
    assert.deepEqual(graph.classStartByName.get("witch"), [1]);
  });

  it("reads a node's own fields, never a nested table's", () => {
    const entry = [
      'name="A {b}", orbit=2,',
      "connections={ [1]={ id=7, orbit=9 } },",
      "options={ Alt={ isAscendancyStart=true, name='x}' } }, -- {",
      "isNotable=true",
    ].join("\n");
    const own = luaTopLevelFields(entry);
    assert.match(own, /name="A \{b\}"/);
    assert.match(own, /connections=\{\}/);
    assert.match(own, /options=\{\}/);
    assert.match(own, /isNotable=true/);
    assert.doesNotMatch(own, /orbit=9|isAscendancyStart/);
  });

  it("extracts Grants Skill entries from tree.lua nodes cleanly", () => {
    const treeLua = [
      "return {",
      "  nodes={",
      '    [11641]={ ascendancyName="Gemling Legionnaire", name="Essence of Virtue", stats={ [1]="Grants Skill: Virtuous Barrier" } },',
      '    [99999]={ name="Synthetic Node", stats={ [1]="+10 to Strength", [2]="Grants Skill: Level 12 Elemental Storm" } },',
      '    [12345]={ name="Plain Node", stats={ [1]="+5 to Dexterity" } },',
      "  },",
      "}",
    ].join("\n");
    const parsed = parseTreeGrantedSkillsFromLua(treeLua);
    assert.deepEqual(parsed, [
      { nodeId: 11641, skillName: "Virtuous Barrier", level: 1 },
      { nodeId: 99999, skillName: "Elemental Storm", level: 12 },
    ]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-grants-"));
    try {
      const td = path.join(tmpDir, "TreeData", "0_5");
      fs.mkdirSync(td, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "Launch.lua"), "", "utf8");
      fs.writeFileSync(path.join(tmpDir, "GameVersions.lua"), "", "utf8");
      fs.writeFileSync(path.join(td, "tree.lua"), treeLua, "utf8");
      assert.deepEqual(loadTreeGrantedSkillsFromTree(tmpDir, "0_5"), parsed);
      // Must not cross-version fallback when an explicit older treeVersion is missing
      assert.equal(loadTreeGrantedSkillsFromTree(tmpDir, "0_4"), null);
      assert.deepEqual(loadTreeGrantedSkillsFromTree(tmpDir), parsed);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("orders suffixed tree versions deterministically when discovering TreeData directories", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-suffix-"));
    try {
      const makeTree = (dirName: string): void => {
        const dir = path.join(tmpDir, "PoE2", "TreeData", dirName);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "tree.lua"), "return { nodes = {} }\n", "utf8");
      };
      makeTree("0_5");
      makeTree("1_0_beta");
      makeTree("Legion");
      assert.equal(discoverLatestTreeVersion(tmpDir), "1_0_beta");

      makeTree("1_0_rc2");
      assert.equal(discoverLatestTreeVersion(tmpDir), "1_0_rc2");

      makeTree("1_0_rc10");
      assert.equal(discoverLatestTreeVersion(tmpDir), "1_0_rc10");

      makeTree("1_0");
      assert.equal(discoverLatestTreeVersion(tmpDir), "1_0");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts quest reward keys from flat, nested Act tables, quoted return headers, and escaped quotes with deterministic dedup", () => {
    const nestedQuestLua = `
-- return { { ["Act"] = 99, ["Type"] = "Fake", ["Area"] = "Commented", ["useConfig"] = true } }
local docBanner = "return { { ['Description'] = 'Fake', ['Area'] = 'Quoted', ['Info'] = 'Hijack', ['useConfig'] = true } }"
local rawBanner = [[return { { Description = "FakeLong", Area = "Long", Info = "Hijack", useConfig = true } }]]
--[[
  { ["Description"] = "Act 9", ["Area"] = "BlockComment", ["Info"] = "Skip", ["UseConfig"] = true }
]]
return -- trailing header comment before opening brace
{
  -- Flat 0.5.5 entry
  {
    ["Act"] = 1,
    ["Description"] = "Act 1",
    ["Area"] = "Clearfell",
    ["Info"] = "Beira",
    ["Stat"] = "Grants {cold} -- not a comment; useConfig = true",
    ["useConfig"] = true,
  },
  -- Disabled entry whose string mentions useConfig = true and Options = {
  {
    ["Act"] = 1,
    ["Description"] = "Act 1",
    ["Area"] = "Hunting Grounds",
    ["Info"] = "Crowbell",
    ["Stat"] = [[Tooltip mentions useConfig = true and Options = { none }]],
    ["useConfig"] = false,
  },
  -- Single-quoted and escaped-quote entry
  {
    ['Act'] = 3,
    ['Description'] = 'Act 3',
    ['Area'] = 'Beira\\'s Clearing',
    ["Info"] = "The \\"Iron\\" Shrine",
    ['useConfig'] = true,
  },
  -- Nested Act 5 / sub-group layout for 1.0
  ["Act 5"] = {
    {
      ["Act"] = 5,
      ["Description"] = "Act 5",
      ["Area"] = "Oriath Docks",
      ["Info"] = "Boss",
      ["UseConfig"] = true,
    },
    ["Optional"] = {
      {
        ["Act"] = 5,
        ["Description"] = "Act 5",
        ["Area"] = "Sunken Vault",
        ["Info"] = "Altar",
        ["Options"] = {
          "Choice {A} }",
          "Choice {B} {",
        },
        ["UseConfig"] = true,
      },
      -- Duplicate of Act 1 Beira to verify dedup preserves first-seen order
      {
        ["Act"] = 1,
        ["Description"] = "Act 1",
        ["Area"] = "Clearfell",
        ["Info"] = "Beira",
        ["useConfig"] = true,
      },
    },
  },
}
`;
    const parsed = parseQuestRewardKeysFromLua(nestedQuestLua);
    assert.deepEqual(parsed.booleanKeys, [
      "questAct 1ClearfellBeira",
      `questAct 3Beira's ClearingThe "Iron" Shrine`,
      "questAct 5Oriath DocksBoss",
    ]);
    assert.deepEqual(parsed.optionKeys, ["questAct 5Sunken VaultAltar"]);
  });
});

describe("cleanPointsRecord deterministic key ordering", () => {
  it("produces byte-identical JSON regardless of top-level and nested weaponSets key insertion order", () => {
    const orderA: Record<string, unknown> = {
      used: 121,
      max: 123,
      ascUsed: 8,
      ascMax: 8,
      display: "^7121/123 ^x808080(8/8)",
      weaponSets: [
        { used: 18, max: 24, set: 1, breakdown: { travel: 4, notable: 14 } },
        { max: 24, set: 2, used: 16, breakdown: { notable: 12, travel: 4 } },
      ],
    };
    const orderB: Record<string, unknown> = {
      weaponSets: [
        { breakdown: { notable: 14, travel: 4 }, set: 1, max: 24, used: 18 },
        { set: 2, breakdown: { travel: 4, notable: 12 }, used: 16, max: 24 },
      ],
      display: "^7121/123 ^x808080(8/8)",
      ascMax: 8,
      max: 123,
      ascUsed: 8,
      used: 121,
    };

    const cleanedA = cleanPointsRecord(orderA);
    const cleanedB = cleanPointsRecord(orderB);
    assert.equal(JSON.stringify(cleanedA), JSON.stringify(cleanedB));
    assert.deepEqual(Object.keys(cleanedA), [
      "ascMax",
      "ascUsed",
      "display",
      "max",
      "used",
      "weaponSets",
    ]);
    assert.equal(cleanedA.display, "121/123 (8/8)");
  });

  it("handles prototype-named keys safely without mutating Object.prototype", () => {
    const raw: unknown = JSON.parse(
      '{"used":10,"__proto__":{"polluted":true},"constructor":"safe"}',
    );
    const cleaned = cleanPointsRecord(raw);
    assert.equal(Object.getPrototypeOf(cleaned), Object.prototype);
    assert.equal(Object.hasOwn(cleaned, "__proto__"), true);
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
    assert.equal(cleaned.used, 10);
    assert.equal(cleaned.constructor, "safe");
  });
});

describe("v0.27.0 dual-ABI quest rewards, isOnlyWeaponSet, and isHideConnection", () => {
  it("excludes isHideConnection edges from adjacency while preserving standalone isQuestReward nodes", () => {
    const sampleTree = `return {
      classes = {
        [1] = { integerId = 3, name = "Duelist", ascendancies = { [1] = { id = "Master at Arms", internalId = "Duelist1", name = "Master at Arms" } } },
        [2] = { integerId = 1, name = "Witch", ascendancies = { [1] = { id = "Blood Mage", internalId = "Witch2", name = "Blood Mage" } } }
      },
      nodes = {
        [50986] = { name = "DUELIST", classesStart = { "Duelist" }, connections = { [1] = { id = 97, orbit = 0 } }, stringId = "duelist_start" },
        [97] = { name = "Attack \\"Edge\\"", connections = {}, stats = { [1] = "10% increased \\"Quoted\\" Damage" }, stringId = "duelist_1" },
        [50042] = { name = "Manifold Master", ascendancyName = "Master at Arms", connections = { [1] = { id = 32805, orbit = 0 } }, stringId = "AscendancyDuelist1ThreeWeaponSetsNode_" },
        [32805] = { name = "Weapon Mastery: Ruin", ascendancyName = "Master at Arms", isFreeAllocate = true, isHideConnection = true, isOnlyWeaponSet = true, connections = {}, stringId = "AscendancyDuelist1Style1Choice1Notable2" },
        [7753] = { name = "Uhtred's Boon", isFreeAllocate = true, isQuestReward = true, connections = {}, stats = { [1] = "+10 to Spirit" }, stringId = "QuestFlagRewardPassiveLogbookQuestRune3Used" },
        [8415] = { name = "Sanguimancy", ascendancyName = "Blood Mage", isFreeAllocate = true, connections = { [1] = { id = 9999, orbit = 0 } }, stringId = "AscendancyWitch2Notable3" },
        [9988] = { name = "Smith's Masterwork", ascendancyName = "Smith of Kitava", isFreeAllocate = true, connections = {}, stringId = "AscendancyWarrior3Notable6_0" }
      }
    }`;
    const parsedNodes = readTreeLuaNodes(sampleTree);
    const n97 = parsedNodes.find((n) => n.id === 97);
    const n32805 = parsedNodes.find((n) => n.id === 32805);
    const n7753 = parsedNodes.find((n) => n.id === 7753);
    assert.equal(n97?.name, 'Attack "Edge"');
    assert.deepEqual(n97?.stats, ['10% increased "Quoted" Damage']);
    assert.equal(n32805?.isOnlyWeaponSet, true);
    assert.equal(n32805?.isHideConnection, true);
    assert.equal(n7753?.isQuestReward, true);
    assert.equal(n7753?.stringId, "QuestFlagRewardPassiveLogbookQuestRune3Used");

    const graph = parseTreeGraphFromLua(sampleTree);
    assert.equal(graph.hideConnectionNodeIds.has(32805), true);
    assert.equal(graph.onlyWeaponSetNodeIds.has(32805), true);
    assert.equal(graph.questRewardNodeIds.has(7753), true);
    assert.equal((graph.adjacency.get(50042) ?? []).includes(32805), false);
    assert.equal((graph.adjacency.get(32805) ?? []).includes(50042), false);

    // Standalone isQuestReward #7753 is preserved; disconnected ascendancy isFreeAllocate #8415/#9988 are dropped
    const disc = findDisconnectedPassiveNodes([50986, 97, 7753, 8415, 9988], graph, {
      className: "Duelist",
    });
    assert.equal(disc.disconnectedNodesDropped, 2);
    assert.deepEqual(disc.droppedNodeIds, [8415, 9988]);
  });

  it("loads QuestRewards.lua when present (v0.26.0) and falls back to 19 tree isQuestReward nodes (110 Spirit) when absent (v0.27.0)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-quest-dual-abi-"));
    try {
      const legacyDir = path.join(tmpDir, "legacy");
      fs.mkdirSync(path.join(legacyDir, "PoE2", "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(legacyDir, "PoE2", "Data", "QuestRewards.lua"),
        `return {\n  ["Act 1"] = {\n    {\n      ["Act"] = 1,\n      ["Area"] = "Freythorn",\n      ["Description"] = "Act 1",\n      ["Info"] = "King In The Mists",\n      ["useConfig"] = true,\n      ["Stat"] = "+30 to Spirit",\n    },\n  },\n}\n`,
        "utf8",
      );
      const legacy = loadQuestRewardsDualAbi(legacyDir);
      assert.equal(legacy?.mode, "quest_rewards_lua");
      assert.equal(legacy?.totalSpiritAvailable, 100);
      assert.deepEqual(legacy?.luaKeys?.booleanKeys, ["questAct 1FreythornKing In The Mists"]);

      const v27Dir = path.join(tmpDir, "v27");
      fs.mkdirSync(path.join(v27Dir, "PoE2", "Data"), { recursive: true });
      const treeAbi = loadQuestRewardsDualAbi(v27Dir);
      assert.equal(treeAbi?.mode, "tree_nodes");
      assert.equal(treeAbi?.treeNodes?.length, 19);
      assert.equal(treeAbi?.totalSpiritAvailable, 110);
      const ids = new Set((treeAbi?.treeNodes ?? []).map((n) => n.nodeId));
      assert.equal(ids.has(7753), true);
      assert.equal(ids.has(44745), true);
      assert.equal(ids.has(57906), true);

      // In-place upgrade residual: v0.27.0 TreeData/1_0/tree.lua (with isQuestReward) + orphan Data/QuestRewards.lua
      const upgradedDir = path.join(tmpDir, "upgraded-residual");
      fs.mkdirSync(path.join(upgradedDir, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(upgradedDir, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(upgradedDir, "PoE2", "Data", "QuestRewards.lua"),
        `return {\n  ["Act 1"] = {\n    {\n      ["Act"] = 1,\n      ["Area"] = "Freythorn",\n      ["Description"] = "Act 1",\n      ["Info"] = "King In The Mists",\n      ["useConfig"] = true,\n      ["Stat"] = "+30 to Spirit",\n    },\n  },\n}\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(upgradedDir, "PoE2", "TreeData", "1_0", "tree.lua"),
        `return {\n  nodes = {\n    [7753] = { name = "Uhtred's Boon", stringId = "QuestFlagRewardPassiveLogbookQuestRune3Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+10 to Spirit" } },\n    [46213] = { name = "Gembloom Skull", stringId = "QuestFlagRewardPassiveSpiritDraught1Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+30 to Spirit" } },\n  },\n}\n`,
        "utf8",
      );
      const upgradedAbi = loadQuestRewardsDualAbi(upgradedDir, { allowBundledFallback: false });
      assert.equal(upgradedAbi?.mode, "tree_nodes");
      assert.equal(upgradedAbi?.treeNodes?.length, 2);
      assert.equal(upgradedAbi?.totalSpiritAvailable, 40);

      // manifest.xml >= 0.27.0 + orphan Data/QuestRewards.lua (even without native tree.lua) -> tree_nodes
      const manifestOnlyDir = path.join(tmpDir, "manifest-027-orphan");
      fs.mkdirSync(path.join(manifestOnlyDir, "PoE2", "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(manifestOnlyDir, "PoE2", "manifest.xml"),
        `<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="0.27.0" /></PoBVersion>\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(manifestOnlyDir, "PoE2", "Data", "QuestRewards.lua"),
        `return {\n  ["Act 1"] = {\n    {\n      ["Act"] = 1,\n      ["Area"] = "Freythorn",\n      ["Description"] = "Act 1",\n      ["Info"] = "King In The Mists",\n      ["useConfig"] = true,\n      ["Stat"] = "+30 to Spirit",\n    },\n  },\n}\n`,
        "utf8",
      );
      const manifestAbi = loadQuestRewardsDualAbi(manifestOnlyDir);
      assert.equal(manifestAbi?.mode, "tree_nodes");
      assert.equal(manifestAbi?.treeNodes?.length, 19);

      // Pure v0.26.0 engine (manifest 0.26.0, tree.lua without isQuestReward, Data/QuestRewards.lua present) -> quest_rewards_lua
      const v26TreeDir = path.join(tmpDir, "v26-with-tree");
      fs.mkdirSync(path.join(v26TreeDir, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(v26TreeDir, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(v26TreeDir, "PoE2", "manifest.xml"),
        `<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="0.26.0+dev.3d6df1a66009" /></PoBVersion>\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(v26TreeDir, "PoE2", "TreeData", "1_0", "tree.lua"),
        `return {\n  nodes = {\n    [100] = { name = "Small Node", stats = { [1] = "+5 to Strength" } },\n  },\n}\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(v26TreeDir, "PoE2", "Data", "QuestRewards.lua"),
        `return {\n  ["Act 1"] = {\n    {\n      ["Act"] = 1,\n      ["Area"] = "Freythorn",\n      ["Description"] = "Act 1",\n      ["Info"] = "King In The Mists",\n      ["useConfig"] = true,\n      ["Stat"] = "+30 to Spirit",\n    },\n  },\n}\n`,
        "utf8",
      );
      const v26Abi = loadQuestRewardsDualAbi(v26TreeDir);
      assert.equal(v26Abi?.mode, "quest_rewards_lua");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
