// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { decodeTrade2Shortlink } from "@pob4agents/market";
import { lockSecurableQuery, type Trade2StatCatalog } from "@pob4agents/market/pure";
import type { HttpTransport } from "@pob4agents/platform";
import type { CliRunOptions } from "@pob4agents/pob2-cli";
import {
  buildCraftTargetStatGroups,
  buildExplicitStatIndex,
} from "../src/cli/commands/trade/craft_pricer_stats.js";
import {
  sanitizeRecommendQueryKeeps,
  validateRecommendUserQuery,
} from "../src/cli/commands/trade/recommend_keeps.js";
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

describe("CLI Trade2 usability, security redaction, help examples, and craft pricer sign handling", () => {
  it("preserves full filters on --query @file (including misplaced top-level filters) and surfaces real HTTP status on L0 degradation", async () => {
    const tmp = makeTempDir("pob2-cli-t1-");
    try {
      const queryPath = path.join(tmp, "boots_es.json");
      fs.writeFileSync(
        queryPath,
        JSON.stringify({
          query: {
            status: { option: "online" },
            stats: [],
          },
          filters: {
            type_filters: { filters: { category: { option: "armour.boots" } } },
            equipment_filters: { filters: { es: { min: 250 } } },
          },
        }),
        "utf8",
      );

      const errTransport: HttpTransport = async (req) => {
        if (req.url.includes("/api/trade2/search/")) {
          return {
            status: 400,
            headers: { "content-type": "application/json" },
            body: Buffer.from(
              JSON.stringify({ error: { code: 2, message: "Invalid equipment filter field" } }),
              "utf8",
            ),
          };
        }
        return { status: 404, headers: {}, body: Buffer.from("{}", "utf8") };
      };

      const res = await captureCli(
        ["trade", "search", "--query", `@${queryPath}`, "--league", "Standard", "--json"],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp }, httpTransport: errTransport },
      );
      assert.equal(res.code, 0, res.stderr);
      const out = parseJsonObj(res.stdout);
      assert.equal(out.tier, "L0");
      assert.equal(out.httpStatus, 400);
      assert.equal(out.errorCode, 2);
      assert.ok(String(out.errorMessage).includes("Invalid equipment filter field"));
      assert.equal("rawEntries" in out, false);

      const decoded = decodeTrade2Shortlink(String(out.tradeUrl));
      assert.equal(decoded.query.status.option, "securable");
      assert.equal(decoded.query.filters?.type_filters?.filters?.category?.option, "armour.boots");
      assert.deepEqual(decoded.query.filters?.equipment_filters?.filters?.es, { min: 250 });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports --category, warns on --type Ring, renders live listings with Base Type column, and strips rawEntries/hideout_token from --json", async () => {
    const tmp = makeTempDir("pob2-cli-t2-t3-");
    const liveTransport: HttpTransport = async (req) => {
      if (req.url.includes("/api/trade2/search/")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({ id: "q_ring", total: 1, result: ["item_ring_1"] }),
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
                  id: "item_ring_1",
                  listing: {
                    price: { amount: 15, currency: "exalted" },
                    account: { name: "ring_seller" },
                    hideout_token: "eyJhbGciOiJIUzI1NiJ9.MUST_NOT_LEAK_JWT.sig",
                    whisper: "@ring_seller secret whisper",
                  },
                  item: {
                    name: "Bramble Coil",
                    typeLine: "Breach Ring",
                    baseType: "Breach Ring",
                    rarity: "Rare",
                    ilvl: 83,
                    explicitMods: ["+85 to maximum Life", "+40% to Fire Resistance"],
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
      // --category ring alias -> accessory.ring; Markdown shows listings table with Base Type column
      const mdRes = await captureCli(
        ["trade", "search", "--category", "ring", "--league", "Standard"],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp }, httpTransport: liveTransport },
      );
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("| # | Name | Base Type | iLvl | Price | Mods |"));
      assert.ok(mdRes.stdout.includes("Bramble Coil"));
      assert.ok(mdRes.stdout.includes("Breach Ring"));
      assert.ok(mdRes.stdout.includes("15 exalted"));

      // --json MUST NOT expose rawEntries or hideout_token JWT
      const jsonRes = await captureCli(
        ["trade", "search", "--category", "ring", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp }, httpTransport: liveTransport },
      );
      assert.equal(jsonRes.code, 0, jsonRes.stderr);
      assert.equal(jsonRes.stdout.includes("rawEntries"), false);
      assert.equal(jsonRes.stdout.includes("hideout_token"), false);
      assert.equal(jsonRes.stdout.includes("MUST_NOT_LEAK_JWT"), false);
      const out = parseJsonObj(jsonRes.stdout);
      assert.ok(isRecord(out.queryPayload) && isRecord(out.queryPayload.query));
      const filters = isRecord(out.queryPayload.query.filters)
        ? out.queryPayload.query.filters
        : {};
      const typeFilters = isRecord(filters.type_filters) ? filters.type_filters : {};
      const tfInner = isRecord(typeFilters.filters) ? typeFilters.filters : {};
      assert.deepEqual(tfInner.category, { option: "accessory.ring" });

      // --type Ring emits actionable --category warning
      const ringTypeRes = await captureCli(
        ["trade", "search", "--type", "Ring", "--offline", "--json"],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp } },
      );
      assert.equal(ringTypeRes.code, 0, ringTypeRes.stderr);
      const ringOut = parseJsonObj(ringTypeRes.stdout);
      assert.ok(
        Array.isArray(ringOut.warnings) &&
          ringOut.warnings.some((w) => String(w).includes("--category accessory.ring")),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("exits non-zero when live trade search persistently returns total:null (T-7) and exposes examples in help trade search (T-5)", async () => {
    const tmp = makeTempDir("pob2-cli-t5-t7-");
    const nullTotalTransport: HttpTransport = async (req) => {
      if (req.url.includes("/api/trade2/search/")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify({ id: "q_broken", total: null, result: [] }), "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.from("{}", "utf8") };
    };
    try {
      const failRes = await captureCli(
        ["trade", "search", "--category", "accessory.ring", "--league", "Standard", "--json"],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp }, httpTransport: nullTotalTransport },
      );
      assert.notEqual(failRes.code, 0);
      assert.ok(`${failRes.stdout}\n${failRes.stderr}`.includes("total=null"));

      const helpRes = await captureCli(["help", "trade", "search"]);
      assert.equal(helpRes.code, 0, helpRes.stderr);
      assert.ok(helpRes.stdout.includes("Examples:"));
      assert.ok(helpRes.stdout.includes("<="));
      assert.ok(helpRes.stdout.includes("--stat-group count"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves negative sign in craft_pricer_stats instead of swallowing it via Math.abs", () => {
    const index = buildExplicitStatIndex(
      new Map([
        ["explicit.stat_1", "# to Total Mana Cost of Skills"],
        ["explicit.stat_2", "+# to maximum Life"],
      ]),
    );
    const compiled = buildCraftTargetStatGroups(
      index,
      ["(-10--5) to Total Mana Cost of Skills", "+(70-90) to maximum Life"],
      undefined,
    );
    assert.equal(compiled.allTargetsMapped, true);
    const andGroup = compiled.statGroups[0];
    assert.ok(andGroup !== undefined);
    assert.deepEqual(andGroup.filters, [
      { id: "explicit.stat_1", value: { max: -5 } },
      { id: "explicit.stat_2", value: { min: 70 } },
    ]);
  });

  it("validates trade recommend keeps against live/cache stat catalog, mapping known fallbacks and skipping unknown IDs", () => {
    const queryWithKeeps = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 12 },
            filters: [{ id: "explicit.stat_3299347043", value: { weight: 1.5 } }],
          },
          {
            type: "and",
            filters: [
              { id: "pseudo.pseudo_total_fire_resistance", value: { min: 30 } },
              { id: "pseudo.pseudo_total_strength", value: { min: 20 } },
              { id: "explicit.stat_9999999999", value: { min: 1 } },
            ],
          },
        ],
      },
    });
    const plan = {
      branch: "endgame_secant",
      branchReason: "cap_saturation",
      minWeight: 12,
      keeps: [
        { id: "pseudo.pseudo_total_fire_resistance", min: 30 },
        { id: "pseudo.pseudo_total_strength", min: 20 },
      ],
      otherBases: [],
    };
    const cacheCatalog: Trade2StatCatalog = {
      entries: [],
      byId: new Map(),
      byExactNormalizedText: new Map(),
      optionEntriesByExactNormalizedText: new Map(),
    };
    const cacheTextById = new Map<string, string>([
      ["explicit.stat_3299347043", "+# to maximum Life"],
      ["explicit.stat_3372524247", "+#% to Fire Resistance"],
    ]);
    const cacheRes = sanitizeRecommendQueryKeeps(queryWithKeeps, plan, {
      source: "cache",
      statCatalog: cacheCatalog,
      statTextById: cacheTextById,
      intlStatTextById: cacheTextById,
    });
    const andGroup = cacheRes.query.query.stats?.find((g) => g.type === "and");
    assert.deepEqual(andGroup?.filters, [{ id: "explicit.stat_3372524247", value: { min: 30 } }]);
    assert.deepEqual(cacheRes.weightedPlan?.keeps, [{ id: "explicit.stat_3372524247", min: 30 }]);
    assert.ok(
      cacheRes.warnings.some((w) =>
        w.includes("Mapped missing keep stat 'pseudo.pseudo_total_fire_resistance'"),
      ),
    );
    assert.ok(
      cacheRes.warnings.some((w) =>
        w.includes("Skipped unknown keep stat 'pseudo.pseudo_total_strength'"),
      ),
    );
    assert.ok(
      cacheRes.warnings.some((w) =>
        w.includes("Skipped unknown keep stat 'explicit.stat_9999999999'"),
      ),
    );

    // Offline fixture MUST NOT strip keeps (I-4 invariant)
    const fixtureRes = sanitizeRecommendQueryKeeps(queryWithKeeps, plan, {
      source: "fixture",
      statCatalog: cacheCatalog,
      statTextById: cacheTextById,
      intlStatTextById: cacheTextById,
    });
    assert.equal(fixtureRes.warnings.length, 0);
    assert.equal(fixtureRes.query.query.stats?.find((g) => g.type === "and")?.filters.length, 3);
  });

  it("handles pseudo->explicit keep collisions with weak lower bounds, conflicting upper bounds, and leading disabled filters", () => {
    const cacheCatalog: Trade2StatCatalog = {
      entries: [],
      byId: new Map(),
      byExactNormalizedText: new Map(),
      optionEntriesByExactNormalizedText: new Map(),
    };
    const cacheTextById = new Map<string, string>([
      ["explicit.stat_3372524247", "+#% to Fire Resistance"],
      ["explicit.stat_4220027924", "+#% to Cold Resistance"],
      ["explicit.stat_1671376347", "+#% to Lightning Resistance"],
    ]);
    const bundle = {
      source: "cache" as const,
      statCatalog: cacheCatalog,
      statTextById: cacheTextById,
      intlStatTextById: cacheTextById,
    };

    const query = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "and",
            filters: [
              { id: "explicit.stat_3372524247", value: { min: 10, max: 50 } },
              { id: "pseudo.pseudo_total_fire_resistance", value: { min: 30 } },
              { id: "explicit.stat_4220027924", value: { max: 20 } },
              { id: "pseudo.pseudo_total_cold_resistance", value: { min: 30 } },
              { id: "explicit.stat_1671376347", disabled: true, value: { min: 5 } },
              { id: "pseudo.pseudo_total_lightning_resistance", value: { min: 25 } },
            ],
          },
        ],
      },
    });
    const plan = {
      branch: "endgame_secant",
      branchReason: "cap_saturation",
      minWeight: 10,
      keeps: [
        { id: "pseudo.pseudo_total_fire_resistance", min: 30 },
        { id: "pseudo.pseudo_total_cold_resistance", min: 30 },
        { id: "pseudo.pseudo_total_lightning_resistance", min: 25 },
      ],
      otherBases: [],
    };

    const res = sanitizeRecommendQueryKeeps(query, plan, bundle);
    const andFilters = res.query.query.stats?.find((g) => g.type === "and")?.filters ?? [];
    assert.deepEqual(andFilters, [
      { id: "explicit.stat_3372524247", value: { min: 30, max: 50 } },
      { id: "explicit.stat_4220027924", value: { max: 20 } },
      { id: "explicit.stat_1671376347", disabled: true, value: { min: 5 } },
      { id: "explicit.stat_1671376347", value: { min: 25 } },
    ]);
    assert.deepEqual(res.weightedPlan?.keeps, [
      { id: "explicit.stat_3372524247", min: 30 },
      { id: "explicit.stat_1671376347", min: 25 },
    ]);
    assert.ok(
      res.warnings.some(
        (w) =>
          w.includes("[keeps-conflict]") &&
          w.includes("pseudo.pseudo_total_cold_resistance") &&
          w.includes("max<=20"),
      ),
    );
  });

  it("preserves user --query @file dual bounds, distinct options, and disabled entries intact while rejecting unknown stat IDs", async () => {
    const tmp = makeTempDir("pob2-cli-rec-user-query-");
    const validQueryFile = path.join(tmp, "user_valid.json");
    const unknownQueryFile = path.join(tmp, "user_unknown.json");

    const userValidQuery = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "and",
            filters: [
              { id: "explicit.stat_3299347043", value: { min: 60 } },
              { id: "explicit.stat_3299347043", value: { max: 90 } },
              { id: "explicit.stat_555", value: { option: 1 } },
              { id: "explicit.stat_555", value: { option: 2 } },
              { id: "explicit.stat_3372524247", disabled: true, value: { min: 10 } },
              { id: "explicit.stat_3372524247", value: { min: 35 } },
            ],
          },
        ],
      },
    };
    fs.writeFileSync(validQueryFile, JSON.stringify(userValidQuery), "utf8");

    const userUnknownQuery = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "and",
            filters: [
              { id: "explicit.stat_3299347043", value: { min: 60 } },
              { id: "explicit.stat_9999999999", value: { min: 1 } },
            ],
          },
        ],
      },
    };
    fs.writeFileSync(unknownQueryFile, JSON.stringify(userUnknownQuery), "utf8");

    const postedBodies: Record<string, unknown>[] = [];
    const liveTransport: HttpTransport = async (req) => {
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
          body: Buffer.from(
            JSON.stringify({
              result: [
                {
                  id: "explicit",
                  entries: [
                    { id: "explicit.stat_3299347043", text: "+# to maximum Life" },
                    { id: "explicit.stat_3372524247", text: "+#% to Fire Resistance" },
                    {
                      id: "explicit.stat_555",
                      text: "Allocates #",
                      option: {
                        options: [
                          { id: 1, text: "Node A" },
                          { id: 2, text: "Node B" },
                        ],
                      },
                    },
                  ],
                },
              ],
            }),
            "utf8",
          ),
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
        }
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify({ id: "q_user_ok", total: 0, result: [] }), "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.from("{}", "utf8") };
    };

    try {
      const okRes = await captureCli(
        [
          "trade",
          "recommend",
          "--slot",
          "Ring 1",
          "--league",
          "Standard",
          "--query",
          `@${validQueryFile}`,
          "--json",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp }, httpTransport: liveTransport },
      );
      assert.equal(okRes.code, 0, okRes.stderr);
      assert.equal(postedBodies.length, 1);
      const postedQuery = isRecord(postedBodies[0]?.query) ? postedBodies[0].query : {};
      const postedStats = Array.isArray(postedQuery.stats) ? postedQuery.stats : [];
      const firstAnd = isRecord(postedStats[0]) ? postedStats[0] : {};
      assert.deepEqual(firstAnd.filters, userValidQuery.query.stats[0]?.filters);

      const badRes = await captureCli(
        [
          "trade",
          "recommend",
          "--slot",
          "Ring 1",
          "--league",
          "Standard",
          "--query",
          `@${unknownQueryFile}`,
          "--json",
        ],
        { runtimeDir: tmp, env: { POB2_RUNTIME_DIR: tmp }, httpTransport: liveTransport },
      );
      assert.notEqual(badRes.code, 0);
      assert.ok(`${badRes.stdout}\n${badRes.stderr}`.includes("explicit.stat_9999999999"));
      assert.equal(postedBodies.length, 1, "unknown user stat ID must fail before POSTing");

      const liveCatalog: Trade2StatCatalog = {
        entries: [],
        byId: new Map(),
        byExactNormalizedText: new Map(),
        optionEntriesByExactNormalizedText: new Map(),
      };
      const knownMap = new Map<string, string>([
        ["explicit.stat_3299347043", "+# to maximum Life"],
      ]);
      assert.throws(
        () =>
          validateRecommendUserQuery(lockSecurableQuery(userUnknownQuery), {
            source: "live",
            statCatalog: liveCatalog,
            statTextById: knownMap,
            intlStatTextById: knownMap,
          }),
        /explicit\.stat_9999999999/,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
