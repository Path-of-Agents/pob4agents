// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { createAffinityCatalogIndex, parseAffinityCatalog } from "@pob4agents/game-data";
import {
  CraftDataStore,
  inspectItemText,
  ModPoolEngine,
  parseCraftingDataCatalog,
} from "../src/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DATA_DIR = path.join(POE2_ROOT, "assets", "data");

function readGzJson(fileName: string): unknown {
  const buf = fs.readFileSync(path.join(ASSETS_DATA_DIR, fileName));
  return JSON.parse(zlib.gunzipSync(buf).toString("utf8"));
}

function readJson(fileName: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(ASSETS_DATA_DIR, fileName), "utf8"));
}

function loadTestEngineAndAffinities() {
  const catalog = parseCraftingDataCatalog({
    modsView: readGzJson("modsview_weights.json.gz"),
    overrides: readJson("weights_overrides.json"),
    enBases: readGzJson("poe2_en_bases.json.gz"),
    l10n: readGzJson("poe2_craft_l10n.json.gz"),
  });
  const engine = new ModPoolEngine(new CraftDataStore(catalog));
  const affinityCatalog = createAffinityCatalogIndex(
    parseAffinityCatalog(readGzJson("affinity_catalog.json.gz")),
  );
  return { engine, affinityCatalog };
}

describe("item inspect Pale Sovereign's Demand Affinity recognition", () => {
  it("recognizes English Pale Sovereign's Demand Affinities without Unresolved or unknown markers", () => {
    const { engine, affinityCatalog } = loadTestEngineAndAffinities();
    const rawEn = [
      "Rarity: UNIQUE",
      "Pale Sovereign's Demand",
      "Diamond",
      "--------",
      "Item Level: 82",
      "--------",
      "Grants Lesser Molten Affinity",
      "Grants Moderate Reaper Affinity",
      "Grants Greater Molten Affinity",
    ].join("\n");

    const rep = inspectItemText(rawEn, engine, { affinityCatalog });
    assert.equal(rep.rarity, "UNIQUE");
    assert.equal(rep.baseType, "Diamond");
    assert.equal(rep.affinities.length, 3);

    const allMods = [...rep.prefixes, ...rep.suffixes];
    assert.equal(allMods.length, 3);
    for (const mod of allMods) {
      assert.equal(mod.resolved, true, `expected resolved mod: ${mod.rawText}`);
      assert.equal(mod.sourcePool, "affinity");
      assert.equal(mod.modId.startsWith("Unresolved_"), false);
      assert.ok(mod.affinity !== undefined);
    }

    assert.equal(rep.affinities[0]?.statId, "explicit.stat_1867001943|1");
    assert.equal(rep.affinities[0]?.tier, "lesser");
    assert.equal(rep.affinities[0]?.maxThreshold, 3);

    assert.equal(rep.affinities[1]?.statId, "explicit.stat_3850797892|33");
    assert.equal(rep.affinities[1]?.tier, "moderate");
    assert.equal(rep.affinities[1]?.maxThreshold, 5);

    assert.equal(rep.affinities[2]?.statId, "explicit.stat_2541588780|1");
    assert.equal(rep.affinities[2]?.tier, "greater");
    assert.equal(rep.affinities[2]?.maxThreshold, 7);
    assert.equal(
      rep.structuredWarnings.some(
        (w) => w.code === "UNRECOGNIZED_MOD" || w.code === "NOT_IN_BASE_POOL",
      ),
      false,
    );
  });

  it("recognizes CN and TW Pale Sovereign's Demand Affinity lines accurately", () => {
    const { engine, affinityCatalog } = loadTestEngineAndAffinities();
    const rawCn = [
      "稀 有 度: 传奇",
      "苍白王谕",
      "钻石",
      "--------",
      "物品等级: 81",
      "--------",
      "获得 Lesser Glacial Affinity",
      "获得 Moderate Berserk Affinity",
      "賦予Greater Fulmination Affinity",
    ].join("\n");

    const rep = inspectItemText(rawCn, engine, { affinityCatalog });
    assert.equal(rep.rarity, "UNIQUE");
    assert.equal(rep.affinities.length, 3);
    assert.deepEqual(
      rep.affinities.map((a) => a.statId),
      ["explicit.stat_1867001943|2", "explicit.stat_3850797892|43", "explicit.stat_2541588780|3"],
    );
    const allMods = [...rep.prefixes, ...rep.suffixes];
    assert.equal(
      allMods.every((m) => m.resolved && m.sourcePool === "affinity"),
      true,
    );

    const rawCnOfficial = [
      "稀 有 度: 传奇",
      "苍白君主的号令",
      "宝钻",
      "--------",
      "物品等级: 82",
      "--------",
      "获得 低阶冰川亲和",
      "获得 高阶雷鸣亲和",
    ].join("\n");
    const repOfficial = inspectItemText(rawCnOfficial, engine, { affinityCatalog });
    assert.equal(repOfficial.affinities.length, 2);
    assert.deepEqual(
      repOfficial.affinities.map((a) => [a.statId, a.nameCn]),
      [
        ["explicit.stat_1867001943|2", "低阶冰川亲和"],
        ["explicit.stat_2541588780|3", "高阶雷鸣亲和"],
      ],
    );
  });

  it("recognizes pure Traditional Chinese Pale Sovereign's Demand clipboard text", () => {
    const { engine, affinityCatalog } = loadTestEngineAndAffinities();
    const rawTw = [
      "稀 有 度: 傳奇",
      "蒼白君主的號令",
      "鑽石",
      "--------",
      "物品等級: 82",
      "--------",
      "賦予Lesser Molten Affinity",
      "賦予Moderate Reaper Affinity",
      "賦予Greater Aegis Affinity",
    ].join("\n");

    const rep = inspectItemText(rawTw, engine, { affinityCatalog });
    assert.equal(rep.rarity, "UNIQUE");
    assert.equal(rep.baseType, "Diamond");
    assert.equal(rep.affinities.length, 3);
    assert.deepEqual(
      rep.affinities.map((a) => a.statId),
      ["explicit.stat_1867001943|1", "explicit.stat_3850797892|33", "explicit.stat_2541588780|11"],
    );
    const allMods = [...rep.prefixes, ...rep.suffixes];
    assert.equal(
      allMods.every((m) => m.resolved && m.sourcePool === "affinity"),
      true,
    );
  });
});
