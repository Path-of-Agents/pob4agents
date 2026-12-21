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
import {
  APP_DIR_NAME,
  isRecord,
  isUnknownArray,
  readOptionalNumber,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
  isValidEngineDir,
  statDrift,
} from "@pob4agents/lua-bridge";
import { extractWeightedBodyFromPobQuery, lockSecurableQuery } from "@pob4agents/market/pure";
import { DaemonManager, startDaemonServer } from "@pob4agents/pob2-cli";
import { DAEMON_RPC_PARAMS } from "@pob4agents/schema";
import { captureCli as captureCliRaw } from "./support/cli.js";

const LIVE_RARE_GEAR_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Item Level: 82
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Entropy Loop
Ruby Ring
Item Level: 80
Implicits: 1
+25% to Fire Resistance
+55 to maximum Life
+18% to Cold Resistance
</Item>
    <Item id="3">Rarity: RARE
Viper Grip
Suede Bracers
Item Level: 80
Implicits: 0
+48 to maximum Life
+22% to Lightning Resistance
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
      <Slot name="Gloves" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

// Build with zero skills and zero stats matching the chosen power stat so TradeQueryGenerator
// returns a non-empty queryTable alongside non-nil errMsg ("Could not generate search, found no mods to search for").
const LIVE_NO_MOD_WEIGHTS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="1" targetVersion="0_1" className="Ranger" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="0" nodes="50459"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1"/>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Plain Loop
Ruby Ring
Item Level: 10
Implicits: 0
+5 to Light Radius
</Item>
    <ItemSet id="1">
      <Slot name="Ring 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

const UPGRADE_RING_TEXT = [
  "Rarity: RARE",
  "Solar Coil",
  "Ruby Ring",
  "Item Level: 82",
  "Implicits: 1",
  "+30% to Fire Resistance",
  "+110 to maximum Life",
  "Adds 14 to 28 Lightning Damage to Attacks",
  "+35% to Cold Resistance",
  "+35% to Lightning Resistance",
].join("\n");

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function makeMockBridgeFactory(
  tmp: string,
  handler: (
    method: string,
    params: Readonly<Record<string, unknown>>,
    reply: (payload: Record<string, unknown>) => void,
  ) => void,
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
            const reqId = parsed.id;
            const reqParams = isRecord(parsed.params) ? parsed.params : {};
            handler(parsed.method, reqParams, (payload) => {
              if (!killed) {
                stdout.write(`${JSON.stringify({ id: reqId, ...payload })}\n`);
              }
            });
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99995,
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

  return (slotName) =>
    new BridgeClient({
      slotName,
      engineDir: tmp,
      runtimeDir: tmp,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock",
        args: [],
        cwd: tmp,
        env: {},
        gameDir: tmp,
        dataRoot: tmp,
        bridgeLua: path.join(tmp, "bridge.lua"),
        runnerLua: path.join(tmp, "runner.lua"),
        backend: "custom-cmd",
      },
      skipVersionProbe: true,
    });
}

