// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { formatTreePlanMarkdown } from "../src/cli/commands/builds/tree_plan_format.js";
import { formatTreeJewelRadarMarkdown } from "../src/cli/commands/builds/tree_radar_ws_format.js";
import {
  slimTreeJewelRadarPayload,
  slimTreePlanPayload,
  slimTreePruneLivePayload,
} from "../src/daemon/handlers/tree_display_slim.js";
import { captureCli } from "./support/cli.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DIR = path.join(POE2_ROOT, "assets");

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const TREE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="95" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="1" /></Tree>',
  "</PathOfBuilding2>",
].join("\n");

function buildLargeTreeTopologyPayload(): {
  readonly allocatedNodes: readonly number[];
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly topologyNodes: readonly Record<string, unknown>[];
  readonly nodePowerReport: readonly Record<string, unknown>[];
} {
  // Root node 1 (Class Start) connected to:
  // - 16 allocated prunable leaf nodes (101..116)
  // - 14 allocated "protected" high-loss leaf nodes (201..214)
  // - 35 more allocated chain nodes (301..335) so allocatedCount === 66 (>30 for tree inspect MD)
  // - 16 unallocated wheel notable nodes (401..416) with distinct groupIds (41..56)
  // - 18 unallocated jewel socket nodes (501..518) with nearby notables for jewel-radar
  const rootNeighbors: number[] = [];
  const topologyNodes: Record<string, unknown>[] = [];
  const allocatedNodes: number[] = [1];
  const nodePowerReport: Record<string, unknown>[] = [];

  for (let i = 1; i <= 16; i += 1) {
    const id = 100 + i;
    rootNeighbors.push(id);
    allocatedNodes.push(id);
    topologyNodes.push({
      id,
      name: `Prunable Twig ${i}`,
      type: "Normal",
      group: 1,
      x: i * 50,
      y: 100,
      neighbors: [1],
      stats: ["+5% increased Mana Regeneration Rate"],
    });
    nodePowerReport.push({ id, name: `Prunable Twig ${i}`, allocated: true, power: 0.1 });
  }
  for (let i = 1; i <= 14; i += 1) {
    const id = 200 + i;
    rootNeighbors.push(id);
    allocatedNodes.push(id);
    topologyNodes.push({
      id,
      name: `Core Notable ${i}`,
      type: "Notable",
      group: 2,
      x: i * 50,
      y: 200,
      neighbors: [1],
      stats: ["+20% increased Spell Damage"],
    });
    nodePowerReport.push({ id, name: `Core Notable ${i}`, allocated: true, power: 8500 });
  }
  let prev = 1;
  for (let i = 1; i <= 35; i += 1) {
    const id = 300 + i;
    if (prev === 1) rootNeighbors.push(id);
    allocatedNodes.push(id);
    topologyNodes.push({
      id,
      name: `Spine Node ${i}`,
      type: "Normal",
      group: 3,
      x: i * 30,
      y: 300,
      neighbors: i < 35 ? [prev, id + 1] : [prev],
      stats: ["+10 to Intelligence"],
    });
    prev = id;
  }
  for (let i = 1; i <= 16; i += 1) {
    const id = 400 + i;
    rootNeighbors.push(id);
    topologyNodes.push({
      id,
      name: `Wheel Notable ${i}`,
      type: "Notable",
      group: 40 + i,
      x: i * 60,
      y: 400,
      neighbors: [1],
      stats: [`+${12 + i}% increased Spell Damage`],
    });
    nodePowerReport.push({
      id,
      name: `Wheel Notable ${i}`,
      allocated: false,
      power: 500 + i * 40,
      pathPower: 500 + i * 40,
      pathDist: 1,
    });
  }
  for (let i = 1; i <= 18; i += 1) {
    const id = 500 + i;
    rootNeighbors.push(id);
    topologyNodes.push({
      id,
      name: `Jewel Socket ${i}`,
      type: "Jewel",
      isJewelSocket: true,
      group: 80 + i,
      x: i * 60,
      y: 410,
      neighbors: [1],
      stats: [],
    });
  }

  topologyNodes.unshift({
    id: 1,
    name: "Witch Start",
    type: "ClassStart",
    isClassStart: true,
    classStartFor: ["Witch"],
    group: 1,
    x: 0,
    y: 0,
    neighbors: rootNeighbors,
    stats: [],
  });

  const overrides: Record<string, unknown> = {};
  for (let i = 0; i < 25; i += 1) {
    const nid = allocatedNodes[i] ?? 1;
    overrides[String(nid)] = { name: `Attr Override ${i + 1}`, icon: "Art/2DArt/icon.dds" };
  }
  return { allocatedNodes, overrides, topologyNodes, nodePowerReport };
}

