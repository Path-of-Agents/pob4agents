// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  compileModsviewWeights,
  loadMechanicsFacts,
  loadWeightsOverrides,
} from "../src/assets/curated.js";
import {
  DEFAULT_EE2_REF,
  fetchEe2BetterDirections,
  floorToUtcHourSeconds,
  probeCdnCx,
} from "../src/assets/ingress_external.js";
import { foldHanLite, loadPobToolsZhDir } from "../src/common/pobtools_zh.js";
import {
  assertJsonDepth,
  DepthGuardError,
  PayloadSizeError,
  parseJsonSafely,
} from "../src/guards.js";
import {
  computeDisplayTiers,
  isPoE1DormantCurrency,
  isRemovedLeverInPatch,
  POE1_DORMANT_CURRENCY_BLACKLIST,
  parseEssencesLua,
  parseGemsLua,
  parseModRunesLua,
  parseQuestRewardsLua,
  parseSpectresLua,
  REMOVED_LEVERS_IN_PATCH,
} from "../src/lua/parsers.js";
import {
  discoverLatestTreeJson,
  enrichGemsWithSkills,
  parseGeneratedUniquesLua,
  parseLiquidEmotionsLua,
  parseMiscLua,
  parseSkillsLua,
  parseTreeJson,
} from "../src/lua/parsers_extended.js";
import { extractPob2LuaDataDir } from "../src/pipeline_runner.js";
import { Pob2RuneKindSchema, SchemaValidationError } from "../src/schemas.js";
import { fetchJson, trimItemsWithStats } from "../src/trade2/snapshot.js";

