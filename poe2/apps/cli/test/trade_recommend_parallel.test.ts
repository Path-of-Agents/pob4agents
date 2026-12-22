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
} from "@pob4agents/lua-bridge";
import type { HttpTransport } from "@pob4agents/platform";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

const SAMPLE_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" slot="Weapon 1" mainActiveSkill="1"><Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><Item id="1">Rarity: RARE\nTempest Ring\nRuby Ring\nImplicits: 0\n+70 to maximum Life\n</Item><ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

const LIFE_STAT_ID = "explicit.stat_3299347043";

function createDeferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeMockBridgeFactory(
  tmp: string,
  sampleCode: string,
  onTradeGenerateQuery: (reply: (payload: Record<string, unknown>) => void) => void,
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
            const reqId = parsed.id;
            const m = parsed.method;
            if (m === "import_code" || m === "load_code") {
              reply(reqId, { ok: true, result: { ok: true } });
            } else if (m === "export_code") {
              reply(reqId, { ok: true, result: { code: sampleCode } });
            } else if (m === "save_xml") {
              reply(reqId, { ok: true, result: { xml: SAMPLE_BUILD_XML } });
            } else if (m === "get_build_info") {
              reply(reqId, {
                ok: true,
                result: { className: "Ranger", ascendClassName: "Deadeye", level: 90 },
              });
            } else if (m === "trade_generate_query") {
              onTradeGenerateQuery((payload) => reply(reqId, payload));
            } else if (m === "trade_eval_items") {
              reply(reqId, {
                ok: true,
                result: {
                  slotName: "Ring 1",
                  stat: "FullDPS",
                  results: [
                    { id: "hit-1", valid: true, scoreDelta: 0.15, dpsPct: 4.2, ehpPct: 2.1 },
                  ],
                },
              });
            } else if (m === "list_skills") {
              reply(reqId, { ok: true, result: { groups: [] } });
            } else if (m === "get_tree_state") {
              reply(reqId, { ok: true, result: { allocatedNodes: [50459] } });
            } else if (m === "list_items") {
              reply(reqId, { ok: true, result: { slots: [], items: [] } });
            } else if (m === "red_text_probe") {
              reply(reqId, {
                ok: true,
                result: { activeWeaponSet: 1, canUseBonded: false, passives: [] },
              });
            } else {
              reply(reqId, { ok: true, result: { ok: true } });
            }
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(`${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0" } })}\n`);
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 44_200,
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

function makeSuccessWeightedResult(): Record<string, unknown> {
  return {
    ok: true,
    result: {
      stat: "FullDPS",
      equippedItem: "Tempest Ring",
      minWeight: 10,
      filters: [{ id: LIFE_STAT_ID, label: "+# to maximum Life", weight: 10 }],
      queryJson: JSON.stringify({
        query: {
          status: { option: "securable" },
          filters: { type_filters: { filters: { category: { option: "accessory.ring" } } } },
          stats: [
            {
              type: "weight",
              value: { min: 10 },
              filters: [{ id: LIFE_STAT_ID, value: { weight: 10 } }],
            },
          ],
        },
        sort: { "statgroup.0": "desc" },
      }),
    },
  };
}

describe("CLI trade recommend Promise.all parallel overlap and single-branch failure handling", () => {
  it("overlaps remote leagues/meta fetch with local daemon trade_generate_query, preserves securable lock, and keeps leagues uncached", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rec-parallel-"));
    const sampleCode = xmlToShareCode(SAMPLE_BUILD_XML);
    let leaguesEntered = createDeferred<void>();
    let queryGenEntered = createDeferred<void>();
    let leaguesFetchCount = 0;
    let bothInFlightObserved = false;
    const postedQueries: Record<string, unknown>[] = [];

    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      disableGlobalIdle: true,
      offline: false,
      announceStderr: () => {},
      bridgeClientFactory: makeMockBridgeFactory(tmp, sampleCode, (reply) => {
        // Two-sided rendezvous barrier: daemon signals entry and waits for /api/trade2/data/leagues
        // to enter, while /api/trade2/data/leagues signals entry and waits for daemon to enter.
        // Only true concurrent Promise.all overlap can satisfy both sides without deadlocking.
        queryGenEntered.resolve();
        void leaguesEntered.promise.then(() => {
          bothInFlightObserved = true;
          reply(makeSuccessWeightedResult());
        });
      }),
    });

    const transport: HttpTransport = async (req) => {
      if (req.url.includes("/api/trade2/data/leagues")) {
        leaguesFetchCount += 1;
        leaguesEntered.resolve();
        await queryGenEntered.promise;
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({ result: [{ id: "Standard", realm: "poe2", text: "Standard" }] }),
            "utf8",
          ),
        };
      }
      if (req.url.includes("/api/trade2/data/items")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify({ result: [] }), "utf8"),
        };
      }
      if (req.url.includes("/api/trade2/data/stats")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({
              result: [
                { id: "explicit", entries: [{ id: LIFE_STAT_ID, text: "+# to maximum Life" }] },
              ],
            }),
            "utf8",
          ),
        };
      }
      if (req.url.includes("/api/trade2/search/")) {
        const bodyText =
          typeof req.body === "string"
            ? req.body
            : Buffer.isBuffer(req.body)
              ? req.body.toString("utf8")
              : "{}";
        const parsed: unknown = JSON.parse(bodyText);
        if (isRecord(parsed)) {
          postedQueries.push(parsed);
        }
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify({ id: "q-par-1", total: 1, result: ["hit-1"] }), "utf8"),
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
                  id: "hit-1",
                  listing: {
                    account: { name: "seller_a" },
                    price: { amount: 5, currency: "exalted" },
                  },
                  item: {
                    name: "Brimstone Band",
                    typeLine: "Ruby Ring",
                    baseType: "Ruby Ring",
                    rarity: "Rare",
                    ilvl: 82,
                    explicitMods: ["+90 to maximum Life"],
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

    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmp,
        POB2_ENGINE_DIR: tmp,
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      assert.equal(
        (await captureCli(["load", sampleCode, "--json"], { runtimeDir: tmp, env })).code,
        0,
      );

      const res1 = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env, httpTransport: transport },
      );
      assert.equal(res1.code, 0, `${res1.stdout}\n${res1.stderr}`);
      assert.equal(
        bothInFlightObserved,
        true,
        "expected /api/trade2/data/leagues and daemon trade_generate_query to rendezvous concurrently",
      );
      assert.equal(leaguesFetchCount, 1);

      const json1: unknown = JSON.parse(res1.stdout);
      assert.ok(isRecord(json1));
      assert.equal(json1.statusOption, "securable");
      const firstPosted = postedQueries[0];
      assert.ok(isRecord(firstPosted) && isRecord(firstPosted.query));
      assert.ok(isRecord(firstPosted.query.status));
      assert.equal(firstPosted.query.status.option, "securable");

      // Second invocation must hit /api/trade2/data/leagues live again (zero disk cache for leagues).
      leaguesEntered = createDeferred<void>();
      queryGenEntered = createDeferred<void>();
      bothInFlightObserved = false;
      const res2 = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env, httpTransport: transport },
      );
      assert.equal(res2.code, 0, `${res2.stdout}\n${res2.stderr}`);
      assert.equal(bothInFlightObserved, true);
      assert.equal(leaguesFetchCount, 2, "leagues endpoint must never be served from disk cache");
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles single-branch failures cleanly without unhandled rejections (remote meta failure degrades; daemon failure propagates)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rec-par-fail-"));
    const sampleCode = xmlToShareCode(SAMPLE_BUILD_XML);
    let failDaemon = false;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      disableGlobalIdle: true,
      offline: false,
      announceStderr: () => {},
      bridgeClientFactory: makeMockBridgeFactory(tmp, sampleCode, (reply) => {
        if (failDaemon) {
          reply({
            ok: false,
            error: { message: "simulated trade_generate_query failure" },
          });
          return;
        }
        reply(makeSuccessWeightedResult());
      }),
    });

    const failingMetaTransport: HttpTransport = async (req) => {
      if (req.url.includes("/api/trade2/data/")) {
        throw new Error("simulated remote metadata outage");
      }
      if (req.url.includes("/api/trade2/search/")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify({ id: "q-deg-1", total: 0, result: [] }), "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.from("{}", "utf8") };
    };

    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmp,
        POB2_ENGINE_DIR: tmp,
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      assert.equal(
        (await captureCli(["load", sampleCode, "--json"], { runtimeDir: tmp, env })).code,
        0,
      );

      // 1. Remote metadata throws while daemon succeeds -> gracefully degrades, securable lock preserved.
      const resRemoteFail = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env, httpTransport: failingMetaTransport },
      );
      assert.equal(resRemoteFail.code, 0, `${resRemoteFail.stdout}\n${resRemoteFail.stderr}`);
      const parsed: unknown = JSON.parse(resRemoteFail.stdout);
      assert.ok(isRecord(parsed));
      assert.equal(parsed.statusOption, "securable");

      // 2. Local daemon rejects while remote metadata also throws -> propagates daemon error with 0 unhandled rejections.
      failDaemon = true;
      const resDaemonFail = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env, httpTransport: failingMetaTransport },
      );
      assert.notEqual(resDaemonFail.code, 0);
      assert.match(
        resDaemonFail.stdout + resDaemonFail.stderr,
        /simulated trade_generate_query failure/,
      );

      // Drain microtasks to confirm zero unhandledRejection events were emitted.
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
