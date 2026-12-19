// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { queryGemsData } from "../src/game_data/data_query_gems.js";
import { GameDataStore, queryGameData } from "../src/index.js";

function writeSyntheticGemsCatalog(
  dir: string,
  gems: readonly (readonly [string, number, string, string, string, number, string, string])[],
): void {
  fs.writeFileSync(
    path.join(dir, "wegame_runes_gems.json.gz"),
    zlib.gzipSync(JSON.stringify({ gems })),
  );
}

describe("queryGemsData ranking and companion no-engine warning", () => {
  it("ranks Spark first in the bundled catalog even with --limit 2 and supports Chinese exact lookup", () => {
    const store = new GameDataStore();

    const enDirect = queryGemsData(store, "spark", "spark", 2);
    assert.equal(enDirect.items.length, 2);
    assert.equal(enDirect.items[0]?.name, "Spark");
    assert.equal(enDirect.items[0]?.isItemGranted, false);

    // Defensive check: empty needleFolded must not cause every gem to prefix-match
    const emptyFolded = queryGemsData(store, "spark", "", 2);
    assert.equal(emptyFolded.items[0]?.name, "Spark");
    assert.equal(emptyFolded.items[0]?.isItemGranted, false);

    const enViaQuery = queryGameData("gem", "Spark", { limit: 2, store });
    assert.equal(enViaQuery.count, 2);
    assert.equal(enViaQuery.items[0]?.name, "Spark");

    const sparkEntry = store.getGems().find((g) => g.name === "Spark");
    assert.ok(sparkEntry !== undefined, "expected Spark in bundled catalog");
    if (sparkEntry.zhCn.length > 0) {
      const zhCnRes = queryGameData("gem", sparkEntry.zhCn, { limit: 2, store });
      assert.equal(zhCnRes.items[0]?.name, "Spark");
    }
    if (sparkEntry.zhTw.length > 0) {
      const zhTwRes = queryGameData("gem", sparkEntry.zhTw, { limit: 2, store });
      assert.equal(zhTwRes.items[0]?.name, "Spark");
    }
  });

  it("ensures every prefix/substring-colliding obtainable gem in the bundled catalog ranks exact match first", () => {
    const store = new GameDataStore();
    const allGems = store.getGems();

    // Identify all unique gem names that appear as a substring inside >= 2 other gem names.
    const namesLower = new Map<string, string>();
    for (const g of allGems) {
      const low = g.name.trim().toLowerCase();
      if (low.length > 0 && !namesLower.has(low)) {
        namesLower.set(low, g.name.trim());
      }
    }

    const collidingNames: string[] = [];
    for (const [low, original] of namesLower.entries()) {
      let otherMatches = 0;
      for (const otherLow of namesLower.keys()) {
        if (otherLow !== low && otherLow.includes(low)) {
          otherMatches += 1;
          if (otherMatches >= 2) {
            break;
          }
        }
      }
      if (otherMatches >= 2) {
        collidingNames.push(original);
      }
    }

    assert.ok(
      collidingNames.length >= 20,
      `expected at least 20 prefix/substring colliding gem names in catalog, got ${collidingNames.length}`,
    );

    let verifiedObtainableCollisions = 0;
    for (const name of collidingNames) {
      const fullRes = queryGameData("gem", name, { limit: 100, store });
      const targetLow = name.toLowerCase();
      const hasExactObtainable = fullRes.items.some(
        (item) => typeof item.name === "string" && item.name.toLowerCase() === targetLow,
      );
      if (!hasExactObtainable) {
        continue;
      }
      verifiedObtainableCollisions += 1;
      const top2 = queryGameData("gem", name, { limit: 2, store });
      assert.ok(top2.items.length >= 1, `expected matches for '${name}'`);
      assert.equal(
        typeof top2.items[0]?.name === "string" ? top2.items[0].name.toLowerCase() : "",
        targetLow,
        `expected exact match '${name}' at rank 0 with limit=2, got '${String(top2.items[0]?.name)}'`,
      );
    }

    assert.ok(
      verifiedObtainableCollisions >= 20,
      `expected >= 20 obtainable colliding gems verified, got ${verifiedObtainableCollisions}`,
    );
  });

  it("sorts exact > prefix > substring with deterministic alphabetical tie-breaking across EN and ZH", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gem-rank-"));
    try {
      writeSyntheticGemsCatalog(tmpDir, [
        ["Zeta Spark", 1, "gem/zeta", "SupportZeta", "", 0, "尾部电球", "尾部電球"],
        ["Alpha Spark", 1, "gem/alpha", "SupportAlpha", "", 0, "前导电球", "前導電球"],
        ["Sparkling Nova", 0, "gem/nova", "NovaSkill", "", 0, "电球新星", "電球新星"],
        ["Spark Bolt", 0, "gem/bolt", "BoltSkill", "", 0, "电球箭", "電球箭"],
        ["Spark", 0, "gem/spark", "SparkPlayer", "", 0, "电球", "電球"],
        ["Beta Ember", 0, "gem/beta", "BetaSkill", "", 0, "余烬", ""],
        ["Ember Nova", 0, "gem/enova", "EmberNova", "", 0, "余烬新星", ""],
        ["Shadow Ember", 1, "gem/sember", "ShadowEmber", "", 0, "暗影余烬", ""],
      ]);

      const store = new GameDataStore({ dataDir: tmpDir });

      // EN: exact ("Spark") > prefix ("Spark Bolt", "Sparkling Nova") > substring ("Alpha Spark", "Zeta Spark")
      const enRes = queryGemsData(store, "spark", "spark", 10);
      assert.deepEqual(
        enRes.items.map((item) => item.name),
        ["Spark", "Spark Bolt", "Sparkling Nova", "Alpha Spark", "Zeta Spark"],
      );

      // Limit truncation preserves top-ranked matches
      const enLimited = queryGemsData(store, "spark", "spark", 2);
      assert.deepEqual(
        enLimited.items.map((item) => item.name),
        ["Spark", "Spark Bolt"],
      );

      // ZH Simplified exact > prefix > substring with deterministic name ordering inside each tier
      const zhCnRes = queryGameData("gem", "电球", { limit: 10, store });
      assert.deepEqual(
        zhCnRes.items.map((item) => item.name),
        ["Spark", "Spark Bolt", "Sparkling Nova", "Alpha Spark", "Zeta Spark"],
      );

      // ZH Traditional query with Han folding matches Simplified exact > prefix > substring
      const zhTwFolded = queryGameData("gem", "餘燼", { limit: 10, store });
      assert.deepEqual(
        zhTwFolded.items.map((item) => item.name),
        ["Beta Ember", "Ember Nova", "Shadow Ember"],
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits real CLI flags instead of internal camelCase keys when companion Spectres.lua is absent", () => {
    const emptyEngineDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-empty-eng-"));
    try {
      const store = new GameDataStore({ engineDir: emptyEngineDir });
      const res = queryGameData("companion", "Wolf", { limit: 2, store });
      assert.equal(res.count, 0);
      assert.ok(res.warnings.length > 0, "expected missing-engine warning");
      const joined = res.warnings.join("\n");
      assert.ok(
        joined.includes("--engine-dir"),
        `expected --engine-dir in warning, got: ${joined}`,
      );
      assert.ok(
        joined.includes("--spectres-lua"),
        `expected --spectres-lua in warning, got: ${joined}`,
      );
      assert.ok(
        joined.includes("POB2_ENGINE_DIR"),
        `expected POB2_ENGINE_DIR in warning, got: ${joined}`,
      );
      assert.equal(joined.includes("engineDir"), false, `must not leak engineDir: ${joined}`);
      assert.equal(
        joined.includes("spectresLuaPath"),
        false,
        `must not leak spectresLuaPath: ${joined}`,
      );
    } finally {
      fs.rmSync(emptyEngineDir, { recursive: true, force: true });
    }
  });
});
