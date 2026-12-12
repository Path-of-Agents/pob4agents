// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { type AnalyzerWorker, createInMemorySlotHistory } from "@pob4agents/analyzer";
import {
  effectiveAttrDeficits,
  parseRuneInstillCatalog,
  type RuneInstillCatalog,
} from "@pob4agents/solvers";
import { runLiveFixGaps } from "../src/daemon/handlers/live_rebalance.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.resolve(HERE, "../../../../assets/data/rune_instill_catalog.json.gz");

function loadRealCatalog(): RuneInstillCatalog {
  const raw: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
  const res = parseRuneInstillCatalog(raw);
  assert.equal(res.ok, true);
  if (!res.ok) {
    throw new Error("failed to parse rune instill catalog");
  }
  return res.value;
}

interface MockFixtureOptions {
  readonly baseInt: number;
  readonly reqInt: number;
  readonly baseColdTotal?: number | undefined;
  readonly baseLightTotal: number;
  readonly initialCode: string;
  readonly withRadiusJewel?: boolean | undefined;
  readonly runtimeMaxJewelRadius?: number | undefined;
  readonly weaponSet3Nodes?: readonly number[] | undefined;
}

function computeMockLiveStats(params: {
  readonly opts: MockFixtureOptions;
  readonly nodeAttrs: ReadonlyMap<number, number>;
  readonly initialNodeAttrs: ReadonlyMap<number, number>;
  readonly currentBodyRaw: string;
  readonly initialBodyRaw: string;
  readonly charmActive: boolean;
}): Record<string, number> {
  let strDelta = 0;
  let dexDelta = 0;
  let intDelta = 0;
  for (const [id, cur] of params.nodeAttrs.entries()) {
    const orig = params.initialNodeAttrs.get(id) ?? cur;
    if (cur !== orig) {
      if (orig === 1) strDelta -= 5;
      if (orig === 2) dexDelta -= 5;
      if (orig === 3) intDelta -= 5;
      if (cur === 1) strDelta += 5;
      if (cur === 2) dexDelta += 5;
      if (cur === 3) intDelta += 5;
    }
  }
  const runeLines = params.currentBodyRaw
    .split(/\r?\n/)
    .filter((ln) => ln.trim().startsWith("Rune:"));
  let coldDelta = 0;
  let lightDelta = 0;
  let intRuneDelta = 0;
  if (runeLines.length === 0) {
    coldDelta = -28;
  } else if (params.currentBodyRaw !== params.initialBodyRaw) {
    coldDelta = -28;
    for (const rl of runeLines) {
      if (rl.includes("Glacial")) coldDelta += 14;
      if (rl.includes("Storm")) lightDelta += 14;
      if (rl.includes("Resolve") || rl.includes("Mind")) intRuneDelta += 12;
    }
  }
  const fireTotal = params.charmActive ? 115 : 99;
  const coldTotal = (params.opts.baseColdTotal ?? 94) + coldDelta;
  const lightTotal = params.opts.baseLightTotal + lightDelta;
  // Live PoB2 computes +1 extra Int from passive scaling to prove afterVerified != afterEstimated
  const intBonusFromEngine = intDelta > 0 || intRuneDelta > 0 ? 1 : 0;
  return {
    CombinedDPS: 5900,
    TotalEHP: 6400,
    Life: 2500,
    EnergyShield: 280,
    Str: 107 + strDelta,
    Dex: 111 + dexDelta,
    Int: params.opts.baseInt + intDelta + intRuneDelta + intBonusFromEngine,
    ReqStr: 98,
    ReqDex: 82,
    ReqInt: params.opts.reqInt,
    FireResist: Math.min(75, fireTotal),
    FireResistMax: 75,
    FireResistTotal: fireTotal,
    FireResistOverCap: Math.max(0, fireTotal - 75),
    ColdResist: Math.min(75, coldTotal),
    ColdResistMax: 75,
    ColdResistTotal: coldTotal,
    ColdResistOverCap: Math.max(0, coldTotal - 75),
    LightningResist: Math.min(75, lightTotal),
    LightningResistMax: 75,
    LightningResistTotal: lightTotal,
    LightningResistOverCap: Math.max(0, lightTotal - 75),
    ChaosResist: 0,
    ChaosResistMax: 75,
    Spirit: 100,
    SpiritUnreserved: 40,
  };
}

