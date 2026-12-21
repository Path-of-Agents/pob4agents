// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import {
  buildQueryFromSpecialJewelDescriptor,
  computeClosedHourTs,
  isKnownTrade2StatId,
} from "@pob4agents/market";
import { type CliCommandContext, DefaultCommandRegistry } from "@pob4agents/pob2-cli";
import {
  collectKnownTrade2StatIds,
  runJewelRadarTradeSearch,
} from "../src/cli/commands/builds/tree_jewel_trade.js";
import { captureCli } from "./support/cli.js";

function parseJsonUnknown(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed = parseJsonUnknown(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const META_DIVINE = "Metadata/Items/Currency/CurrencyModValues";
const META_EXALTED = "Metadata/Items/Currency/CurrencyAddModToRare";
const META_CHAOS = "Metadata/Items/Currency/CurrencyRerollRare";

function seedCachedCx(cacheDir: string, divineExRatio = 255): void {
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
        volume_traded: { [META_CHAOS]: 500, [META_EXALTED]: 500 * 11 },
        lowest_ratio: { [META_CHAOS]: 1, [META_EXALTED]: 11 },
        highest_ratio: { [META_CHAOS]: 1, [META_EXALTED]: 11 },
      },
    ],
  };
  fs.writeFileSync(
    path.join(cxDir, `cx_poe2_intl_${hourTs}.json.gz`),
    zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8")),
  );
}

const WAND_TEXT = [
  "Item Class: Wands",
  "Rarity: Magic",
  "Attuned Wand",
  "--------",
  "Item Level: 82",
  "--------",
  "78% increased Spell Damage",
].join("\n");

