// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { computeClosedHourTs } from "@pob4agents/importers";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { TabletPlanOutputSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const POE2_XML_CHAOS_CI = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist">
    <PlayerStat stat="CombinedDPS" value="250000" />
    <PlayerStat stat="TotalEHP" value="22000" />
    <PlayerStat stat="Life" value="1" />
    <PlayerStat stat="EnergyShield" value="4800" />
    <PlayerStat stat="FireResist" value="75" />
    <PlayerStat stat="ColdResist" value="75" />
    <PlayerStat stat="LightningResist" value="75" />
    <PlayerStat stat="ChaosResist" value="100" />
    <PlayerStat stat="Str" value="60" />
    <PlayerStat stat="Dex" value="80" />
    <PlayerStat stat="Int" value="220" />
  </Build>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

const RARE_HELMET_RAW = `Item Class: Helmets
Rarity: Rare
Blight Crown
Kamasan Tiara
Sockets: S
--------
Energy Shield: 280
--------
Item Level: 82
--------
+95 to maximum Energy Shield
+42% to Fire Resistance
+30 to Intelligence
`;

interface Wave4MockState {
  xml: string;
  lang: string;
  setLocaleCalls: string[];
}

function parseJsonUnknown(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed = parseJsonUnknown(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const META_DIVINE = "Metadata/Items/Currency/CurrencyModValues";
const META_EXALTED = "Metadata/Items/Currency/CurrencyAddModToRare";
const META_CHAOS = "Metadata/Items/Currency/CurrencyRerollRare";

function seedCachedCxSnapshot(cacheDir: string, divineExRatio = 240, chaosExRatio = 12): number {
  const hourTs = computeClosedHourTs();
  const cxDir = path.join(cacheDir, "cx");
  fs.mkdirSync(cxDir, { recursive: true });
  const payload = {
    next_change_id: hourTs + 3600,
    markets: [
      {
        league: "Standard",
        market_id: `${META_DIVINE}|${META_EXALTED}`,
        volume_traded: { [META_DIVINE]: 120, [META_EXALTED]: 120 * divineExRatio },
        lowest_ratio: { [META_DIVINE]: 1, [META_EXALTED]: divineExRatio },
        highest_ratio: { [META_DIVINE]: 1, [META_EXALTED]: divineExRatio },
      },
      {
        league: "Standard",
        market_id: `${META_CHAOS}|${META_EXALTED}`,
        volume_traded: { [META_CHAOS]: 500, [META_EXALTED]: 500 * chaosExRatio },
        lowest_ratio: { [META_CHAOS]: 1, [META_EXALTED]: chaosExRatio },
        highest_ratio: { [META_CHAOS]: 1, [META_EXALTED]: chaosExRatio },
      },
    ],
  };
  const filePath = path.join(cxDir, `cx_poe2_${hourTs}.json.gz`);
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8")));
  return hourTs;
}

function createMockEngineDir(rootDir: string, armourRatio = 10): string {
  const engineDir = path.join(rootDir, "mock_engine");
  fs.mkdirSync(path.join(engineDir, "PoE2", "Data"), { recursive: true });
  fs.mkdirSync(path.join(engineDir, "PoE2", "Modules"), { recursive: true });
  fs.mkdirSync(path.join(engineDir, "PoE2", "TreeData", "0_5"), { recursive: true });
  fs.writeFileSync(path.join(engineDir, "PoE2", "Launch.lua"), "-- mock PoB2 launch\n", "utf8");
  fs.writeFileSync(
    path.join(engineDir, "PoE2", "Modules", "Data.lua"),
    [
      "data.misc = {",
      `  ArmourRatio = ${armourRatio},`,
      "  AccuracyPerDexBase = 6,",
      "  AccuracyFalloffStart = 20,",
      "  AccuracyFalloffEnd = 90,",
      "}",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(engineDir, "PoE2", "Data", "Misc.lua"),
    [
      "data.misc = {",
      "  BasePercentDamageDeflected = 40,",
      "  base_critical_hit_damage_bonus = 100,",
      '  ["object_inherent_base_maximum_block_%_from_ot"] = 50,',
      "  can_evade_spells = 1,",
      "  DefaultMaxEvadeChancePercent = 95,",
      "  BaseShieldRegenCooldownTimeMs = 4000,",
      "  BasePoisonDuration = 2,",
      "  BaseIgniteDuration = 4,",
      "  BaseShockDuration = 8,",
      "  PlayerAilmentThresholdLifeFactor = 0.5,",
      "  CullingStrikeNormalThreshold = 35,",
      "  CullingStrikeUniqueThreshold = 5,",
      "  EffectiveMaxDamageForLeech = 40000,",
      "  dodge_roll_sprint_minimum_time_ms = 100,",
      "  AtlasPassiveRespecCost = 5000,",
      "  max_endurance_charges = 3,",
      "  max_frenzy_charges = 3,",
      "  max_power_charges = 3,",
      "}",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(engineDir, "PoE2", "TreeData", "0_5", "tree.lua"),
    'return { classes = { { name = "Witch", integerId = 1 }, { name = "Ranger", integerId = 2 }, { name = "Warrior", integerId = 6 }, { name = "Sorceress", integerId = 7 }, { name = "Huntress", integerId = 8 }, { name = "Mercenary", integerId = 9 }, { name = "Monk", integerId = 10 }, { name = "Druid", integerId = 11 } } }\n',
    "utf8",
  );
  return engineDir;
}

function dispatchWave4MockRpc(
  st: Wave4MockState,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (method === "version") {
    return {
      pobVersion: "0.5.5",
      dataVersion: "0.5.5",
      bridge: "2.0.0",
      caps: { localeSwitch: true, cowSnapshot: true, directCalc: true, clearDerivedCache: true },
    };
  }
  if (method === "set_locale") {
    const lang = typeof params.lang === "string" ? params.lang : "zh-CN";
    st.lang = lang;
    st.setLocaleCalls.push(lang);
    return { ok: true, lang, translate: lang !== "en" };
  }
  if (method === "import_code" || method === "load_xml") {
    if (typeof params.xml === "string") {
      st.xml = params.xml;
    }
    return { ok: true, level: 92, className: "Witch", ascendClassName: "Infernalist" };
  }
  if (method === "export_code") {
    return { code: xmlToShareCode(st.xml) };
  }
  if (method === "get_build_info" || method === "get_build_header") {
    return {
      level: 92,
      className: "Witch",
      ascendClassName: "Infernalist",
      mainSocketGroup: 1,
      treeVersion: "0_5",
    };
  }
  if (method === "get_stats") {
    return {
      stats: {
        CombinedDPS: 250000,
        TotalEHP: 22000,
        Life: 1,
        EnergyShield: 4800,
        Spirit: 180,
        SpiritUnreserved: 20,
        FireResist: 75,
        FireResistOverCap: 12,
        ColdResist: 75,
        ColdResistOverCap: 10,
        LightningResist: 75,
        LightningResistOverCap: 5,
        ChaosResist: 100,
        ChaosResistOverCap: 0,
        FireResistMax: 75,
        ColdResistMax: 75,
        LightningResistMax: 75,
        ChaosResistMax: 75,
        Str: 60,
        Dex: 80,
        Int: 220,
        PhysicalDamageShare: 0.05,
        LightningDamageShare: 0.95,
      },
    };
  }
  if (method === "get_sidebar") {
    return { CombinedDPS: 250000, TotalEHP: 22000 };
  }
  if (method === "list_items") {
    return {
      slots: [{ name: "Helmet", selItemId: 1, itemId: 1 }],
      items: [
        {
          id: 1,
          slot: "Helmet",
          name: "Blight Crown",
          baseName: "Kamasan Tiara",
          rarity: "RARE",
          energyShield: 280,
          raw: RARE_HELMET_RAW,
        },
      ],
    };
  }
  if (method === "list_skills") {
    return {
      activeGroup: 1,
      groups: [
        {
          index: 1,
          enabled: true,
          label: "Spark",
          gems: [
            {
              index: 1,
              name: "Spark",
              level: 20,
              quality: 20,
              enabled: true,
              tags: ["Spell", "Lightning", "Projectile"],
            },
          ],
        },
      ],
    };
  }
  if (method === "list_config") {
    return { inputs: {}, customMods: "" };
  }
  if (method === "get_tree_state") {
    return {
      classId: 5,
      className: "Witch",
      ascendClassName: "Infernalist",
      allocatedNodes: [100, 101, 102],
      allocatedCount: 3,
      jewelSockets: [{ nodeId: 200, name: "Jewel Socket" }],
    };
  }
  if (method === "get_weapon_set_state") {
    return { activeWeaponSet: 1, weaponSet1Points: 0, weaponSet2Points: 0 };
  }
  if (method === "get_engine_diagnostics") {
    return { ok: true, unparsedMods: [], warnings: [] };
  }
  if (method === "deep_audit_probe") {
    return { unparsedMods: [], lineageSupports: [], vaalLimbs: [] };
  }
  if (method === "eval_honest_dehydration") {
    return { flagged: false, inflatedStats: [], notes: [] };
  }
  if (method === "compute_grad_build") {
    return {
      weights: {
        EnergyShield: { relDpsPerUnit: 0, relEhpPerUnit: 0.0025 },
        FireResist: { relDpsPerUnit: 0, relEhpPerUnit: 0.0012 },
        Int: { relDpsPerUnit: 0.0015, relEhpPerUnit: 0.0004 },
        LightningDamage: { relDpsPerUnit: 0.004, relEhpPerUnit: 0 },
      },
    };
  }
  if (method === "agent_probe_build") {
    return {
      loadBearingGear: [
        {
          slot: "Helmet",
          resistDeficits: {
            Fire: { beforeSlack: 12, afterSlack: -30, lost: 42 },
          },
          attributeDeficits: { Int: 30 },
        },
      ],
      resistSlack: { fire: 12, cold: 10, lightning: 5, chaos: 0 },
    };
  }
  if (method === "jewel_radar" || method === "probe_jewel_sockets") {
    return {
      ok: true,
      sockets: [{ nodeId: 200, anchorName: "Mind Over Matter" }],
      candidates: [
        {
          jewelFamily: "From Nothing",
          uniqueName: "From Nothing",
          baseType: "Diamond",
          socketNodeId: 200,
          anchorName: "Mind Over Matter",
          score: 88,
          tradeDescriptor: {
            jewelFamily: "From Nothing",
            uniqueName: "From Nothing",
            baseType: "Diamond",
            socketNodeId: 200,
            anchorName: "Mind Over Matter",
            statFilters: [{ id: "explicit.stat_2422708892", value: { option: 12345 } }],
          },
        },
      ],
    };
  }
  return { ok: true };
}

function createWave4MockFactory(
  runtimeDir: string,
  sharedState: Wave4MockState,
): BridgeClientFactory {
  const spawner: BridgeChildSpawner = () => {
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
            const p = isRecord(parsed.params) ? parsed.params : {};
            const result = dispatchWave4MockRpc(sharedState, parsed.method, p);
            stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.5.5", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 98765,
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      kill(): boolean {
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

  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock-luajit",
        args: [],
        cwd: runtimeDir,
        env: {},
        gameDir: runtimeDir,
        dataRoot: runtimeDir,
        bridgeLua: path.join(runtimeDir, "bridge.lua"),
        runnerLua: path.join(runtimeDir, "runner.lua"),
        backend: "custom-cmd",
      },
    });
}

async function verifyDaemonSlotLangAndShopping(
  runtimeDir: string,
  baseEnv: NodeJS.ProcessEnv,
  sharedState: Wave4MockState,
): Promise<void> {
  const shareCode = xmlToShareCode(POE2_XML_CHAOS_CI);
  const loadRes = await captureCli(["load", shareCode, "--json"], { runtimeDir, env: baseEnv });
  assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);
  assert.equal(parseJsonObj(loadRes.stdout).target, "boss");

  const sumRes = await captureCli(["summary", "--json"], { runtimeDir, env: baseEnv });
  assert.equal(sumRes.code, 0, sumRes.stdout + sumRes.stderr);
  const sumObj = parseJsonObj(sumRes.stdout);
  assert.equal(sumObj.ok, true);
  assert.ok(isRecord(sumObj.build) && sumObj.build.level === 92);

  const mainUnloaded = await captureCli(["summary", "--target", "main", "--json"], {
    runtimeDir,
    env: baseEnv,
  });
  assert.equal(mainUnloaded.code, 1);
  assert.match(mainUnloaded.stdout, /POE2-NO-BUILD/);

  const langRes = await captureCli(["lang", "en", "--json"], { runtimeDir, env: baseEnv });
  assert.equal(langRes.code, 0, langRes.stdout + langRes.stderr);
  const langObj = parseJsonObj(langRes.stdout);
  assert.equal(langObj.lang, "en");
  assert.equal(langObj.daemonSwitched, true);
  assert.ok(sharedState.setLocaleCalls.includes("en"));

  const shopRes = await captureCli(["trade", "shopping-list", "--offline", "--json"], {
    runtimeDir,
    env: baseEnv,
  });
  assert.equal(shopRes.code, 0, shopRes.stdout + shopRes.stderr);
  const shopObj = parseJsonObj(shopRes.stdout);
  assert.equal(shopObj.ok, true);
  assert.equal(shopObj.searchApiCalls, 0);
  assert.ok(Array.isArray(shopObj.items) && shopObj.items.length > 0);
  const helmSlot = shopObj.items.find((s) => isRecord(s) && s.slot === "Helmet");
  assert.ok(isRecord(helmSlot), "Expected Helmet slot entry in shopping-list");
  assert.ok(
    Array.isArray(helmSlot.loadBearingTags) && helmSlot.loadBearingTags.length > 0,
    `Expected non-empty loadBearingTags, got: ${JSON.stringify(helmSlot.loadBearingTags)}`,
  );

  const appRes = await captureCli(["trade", "appraise", "--offline", "--json"], {
    runtimeDir,
    env: baseEnv,
  });
  assert.equal(appRes.code, 0, appRes.stdout + appRes.stderr);
  const appObj = parseJsonObj(appRes.stdout);
  assert.equal(appObj.ok, true);
  assert.equal(appObj.searchApiCalls, 0);
}

async function verifyDaemonTabletJewelAndGround(
  tmpDir: string,
  runtimeDir: string,
  baseEnv: NodeJS.ProcessEnv,
): Promise<void> {
  const tabRes = await captureCli(
    [
      "tablet",
      "plan",
      "--strategy",
      "ritual",
      "--slots",
      "4",
      "--unique-map",
      "--tower",
      "--offline",
      "--json",
    ],
    { runtimeDir, env: baseEnv },
  );
  assert.equal(tabRes.code, 0, tabRes.stdout + tabRes.stderr);
  const parsedTab = TabletPlanOutputSchema.parse(parseJsonUnknown(tabRes.stdout));
  assert.equal(parsedTab.unlockedSlots, 4);
  assert.ok((parsedTab.mapHints?.length ?? 0) >= 1);
  assert.ok(Array.isArray(parsedTab.buildWarnings));

  const gpRes = await captureCli(
    [
      "tablet",
      "plan",
      "--strategy",
      "boss",
      "--unique",
      "The Grand Project",
      "--unique-map",
      "--offline",
      "--json",
    ],
    { runtimeDir, env: baseEnv },
  );
  assert.equal(gpRes.code, 0, gpRes.stdout + gpRes.stderr);
  const parsedGp = TabletPlanOutputSchema.parse(parseJsonUnknown(gpRes.stdout));
  assert.equal(parsedGp.minUsesApplied, 1);
  assert.ok((parsedGp.mapHints?.length ?? 0) >= 2);

  const citadelRes = await captureCli(
    ["tablet", "plan", "--strategy", "boss", "--citadel", "--offline", "--json"],
    { runtimeDir, env: baseEnv },
  );
  assert.equal(citadelRes.code, 1);
  assert.match(citadelRes.stdout, /POE2-INVALID-ARGS/);

  const jrRes = await captureCli(
    [
      "tree",
      "jewel-radar",
      "--trade",
      "--realm",
      "cn",
      "--league",
      "Standard",
      "--offline",
      "--json",
    ],
    { runtimeDir, env: baseEnv },
  );
  assert.equal(jrRes.code, 0, jrRes.stdout + jrRes.stderr);
  const jrObj = parseJsonObj(jrRes.stdout);
  assert.equal(jrObj.ok, true);
  assert.ok(isRecord(jrObj.trade), "Expected trade attachment on tree jewel-radar --trade");
  assert.equal(jrObj.trade.statusOption, "securable");
  assert.equal(jrObj.trade.realm, "cn");
  assert.equal(jrObj.trade.league, "Standard");

  const verifyRes = await captureCli(["ground", "--verify", "--json"], {
    runtimeDir,
    env: baseEnv,
  });
  assert.equal(verifyRes.code, 0, verifyRes.stdout + verifyRes.stderr);
  const verifyObj = parseJsonObj(verifyRes.stdout);
  assert.equal(verifyObj.ok, true);
  assert.equal(verifyObj.daemonProbed, true);
  assert.equal(verifyObj.probeMode, "daemon+engine_fs");
  assert.ok(Number(verifyObj.totalCards) > 0);
  assert.ok(Number(verifyObj.verifiedCount) > 0);

  const driftedEngineDir = createMockEngineDir(path.join(tmpDir, "drifted"), 12);
  const driftedVerify = await captureCli(
    ["ground", "armour", "--verify", "--engine-dir", driftedEngineDir, "--json"],
    { runtimeDir, env: baseEnv },
  );
  assert.equal(driftedVerify.code, 1, driftedVerify.stdout + driftedVerify.stderr);
  assert.ok(Number(parseJsonObj(driftedVerify.stdout).needsReviewCount) >= 1);

  const driftRes = await captureCli(["ground", "armour", "--patch", "1.0", "--json"], {
    runtimeDir,
    env: baseEnv,
  });
  assert.equal(driftRes.code, 0, driftRes.stdout + driftRes.stderr);
  assert.equal(parseJsonObj(driftRes.stdout).activeEnginePatch, "1.0");
}

describe("Wave 4 CLI Wiring — Live CX, Build Context, Jewel Trade, Tablet/Relic, Ground Verify, Slot/Lang & Cookie UX", () => {
  it("wires resolveCxPriceBook hourly cache and offline_baseline fallback across trade & craft M2/M3", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-w4-cx-"));
    try {
      const cacheWithCx = path.join(tmpDir, "cache-live");
      const cacheEmpty = path.join(tmpDir, "cache-empty");
      fs.mkdirSync(cacheEmpty, { recursive: true });
      seedCachedCxSnapshot(cacheWithCx, 240, 12);

      const buildFile = path.join(tmpDir, "shopping_build.json");
      fs.writeFileSync(
        buildFile,
        JSON.stringify({
          items: [
            {
              slot: "Helmet",
              name: "Blight Crown",
              baseName: "Kamasan Tiara",
              rarity: "RARE",
              raw: RARE_HELMET_RAW,
            },
          ],
          gems: [],
          gradients: { maximum_energy_shield: 12.5 },
        }),
        "utf8",
      );

      const liveEnv: NodeJS.ProcessEnv = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_CACHE_DIR: cacheWithCx,
      };
      const emptyEnv: NodeJS.ProcessEnv = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_CACHE_DIR: cacheEmpty,
      };

      const shopLive = await captureCli(
        [
          "trade",
          "shopping-list",
          "--build-file",
          buildFile,
          "--league",
          "Standard",
          "--offline",
          "--json",
        ],
        { env: liveEnv },
      );
      assert.equal(shopLive.code, 0, shopLive.stdout + shopLive.stderr);
      const shopLiveObj = parseJsonObj(shopLive.stdout);
      assert.equal(shopLiveObj.economyBasis, "intl_cx_live");

      const shopFallback = await captureCli(
        [
          "trade",
          "shopping-list",
          "--build-file",
          buildFile,
          "--league",
          "Standard",
          "--offline",
          "--json",
        ],
        { env: emptyEnv },
      );
      assert.equal(shopFallback.code, 0, shopFallback.stdout + shopFallback.stderr);
      const shopFallbackObj = parseJsonObj(shopFallback.stdout);
      assert.equal(shopFallbackObj.economyBasis, "offline_baseline");

      const searchLive = await captureCli(
        [
          "trade",
          "search",
          "--type",
          "Kamasan Tiara",
          "--league",
          "Standard",
          "--offline",
          "--json",
        ],
        { env: liveEnv },
      );
      assert.equal(searchLive.code, 0, searchLive.stdout + searchLive.stderr);
      const searchObj = parseJsonObj(searchLive.stdout);
      assert.match(String(searchObj.cxSource ?? ""), /ggg_cx_api/);

      const bvcLive = await captureCli(
        [
          "craft",
          "buy-vs-craft",
          "--base",
          "Kamasan Tiara",
          "--ilvl",
          "82",
          "--want",
          "maximum_energy_shield",
          "--league",
          "Standard",
          "--sims",
          "20",
          "--offline",
          "--json",
        ],
        { env: liveEnv },
      );
      assert.equal(bvcLive.code, 0, bvcLive.stdout + bvcLive.stderr);
      const bvcObj = parseJsonObj(bvcLive.stdout);
      assert.match(String(bvcObj.cxSource ?? ""), /ggg_cx_api/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("wires POB2_SLOT, lang live-switch, shopping-list full daemon buildContext, tablet plan auto-build, jewel-radar --trade, and ground --verify", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-w4-daemon-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    const engineDir = createMockEngineDir(tmpDir);
    const sharedState: Wave4MockState = {
      xml: POE2_XML_CHAOS_CI,
      lang: "zh-CN",
      setLocaleCalls: [],
    };

    const daemon = await startDaemonServer({
      runtimeDir,
      engineDir,
      host: "127.0.0.1",
      port: 0,
      disableGlobalIdle: true,
      offline: true,
      bridgeClientFactory: createWave4MockFactory(runtimeDir, sharedState),
    });

    const baseEnv: NodeJS.ProcessEnv = {
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: engineDir,
      POB2_SLOT: "boss",
    };

    try {
      await verifyDaemonSlotLangAndShopping(runtimeDir, baseEnv, sharedState);
      await verifyDaemonTabletJewelAndGround(tmpDir, runtimeDir, baseEnv);
    } finally {
      await daemon.stop().catch(() => {});
    }

    // 6. When daemon is STOPPED, pob2 lang succeeds cleanly without auto-starting daemon
    const stoppedLang = await captureCli(["lang", "zh-CN", "--json"], {
      runtimeDir,
      env: baseEnv,
    });
    assert.equal(stoppedLang.code, 0, stoppedLang.stdout + stoppedLang.stderr);
    const stoppedLangObj = parseJsonObj(stoppedLang.stdout);
    assert.equal(stoppedLangObj.lang, "zh-CN");
    assert.equal(stoppedLangObj.daemonSwitched, false);
    assert.equal(fs.existsSync(path.join(runtimeDir, "daemon_poe2.json")), false);

    // 7. tablet plan --build <xml> offline mode
    const xmlFile = path.join(tmpDir, "ci_build.xml");
    fs.writeFileSync(xmlFile, POE2_XML_CHAOS_CI, "utf8");
    const xmlTabRes = await captureCli(
      [
        "tablet",
        "plan",
        "--strategy",
        "breach",
        "--slots",
        "5",
        "--build",
        xmlFile,
        "--offline",
        "--json",
      ],
      { runtimeDir, env: baseEnv },
    );
    assert.equal(xmlTabRes.code, 0, xmlTabRes.stdout + xmlTabRes.stderr);
    const xmlTabObj = TabletPlanOutputSchema.parse(parseJsonUnknown(xmlTabRes.stdout));
    assert.equal(xmlTabObj.unlockedSlots, 5);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("wires relic plan tri-realm securable shortlinks (#24) and clean-temp ground --verify smoke (#38)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-w4-relic-"));
    try {
      const relicRes = await captureCli([
        "relic",
        "plan",
        "--realm",
        "cn",
        "--league",
        "Standard",
        "--shape",
        "urn_1x2",
        "--stat",
        "explicit.stat_123>=5",
        "--budget",
        "50",
        "--currency",
        "exalted",
        "--json",
      ]);
      assert.equal(relicRes.code, 0, relicRes.stdout + relicRes.stderr);
      const relicObj = parseJsonObj(relicRes.stdout);
      assert.equal(relicObj.ok, true);
      assert.equal(relicObj.bestScore, 965);
      assert.equal(relicObj.nodesExplored, 630442);
      assert.equal(relicObj.realm, "cn");
      assert.match(
        String(relicObj.tradeUrl ?? ""),
        /^https:\/\/poe\.game\.qq\.com\/trade2\/search\/poe2\//,
      );
      const qp = isRecord(relicObj.queryPayload) ? relicObj.queryPayload : {};
      const q = isRecord(qp.query) ? qp.query : {};
      const st = isRecord(q.status) ? q.status : {};
      assert.equal(st.option, "securable");

      // Clean-temp-dir SEA smoke: ground --verify without engine or daemon must exit 0 cleanly
      const emptyRuntime = path.join(tmpDir, "empty-rt");
      const emptyEngine = path.join(tmpDir, "empty-eng");
      fs.mkdirSync(emptyRuntime, { recursive: true });
      const cleanVerify = await captureCli(["ground", "--verify", "--json"], {
        runtimeDir: emptyRuntime,
        env: {
          POB2_NO_CHANGELOG_NOTICE: "1",
          POB2_RUNTIME_DIR: emptyRuntime,
          POB2_ENGINE_DIR: emptyEngine,
        },
      });
      assert.equal(cleanVerify.code, 0, cleanVerify.stdout + cleanVerify.stderr);
      const cvObj = parseJsonObj(cleanVerify.stdout);
      assert.equal(cvObj.ok, true);
      assert.equal(cvObj.probeMode, "offline_unprobed");
      assert.ok(Number(cvObj.totalCards) > 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces Owner Ruling IV: explicit 1-line warning on expired configured cookie (0 echo) and 0 expiry warning when unconfigured", async () => {
    const secretCookie = "Wave4SuperSecretCnCookie888";
    const server = http.createServer((req, res) => {
      const echoed = String(req.headers.cookie ?? "");
      res.writeHead(401, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ error: { code: 8, message: `Invalid session ${echoed}` } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");

    const tmpCookieDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-w4-cookie-"));
    const baseLoopbackEnv: NodeJS.ProcessEnv = {
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_CACHE_DIR: path.join(tmpCookieDir, "cache"),
      POB2_CN_TRADE_BASE_URL: `http://127.0.0.1:${addr.port}`,
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
    };

    try {
      // Case A: Configured cookie expired -> explicit 1-line warning in BOTH JSON & Markdown, ZERO echo
      const jsonExpired = await captureCli(
        [
          "trade",
          "search",
          "--type",
          "Kamasan Tiara",
          "--realm",
          "cn",
          "--league",
          "Standard",
          "--json",
        ],
        { env: { ...baseLoopbackEnv, POB2_CN_POESESSID: secretCookie } },
      );
      assert.equal(jsonExpired.code, 0, jsonExpired.stdout + jsonExpired.stderr);
      assert.ok(!jsonExpired.stdout.includes(secretCookie));
      assert.ok(!jsonExpired.stderr.includes(secretCookie));
      const expObj = parseJsonObj(jsonExpired.stdout);
      assert.equal(expObj.degradedReason, "cn_session_expired");
      assert.ok(Array.isArray(expObj.warnings));
      assert.ok(
        expObj.warnings.some((w) => typeof w === "string" && /POB2_CN_POESESSID/i.test(w)),
        `Expected explicit POB2_CN_POESESSID expiry warning, got: ${JSON.stringify(expObj.warnings)}`,
      );

      const mdExpired = await captureCli(
        ["trade", "search", "--type", "Kamasan Tiara", "--realm", "cn", "--league", "Standard"],
        { env: { ...baseLoopbackEnv, POB2_CN_POESESSID: secretCookie } },
      );
      assert.equal(mdExpired.code, 0, mdExpired.stdout + mdExpired.stderr);
      assert.ok(!mdExpired.stdout.includes(secretCookie));
      assert.match(mdExpired.stdout, /POB2_CN_POESESSID/i);

      // Case B: Unconfigured cookie -> ZERO cookie-expired warning
      const jsonUnconfigured = await captureCli(
        [
          "trade",
          "search",
          "--type",
          "Kamasan Tiara",
          "--realm",
          "cn",
          "--league",
          "Standard",
          "--json",
        ],
        { env: baseLoopbackEnv },
      );
      assert.equal(jsonUnconfigured.code, 0, jsonUnconfigured.stdout + jsonUnconfigured.stderr);
      const uncfgObj = parseJsonObj(jsonUnconfigured.stdout);
      assert.equal(uncfgObj.degradedReason, "missing_cookie");
      const uncfgWarnings = Array.isArray(uncfgObj.warnings) ? uncfgObj.warnings : [];
      assert.equal(
        uncfgWarnings.some((w) => typeof w === "string" && /expired|失效/i.test(w)),
        false,
        `Unconfigured cookie must NOT emit expiry warning: ${JSON.stringify(uncfgWarnings)}`,
      );

      // Refusal guards on tree jewel-radar --trade: zero --status, zero --poesessid
      const badStatus = await captureCli([
        "tree",
        "jewel-radar",
        "--trade",
        "--status",
        "online",
        "--json",
      ]);
      assert.equal(badStatus.code, 1);

      const badCookie = await captureCli([
        "tree",
        "jewel-radar",
        "--trade",
        "--poesessid",
        "leak",
        "--json",
      ]);
      assert.equal(badCookie.code, 1);
      assert.match(badCookie.stdout, /POE2-COOKIE-LEAK-BLOCK/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpCookieDir, { recursive: true, force: true });
    }
  });
});
