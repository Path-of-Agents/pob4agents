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

const PALE_SOVEREIGN_RAW = [
  "Rarity: UNIQUE",
  "Pale Sovereign's Demand",
  "Diamond",
  "--------",
  "Item Level: 82",
  "Radius: Medium",
  "+10 to Intelligence",
].join("\n");

const SAMPLE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="92" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="40415" /></Tree>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  PALE_SOVEREIGN_RAW,
  "    </Item>",
  '    <Item id="2">',
  "Rarity: RARE",
  "Entropy Band",
  "Ruby Ring",
  "+60 to maximum Life",
  "    </Item>",
  '    <ItemSet id="1">',
  '      <Slot name="Jewel 40415" itemId="1" />',
  '      <Slot name="Ring 1" itemId="2" />',
  "    </ItemSet>",
  "  </Items>",
  "</PathOfBuilding2>",
].join("\n");

const SAMPLE_SHARE_CODE = xmlToShareCode(SAMPLE_BUILD_XML);

function writeRealmMetaFixture(metaDir: string): void {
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
  fs.writeFileSync(path.join(metaDir, "intl_items.json"), JSON.stringify(intlItems), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_items.json"), JSON.stringify(cnItems), "utf8");
  fs.writeFileSync(path.join(metaDir, "intl_leagues.json"), JSON.stringify(intlLeagues), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_leagues.json"), JSON.stringify(cnLeagues), "utf8");
  fs.writeFileSync(path.join(metaDir, "intl_stats.json"), '{"result":[]}', "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_stats.json"), '{"result":[]}', "utf8");
}

function createSlotMockSpawner(record: { tradeGenCalls: number }): BridgeChildSpawner {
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
            slots: [
              { name: "Jewel 40415", selItemId: 1 },
              { name: "Ring 1", selItemId: 2 },
            ],
            items: [
              {
                id: 1,
                name: "Pale Sovereign's Demand, Diamond",
                title: "Pale Sovereign's Demand",
                baseName: "Diamond",
                rarity: "UNIQUE",
                raw: PALE_SOVEREIGN_RAW,
              },
              {
                id: 2,
                name: "Entropy Band",
                baseName: "Ruby Ring",
                rarity: "RARE",
              },
            ],
          };
        case "trade_generate_query":
          record.tradeGenCalls += 1;
          return {
            stat: "CombinedDPS",
            equippedItem: "Entropy Band",
            filters: [{ id: "pseudo.pseudo_total_life", weight: 10 }],
            queryJson: JSON.stringify({
              query: {
                status: { option: "online" },
                filters: { type_filters: { filters: { category: { option: "accessory.ring" } } } },
                stats: [
                  {
                    type: "weight",
                    filters: [{ id: "pseudo.pseudo_total_life", value: { weight: 10 } }],
                  },
                ],
              },
              sort: { "statgroup.0": "desc" },
            }),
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
      pid: 99991,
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

describe("CLI trade search & link optional currency, --query @file passthrough, and unique --slot resolution", () => {
  it("does not lock exalted by default on trade search/link, supports --currency any|divine, and preserves query currency on --budget", async () => {
    const tmp = makeTempDir("pob2-cli-trade-currency-");
    try {
      // 1. Omitted --currency -> no price.option lock on trade search or trade link
      const plainSearch = await captureCli([
        "trade",
        "search",
        "--name",
        "Pale Sovereign's Demand",
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(plainSearch.code, 0, plainSearch.stderr);
      const plainOut = parseJsonObj(plainSearch.stdout);
      assert.ok(isRecord(plainOut.queryPayload) && isRecord(plainOut.queryPayload.query));
      assert.equal(plainOut.queryPayload.query.filters, undefined);

      const plainLink = await captureCli([
        "trade",
        "link",
        "--name",
        "Pale Sovereign's Demand",
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(plainLink.code, 0, plainLink.stderr);
      const plainLinkOut = parseJsonObj(plainLink.stdout);
      assert.ok(isRecord(plainLinkOut.queryPayload) && isRecord(plainLinkOut.queryPayload.query));
      assert.equal(plainLinkOut.queryPayload.query.filters, undefined);

      // 2. Explicit --currency divine locks divine
      const divineSearch = await captureCli([
        "trade",
        "search",
        "--name",
        "Pale Sovereign's Demand",
        "--currency",
        "divine",
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(divineSearch.code, 0, divineSearch.stderr);
      const divineOut = parseJsonObj(divineSearch.stdout);
      assert.ok(
        isRecord(divineOut.queryPayload) &&
          isRecord(divineOut.queryPayload.query) &&
          isRecord(divineOut.queryPayload.query.filters) &&
          isRecord(divineOut.queryPayload.query.filters.trade_filters) &&
          isRecord(divineOut.queryPayload.query.filters.trade_filters.filters) &&
          isRecord(divineOut.queryPayload.query.filters.trade_filters.filters.price),
      );
      assert.equal(
        divineOut.queryPayload.query.filters.trade_filters.filters.price.option,
        "divine",
      );

      // 3. --budget 50 without --currency defaults to exalted
      const budgetSearch = await captureCli([
        "trade",
        "search",
        "--name",
        "Pale Sovereign's Demand",
        "--budget",
        "50",
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(budgetSearch.code, 0, budgetSearch.stderr);
      const budgetOut = parseJsonObj(budgetSearch.stdout);
      assert.ok(
        isRecord(budgetOut.queryPayload) &&
          isRecord(budgetOut.queryPayload.query) &&
          isRecord(budgetOut.queryPayload.query.filters) &&
          isRecord(budgetOut.queryPayload.query.filters.trade_filters) &&
          isRecord(budgetOut.queryPayload.query.filters.trade_filters.filters) &&
          isRecord(budgetOut.queryPayload.query.filters.trade_filters.filters.price),
      );
      assert.equal(
        budgetOut.queryPayload.query.filters.trade_filters.filters.price.option,
        "exalted",
      );
      assert.equal(budgetOut.queryPayload.query.filters.trade_filters.filters.price.max, 50);

      // 4. --currency any + --budget rejects cleanly
      const conflictRes = await captureCli([
        "trade",
        "search",
        "--name",
        "Pale Sovereign's Demand",
        "--budget",
        "10",
        "--currency",
        "any",
        "--offline",
        "--json",
      ]);
      assert.notEqual(conflictRes.code, 0);
      assert.ok(
        conflictRes.stderr.includes("POE2-INVALID-ARGS") ||
          conflictRes.stdout.includes("POE2-INVALID-ARGS"),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("passes through bare inner --query @file filters, preserves divine currency on --budget, and clears price on --currency any", async () => {
    const tmp = makeTempDir("pob2-cli-trade-query-file-");
    try {
      const barePath = path.join(tmp, "bare_inner_query.json");
      fs.writeFileSync(
        barePath,
        JSON.stringify({
          status: { option: "online" },
          name: "Pale Sovereign's Demand",
          type: "Diamond",
          stats: [
            {
              type: "and",
              filters: [{ id: "explicit.stat_3418580811|24", value: { option: 24 } }],
            },
          ],
          filters: {
            trade_filters: {
              filters: {
                price: { option: "divine", max: 20 },
                collapse: { option: "true" },
              },
            },
          },
          sort: { price: "asc" },
        }),
        "utf8",
      );

      const fileRes = await captureCli([
        "trade",
        "search",
        "--query",
        `@${barePath}`,
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(fileRes.code, 0, fileRes.stderr);
      const fileOut = parseJsonObj(fileRes.stdout);
      assert.ok(isRecord(fileOut.queryPayload) && isRecord(fileOut.queryPayload.query));
      assert.ok(isRecord(fileOut.queryPayload.query.status));
      assert.equal(fileOut.queryPayload.query.status.option, "securable");
      assert.equal(fileOut.queryPayload.query.name, "Pale Sovereign's Demand");
      assert.ok(
        Array.isArray(fileOut.queryPayload.query.stats) &&
          isRecord(fileOut.queryPayload.query.stats[0]) &&
          Array.isArray(fileOut.queryPayload.query.stats[0].filters) &&
          isRecord(fileOut.queryPayload.query.stats[0].filters[0]) &&
          isRecord(fileOut.queryPayload.query.stats[0].filters[0].value),
      );
      assert.equal(fileOut.queryPayload.query.stats[0].filters[0].value.option, 24);
      assert.ok(
        isRecord(fileOut.queryPayload.query.filters) &&
          isRecord(fileOut.queryPayload.query.filters.trade_filters) &&
          isRecord(fileOut.queryPayload.query.filters.trade_filters.filters) &&
          isRecord(fileOut.queryPayload.query.filters.trade_filters.filters.price),
      );
      assert.equal(fileOut.queryPayload.query.filters.trade_filters.filters.price.option, "divine");
      assert.deepEqual(fileOut.queryPayload.query.filters.trade_filters.filters.collapse, {
        option: "true",
      });

      // --budget on @file preserves file's "divine" option
      const fileBudgetRes = await captureCli([
        "trade",
        "search",
        "--query",
        `@${barePath}`,
        "--budget",
        "9",
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(fileBudgetRes.code, 0, fileBudgetRes.stderr);
      const fileBudgetOut = parseJsonObj(fileBudgetRes.stdout);
      assert.ok(
        isRecord(fileBudgetOut.queryPayload) &&
          isRecord(fileBudgetOut.queryPayload.query) &&
          isRecord(fileBudgetOut.queryPayload.query.filters) &&
          isRecord(fileBudgetOut.queryPayload.query.filters.trade_filters) &&
          isRecord(fileBudgetOut.queryPayload.query.filters.trade_filters.filters) &&
          isRecord(fileBudgetOut.queryPayload.query.filters.trade_filters.filters.price),
      );
      assert.equal(
        fileBudgetOut.queryPayload.query.filters.trade_filters.filters.price.option,
        "divine",
      );
      assert.equal(fileBudgetOut.queryPayload.query.filters.trade_filters.filters.price.max, 9);

      // --currency any clears price.option from @file while keeping collapse intact
      const clearCurrencyRes = await captureCli([
        "trade",
        "search",
        "--query",
        `@${barePath}`,
        "--currency",
        "any",
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(clearCurrencyRes.code, 0, clearCurrencyRes.stderr);
      const clearOut = parseJsonObj(clearCurrencyRes.stdout);
      assert.ok(
        isRecord(clearOut.queryPayload) &&
          isRecord(clearOut.queryPayload.query) &&
          isRecord(clearOut.queryPayload.query.filters) &&
          isRecord(clearOut.queryPayload.query.filters.trade_filters) &&
          isRecord(clearOut.queryPayload.query.filters.trade_filters.filters),
      );
      assert.ok(isRecord(clearOut.queryPayload.query.filters.trade_filters.filters.price));
      assert.equal(
        clearOut.queryPayload.query.filters.trade_filters.filters.price.option,
        undefined,
      );
      assert.deepEqual(clearOut.queryPayload.query.filters.trade_filters.filters.collapse, {
        option: "true",
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("resolves equipped unique jewel on Jewel 40415 into localized name+type for both trade search and trade link while keeping rare slots weighted", async () => {
    const tmp = makeTempDir("pob2-cli-slot-unique-");
    const metaDir = path.join(tmp, "meta");
    writeRealmMetaFixture(metaDir);
    const counters = { tradeGenCalls: 0 };
    const spawner = createSlotMockSpawner(counters);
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

      // trade search --slot "Jewel 40415" (intl)
      const intlSearch = await captureCli(
        [
          "trade",
          "search",
          "--slot",
          "Jewel 40415",
          "--target",
          "main",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--offline",
          "--json",
          "--fields",
          "queryPayload,tradeUrl,warnings",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp } },
      );
      assert.equal(intlSearch.code, 0, intlSearch.stderr);
      const intlOut = parseJsonObj(intlSearch.stdout);
      const intlDecoded = decodeTrade2Shortlink(String(intlOut.tradeUrl));
      assert.equal(intlDecoded.query.status.option, "securable");
      assert.equal(intlDecoded.query.name, "Pale Sovereign's Demand");
      assert.equal(intlDecoded.query.type, "Diamond");
      assert.equal(intlDecoded.query.filters?.type_filters?.filters?.category?.option, "jewel");
      assert.equal(intlDecoded.query.filters?.trade_filters, undefined);
      assert.equal(counters.tradeGenCalls, 0);

      // trade search --slot "Jewel 40415" (cn) localizes both name & base
      const cnSearch = await captureCli(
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
          "queryPayload,tradeUrl,warnings",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp } },
      );
      assert.equal(cnSearch.code, 0, cnSearch.stderr);
      const cnOut = parseJsonObj(cnSearch.stdout);
      const cnDecoded = decodeTrade2Shortlink(String(cnOut.tradeUrl));
      assert.equal(cnDecoded.query.status.option, "securable");
      assert.equal(cnDecoded.query.name, "苍白王谕");
      assert.equal(cnDecoded.query.type, "宝钻");
      assert.equal(cnDecoded.query.filters?.type_filters?.filters?.category?.option, "jewel");

      // trade link --slot "Jewel 40415" (cn) also produces localized unique query
      const cnLink = await captureCli(
        [
          "trade",
          "link",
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
          "equippedItem,tradeUrl,warnings",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp } },
      );
      assert.equal(cnLink.code, 0, cnLink.stderr);
      const cnLinkOut = parseJsonObj(cnLink.stdout);
      assert.equal(cnLinkOut.equippedItem, "Pale Sovereign's Demand");
      const cnLinkDecoded = decodeTrade2Shortlink(String(cnLinkOut.tradeUrl));
      assert.equal(cnLinkDecoded.query.name, "苍白王谕");
      assert.equal(cnLinkDecoded.query.type, "宝钻");
      assert.equal(counters.tradeGenCalls, 0);

      // Rare slot ("Ring 1") still routes through trade_generate_query for weighted search
      const rareSearch = await captureCli(
        [
          "trade",
          "search",
          "--slot",
          "Ring 1",
          "--target",
          "main",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--offline",
          "--json",
          "--fields",
          "queryPayload",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp } },
      );
      assert.equal(rareSearch.code, 0, rareSearch.stderr);
      const rareOut = parseJsonObj(rareSearch.stdout);
      assert.ok(isRecord(rareOut.queryPayload) && isRecord(rareOut.queryPayload.query));
      assert.equal(counters.tradeGenCalls, 1);
      assert.ok(
        Array.isArray(rareOut.queryPayload.query.stats) &&
          isRecord(rareOut.queryPayload.query.stats[0]) &&
          rareOut.queryPayload.query.stats[0].type === "weight",
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
