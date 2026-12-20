// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  CraftDataStore,
  inspectItemText,
  ModPoolEngine,
  parseCraftingDataCatalog,
} from "@pob4agents/craft";
import {
  formatInspectMarkdown,
  serializeInspectionReport,
} from "../src/cli/commands/craft/format.js";

function loadCraftEngine(): ModPoolEngine {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = path.resolve(here, "../../../../assets/data");
  const readGz = (name: string): unknown =>
    JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dataDir, name))).toString("utf8"));
  const readJson = (name: string): unknown =>
    JSON.parse(fs.readFileSync(path.join(dataDir, name), "utf8"));
  const catalog = parseCraftingDataCatalog({
    modsView: readGz("modsview_weights.json.gz"),
    overrides: readJson("weights_overrides.json"),
    l10n: readGz("poe2_craft_l10n.json.gz"),
    enBases: readGz("poe2_en_bases.json.gz"),
  });
  return new ModPoolEngine(new CraftDataStore(catalog));
}

describe("CLI craft inspect formatting for PoE2 1.0 special rune caps", () => {
  const engine = loadCraftEngine();

  it("renders dynamic Crafted cap (2/2) for Astrid's Creativity and 4 suffixes for Serle's Triumph", () => {
    const astridItem = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Astrid Robe",
      "Vile Robe",
      "--------",
      "Item Level: 82",
      "--------",
      "Can have 1 additional Crafted Modifier (rune)",
      "--------",
      "+105 to maximum Life (crafted)",
      "+42% to Fire Resistance (crafted)",
    ].join("\n");

    const repAstrid = inspectItemText(astridItem, engine);
    const jsonAstrid = serializeInspectionReport(repAstrid);
    assert.deepEqual(jsonAstrid.craftedSlot, { count: 2, max: 2, occupied: true });
    assert.equal(jsonAstrid.isLegal055, true);

    const mdAstrid = formatInspectMarkdown(repAstrid);
    assert.ok(mdAstrid.includes("Crafted: 2/2"), mdAstrid);
    assert.ok(mdAstrid.includes("Legal(0.5.5+): true"), mdAstrid);

    const serleItem = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Serle Robe",
      "Vile Robe",
      "--------",
      "Item Level: 82",
      "--------",
      "+1 Suffix Modifier allowed (rune)",
      "--------",
      "+105 to maximum Life",
      "+42% to Fire Resistance",
      "+40% to Cold Resistance",
      "+38% to Lightning Resistance",
      "+22% to Chaos Resistance",
    ].join("\n");

    const repSerle = inspectItemText(serleItem, engine);
    const jsonSerle = serializeInspectionReport(repSerle);
    assert.equal(jsonSerle.maxSuffixes, 4);
    assert.equal(jsonSerle.openSuffixes, 0);
    assert.equal(jsonSerle.isLegal055, true);

    const mdSerle = formatInspectMarkdown(repSerle);
    assert.ok(mdSerle.includes("Open slots: 2P / 0S"), mdSerle);
    assert.ok(mdSerle.includes("Crafted: 0/1"), mdSerle);
    assert.ok(mdSerle.includes("Legal(0.5.5+): true"), mdSerle);
  });
});