function dispatchTreeDaemonMethod(
  topo: ReturnType<typeof buildLargeTreeTopologyPayload>,
  evalNodePathsCap: boolean,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  switch (method) {
    case "version":
      return {
        pobVersion: "0.26.0",
        bridge: "2.0.0",
        caps: { treeTopology: true, evalNodePaths: evalNodePathsCap },
      };
    case "load_code":
    case "load_xml":
      return { ok: true };
    case "export_code":
      return { code: xmlToShareCode(TREE_BUILD_XML) };
    case "save_xml":
      return { xml: TREE_BUILD_XML };
    case "get_build_info":
      return {
        className: "Witch",
        ascendClassName: "Blood Mage",
        level: 95,
        treeVersion: "1_0",
        points: { used: topo.allocatedNodes.length, usedMax: 122 },
      };
    case "get_tree_state":
      return {
        allocatedNodes: [...topo.allocatedNodes],
        overrides: topo.overrides,
        engineWarnings: [
          { code: "tree_overlay_note", severity: "warning", message: "Preserve tree warning" },
        ],
      };
    case "get_tree_topology":
      return {
        treeVersion: "1_0",
        radii: { small: 800, medium: 1200, large: 1500, veryLarge: 1800 },
        nodes: topo.topologyNodes,
      };
    case "get_weapon_set_state":
      return {
        useSecondWeaponSet: false,
        skillWeaponSets: [],
        hashOverrides: {},
        nodeModes: {},
      };
    case "list_specs":
      return { activeSpec: 1, specs: [{ id: 1, title: "Default" }] };
    case "list_items":
      return { activeItemSetId: "1", slots: [], items: [] };
    case "list_skills":
      return { mainSocketGroup: 1, activeSkillSetId: 1, skillSets: [], groups: [] };
    case "node_power":
      return {
        stat: "CombinedDPS",
        className: "Witch",
        report: topo.nodePowerReport,
      };
    case "eval_isolated_node":
      return {
        ok: true,
        baseStats: { CombinedDPS: 100000, TotalEHP: 50000 },
        outputStats: { CombinedDPS: 105000, TotalEHP: 51000 },
      };
    case "eval_node_paths": {
      const cands = isUnknownArray(params.candidates) ? params.candidates : [];
      return {
        useFullDPS: false,
        evaluatedCount: cands.length,
        elapsedMs: 5,
        baseStats: {
          CombinedDPS: 100000,
          TotalEHP: 50000,
          Life: 3000,
          SpiritUnreserved: 40,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 40,
        },
        results: cands.map((rawCand, idx) => {
          const key =
            isRecord(rawCand) && typeof rawCand.key === "string" ? rawCand.key : `k_${idx}`;
          const mode = isRecord(rawCand) && typeof rawCand.mode === "string" ? rawCand.mode : "add";
          const nodeIds =
            isRecord(rawCand) && Array.isArray(rawCand.nodeIds)
              ? rawCand.nodeIds.filter((n): n is number => typeof n === "number")
              : [];
          const firstId = nodeIds[0] ?? 0;
          if (mode === "remove") {
            const isProtected = firstId >= 200 && firstId < 300;
            return {
              key,
              mode,
              nodeCount: nodeIds.length,
              outputStats: {
                CombinedDPS: isProtected ? 82000 : 99950,
                TotalEHP: isProtected ? 43000 : 50000,
                Life: 3000,
                SpiritUnreserved: 40,
                FireResist: 75,
                ColdResist: 75,
                LightningResist: 75,
                ChaosResist: 40,
              },
            };
          }
          return {
            key,
            mode,
            nodeCount: nodeIds.length,
            outputStats: {
              CombinedDPS: 100000 + (20 - (idx % 20)) * 500,
              TotalEHP: 50500,
              Life: 3000,
              SpiritUnreserved: 40,
              FireResist: 75,
              ColdResist: 75,
              LightningResist: 75,
              ChaosResist: 40,
            },
          };
        }),
      };
    }
    case "get_stats":
      return {
        stats: {
          CombinedDPS: 100000,
          TotalEHP: 50000,
          Life: 3000,
          SpiritUnreserved: 40,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 40,
        },
      };
    case "get_engine_diagnostics":
      return { ok: true };
    default:
      return {};
  }
}

