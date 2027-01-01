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
import { lockSecurableQuery } from "@pob4agents/market/pure";
import type { HttpTransport } from "@pob4agents/platform";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { reconcileWeightedPlanWithExecutedQuery } from "../src/cli/commands/trade/recommend_keeps.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" slot="Weapon 1" mainActiveSkill="1"><Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><Item id="1">Rarity: RARE\nTempest Ring\nRuby Ring\nImplicits: 0\n+70 to maximum Life\n</Item><ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

const FIRE_RES_ID = "explicit.stat_3372524247";
const COLD_RES_ID = "explicit.stat_4220027924";
const LIGHT_RES_ID = "explicit.stat_1671376347";
const SOFT_STAT_IDS = [
  "explicit.stat_3299347043",
  "explicit.stat_1509134228",
  "explicit.stat_681332047",
  "explicit.stat_587431675",
  "explicit.stat_4052037485",
] as const;

function makeMockBridgeFactory(
  tmp: string,
  sampleCode: string,
  queryPayload: Record<string, unknown>,
  weightedPlan: Record<string, unknown>,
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
            const m = parsed.method;
            if (m === "import_code" || m === "load_code") {
              reply(parsed.id, { ok: true, result: { ok: true } });
            } else if (m === "export_code") {
              reply(parsed.id, { ok: true, result: { code: sampleCode } });
            } else if (m === "save_xml") {
              reply(parsed.id, { ok: true, result: { xml: SAMPLE_BUILD_XML } });
            } else if (m === "get_build_info") {
              reply(parsed.id, {
                ok: true,
                result: { className: "Ranger", ascendClassName: "Deadeye", level: 90 },
              });
            } else if (m === "trade_generate_query") {
              reply(parsed.id, {
                ok: true,
                result: {
                  stat: "FullDPS",
                  equippedItem: "Tempest Ring",
                  minWeight: 15,
                  filters: SOFT_STAT_IDS.map((id, i) => ({
                    id,
                    label: `Soft Stat ${i + 1}`,
                    weight: 10 - i,
                  })),
                  weightedPlan,
                  queryJson: JSON.stringify(queryPayload),
                },
              });
            } else if (m === "trade_eval_items") {
              reply(parsed.id, {
                ok: true,
                result: {
                  slotName: "Ring 1",
                  stat: "FullDPS",
                  results: [
                    { id: "item_1", valid: true, scoreDelta: 0.05, dpsPct: 3.0, ehpPct: 2.0 },
                  ],
                },
              });
            } else if (m === "red_text_probe") {
              reply(parsed.id, {
                ok: true,
                result: { activeWeaponSet: 1, canUseBonded: false, passives: [] },
              });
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
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.27.0", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99996,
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

function makeStatsCatalogBody(): Buffer {
  return Buffer.from(
    JSON.stringify({
      result: [
        {
          id: "explicit",
          entries: [
            { id: FIRE_RES_ID, text: "+#% to Fire Resistance" },
            { id: COLD_RES_ID, text: "+#% to Cold Resistance" },
            { id: LIGHT_RES_ID, text: "+#% to Lightning Resistance" },
            ...SOFT_STAT_IDS.map((id, i) => ({ id, text: `+# to Soft Stat ${i + 1}` })),
          ],
        },
      ],
    }),
    "utf8",
  );
}

function countStatsFilters(body: Record<string, unknown>): {
  andCount: number;
  countFilters: number;
  totalFilters: number;
} {
  const q = isRecord(body.query) ? body.query : {};
  const stats = Array.isArray(q.stats) ? q.stats.filter(isRecord) : [];
  let andCount = 0;
  let countFilters = 0;
  let totalFilters = 0;
  for (const g of stats) {
    const filters = Array.isArray(g.filters) ? g.filters : [];
    totalFilters += filters.length;
    if (g.type === "and") {
      andCount += filters.length;
    } else if (g.type === "count") {
      countFilters += filters.length;
    }
  }
  return { andCount, countFilters, totalFilters };
}

function makeGuestRetryTransport(
  mode: "soft_trim_succeeds" | "force_hard_truncate",
  postedBodies: Record<string, unknown>[],
): HttpTransport {
  return async (req) => {
    if (req.url.includes("/api/trade2/data/leagues")) {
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
        body: makeStatsCatalogBody(),
      };
    }
    if (req.url.includes("/api/trade2/search/")) {
      const parsed: unknown = JSON.parse(
        typeof req.body === "string"
          ? req.body
          : Buffer.isBuffer(req.body)
            ? req.body.toString("utf8")
            : "{}",
      );
      if (isRecord(parsed)) {
        postedBodies.push(parsed);
        const counts = countStatsFilters(parsed);
        const reject =
          mode === "soft_trim_succeeds" ? postedBodies.length === 1 : counts.totalFilters > 2;
        if (reject) {
          return {
            status: 400,
            headers: { "content-type": "application/json" },
            body: Buffer.from(
              JSON.stringify({ error: { code: 2, message: "Query is too complex" } }),
              "utf8",
            ),
          };
        }
      }
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(
          JSON.stringify({ id: "q_guest_rec", total: 1, result: ["item_1"] }),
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
                id: "item_1",
                listing: {
                  price: { amount: 10, currency: "exalted" },
                  account: { name: "s1" },
                },
                item: {
                  name: "Ember Loop",
                  typeLine: "Ruby Ring",
                  baseType: "Ruby Ring",
                  rarity: "Rare",
                  ilvl: 82,
                  explicitMods: ["+35% to Fire Resistance", "+35% to Cold Resistance"],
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
}

describe("CLI trade recommend Guest complexity retry protection and keeps reconciliation", () => {
  it("trims soft count group before hard 3-resist and group, and reconciles weightedPlan.keeps if hard and must truncate", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-rec-guest-retry-"));
    const sampleCode = xmlToShareCode(SAMPLE_BUILD_XML);
    const engineQuery = {
      query: {
        status: { option: "securable" },
        filters: { type_filters: { filters: { category: { option: "accessory.ring" } } } },
        stats: [
          {
            type: "weight",
            value: { min: 15 },
            filters: SOFT_STAT_IDS.map((id, i) => ({ id, value: { weight: 10 - i } })),
          },
          {
            type: "and",
            filters: [
              { id: FIRE_RES_ID, value: { min: 30 } },
              { id: COLD_RES_ID, value: { min: 30 } },
              { id: LIGHT_RES_ID, value: { min: 30 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };
    const weightedPlan = {
      branch: "endgame_secant",
      branchReason: "cap_saturation",
      minWeight: 15,
      keeps: [
        { id: FIRE_RES_ID, min: 30, label: "Fire Resistance", reason: "resist_cap" },
        { id: COLD_RES_ID, min: 30, label: "Cold Resistance", reason: "resist_cap" },
        { id: LIGHT_RES_ID, min: 30, label: "Lightning Resistance", reason: "resist_cap" },
      ],
      otherBases: [],
    };

    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      disableGlobalIdle: true,
      offline: false,
      announceStderr: () => {},
      bridgeClientFactory: makeMockBridgeFactory(tmp, sampleCode, engineQuery, weightedPlan),
    });

    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmp,
        POB2_ENGINE_DIR: tmp,
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const loadRes = await captureCli(["load", sampleCode, "--json"], { runtimeDir: tmp, env });
      assert.equal(loadRes.code, 0, `${loadRes.stdout}\n${loadRes.stderr}`);

      // Scenario A: 1st POST fails with complexity error -> single-search cap (1 Search POST)
      // stops immediately and falls back to strict L0 shortlink with ALL 3 mandatory keeps intact.
      const postedA: Record<string, unknown>[] = [];
      const resA = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        {
          runtimeDir: tmp,
          env,
          httpTransport: makeGuestRetryTransport("soft_trim_succeeds", postedA),
        },
      );
      assert.equal(resA.code, 0, `${resA.stdout}\n${resA.stderr}`);
      assert.equal(postedA.length, 1, "single-search intent must fire at most 1 Search POST");
      const firstCounts = countStatsFilters(postedA[0] ?? {});
      assert.equal(firstCounts.andCount, 3, "mandatory 3-resist and group must stay intact");
      const jsonA: unknown = JSON.parse(resA.stdout);
      assert.ok(isRecord(jsonA));
      assert.equal(jsonA.tier, "L0");
      assert.equal(jsonA.degradedReason, "guest_complexity_cap");
      const wpA = isRecord(jsonA.weightedPlan) ? jsonA.weightedPlan : {};
      const keepsA = isUnknownArray(wpA.keeps) ? wpA.keeps.filter(isRecord) : [];
      assert.deepEqual(
        keepsA.map((k) => k.id),
        [FIRE_RES_ID, COLD_RES_ID, LIGHT_RES_ID],
      );
      const warningsA = isUnknownArray(jsonA.warnings) ? jsonA.warnings.map(String) : [];
      assert.ok(
        warningsA.some((w) => w.includes("[search-post-cap]")),
        `expected [search-post-cap] warning, got: ${warningsA.join(" | ")}`,
      );

      // Scenario B: Server rejects any query with >2 total filters -> Guest MUST NEVER drop the 3rd
      // mandatory resistance; fires at most 1 POST and fails closed to L0 strict shortlink!
      const postedB: Record<string, unknown>[] = [];
      const resB = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        {
          runtimeDir: tmp,
          env,
          httpTransport: makeGuestRetryTransport("force_hard_truncate", postedB),
        },
      );
      assert.equal(resB.code, 0, `${resB.stdout}\n${resB.stderr}`);
      assert.equal(postedB.length, 1, "must not fire extra POSTs that truncate hard and filters");
      assert.equal(countStatsFilters(postedB[0] ?? {}).andCount, 3);
      const jsonB: unknown = JSON.parse(resB.stdout);
      assert.ok(isRecord(jsonB));
      assert.equal(jsonB.tier, "L0");
      assert.equal(jsonB.degradedReason, "guest_complexity_cap");
      const wpB = isRecord(jsonB.weightedPlan) ? jsonB.weightedPlan : {};
      const keepsB = isUnknownArray(wpB.keeps) ? wpB.keeps.filter(isRecord) : [];
      assert.deepEqual(
        keepsB.map((k) => k.id),
        [FIRE_RES_ID, COLD_RES_ID, LIGHT_RES_ID],
        "all 3 mandatory resistance keeps must remain preserved on L0 fallback",
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses to collapse split-bound hard and filter to max-only on Guest complexity rejection, while keeping reconciliation unit checks intact", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-rec-split-bounds-"));
    const sampleCode = xmlToShareCode(SAMPLE_BUILD_XML);
    // Same Fire Res stat ID split into upper bound (max=60) first, Cold Res (min=20) second,
    // and Fire Res lower bound (raised to min=30 by Lua keeps) third.
    const splitBoundsQuery = {
      query: {
        status: { option: "securable" },
        filters: { type_filters: { filters: { category: { option: "accessory.ring" } } } },
        stats: [
          {
            type: "weight",
            value: { min: 15 },
            filters: [{ id: SOFT_STAT_IDS[0], value: { weight: 10 } }],
          },
          {
            type: "and",
            filters: [
              { id: FIRE_RES_ID, value: { max: 60 } },
              { id: COLD_RES_ID, value: { min: 20 } },
              { id: FIRE_RES_ID, value: { min: 30 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };
    const splitPlan = {
      branch: "endgame_secant",
      branchReason: "cap_saturation",
      minWeight: 15,
      keeps: [
        { id: FIRE_RES_ID, min: 30, label: "Fire Resistance", reason: "resist_cap" },
        { id: COLD_RES_ID, min: 20, label: "Cold Resistance", reason: "resist_cap" },
      ],
      otherBases: [],
    };
    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      disableGlobalIdle: true,
      offline: false,
      announceStderr: () => {},
      bridgeClientFactory: makeMockBridgeFactory(tmp, sampleCode, splitBoundsQuery, splitPlan),
    });

    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmp,
        POB2_ENGINE_DIR: tmp,
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const loadRes = await captureCli(["load", sampleCode, "--json"], { runtimeDir: tmp, env });
      assert.equal(loadRes.code, 0, `${loadRes.stdout}\n${loadRes.stderr}`);

      // Server rejects >2 filters -> Guest MUST NEVER drop Fire min=30 leaving only Fire max=60!
      // Instead fires at most 1 POST and fails closed to L0 strict shortlink with all 3 filters intact.
      const postedJson: Record<string, unknown>[] = [];
      const jsonRun = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard", "--json"],
        {
          runtimeDir: tmp,
          env,
          httpTransport: makeGuestRetryTransport("force_hard_truncate", postedJson),
        },
      );
      assert.equal(jsonRun.code, 0, `${jsonRun.stdout}\n${jsonRun.stderr}`);
      assert.equal(postedJson.length, 1);
      const sentPost = postedJson[0] ?? {};
      const sentQueryObj = isRecord(sentPost.query) ? sentPost.query : {};
      const sentStats = Array.isArray(sentQueryObj.stats)
        ? sentQueryObj.stats.filter(isRecord)
        : [];
      const sentAnd = sentStats.find((g) => g.type === "and");
      assert.deepEqual(sentAnd?.filters, [
        { id: FIRE_RES_ID, value: { max: 60 } },
        { id: COLD_RES_ID, value: { min: 20 } },
        { id: FIRE_RES_ID, value: { min: 30 } },
      ]);

      const out: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(isRecord(out));
      assert.equal(out.tier, "L0");
      assert.equal(out.degradedReason, "guest_complexity_cap");
      const wp = isRecord(out.weightedPlan) ? out.weightedPlan : {};
      const keeps = isUnknownArray(wp.keeps) ? wp.keeps.filter(isRecord) : [];
      assert.deepEqual(
        keeps.map((k) => ({ id: k.id, min: k.min })),
        [
          { id: FIRE_RES_ID, min: 30 },
          { id: COLD_RES_ID, min: 20 },
        ],
        "both mandatory keeps must remain preserved on L0 strict fallback",
      );

      // Markdown output also preserves keeps=2 and shows L0 fallback cleanly.
      const postedMd: Record<string, unknown>[] = [];
      const mdRun = await captureCli(
        ["trade", "recommend", "--slot", "Ring 1", "--league", "Standard"],
        {
          runtimeDir: tmp,
          env,
          httpTransport: makeGuestRetryTransport("force_hard_truncate", postedMd),
        },
      );
      assert.equal(mdRun.code, 0, `${mdRun.stdout}\n${mdRun.stderr}`);
      assert.ok(mdRun.stdout.includes("keeps=2"), `expected keeps=2 in MD:\n${mdRun.stdout}`);

      // Direct unit check: weakened lower bound (executedMin < k.min) updates min & emits [keeps-downgrade].
      const weakenedQuery = lockSecurableQuery({
        query: {
          status: { option: "securable" },
          stats: [{ type: "and", filters: [{ id: FIRE_RES_ID, value: { min: 15, max: 60 } }] }],
        },
      });
      const weakened = reconcileWeightedPlanWithExecutedQuery(
        {
          branch: "endgame_secant",
          branchReason: "cap_saturation",
          minWeight: 15,
          keeps: [{ id: FIRE_RES_ID, min: 30 }],
          otherBases: [],
        },
        weakenedQuery,
        "L1",
      );
      assert.deepEqual(weakened.weightedPlan?.keeps, [{ id: FIRE_RES_ID, min: 15 }]);
      assert.ok(
        weakened.warnings.some(
          (w) => w.includes("[keeps-downgrade]") && w.includes("min>=30") && w.includes("min>=15"),
        ),
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
