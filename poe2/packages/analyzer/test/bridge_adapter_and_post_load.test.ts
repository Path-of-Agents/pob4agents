// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import {
  AppError,
  type BridgeTransport,
  err,
  isRecord,
  ok,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import { POE2_FALLBACK_CLASS_NAMES } from "@pob4agents/game-data";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type EngineCaller,
} from "@pob4agents/lua-bridge";
import type { RedTextGateSummary } from "@pob4agents/schema";
import { buildCompactItemsTriage } from "../src/audit/intake_sections.js";
import {
  appendRedTextGateWarningIfNeeded,
  augmentPostLoadFixups,
  clearSlotRedTextGate,
  computeTreeDisconnectedFixup,
  createBridgeClientWorkerAdapter,
  createBuildSourceResolver,
  createInMemorySlotHistory,
  detectNonShamanBondedFromXml,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  extractNotesFromXmlFallback,
  mergeUniqueWarnings,
  parseBuildInfoFromXml,
  RED_TEXT_PROBE_DEGRADED_WARNING,
  type RedTextGateSlotState,
  refreshSlotRedTextGate,
  resolveFullPoe2BuildSource,
  runBridgeLoadWithFixups,
  updateSlotRedTextGate,
} from "../src/index.js";

const SAMPLE_POE2_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="94" className="Witch" ascendClassName="Infernalist" />',
  "  <Notes>^7Line One\n^xFF0000Line Two</Notes>",
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="1" nodes="10,20,30" /></Tree>',
  '  <Items activeItemSet="1"><ItemSet id="1" /></Items>',
  "</PathOfBuilding2>",
].join("\n");

function createFakeBridgeSpawner(
  handler: (method: string, params: Record<string, unknown>) => Record<string, unknown>,
): BridgeChildSpawner {
  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    stdin.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
      for (;;) {
        const idx = buf.indexOf("\n");
        if (idx < 0) break;
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length === 0) continue;
        const parsed: unknown = JSON.parse(line);
        if (!isRecord(parsed)) continue;
        const id = parsed.id;
        const method = typeof parsed.method === "string" ? parsed.method : "";
        const params = isRecord(parsed.params) ? parsed.params : {};
        const result =
          method === "version"
            ? { pobVersion: "0.5.5-test", bridge: "2.0.0", caps: { cowSnapshot: true } }
            : handler(method, params);
        stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.5.5-test", bridge: "2.0.0" } })}\n`,
      );
    });

    const proc: BridgeChildProcess = Object.assign(emitter, {
      pid: 4242,
      stdin,
      stdout,
      stderr,
      get killed() {
        return killed;
      },
      get exitCode() {
        return exitCode;
      },
      kill() {
        if (!killed) {
          killed = true;
          exitCode = 0;
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });
    return proc;
  };
}