function createTreeDaemonSpawner(options: {
  readonly evalNodePathsCap: boolean;
}): BridgeChildSpawner {
  const topo = buildLargeTreeTopologyPayload();

  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    stdin.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed)) {
            const id = typeof parsed.id === "number" ? parsed.id : 0;
            const method = typeof parsed.method === "string" ? parsed.method : "";
            const reqParams = isRecord(parsed.params) ? parsed.params : {};
            stdout.write(
              `${JSON.stringify({ id, ok: true, result: dispatchTreeDaemonMethod(topo, options.evalNodePathsCap, method, reqParams) })}\n`,
            );
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({
          event: "hello",
          data: {
            pobVersion: "0.26.0",
            bridge: "2.0.0",
            caps: { treeTopology: true, evalNodePaths: options.evalNodePathsCap },
          },
        })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      pid: 52525,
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
    return child;
  };
}

function makeLargeOfflineGraphFile(dir: string, count: number): string {
  const startNeighbors: number[] = [];
  const allocatedIds: number[] = [1];
  const nodes: Array<Record<string, unknown>> = [
    { id: 1, name: "Start", kind: "start", groupId: 1, stats: [], neighbors: startNeighbors },
  ];
  for (let i = 1; i <= count; i += 1) {
    const pruneId = 100 + i;
    startNeighbors.push(pruneId);
    allocatedIds.push(pruneId);
    nodes.push({
      id: pruneId,
      name: `Offline Twig ${i}`,
      kind: "small",
      groupId: 1,
      stats: ["+2% increased Mana Regeneration"],
      neighbors: [1],
      metricGain: i * 0.5,
    });

    const wheelId = 400 + i;
    startNeighbors.push(wheelId);
    nodes.push({
      id: wheelId,
      name: `Offline Wheel Notable ${i}`,
      kind: "notable",
      groupId: 20 + i,
      stats: [`+${10 + i}% increased Spell Damage`],
      neighbors: [1],
      metricGain: 200 + i * 15,
    });
  }
  nodes[0] = { ...nodes[0], neighbors: startNeighbors };
  const graphFile = path.join(dir, "large_offline_graph.json");
  fs.writeFileSync(graphFile, JSON.stringify({ nodes, allocatedIds }), "utf8");
  return graphFile;
}

