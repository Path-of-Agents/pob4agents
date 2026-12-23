// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { orchestrateCraftV2 } from "@pob4agents/analyzer";
import { isRecord } from "@pob4agents/core";
import { createCraftingState } from "@pob4agents/craft";
import { buildItemPricerQuery } from "@pob4agents/market/pure";
import { loadCraftEngine, loadCraftJackpotWhitelist } from "../src/assets/data_loader.js";
import {
  buildCraftTargetStatGroups,
  buildExplicitStatIndex,
  normalizeTrade2StatTemplate,
} from "../src/cli/commands/trade/craft_pricer_stats.js";
import { createCliSecurableMarketPricer } from "../src/cli/commands/trade/helpers.js";
import type { CliCommandContext } from "../src/cli/types.js";
import { captureCli } from "./support/cli.js";

describe("pob2 craft plan-v2 / next-v2 round-4 CLI & pricer guards", () => {
  it("rejects unknown jackpot family, empty --flex, blank numeric flags, [Mirrored], and PoE1 items", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-v2-r4-guards-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const badFamFile = path.join(runtimeDir, "bad_fam_jp.json");
      fs.writeFileSync(
        badFamFile,
        JSON.stringify({
          schemaVersion: 2,
          patch: "0.5.5",
          defaultResaleHaircut: 1.0,
          minNetRestartCostEx: 0.05,
          entries: [
            {
              id: "bad_fam",
              baseSlugs: ["Wands"],
              label: "typo",
              minRarity: "MAGIC",
              requiredFamilies: ["SpellDamge"],
              matchMode: "any",
              maxDisplayTier: 1,
            },
          ],
        }),
        "utf8",
      );
      const badFamRes = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Attuned Wand",
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--jackpot-file",
          badFamFile,
          "--json",
        ],
        { env },
      );
      assert.equal(badFamRes.code, 1);
      assert.ok(badFamRes.stdout.includes("POE2-INVALID-ARGS"));

      const emptyFlexRes = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Attuned Wand",
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--flex",
          "2:",
          "--json",
        ],
        { env },
      );
      assert.equal(emptyFlexRes.code, 1);

      const blankNumRes = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Attuned Wand",
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--buy-price=",
          "--json",
        ],
        { env },
      );
      assert.equal(blankNumRes.code, 1);

      const blankJpFileRes = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Attuned Wand",
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--jackpot-file=",
          "--json",
        ],
        { env },
      );
      assert.equal(blankJpFileRes.code, 1);
      assert.ok(blankJpFileRes.stdout.includes("POE2-INVALID-ARGS"));

      const bracketMirrorFile = path.join(runtimeDir, "bracket_mirror.txt");
      fs.writeFileSync(
        bracketMirrorFile,
        [
          "Rarity: Rare",
          "Copy Wand",
          "Attuned Wand",
          "Item Level: 82",
          "--------",
          "[Mirrored]",
        ].join("\n"),
        "utf8",
      );
      const mirrorRes = await captureCli(
        [
          "craft",
          "next-v2",
          "--file",
          bracketMirrorFile,
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--json",
        ],
        { env },
      );
      assert.equal(mirrorRes.code, 1);
      assert.ok(mirrorRes.stdout.includes("POE2-INVALID-ARGS"));

      const poe1File = path.join(runtimeDir, "poe1_ring.txt");
      fs.writeFileSync(
        poe1File,
        [
          "Rarity: Rare",
          "Doom Coil",
          "Sapphire Ring",
          "Item Level: 82",
          "--------",
          "Sockets: R-G-B",
          "Shaper Item",
        ].join("\n"),
        "utf8",
      );
      const poe1Res = await captureCli(
        ["craft", "next-v2", "--file", poe1File, "--want", "T2 maximum Life", "--json"],
        { env },
      );
      assert.equal(poe1Res.code, 1);
      assert.ok(poe1Res.stdout.includes("POE2-CROSS-GAME-BLOCK"));
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("rejects partial hybrid stat mapping and skips uncorrupted finished quotes for corruption finishers", async () => {
    const idx = buildExplicitStatIndex(new Map([["explicit.stat_acc", "+# to Accuracy Rating"]]));
    const hybrid = buildCraftTargetStatGroups(
      idx,
      ["+(100-150) to Accuracy Rating\n(10-15)% increased Attack Speed"],
      undefined,
    );
    assert.equal(hybrid.allTargetsMapped, false);
    assert.equal(hybrid.unmappedTargets.length, 1);

    const engine = loadCraftEngine();
    let finishedCalled = false;
    const res = await orchestrateCraftV2({
      engine,
      baseName: "Attuned Wand",
      ilvl: 82,
      goalSet: { mustHave: ["T2 Gain Extra Lightning Damage"] },
      finisher: { finalCorruptSuccessProb: 0.5 },
      pricer: {
        quoteNormalBase: async () => ({
          statusOption: "securable",
          authTier: "guest",
          medianEx: 4,
          lowEx: 3,
          sampleCount: 10,
          totalListings: 500,
        }),
        quoteFinishedItem: async () => {
          finishedCalled = true;
          return {
            statusOption: "securable",
            authTier: "guest",
            medianEx: 20,
            lowEx: 18,
            sampleCount: 5,
            statsFilterApplied: true,
          };
        },
      },
      nSims: 40,
      seed: 42,
    });
    assert.equal(finishedCalled, false);
    assert.equal(res.plan.buyPriceEx, null);
    assert.ok(res.warnings.some((w) => w.includes("finished-quote-skipped-corrupt")));

    // Deterministic corruption finisher (--corrupt-prob 1) must also skip uncorrupted finished quotes
    let detCorruptCalled = false;
    const detRes = await orchestrateCraftV2({
      engine,
      baseName: "Attuned Wand",
      ilvl: 82,
      goalSet: { mustHave: ["T2 Gain Extra Lightning Damage"] },
      finisher: { finalCorruptSuccessProb: 1.0 },
      pricer: {
        quoteFinishedItem: async () => {
          detCorruptCalled = true;
          return {
            statusOption: "securable",
            authTier: "guest",
            medianEx: 20,
            lowEx: 18,
            sampleCount: 5,
            statsFilterApplied: true,
          };
        },
      },
      nSims: 40,
      seed: 42,
    });
    assert.equal(detCorruptCalled, false);
    assert.equal(detRes.plan.buyPriceEx, null);

    // Maintainer P1: legacy v1 pricer query stays byte-exact (no rarity/corrupted/mirrored),
    // while v2 opt-in query applies rarityOption + corrupted=false + mirrored=false.
    const legacyQuery = buildItemPricerQuery({
      baseName: "Attuned Wand",
      ilvl: 82,
      fracturedOnly: false,
    });
    assert.equal(legacyQuery.query.filters?.type_filters, undefined);
    assert.deepEqual(legacyQuery.query.filters?.misc_filters?.filters, { ilvl: { min: 82 } });

    const v2Query = buildItemPricerQuery({
      baseName: "Attuned Wand",
      ilvl: 82,
      fracturedOnly: false,
      rarityOption: "nonunique",
      excludeCorruptedAndMirrored: true,
    });
    assert.deepEqual(v2Query.query.filters?.type_filters?.filters, {
      rarity: { option: "nonunique" },
    });
    assert.deepEqual(v2Query.query.filters?.misc_filters?.filters, {
      ilvl: { min: 82 },
      corrupted: { option: "false" },
      mirrored: { option: "false" },
    });

    // Maintainer P3-1: reversed tier + (local) suffix order strips cleanly
    assert.equal(
      normalizeTrade2StatTemplate("(105-119)% increased Spell Damage (<=T1) (local)"),
      "#% increased spell damage",
    );
  });

  it("gates quoteNormalBase for v1 vs v2, guards flex multi-ID double-count, skips Divine quotes, and aligns v1 compare basis", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-v2-r6-guards-"));
    try {
      const dummyCtx: CliCommandContext = {
        command: "craft",
        rawArgv: [],
        subArgs: [],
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
        version: "0.0.0-test",
        io: { stdout: () => undefined, stderr: () => undefined },
        options: { runtimeDir },
        env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
        cwd: process.cwd(),
        runtimeDir,
        registry: {
          register: () => undefined,
          get: () => undefined,
          list: () => [],
          formatBriefHelp: () => "",
          formatFullHelp: () => "",
          formatCommandHelp: () => null,
        },
      };
      const pricer = createCliSecurableMarketPricer(dummyCtx, "intl", "Standard");
      assert.equal(typeof pricer.quoteNormalBase, "function");
      assert.equal(typeof pricer.quoteFracturedBase, "function");
      const decodeQuery = (tradeUrl: string | undefined): Record<string, unknown> => {
        assert.ok(typeof tradeUrl === "string");
        const seg = new URL(tradeUrl).pathname.split("/").pop();
        assert.ok(seg !== undefined && seg.length > 0);
        return JSON.parse(zlib.gunzipSync(Buffer.from(seg, "base64url")).toString("utf8"));
      };

      // Legacy v1 quoteNormalBase (no requireStatFilters):
      // MUST emit exact main query shape (ilvl only, zero rarity/corrupted/mirrored)
      const legacyNormal = await pricer.quoteNormalBase?.({
        baseName: "Attuned Wand",
        ilvl: 82,
        targets: ["T2 Gain Extra Lightning Damage"],
        statusOption: "securable",
      });
      assert.ok(legacyNormal !== undefined);
      const legacyNormalQ = decodeQuery(legacyNormal.tradeUrl);
      assert.deepEqual(legacyNormalQ, {
        status: { option: "securable" },
        type: "Attuned Wand",
        stats: [],
        filters: { misc_filters: { filters: { ilvl: { min: 82 } } } },
      });

      const v2Normal = await pricer.quoteNormalBase?.({
        baseName: "Attuned Wand",
        ilvl: 82,
        targets: ["T2 Gain Extra Lightning Damage"],
        requireStatFilters: true,
        statusOption: "securable",
      });
      assert.ok(v2Normal !== undefined);
      const v2NormalQ = decodeQuery(v2Normal.tradeUrl);
      assert.deepEqual(v2NormalQ, {
        status: { option: "securable" },
        type: "Attuned Wand",
        stats: [],
        filters: {
          type_filters: { filters: { rarity: { option: "normal" } } },
          misc_filters: {
            filters: {
              ilvl: { min: 82 },
              corrupted: { option: "false" },
              mirrored: { option: "false" },
            },
          },
        },
      });

      // Flex group 1:1 stat ID guard: a candidate matching 2 Trade2 stat IDs must NOT count twice toward minCount=2
      const dupIdx = buildExplicitStatIndex(
        new Map([
          ["explicit.stat_es_local", "#% increased Energy Shield (local)"],
          ["explicit.stat_es_global", "#% increased Energy Shield"],
        ]),
      );
      const flexDup = buildCraftTargetStatGroups(
        dupIdx,
        [],
        [{ minCount: 2, targets: ["(50-70)% increased Energy Shield"] }],
      );
      assert.equal(flexDup.allTargetsMapped, false);
      assert.ok(flexDup.unmappedTargets.length >= 1);

      // Divine finisher (--divine-prob < 1) must skip automatic finished pricing
      const engine = loadCraftEngine();
      let divineQuoteCalled = false;
      const divineRes = await orchestrateCraftV2({
        engine,
        baseName: "Attuned Wand",
        ilvl: 82,
        goalSet: { mustHave: ["T2 Gain Extra Lightning Damage"] },
        finisher: { divineRollHitProb: 0.5 },
        pricer: {
          quoteFinishedItem: async () => {
            divineQuoteCalled = true;
            return {
              statusOption: "securable",
              authTier: "guest",
              medianEx: 25,
              lowEx: 20,
              sampleCount: 5,
              statsFilterApplied: true,
            };
          },
        },
        nSims: 40,
        seed: 42,
      });
      assert.equal(divineQuoteCalled, false);
      assert.equal(divineRes.plan.buyPriceEx, null);
      assert.ok(divineRes.warnings.some((w) => w.includes("finished-quote-skipped-divine")));

      // Owned NORMAL start --compare-v1 aligns recommendation with incremental expectedCostEx
      const wandBase = engine.resolveBase("Attuned Wand");
      const ownedNormal = createCraftingState(wandBase, 82, { rarity: "NORMAL" });
      const probeNoBuy = await orchestrateCraftV2({
        engine,
        baseName: "Attuned Wand",
        ilvl: 82,
        startingState: ownedNormal,
        goalSet: { mustHave: ["T2 Gain Extra Lightning Damage"] },
        baseCostEx: 50,
        compareWithV1: true,
        nSims: 60,
        seed: 42,
      });
      assert.ok(probeNoBuy.v1Comparison !== null);
      const midBuy = probeNoBuy.v1Comparison.expectedCostEx + 10;
      const ownedCompare = await orchestrateCraftV2({
        engine,
        baseName: "Attuned Wand",
        ilvl: 82,
        startingState: ownedNormal,
        goalSet: { mustHave: ["T2 Gain Extra Lightning Damage"] },
        baseCostEx: 50,
        buyPriceEx: midBuy,
        compareWithV1: true,
        nSims: 60,
        seed: 42,
      });
      assert.ok(ownedCompare.v1Comparison !== null);
      assert.equal(ownedCompare.v1Comparison.recommendation, "craft");

      // User-assumption jackpot credits skip --compare-v1 rather than labeling cross-basis delta as same-metric
      const jpDoc = loadCraftJackpotWhitelist();
      const jpCompare = await orchestrateCraftV2({
        engine,
        baseName: "Attuned Wand",
        ilvl: 82,
        goalSet: { mustHave: ["T2 Gain Extra Lightning Damage"] },
        enableJackpot: true,
        jackpotWhitelist: jpDoc,
        jackpotResaleOverridesEx: { wand_alt_gem_level_t1: 400 },
        compareWithV1: true,
        nSims: 60,
        seed: 42,
      });
      assert.equal(jpCompare.plan.jackpotValuationSource, "user_assumption");
      assert.equal(jpCompare.v1Comparison, null);
      assert.ok(jpCompare.warnings.some((w) => w.includes("compare-v1-skipped")));
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("documents market flags in craft plan-v2 / next-v2 --help", async () => {
    const expectedFlags = [
      "--compare-market",
      "--buy-price",
      "--base-cost",
      "--fractured-buyout",
      "--fractured-target",
    ] as const;
    for (const sub of ["plan-v2", "next-v2"] as const) {
      const res = await captureCli(["craft", sub, "--help"], {
        env: { POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(res.code, 0, res.stderr || res.stdout);
      for (const flag of expectedFlags) {
        assert.ok(res.stdout.includes(flag), `craft ${sub} --help missing ${flag}:\n${res.stdout}`);
      }
    }
  });

  it("warns when --base-rarity magic|any is used without --compare-market while staying quiet for normal or with --compare-market", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-v2-base-rarity-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const readWarnings = (rawJson: string): readonly string[] => {
        const parsed: unknown = JSON.parse(rawJson);
        assert.ok(isRecord(parsed) && Array.isArray(parsed.warnings));
        return parsed.warnings.filter((w): w is string => typeof w === "string");
      };

      for (const rarity of ["magic", "any"] as const) {
        const jsonRes = await captureCli(
          [
            "craft",
            "plan-v2",
            "--base",
            "Attuned Wand",
            "--want",
            "T2 Gain Extra Lightning Damage",
            "--base-rarity",
            rarity,
            "--sims",
            "40",
            "--json",
          ],
          { env },
        );
        assert.equal(jsonRes.code, 0, jsonRes.stderr || jsonRes.stdout);
        const warnings = readWarnings(jsonRes.stdout);
        assert.ok(
          warnings.some(
            (w) =>
              w.includes("[base-rarity-ignored]") &&
              w.includes(`--base-rarity ${rarity}`) &&
              w.includes("--compare-market"),
          ),
          `Expected [base-rarity-ignored] warning in JSON for --base-rarity ${rarity}: ${JSON.stringify(warnings)}`,
        );

        const mdRes = await captureCli(
          [
            "craft",
            "plan-v2",
            "--base",
            "Attuned Wand",
            "--want",
            "T2 Gain Extra Lightning Damage",
            "--base-rarity",
            rarity,
            "--sims",
            "40",
          ],
          { env },
        );
        assert.equal(mdRes.code, 0, mdRes.stderr || mdRes.stdout);
        assert.ok(
          mdRes.stdout.includes("[base-rarity-ignored]") &&
            mdRes.stdout.includes(`--base-rarity ${rarity}`),
          `Expected [base-rarity-ignored] warning in Markdown for --base-rarity ${rarity}:\n${mdRes.stdout}`,
        );
      }

      // --base-rarity normal without --compare-market must NOT emit [base-rarity-ignored].
      const normalRes = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Attuned Wand",
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--base-rarity",
          "normal",
          "--sims",
          "40",
          "--json",
        ],
        { env },
      );
      assert.equal(normalRes.code, 0, normalRes.stderr || normalRes.stdout);
      assert.equal(
        readWarnings(normalRes.stdout).some((w) => w.includes("[base-rarity-ignored]")),
        false,
      );

      // With --compare-market active, --base-rarity magic must NOT emit [base-rarity-ignored].
      const withMarketRes = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Attuned Wand",
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--base-rarity",
          "magic",
          "--compare-market",
          "--sims",
          "40",
          "--json",
        ],
        { env },
      );
      assert.equal(withMarketRes.code, 0, withMarketRes.stderr || withMarketRes.stdout);
      const marketWarnings = readWarnings(withMarketRes.stdout);
      assert.equal(
        marketWarnings.some((w) => w.includes("[base-rarity-ignored]")),
        false,
      );
      assert.ok(
        marketWarnings.some((w) => w.includes("[base-rarity-reference]")),
        `Expected [base-rarity-reference] when --compare-market is active: ${JSON.stringify(marketWarnings)}`,
      );

      // craft next-v2 with --base-rarity magic and without --compare-market must warn without
      // falsely claiming white-base start or self-referentially suggesting `craft next-v2`.
      const magicWandFile = path.join(runtimeDir, "magic_wand.txt");
      fs.writeFileSync(
        magicWandFile,
        [
          "Rarity: Magic",
          "Attuned Wand",
          "Item Level: 82",
          "--------",
          "18% increased Cast Speed",
        ].join("\n"),
        "utf8",
      );
      const nextJsonRes = await captureCli(
        [
          "craft",
          "next-v2",
          "--file",
          magicWandFile,
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--base-rarity",
          "magic",
          "--sims",
          "40",
          "--json",
        ],
        { env },
      );
      assert.equal(nextJsonRes.code, 0, nextJsonRes.stderr || nextJsonRes.stdout);
      const nextWarnings = readWarnings(nextJsonRes.stdout);
      const nextIgnored = nextWarnings.find((w) => w.includes("[base-rarity-ignored]"));
      assert.ok(
        nextIgnored !== undefined,
        `Expected [base-rarity-ignored] warning in next-v2 JSON: ${JSON.stringify(nextWarnings)}`,
      );
      assert.equal(nextIgnored.includes("已按白底起手求解"), false, nextIgnored);
      assert.equal(nextIgnored.includes("craft next-v2"), false, nextIgnored);
      assert.ok(nextIgnored.includes("当前物品状态"), nextIgnored);

      const nextMdRes = await captureCli(
        [
          "craft",
          "next-v2",
          "--file",
          magicWandFile,
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--base-rarity",
          "magic",
          "--sims",
          "40",
        ],
        { env },
      );
      assert.equal(nextMdRes.code, 0, nextMdRes.stderr || nextMdRes.stdout);
      assert.ok(nextMdRes.stdout.includes("[base-rarity-ignored]"), nextMdRes.stdout);
      assert.equal(nextMdRes.stdout.includes("已按白底起手求解"), false, nextMdRes.stdout);
      assert.equal(nextMdRes.stdout.includes("craft next-v2"), false, nextMdRes.stdout);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
