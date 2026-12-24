// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  buildOmenCatalog,
  CraftDataStore,
  ModPoolEngine,
  parseCraftingDataCatalog,
} from "../src/index.js";

const DATA_DIR = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets", "data");

function readGz(fileName: string): unknown {
  return JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(DATA_DIR, fileName))).toString("utf8"),
  );
}

describe("craft engine official CN static_en_to_cn and base_en_to_cn integration", () => {
  it("resolves official CN bases, currencies, omens, essences, alloys, and bones from wegame_cn_stat_patch", () => {
    const catalog = parseCraftingDataCatalog({
      modsView: readGz("modsview_weights.json.gz"),
      overrides: JSON.parse(fs.readFileSync(path.join(DATA_DIR, "weights_overrides.json"), "utf8")),
      enBases: readGz("poe2_en_bases.json.gz"),
      l10n: readGz("poe2_craft_l10n.json.gz"),
      cnPatch: readGz("wegame_cn_stat_patch.json.gz"),
    });
    const store = new CraftDataStore(catalog);
    const engine = new ModPoolEngine(store);

    // Official CN terms from static_en_to_cn
    assert.equal(store.l10n.lookupTermCn("Omen of Whittling"), "消减预兆");
    assert.equal(store.l10n.lookupTermCn("Omen of Light"), "光明预兆");
    assert.equal(store.l10n.lookupTermCn("Omen of Putrefaction"), "腐烂预兆");
    assert.equal(store.l10n.lookupTermCn("Fracturing Orb"), "破溃宝珠");
    assert.equal(store.l10n.lookupTermCn("Exalted Orb"), "崇高石");
    assert.equal(store.l10n.lookupTermCn("Ancient Collarbone"), "远古锁骨");

    // Official CN bases including dual-script `覆`
    assert.equal(store.l10n.lookupBaseCn("Kamasan Tiara"), "卡马萨冠冕");
    assert.equal(store.l10n.lookupBaseCn("Face Mask"), "覆颜面具");
    assert.equal(store.l10n.lookupBaseCn("Fur Plate"), "覆皮之铠");

    // Official CN lever names resolve directly via staticCnToEn
    assert.equal(engine.resolveLever("崇高石").leverId, "exalted_orb");
    assert.equal(engine.resolveLever("光明预兆").leverId, "omen_of_light");
    assert.equal(engine.resolveLever("高级蜕变石").leverId, "greater_orb_of_transmutation");
    assert.equal(engine.resolveLever("消减预兆").leverId, "omen_of_whittling");

    // Omen catalog carries nameCn when localizer is supplied
    const omens = buildOmenCatalog(engine.listLevers("omen", false), undefined, (en) =>
      store.l10n.lookupTermCn(en),
    );
    const whittle = omens.find((o) => o.id === "omen_of_whittling");
    assert.equal(whittle?.nameCn, "消减预兆");
  });
});