function buildMockTreeTopology(maxJewelRadius: number): Record<string, unknown> {
  return {
    game: "poe2",
    treeVersion: "1_0",
    nodeCount: 1,
    nodes: [
      {
        id: 5000,
        name: "Jewel Socket",
        type: "Socket",
        x: 0,
        y: 0,
        isJewelSocket: true,
        isKeystone: false,
        isNotable: false,
        isClassStart: false,
        isAscendancyStart: false,
        isAscendancy: false,
        group: 1,
        stats: [],
        neighbors: [],
      },
    ],
    jewelRadii: [
      {
        index: 1,
        label: "Small",
        inner: 0,
        outer: maxJewelRadius,
        effectiveInner: 0,
        effectiveOuter: maxJewelRadius,
      },
    ],
    maxJewelRadius,
  };
}

function buildMockItemsListing(
  charmActive: boolean,
  withRadiusJewel: boolean,
): Record<string, unknown> {
  return {
    items: [
      {
        id: 1,
        name: "Test Armour",
        baseName: "Brigandine",
        type: "Body Armour",
        rarity: "RARE",
      },
      {
        id: 2,
        name: "Ruby Charm",
        baseName: "Ruby Charm",
        type: "Charm",
        rarity: "MAGIC",
      },
      ...(withRadiusJewel
        ? [
            {
              id: 3,
              name: "Time-Lost Emerald",
              baseName: "Time-Lost Emerald",
              type: "Jewel",
              rarity: "RARE",
            },
          ]
        : []),
    ],
    slots: [
      { name: "Body Armour", selItemId: 1 },
      { name: "Charm 1", selItemId: 2, active: charmActive },
      ...(withRadiusJewel ? [{ name: "Jewel 5000", selItemId: 3, nodeId: 5000 }] : []),
    ],
  };
}

function createStatefulMockWorker(opts: MockFixtureOptions) {
  const slotHistory = createInMemorySlotHistory("main", opts.initialCode);
  let charmActive = true;
  let currentBodyRaw = [
    "Rarity: RARE",
    "Test Armour",
    "Brigandine",
    "Sockets: S S",
    "Rune: Glacial Rune",
    "Rune: Glacial Rune",
    "Implicits: 2",
    "{enchant}{rune}+14% to Cold Resistance",
    "{enchant}{rune}+14% to Cold Resistance",
    "Sockets: S S",
    "Rune: Glacial Rune",
    "Rune: Glacial Rune",
    "Implicits: 2",
    "+80 to maximum Life",
  ].join("\n");

  const nodeAttrs = new Map<number, number>([
    [1001, 1], // Str
    [1002, 2], // Dex
    [1003, 2], // Dex
  ]);
  const initialBodyRaw = currentBodyRaw;
  const initialNodeAttrs = new Map(nodeAttrs);
  let cowToken = 0;
  let requestCount = 0;
  const recordedSwaps: Array<{ readonly id: number; readonly attr: number }> = [];
  const recordedItemWrites: string[] = [];

  const computeLiveStats = () =>
    computeMockLiveStats({
      opts,
      nodeAttrs,
      initialNodeAttrs,
      currentBodyRaw,
      initialBodyRaw,
      charmActive,
    });

  function restoreBaseline(): void {
    charmActive = true;
    currentBodyRaw = initialBodyRaw;
    nodeAttrs.clear();
    for (const [k, v] of initialNodeAttrs.entries()) {
      nodeAttrs.set(k, v);
    }
  }

  function encodeCurrentState(): string {
    const attrSig = [...nodeAttrs.entries()].map(([k, v]) => `${k}:${v}`).join(",");
    return `CODE|charm=${charmActive ? 1 : 0}|attrs=${attrSig}|bodyLen=${currentBodyRaw.length}`;
  }

  const worker: AnalyzerWorker = {
    slotName: "main",
    lastGoodCode: opts.initialCode,
    hasLoadedBuild: true,
    slotHistory,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => requestCount,
    getCaps: () => ({
      cowSnapshot: true,
      ...(opts.runtimeMaxJewelRadius !== undefined ? { treeTopology: true } : {}),
    }),
    async call(
      method: string,
      params: Readonly<Record<string, unknown>> = {},
    ): Promise<Record<string, unknown>> {
      requestCount += 1;
      switch (method) {
        case "get_build_info":
          return { level: 88, ascendClassName: "Witchhunter", treeVersion: "1_0" };
        case "get_tree_topology":
          return opts.runtimeMaxJewelRadius !== undefined
            ? buildMockTreeTopology(opts.runtimeMaxJewelRadius)
            : {};
        case "list_items":
          return buildMockItemsListing(charmActive, opts.withRadiusJewel === true);
        case "item_raw":
          if (params.id === 1) return { raw: currentBodyRaw };
          if (params.id === 3) {
            return { raw: "Rarity: RARE\nTime-Lost Emerald\nRadius: Large\nImplicits: 0" };
          }
          return { raw: "Rarity: MAGIC\nRuby Charm\nImplicits: 0" };
        case "get_tree_state":
          return {
            allocatedNodes: opts.withRadiusJewel ? [1001, 1002, 1003, 5000] : [1001, 1002, 1003],
            overrides: Object.fromEntries([...nodeAttrs.entries()].map(([k, v]) => [String(k), v])),
          };
        case "tree_data":
          return {
            nodes: {
              "1001": { attribute: true, x: 100, y: 100 },
              "1002": { attribute: true, x: 200, y: 200 },
              "1003": { attribute: true, x: 1900, y: 0 },
              ...(opts.withRadiusJewel ? { "5000": { x: 0, y: 0 } } : {}),
            },
          };
        case "get_weapon_set_state":
          return {
            hashOverrides: Object.fromEntries(
              [...nodeAttrs.entries()].map(([k, v]) => [String(k), v]),
            ),
            nodeModes: {},
            weaponSet1Nodes: [],
            weaponSet2Nodes: [],
            ...(opts.weaponSet3Nodes !== undefined
              ? { weaponSet3Nodes: opts.weaponSet3Nodes }
              : {}),
          };
        case "cow_snapshot":
          cowToken += 1;
          return { snapId: `snap_${cowToken}` };
        case "cow_restore":
          restoreBaseline();
          return { ok: true };
        case "cow_drop":
          return { ok: true };
        case "load_build_xml":
          restoreBaseline();
          return { ok: true };
        case "export_code":
          return { code: encodeCurrentState() };
        case "set_slot_active":
          if (typeof params.active === "boolean") {
            charmActive = params.active;
          }
          return { ok: true };
        case "tree_attribute": {
          const id = typeof params.id === "number" ? params.id : 0;
          const attr = typeof params.attribute === "number" ? params.attribute : 0;
          if (id > 0 && attr > 0) {
            nodeAttrs.set(id, attr);
            recordedSwaps.push({ id, attr });
          }
          return { ok: true };
        }
        case "add_item":
          if (typeof params.raw === "string") {
            currentBodyRaw = params.raw;
            recordedItemWrites.push(params.raw);
          }
          return { ok: true };
        case "get_stats":
          return { stats: computeLiveStats() };
        default:
          return {};
      }
    },
  };

  return {
    worker,
    slotHistory,
    getState: () => ({
      charmActive,
      currentBodyRaw,
      nodeAttrs: new Map(nodeAttrs),
      recordedSwaps,
      recordedItemWrites,
    }),
  };
}

