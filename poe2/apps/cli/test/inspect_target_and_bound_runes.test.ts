// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
  compactDigestSummary,
} from "@pob4agents/lua-bridge";
import { readDaemonState, startDaemonServer } from "@pob4agents/pob2-cli";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { formatParetoMarkdown } from "../src/cli/commands/craft/rune_instill_helpers.js";
import { parseRadiusTier } from "../src/daemon/handlers/analysis.js";
import { discoverIndependentJumpRoots } from "../src/daemon/handlers/tree_optimize.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="94" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="12" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="1,2,3" /></Tree>',
  '  <Config activeConfigSet="1">',
  '    <ConfigSet id="1" title="Default">',
  '      <Input name="multiplierRage" number="66" />',
  '      <Input name="conditionReloadedRecently" boolean="true" />',
  "    </ConfigSet>",
  "  </Config>",
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  "Rarity: RARE",
  "Spirit Core",
  "Desolate Crossbow",
  "Sockets: S S",
  "Rune: Greater Iron Rune",
  "Implicits: 0",
  "+120% increased Physical Damage",
  "    </Item>",
  '    <Item id="2">',
  "Rarity: RARE",
  "Empyrean Touch",
  "War Wraps",
  "Sockets: S S",
  "Rune: Kolr's Hunt",
  "Rune: Serle's Triumph",
  "Implicits: 0",
  "+50 to maximum Life",
  "    </Item>",
  '    <Item id="3">',
  "Rarity: RARE",
  "Old Unused Boots",
  "Steeltoe Boots",
  "    </Item>",
  '    <ItemSet id="1">',
  '      <Slot name="Weapon 1" itemId="1" />',
  '      <Slot name="Gloves" itemId="2" />',
  "    </ItemSet>",
  "  </Items>",
  "</PathOfBuilding2>",
].join("\n");

const SAMPLE_SHARE_CODE = xmlToShareCode(SAMPLE_BUILD_XML);

function dispatchMockMethod(method: string): Record<string, unknown> {
  switch (method) {
    case "load_code":
      return { ok: true };
    case "export_code":
      return { code: SAMPLE_SHARE_CODE };
    case "save_xml":
      return { xml: SAMPLE_BUILD_XML };
    case "get_build_info":
      return {
        className: "Mercenary",
        ascendClassName: "Gemling Legionnaire",
        level: 94,
        mainSocketGroup: 12,
      };
    case "get_stats":
      return {
        stats: {
          CombinedDPS: 53829,
          TotalEHP: 27491,
          Life: 2668,
          EnergyShield: 224,
          Spirit: 150,
          SpiritReserved: 150,
          SpiritUnreserved: -95,
          FireResist: 75,
          FireResistOverCap: 31,
          ColdResist: 75,
          ColdResistOverCap: 15,
          LightningResist: 75,
          LightningResistOverCap: 28,
          ChaosResist: 75,
        },
      };
    case "list_skills":
      return {
        mainSocketGroup: 12,
        groups: [
          {
            index: 12,
            label: "",
            displayLabel: "Glacial Bolt",
            enabled: true,
            gems: [
              { name: "Glacial Bolt", level: 19, quality: 31, enabled: true, isSupport: false },
              { name: "Verglas", level: 20, quality: 0, enabled: true, isSupport: true },
            ],
          },
        ],
      };
    case "list_items":
      return {
        activeItemSetId: "1",
        slots: [
          { name: "Weapon 1", selItemId: 1 },
          { name: "Gloves", selItemId: 2 },
        ],
        items: [
          { id: 1, name: "Spirit Core", baseName: "Desolate Crossbow", type: "Crossbow" },
          { id: 2, name: "Empyrean Touch", baseName: "War Wraps", type: "Gloves" },
          { id: 3, name: "Old Unused Boots", baseName: "Steeltoe Boots", type: "Boots" },
        ],
      };
    case "item_raw":
    case "get_item_raw":
      return {
        raw: [
          "Rarity: RARE",
          "Empyrean Touch",
          "War Wraps",
          "Sockets: S S",
          "Rune: Kolr's Hunt",
          "Rune: Serle's Triumph",
        ].join("\n"),
      };
    case "list_config":
      return {
        sections: [
          {
            title: "Combat",
            items: [{ var: "multiplierRage", value: 66 }],
          },
        ],
      };
    case "get_notes":
      return { notes: "" };
    case "get_warnings":
      return { warnings: [] };
    case "get_tree":
    case "list_tree":
      return { classId: 9, allocatedNodes: [1, 2, 3], allocatedCount: 3 };
    case "get_weapon_set_state":
      return { useSecondWeaponSet: false, skillWeaponSets: [] };
    case "deep_audit_probe":
      return {
        pob2Version: "0.23.1",
        treeVersion: "0_5",
        resists: { Fire: { final: 75, cap: 75, total: 106 } },
        esChaosCi: { isCI: false },
        spirit: { total: 150, reserved: 150, unreserved: -95, overloaded: true },
        weaponSetSwapAudit: { ws2Populated: false },
      };
    case "eval_honest_dehydration":
      return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} };
    case "red_text_probe":
      return {
        activeWeaponSet: 1,
        canUseBonded: false,
        passives: [
          {
            nodeId: 99,
            dn: "Tempest Caller",
            ascendancyName: "Stormweaver",
            nodeType: "Notable",
            line: "Trigger Elemental Storm on Critical Hit",
          },
        ],
      };
    case "node_power":
      return {
        stat: "CombinedDPS",
        report: [{ id: 42, name: "Big Node", allocated: false, val: 1000 }],
      };
    default:
      return { ok: true };
  }
}

