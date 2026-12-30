// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  clearGameDataStoreCache,
  getGameDataStore,
  groundQuery,
  loadRuntimeZhTwDict,
  resolveRuntimeZhTwToEn,
} from "../src/index.js";

function createTempZhTwEngineDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zhtw-ground-"));
  const twDir = path.join(dir, "Data", "poe2", "zh-rTW");
  fs.mkdirSync(twDir, { recursive: true });
  fs.writeFileSync(
    path.join(twDir, "passives.json"),
    JSON.stringify({
      entries: {
        "Chaos Inoculation": "異靈之體",
        "Gigantic Following": "巨大追隨者",
        Knight: "斷罪驍騎",
        Invoker: "祈靈者",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(twDir, "gems.json"),
    JSON.stringify({
      entries: {
        "Shattering Palm": "粉碎之掌",
        "Kalguuran Standard": "卡爾葛之律",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(twDir, "uniques.json"),
    JSON.stringify({
      entries: {
        "Pillar of the Caged God": "囚神杵",
        "Crown of Eyes": "邪眼之冠",
      },
    }),
    "utf8",
  );
  return dir;
}

describe("game-store/zh_tw_runtime and groundQuery zh-rTW fallback", () => {
  it("loads local Data/poe2/zh-rTW/*.json dictionaries and resolves exact + foldHan queries to EN", () => {
    const engineDir = createTempZhTwEngineDir();
    try {
      const lookup = loadRuntimeZhTwDict({ engineDir });
      assert.equal(lookup.enToTw.get("gigantic following"), "巨大追隨者");
      assert.deepEqual(resolveRuntimeZhTwToEn(lookup, "巨大追隨者"), ["Gigantic Following"]);
      assert.deepEqual(resolveRuntimeZhTwToEn(lookup, "粉碎之掌"), ["Shattering Palm"]);
      assert.deepEqual(resolveRuntimeZhTwToEn(lookup, "卡爾葛之律"), ["Kalguuran Standard"]);
      assert.deepEqual(resolveRuntimeZhTwToEn(lookup, "囚神杵"), ["Pillar of the Caged God"]);
      // Simplified fold fallback still resolves the runtime entry
      assert.deepEqual(resolveRuntimeZhTwToEn(lookup, "巨大追随者"), ["Gigantic Following"]);
    } finally {
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("resolves Traditional Chinese terms in groundQuery via runtime zh-rTW pack when direct query misses", () => {
    const engineDir = createTempZhTwEngineDir();
    const assetsDir = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets");
    try {
      clearGameDataStoreCache();
      // Without runtime zh-rTW pack, TW-only ascendancy name `斷罪驍騎` (CN: `骑士`, EN: `Knight`) misses.
      const withoutTw = groundQuery("斷罪驍騎", {
        assetsDir,
        engineDir: path.join(engineDir, "missing-dir"),
      });
      const withTw = groundQuery("斷罪驍騎", {
        assetsDir,
        engineDir,
      });
      assert.equal(withTw.query, "斷罪驍騎");
      const totalWithTw = withTw.count + withTw.cookbookCount + withTw.referenceCount;
      const totalWithoutTw = withoutTw.count + withoutTw.cookbookCount + withoutTw.referenceCount;
      assert.equal(totalWithoutTw, 0);
      assert.ok(
        totalWithTw > 0,
        `Expected zh-rTW fallback to match Knight, got withTw=${totalWithTw}, withoutTw=${totalWithoutTw}`,
      );
      assert.ok(
        withTw.referenceEntries.some((entry) => entry.name === "Esteemed Mentor"),
        "Expected Knight ascendancy reference entries in zh-rTW fallback results",
      );
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });
  it("refreshes a missing or removed pack while reusing the same store and clears the path cache", () => {
    const engineDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zhtw-refresh-"));
    const assetsDir = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets");
    const twDir = path.join(engineDir, "Data", "poe2", "zh-rTW");
    const file = path.join(twDir, "passives.json");
    try {
      const store = getGameDataStore({ assetsDir, engineDir });
      const query = () => groundQuery("斷罪驍騎", { store });
      const count = (result: ReturnType<typeof query>) =>
        result.count + result.cookbookCount + result.referenceCount;
      assert.equal(count(query()), 0);
      fs.mkdirSync(twDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ entries: { Knight: "斷罪驍騎" } }));
      assert.ok(count(query()) > 0);
      const options = { engineDir };
      const cached = loadRuntimeZhTwDict(options);
      assert.equal(loadRuntimeZhTwDict(options), cached);
      clearGameDataStoreCache();
      assert.notEqual(loadRuntimeZhTwDict(options), cached);
      fs.unlinkSync(file);
      assert.equal(count(query()), 0);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("keeps distinct guardrail warnings from all English fallback candidates without duplicates", () => {
    const engineDir = createTempZhTwEngineDir();
    const assetsDir = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets");
    const candidates = ["Endurance Charge", "Frenzy Charge", "Poison"];
    try {
      fs.writeFileSync(
        path.join(engineDir, "Data", "poe2", "zh-rTW", "items.json"),
        JSON.stringify({
          entries: Object.fromEntries(candidates.map((name) => [name, "測試回退"])),
        }),
      );
      const options = { assetsDir, engineDir, limit: 1, referenceLimit: 1 };
      const expected = new Map(
        candidates
          .flatMap((name) => groundQuery(name, options).warnings)
          .map((warning) => [warning.ruleId, warning]),
      );
      assert.ok(expected.size >= 2);
      const result = groundQuery("測試回退", options);
      assert.equal(result.query, "測試回退");
      assert.ok(result.count + result.cookbookCount + result.referenceCount > 0);
      assert.ok(result.count <= 1 && result.cookbookCount <= 1 && result.referenceCount <= 1);
      assert.deepEqual(
        result.warnings.map((warning) => warning.ruleId).sort(),
        [...expected.keys()].sort(),
      );
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("matches all 3 Mind Over Matter cards for 心靈昇華 in zh-TW without duplicate warnings or zh-CN leakage", () => {
    const engineDir = createTempZhTwEngineDir();
    const assetsDir = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets");
    try {
      clearGameDataStoreCache();
      const tw = groundQuery("心靈昇華", { assetsDir, engineDir });
      const cn = groundQuery("心灵升华", { assetsDir, engineDir });
      assert.equal(tw.normalizedQuery, cn.normalizedQuery);
      assert.ok(tw.normalizedQuery.includes("心灵升华"));
      assert.equal(tw.count, 3);
      assert.equal(cn.count, 3);
      assert.ok(tw.cards.some((c) => c.slug === "keystone_mind_over_matter"));
      assert.deepEqual(
        tw.cards.map((c) => c.slug),
        cn.cards.map((c) => c.slug),
      );
      const warnKeys = tw.warnings.map((w) => `${w.ruleId}\u0000${w.warning}`);
      assert.equal(new Set(warnKeys).size, warnKeys.length);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("still runs zh-rTW fallback when direct query returns reference entries but zero cards, merging without duplicates", () => {
    const engineDir = createTempZhTwEngineDir();
    const assetsDir = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets");
    try {
      clearGameDataStoreCache();
      // Register a Traditional-only phrase that matches a reference entry directly via partial token overlap
      // while having 0 direct cards, so fallback must still resolve Mind Over Matter cards without duplicating refs.
      fs.writeFileSync(
        path.join(engineDir, "Data", "poe2", "zh-rTW", "passives.json"),
        JSON.stringify({
          entries: {
            "Mind Over Matter": "心靈",
          },
        }),
        "utf8",
      );
      const withoutTw = groundQuery("心靈", {
        assetsDir,
        engineDir: path.join(engineDir, "missing-dir"),
      });
      assert.equal(withoutTw.count, 0);
      assert.ok(
        withoutTw.referenceCount > 0,
        "Precondition: direct query must hit at least 1 reference entry with 0 cards",
      );
      const withTw = groundQuery("心靈", { assetsDir, engineDir });
      assert.ok(withTw.count >= 1, "zh-rTW fallback must recover cards even when direct refs > 0");
      assert.ok(withTw.cards.some((c) => c.slug === "keystone_mind_over_matter"));
      assert.equal(
        new Set(withTw.cards.map((c) => c.slug)).size,
        withTw.cards.length,
        "merged cards must have no duplicates",
      );
      assert.equal(
        new Set(withTw.referenceEntries.map((r) => r.slug)).size,
        withTw.referenceEntries.length,
        "merged references must have no duplicates",
      );
      const warnKeys = withTw.warnings.map((w) => `${w.ruleId}\u0000${w.warning}`);
      assert.equal(
        new Set(warnKeys).size,
        warnKeys.length,
        "merged warnings must have no duplicates",
      );
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });
});