describe("bridge adapter, build XML parsing, and source resolution", () => {
  it("parseBuildInfoFromXml extracts build metadata safely including prototype keys", () => {
    const info = parseBuildInfoFromXml(SAMPLE_POE2_XML);
    assert.equal(info.level, 94);
    assert.equal(info.classId, 1);
    assert.equal(info.className, "Witch");
    assert.equal(info.ascendClassName, "Infernalist");
    assert.equal(info.treeVersion, "0_5");

    for (const badName of ["constructor", "__proto__", "toString", "NotARealClass"]) {
      const protoXml = `<PathOfBuilding2><Build level="999" className="${badName}" /><Tree><Spec treeVersion="0_5"/></Tree></PathOfBuilding2>`;
      const protoInfo = parseBuildInfoFromXml(protoXml);
      assert.equal(protoInfo.level, 100);
      assert.equal(protoInfo.classId, 0, badName);
    }
  });

  it("parseBuildInfoFromXml prefers active Spec classId, falls back to first Spec classId, and aligns all classes with game_profile", () => {
    // activeSpec="2" selects the 2nd Spec's classId and treeVersion over Spec 1 and <Build>,
    // while stripping nested XML comment splices cleanly
    const multiSpecXml = [
      "<PathOfBuilding2>",
      '  <Build level="92" className="Witch" ascendClassName="Invoker" />',
      '  <Tree activeSpec="2">',
      '    <!-<!-- splice -->- <Spec treeVersion="0_5" classId="99" /> -->',
      '    <Spec treeVersion="0_5" classId="1" nodes="10" />',
      '    <Spec treeVersion="1_0" classId="10" nodes="20" />',
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");
    const activeInfo = parseBuildInfoFromXml(multiSpecXml);
    assert.equal(activeInfo.classId, 10);
    assert.equal(activeInfo.treeVersion, "1_0");
    assert.equal(activeInfo.className, "Witch");

    // Mismatched attribute quote delimiters must not be accepted
    const mismatchedQuoteXml =
      '<PathOfBuilding2><Build level="90" className="Monk" /><Tree activeSpec="1"><Spec treeVersion="0_5" classId="99\' /></Tree></PathOfBuilding2>';
    assert.equal(parseBuildInfoFromXml(mismatchedQuoteXml).classId, 10);

    // When activeSpec points to a Spec without classId (or is out of range), fall back to first Spec with classId
    const fallbackSpecXml = [
      "<PathOfBuilding2>",
      '  <Build level="88" className="Unknown" />',
      '  <Tree activeSpec="2">',
      '    <Spec treeVersion="0_5" classId="8" />',
      '    <Spec treeVersion="0_5" nodes="1,2" />',
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");
    assert.equal(parseBuildInfoFromXml(fallbackSpecXml).classId, 8);

    const outOfRangeXml =
      '<PathOfBuilding2><Build level="80" /><Tree activeSpec="9"><Spec treeVersion="0_5" classId="11" /></Tree></PathOfBuilding2>';
    const outOfRangeInfo = parseBuildInfoFromXml(outOfRangeXml);
    assert.equal(outOfRangeInfo.classId, 11);
    assert.equal(outOfRangeInfo.className, "Druid");

    // Invalid Spec classId values are ignored cleanly and fall back to <Build className>
    const badSpecAttrXml =
      '<PathOfBuilding2><Build level="85" className="Sorceress" /><Tree activeSpec="1"><Spec treeVersion="0_5" classId="-1" /><Spec treeVersion="0_5" classId="abc" /></Tree></PathOfBuilding2>';
    assert.equal(parseBuildInfoFromXml(badSpecAttrXml).classId, 7);

    // Without any <Spec classId>, every 1.0 className (incl. Duelist=3, Shadow=4) matches game-data POE2_FALLBACK_CLASS_NAMES
    for (const [idStr, expectedName] of Object.entries(POE2_FALLBACK_CLASS_NAMES)) {
      const expectedId = Number.parseInt(idStr, 10);
      const xmlNoSpecId = `<PathOfBuilding2><Build level="90" className="${expectedName.toUpperCase()}" /><Tree><Spec treeVersion="1_0" /></Tree></PathOfBuilding2>`;
      const parsed = parseBuildInfoFromXml(xmlNoSpecId);
      assert.equal(parsed.classId, expectedId, `${expectedName} should map to ${expectedId}`);
    }
    assert.equal(
      parseBuildInfoFromXml(
        '<PathOfBuilding2><Build level="96" className="Duelist" /><Tree><Spec treeVersion="1_0" /></Tree></PathOfBuilding2>',
      ).classId,
      3,
    );
    assert.equal(
      parseBuildInfoFromXml(
        '<PathOfBuilding2><Build level="96" className="Shadow" /><Tree><Spec treeVersion="1_0" /></Tree></PathOfBuilding2>',
      ).classId,
      4,
    );

    // Post-1.0 extensibility: Spec classId directly OR dynamic tree.lua / classNamesById mapping
    const specFutureXml =
      '<PathOfBuilding2><Build level="96" className="Templar" /><Tree activeSpec="1"><Spec treeVersion="1_1" classId="5" /></Tree></PathOfBuilding2>';
    const specFutureInfo = parseBuildInfoFromXml(specFutureXml);
    assert.equal(specFutureInfo.classId, 5);
    assert.equal(specFutureInfo.className, "Templar");
    assert.equal(specFutureInfo.treeVersion, "1_1");

    const buildOnlyFutureXml =
      '<PathOfBuilding2><Build level="96" className="Templar" /><Tree><Spec treeVersion="1_1" /></Tree></PathOfBuilding2>';
    const dynamicLua = `return { classes = { [5] = { name = "Templar", integerId = 5 } } }`;
    assert.equal(parseBuildInfoFromXml(buildOnlyFutureXml).classId, 0);
    assert.equal(
      parseBuildInfoFromXml(buildOnlyFutureXml, { dynamicTreeLuaText: dynamicLua }).classId,
      5,
    );
    assert.equal(
      parseBuildInfoFromXml(buildOnlyFutureXml, { classNamesById: { 5: "Templar" } }).classId,
      5,
    );

    // Overriding an existing class ID must evict the replaced fallback name from nameToId
    const replacedWitchXml =
      '<PathOfBuilding2><Build level="90" className="Witch" /><Tree><Spec treeVersion="1_0" /></Tree></PathOfBuilding2>';
    const replacedNecroXml =
      '<PathOfBuilding2><Build level="90" className="Necromancer" /><Tree><Spec treeVersion="1_0" /></Tree></PathOfBuilding2>';
    assert.equal(
      parseBuildInfoFromXml(replacedWitchXml, { classNamesById: { 1: "Necromancer" } }).classId,
      0,
    );
    assert.equal(
      parseBuildInfoFromXml(replacedNecroXml, { classNamesById: { 1: "Necromancer" } }).classId,
      1,
    );
  });

  it("extractNotesFromXmlFallback strips color codes and preserves Unicode indices", () => {
    const res = extractNotesFromXmlFallback(SAMPLE_POE2_XML);
    assert.equal(res.hasNotes, true);
    assert.equal(res.lineCount, 2);
    assert.equal(res.text, "Line One\nLine Two");

    const unicodeXml =
      '<PathOfBuilding2><Build title="\u0130stanbul"/><Notes>\u0130nside</Notes></PathOfBuilding2>';
    assert.equal(extractNotesFromXmlFallback(unicodeXml).text, "\u0130nside");
  });

  it("ensureCodeAndXml round-trips PoE2 XML/code and blocks PoE1 XML", () => {
    const pair = ensureCodeAndXml(SAMPLE_POE2_XML);
    assert.equal(pair.xml, SAMPLE_POE2_XML);
    const roundTrip = ensureCodeAndXml(pair.code);
    assert.equal(roundTrip.xml, SAMPLE_POE2_XML);

    const poe1Xml = "<PathOfBuilding><Build level='90'/></PathOfBuilding>";
    assert.throws(
      () => ensureCodeAndXml(poe1Xml),
      (e: unknown) => e instanceof AppError && e.code === "POE2-CROSS-GAME-BLOCK",
    );
  });

  it("createBridgeClientWorkerAdapter delegates bridge calls, state, and slotHistory cleanly", async () => {
    const spawner = createFakeBridgeSpawner((method) => {
      if (method === "get_build_info") {
        return { level: 94, className: "Witch", ascendClassName: "Infernalist" };
      }
      if (method === "get_engine_diagnostics") {
        return { bridgeHealthy: true };
      }
      return { echoed: method };
    });
    const client = new BridgeClient({
      slotName: "mcp_slot",
      engineDir: "/fake/engine",
      runtimeDir: "/fake/runtime",
      launchSpecOverride: {
        backend: "custom-cmd",
        exe: "luajit",
        args: ["runner.lua"],
        cwd: ".",
        env: {},
        gameDir: "/fake/engine",
        dataRoot: "/fake/data",
        bridgeLua: "/fake/lua/bridge.lua",
        runnerLua: "/fake/lua/headless_runner.lua",
      },
      spawnChild: spawner,
    });
    const history = createInMemorySlotHistory("mcp_slot");
    const worker = createBridgeClientWorkerAdapter(client, {
      engineDir: "/fake/engine",
      slotHistory: history,
    });

    try {
      const info = await worker.call("get_build_info", {});
      assert.equal(info.className, "Witch");
      const diag = await worker.getEngineDiagnostics?.();
      assert.equal(diag?.bridgeHealthy, true);
      assert.ok(worker.callBatch !== undefined);
      const batch = await worker.callBatch([{ method: "get_stats", params: {} }]);
      assert.equal(batch[0]?.echoed, "get_stats");

      worker.lastGoodCode = "abc";
      worker.hasLoadedBuild = true;
      assert.equal(client.lastGoodCode, "abc");
      assert.equal(client.hasLoadedBuild, true);
      assert.equal(worker.slotName, "mcp_slot");
      assert.equal(worker.engineDir, "/fake/engine");
      assert.equal(worker.slotHistory, history);
      assert.equal(worker.pobVersion, "0.5.5-test");
      assert.equal(worker.isAlive(), true);
      assert.ok(worker.getRequestCount() >= 3);
    } finally {
      await client.close();
    }
  });

  it("resolveFullPoe2BuildSource and createBuildSourceResolver resolve XML, @file, and local builds", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-resolve-full-"));
    try {
      const xmlFile = path.join(tmpDir, "my_witch.xml");
      fs.writeFileSync(xmlFile, SAMPLE_POE2_XML, "utf8");

      const fromAtFile = await resolveFullPoe2BuildSource(`@${xmlFile}`);
      assert.equal(fromAtFile.xml, SAMPLE_POE2_XML);

      const resolver = createBuildSourceResolver({ buildsDirs: [tmpDir] });
      const fromLocalName = await resolver.resolve("my_witch");
      assert.equal(fromLocalName.sourceKind, "local_builds_xml");
      assert.equal(fromLocalName.xml, SAMPLE_POE2_XML);

      // Explicit buildsDirs: [] must never fall back to os.homedir(), and disableLocalBuilds blocks local files/CWD.
      await assert.rejects(
        () =>
          resolveFullPoe2BuildSource("my_witch", {
            buildsDirs: [],
            disableLocalBuilds: true,
          }),
        (e: unknown) => e instanceof AppError,
      );
      await assert.rejects(
        () =>
          resolveFullPoe2BuildSource(xmlFile, {
            buildsDirs: [tmpDir],
            disableLocalBuilds: true,
          }),
        (e: unknown) => e instanceof AppError,
      );
      await assert.rejects(
        () =>
          resolveFullPoe2BuildSource(`@${xmlFile}`, {
            buildsDirs: [tmpDir],
            disableLocalBuilds: true,
          }),
        (e: unknown) => e instanceof AppError,
      );
      await assert.rejects(
        () =>
          resolveFullPoe2BuildSource("package.json", {
            buildsDirs: [],
            disableLocalBuilds: true,
          }),
        (e: unknown) => e instanceof AppError,
      );

      await assert.rejects(
        () => resolveFullPoe2BuildSource("   "),
        (e: unknown) => e instanceof AppError && e.code === "POE2-INVALID-ARGS",
      );
      await assert.rejects(
        () => resolveFullPoe2BuildSource("<PathOfBuilding><Build level='80'/></PathOfBuilding>"),
        (e: unknown) => e instanceof AppError && e.code === "POE2-CROSS-GAME-BLOCK",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("post-load calibration and red-text gate state", () => {
  it("computeTreeDisconnectedFixup and mergeUniqueWarnings report and deduplicate warnings", () => {
    const fix = computeTreeDisconnectedFixup(new Set([10, 20, 30]), [10, 30]);
    assert.ok(fix !== null);
    assert.equal(fix.disconnectedNodesDropped, 1);
    assert.deepEqual(fix.droppedNodeIds, [20]);

    const merged = mergeUniqueWarnings(
      [fix.warning, "[bonded-non-shaman] first"],
      ["[tree-disconnected] duplicate tag", "[bonded-non-shaman] dup", "custom warning"],
    );
    assert.equal(merged.length, 3);
  });

  it("runBridgeLoadWithFixups imports build, detects disconnected nodes & Fox Idol bonded, and re-exports calibrated code", async () => {
    const foxXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="95" className="Mercenary" ascendClassName="Witchhunter" />',
      '  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="10,20,30" /></Tree>',
      '  <Items activeItemSet="1">',
      '    <Item id="1">Rarity: RARE\nFox Chest\nExpert Plate\nRune: Fox Idol\nBonded: +5% to Quality of all Skills</Item>',
      '    <Item id="2">Rarity: RARE\nOther Gloves\nWar Wraps\nImplicits: 1\nBonded: +20 to maximum Life</Item>',
      '    <ItemSet id="1"><Slot name="Body Armour" itemId="1" /><Slot name="Gloves" itemId="2" /></ItemSet>',
      "  </Items>",
      "</PathOfBuilding2>",
    ].join("\n");
    const initialCode = xmlToShareCode(foxXml);
    const strippedCalls: string[] = [];
    let recordedCode = "";

    const call: EngineCaller = async (method, params) => {
      if (method === "import_code") return { ok: true };
      if (method === "get_build_info") {
        return { level: 95, className: "Mercenary", ascendClassName: "Witchhunter" };
      }
      if (method === "save_xml") return { xml: foxXml };
      if (method === "get_tree_state") return { allocatedNodes: [10, 30] };
      if (method === "add_item") {
        const slot = isRecord(params) ? (readOptionalString(params, "slotName") ?? "") : "";
        strippedCalls.push(slot);
        return { ok: true };
      }
      if (method === "export_code") return { code: "calibrated_share_code" };
      return {};
    };

    const res = await runBridgeLoadWithFixups(
      {
        call,
        getCaps: () => ({ cowSnapshot: true }),
        recordLoadedBuild(code) {
          recordedCode = code;
        },
      },
      initialCode,
      foxXml,
    );

    assert.equal(res.effectiveCode, "calibrated_share_code");
    assert.equal(recordedCode, "calibrated_share_code");
    assert.deepEqual(strippedCalls, ["Gloves"]);
    assert.ok(res.fixupWarnings.some((w) => w.includes("[tree-disconnected]")));
    assert.ok(res.fixupWarnings.some((w) => w.includes("[bonded-non-shaman]")));
    assert.ok(res.fixupWarnings.some((w) => w.includes("[fox-idol-bonded-unsimulated]")));

    const shamanRes = await detectNonShamanBondedFromXml(foxXml, "Shaman");
    assert.equal(shamanRes, null);

    const augOffline = await augmentPostLoadFixups({
      resolvedXml: foxXml,
      ascendClassName: "Witchhunter",
      existingWarnings: [],
      existingFixups: [],
    });
    assert.ok(augOffline.fixupWarnings.some((w) => w.includes("[bonded-non-shaman]")));
    assert.equal(res.baselineStats, undefined);
  });

  it("runBridgeLoadWithFixups preserves baselineStats when only read-only warnings occur", async () => {
    const readOnlyXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="95" className="Witch" ascendClassName="Stormweaver" />',
      '  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="10,20,30" /></Tree>',
      '  <Items activeItemSet="1">',
      '    <Item id="1">Rarity: RARE\nFox Chest\nExpert Plate\nRune: Fox Idol\nBonded: +5% to Quality of all Skills</Item>',
      '    <Item id="2">Rarity: RARE\nRes Ring\nGold Ring\nFire Resistance is 40%</Item>',
      '    <ItemSet id="1"><Slot name="Body Armour" itemId="1" /><Slot name="Ring 1" itemId="2" /></ItemSet>',
      "  </Items>",
      "</PathOfBuilding2>",
    ].join("\n");
    const initialCode = xmlToShareCode(readOnlyXml);
    const baseline = { CombinedDPS: 123456, TotalEHP: 54321, Spirit: 120, SpiritUnreserved: 40 };

    const call: EngineCaller = async (method) => {
      if (method === "import_code") return { ok: true };
      if (method === "get_build_info") {
        return { level: 95, className: "Witch", ascendClassName: "Stormweaver" };
      }
      if (method === "get_stats") return { stats: baseline };
      if (method === "save_xml") return { xml: readOnlyXml };
      if (method === "get_tree_state") return { allocatedNodes: [10, 30] };
      if (method === "export_code") return { code: initialCode };
      return {};
    };

    const res = await runBridgeLoadWithFixups(
      {
        call,
        getCaps: () => ({ cowSnapshot: true }),
        recordLoadedBuild() {},
      },
      initialCode,
      readOnlyXml,
    );

    assert.ok(res.fixupWarnings.some((w) => w.includes("[tree-disconnected]")));
    assert.ok(res.fixupWarnings.some((w) => w.includes("[fox-idol-bonded-unsimulated]")));
    assert.ok(res.fixupWarnings.some((w) => w.includes("Fire Resistance is 40%")));
    assert.deepEqual(res.baselineStats, baseline);
  });

  it("buildCompactItemsTriage parses rune and runic ward headers linearly without regex backtracking", () => {
    const spaces = " ".repeat(40_000);
    const items = buildCompactItemsTriage({
      equippedItems: [
        {
          slotName: "Weapon 1",
          itemName: "Storm Pillar",
          baseName: "Crackling Quarterstaff",
          rarity: "RARE",
          type: "Quarterstaff",
          rawText: [
            `Rune:${spaces}`,
            `Rune : ${spaces}Greater Iron Rune`,
            `Runic Ward:${spaces}520 (augmented)`,
            "{enchant}{rune}+25% increased Physical Damage",
          ].join("\n"),
        },
      ],
      itemsPayload: {
        slots: [
          { name: "Weapon 1", selItemId: 1 },
          { name: "Weapon 2", selItemId: 0 },
        ],
        items: [{ id: 1, name: "Storm Pillar", type: "Quarterstaff" }],
      },
    });
    assert.equal(items.coreSlotCount, 1);
    assert.deepEqual(items.occupiedBy2H, ["Weapon 2"]);
    assert.equal(items.slots[0]?.runicWard, 520);
    assert.deepEqual(items.slots[0]?.runes, [
      "Greater Iron Rune",
      "+25% increased Physical Damage",
    ]);

    const wardCases: ReadonlyArray<{
      readonly line: string;
      readonly expectedWard: number | undefined;
      readonly expectedHasFlag: true | undefined;
      readonly expectedActive: boolean | undefined;
    }> = [
      {
        line: "Runic Ward: 0",
        expectedWard: undefined,
        expectedHasFlag: undefined,
        expectedActive: undefined,
      },
      {
        line: "Runic Ward: 000",
        expectedWard: undefined,
        expectedHasFlag: undefined,
        expectedActive: undefined,
      },
      {
        line: "Ward: 0",
        expectedWard: undefined,
        expectedHasFlag: undefined,
        expectedActive: undefined,
      },
      {
        line: "Runic Ward: abc",
        expectedWard: undefined,
        expectedHasFlag: true,
        expectedActive: true,
      },
      {
        line: "Runic Ward: 520",
        expectedWard: 520,
        expectedHasFlag: undefined,
        expectedActive: true,
      },
    ];
    for (const tc of wardCases) {
      const res = buildCompactItemsTriage({
        equippedItems: [
          {
            slotName: "Helmet",
            itemName: "Test Helm",
            baseName: "Tiara",
            rarity: "RARE",
            type: "Helmet",
            rawText: `Rarity: RARE\nTest Helm\nTiara\n${tc.line}`,
          },
        ],
        itemsPayload: {
          slots: [{ name: "Helmet", selItemId: 1 }],
          items: [{ id: 1, name: "Test Helm", type: "Helmet" }],
        },
      });
      assert.equal(res.slots[0]?.runicWard, tc.expectedWard, tc.line);
      assert.equal(res.slots[0]?.hasRunicWard, tc.expectedHasFlag, tc.line);
      assert.equal(res.runicWardActive, tc.expectedActive, tc.line);
    }
  });

  it("red-text gate tracks verified gates, acks, and degraded probes on generic RedTextGateSlotState", async () => {
    const slot: RedTextGateSlotState = { rev: 1 };
    const probeTransport: BridgeTransport = {
      async start() {
        return ok(undefined);
      },
      async request(req) {
        if (req.method === "red_text_probe") {
          return ok({
            id: req.id,
            result: {
              items: [],
              passives: [
                {
                  nodeId: 901,
                  dn: "Abyssal Pact",
                  nodeType: "Keystone",
                  line: "Triggers an unsupported custom keystone loop on hit",
                },
              ],
            },
            durationMs: 1,
          });
        }
        return ok({ id: req.id, result: {}, durationMs: 1 });
      },
      async health() {
        return ok({ ready: true, backend: "mock" });
      },
      async close() {},
    };

    const gate = await ensureSlotRedTextGate(slot, probeTransport);
    assert.equal(gate.required, true);
    assert.ok(gate.gateKey !== null);

    const unacked = appendRedTextGateWarningIfNeeded(slot, gate, undefined, {});
    assert.ok(Array.isArray(unacked.warnings) && unacked.warnings.length === 1);

    const acked = appendRedTextGateWarningIfNeeded(slot, gate, gate.gateKey, {});
    assert.equal(acked.warnings, undefined);

    const failingTransport: BridgeTransport = {
      async start() {
        return ok(undefined);
      },
      async request() {
        return err(new AppError("POE2-BRIDGE-ERROR", "BridgeError", "probe failed"));
      },
      async health() {
        return ok({ ready: false, backend: "mock" });
      },
      async close() {},
    };
    const sameRev = await refreshSlotRedTextGate(slot, failingTransport);
    assert.equal(sameRev.gateKey, gate.gateKey);

    const nextRevSlot: RedTextGateSlotState = {
      rev: 2,
      redTextGate: slot.redTextGate,
    };
    const staleGate = await refreshSlotRedTextGate(nextRevSlot, failingTransport);
    const degradedPayload = appendRedTextGateWarningIfNeeded(nextRevSlot, staleGate, undefined, {});
    assert.deepEqual(degradedPayload.warnings, [RED_TEXT_PROBE_DEGRADED_WARNING]);

    const manualSummary: RedTextGateSummary = { required: false, coreCount: 0, gateKey: null };
    updateSlotRedTextGate(nextRevSlot, manualSummary);
    assert.equal(nextRevSlot.redTextProbeDegradedRev, undefined);
    clearSlotRedTextGate(nextRevSlot);
    assert.equal(nextRevSlot.redTextGate, undefined);
  });
});