function createMockSpawner(): BridgeChildSpawner {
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
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (
            isRecord(parsed) &&
            typeof parsed.id === "number" &&
            typeof parsed.method === "string"
          ) {
            const result = dispatchMockMethod(parsed.method);
            stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.23.1", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99997,
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      kill: () => {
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

function startMockDaemon(tmpDir: string) {
  const spawner = createMockSpawner();
  const factory: BridgeClientFactory = (slotName) =>
    new BridgeClient({
      slotName,
      engineDir: tmpDir,
      runtimeDir: tmpDir,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock",
        args: [],
        cwd: tmpDir,
        env: {},
        gameDir: tmpDir,
        dataRoot: tmpDir,
        bridgeLua: path.join(tmpDir, "bridge.lua"),
        runnerLua: path.join(tmpDir, "runner.lua"),
        backend: "custom-cmd",
      },
      skipVersionProbe: true,
    });
  return startDaemonServer({
    runtimeDir: tmpDir,
    engineDir: tmpDir,
    bridgeClientFactory: factory,
    disableGlobalIdle: true,
    offline: true,
    announceStderr: () => {},
  });
}

describe("CLI Markdown formatting, non-main target routing, bound-rune inspection, red-text gate & load fail-fast", () => {
  it("formats resist overcap parens, Chaos 100% (CI), Defences/MaxHit lines, and populates EvadeChance/DeflectChance in digest", () => {
    const digest = compactDigestSummary({
      game: "poe2",
      stats: {
        CombinedDPS: 53829,
        TotalEHP: 27491,
        Life: 2668,
        Evasion: 18400,
        EvadeChance: 65,
        DeflectionRating: 9200,
        DeflectChance: 62,
      },
      warnings: [],
      buildInfo: {},
      buildHeader: {},
      primaryDpsKey: "CombinedDPS",
      primaryDps: 53829,
      totalEhp: 27491,
      life: 2668,
      spirit: 122,
    });
    assert.ok(isRecord(digest.defence));
    assert.ok(isRecord(digest.coreStats));
    assert.equal(digest.defence.EvadeChance, 65);
    assert.equal(digest.defence.DeflectChance, 62);
    assert.equal(digest.defence.DeflectionRating, 9200);
    assert.equal(Object.hasOwn(digest.defence, "DeflectionChance"), false);
    assert.equal(digest.coreStats.EvadeChance, 65);
    assert.equal(digest.coreStats.DeflectChance, 62);
    assert.equal(digest.coreStats.DeflectionRating, 9200);
    assert.equal(Object.hasOwn(digest.coreStats, "DeflectionChance"), false);

    const md = formatSummaryMarkdown({
      build: { className: "Mercenary", ascendClassName: "Gemling Legionnaire", level: 94 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 53829,
      totalEhp: 27491,
      life: 1,
      spirit: 122,
      defence: {
        EnergyShield: 6200,
        Armour: 234,
        Evasion: 18400,
        EvadeChance: 65,
        DeflectChance: 62,
        PhysicalMaximumHitTaken: 3029,
        EleMaxHit: 10739,
        ChaosMaximumHitTaken: 4100,
        FireResist: 75,
        FireResistOverCap: 31,
        ColdResist: 75,
        ColdResistOverCap: 15,
        LightningResist: 75,
        LightningResistOverCap: 28,
        ChaosResist: 100,
      },
    });
    assert.ok(md.includes("Fire 75% (+31%)"));
    assert.ok(md.includes("Cold 75% (+15%)"));
    assert.ok(md.includes("Lightning 75% (+28%)"));
    assert.ok(md.includes("Chaos 100% (CI)"));
    assert.ok(md.includes("Defences: ES 6200 | Armour 234 | Evasion 18400 (65%) | Deflect 62%"));
    assert.ok(md.includes("MaxHit: Phys 3029 / Ele 10739 / Chaos 4100"));

    const paretoMd = formatParetoMarkdown({
      kind: "instill",
      evalMode: "live_cow",
      metric: "CombinedDPS",
      evaluatedCount: 2,
      currentAnoint: "Grace of the Ancestors",
      currentAnointStatus: "upgrade_available",
      bisAnchor: {
        name: "Reusable Ammunition",
        zhCn: "复用弹药",
        gain: 10.8,
        gainPct: 0.02,
        deltaEhp: -4764,
        deltaEhpPct: -17.33,
        costEx: 25,
        pctOfBis: 100,
      },
      paretoFrontier: [],
      topCandidates: [],
      warnings: [],
    });
    assert.ok(paretoMd.includes("[Current Anoint] Grace of the Ancestors"));
    assert.ok(paretoMd.includes("dEHP=-4764 (-17.3%)"));
  });

  it("marks isSocketBound runes in pob2 item inspect with SOCKET_BOUND_RUNE warning and 0 replaceable sockets", async () => {
    const glovesText = [
      "Rarity: RARE",
      "Empyrean Touch",
      "War Wraps",
      "Sockets: S S",
      "Rune: Kolr's Hunt",
      "Rune: Serle's Triumph",
      "Implicits: 0",
      "+50 to maximum Life",
    ].join("\n");

    const jsonRes = await captureCli(["item", "inspect", "--text", glovesText, "--json"], {
      env: { POB2_NO_CHANGELOG_NOTICE: "1" },
    });
    assert.equal(jsonRes.code, 0, jsonRes.stdout + jsonRes.stderr);
    const parsed: unknown = JSON.parse(jsonRes.stdout);
    assert.ok(isRecord(parsed));
    assert.deepEqual(parsed.socketBoundRunes, ["Kolr's Hunt", "Serle's Triumph"]);
    assert.equal(parsed.replaceableRuneSockets, 0);
    const structuredWarnings = Array.isArray(parsed.structuredWarnings)
      ? parsed.structuredWarnings
      : [];
    assert.ok(structuredWarnings.some((w) => isRecord(w) && w.code === "SOCKET_BOUND_RUNE"));

    const mdRes = await captureCli(["item", "inspect", "--text", glovesText], {
      env: { POB2_NO_CHANGELOG_NOTICE: "1" },
    });
    assert.equal(mdRes.code, 0);
    assert.ok(mdRes.stdout.includes("插槽绑定、不可覆盖"));
  });

  it("fails fast on invalid remote URL in pob2 load BEFORE spawning a daemon", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-load-failfast-"));
    try {
      const res = await captureCli(["load", "https://poe.ninja/poe2/builds/dawn", "--json"], {
        runtimeDir,
        env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(res.code, 1);
      assert.equal(
        readDaemonState(runtimeDir),
        null,
        "failed URL load must NOT spawn or leave an idle daemon state",
      );

      // Protocol-less WeGame share URL also fails fast offline BEFORE spawning any daemon.
      const bareWeGame = await captureCli(
        ["--offline", "load", "www.wegame.com.cn/helper/poe2/share/abc", "--json"],
        {
          runtimeDir,
          env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
        },
      );
      assert.equal(bareWeGame.code, 1);
      assert.equal(readDaemonState(runtimeDir), null);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("filters discoverIndependentJumpRoots to active allocated jewel slots only and matches PoE2 small radius (1200)", async () => {
    const ksNode = {
      nodeId: 900,
      name: "Pain Attunement",
      x: 0,
      y: 0,
      isJewelSocket: false,
      isKeystone: true,
      isNotable: false,
      isSmall: false,
      isClassStart: false,
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: 1,
      stats: [],
      neighbors: [],
    };
    const islandNode = {
      ...ksNode,
      nodeId: 21784,
      name: "Pack Encouragement",
      x: 750,
      y: 0,
      isKeystone: false,
      isNotable: true,
    };
    const topology = {
      source: "injected" as const,
      treeVersion: "0_5",
      nodes: new Map([
        [900, ksNode],
        [21784, islandNode],
      ]),
      jewelSockets: [],
      keystones: [ksNode],
      classStartNodeIds: [],
    };
    const fnRaw =
      "Rarity: UNIQUE\nFrom Nothing\nDiamond\nRadius: Small\nPassives in Radius of Pain Attunement can be Allocated\nwithout being connected to your tree";

    const makeWorker = (slots: Array<Record<string, unknown>>) => ({
      slotName: "ztw",
      lastGoodCode: null,
      hasLoadedBuild: true,
      isAlive: () => true,
      engineDir: undefined,
      async call(method: string) {
        if (method === "list_items") {
          return {
            activeItemSetId: "1",
            slots,
            items: [{ id: 1, name: "From Nothing", raw: fnRaw }],
          };
        }
        return {};
      },
      async getEngineDiagnostics() {
        return {};
      },
      async refreshRecovery() {},
      getGeneration: () => 1,
      getRequestCount: () => 0,
      getCaps: () => ({}),
    });

    // Empty slots -> unequipped From Nothing MUST NOT be treated as active!
    const emptyRoots = await discoverIndependentJumpRoots(makeWorker([]), topology, [21784]);
    assert.equal(emptyRoots.size, 0);

    // Inactive jewel slot -> excluded!
    const inactiveRoots = await discoverIndependentJumpRoots(
      makeWorker([{ name: "Jewel 46882", selItemId: 1, nodeId: 46882, inactive: true }]),
      topology,
      [46882, 21784],
    );
    assert.equal(inactiveRoots.size, 0);

    // Unallocated jewel socket -> excluded!
    const unallocSocketRoots = await discoverIndependentJumpRoots(
      makeWorker([{ name: "Jewel 46882", selItemId: 1, nodeId: 46882 }]),
      topology,
      [21784],
    );
    assert.equal(unallocSocketRoots.size, 0);

    // Active, allocated jewel socket -> finds node at distance 750 (inside PoE2 1.0 840 Small radius)!
    const activeRoots = await discoverIndependentJumpRoots(
      makeWorker([{ name: "Jewel 46882", selItemId: 1, nodeId: 46882 }]),
      topology,
      [46882, 21784],
    );
    assert.deepEqual([...activeRoots], [21784]);

    // Custom runtime jewelRadii shrinking Small effectiveOuter to 600 excludes node at distance 750.
    const shrunkRoots = await discoverIndependentJumpRoots(
      makeWorker([{ name: "Jewel 46882", selItemId: 1, nodeId: 46882 }]),
      {
        ...topology,
        jewelRadii: [
          {
            index: 1,
            label: "Small",
            inner: 0,
            outer: 500,
            effectiveInner: 0,
            effectiveOuter: 600,
          },
        ],
        maxJewelRadius: 600,
      },
      [46882, 21784],
    );
    assert.equal(shrunkRoots.size, 0);

    // Custom runtime jewelRadii expanding Small effectiveOuter to 1400 captures a node at distance 1300.
    const farIslandNode = { ...islandNode, nodeId: 21785, x: 1300, y: 0 };
    const expandedRoots = await discoverIndependentJumpRoots(
      makeWorker([{ name: "Jewel 46882", selItemId: 1, nodeId: 46882 }]),
      {
        ...topology,
        nodes: new Map([...topology.nodes, [21785, farIslandNode]]),
        jewelRadii: [
          {
            index: 1,
            label: "Small",
            inner: 0,
            outer: 1400,
            effectiveInner: 0,
            effectiveOuter: 1400,
          },
        ],
        maxJewelRadius: 1400,
      },
      [46882, 21784, 21785],
    );
    assert.deepEqual(
      [...expandedRoots].sort((a, b) => a - b),
      [21784, 21785],
    );

    // Verify parseRadiusTier normalizes whitespace/hyphens and rejects unknown tiers with POE2-INVALID-ARGS.
    assert.equal(parseRadiusTier(undefined), undefined);
    assert.equal(parseRadiusTier("   "), undefined);
    assert.equal(parseRadiusTier("Very Large"), "very_large");
    assert.equal(parseRadiusTier("very-large"), "very_large");
    assert.equal(parseRadiusTier("Ring-Large"), "ring_large");
    assert.throws(
      () => parseRadiusTier("unknown-tier\nwith-newline"),
      (err: unknown) =>
        isRecord(err) &&
        err.code === "POE2-INVALID-ARGS" &&
        typeof err.message === "string" &&
        !err.message.includes("\n"),
    );
  });

  it("routes skills/items/config/spirit/diagnose --node-power/rune rank cleanly on non-main --target ztw", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ztw-daemon-"));
    const server = await startMockDaemon(runtimeDir);
    try {
      const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      const loadRes = await captureCli(["load", SAMPLE_SHARE_CODE, "--target", "ztw"], {
        runtimeDir,
        env,
      });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      const skillsRes = await captureCli(["skills", "--target", "ztw"], { runtimeDir, env });
      assert.equal(skillsRes.code, 0, skillsRes.stdout + skillsRes.stderr);
      assert.ok(skillsRes.stdout.includes("Glacial Bolt"));
      assert.equal(skillsRes.stdout.includes("[ #12]  ("), false);

      const itemsRes = await captureCli(["items", "--target", "ztw"], { runtimeDir, env });
      assert.equal(itemsRes.code, 0, itemsRes.stdout + itemsRes.stderr);
      assert.ok(itemsRes.stdout.includes("[Weapon 1] #1 Spirit Core"));
      assert.ok(itemsRes.stdout.includes("[Gloves] #2 Empyrean Touch"));
      assert.equal(itemsRes.stdout.includes("Old Unused Boots"), false);

      const cfgRes = await captureCli(["config", "--target", "ztw"], { runtimeDir, env });
      assert.equal(cfgRes.code, 0, cfgRes.stdout + cfgRes.stderr);
      assert.ok(cfgRes.stdout.includes("multiplierRage"));
      assert.ok(cfgRes.stdout.includes("conditionReloadedRecently"));

      const spiritRes = await captureCli(["spirit", "--target", "ztw"], { runtimeDir, env });
      assert.equal(spiritRes.code, 0, spiritRes.stdout + spiritRes.stderr);
      assert.ok(spiritRes.stdout.includes("reserved=245/150 (-95 unreserved)"));
      assert.ok(spiritRes.stdout.includes("Current Active Reservations"));
      assert.ok(spiritRes.stdout.includes("Solver Recommendations"));

      const runeBlocked = await captureCli(
        ["rune", "rank", "--target", "ztw", "--slot", "Gloves", "--json"],
        { runtimeDir, env },
      );
      assert.equal(runeBlocked.code, 2, runeBlocked.stdout + runeBlocked.stderr);
      const runeBlockedObj: unknown = JSON.parse(runeBlocked.stdout);
      assert.ok(isRecord(runeBlockedObj));
      assert.equal(runeBlockedObj.code, "RED_TEXT_GATE_REQUIRED");

      const runeRes = await captureCli(
        ["rune", "rank", "--target", "ztw", "--slot", "Gloves", "--autonomous", "--json"],
        { runtimeDir, env },
      );
      assert.equal(runeRes.code, 0, runeRes.stdout + runeRes.stderr);
      const runeObj: unknown = JSON.parse(runeRes.stdout);
      assert.ok(isRecord(runeObj));
      assert.equal(runeObj.evalMode, "live_cow");
      assert.equal(runeObj.replaceableSocketCount, 0);
      assert.deepEqual(runeObj.lockedSockets, ["Kolr's Hunt", "Serle's Triumph"]);

      const diagNp = await captureCli(["diagnose", "--target", "ztw", "--node-power", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(diagNp.code, 0, diagNp.stdout + diagNp.stderr);
      const diagObj: unknown = JSON.parse(diagNp.stdout);
      assert.ok(isRecord(diagObj));
      const diagWarns = Array.isArray(diagObj.warnings) ? diagObj.warnings : [];
      assert.ok(diagWarns.some((w) => typeof w === "string" && w.includes("[RED-TEXT-GATE]")));
    } finally {
      await server.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("chains tsc -b before build-sea.mjs in package.json and keeps SKILL.md rules in budget", () => {
    const cliRoot = path.resolve(import.meta.dirname, "..", "..");
    const pkgRaw: unknown = JSON.parse(fs.readFileSync(path.join(cliRoot, "package.json"), "utf8"));
    assert.ok(isRecord(pkgRaw) && isRecord(pkgRaw.scripts));
    assert.equal(pkgRaw.scripts["build:sea"], "tsc -b && node scripts/build-sea.mjs");

    const skillText = fs.readFileSync(
      path.resolve(cliRoot, "..", "..", "skill", "SKILL.md"),
      "utf8",
    );
    assert.ok(skillText.includes("默认 Markdown 优先"));
    assert.ok(skillText.includes("禁 `;`/`&&` 串烧"));
    assert.ok(skillText.includes("禁整块回读截断文件"));
    assert.ok(skillText.includes("慢命令务必单跑"));
    assert.ok(skillText.includes("instill rank"));
    assert.ok(skillText.includes("diagnose --node-power"));
    assert.ok(skillText.includes("fix-gaps"));
    assert.ok(skillText.includes("pob2 regex waystone --avoid"));
    assert.ok(skillText.includes("Rapid Attacks II"));
    assert.ok(skillText.includes("Lineage Support"));
    assert.ok(skillText.includes("Mageblood"));
    assert.ok(skillText.includes("Runeforged"));
    assert.equal(skillText.includes("跑 1 次真 `--json` 自省键名"), false);

    const refText = fs.readFileSync(
      path.resolve(cliRoot, "..", "..", "skill", "references", "audit-and-whatif.md"),
      "utf8",
    );
    assert.equal(refText.includes("&& pob2"), false);
  });
});