describe("Ingress guards, If-Modified-Since, cx_probe, and EE2 better fetcher", () => {
  it("blocks >32-level depth bombs and >maxBytes payloads without stack overflow", () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 40; i += 1) {
      deep = { child: deep };
    }
    assert.throws(() => assertJsonDepth(deep, "deep-fixture"), DepthGuardError);
    assert.throws(() => parseJsonSafely(JSON.stringify(deep), "deep-json"), DepthGuardError);
    assert.throws(() => parseJsonSafely('{"x":"1234567890"}', "tiny-cap", 8), PayloadSizeError);
    assert.deepEqual(parseJsonSafely('{"ok":true}', "valid-json"), { ok: true });
  });

  it("drops [DNT] / Playtest items with accurate sanitizedCounts.dntItemsDropped", () => {
    const res = trimItemsWithStats({
      result: [
        {
          id: "currency",
          label: "Currency",
          entries: [
            {
              type: "[DNT] Incursion Gemcutter's Prism (not visible to players)",
              text: "[DNT] Incursion Gemcutter's Prism (not visible to players)",
            },
            { type: "Playtest Breach Tablet" },
            { type: "Breach Tablet" },
          ],
        },
      ],
    });
    assert.equal(res.sanitizedCounts.dntItemsDropped, 2);
    assert.equal(res.doc.result[0]?.entries.length, 1);
    assert.equal(res.doc.result[0]?.entries[0]?.type, "Breach Tablet");
  });

  it("sends If-Modified-Since and handles HTTP 304 Not Modified cleanly", async () => {
    let seenIms: string | undefined;
    const server = http.createServer((req, res) => {
      const hdr = req.headers["if-modified-since"];
      seenIms = typeof hdr === "string" ? hdr : undefined;
      if (seenIms === "Mon, 01 Dec 2026 00:00:00 GMT") {
        res.statusCode = 304;
        res.setHeader("Last-Modified", seenIms);
        res.end();
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Last-Modified", "Mon, 01 Dec 2026 00:00:00 GMT");
      res.end(JSON.stringify({ result: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr !== null && typeof addr !== "string");
      const url = `http://127.0.0.1:${addr.port}/api/trade2/data/stats`;
      const fresh = await fetchJson(url);
      assert.equal(fresh.ok, true);
      assert.equal(fresh.status, 200);
      assert.equal(fresh.lastModified, "Mon, 01 Dec 2026 00:00:00 GMT");

      const cached = await fetchJson(url, { ifModifiedSince: fresh.lastModified ?? undefined });
      assert.equal(cached.ok, true);
      assert.equal(cached.status, 304);
      assert.equal(cached.notModified, true);
      assert.equal(seenIms, "Mon, 01 Dec 2026 00:00:00 GMT");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("cx_probe falls back to hour_ts - 3600 on HTTP 404 and supports offline mode", async () => {
    const nowMs = Date.UTC(2026, 11, 2, 10, 30, 0);
    const currentHour = floorToUtcHourSeconds(nowMs);
    const seenUrls: string[] = [];

    const liveRes = await probeCdnCx({
      nowMs,
      fetcher: async (url) => {
        seenUrls.push(url);
        if (url.endsWith(`/${currentHour}`)) {
          return { ok: false, status: 404, bytes: 0, data: null, error: null };
        }
        return {
          ok: true,
          status: 200,
          bytes: 120,
          data: {
            next_change_id: currentHour,
            markets: [
              {
                league: "Standard",
                market_id: "divine|exalted",
                volume_traded: { divine: 50, exalted: 20000 },
              },
            ],
          },
          error: null,
        };
      },
    });
    assert.equal(liveRes.ok, true);
    assert.equal(liveRes.source, "live_cdn");
    assert.equal(liveRes.hourTs, currentHour - 3_600);
    assert.equal(liveRes.attempts, 2);
    assert.equal(liveRes.marketCount, 1);
    assert.equal(seenUrls.length, 2);

    const offlineRes = await probeCdnCx({ nowMs, offline: true });
    assert.equal(offlineRes.ok, true);
    assert.equal(offlineRes.source, "offline_skipped");
  });

  it("EE2 better fetcher defaults to dev ref, parses NDJSON fixtures, and supports clean offline fallback", async () => {
    assert.equal(DEFAULT_EE2_REF, "dev");
    const offline = await fetchEe2BetterDirections({ offline: true });
    assert.equal(offline.source, "offline_fallback");
    assert.equal(offline.betterByStatId["explicit.stat_4181072906"], -1);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ee2-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "en_stats.ndjson"),
        [
          JSON.stringify({
            ref: "#% reduced Pack Size",
            better: -1,
            trade: { ids: { explicit: ["explicit.stat_999001"] } },
          }),
          JSON.stringify({
            ref: "+# to maximum Life",
            better: 1,
            trade: { ids: { explicit: ["explicit.stat_999002"] } },
          }),
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "tw_stats.ndjson"),
        JSON.stringify({
          ref: "最大生命 +#",
          matchers: [{ string: "+# 最大生命" }],
          trade: { ids: { explicit: ["explicit.stat_999002"] } },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "en_items.ndjson"),
        [
          JSON.stringify({ name: "Breach Tablet" }),
          JSON.stringify({ name: "[DNT] Dev Only Ring", release_state: "unreleased" }),
        ].join("\n"),
        "utf8",
      );

      const loaded = await fetchEe2BetterDirections({ fixtureDir: tmpDir });
      assert.equal(loaded.source, "ee2_fixture");
      assert.equal(loaded.betterByStatId["explicit.stat_999001"], -1);
      assert.equal(loaded.betterByStatId["explicit.stat_999002"], 1);
      assert.deepEqual(loaded.twStatsByStatId["explicit.stat_999002"], ["+# 最大生命"]);
      assert.equal(loaded.liveItemNames.has("Breach Tablet"), true);
      assert.equal(loaded.dntItemsDropped, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Expanded PoB2 Lua / JSON / Curated parsers (#11)", () => {
  it("enforces all 32 dormant PoE1 currencies, removed_levers_in_patch, and per-(side, ladder_key) computeDisplayTiers", () => {
    assert.equal(POE1_DORMANT_CURRENCY_BLACKLIST.size, 32);
    assert.equal(isPoE1DormantCurrency("Bestiary Orb"), true);
    assert.equal(isPoE1DormantCurrency("Eldritch Chaos Orb"), true);
    assert.equal(isPoE1DormantCurrency("Orb of Dominance"), true);

    assert.equal(REMOVED_LEVERS_IN_PATCH.size, 3);
    assert.equal(isRemovedLeverInPatch("Omen of Homogenising Exaltation"), true);
    assert.equal(isRemovedLeverInPatch("Omen of Recombination"), true);

    // Per-(side, ladder_key) ranking: Life (12, 40) and Chaos (25, 60) rank 1..2 independently!
    const { essences } = parseEssencesLua(`
      return {
        ["LesserLife"] = { name = "Lesser Essence of the Body", type = "Life", tierLevel = 12, mods = {} },
        ["NormLife"] = { name = "Essence of the Body", type = "Life", tierLevel = 40, mods = {} },
        ["LesserChaos"] = { name = "Lesser Essence of Ruin", type = "Chaos", tierLevel = 25, mods = {} },
        ["GreaterChaos"] = { name = "Greater Essence of Ruin", type = "Chaos", tierLevel = 60, mods = {} },
      }
    `);
    const byId = new Map(essences.map((e) => [e.id, e]));
    assert.equal(byId.get("NormLife")?.displayTier, 1);
    assert.equal(byId.get("LesserLife")?.displayTier, 2);
    assert.equal(byId.get("GreaterChaos")?.displayTier, 1);
    assert.equal(byId.get("LesserChaos")?.displayTier, 2);

    // Explicit per-(side, ladder_key) grouping with tie-breaking
    const grouped = computeDisplayTiers(
      [
        { id: "Life1", side: 1, ladder: "Life", level: 1 },
        { id: "Life2", side: 1, ladder: "Life", level: 50 },
        { id: "Res1", side: 2, ladder: "FireRes", level: 10 },
      ],
      (x) => x.level,
      (x) => `${x.side}::${x.ladder}`,
      (x) => x.id,
    );
    const life2 = grouped.find((g) => g.item.id === "Life2");
    const life1 = grouped.find((g) => g.item.id === "Life1");
    const res1 = grouped.find((g) => g.item.id === "Res1");
    assert.equal(life2?.displayTier, 1);
    assert.equal(life2?.internalRankAsc, 2);
    assert.equal(life1?.displayTier, 2);
    assert.equal(res1?.displayTier, 1);
  });

  it("supports AbyssalEye & CongealedMist rune kinds, real nested ModRunes.lua, LiquidEmotions.lua, Misc.lua, Skills/*.lua, Generated.lua, TreeData/1_0, QuestRewards.lua, and Spectres.lua", () => {
    assert.equal(Pob2RuneKindSchema.parse("AbyssalEye"), "AbyssalEye");
    assert.equal(Pob2RuneKindSchema.parse("CongealedMist"), "CongealedMist");

    const runes = parseModRunesLua(`
      return {
        ["Abyssal Eye of Focus"] = {
          ["weapon"] = {
            type = "AbyssalEye",
            "+15% to Critical Damage Bonus",
            "Bonded: 20% increased Crit Chance",
            isSocketBound = true,
            rank = { 65 },
          },
        },
        ["Congealed Mist Core"] = {
          ["body armour"] = {
            type = "CongealedMist",
            "+40 to maximum Energy Shield",
            isSocketBound = false,
            rank = { 50 },
          },
        },
      }
    `);
    const eye = runes.find((r) => r.name === "Abyssal Eye of Focus");
    assert.equal(eye?.kind, "AbyssalEye");
    assert.equal(eye?.reqLevel, 65);
    assert.equal(eye?.isSocketBound, true);
    assert.deepEqual(eye?.slots.weapon, ["+15% to Critical Damage Bonus"]);
    assert.deepEqual(eye?.bondedSlots?.weapon, ["20% increased Crit Chance"]);
    const mist = runes.find((r) => r.name === "Congealed Mist Core");
    assert.equal(mist?.kind, "CongealedMist");

    const emRes = parseLiquidEmotionsLua(`
      return {
        ["Metadata/Items/Currency/DistilledEmotion1"] = { name = "Diluted Liquid Ire", radiusJewel = false, tierLevel = 1, mods = {} },
        ["Metadata/Items/Currency/DistilledEmotionTimeLost1"] = { name = "Ancient Diluted Liquid Ire", radiusJewel = true, tierLevel = 1, mods = {} },
      }
    `);
    assert.equal(emRes.emotions.length, 1);
    assert.equal(emRes.emotions[0]?.short, "Ire");
    assert.deepEqual(emRes.excludedJewelEmotions, ["Ancient Diluted Liquid Ire"]);

    const misc = parseMiscLua(`
      local data = ...
      data.gameConstants = { ["LineageSupportGemGoldPrice "] = 9091, ["AscendancyRespecCost"] = 5 }
      data.characterConstants = { ["base_critical_hit_damage_bonus"] = 100 }
      data.goldRespecPrices = { 15, 19, 25 }
    `);
    assert.equal(misc.gameConstants.LineageSupportGemGoldPrice, 9091);
    assert.deepEqual(misc.goldRespecPrices, [15, 19, 25]);

    const skills = parseSkillsLua(`
      local skills, mod = ...
      skills["IceNovaPlayer"] = {
        name = "Ice Nova",
        qualityStats = { { "number_of_chains", 0.1, { 0 } } },
        preDamageFunc = function(activeSkill)
          if true then
            for i = 1, 2 do
              activeSkill.x = i
            end
          end
        end,
      }
      skills["SupportClarityPlayer"] = {
        name = "Clarity I",
        support = true,
        gemFamily = { "Clarity" },
        levels = { [1] = { levelRequirement = 0, spiritReservationFlat = 10 } },
      }
      skills["SupportClarityPlayerTwo"] = {
        name = "Clarity II",
        support = true,
        gemFamily = { "Clarity" },
        levels = { [1] = { levelRequirement = 0, spiritReservationFlat = 20 } },
      }
      skills["IceShardsAmmoPlayer"] = {
        name = "Load Ice Shards",
        qualityStats = { { "dummy_stat_display_nothing", 0.001, { 1 } } },
        altQualityStats = {},
      }
      skills["IceShardsPlayer"] = {
        name = "Ice Shards",
        hidden = true,
        qualityStats = { { "active_skill_chill_as_though_damage_+%_final", 5, { 1 } } },
        altQualityStats = { { "active_skill_hit_damage_freeze_multiplier_+%_final", 10, { 1 } } },
      }
      skills["IceShardsSecondary"] = {
        name = "Ice Shards Secondary",
        hidden = true,
        qualityStats = { { "active_skill_chill_as_though_damage_+%_final", 8, { 2 } } },
      }
      skills["SupportFortressLineage"] = {
        name = "Aul's Fortress",
        support = true,
        isLineage = true,
        levels = { [1] = { levelRequirement = 0 } },
      }
    `);
    const rawGems = parseGemsLua(`
      return {
        ["GemIceNova"] = { name = "Ice Nova", grantedEffectId = "IceNovaPlayer", tags = { spell = true } },
        ["GemIceShards"] = { name = "Ice Shards", grantedEffectId = "IceShardsAmmoPlayer", secondaryGrantedEffectId = "IceShardsSecondary", additionalGrantedEffectId1 = "IceShardsPlayer", tags = { attack = true } },
        ["GemClarity1"] = { name = "Clarity I", grantedEffectId = "SupportClarityPlayer", tags = { support = true } },
        ["GemClarity2"] = { name = "Clarity II", grantedEffectId = "SupportClarityPlayerTwo", tags = { support = true } },
        ["GemFortress"] = { name = "Aul's Fortress", grantedEffectId = "SupportFortressLineage", tags = { support = true } },
      }
    `);
    const enriched = enrichGemsWithSkills(rawGems, skills);
    const iceNova = enriched.gems.find((g) => g.name === "Ice Nova");
    assert.deepEqual(iceNova?.qualityStats, [{ stat: "number_of_chains", perQuality: 0.1 }]);
    const iceShards = enriched.gems.find((g) => g.name === "Ice Shards");
    assert.equal(iceShards?.secondaryGrantedEffectId, "IceShardsSecondary");
    assert.deepEqual(iceShards?.additionalGrantedEffectIds, ["IceShardsPlayer"]);
    assert.deepEqual(iceShards?.qualityStats, [
      { stat: "active_skill_chill_as_though_damage_+%_final", perQuality: 8 },
      { stat: "active_skill_chill_as_though_damage_+%_final", perQuality: 5 },
    ]);
    assert.deepEqual(iceShards?.altQualityStats, [
      { stat: "active_skill_hit_damage_freeze_multiplier_+%_final", perQuality: 10 },
    ]);
    const fortress = enriched.gems.find((g) => g.name === "Aul's Fortress");
    assert.equal(fortress?.isLineage, true);
    const clarity2 = enriched.spiritSupports.find((s) => s.name === "Clarity II");
    assert.equal(clarity2?.spiritCost, 20);
    assert.equal(clarity2?.downgradeTo, "Clarity I");

    const genUniques = parseGeneratedUniquesLua(`
      do
        local against = { "Against the Darkness", "Time-Lost Diamond", "Source: Zarokh" }
        table.insert(data.uniques.generated, table.concat(against, "\\n"))
      end
      do
        local heart = { "Heart of the Well", "Diamond", "League: Rise of the Abyssal" }
        local heartMods = {}
        table.insert(data.uniques.generated, table.concat(heart, "\\n"))
      end
    `);
    assert.deepEqual(
      genUniques.map((u) => u.name),
      ["Against the Darkness", "Heart of the Well"],
    );

    // Real PoB2 QuestRewards.lua format (Stat / questPoints / Options / useConfig)
    const quests = parseQuestRewardsLua(`
      return {
        { ["Act"] = 1, ["Description"] = "Act 1", ["Area"] = "Hunting Grounds", ["Info"] = "Crowbell", ["Stat"] = "+2 Weapon Set Passive Skill Points", ["questPoints"] = 2, ["AreaLevel"] = 10, ["useConfig"] = false },
        { ["Act"] = 2, ["Description"] = "Act 2", ["Area"] = "Valley of the Titans", ["Info"] = "Medallion", ["Options"] = { "30% increased Charm Charges Gained", "30% increased Charm Effect Duration" }, ["AreaLevel"] = 26, ["useConfig"] = true },
      }
    `);
    assert.equal(quests.length, 2);
    assert.equal(quests[0]?.questPoints, 2);
    assert.equal(quests[1]?.options?.length, 2);
    assert.equal(quests[1]?.useConfig, true);

    // Real PoB2 Spectres.lua with spawnLocation + mod(...) calls
    const spectres = parseSpectresLua(`
      local minions, mod, flag = ...
      minions["Metadata/Monsters/Abyss/Cocoon"] = {
        name = "Lightless Abomination",
        life = 2.2,
        damage = 2.2,
        damageSpread = 0.2,
        attackTime = 0,
        spectreReservation = 90,
        companionReservation = 44.4,
        monsterCategory = "Demon",
        spawnLocation = { "Abyssal Depths (Act 2)" },
        skillList = { "MeleeAtAnimationSpeed" },
        modList = { mod("StunDuration", "OVERRIDE", 3, 0, 0), flag("CannotBeFrozen") },
      }
    `);
    assert.equal(spectres[0]?.spiritCost, 90);
    assert.equal(spectres[0]?.companionCost, 44.4);
    assert.deepEqual(spectres[0]?.areas, ["Abyssal Depths (Act 2)"]);
  });

  it("auto-discovers TreeData/1_0/tree.json, reads singular Essence.lua, PobTools-zh, overrides, facts, and enforces R-10 modsview", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-10-tree-"));
    try {
      const poe2Root = path.join(tmp, "PoE2");
      const dataDir = path.join(poe2Root, "Data");
      fs.mkdirSync(path.join(dataDir, "Bases"), { recursive: true });
      fs.mkdirSync(path.join(dataDir, "Uniques", "Special"), { recursive: true });
      fs.mkdirSync(path.join(poe2Root, "TreeData", "0_5"), { recursive: true });
      fs.mkdirSync(path.join(poe2Root, "TreeData", "1_0"), { recursive: true });

      fs.writeFileSync(
        path.join(dataDir, "Essence.lua"),
        `return { ["Ess1"] = { name = "Greater Essence of the Body", type = "Life", tierLevel = 60, mods = {} } }`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Root, "TreeData", "0_5", "tree.json"),
        JSON.stringify({
          classes: [{ name: "Ranger", ascendancies: [{ name: "Deadeye" }] }],
          jewelSlots: [1],
          nodes: {},
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Root, "TreeData", "1_0", "tree.json"),
        JSON.stringify({
          classes: [
            { name: "Ranger", ascendancies: [{ name: "Deadeye" }] },
            { name: "Duelist", ascendancies: [{ name: "Gladiator" }] },
          ],
          jewelSlots: [1, 2, 3],
          nodes: {
            "101": {
              skill: 101,
              name: "Fast Acting",
              recipe: ["Ire", "Guilt", "Greed"],
              stats: ["+10% Speed"],
            },
          },
        }),
        "utf8",
      );

      const latest = discoverLatestTreeJson(poe2Root);
      assert.equal(latest?.treeVersion, "1_0");
      const extracted = extractPob2LuaDataDir(dataDir, poe2Root);
      assert.equal(extracted.essences.length, 1);
      assert.equal(extracted.tree?.treeVersion, "1_0");
      assert.equal(extracted.tree?.classes.length, 2);
      assert.equal(extracted.tree?.instills.length, 1);

      // PobTools-zh + foldHanLite
      const zhDir = path.join(tmp, "zh");
      fs.mkdirSync(path.join(zhDir, "zh-rCN"), { recursive: true });
      fs.mkdirSync(path.join(zhDir, "zh-rTW"), { recursive: true });
      fs.writeFileSync(
        path.join(zhDir, "zh-rCN", "items.json"),
        JSON.stringify({ entries: { "Iron Rune": "铁符文" } }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(zhDir, "zh-rTW", "items.json"),
        JSON.stringify({ entries: { "Iron Rune": "鐵符文" } }),
        "utf8",
      );
      const zhPack = loadPobToolsZhDir(zhDir);
      assert.equal(zhPack.cnItems["Iron Rune"], "铁符文");
      assert.equal(foldHanLite(zhPack.twItems["Iron Rune"] ?? ""), "铁符文");

      // weights_overrides + mechanics_facts provenance + R-10 modsview
      const ovPath = path.join(tmp, "weights_overrides.json");
      fs.writeFileSync(
        ovPath,
        JSON.stringify({
          patch: "1.0.0",
          updated_at: "2026-12-11T00:00:00Z",
          defaults: {
            desecrated_unomen_weight: 2500,
            unmeasured_normal_pool_weight: 1000,
            corrupted_implicit_weight: 1000,
            corruption_upgrade_weight: 1000,
          },
          removed_levers_in_patch: ["Omen of Recombination"],
          dormant_poe1_currencies_blacklist: ["Orb of Scouring"],
          mod_weight_overrides: {},
        }),
        "utf8",
      );
      const ov = loadWeightsOverrides(ovPath);
      const compiled = compileModsviewWeights(
        {
          patch: "0.5.5",
          client_version: "4.5.4.3",
          generated_at: "2026-12-01T00:00:00Z",
          source: "test",
          slug_count: 1,
          measured_slug_count: 0,
          classes: {
            Claws: {
              item_class_label: "Claws",
              has_measured_normal_weights: true, // Should be forced false by R-10 because max drop_chance <= 1!
              max_normal_drop_chance: 1,
              pools: {
                normal: [
                  {
                    mod_id: "Life1",
                    name: "Healthy",
                    level: 1,
                    gen_type_id: 1,
                    mod_type: "Life",
                    drop_chance: 1,
                  },
                  {
                    mod_id: "Life2",
                    name: "Hale",
                    level: 50,
                    gen_type_id: 1,
                    mod_type: "Life",
                    drop_chance: 1,
                  },
                  {
                    mod_id: "Dormant1",
                    name: "Orb of Scouring",
                    level: 1,
                    gen_type_id: 1,
                    mod_type: "Life",
                    drop_chance: 1,
                  },
                  {
                    mod_id: "Removed1",
                    name: "Omen of Recombination",
                    level: 1,
                    gen_type_id: 2,
                    mod_type: "Omen",
                    drop_chance: 1,
                  },
                ],
              },
            },
          },
        },
        ov,
        "1.0.0",
      );
      assert.equal(compiled.dormantDroppedCount, 1);
      assert.equal(compiled.removedLeversMarkedCount, 1);
      assert.equal(compiled.doc.classes.Claws?.has_measured_normal_weights, false);
      const lifeMods = compiled.doc.classes.Claws?.pools.normal ?? [];
      assert.equal(lifeMods.find((m) => m.mod_id === "Life2")?.display_tier, 1);
      assert.equal(lifeMods.find((m) => m.mod_id === "Life1")?.display_tier, 2);
      assert.equal(lifeMods.find((m) => m.mod_id === "Removed1")?.is_active_drop_in_patch, false);

      const badFactsPath = path.join(tmp, "bad_facts.json");
      fs.writeFileSync(
        badFactsPath,
        JSON.stringify([
          {
            slug: "bad",
            title: "Bad",
            category: "combat",
            tags: ["t"],
            poe1_or_stale_trap: "",
            poe2_live_rule: "rule",
            formula_expr: "",
            source_ref: "unverified rumor",
            patch_verified: "0.5.5",
          },
        ]),
        "utf8",
      );
      assert.throws(() => loadMechanicsFacts(badFactsPath), SchemaValidationError);
      assert.equal(
        parseTreeJson({ classes: [], jewelSlots: [], nodes: {} }, "1_0").treeVersion,
        "1_0",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("validates optional mechanics_facts review_date ISO calendar dates", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-facts-review-date-"));
    try {
      const reviewDateValidPath = path.join(tmp, "valid_review_date_facts.json");
      const baseValidCard = {
        slug: "review_date_ok",
        title: "Review date ok",
        category: "combat",
        tags: ["t"],
        poe1_or_stale_trap: "",
        poe2_live_rule: "rule",
        formula_expr: "",
        source_ref: "PoB2 v0.26.0 Modules/CalcOffence.lua",
        patch_verified: "1.0.0",
      };
      fs.writeFileSync(
        reviewDateValidPath,
        JSON.stringify([
          baseValidCard,
          { ...baseValidCard, slug: "review_date_stamped", review_date: "2026-12-19" },
          { ...baseValidCard, slug: "review_date_leap", review_date: "2024-02-29" },
        ]),
        "utf8",
      );
      const loadedFacts = loadMechanicsFacts(reviewDateValidPath);
      assert.equal(loadedFacts.length, 3);
      assert.equal(loadedFacts[0]?.review_date, undefined);
      assert.equal(loadedFacts[1]?.review_date, "2026-12-19");
      assert.equal(loadedFacts[2]?.review_date, "2024-02-29");

      for (const badDate of ["2026-02-30", "2025-02-29", "2026-99-99", ""]) {
        const badDatePath = path.join(tmp, "bad_review_date_facts.json");
        fs.writeFileSync(
          badDatePath,
          JSON.stringify([{ ...baseValidCard, review_date: badDate }]),
          "utf8",
        );
        assert.throws(() => loadMechanicsFacts(badDatePath), SchemaValidationError, badDate);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
