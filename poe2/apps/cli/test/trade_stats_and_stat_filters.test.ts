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
import { decodeTrade2Shortlink } from "@pob4agents/importers";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import type { HttpTransport } from "@pob4agents/platform";
import { type CliRunOptions, startDaemonServer } from "@pob4agents/pob2-cli";
import { type CliCapture, captureCli as captureCliWith } from "./support/cli.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function captureCli(argv: readonly string[], options: CliRunOptions = {}): Promise<CliCapture> {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", ...(options.env ?? {}) },
    ...options,
  });
}

const UNIQUE_WITH_OPTION_MOD_RAW = [
  "Rarity: UNIQUE",
  "Pale Sovereign's Demand",
  "Diamond",
  "--------",
  "Item Level: 82",
  "Radius: Medium",
  "Grants Moderate Reaper Affinity",
  "Allocates Beef (enchant)",
  "+10 to Intelligence",
].join("\n");

const SAMPLE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="92" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="40415" /></Tree>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  UNIQUE_WITH_OPTION_MOD_RAW,
  "    </Item>",
  '    <ItemSet id="1">',
  '      <Slot name="Jewel 40415" itemId="1" />',
  "    </ItemSet>",
  "  </Items>",
  "</PathOfBuilding2>",
].join("\n");

const SAMPLE_SHARE_CODE = xmlToShareCode(SAMPLE_BUILD_XML);

