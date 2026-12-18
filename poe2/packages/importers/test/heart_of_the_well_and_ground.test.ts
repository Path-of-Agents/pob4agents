// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { getFactCardProbeAssertions } from "@pob4agents/core";
import { queryUniquesData } from "../src/game_data/data_query_uniques.js";
import { parseGeneratedUniquesLuaText } from "../src/game_data/generated_uniques_parser.js";
import { unescapeLuaString } from "../src/game_data/lua_parsers.js";
import { createNetHttpClient } from "../src/http/net_http.js";
import {
  buildKnownRageUniqueTradeWarning,
  createTrade2Client,
  filterDarknessConflictingTradeQuery,
  GameDataStore,
  groundQuery,
  recommendForSlot,
  verifyGroundFactCards,
} from "../src/index.js";
import { classifyTradeListingEmotionConflict } from "../src/trade/emotion_conflict.js";

describe("@pob4agents/importers Darkness/Rage fact card, Heart of the Well indexing & Trade2 guardrails", () => {
  it("resolves Darkness/Rage/Valour fact card via ZH/EN queries and verifies all 5 probes on 1.0", async () => {
    const store = new GameDataStore();
    assert.equal(store.getFactCardIndex().cards.length, 66);

    const zhHit = groundQuery("黑暗 怒火", { store });
    assert.equal(zhHit.cards[0]?.slug, "darkness_rage_valour_emotion_exclusivity_1_0");

    const enHit = groundQuery("Darkness Rage", { store });
    assert.equal(enHit.cards[0]?.slug, "darkness_rage_valour_emotion_exclusivity_1_0");

    const probes = getFactCardProbeAssertions("darkness_rage_valour_emotion_exclusivity_1_0");
    assert.equal(probes.length, 5);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-darkness-probes-"));
    try {
      const eng10 = path.join(tmp, "eng-1_0");
      fs.mkdirSync(path.join(eng10, "PoE2", "Data", "Skills"), { recursive: true });
      fs.mkdirSync(path.join(eng10, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(eng10, "PoE2", "TreeData", "1_0", "tree.lua"),
        'return { classes = { [1] = { name = "Shadow", integerId = 4, ascendancies = { [1] = { id = "Assassin", name = "Assassin" } } } } }\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Misc.lua"),
        [
          '["BaseMaximumDarkness"] = 30,',
          '["BaseMoreDamagePerDarkness"] = 2,',
          '["BaseMaximumRage"] = 30,',
          '["base_maximum_valour"] = 40,',
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(eng10, "PoE2", "Data", "Skills", "sup_str.lua"),
        '{ "support_deaths_fury_gain_x%_of_darkness_consumed_as_rage", 100 }\n',
        "utf8",
      );

      const rep10 = await verifyGroundFactCards(undefined, {
        store,
        engineDir: eng10,
        slugs: ["darkness_rage_valour_emotion_exclusivity_1_0"],
      });
      assert.equal(rep10.verifiedCount, 1);
      assert.equal(rep10.needsReviewCount, 0);
      assert.equal(rep10.entries[0]?.assertionsPassed, 5);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("indexes Heart of the Well in both offline poe2db_reference fallback and engine Generated.lua+ModVeiled.lua mode", () => {
    const offlineStore = new GameDataStore();
    for (const q of ["Heart of the Well", "泉井之心", "水井之心"]) {
      const res = queryUniquesData(offlineStore, q, "cn", 5);
      const hit = res.items.find((it) => it.name === "Heart of the Well");
      assert.ok(hit !== undefined, `Expected offline Heart of the Well match for query '${q}'`);
      assert.equal(hit.localizedName, "泉井之心");
      assert.notEqual(hit.itemClass, "Unique (Unindexed in Engine)");
      const mods = Array.isArray(hit.mods) ? hit.mods : [];
      assert.ok(mods.some((m) => String(m).includes("desecrated.stat_2709367754")));
      assert.ok(mods.some((m) => String(m).includes("desecrated.stat_3292710273")));
    }

    const fakeGenerated = `
      local heart = {
        "Heart of the Well",
        "Diamond",
        "League: Rise of the Abyssal",
        "Limited to: 1",
      }
      table.insert(data.uniques.generated, table.concat(heart, "\\n"))
      local against = {
        "Against the Darkness",
        "Time-Lost Diamond",
        "Limited to: 1",
        "Radius: Large",
      }
      table.insert(data.uniques.generated, table.concat(against, "\\n"))
    `;
    const fakeModVeiled = `
      return {
        ["UniqueHeartSuffixRageOnHit"] = { affix = "", "Gain 1 Rage on Melee Hit", statOrder = { 7367 } },
        ["UniqueHeartSuffixGainRageWhenHit"] = { affix = "", "Gain (1-2) Rage when Hit by an Enemy", statOrder = { 7371 } },
        ["UniqueHeartPrefixLife"] = { affix = "", "+(10-20) to maximum Life", statOrder = { 100 } },
      }
    `;
    const parsed = parseGeneratedUniquesLuaText(fakeGenerated, fakeModVeiled);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.name, "Heart of the Well");
    assert.equal(parsed[0]?.baseType, "Diamond");
    assert.equal(parsed[0]?.itemClass, "jewel");
    assert.equal(parsed[0]?.mods.length, 3);
    assert.ok(parsed[0]?.mods.includes("{desecrated}Gain 1 Rage on Melee Hit"));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-heart-engine-"));
    try {
      fs.mkdirSync(path.join(tmp, "PoE2", "Data", "Uniques", "Special"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "PoE2", "Data", "Uniques", "Special", "Generated.lua"),
        fakeGenerated,
        "utf8",
      );
      fs.writeFileSync(path.join(tmp, "PoE2", "Data", "ModVeiled.lua"), fakeModVeiled, "utf8");
      fs.writeFileSync(
        path.join(tmp, "PoE2", "Data", "Uniques", "ring.lua"),
        `return {\n[[\nHeart of the Wellspring\nRuby Ring\n+30 to maximum Life\n]],\n}\n`,
        "utf8",
      );
      const engineStore = new GameDataStore({ engineDir: tmp });
      const engineRes = queryUniquesData(engineStore, "Heart of the Well", "cn", 10);
      const hit = engineRes.items.find((it) => it.name === "Heart of the Well");
      const longerHit = engineRes.items.find((it) => it.name === "Heart of the Wellspring");
      assert.ok(hit !== undefined);
      assert.ok(longerHit !== undefined);
      assert.equal(hit.localizedName, "泉井之心");
      assert.notEqual(longerHit.localizedName, "泉井之心");
      assert.equal(hit.baseType, "Diamond");
      assert.equal(hit.modsMissingInEngine, undefined);
      assert.equal(Array.isArray(hit.mods) ? hit.mods.length : 0, 3);

      // Dynamic empty-mod template Against the Darkness must NOT pollute engine uniques with empty mods.
      const againstRes = queryUniquesData(engineStore, "Against the Darkness", "intl", 5);
      const againstHit = againstRes.items.find((it) =>
        String(it.name ?? "").startsWith("Against the Darkness"),
      );
      assert.ok(againstHit !== undefined);
      assert.ok(Array.isArray(againstHit.mods) && againstHit.mods.length > 0);

      // Single-pass Lua unescape does not corrupt `\\n` into backslash+newline.
      assert.equal(
        unescapeLuaString('line1\\\\nliteral\\nline2\\t\\"q\\"'),
        'line1\\nliteral\nline2\t"q"',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strips Rage-gaining Trade2 stats while preserving securable lock and demotes conflicting recommend listings", async () => {
    const query = {
      query: {
        status: { option: "securable" as const },
        stats: [
          {
            type: "weight" as const,
            filters: [
              { id: "desecrated.stat_2709367754", value: { weight: 10 } },
              { id: "explicit.stat_3292710273", value: { weight: 8 } },
              { id: "explicit.stat_3299347043", value: { weight: 20 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" as const },
    };
    const weights = [
      { id: "desecrated.stat_2709367754", label: "Gain # Rage on Melee Hit", weight: 10 },
      { id: "explicit.stat_3292710273", label: "Gain # Rage when Hit by an Enemy", weight: 8 },
      { id: "explicit.stat_3299347043", label: "+# to maximum Life", weight: 20 },
    ];

    const filtered = filterDarknessConflictingTradeQuery(query, weights);
    assert.equal(filtered.query.query.status.option, "securable");
    assert.equal(filtered.strippedStatIds.length, 2);
    assert.equal(filtered.filters.length, 1);
    assert.ok(filtered.warnings.length === 1);

    const optIn = filterDarknessConflictingTradeQuery(query, weights, { includeRage: true });
    assert.equal(optIn.strippedStatIds.length, 0);
    assert.equal(optIn.filters.length, 3);

    // Stripping ALL filters from a weight group drops the empty group and removes dangling statgroup.0 sort.
    const allRageQuery = {
      query: {
        status: { option: "securable" as const },
        stats: [
          {
            type: "weight" as const,
            filters: [{ id: "desecrated.stat_2709367754", value: { weight: 10 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" as const },
    };
    const emptied = filterDarknessConflictingTradeQuery(allRageQuery, []);
    assert.equal(emptied.query.query.status.option, "securable");
    assert.deepEqual(emptied.query.query.stats, []);
    assert.equal("statgroup.0" in (emptied.query.sort ?? {}), false);

    const meginordText =
      "Rarity: UNIQUE\nMeginord's Girdle\nRawhide Belt\nGain 12 Rage when any Life Flask effect ends if you have at least 200 Strength";
    assert.equal(
      classifyTradeListingEmotionConflict(meginordText, 92)?.kind,
      "darkness_rage_dormant_str_gate",
    );
    assert.equal(
      classifyTradeListingEmotionConflict(meginordText, 210)?.kind,
      "darkness_rage_conflict",
    );
    assert.ok(
      buildKnownRageUniqueTradeWarning("Meginord's Girdle", 92)?.includes("currently dormant"),
    );

    const mockHttpClient = createNetHttpClient({
      transport: async (spec) => {
        if (spec.url.includes("/search/")) {
          return {
            status: 200,
            headers: {},
            body: Buffer.from(
              JSON.stringify({ id: "q1", result: ["id_rage", "id_clean"], total: 2 }),
              "utf8",
            ),
          };
        }
        return {
          status: 200,
          headers: {},
          body: Buffer.from(
            JSON.stringify({
              result: [
                {
                  id: "id_rage",
                  listing: { account: { name: "a1" }, price: { amount: 10, currency: "exalted" } },
                  item: {
                    rarity: "Unique",
                    name: "Heart of the Well",
                    baseType: "Diamond",
                    desecratedMods: ["Gain 1 Rage on Melee Hit"],
                  },
                },
                {
                  id: "id_clean",
                  listing: { account: { name: "a2" }, price: { amount: 12, currency: "exalted" } },
                  item: {
                    rarity: "Rare",
                    name: "Clean Diamond",
                    baseType: "Diamond",
                    explicitMods: ["+15% to Critical Damage Bonus"],
                  },
                },
              ],
            }),
            "utf8",
          ),
        };
      },
    });
    const mockClient = createTrade2Client({
      httpClient: mockHttpClient,
      sleepMs: async () => {},
    });

    const evalFn = async () => [
      { id: "id_rage", valid: true, reason: "", scoreDelta: 0.25, dpsPct: 25, ehpPct: 0 },
      { id: "id_clean", valid: true, reason: "", scoreDelta: 0.1, dpsPct: 10, ehpPct: 0 },
    ];

    const demoted = await recommendForSlot({
      slot: "Belt",
      realm: "intl",
      league: "Standard",
      queryBody: filtered.query,
      client: mockClient,
      darknessGuardrail: { active: true, currentStr: 92 },
      evaluateItems: evalFn,
    });
    assert.equal(demoted.results[0]?.id, "id_clean");
    assert.equal(demoted.results[1]?.id, "id_rage");
    assert.equal(demoted.results[1]?.emotionConflict?.kind, "darkness_rage_conflict");
    assert.ok(demoted.warnings.some((w) => w.includes("Darkness build guardrail")));

    const keptOrder = await recommendForSlot({
      slot: "Belt",
      realm: "intl",
      league: "Standard",
      queryBody: filtered.query,
      client: mockClient,
      darknessGuardrail: { active: true, includeRage: true, currentStr: 92 },
      evaluateItems: evalFn,
    });
    assert.equal(keptOrder.results[0]?.id, "id_rage");
    assert.equal(keptOrder.results[0]?.emotionConflict?.kind, "darkness_rage_conflict");

    // L1 without Lua evaluation (evaluateItems omitted) still demotes conflicting listings & warns unless includeRage.
    const l1Unverified = await recommendForSlot({
      slot: "Belt",
      realm: "intl",
      league: "Standard",
      queryBody: filtered.query,
      client: mockClient,
      darknessGuardrail: { active: true, currentStr: 92 },
    });
    assert.equal(l1Unverified.luaEvaluated, false);
    assert.equal(l1Unverified.results[0]?.id, "id_clean");
    assert.equal(l1Unverified.results[1]?.id, "id_rage");
    assert.equal(l1Unverified.results[1]?.emotionConflict?.kind, "darkness_rage_conflict");
    assert.ok(l1Unverified.warnings.some((w) => w.includes("Darkness build guardrail")));
  });
});