describe("runLiveFixGaps live baseline, afterVerified measurement, and --apply commit", () => {
  it("measures live afterVerified after Stage-1/2 mutations and rolls back cleanly on dry-run (apply=false)", async () => {
    const catalog = loadRealCatalog();
    const mock = createStatefulMockWorker({
      baseInt: 84,
      reqInt: 120,
      baseLightTotal: 84,
      initialCode: "INITIAL_BUILD_CODE",
    });

    const report = await runLiveFixGaps(mock.worker, catalog, {
      overcapTarget: 15,
      chaosTarget: 0,
      apply: false,
    });

    assert.equal(report.evalMode, "live_cow");
    assert.equal(report.applied, false);
    assert.equal(report.cowRollbackVerified, true);
    assert.equal(report.before.strVal, 107);
    assert.equal(report.before.dexVal, 111);
    assert.equal(report.before.intVal, 84);
    assert.equal(report.before.reqInt, 120);
    assert.equal(report.before.fireTotal, 99);
    assert.equal(report.before.coldTotal, 94);
    assert.equal(report.before.lightningTotal, 84);
    assert.deepEqual(effectiveAttrDeficits(report.before), { str: 0, dex: 0, int: 36 });
    assert.ok(report.warnings.some((w) => w.includes("Charm")));

    // Stage 1 + Stage 2 were genuinely executed in live PoB2 to measure afterVerified
    assert.ok(mock.getState().recordedSwaps.length > 0);
    assert.ok(mock.getState().recordedItemWrites.length >= 2);
    assert.ok(report.afterVerified.intVal > report.before.intVal);
    assert.notEqual(
      report.afterVerified.intVal,
      report.afterEstimated.intVal,
      "afterVerified must come from live PoB2 stats rather than aliasing afterEstimated",
    );

    // Dry-run rolled back completely and left SlotHistory untouched
    assert.equal(mock.slotHistory.getRevision(), 0);
    assert.equal(mock.slotHistory.getDepths().undoDepth, 0);
    assert.equal(mock.getState().charmActive, true);
    assert.equal(mock.getState().nodeAttrs.get(1001), 1);
    assert.equal(mock.getState().nodeAttrs.get(1002), 2);
  });

  it("persists Stage-1/2 mutations, re-enables Charms, and bumps rev on apply=true", async () => {
    const catalog = loadRealCatalog();
    const mock = createStatefulMockWorker({
      baseInt: 84,
      reqInt: 120,
      baseLightTotal: 84,
      initialCode: "INITIAL_BUILD_CODE",
    });

    const report = await runLiveFixGaps(mock.worker, catalog, {
      overcapTarget: 15,
      chaosTarget: 0,
      apply: true,
    });

    assert.equal(report.evalMode, "live_cow");
    assert.equal(report.applied, true);
    assert.equal(report.cowRollbackVerified, null);
    assert.equal(report.rev, 1);
    assert.equal(report.undoDepth, 1);
    assert.equal(report.redoDepth, 0);
    assert.equal(mock.slotHistory.getRevision(), 1);
    assert.ok(report.afterVerified.intVal > report.before.intVal);

    // State persisted on live slot and originally active Charm was restored before commit
    const state = mock.getState();
    assert.equal(state.charmActive, true);
    assert.ok([...state.nodeAttrs.values()].includes(3), "expected swapped Int node persisted");
    assert.notEqual(mock.worker.lastGoodCode, "INITIAL_BUILD_CODE");
  });

  it("leaves build and rev untouched when apply=true requires zero mutations", async () => {
    const catalog = loadRealCatalog();
    const mock = createStatefulMockWorker({
      baseInt: 140,
      reqInt: 100,
      baseColdTotal: 110,
      baseLightTotal: 105,
      initialCode: "INITIAL_BUILD_CODE",
    });

    const report = await runLiveFixGaps(mock.worker, catalog, {
      overcapTarget: 0,
      chaosTarget: 0,
      apply: true,
    });

    assert.equal(report.applied, false);
    assert.equal(report.rev, 0);
    assert.equal(mock.slotHistory.getRevision(), 0);
    assert.equal(mock.getState().recordedSwaps.length, 0);
    assert.ok(report.warnings.some((w) => w.includes("left unchanged")));
  });

  it("links fix-gaps attribute protection radius dynamically to runtime maxJewelRadius", async () => {
    const catalog = loadRealCatalog();
    // Attribute nodes are at distances ~141 (1001), ~283 (1002), and 1900 (1003) from jewel socket 5000 at (0,0).
    // With runtime maxJewelRadius = 2100 (> old hardcoded 1600), all 3 nodes are protected -> 0 swaps.
    const wideMock = createStatefulMockWorker({
      baseInt: 84,
      reqInt: 120,
      baseLightTotal: 105,
      baseColdTotal: 110,
      initialCode: "WIDE_RADIUS_BUILD",
      withRadiusJewel: true,
      runtimeMaxJewelRadius: 2100,
    });
    const wideReport = await runLiveFixGaps(wideMock.worker, catalog, {
      overcapTarget: 0,
      chaosTarget: 0,
      apply: false,
    });
    assert.equal(wideReport.stage1.swaps.length, 0);

    // With runtime maxJewelRadius = 1000 (< 1900), node 1003 becomes swappable while 1001 & 1002 stay protected.
    const narrowMock = createStatefulMockWorker({
      baseInt: 84,
      reqInt: 120,
      baseLightTotal: 105,
      baseColdTotal: 110,
      initialCode: "NARROW_RADIUS_BUILD",
      withRadiusJewel: true,
      runtimeMaxJewelRadius: 1000,
    });
    const narrowReport = await runLiveFixGaps(narrowMock.worker, catalog, {
      overcapTarget: 0,
      chaosTarget: 0,
      apply: false,
    });
    assert.deepEqual(
      narrowReport.stage1.swaps.map((s) => s.nodeId),
      [1003],
    );
  });

  it("skips WS3-exclusive attribute nodes during live rebalance", async () => {
    const catalog = loadRealCatalog();
    const mock = createStatefulMockWorker({
      baseInt: 84,
      reqInt: 120,
      baseLightTotal: 105,
      baseColdTotal: 110,
      initialCode: "WS3_ATTR_BUILD",
      weaponSet3Nodes: [1001, 1002],
    });
    const report = await runLiveFixGaps(mock.worker, catalog, {
      overcapTarget: 0,
      chaosTarget: 0,
      apply: false,
    });
    assert.equal(report.stage1.skippedWsOnlyCount, 2);
    assert.deepEqual(
      report.stage1.swaps.map((s) => s.nodeId),
      [1003],
    );
  });
});