function writeDualFormMetaFixture(metaDir: string): void {
  fs.mkdirSync(metaDir, { recursive: true });
  const intlItems = {
    result: [
      {
        id: "jewels",
        entries: [
          { type: "Diamond", text: "Diamond" },
          {
            name: "Pale Sovereign's Demand",
            type: "Diamond",
            text: "Pale Sovereign's Demand Diamond",
            flags: { unique: true },
          },
        ],
      },
    ],
  };
  const cnItems = {
    result: [
      {
        id: "jewels",
        entries: [
          { type: "宝钻", text: "宝钻" },
          {
            name: "苍白王谕",
            type: "宝钻",
            text: "苍白王谕 宝钻",
            flags: { unique: true },
          },
        ],
      },
    ],
  };
  const intlLeagues = {
    result: [{ id: "Conquerors of Wraeclast", realm: "poe2", text: "Conquerors of Wraeclast" }],
  };
  const cnLeagues = {
    result: [{ id: "瓦尔克拉斯征服者", realm: "poe2", text: "瓦尔克拉斯征服者" }],
  };
  const intlStats = {
    result: [
      {
        id: "explicit",
        label: "Explicit",
        entries: [
          {
            id: "explicit.stat_3850797892|33",
            text: "Grants Moderate Reaper Affinity",
            type: "explicit",
          },
          {
            id: "explicit.stat_3850797892|22",
            text: "Grants Moderate Thirst Affinity",
            type: "explicit",
          },
          {
            id: "explicit.stat_3299347043",
            text: "+# to maximum Life",
            type: "explicit",
          },
          {
            id: "explicit.stat_587431675",
            text: "#% increased Critical Hit Chance",
            type: "explicit",
          },
          {
            id: "explicit.stat_2375316951",
            text: "#% increased Critical Hit Chance",
            type: "explicit",
          },
        ],
      },
      {
        id: "implicit",
        label: "Implicit",
        entries: [
          {
            id: "implicit.stat_3299347043",
            text: "+# to maximum Life",
            type: "implicit",
          },
        ],
      },
      {
        id: "enchant",
        label: "Enchant",
        entries: [
          {
            id: "enchant.stat_2954116742",
            text: "Allocates #",
            type: "enchant",
            option: {
              options: [{ id: 12345, text: "Beef" }],
            },
          },
        ],
      },
    ],
  };
  const cnStats = {
    result: [
      {
        id: "explicit",
        label: "Explicit",
        entries: [
          {
            id: "explicit.stat_3850797892|33",
            text: "获得 Moderate Reaper Affinity",
            type: "explicit",
          },
          {
            id: "explicit.stat_3299347043",
            text: "+# 最大生命",
            type: "explicit",
          },
        ],
      },
      {
        id: "enchant",
        label: "Enchant",
        entries: [
          {
            id: "enchant.stat_2954116742",
            text: "配置 #",
            type: "enchant",
            option: {
              options: [{ id: 12345, text: "蛮牛" }],
            },
          },
        ],
      },
    ],
  };
  fs.writeFileSync(path.join(metaDir, "intl_items.json"), JSON.stringify(intlItems), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_items.json"), JSON.stringify(cnItems), "utf8");
  fs.writeFileSync(path.join(metaDir, "intl_leagues.json"), JSON.stringify(intlLeagues), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_leagues.json"), JSON.stringify(cnLeagues), "utf8");
  fs.writeFileSync(path.join(metaDir, "intl_stats.json"), JSON.stringify(intlStats), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_stats.json"), JSON.stringify(cnStats), "utf8");
}

function createUniqueOptionModSpawner(): BridgeChildSpawner {
  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    const dispatch = (method: string): Record<string, unknown> => {
      switch (method) {
        case "load_code":
          return { ok: true };
        case "export_code":
          return { code: SAMPLE_SHARE_CODE };
        case "save_xml":
          return { xml: SAMPLE_BUILD_XML };
        case "get_build_info":
          return {
            className: "Witch",
            ascendClassName: "Blood Mage",
            level: 92,
            treeVersion: "1_0",
          };
        case "list_items":
          return {
            activeItemSetId: "1",
            slots: [{ name: "Jewel 40415", selItemId: 1 }],
            items: [
              {
                id: 1,
                name: "Pale Sovereign's Demand, Diamond",
                title: "Pale Sovereign's Demand",
                baseName: "Diamond",
                rarity: "UNIQUE",
                raw: UNIQUE_WITH_OPTION_MOD_RAW,
              },
            ],
          };
        case "red_text_probe":
          return { activeWeaponSet: 1, canUseBonded: false, passives: [] };
        default:
          return { ok: true };
      }
    };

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
            stdout.write(
              `${JSON.stringify({ id: parsed.id, ok: true, result: dispatch(parsed.method) })}\n`,
            );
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
      pid: 99992,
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

describe("CLI trade stats subcommand, --stat-filter wiring, and unique slot option-stat auto-mapping", () => {
  it("supports offline bilingual trade stats search across compound_id and value_option forms", async () => {
    const tmp = makeTempDir("pob2-cli-trade-stats-");
    const metaDir = path.join(tmp, "meta");
    writeDualFormMetaFixture(metaDir);
    try {
      // 1. Compound ID lookup on bundled repo fixtures (offline)
      const repoLookup = await captureCli([
        "trade",
        "stats",
        "Reaper Affinity",
        "--realm",
        "cn",
        "--compound-only",
        "--offline",
        "--json",
        "--fields",
        "realm,source,count,entries",
      ]);
      assert.equal(repoLookup.code, 0, repoLookup.stderr);
      const repoOut = parseJsonObj(repoLookup.stdout);
      assert.equal(repoOut.realm, "cn");
      assert.equal(repoOut.source, "fixture");
      assert.ok(Array.isArray(repoOut.entries) && repoOut.entries.length >= 1);
      const firstRepo = repoOut.entries[0];
      assert.ok(isRecord(firstRepo));
      assert.equal(firstRepo.id, "explicit.stat_3850797892|33");
      assert.equal(firstRepo.filterMode, "compound_id");
      assert.deepEqual(firstRepo.filter, { id: "explicit.stat_3850797892|33" });

      // 2. Nested value_option lookup on custom --meta-dir
      const optLookup = await captureCli([
        "trade",
        "stats",
        "蛮牛",
        "--realm",
        "cn",
        "--type",
        "enchant",
        "--compound-only",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
      ]);
      assert.equal(optLookup.code, 0, optLookup.stderr);
      const optOut = parseJsonObj(optLookup.stdout);
      assert.equal(optOut.count, 1);
      assert.ok(Array.isArray(optOut.entries) && isRecord(optOut.entries[0]));
      assert.equal(optOut.entries[0].id, "enchant.stat_2954116742@12345");
      assert.equal(optOut.entries[0].filterMode, "value_option");
      assert.equal(optOut.entries[0].intlText, "Allocates Beef");
      assert.deepEqual(optOut.entries[0].filter, {
        id: "enchant.stat_2954116742",
        value: { option: 12345 },
      });

      // 3. Rejects invalid --type and empty query without filters
      const badType = await captureCli(["trade", "stats", "life", "--type", "invalid", "--json"]);
      assert.notEqual(badType.code, 0);
      assert.ok(
        badType.stderr.includes("POE2-INVALID-ARGS") ||
          badType.stdout.includes("POE2-INVALID-ARGS"),
      );

      const emptyQuery = await captureCli(["trade", "stats", "--offline", "--json"]);
      assert.notEqual(emptyQuery.code, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports repeatable --stat-filter, --stat-group, and --stat-min-match on trade search and trade link", async () => {
    const tmp = makeTempDir("pob2-cli-stat-filter-");
    const metaDir = path.join(tmp, "meta");
    writeDualFormMetaFixture(metaDir);
    try {
      // 1. Standalone --stat-filter on trade search (compound ID + value.option shorthand + count group)
      const countSearch = await captureCli([
        "trade",
        "search",
        "--stat-filter",
        "explicit.stat_3850797892|33",
        "--stat-filter",
        "enchant.stat_2954116742@12345",
        "--stat-group",
        "count",
        "--stat-min-match",
        "2",
        "--offline",
        "--json",
        "--fields",
        "queryPayload,tradeUrl",
      ]);
      assert.equal(countSearch.code, 0, countSearch.stderr);
      const countOut = parseJsonObj(countSearch.stdout);
      const decodedSearch = decodeTrade2Shortlink(String(countOut.tradeUrl));
      assert.equal(decodedSearch.query.status.option, "securable");
      assert.equal(decodedSearch.query.stats?.[0]?.type, "count");
      assert.equal(decodedSearch.query.stats?.[0]?.value?.min, 2);
      assert.deepEqual(decodedSearch.query.stats?.[0]?.filters, [
        { id: "explicit.stat_3850797892|33" },
        { id: "enchant.stat_2954116742", value: { option: 12345 } },
      ]);

      // 2. Bilingual text --stat-filter combined with --name on trade link (CN realm)
      const cnLink = await captureCli([
        "trade",
        "link",
        "--name",
        "Pale Sovereign's Demand",
        "--stat-filter",
        "获得 Moderate Reaper Affinity",
        "--stat-filter",
        "explicit.stat_3299347043>=80",
        "--realm",
        "cn",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
        "--fields",
        "queryPayload,tradeUrl",
      ]);
      assert.equal(cnLink.code, 0, cnLink.stderr);
      const cnOut = parseJsonObj(cnLink.stdout);
      const decodedLink = decodeTrade2Shortlink(String(cnOut.tradeUrl));
      assert.equal(decodedLink.query.status.option, "securable");
      assert.equal(decodedLink.query.name, "苍白王谕");
      assert.equal(decodedLink.query.stats?.[0]?.type, "and");
      assert.deepEqual(decodedLink.query.stats?.[0]?.filters, [
        { id: "explicit.stat_3850797892|33" },
        { id: "explicit.stat_3299347043", value: { min: 80 } },
      ]);

      // 3. Same-family multi-prefix exact text folds to explicit, while distinct stat_* families fail closed
      const foldedLife = await captureCli([
        "trade",
        "search",
        "--stat-filter",
        "+# to maximum Life",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
        "--fields",
        "tradeUrl",
      ]);
      assert.equal(foldedLife.code, 0, foldedLife.stderr);
      const foldedOut = parseJsonObj(foldedLife.stdout);
      const foldedDecoded = decodeTrade2Shortlink(String(foldedOut.tradeUrl));
      assert.deepEqual(foldedDecoded.query.stats?.[0]?.filters, [
        { id: "explicit.stat_3299347043" },
      ]);

      const ambig = await captureCli([
        "trade",
        "search",
        "--stat-filter",
        "#% increased Critical Hit Chance",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
      ]);
      assert.notEqual(ambig.code, 0);
      const ambigCombined = `${ambig.stdout}\n${ambig.stderr}`;
      assert.ok(ambigCombined.includes("POE2-INVALID-ARGS"));
      assert.ok(ambigCombined.includes("explicit.stat_587431675"));
      assert.ok(ambigCombined.includes("explicit.stat_2375316951"));

      // 4. --stat-min-match without --stat-group count fails closed
      const badMinMatch = await captureCli([
        "trade",
        "link",
        "--stat-filter",
        "explicit.stat_3850797892|33",
        "--stat-min-match",
        "1",
        "--offline",
        "--json",
      ]);
      assert.notEqual(badMinMatch.code, 0);
      assert.ok(
        badMinMatch.stderr.includes("POE2-INVALID-ARGS") ||
          badMinMatch.stdout.includes("POE2-INVALID-ARGS"),
      );

      // 5. Help text exposes trade stats and recommend --currency option
      const helpRes = await captureCli(["help", "trade"]);
      assert.equal(helpRes.code, 0, helpRes.stderr);
      assert.ok(helpRes.stdout.includes("stats"));
      const recHelpRes = await captureCli(["help", "trade", "recommend"]);
      assert.equal(recHelpRes.code, 0, recHelpRes.stderr);
      assert.ok(recHelpRes.stdout.includes("--currency any|exalted|chaos|divine"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("auto-maps exact explicit option stats on equipped unique slots and honors --no-slot-mods", async () => {
    const tmp = makeTempDir("pob2-cli-slot-option-mods-");
    const metaDir = path.join(tmp, "meta");
    writeDualFormMetaFixture(metaDir);
    const spawner = createUniqueOptionModSpawner();
    const factory: BridgeClientFactory = (slotName) =>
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

    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      const loadRes = await captureCli(["load", SAMPLE_SHARE_CODE, "--target", "main", "--json"], {
        runtimeDir: tmp,
        env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp },
      });
      assert.equal(loadRes.code, 0, loadRes.stderr);

      // Default: exact explicit compound mod auto-attached in `and` group (enchant & scalar skipped)
      const withMods = await captureCli(
        [
          "trade",
          "search",
          "--slot",
          "Jewel 40415",
          "--target",
          "main",
          "--realm",
          "cn",
          "--meta-dir",
          metaDir,
          "--offline",
          "--json",
          "--fields",
          "queryPayload,tradeUrl",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp } },
      );
      assert.equal(withMods.code, 0, withMods.stderr);
      const withOut = parseJsonObj(withMods.stdout);
      const withDecoded = decodeTrade2Shortlink(String(withOut.tradeUrl));
      assert.equal(withDecoded.query.status.option, "securable");
      assert.equal(withDecoded.query.name, "苍白王谕");
      assert.equal(withDecoded.query.type, "宝钻");
      assert.equal(withDecoded.query.stats?.length, 1);
      assert.equal(withDecoded.query.stats?.[0]?.type, "and");
      assert.deepEqual(withDecoded.query.stats?.[0]?.filters, [
        { id: "explicit.stat_3850797892|33" },
      ]);

      // With --no-slot-mods on trade link: omits auto-extracted slot mods
      const noMods = await captureCli(
        [
          "trade",
          "link",
          "--slot",
          "Jewel 40415",
          "--target",
          "main",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--no-slot-mods",
          "--offline",
          "--json",
          "--fields",
          "queryPayload,tradeUrl",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp } },
      );
      assert.equal(noMods.code, 0, noMods.stderr);
      const noOut = parseJsonObj(noMods.stdout);
      const noDecoded = decodeTrade2Shortlink(String(noOut.tradeUrl));
      assert.equal(noDecoded.query.status.option, "securable");
      assert.equal(noDecoded.query.name, "Pale Sovereign's Demand");
      assert.deepEqual(noDecoded.query.stats, []);
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("emits explicit partialCatalog notice for offline fixture trade stats and omits it for live/cache sources", async () => {
    const tmp = makeTempDir("pob2-cli-trade-stats-notice-");
    try {
      // 1. Offline bundled fixture snapshot surfaces partialCatalog + warnings + Markdown note
      const offlineJson = await captureCli(
        ["trade", "stats", "最大生命", "--realm", "cn", "--offline", "--json"],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_OFFLINE: "1" } },
      );
      assert.equal(offlineJson.code, 0, offlineJson.stderr);
      const offOut = parseJsonObj(offlineJson.stdout);
      assert.equal(offOut.source, "fixture");
      assert.equal(offOut.partialCatalog, true);
      assert.ok(
        Array.isArray(offOut.warnings) &&
          offOut.warnings.some(
            (w) => typeof w === "string" && w.includes("Offline bundled Trade2 stats snapshot"),
          ),
      );

      const offlineMd = await captureCli(
        ["trade", "stats", "最大生命", "--realm", "cn", "--offline"],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_OFFLINE: "1" } },
      );
      assert.equal(offlineMd.code, 0, offlineMd.stderr);
      assert.ok(offlineMd.stdout.includes("Offline bundled Trade2 stats snapshot"));

      // 2. Live and cached Trade2 metadata do NOT emit partialCatalog or fixture warnings
      const liveTransport: HttpTransport = async (req) => {
        const isCn = req.url.includes("poe.game.qq.com");
        if (req.url.endsWith("/api/trade2/data/leagues")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(
              JSON.stringify({
                result: [{ id: isCn ? "瓦尔克拉斯征服者" : "Conquerors of Wraeclast" }],
              }),
              "utf8",
            ),
          };
        }
        if (req.url.endsWith("/api/trade2/data/items")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(JSON.stringify({ result: [] }), "utf8"),
          };
        }
        if (req.url.endsWith("/api/trade2/data/stats")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(
              JSON.stringify({
                result: [
                  {
                    id: "explicit",
                    label: "Explicit",
                    entries: [
                      {
                        id: "explicit.stat_3299347043",
                        text: isCn ? "# 生命上限" : "+# to maximum Life",
                        type: "explicit",
                      },
                    ],
                  },
                ],
              }),
              "utf8",
            ),
          };
        }
        return {
          status: 404,
          headers: { "content-type": "application/json" },
          body: Buffer.from("{}", "utf8"),
        };
      };

      const onlineOpts = {
        runtimeDir: tmp,
        env: { POB2_RUNTIME_DIR: tmp, POB2_OFFLINE: "0" },
        httpTransport: liveTransport,
      };
      const liveRes = await captureCli(
        ["trade", "stats", "最大生命", "--realm", "cn", "--json"],
        onlineOpts,
      );
      assert.equal(liveRes.code, 0, liveRes.stderr);
      const liveOut = parseJsonObj(liveRes.stdout);
      assert.equal(liveOut.source, "live");
      assert.equal(liveOut.partialCatalog, undefined);
      assert.equal(liveOut.warnings, undefined);
      assert.equal(liveOut.count, 1);

      const cacheRes = await captureCli(
        ["trade", "stats", "最大生命", "--realm", "cn", "--json"],
        onlineOpts,
      );
      assert.equal(cacheRes.code, 0, cacheRes.stderr);
      const cacheOut = parseJsonObj(cacheRes.stdout);
      assert.equal(cacheOut.source, "cache");
      assert.equal(cacheOut.partialCatalog, undefined);
      assert.equal(cacheOut.warnings, undefined);

      const cacheMd = await captureCli(["trade", "stats", "最大生命", "--realm", "cn"], onlineOpts);
      assert.equal(cacheMd.code, 0, cacheMd.stderr);
      assert.equal(cacheMd.stdout.includes("Offline bundled Trade2 stats snapshot"), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