async function withMockTrade2Server(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = req.url ?? "";
      if (url.includes("/api/trade2/search/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "qid_ring_1", total: 2, result: ["item_up", "item_down"] }));
        return;
      }
      if (url.includes("/api/trade2/fetch/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: [
              {
                id: "item_up",
                listing: {
                  account: { name: "seller_up" },
                  price: { amount: 15, currency: "exalted" },
                },
                item: {
                  name: "Solar\\|Coil",
                  typeLine: "Ruby Ring",
                  ilvl: 82,
                  corrupted: false,
                  explicitMods: ["+95 to maximum Life", "+35% to Cold Resistance"],
                },
              },
              {
                id: "item_down",
                listing: {
                  account: { name: "seller_down" },
                  price: { amount: 1, currency: "exalted" },
                },
                item: {
                  name: "Rust Loop",
                  typeLine: "Iron Ring",
                  ilvl: 50,
                  corrupted: true,
                  explicitMods: ["+10 to maximum Life"],
                },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Trade2 rare-slot query extraction, timeout passthrough, fail-closed errors & Markdown", () => {
  it("extractWeightedBodyFromPobQuery accepts outer .query and bare inner query while locking securable", () => {
    const bareInner = {
      status: { option: "online" },
      filters: {
        type_filters: {
          filters: { category: { option: "accessory.ring" }, rarity: { option: "nonunique" } },
        },
        equipment_filters: { disabled: false, filters: { rune_sockets: { min: 1 } } },
        misc_filters: { disabled: false, filters: { mirrored: false } },
      },
      stats: [
        {
          type: "weight",
          value: { min: 12.5 },
          filters: [
            { id: "explicit.stat_3299347043", value: { weight: 18.2 } },
            { id: "explicit.stat_1671376347", value: { weight: 9.4 } },
          ],
        },
        { type: "and", filters: [] },
      ],
    };

    const fromBare = extractWeightedBodyFromPobQuery(bareInner, { maxFilters: 10 });
    assert.equal(fromBare.query.status.option, "securable");
    assert.equal(fromBare.query.stats?.[0]?.type, "weight");
    assert.equal(fromBare.query.stats?.[0]?.filters.length, 2);
    assert.equal(fromBare.query.filters?.type_filters?.filters.category?.option, "accessory.ring");
    assert.deepEqual(fromBare.sort, { "statgroup.0": "desc" });

    const fromWrapped = extractWeightedBodyFromPobQuery({ query: bareInner }, { maxFilters: 10 });
    assert.deepEqual(fromWrapped, fromBare);

    assert.throws(
      () => extractWeightedBodyFromPobQuery(JSON.parse('{"__proto__":{"polluted":true}}')),
      /prototype key/i,
    );
  });

  it("validates and forwards bridge_rpc timeoutMs end-to-end into BridgeClient.callRaw", async () => {
    for (const bad of [0, -10, 1.5, 300_001, "1000"]) {
      assert.equal(
        DAEMON_RPC_PARAMS.bridge_rpc.safeParse({ method: "version", timeoutMs: bad }).success,
        false,
        `expected schema to reject timeoutMs=${String(bad)}`,
      );
    }
    assert.equal(
      DAEMON_RPC_PARAMS.bridge_rpc.safeParse({ method: "version", timeoutMs: 120_000 }).success,
      true,
    );

    const tmp = makeTempDir("pob2-bridge-timeout-");
    const manager = new DaemonManager({
      runtimeDir: tmp,
      engineDir: tmp,
      token: "test-token",
      disableGlobalIdle: true,
      bridgeClientFactory: makeMockBridgeFactory(tmp, (method, _params, reply) => {
        if (method === "version") {
          setTimeout(() => reply({ ok: true, result: { pobVersion: "0.26.0" } }), 120);
          return;
        }
        reply({ ok: true, result: { ok: true } });
      }),
    });
    try {
      await assert.rejects(
        () => manager.dispatch("bridge_rpc", { method: "version", timeoutMs: -5 }),
        /Invalid params for daemon RPC action 'bridge_rpc'/,
      );
      await assert.rejects(
        () => manager.dispatch("bridge_rpc", { method: "version", timeoutMs: 300_001 }),
        /Invalid params for daemon RPC action 'bridge_rpc'/,
      );
      // 30ms timeout must fire before the 120ms delayed worker reply (proves timeoutMs was forwarded!).
      await assert.rejects(
        () => manager.dispatch("bridge_rpc", { method: "version", timeoutMs: 30 }),
        /timed out/i,
      );
      // Generous 2000ms timeout succeeds cleanly on the same delayed worker reply.
      const okRes = await manager.dispatch("bridge_rpc", { method: "version", timeoutMs: 2_000 });
      assert.equal(okRes.ok, true);
      assert.ok(isRecord(okRes.result) && okRes.result.pobVersion === "0.26.0");
    } finally {
      await manager.shutdownAll();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("fails closed on trade_generate_query Lua errors instead of emitting silent weights=0 queries", async () => {
    const tmp = makeTempDir("pob2-trade-failclosed-");
    const sampleCode = xmlToShareCode(LIVE_RARE_GEAR_BUILD_XML);
    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
      bridgeClientFactory: makeMockBridgeFactory(tmp, (method, _params, reply) => {
        if (method === "import_code" || method === "load_code") {
          reply({ ok: true, result: { ok: true } });
        } else if (method === "export_code") {
          reply({ ok: true, result: { code: sampleCode } });
        } else if (method === "save_xml") {
          reply({ ok: true, result: { xml: LIVE_RARE_GEAR_BUILD_XML } });
        } else if (method === "get_build_info") {
          reply({
            ok: true,
            result: { className: "Ranger", ascendClassName: "Deadeye", level: 90 },
          });
        } else if (method === "list_items") {
          reply({
            ok: true,
            result: {
              activeItemSetId: "1",
              slots: [{ name: "Ring 1", selItemId: 2 }],
              items: [{ id: 2, name: "Entropy Loop", baseName: "Ruby Ring", rarity: "RARE" }],
            },
          });
        } else if (method === "trade_generate_query") {
          reply({
            ok: false,
            error: {
              message:
                "PoB2 trade query generator failed for slot 'Ring 1': Could not generate search, found no mods to search for",
            },
          });
        } else if (method === "red_text_probe") {
          reply({ ok: true, result: { activeWeaponSet: 1, canUseBonded: false, passives: [] } });
        } else {
          reply({ ok: true, result: { ok: true } });
        }
      }),
    });
    try {
      const cliOpts = {
        runtimeDir: tmp,
        env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" },
      };
      assert.equal((await captureCliRaw(["load", sampleCode, "--json"], cliOpts)).code, 0);

      const linkRes = await captureCliRaw(
        ["trade", "link", "--slot", "Ring 1", "--offline", "--json"],
        cliOpts,
      );
      assert.notEqual(linkRes.code, 0, "trade link must not silently swallow Lua query errors");
      assert.match(linkRes.stdout + linkRes.stderr, /found no mods to search for/i);

      const recRes = await captureCliRaw(
        ["trade", "recommend", "--slot", "Ring 1", "--offline", "--json"],
        cliOpts,
      );
      assert.notEqual(recRes.code, 0, "trade recommend must not silently swallow Lua query errors");
      assert.match(recRes.stdout + recRes.stderr, /found no mods to search for/i);
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports honest evaluated=0 and unverified warning when daemonAvailable=false on L1 trade recommend", async () => {
    await withMockTrade2Server(async (baseUrl) => {
      const noDaemonDir = makeTempDir("pob2-rec-nodaemon-");
      try {
        const env: NodeJS.ProcessEnv = {
          POB2_RUNTIME_DIR: noDaemonDir,
          POB2_NO_CHANGELOG_NOTICE: "1",
          POB2_CN_TRADE_BASE_URL: baseUrl,
          POB2_CN_POESESSID: "LOOPBACK_TEST_TOKEN",
        };
        const noDaemonJson = await captureCliRaw(
          [
            "trade",
            "recommend",
            "--slot",
            "Ring 1",
            "--realm",
            "cn",
            "--league",
            "Standard",
            "--json",
          ],
          { runtimeDir: noDaemonDir, env },
        );
        assert.equal(noDaemonJson.code, 0, noDaemonJson.stderr);
        const parsed = parseJsonObj(noDaemonJson.stdout);
        assert.equal(parsed.tier, "L1");
        assert.equal(parsed.evaluated, 0);
        assert.equal(parsed.upgrades, 0);
        assert.equal(parsed.luaEvaluated, false);
        assert.ok(
          isUnknownArray(parsed.warnings) && parsed.warnings.length >= 1,
          "expected explicit warning when daemonAvailable=false",
        );

        const noDaemonMd = await captureCliRaw(
          ["trade", "recommend", "--slot", "Ring 1", "--realm", "cn", "--league", "Standard"],
          { runtimeDir: noDaemonDir, env },
        );
        assert.equal(noDaemonMd.code, 0, noDaemonMd.stderr);
        assert.match(noDaemonMd.stdout, /Evaluated: 0 \(Lua eval not run\) \| Upgrades: 0/);
        assert.match(noDaemonMd.stdout, /\[warning\]/);
        assert.match(noDaemonMd.stdout, /unverified/);

        // Explicit --target without a running daemon must fail closed rather than silently falling back.
        const explicitTargetRes = await captureCliRaw(
          ["trade", "recommend", "--slot", "Ring 1", "--target", "main", "--offline", "--json"],
          { runtimeDir: noDaemonDir, env },
        );
        assert.notEqual(
          explicitTargetRes.code,
          0,
          "expected explicit --target without running daemon to fail closed",
        );
        assert.match(explicitTargetRes.stdout + explicitTargetRes.stderr, /POE2-DAEMON-ERROR/);
      } finally {
        fs.rmSync(noDaemonDir, { recursive: true, force: true });
      }
    });
  });

  it("renders trade recommend Markdown candidate upgrades, supports --fields, and degrades honestly when trade_eval_items fails", async () => {
    await withMockTrade2Server(async (baseUrl) => {
      const liveDir = makeTempDir("pob2-rec-live-");
      let failEval = false;
      const sampleCode = xmlToShareCode(LIVE_RARE_GEAR_BUILD_XML);
      const daemon = await startDaemonServer({
        runtimeDir: liveDir,
        engineDir: liveDir,
        disableGlobalIdle: true,
        offline: false,
        announceStderr: () => {},
        bridgeClientFactory: makeMockBridgeFactory(liveDir, (method, _params, reply) => {
          if (method === "import_code" || method === "load_code") {
            reply({ ok: true, result: { ok: true } });
          } else if (method === "export_code") {
            reply({ ok: true, result: { code: sampleCode } });
          } else if (method === "save_xml") {
            reply({ ok: true, result: { xml: LIVE_RARE_GEAR_BUILD_XML } });
          } else if (method === "get_build_info") {
            reply({
              ok: true,
              result: { className: "Ranger", ascendClassName: "Deadeye", level: 90 },
            });
          } else if (method === "trade_generate_query") {
            reply({
              ok: true,
              result: {
                stat: "FullDPS",
                equippedItem: "Entropy Loop",
                filters: [
                  { id: "explicit.stat_3299347043", label: "+# to maximum Life", weight: 12 },
                ],
                queryJson: JSON.stringify({
                  query: {
                    status: { option: "securable" },
                    filters: {
                      type_filters: { filters: { category: { option: "accessory.ring" } } },
                    },
                    stats: [
                      {
                        type: "weight",
                        filters: [{ id: "explicit.stat_3299347043", value: { weight: 12 } }],
                      },
                    ],
                  },
                  sort: { "statgroup.0": "desc" },
                }),
              },
            });
          } else if (method === "trade_eval_items") {
            if (failEval) {
              reply({ ok: false, error: { message: "trade_eval_items simulated timeout" } });
              return;
            }
            reply({
              ok: true,
              result: {
                slotName: "Ring 1",
                stat: "FullDPS",
                results: [
                  { id: "item_up", valid: true, scoreDelta: 0.084, dpsPct: 4.2, ehpPct: 3.1 },
                  { id: "item_down", valid: true, scoreDelta: -0.05, dpsPct: -2.0, ehpPct: -4.5 },
                ],
              },
            });
          } else if (method === "red_text_probe") {
            reply({ ok: true, result: { activeWeaponSet: 1, canUseBonded: false, passives: [] } });
          } else {
            reply({ ok: true, result: { ok: true } });
          }
        }),
      });
      try {
        const env: NodeJS.ProcessEnv = {
          POB2_RUNTIME_DIR: liveDir,
          POB2_ENGINE_DIR: liveDir,
          POB2_NO_CHANGELOG_NOTICE: "1",
          POB2_CN_TRADE_BASE_URL: baseUrl,
          POB2_CN_POESESSID: "LOOPBACK_TEST_TOKEN",
        };
        assert.equal(
          (await captureCliRaw(["load", sampleCode, "--json"], { runtimeDir: liveDir, env })).code,
          0,
        );

        const mdRes = await captureCliRaw(
          ["trade", "recommend", "--slot", "Ring 1", "--realm", "cn", "--league", "Standard"],
          { runtimeDir: liveDir, env },
        );
        assert.equal(mdRes.code, 0, mdRes.stderr);
        assert.match(mdRes.stdout, /Evaluated: 2 \| Upgrades: 1/);
        assert.match(
          mdRes.stdout,
          /\| # \| Item \| Price \| DPS Δ \| EHP Δ \| Score Δ \| Status \|/,
        );
        assert.match(
          mdRes.stdout,
          /\| 1 \| Solar\\\\\\\|Coil Ruby Ring \| 15 exalted \| \+4\.2% \| \+3\.1% \| \+0\.084 \| upgrade \|/,
        );

        const fieldsRes = await captureCliRaw(
          [
            "trade",
            "recommend",
            "--slot",
            "Ring 1",
            "--realm",
            "cn",
            "--league",
            "Standard",
            "--json",
            "--fields",
            "evaluated,upgrades,luaEvaluated",
          ],
          { runtimeDir: liveDir, env },
        );
        assert.equal(fieldsRes.code, 0, fieldsRes.stderr);
        assert.deepEqual(parseJsonObj(fieldsRes.stdout), {
          ok: true,
          game: "poe2",
          evaluated: 2,
          upgrades: 1,
          luaEvaluated: true,
        });

        failEval = true;
        const failEvalRes = await captureCliRaw(
          [
            "trade",
            "recommend",
            "--slot",
            "Ring 1",
            "--realm",
            "cn",
            "--league",
            "Standard",
            "--json",
          ],
          { runtimeDir: liveDir, env },
        );
        assert.equal(failEvalRes.code, 0, failEvalRes.stderr);
        const failEvalObj = parseJsonObj(failEvalRes.stdout);
        assert.equal(failEvalObj.evaluated, 0);
        assert.equal(failEvalObj.upgrades, 0);
        assert.equal(failEvalObj.luaEvaluated, false);
        assert.ok(
          isUnknownArray(failEvalObj.warnings) &&
            failEvalObj.warnings.some((w) =>
              String(w).includes("trade_eval_items simulated timeout"),
            ),
          `expected trade_eval_items failure warning, got ${JSON.stringify(failEvalObj.warnings)}`,
        );
      } finally {
        await daemon.stop();
        fs.rmSync(liveDir, { recursive: true, force: true });
      }
    });
  });
});

describe("Live PoB2 engine trade_generate_query & trade_eval_items on rare slots", () => {
  const liveEngineDir = resolveLiveEngineDir();

  it("generates weighted securable queries for Ring 1, Gloves, Weapon 1, surfaces captured_err, and evaluates swaps without build drift", {
    skip:
      liveEngineDir.length === 0
        ? "Set POB2_ENGINE_DIR to run live PoB2 trade kernel tests."
        : false,
  }, async () => {
    const tmpRt = makeTempDir("pob2-live-trade-rare-");
    const client = new BridgeClient({
      slotName: "live-trade-rare",
      engineDir: liveEngineDir,
      runtimeDir: tmpRt,
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? "" : started.error.message);

      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_RARE_GEAR_BUILD_XML), mode: "replace" },
        35_000,
      );
      const statsBefore = await client.call("get_stats", {}, 20_000);
      const baseStats = isRecord(statsBefore.stats) ? statsBefore.stats : {};

      for (const slotName of ["Ring 1", "Gloves", "Weapon 1"] as const) {
        const gen = await client.call("trade_generate_query", { slotName }, 60_000);
        const qJsonStr = readOptionalString(gen, "queryJson") ?? "";
        assert.ok(qJsonStr.length > 0, `expected non-empty queryJson for ${slotName}`);
        const parsed: unknown = JSON.parse(qJsonStr);
        assert.ok(
          isRecord(parsed) && isRecord(parsed.query),
          `expected outer .query wrapper in queryJson for ${slotName}`,
        );
        const rawStats = parsed.query.stats;
        assert.ok(
          Array.isArray(rawStats) && isRecord(rawStats[0]) && rawStats[0].type === "weight",
          `expected weight stat group first for ${slotName}`,
        );
        const rawFilters = rawStats[0].filters;
        assert.ok(
          Array.isArray(rawFilters) && rawFilters.length >= 2,
          `expected >= 2 weighted filters for ${slotName}, got ${Array.isArray(rawFilters) ? rawFilters.length : 0}`,
        );
        const positiveWeights = rawFilters.filter(
          (f) =>
            isRecord(f) &&
            isRecord(f.value) &&
            typeof f.value.weight === "number" &&
            Number.isFinite(f.value.weight) &&
            f.value.weight > 0,
        );
        assert.ok(positiveWeights.length >= 1, `expected positive stat weights for ${slotName}`);
        const rawQueryFilters = parsed.query.filters;
        assert.ok(
          isRecord(rawQueryFilters) && isRecord(rawQueryFilters.type_filters),
          `expected type_filters in query.filters for ${slotName}`,
        );

        const extracted = extractWeightedBodyFromPobQuery(parsed, { maxFilters: 20 });
        const locked = lockSecurableQuery(extracted);
        assert.equal(locked.query.status.option, "securable");
        assert.equal(locked.query.stats?.[0]?.type, "weight");
        assert.ok((locked.query.stats?.[0]?.filters.length ?? 0) >= 2);
        assert.deepEqual(locked.sort, { "statgroup.0": "desc" });
        assert.ok(locked.query.filters?.type_filters?.filters.category?.option);

        const elapsedMs = readOptionalNumber(gen, "elapsedMs") ?? -1;
        assert.ok(elapsedMs >= 0, `expected non-negative elapsedMs for ${slotName}`);
      }

      // Empty slot must reject cleanly rather than returning a silent empty query.
      await assert.rejects(
        () => client.call("trade_generate_query", { slotName: "Ring 2" }, 35_000),
        /no equipped item/i,
      );

      // Live trade_eval_items swaps an upgraded Ruby Ring cleanly and leaves zero stat drift.
      const evalRes = await client.call(
        "trade_eval_items",
        { slotName: "Ring 1", items: [{ id: "up_ring", itemText: UPGRADE_RING_TEXT }] },
        35_000,
      );
      const evalRows = isUnknownArray(evalRes.results) ? evalRes.results : [];
      assert.equal(evalRows.length, 1);
      const firstRow = evalRows[0];
      assert.ok(isRecord(firstRow));
      assert.equal(firstRow.valid, true);
      assert.ok((readOptionalNumber(firstRow, "scoreDelta") ?? 0) > 0);

      const statsAfter = await client.call("get_stats", {}, 20_000);
      const afterStats = isRecord(statsAfter.stats) ? statsAfter.stats : {};
      assert.deepEqual(statDrift(baseStats, afterStats), []);

      // Trigger upstream TradeQueryGenerator `captured_err ~= nil` ("Could not generate search, found no mods to search for")
      // using a zero-poison build with stat="PoisonDPS" and ehpWeight=0.
      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_NO_MOD_WEIGHTS_XML), mode: "replace" },
        35_000,
      );
      await assert.rejects(
        () =>
          client.call(
            "trade_generate_query",
            { slotName: "Ring 1", stat: "PoisonDPS", ehpWeight: 0 },
            35_000,
          ),
        /Could not generate search, found no mods to search for/,
      );
    } finally {
      await client.close();
      fs.rmSync(tmpRt, { recursive: true, force: true });
    }
  });
});
