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
import { GameDataStore, groundQuery, verifyGroundFactCards } from "../src/index.js";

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
});