describe("Wave 4 CLI Polish — Live CX in craft odds/plan/next & Cookie Warning Forwarding", () => {
  it("wires resolveCliCxPriceBook into craft odds, craft plan, and craft next (cached CX & offline fallback)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-w4-craft-cx-"));
    try {
      const liveCache = path.join(tmpDir, "cache-live");
      const emptyCache = path.join(tmpDir, "cache-empty");
      fs.mkdirSync(emptyCache, { recursive: true });
      seedCachedCx(liveCache, 255);

      const liveEnv: NodeJS.ProcessEnv = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_CACHE_DIR: liveCache,
      };
      const emptyEnv: NodeJS.ProcessEnv = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_CACHE_DIR: emptyCache,
      };

      const oddsLive = await captureCli(
        [
          "craft",
          "odds",
          "--base",
          "Attuned Wand",
          "--ilvl",
          "82",
          "--want",
          "T2 Spell Damage",
          "--league",
          "Standard",
          "--offline",
          "--json",
        ],
        { env: liveEnv },
      );
      assert.equal(oddsLive.code, 0, oddsLive.stdout + oddsLive.stderr);
      assert.match(String(parseJsonRecord(oddsLive.stdout).cxSource ?? ""), /ggg_cx_api/);

      const planLive = await captureCli(
        [
          "craft",
          "plan",
          "--base",
          "Attuned Wand",
          "--ilvl",
          "82",
          "--want",
          "T2 Spell Damage",
          "--league",
          "Standard",
          "--sims",
          "30",
          "--offline",
          "--json",
        ],
        { env: liveEnv },
      );
      assert.equal(planLive.code, 0, planLive.stdout + planLive.stderr);
      assert.match(String(parseJsonRecord(planLive.stdout).cxSource ?? ""), /ggg_cx_api/);

      const nextLive = await captureCli(
        [
          "craft",
          "next",
          "--text",
          WAND_TEXT,
          "--want",
          "T2 Cast Speed",
          "--league",
          "Standard",
          "--sims",
          "30",
          "--offline",
          "--json",
        ],
        { env: liveEnv },
      );
      assert.equal(nextLive.code, 0, nextLive.stdout + nextLive.stderr);
      assert.match(String(parseJsonRecord(nextLive.stdout).cxSource ?? ""), /ggg_cx_api/);

      const planFallback = await captureCli(
        [
          "craft",
          "plan",
          "--base",
          "Attuned Wand",
          "--ilvl",
          "82",
          "--want",
          "T2 Spell Damage",
          "--league",
          "Standard",
          "--sims",
          "20",
          "--offline",
          "--json",
        ],
        { env: emptyEnv },
      );
      assert.equal(planFallback.code, 0, planFallback.stdout + planFallback.stderr);
      assert.equal(parseJsonRecord(planFallback.stdout).cxSource, "offline_baseline");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("forwards explicit expired-cookie warning (0 echo) through craft buy-vs-craft and craft plan|next --compare-market", async () => {
    const secretCookie = "CraftPolishCnSecretToken777";
    const server = http.createServer((req, res) => {
      const echoed = String(req.headers.cookie ?? "");
      res.writeHead(401, { "Content-Type": "application/json", Connection: "close" });
      res.end(
        JSON.stringify({
          error: {
            code: 8,
            message: `Invalid request cookie ${echoed}`,
          },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-w4-craft-401-"));
    const baseEnv: NodeJS.ProcessEnv = {
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_CACHE_DIR: path.join(tmpDir, "cache"),
      POB2_CN_TRADE_BASE_URL: `http://127.0.0.1:${addr.port}`,
      POB2_CN_POESESSID: secretCookie,
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
    };

    try {
      const bvcRes = await captureCli(
        [
          "craft",
          "buy-vs-craft",
          "--base",
          "Attuned Wand",
          "--ilvl",
          "82",
          "--want",
          "T2 Spell Damage",
          "--realm",
          "cn",
          "--league",
          "Standard",
          "--sims",
          "20",
          "--json",
        ],
        { env: baseEnv },
      );
      assert.equal(bvcRes.code, 0, bvcRes.stdout + bvcRes.stderr);
      assert.ok(!bvcRes.stdout.includes(secretCookie));
      assert.ok(!bvcRes.stderr.includes(secretCookie));
      const bvcObj = parseJsonRecord(bvcRes.stdout);
      const bvcWarnings = isUnknownArray(bvcObj.warnings) ? bvcObj.warnings : [];
      assert.ok(
        bvcWarnings.some((w) => typeof w === "string" && /POB2_CN_POESESSID/.test(w)),
        `Expected POB2_CN_POESESSID expiry warning in craft buy-vs-craft, got: ${JSON.stringify(bvcWarnings)}`,
      );

      const planCmpRes = await captureCli(
        [
          "craft",
          "plan",
          "--base",
          "Attuned Wand",
          "--ilvl",
          "82",
          "--want",
          "T2 Spell Damage",
          "--compare-market",
          "--realm",
          "cn",
          "--league",
          "Standard",
          "--sims",
          "20",
          "--json",
        ],
        { env: baseEnv },
      );
      assert.equal(planCmpRes.code, 0, planCmpRes.stdout + planCmpRes.stderr);
      assert.ok(!planCmpRes.stdout.includes(secretCookie));
      const planCmpObj = parseJsonRecord(planCmpRes.stdout);
      const planWarnings = isUnknownArray(planCmpObj.warnings) ? planCmpObj.warnings : [];
      assert.ok(
        planWarnings.some((w) => typeof w === "string" && /POB2_CN_POESESSID/.test(w)),
        `Expected POB2_CN_POESESSID expiry warning in craft plan --compare-market, got: ${JSON.stringify(planWarnings)}`,
      );

      const nextCmpMd = await captureCli(
        [
          "craft",
          "next",
          "--text",
          WAND_TEXT,
          "--want",
          "T2 Cast Speed",
          "--compare-market",
          "--realm",
          "cn",
          "--league",
          "Standard",
          "--sims",
          "20",
        ],
        { env: baseEnv },
      );
      assert.equal(nextCmpMd.code, 0, nextCmpMd.stdout + nextCmpMd.stderr);
      assert.ok(!nextCmpMd.stdout.includes(secretCookie));
      assert.match(nextCmpMd.stdout, /POB2_CN_POESESSID/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("retains valid 1.0 jewel option variants on cropped trade2_meta while keeping 1.0 drift fallback", async () => {
    const known = collectKnownTrade2StatIds(
      ["explicit.stat_3642528642|4", "explicit.stat_2422708892|33369"],
      ["explicit.stat_2954116742|1546"],
    );
    assert.equal(known.has("explicit.stat_3642528642|4"), true);
    assert.equal(known.has("explicit.stat_3642528642"), true);
    assert.equal(known.has("explicit.stat_2422708892"), true);
    assert.equal(isKnownTrade2StatId("explicit.stat_3642528642|6", known), true);
    assert.equal(isKnownTrade2StatId("explicit.stat_2422708892|46742", known), true);
    assert.equal(isKnownTrade2StatId("explicit.stat_9999999999|6", known), false);
    assert.equal(isKnownTrade2StatId("drifted_1_0", known), false);

    const cmOk = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "Controlled Metamorphosis",
        uniqueName: "Controlled Metamorphosis",
        baseType: "Diamond",
        statDomain: "explicit",
        statFilters: [{ id: "explicit.stat_3642528642|6" }],
      },
      { realm: "cn", league: "Standard", knownStatIds: known },
    );
    assert.equal(cmOk.fellBackToUniqueNameOnly, undefined);
    assert.equal(cmOk.warnings, undefined);
    assert.equal(cmOk.queryPayload.query.stats?.[0]?.filters[0]?.id, "explicit.stat_3642528642|6");

    const drifted = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "Controlled Metamorphosis",
        uniqueName: "Controlled Metamorphosis",
        baseType: "Diamond",
        statDomain: "explicit",
        statFilters: [{ id: "explicit.stat_9999999999|6" }],
      },
      { realm: "cn", league: "Standard", knownStatIds: known },
    );
    assert.equal(drifted.fellBackToUniqueNameOnly, true);
    assert.ok(drifted.warnings?.some((w) => w.includes("[1.0-stat-drift]")));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-jewel-drift-"));
    try {
      const ctx: CliCommandContext = {
        command: "tree",
        rawArgv: ["tree", "jewel-radar", "--trade", "--offline", "--json"],
        subArgs: ["jewel-radar", "--trade"],
        flags: {
          json: true,
          compact: false,
          fields: undefined,
          section: undefined,
          outPath: undefined,
          redTextAck: undefined,
          autonomous: false,
          offline: true,
          quiet: false,
          help: false,
          version: false,
        },
        version: "0.1.0-test",
        io: {
          stdout: () => {},
          stderr: () => {},
        },
        options: {
          cwd: process.cwd(),
          env: { POB2_OFFLINE: "1", POB2_RUNTIME_DIR: tmpDir },
          runtimeDir: tmpDir,
        },
        cwd: process.cwd(),
        env: { POB2_OFFLINE: "1", POB2_RUNTIME_DIR: tmpDir },
        runtimeDir: tmpDir,
        registry: new DefaultCommandRegistry(),
      };
      const radarRes: Record<string, unknown> = {
        tradeDescriptors: [
          {
            jewelFamily: "Controlled Metamorphosis",
            uniqueName: "Controlled Metamorphosis",
            baseType: "Diamond",
            statFilters: [{ id: "explicit.stat_3642528642|6" }],
          },
          {
            jewelFamily: "From Nothing",
            uniqueName: "From Nothing",
            baseType: "Diamond",
            statFilters: [{ id: "explicit.stat_2422708892|46742" }],
          },
          {
            jewelFamily: "Controlled Metamorphosis",
            uniqueName: "Controlled Metamorphosis",
            baseType: "Diamond",
            statFilters: [{ id: "explicit.stat_9999999999|6" }],
          },
        ],
      };
      const att = await runJewelRadarTradeSearch(ctx, radarRes, {
        realm: "cn",
        league: "Standard",
      });
      assert.equal(att.report.results.length, 3);
      const validCm = att.report.results[0];
      const validFn = att.report.results[1];
      const driftedRow = att.report.results[2];
      assert.ok(validCm && validFn && driftedRow);
      assert.equal(validCm.fellBackToUniqueNameOnly ?? false, false);
      assert.equal(
        validCm.warnings.some((w) => w.includes("[1.0-stat-drift]")),
        false,
        `Unexpected drift warning on valid Controlled Metamorphosis: ${JSON.stringify(validCm.warnings)}`,
      );
      assert.equal(validFn.fellBackToUniqueNameOnly ?? false, false);
      assert.equal(
        validFn.warnings.some((w) => w.includes("[1.0-stat-drift]")),
        false,
        `Unexpected drift warning on valid From Nothing: ${JSON.stringify(validFn.warnings)}`,
      );
      assert.equal(driftedRow.fellBackToUniqueNameOnly, true);
      assert.ok(
        driftedRow.warnings.some((w) => w.includes("[1.0-stat-drift]")),
        `Expected [1.0-stat-drift] warning on drifted base stat_id, got: ${JSON.stringify(driftedRow.warnings)}`,
      );

      const intlAtt = await runJewelRadarTradeSearch(
        ctx,
        {
          tradeDescriptors: [
            {
              jewelFamily: "Controlled Metamorphosis",
              uniqueName: "Controlled Metamorphosis",
              baseType: "Diamond",
              statFilters: [{ id: "explicit.stat_3642528642|6" }],
            },
            {
              jewelFamily: "Undying Hate",
              uniqueName: "Undying Hate",
              baseType: "Timeless Jewel",
              statFilters: [{ id: "explicit.stat_3418580811|24" }],
            },
          ],
        },
        { realm: "intl", league: "Conquerors of Wraeclast" },
      );
      assert.equal(intlAtt.report.results.length, 2);
      assert.equal(intlAtt.report.results[0]?.fellBackToUniqueNameOnly ?? false, false);
      assert.equal(intlAtt.report.results[1]?.fellBackToUniqueNameOnly ?? false, false);
      assert.ok((intlAtt.report.results[1]?.r01Disclosure ?? "").includes("R-01"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
