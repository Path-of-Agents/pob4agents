// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  clearGameDataStoreCache,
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
});
