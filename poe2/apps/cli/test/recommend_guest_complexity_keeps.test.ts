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

      // Scenario A: 1st POST fails with complexity error -> Guest trims soft `count` group FIRST,
      // preserving ALL 3 mandatory `and` resistance keeps!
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
      assert.equal(postedA.length, 2, "expected 1 complexity retry trimming soft count group");
      const firstCounts = countStatsFilters(postedA[0] ?? {});
      const secondCounts = countStatsFilters(postedA[1] ?? {});
      assert.equal(firstCounts.andCount, 3);
      assert.equal(secondCounts.andCount, 3, "mandatory 3-resist and group must stay intact");
      assert.ok(
        secondCounts.countFilters < firstCounts.countFilters,
        `expected soft count group trimmed (${firstCounts.countFilters} -> ${secondCounts.countFilters})`,
      );
      const jsonA: unknown = JSON.parse(resA.stdout);
      assert.ok(isRecord(jsonA));
      assert.deepEqual(jsonA.queryPayload, postedA[1], "JSON queryPayload must match 2nd POST");
      const wpA = isRecord(jsonA.weightedPlan) ? jsonA.weightedPlan : {};
      const keepsA = isUnknownArray(wpA.keeps) ? wpA.keeps.filter(isRecord) : [];
      assert.deepEqual(
        keepsA.map((k) => k.id),
        [FIRE_RES_ID, COLD_RES_ID, LIGHT_RES_ID],
      );

      // Scenario B: Server rejects any query with >2 total filters -> soft count is minimized & dropped
      // before hard `and` is truncated 3->2; CLI reconciles weightedPlan.keeps to 2 & warns explicitly!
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
      assert.ok(postedB.length >= 3, "expected soft-reduction steps before hard and truncation");
      // Every retry before the final hard-truncation step must still preserve all 3 keeps.
      for (const body of postedB.slice(0, -1)) {
        assert.equal(countStatsFilters(body).andCount, 3);
      }
      const finalPostedB = postedB[postedB.length - 1] ?? {};
      assert.equal(countStatsFilters(finalPostedB).andCount, 2);
      const jsonB: unknown = JSON.parse(resB.stdout);
      assert.ok(isRecord(jsonB));
      assert.deepEqual(
        jsonB.queryPayload,
        finalPostedB,
        "JSON queryPayload must match final successful POST",
      );
      const wpB = isRecord(jsonB.weightedPlan) ? jsonB.weightedPlan : {};
      const keepsB = isUnknownArray(wpB.keeps) ? wpB.keeps.filter(isRecord) : [];
      assert.deepEqual(
        keepsB.map((k) => k.id),
        [FIRE_RES_ID, COLD_RES_ID],
        "weightedPlan.keeps must drop the omitted 3rd keep to match final POST 100%",
      );
      const warningsB = isUnknownArray(jsonB.warnings) ? jsonB.warnings.map(String) : [];
      assert.ok(
        warningsB.some((w) => w.includes("[keeps-downgrade]") && w.includes(LIGHT_RES_ID)),
        `expected explicit [keeps-downgrade] warning naming ${LIGHT_RES_ID}, got: ${warningsB.join(" | ")}`,
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("drops split-bound keep when Guest truncation leaves only max on the same stat ID, and weakens min when lowered", async () => {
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

      // Server rejects >2 filters -> Guest truncates hard `and` to [Fire max=60, Cold min=20],
      // dropping Fire min=30 while Fire ID still exists with max=60!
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
      const finalPost = postedJson[postedJson.length - 1] ?? {};
      const finalQueryObj = isRecord(finalPost.query) ? finalPost.query : {};
      const finalStats = Array.isArray(finalQueryObj.stats)
        ? finalQueryObj.stats.filter(isRecord)
        : [];
      const finalAnd = finalStats.find((g) => g.type === "and");
      assert.deepEqual(finalAnd?.filters, [
        { id: FIRE_RES_ID, value: { max: 60 } },
        { id: COLD_RES_ID, value: { min: 20 } },
      ]);

      const out: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(isRecord(out));
      assert.deepEqual(out.queryPayload, finalPost);
      const wp = isRecord(out.weightedPlan) ? out.weightedPlan : {};
      const keeps = isUnknownArray(wp.keeps) ? wp.keeps.filter(isRecord) : [];
      assert.deepEqual(
        keeps.map((k) => ({ id: k.id, min: k.min })),
        [{ id: COLD_RES_ID, min: 20 }],
        "Fire Res keep (min=30) must be dropped when only max=60 survived truncation",
      );
      const warns = isUnknownArray(out.warnings) ? out.warnings.map(String) : [];
      assert.ok(
        warns.some((w) => w.includes("[keeps-downgrade]") && w.includes(FIRE_RES_ID)),
        `expected [keeps-downgrade] warning for ${FIRE_RES_ID}, got: ${warns.join(" | ")}`,
      );

      // Markdown output must also report keeps=1 (not keeps=2) and include [keeps-downgrade].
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
      assert.ok(mdRun.stdout.includes("keeps=1"), `expected keeps=1 in MD:\n${mdRun.stdout}`);
      assert.ok(
        mdRun.stdout.includes("[keeps-downgrade]") && mdRun.stdout.includes(FIRE_RES_ID),
        `expected [keeps-downgrade] warning in MD:\n${mdRun.stdout}`,
      );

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
