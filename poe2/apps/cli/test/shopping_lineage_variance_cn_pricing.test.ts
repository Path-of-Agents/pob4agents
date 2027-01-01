// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { decodeTrade2Shortlink } from "@pob4agents/market";
import type { HttpTransport } from "@pob4agents/platform";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="2" ascendClassId="1" nodes="50459"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" slot="Weapon 1" mainActiveSkill="1"><Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><Item id="1">Rarity: UNIQUE\nIngenuity\nUtility Belt\nImplicits: 0\n78% increased bonuses gained from Equipped Rings\n</Item><ItemSet id="1"><Slot name="Belt" itemId="1"/></ItemSet></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

function makeMockBridgeFactory(tmp: string, sampleCode: string): BridgeClientFactory {
  const spawner: BridgeChildSpawner = () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    const reply = (id: number, payload: Record<string, unknown>): void => {
      if (!killed) {
        stdout.write(`${JSON.stringify({ id, ...payload })}\n`);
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
            const m = parsed.method;
            if (m === "import_code" || m === "load_code") {
              reply(parsed.id, { ok: true, result: { ok: true } });
            } else if (m === "export_code") {
              reply(parsed.id, { ok: true, result: { code: sampleCode } });
            } else if (m === "save_xml") {
              reply(parsed.id, { ok: true, result: { xml: SAMPLE_XML } });
            } else if (m === "get_build_info") {
              reply(parsed.id, {
                ok: true,
                result: { className: "Ranger", ascendClassName: "Deadeye", level: 90 },
              });
            } else if (m === "list_items") {
              reply(parsed.id, {
                ok: true,
                result: {
                  items: [
                    {
                      id: 1,
                      name: "Ingenuity",
                      baseName: "Utility Belt",
                      rarity: "UNIQUE",
                      raw: "Rarity: UNIQUE\nIngenuity\nUtility Belt\nQuality: +20%\nSockets: S S\nImplicits: 0\n78% increased bonuses gained from Equipped Rings\n",
                    },
                  ],
                  slots: [{ name: "Belt", selItemId: 1 }],
                },
              });
            } else if (m === "list_skills") {
              reply(parsed.id, {
                ok: true,
                result: {
                  groups: [
                    {
                      index: 1,
                      enabled: true,
                      label: "Main",
                      gems: [
                        { name: "Lightning Arrow", isSupport: false, level: 20, quality: 20 },
                        {
                          name: "Rakiata's Flow",
                          isSupport: true,
                          isLineage: true,
                          level: 20,
                          quality: 0,
                        },
                      ],
                    },
                  ],
                },
              });
            } else if (m === "get_stats") {
              reply(parsed.id, { ok: true, result: { CombinedDPS: 50000, TotalEHP: 20000 } });
            } else {
              reply(parsed.id, { ok: true, result: { ok: true } });
            }
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.28.1", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99993,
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

describe("CLI shopping lineage support, unique variance, CN poecurrency.top, and un-simulated recommend labeling", () => {
  it("flags lineage supports, high-variance uniques, and CN poecurrency.top pricing in both offline and live paths", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-shop-guard-"));
    const sampleCode = xmlToShareCode(SAMPLE_XML);
    const buildFilePath = path.join(tmp, "offline_build.json");
    fs.writeFileSync(
      buildFilePath,
      JSON.stringify({
        items: [
          {
            slot: "Belt",
            name: "Ingenuity",
            baseType: "Utility Belt",
            rarity: "Unique",
            cachedPriceEx: 150,
            rawText:
              "Rarity: UNIQUE\nIngenuity\nUtility Belt\nQuality: +20%\nSockets: S S\nCorrupted\n78% increased bonuses gained from Equipped Rings\n",
          },
        ],
        gems: [
          { name: "Lightning Arrow", isSupport: false, level: 20 },
          { name: "Rakiata's Flow", isSupport: true, isLineage: true, level: 20, quality: 20 },
        ],
        gradients: {},
        buildContext: {},
      }),
      "utf8",
    );

    const cnRequests: string[] = [];
    const cnTransport: HttpTransport = async (req) => {
      cnRequests.push(req.url);
      if (req.url.includes("poecurrency.top")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({
              currency: {
                items: [
                  {
                    item_name: "神圣石",
                    engname: "Divine Orb",
                    latest_buy1: 300,
                    latest_sell1: 310,
                    buy_avg_12h: 305,
                    sell_avg_12h: 305,
                    buy_avg_24h: 305,
                    sell_avg_24h: 305,
                    error: false,
                    error_info: "",
                    currency_unit: "e",
                    latest_datetime: "2027-01-01 12:00:00",
                  },
                  {
                    item_name: "工匠石",
                    engname: "Artificer's Orb",
                    latest_buy1: 1.5,
                    latest_sell1: 1.7,
                    buy_avg_12h: 1.6,
                    sell_avg_12h: 1.6,
                    buy_avg_24h: 1.6,
                    sell_avg_24h: 1.6,
                    error: false,
                    error_info: "",
                    currency_unit: "e",
                    latest_datetime: "2027-01-01 12:00:00",
                  },
                ],
              },
            }),
            "utf8",
          ),
        };
      }
      return { status: 404, headers: {}, body: Buffer.from("{}", "utf8") };
    };

    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      disableGlobalIdle: true,
      offline: false,
      announceStderr: () => {},
      bridgeClientFactory: makeMockBridgeFactory(tmp, sampleCode),
    });

    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmp,
        POB2_ENGINE_DIR: tmp,
        POB2_CACHE_DIR: path.join(tmp, "cache"),
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      // 1. Offline --build-file with --realm cn uses poecurrency.top + flags lineage + unique roll variance!
      const offRes = await captureCli(
        [
          "trade",
          "appraise",
          "--realm",
          "cn",
          "--league",
          "Standard",
          "--build-file",
          buildFilePath,
          "--json",
        ],
        { runtimeDir: tmp, env, httpTransport: cnTransport },
      );
      assert.equal(offRes.code, 0, `${offRes.stdout}\n${offRes.stderr}`);
      const offJson: unknown = JSON.parse(offRes.stdout);
      assert.ok(isRecord(offJson));
      assert.equal(offJson.economyBasis, "cn_poecurrency_live");
      assert.ok(cnRequests.some((u) => u.includes("poecurrency.top")));
      const offLineage = isUnknownArray(offJson.lineageSupports)
        ? offJson.lineageSupports.filter(isRecord)
        : [];
      assert.equal(offLineage.length, 1);
      assert.equal(offLineage[0]?.name, "Rakiata's Flow");
      const decodedOffLineage = decodeTrade2Shortlink(String(offLineage[0]?.tradeUrl ?? ""));
      assert.equal(decodedOffLineage.query.status.option, "securable");
      assert.equal(decodedOffLineage.query.type, "拉其塔之流");
      const offWarnings = isUnknownArray(offJson.warnings) ? offJson.warnings.map(String) : [];
      assert.ok(offWarnings.some((w) => w.includes("[lineage-support]") && w.includes("Rakiata")));
      assert.ok(
        offWarnings.some((w) => w.includes("[unique-roll-variance]") && w.includes("Ingenuity")),
      );
      assert.ok(String(offJson.uniquePricingNote).includes("high roll/variant variance"));
      const offCons = isUnknownArray(offJson.consumables)
        ? offJson.consumables.filter(isRecord)
        : [];
      const artificer = offCons.find((c) => c.name === "Artificer's Orb");
      assert.equal(artificer?.unitPriceEx, 1.6);

      // 2. Live daemon shopping-list propagates isLineage from daemon skillsRes & flags high-variance unique!
      const loadRes = await captureCli(["load", sampleCode, "--json"], { runtimeDir: tmp, env });
      assert.equal(loadRes.code, 0, `${loadRes.stdout}\n${loadRes.stderr}`);
      const liveShop = await captureCli(
        ["trade", "shopping-list", "--realm", "cn", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env, httpTransport: cnTransport },
      );
      assert.equal(liveShop.code, 0, `${liveShop.stdout}\n${liveShop.stderr}`);
      const liveJson: unknown = JSON.parse(liveShop.stdout);
      assert.ok(isRecord(liveJson));
      assert.equal(liveJson.economyBasis, "cn_poecurrency_live");
      const liveLineage = isUnknownArray(liveJson.lineageSupports)
        ? liveJson.lineageSupports.filter(isRecord)
        : [];
      assert.equal(liveLineage.length, 1);
      assert.equal(liveLineage[0]?.name, "Rakiata's Flow");
      const decodedLiveLineage = decodeTrade2Shortlink(String(liveLineage[0]?.tradeUrl ?? ""));
      assert.equal(decodedLiveLineage.query.type, "拉其塔之流");
      const liveWarnings = isUnknownArray(liveJson.warnings) ? liveJson.warnings.map(String) : [];
      assert.ok(
        liveWarnings.some((w) => w.includes("[unique-roll-variance]") && w.includes("Ingenuity")),
      );

      // 3. CN poecurrency.top HTTP 500 failure falls back to offline_baseline AND surfaces fetch warning!
      const cnFailCache = path.join(tmp, "cache-cn-fail");
      const cnFailTransport: HttpTransport = async () => ({
        status: 500,
        headers: { "content-type": "text/plain" },
        body: Buffer.from("upstream error", "utf8"),
      });
      const failShop = await captureCli(
        [
          "trade",
          "shopping-list",
          "--realm",
          "cn",
          "--league",
          "Standard",
          "--build-file",
          buildFilePath,
          "--json",
        ],
        {
          runtimeDir: tmp,
          env: { ...env, POB2_CACHE_DIR: cnFailCache },
          httpTransport: cnFailTransport,
        },
      );
      assert.equal(failShop.code, 0, `${failShop.stdout}\n${failShop.stderr}`);
      const failJson: unknown = JSON.parse(failShop.stdout);
      assert.ok(isRecord(failJson));
      assert.equal(failJson.economyBasis, "offline_baseline");
      const failWarnings = isUnknownArray(failJson.warnings) ? failJson.warnings.map(String) : [];
      assert.ok(
        failWarnings.some((w) => /poecurrency|500|offline_baseline/i.test(w)),
        `expected CN fetch failure warning on offline_baseline fallback, got: ${JSON.stringify(failWarnings)}`,
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("labels un-simulated trade recommend Markdown and JSON candidates as 搜索命中（未试穿） when daemon is unavailable", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-rec-unsim-"));
    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmp,
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const transport: HttpTransport = async (req) => {
        if (req.url.includes("/api/trade2/search/")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(
              JSON.stringify({ id: "q_no_daemon", total: 1, result: ["item_nd_1"] }),
              "utf8",
            ),
          };
        }
        if (req.url.includes("/api/trade2/fetch/")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(
              JSON.stringify({
                result: [
                  {
                    id: "item_nd_1",
                    listing: {
                      price: { amount: 25, currency: "exalted" },
                      account: { name: "seller_nd" },
                    },
                    item: {
                      name: "Vortex Band",
                      typeLine: "Ruby Ring",
                      baseType: "Ruby Ring",
                      rarity: "Rare",
                      ilvl: 82,
                      explicitMods: ["+70 to maximum Life", "+35% to Fire Resistance"],
                    },
                  },
                ],
              }),
              "utf8",
            ),
          };
        }
        return { status: 404, headers: {}, body: Buffer.from("{}", "utf8") };
      };

      const mdRes = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard"],
        { runtimeDir: tmp, env, httpTransport: transport },
      );
      assert.equal(mdRes.code, 0, `${mdRes.stdout}\n${mdRes.stderr}`);
      assert.ok(
        mdRes.stdout.includes("搜索命中（未试穿）"),
        `expected label in MD:\n${mdRes.stdout}`,
      );
      assert.equal(mdRes.stdout.includes("PoE2 Trade2 Upgrades"), false);

      const jsonRes = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env, httpTransport: transport },
      );
      assert.equal(jsonRes.code, 0, `${jsonRes.stdout}\n${jsonRes.stderr}`);
      const parsed: unknown = JSON.parse(jsonRes.stdout);
      assert.ok(isRecord(parsed));
      assert.equal(parsed.luaEvaluated, false);
      const rows = isUnknownArray(parsed.results) ? parsed.results.filter(isRecord) : [];
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.simulated, false);
      assert.equal(rows[0]?.statusLabel, "搜索命中（未试穿）");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