describe("Tree display-boundary slimming across inspect, prune (live/fallback/offline), rank-wheels, plan, and jewel-radar", () => {
  it("runs real CLI+daemon e2e for tree inspect, live prune, rank-wheels, plan, and jewel-radar with true Markdown totals and --full/--fields/--max-output-bytes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-tree-live-"));
    const spawner = createTreeDaemonSpawner({ evalNodePathsCap: true });
    const factory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock-luajit",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
      });
    const daemon = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      assetsDir: ASSETS_DIR,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });

    try {
      const env = { POB2_NO_CHANGELOG_NOTICE: "1", POB2_RUNTIME_DIR: tmpDir };
      const cliOpts = { runtimeDir: tmpDir, assetsDir: ASSETS_DIR, env };
      const loadRes = await captureCli(["load", xmlToShareCode(TREE_BUILD_XML), "--json"], cliOpts);
      assert.equal(loadRes.code, 0, loadRes.stderr);

      // 1. tree inspect: 66 nodes + 25 overrides + engineWarnings
      const inspSlim = await captureCli(["tree", "inspect", "--json"], cliOpts);
      const inspFull = await captureCli(["tree", "inspect", "--full", "--json"], cliOpts);
      assert.equal(inspSlim.code, 0, inspSlim.stderr);
      assert.equal(inspFull.code, 0, inspFull.stderr);
      assert.equal(parseJsonObj(inspSlim.stdout).truncatedCount, 10);
      assert.equal(Object.hasOwn(parseJsonObj(inspFull.stdout), "truncatedCount"), false);
      const inspMdSlim = await captureCli(["tree", "inspect"], cliOpts);
      const inspMdFull = await captureCli(["tree", "inspect", "--full"], cliOpts);
      assert.ok(inspMdSlim.stdout.includes("+36 more"));
      assert.ok(inspMdSlim.stdout.includes("Preserve tree warning"));
      assert.equal(inspMdFull.stdout.includes("+36 more"), false);

      // 2. Live tree prune: omits duplicate `candidates`, caps safe (12) + protected (8), exact truncatedCount
      const pruneSlim = await captureCli(["tree", "prune", "--autonomous", "--json"], cliOpts);
      const pruneFull = await captureCli(
        ["tree", "prune", "--autonomous", "--full", "--json"],
        cliOpts,
      );
      assert.equal(pruneSlim.code, 0, pruneSlim.stderr);
      assert.equal(pruneFull.code, 0, pruneFull.stderr);
      const pSlimObj = parseJsonObj(pruneSlim.stdout);
      const pFullObj = parseJsonObj(pruneFull.stdout);
      const pFullSafe = isUnknownArray(pFullObj.safeCandidates)
        ? pFullObj.safeCandidates.length
        : 0;
      const pFullProt = isUnknownArray(pFullObj.protectedCandidates)
        ? pFullObj.protectedCandidates.length
        : 0;
      assert.ok(
        pFullSafe > 12,
        `expected >12 safe prune candidates, got ${pFullSafe}: ${pruneFull.stdout.slice(0, 600)}`,
      );
      assert.ok(pFullProt > 8, `expected >8 protected prune candidates, got ${pFullProt}`);
      assert.equal(Object.hasOwn(pSlimObj, "candidates"), false);
      assert.equal(Object.hasOwn(pFullObj, "candidates"), true);
      assert.equal(
        isUnknownArray(pSlimObj.safeCandidates) ? pSlimObj.safeCandidates.length : 0,
        12,
      );
      assert.equal(
        isUnknownArray(pSlimObj.protectedCandidates) ? pSlimObj.protectedCandidates.length : 0,
        8,
      );
      assert.equal(pSlimObj.truncatedCount, pFullSafe - 12 + (pFullProt - 8));
      assert.equal(Object.hasOwn(pFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(pruneSlim.stdout, "utf8") < Buffer.byteLength(pruneFull.stdout, "utf8"),
      );

      // Live tree prune Markdown displays true totals and omitted counts
      const pruneMd = await captureCli(["tree", "prune", "--autonomous"], cliOpts);
      assert.equal(pruneMd.code, 0, pruneMd.stderr);
      assert.ok(pruneMd.stdout.includes(`showing 12 of ${pFullSafe}`), pruneMd.stdout);
      assert.ok(pruneMd.stdout.includes(`showing 8 of ${pFullProt}`), pruneMd.stdout);

      // 3. Live tree rank-wheels: 16 wheels -> 10 slim (`truncatedCount === 6`) vs 16 --full
      const rwSlim = await captureCli(["tree", "rank-wheels", "--autonomous", "--json"], cliOpts);
      const rwFull = await captureCli(
        ["tree", "rank-wheels", "--autonomous", "--full", "--json"],
        cliOpts,
      );
      assert.equal(rwSlim.code, 0, rwSlim.stderr);
      assert.equal(rwFull.code, 0, rwFull.stderr);
      const rwSlimObj = parseJsonObj(rwSlim.stdout);
      const rwFullObj = parseJsonObj(rwFull.stdout);
      assert.equal(isUnknownArray(rwSlimObj.wheels) ? rwSlimObj.wheels.length : 0, 10);
      assert.equal(isUnknownArray(rwFullObj.wheels) ? rwFullObj.wheels.length : 0, 16);
      assert.equal(rwSlimObj.truncatedCount, 6);
      assert.equal(Object.hasOwn(rwFullObj, "truncatedCount"), false);
      const rwMd = await captureCli(["tree", "rank-wheels", "--autonomous"], cliOpts);
      assert.equal(rwMd.code, 0, rwMd.stderr);
      assert.ok(rwMd.stdout.includes("16 wheel(s)"), rwMd.stdout);
      assert.ok(rwMd.stdout.includes("6 more wheel(s)"), rwMd.stdout);

      // 4. Live tree plan: caps prune.protected (4) + sections (6) with exact truncatedCount vs --full
      const planSlim = await captureCli(["tree", "plan", "--autonomous", "--json"], cliOpts);
      const planFull = await captureCli(
        ["tree", "plan", "--autonomous", "--full", "--json"],
        cliOpts,
      );
      assert.equal(planSlim.code, 0, planSlim.stderr);
      assert.equal(planFull.code, 0, planFull.stderr);
      const plSlimObj = parseJsonObj(planSlim.stdout);
      const plFullObj = parseJsonObj(planFull.stdout);
      assert.ok(typeof plSlimObj.truncatedCount === "number" && plSlimObj.truncatedCount > 0);
      assert.equal(Object.hasOwn(plFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(planSlim.stdout, "utf8") < Buffer.byteLength(planFull.stdout, "utf8"),
      );

      // 5. Live tree jewel-radar: caps candidates (12), omits duplicate tradeDescriptors, true Markdown total
      const jrSlim = await captureCli(["tree", "jewel-radar", "--autonomous", "--json"], cliOpts);
      const jrFull = await captureCli(
        ["tree", "jewel-radar", "--autonomous", "--full", "--json"],
        cliOpts,
      );
      assert.equal(jrSlim.code, 0, jrSlim.stderr);
      assert.equal(jrFull.code, 0, jrFull.stderr);
      const jrSlimObj = parseJsonObj(jrSlim.stdout);
      const jrFullObj = parseJsonObj(jrFull.stdout);
      const jrFullLen = isUnknownArray(jrFullObj.candidates) ? jrFullObj.candidates.length : 0;
      assert.ok(jrFullLen > 12, `expected >12 jewel-radar candidates, got ${jrFullLen}`);
      assert.equal(isUnknownArray(jrSlimObj.candidates) ? jrSlimObj.candidates.length : 0, 12);
      assert.equal(jrSlimObj.truncatedCount, jrFullLen - 12);
      assert.equal(Object.hasOwn(jrSlimObj, "tradeDescriptors"), false);
      assert.equal(Object.hasOwn(jrFullObj, "tradeDescriptors"), true);
      assert.equal(Object.hasOwn(jrFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(jrSlim.stdout, "utf8") < Buffer.byteLength(jrFull.stdout, "utf8") * 0.6,
      );

      const jrMd = await captureCli(["tree", "jewel-radar", "--autonomous"], cliOpts);
      assert.equal(jrMd.code, 0, jrMd.stderr);
      assert.ok(jrMd.stdout.includes(`Candidates: ${jrFullLen}`), jrMd.stdout);
      assert.ok(jrMd.stdout.includes(`showing Top 12 of ${jrFullLen}`), jrMd.stdout);

      // 6. --fields and --max-output-bytes interop on tree prune, plan, jewel-radar
      const prProj = await captureCli(
        ["tree", "prune", "--autonomous", "--fields", "safeCount,truncatedCount", "--json"],
        cliOpts,
      );
      assert.equal(prProj.code, 0, prProj.stderr);
      assert.equal(parseJsonObj(prProj.stdout).safeCount, 12);

      for (const argv of [
        ["tree", "prune", "--autonomous", "--max-output-bytes", "64", "--json"],
        ["tree", "plan", "--autonomous", "--max-output-bytes", "64", "--json"],
        ["tree", "jewel-radar", "--autonomous", "--max-output-bytes", "64", "--json"],
      ] as const) {
        const res = await captureCli([...argv], cliOpts);
        assert.equal(res.code, 1, `expected budget refusal for ${argv.join(" ")}`);
        assert.equal(parseJsonObj(res.stdout).code, "POE2-OUTPUT-BUDGET");
      }
    } finally {
      await daemon.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("slims live tree prune fallback (no evalNodePaths) AND offline --graph-file prune/rank-wheels with symmetric default ceiling", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-tree-fallback-"));
    const spawner = createTreeDaemonSpawner({ evalNodePathsCap: false });
    const factory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock-luajit",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
      });
    const daemon = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      assetsDir: ASSETS_DIR,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });

    try {
      const env = { POB2_NO_CHANGELOG_NOTICE: "1", POB2_RUNTIME_DIR: tmpDir };
      const cliOpts = { runtimeDir: tmpDir, assetsDir: ASSETS_DIR, env };
      const loadRes = await captureCli(["load", xmlToShareCode(TREE_BUILD_XML), "--json"], cliOpts);
      assert.equal(loadRes.code, 0, loadRes.stderr);

      // 1. Live fallback tree prune (candidates-only shape): 20 -> 12 slim (truncatedCount === 8) vs 20 --full
      const fbSlim = await captureCli(["tree", "prune", "--autonomous", "--json"], cliOpts);
      const fbFull = await captureCli(
        ["tree", "prune", "--autonomous", "--full", "--json"],
        cliOpts,
      );
      assert.equal(fbSlim.code, 0, fbSlim.stderr);
      assert.equal(fbFull.code, 0, fbFull.stderr);
      const fbSlimObj = parseJsonObj(fbSlim.stdout);
      const fbFullObj = parseJsonObj(fbFull.stdout);
      const fbFullLen = isUnknownArray(fbFullObj.candidates) ? fbFullObj.candidates.length : 0;
      assert.ok(
        fbFullLen > 12,
        `expected >12 fallback candidates, got ${fbFullLen}: ${fbFull.stdout.slice(0, 600)}`,
      );
      assert.equal(isUnknownArray(fbSlimObj.candidates) ? fbSlimObj.candidates.length : 0, 12);
      assert.equal(fbSlimObj.truncatedCount, fbFullLen - 12);
      assert.equal(Object.hasOwn(fbFullObj, "truncatedCount"), false);

      // 2. Offline --graph-file with 25 twigs + 25 wheels: symmetric ceiling 20 on --full, slim 12 / 10 on default
      const graphFile = makeLargeOfflineGraphFile(tmpDir, 25);

      const offPruneSlim = await captureCli(
        ["tree", "prune", "--graph-file", graphFile, "--json"],
        cliOpts,
      );
      const offPruneFull = await captureCli(
        ["tree", "prune", "--graph-file", graphFile, "--full", "--json"],
        cliOpts,
      );
      assert.equal(offPruneSlim.code, 0, offPruneSlim.stderr);
      assert.equal(offPruneFull.code, 0, offPruneFull.stderr);
      const opSlim = parseJsonObj(offPruneSlim.stdout);
      const opFull = parseJsonObj(offPruneFull.stdout);
      assert.equal(isUnknownArray(opSlim.candidates) ? opSlim.candidates.length : 0, 12);
      assert.equal(isUnknownArray(opFull.candidates) ? opFull.candidates.length : 0, 20);
      assert.equal(opSlim.truncatedCount, 8);
      assert.equal(Object.hasOwn(opFull, "truncatedCount"), false);

      const offRwSlim = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--json"],
        cliOpts,
      );
      const offRwFull = await captureCli(
        ["tree", "rank-wheels", "--graph-file", graphFile, "--full", "--json"],
        cliOpts,
      );
      assert.equal(offRwSlim.code, 0, offRwSlim.stderr);
      assert.equal(offRwFull.code, 0, offRwFull.stderr);
      const orwSlim = parseJsonObj(offRwSlim.stdout);
      const orwFull = parseJsonObj(offRwFull.stdout);
      assert.equal(isUnknownArray(orwSlim.wheels) ? orwSlim.wheels.length : 0, 10);
      assert.equal(isUnknownArray(orwFull.wheels) ? orwFull.wheels.length : 0, 20);
      assert.equal(orwSlim.truncatedCount, 10);
      assert.equal(Object.hasOwn(orwFull, "truncatedCount"), false);

      // Markdown on offline rank-wheels and prune prints true totals + omitted notices
      const offRwMd = await captureCli(["tree", "rank-wheels", "--graph-file", graphFile], cliOpts);
      assert.ok(offRwMd.stdout.includes("20 wheel(s)"), offRwMd.stdout);
      assert.ok(offRwMd.stdout.includes("10 more wheel(s)"), offRwMd.stdout);

      // Direct slim helper edge checks (tree plan & jewel-radar Markdown --full uncap)
      const mk = (n: number, p: string) =>
        Array.from({ length: n }, (_, i) => ({
          id: i + 1,
          label: `${p}_${i + 1}`,
          name: `${p}_${i + 1}`,
          nodeId: 1000 + i,
          socketNodeId: 2000 + i,
          pathDist: 2,
          pointsNeeded: 2,
          pointsFreed: 2,
          dpsPct: 3.5,
          ehpPct: 1.2,
          gainPerPoint: 1.75,
          scorePerPoint: 1.75,
          trafficLight: "green",
          verdict: "Take",
        }));
      const planPayload = {
        ok: true,
        game: "poe2",
        mode: "plan",
        prune: { safe: mk(10, "s"), protected: mk(9, "p") },
        globalPassives: { near: mk(10, "n"), mid: mk(10, "m"), far: mk(10, "f") },
        wheels: { wheels: mk(10, "w") },
        jewelSockets: { sockets: mk(8, "j") },
        warnings: ["Keep plan warning"],
      };
      assert.equal(
        slimTreePlanPayload(planPayload, { full: false, hasExplicitLimit: false }).truncatedCount,
        27,
      );
      const planMdSlim = formatTreePlanMarkdown(planPayload, "CombinedDPS", "en", { full: false });
      const planMdFull = formatTreePlanMarkdown(planPayload, "CombinedDPS", "en", { full: true });
      assert.ok(planMdSlim.includes("6/10 safe, 4/9 protected"), planMdSlim);
      assert.ok(planMdFull.includes("10 safe, 9 protected"), planMdFull);

      const radarPayload = {
        ok: true,
        game: "poe2",
        r01Disclosure: "R-01",
        candidates: Array.from({ length: 16 }, (_, i) => ({
          rank: i + 1,
          jewelFamily: "Controlled Metamorphosis",
          socketNodeId: 5000 + i,
          tradeQuery: { family: "Controlled Metamorphosis", socketNodeId: 5000 + i },
        })),
        tradeDescriptors: Array.from({ length: 16 }, (_, i) => ({ socketNodeId: 5000 + i })),
        warnings: ["Keep radar warning"],
      };
      assert.equal(
        slimTreeJewelRadarPayload(radarPayload, { full: false, hasExplicitTopStage2: false })
          .truncatedCount,
        4,
      );
      const jrMdFull = formatTreeJewelRadarMarkdown(radarPayload, "en", { full: true }).join("\n");
      assert.equal(jrMdFull.includes("more candidate(s)"), false);
      assert.equal(
        slimTreePruneLivePayload(
          { ok: true, candidates: mk(2, "small") },
          { full: false, hasExplicitLimit: false },
        ).truncatedCount,
        undefined,
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
